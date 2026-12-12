use std::collections::BTreeMap;

use bytes::Bytes;
use http::header::{ACCEPT, AUTHORIZATION, CONTENT_LENGTH, CONTENT_TYPE};
use http::{HeaderMap, HeaderName, HeaderValue};
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Incoming;
use hyper_util::client::legacy::Client;
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::rt::TokioExecutor;
use serde::Serialize;
use serde_json::Value;

use crate::config::{Config, StreamMode};
use crate::pages::BASE_HEADER;
#[cfg(unix)]
use crate::socket::SocketConnector;

/// The request header carrying the visitor's URL
pub const URL_HEADER: &str = "mariner-url";
/// The request header saying how the page comes back (`in-order`, `any-order`; none: buffered)
pub const STREAM_HEADER: &str = "mariner-stream";
/// The prefix of the page's own response headers the answer depends on (`mariner-page-cache-control`,
/// `mariner-page-content-security-policy`, `mariner-page-vary`)
pub const PAGE_HEADER_PREFIX: &str = "mariner-page-";
/// The answer's header listing the islands left to the browser, JSON: `[{ "app", "id"?, "error" }]`
pub const ISLAND_ERRORS_HEADER: &str = "mariner-island-errors";
/// The answer's header saying where an island redirected while it rendered (a buffered answer's):
/// `Config::island_redirects`
pub const ISLAND_REDIRECT_HEADER: &str = "mariner-island-redirect";

// The call's own headers: a forwarded header of these names cannot go (Mariner would take it for the call's); every
// mariner-* header but mariner-release is the call's too
const CALL_HEADERS: [&str; 15] = [
    "accept",
    "accept-encoding",
    "authorization",
    "connection",
    "content-length",
    "content-type",
    "expect",
    "host",
    "keep-alive",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
];

fn is_call_header(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    CALL_HEADERS.contains(&name.as_str()) || name.starts_with("mariner-") && name != "mariner-release"
}

/// One page for the page endpoint: its bytes go as the call's body, the rest as the call's headers
#[derive(Clone, Debug, Default)]
pub struct PageCall {
    /// The page's HTML in UTF-8
    pub page: Bytes,
    /// The visitor's URL
    pub url: String,
    /// The visitor's headers that go with it (names lower case: [`Config::forwarded`])
    pub headers: BTreeMap<String, String>,
    /// The page's own response headers the answer depends on (`cache-control`, `content-security-policy`, `vary`)
    pub page_headers: BTreeMap<String, String>,
    /// The page base of the apps' routes
    pub base: Option<String>,
    /// How the page comes back
    pub stream: StreamMode,
}

/// Mariner's answer once its first part came: a `200` HTML page, `first` its first bytes and `body` the rest, read as
/// it arrives (hyper's body: dropping it ends the call)
#[derive(Debug)]
pub struct PipedAnswer {
    /// The answer's headers (`Cache-Control`, `Vary`, `Set-Cookie`, `X-Accel-Buffering`, `Mariner-Island-Errors`,
    /// `Mariner-Island-Redirect`)
    pub headers: HeaderMap,
    /// Its `Content-Length`: a buffered page has one, a streamed page none
    pub length: Option<u64>,
    pub first: Bytes,
    pub body: Incoming,
}

/// What happened to one island, for the log (the JSON form)
#[derive(Clone, Debug, Default, PartialEq)]
pub struct IslandResult {
    pub app: String,
    pub id: Option<String>,
    pub error: Option<String>,
    pub cached: bool,
}

/// What the page endpoint answered in the JSON form
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PageAnswer {
    pub html: String,
    /// Replaces the page's `Cache-Control`
    pub cache_control: Option<String>,
    /// Its names are added to the page's `Vary`
    pub vary: Option<String>,
    /// `Set-Cookie` values to append after the page's own
    pub cookies: Vec<String>,
    pub islands: Vec<IslandResult>,
    pub rendered: bool,
    /// Where an island redirected while it rendered, a path on the page's own origin or a URL (`None`: none did);
    /// `html` is the page all the same, that island left to the browser
    pub redirect: Option<String>,
}

/// The answer's JSON, checked: `html` a string, `headers` an object of strings, `cookies` a list of strings,
/// `islands` a list of objects
pub fn parse_answer(body: &[u8]) -> Result<PageAnswer, String> {
    let data: Value = serde_json::from_slice(body).map_err(|error| format!("the answer is not JSON ({error})"))?;
    let html = data.get("html").and_then(Value::as_str).ok_or("the answer has no html")?;
    let mut answer = PageAnswer {
        html: html.to_string(),
        rendered: data.get("rendered") != Some(&Value::Bool(false)),
        redirect: data.get("redirect").and_then(Value::as_str).map(str::to_string),
        ..PageAnswer::default()
    };
    match data.get("headers") {
        None | Some(Value::Null) => {}
        Some(Value::Object(headers)) => {
            for (name, value) in headers {
                let text = value.as_str().ok_or("the answer's headers are not an object of strings")?;
                match name.as_str() {
                    "cache-control" => answer.cache_control = Some(text.to_string()),
                    "vary" => answer.vary = Some(text.to_string()),
                    _ => {}
                }
            }
        }
        Some(_) => return Err("the answer's headers are not an object of strings".into()),
    }
    match data.get("cookies") {
        None | Some(Value::Null) => {}
        Some(Value::Array(cookies)) => {
            for cookie in cookies {
                let text = cookie.as_str().ok_or("the answer's cookies are not a list of strings")?;
                answer.cookies.push(text.to_string());
            }
        }
        Some(_) => return Err("the answer's cookies are not a list of strings".into()),
    }
    match data.get("islands") {
        None | Some(Value::Null) => {}
        Some(Value::Array(islands)) => {
            for island in islands {
                let fields = island.as_object().ok_or("the answer's islands are not a list of objects")?;
                let text = |name: &str| fields.get(name).and_then(Value::as_str).map(str::to_string);
                answer.islands.push(IslandResult {
                    app: text("app").unwrap_or_default(),
                    id: text("id"),
                    error: text("error"),
                    cached: fields.get("cached") == Some(&Value::Bool(true)),
                });
            }
        }
        Some(_) => return Err("the answer's islands are not a list of objects".into()),
    }
    Ok(answer)
}

/// The call's JSON (the page endpoint's request in the JSON form)
#[derive(Clone, Debug, Serialize)]
pub struct PagePayload {
    pub html: String,
    pub request: PageRequest,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub headers: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
}

/// The visitor's request: its URL and the forwarded headers (names lower case)
#[derive(Clone, Debug, Default, Serialize)]
pub struct PageRequest {
    pub url: String,
    pub headers: BTreeMap<String, String>,
}

/// Posts a page to Mariner's page endpoint (`POST /{rootBase}/_mariner/page`) with hyper's client, over HTTP/1.1
/// (`http://` only: the render service on an internal address, or TLS ended in front of it), its connections kept:
/// [`PageClient::pipe`] sends the page as it is (the pipe), [`PageClient::post`] in a JSON object (the JSON form).
/// With `Config::socket` every call connects to that Unix domain socket instead of the URL's host and port.
#[derive(Clone)]
pub struct PageClient {
    config: Config,
    transport: Transport,
}

// How the calls reach Mariner: a client over TCP (the URL's host and port) or one over the configured Unix domain
// socket, each with its own pool of kept connections, so the two never mix
#[derive(Clone)]
enum Transport {
    Tcp(Client<HttpConnector, Full<Bytes>>),
    #[cfg(unix)]
    Socket(Client<SocketConnector, Full<Bytes>>),
    // A socket configured where there are none: every call fails
    #[cfg(not(unix))]
    NoSockets,
}

impl PageClient {
    pub fn new(config: Config) -> Self {
        let transport = match config.socket.as_deref().filter(|path| !path.as_os_str().is_empty()) {
            None => {
                let mut connector = HttpConnector::new();
                connector.set_connect_timeout(Some(config.timeout));
                connector.set_nodelay(true);
                Transport::Tcp(Client::builder(TokioExecutor::new()).build(connector))
            }
            // The same client over the socket: the same pool settings, the same connect timeout; each new connection's
            // buffers raised first (`Config::socket_buffer`)
            #[cfg(unix)]
            Some(path) => Transport::Socket(Client::builder(TokioExecutor::new()).build(SocketConnector::new(
                path,
                config.timeout,
                config.socket_buffer.size(),
            ))),
            #[cfg(not(unix))]
            Some(_) => Transport::NoSockets,
        };
        PageClient { config, transport }
    }

    pub fn config(&self) -> &Config {
        &self.config
    }

    /// One call through the page endpoint's pipe: the answer once its headers and its first part came. The timeout
    /// bounds the call until then (connecting, sending the page, Mariner's first byte); the rest of the body has no
    /// deadline (Mariner bounds its renders; dropping it ends the call). A status other than `200`, an answer that is
    /// not `text/html`, one that is empty or breaks off before its first byte: `Err`. Needs a Tokio runtime.
    pub async fn pipe(&self, call: PageCall) -> Result<PipedAnswer, String> {
        let url = self.page_url()?;
        let mut request = http::Request::post(url.as_str())
            .body(Full::new(call.page))
            .map_err(|error| format!("MARINER_RENDER_URL is not a URL ({error})"))?;
        // hyper sends no User-Agent of its own: the visitor's goes, or none
        let headers = request.headers_mut();
        for (name, value) in &call.headers {
            if is_call_header(name) {
                continue;
            }
            if let (Ok(name), Ok(value)) = (HeaderName::from_bytes(name.as_bytes()), HeaderValue::from_str(value)) {
                headers.insert(name, value);
            }
        }
        for (name, value) in &call.page_headers {
            let name = HeaderName::from_bytes(format!("{PAGE_HEADER_PREFIX}{name}").as_bytes());
            if let (Ok(name), Ok(value)) = (name, HeaderValue::from_str(value)) {
                headers.insert(name, value);
            }
        }
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
        let visitor = HeaderValue::from_str(&call.url)
            .map_err(|_| format!("the visitor's URL cannot go in a header: {}", call.url))?;
        headers.insert(URL_HEADER, visitor);
        if let Some(base) = call.base.as_deref().filter(|base| !base.is_empty()) {
            let value =
                HeaderValue::from_str(base).map_err(|_| format!("MARINER_BASE cannot go in a header: {base}"))?;
            headers.insert(BASE_HEADER, value);
        }
        if call.stream != StreamMode::Buffered {
            headers.insert(STREAM_HEADER, HeaderValue::from_static(call.stream.as_str()));
        }
        let secret = self.config.secret.trim();
        if !secret.is_empty() {
            let value = HeaderValue::from_str(&format!("Bearer {secret}"))
                .map_err(|_| "MARINER_RENDER_SECRET cannot go in a header".to_string())?;
            headers.insert(AUTHORIZATION, value);
        }
        let started = async {
            let response = self.send(request).await?;
            let (parts, mut body) = response.into_parts();
            if parts.status != http::StatusCode::OK {
                let answer = Limited::new(body, 64 << 10).collect().await.map(|answer| answer.to_bytes());
                return Err(format!(
                    "the page endpoint answered {}{}",
                    parts.status.as_u16(),
                    error_of(&answer.unwrap_or_default())
                ));
            }
            let kind = joined(&parts.headers, CONTENT_TYPE.as_str()).trim().to_lowercase();
            if !kind.starts_with("text/html") {
                return Err(format!("the answer is not a page (Content-Type: {kind})"));
            }
            // Nothing goes to the visitor before the answer's first part: an answer that ends before it is a failure
            let first = loop {
                match body.frame().await {
                    None => return Err("the answer is empty".to_string()),
                    Some(Err(error)) => {
                        return Err(format!("the answer broke off before its first byte ({})", innermost(&error)));
                    }
                    Some(Ok(frame)) => {
                        if let Ok(data) = frame.into_data()
                            && !data.is_empty()
                        {
                            break data;
                        }
                    }
                }
            };
            let length = parts
                .headers
                .get(CONTENT_LENGTH)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.trim().parse().ok());
            Ok(PipedAnswer { headers: parts.headers, length, first, body })
        };
        tokio::time::timeout(self.config.timeout, started)
            .await
            .map_err(|_| format!("the page endpoint did not answer within {} s", self.config.timeout.as_secs_f64()))?
    }

    /// One call in the JSON form, the timeout bounding all of it (connecting, sending the page, the answer read
    /// whole). Needs a Tokio runtime.
    pub async fn post(&self, payload: &PagePayload) -> Result<PageAnswer, String> {
        let url = self.page_url()?;
        let body = serde_json::to_vec(payload).map_err(|error| format!("the page could not be sent ({error})"))?;
        let mut request = http::Request::post(url.as_str())
            .header(CONTENT_TYPE, "application/json")
            .header(ACCEPT, "application/json");
        let secret = self.config.secret.trim();
        if !secret.is_empty() {
            request = request.header(AUTHORIZATION, format!("Bearer {secret}"));
        }
        let request = request
            .body(Full::new(Bytes::from(body)))
            .map_err(|error| format!("MARINER_RENDER_URL is not a URL ({error})"))?;
        let call = async {
            let response = self.send(request).await?;
            let status = response.status();
            let body = response
                .into_body()
                .collect()
                .await
                .map_err(|error| format!("the page endpoint did not answer ({error})"))?
                .to_bytes();
            Ok::<_, String>((status, body))
        };
        let (status, body) = tokio::time::timeout(self.config.timeout, call).await.map_err(|_| {
            format!("the page endpoint did not answer within {} s", self.config.timeout.as_secs_f64())
        })??;
        if status != http::StatusCode::OK {
            return Err(format!("the page endpoint answered {}{}", status.as_u16(), error_of(&body)));
        }
        parse_answer(&body)
    }

    // One request through the transport's client (its pool's kept connection, else a new one)
    async fn send(&self, request: http::Request<Full<Bytes>>) -> Result<http::Response<Incoming>, String> {
        let answer = match &self.transport {
            Transport::Tcp(client) => client.request(request).await,
            #[cfg(unix)]
            Transport::Socket(client) => client.request(request).await,
            #[cfg(not(unix))]
            Transport::NoSockets => {
                return Err("MARINER_RENDER_SOCKET is set, but Unix domain sockets exist on Unix only".into());
            }
        };
        answer.map_err(|error| format!("the page endpoint did not answer ({})", innermost(&error)))
    }

    // The page endpoint's URL, an http:// one
    fn page_url(&self) -> Result<String, String> {
        let url = match self.config.page_url() {
            Some(url) => url,
            None if self.config.url.trim().is_empty() => return Err("MARINER_RENDER_URL is not set".into()),
            None => return Err("MARINER_RENDER_URL does not end with /render".into()),
        };
        if !url.starts_with("http://") {
            return Err(format!("MARINER_RENDER_URL is not an http:// URL (this crate calls over HTTP only): {url}"));
        }
        Ok(url)
    }
}

/// Every value of a header joined with `, ` (`""` when there is none)
pub(crate) fn joined(headers: &HeaderMap, name: &str) -> String {
    headers.get_all(name).iter().filter_map(|value| value.to_str().ok()).collect::<Vec<_>>().join(", ")
}

// The innermost cause of an error (hyper's are wrapped: "client error (Connect)", then the system's)
pub(crate) fn innermost(error: &(dyn std::error::Error + 'static)) -> String {
    let mut reason = error.to_string();
    let mut source = error.source();
    while let Some(inner) = source {
        reason = inner.to_string();
        source = inner.source();
    }
    reason
}

// The error of an error answer, ": …", or nothing
fn error_of(body: &[u8]) -> String {
    match serde_json::from_slice::<Value>(body) {
        Ok(data) => match data.get("error").and_then(Value::as_str) {
            Some(error) if !error.is_empty() => format!(": {error}"),
            _ => String::new(),
        },
        Err(_) => String::new(),
    }
}
