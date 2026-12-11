use std::collections::BTreeMap;

use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper_util::client::legacy::Client;
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::rt::TokioExecutor;
use serde::Serialize;
use serde_json::Value;

use crate::config::Config;

/// What happened to one island, for the log
#[derive(Clone, Debug, Default, PartialEq)]
pub struct IslandResult {
    pub app: String,
    pub id: Option<String>,
    pub error: Option<String>,
    pub cached: bool,
}

/// What the page endpoint answered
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
}

/// The answer's JSON, checked: `html` a string, `headers` an object of strings, `cookies` a list of strings,
/// `islands` a list of objects
pub fn parse_answer(body: &[u8]) -> Result<PageAnswer, String> {
    let data: Value = serde_json::from_slice(body).map_err(|error| format!("the answer is not JSON ({error})"))?;
    let html = data.get("html").and_then(Value::as_str).ok_or("the answer has no html")?;
    let mut answer = PageAnswer {
        html: html.to_string(),
        rendered: data.get("rendered") != Some(&Value::Bool(false)),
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

/// The call's JSON (the page endpoint's request)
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
/// (`http://` only: the render service on an internal address, or TLS ended in front of it)
#[derive(Clone)]
pub struct PageClient {
    config: Config,
    client: Client<HttpConnector, Full<Bytes>>,
}

impl PageClient {
    pub fn new(config: Config) -> Self {
        let mut connector = HttpConnector::new();
        connector.set_connect_timeout(Some(config.timeout));
        connector.set_nodelay(true);
        let client = Client::builder(TokioExecutor::new()).build(connector);
        PageClient { config, client }
    }

    pub fn config(&self) -> &Config {
        &self.config
    }

    /// One call, the timeout bounding all of it (connecting, sending the page, the answer read whole). Needs a Tokio
    /// runtime.
    pub async fn post(&self, payload: &PagePayload) -> Result<PageAnswer, String> {
        let url = match self.config.page_url() {
            Some(url) => url,
            None if self.config.url.trim().is_empty() => return Err("MARINER_RENDER_URL is not set".into()),
            None => return Err("MARINER_RENDER_URL does not end with /render".into()),
        };
        if !url.starts_with("http://") {
            return Err(format!("MARINER_RENDER_URL is not an http:// URL (this crate calls over HTTP only): {url}"));
        }
        let body = serde_json::to_vec(payload).map_err(|error| format!("the page could not be sent ({error})"))?;
        let mut request = http::Request::post(url.as_str())
            .header(http::header::CONTENT_TYPE, "application/json")
            .header(http::header::ACCEPT, "application/json");
        let secret = self.config.secret.trim();
        if !secret.is_empty() {
            request = request.header(http::header::AUTHORIZATION, format!("Bearer {secret}"));
        }
        let request = request
            .body(Full::new(Bytes::from(body)))
            .map_err(|error| format!("MARINER_RENDER_URL is not a URL ({error})"))?;
        let call = async {
            let response = self.client.request(request).await.map_err(|error| {
                let mut reason = error.to_string();
                let mut source = std::error::Error::source(&error);
                while let Some(inner) = source {
                    reason = inner.to_string();
                    source = inner.source();
                }
                format!("the page endpoint did not answer ({reason})")
            })?;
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
