use std::fmt::Write;
use std::sync::Arc;

use bytes::Bytes;
use http::header::{CACHE_CONTROL, CONTENT_LENGTH, SET_COOKIE, VARY};
use http::{HeaderMap, HeaderValue, Method, StatusCode};

use crate::client::{PageClient, PagePayload, PageRequest};
use crate::config::Config;

/// The request header Mariner in front sends (`sail serve --proxy`, `sail dev --proxy`)
pub const PROXY_HEADER: &str = "mariner-proxy";
/// The response header telling Mariner in front the page base
pub const BASE_HEADER: &str = "mariner-base";
/// The most of a page the layer holds (the page endpoint's own limit): a larger body passes as it is
pub const MAX_HELD: u64 = 8 << 20;

// The page headers the answer depends on
const PAGE_HEADERS: [&str; 3] = ["cache-control", "content-security-policy", "vary"];
// The island helper's exact form, which the failure path turns into a client-only island
const SSR_FORM: &[u8] = b"<mariner-island ssr ";
const CLIENT_FORM: &[u8] = b"<mariner-island ";

/// Every value of a header joined with `, ` (`""` when there is none)
fn joined(headers: &HeaderMap, name: &str) -> String {
    headers.get_all(name).iter().filter_map(|value| value.to_str().ok()).collect::<Vec<_>>().join(", ")
}

fn lower(headers: &HeaderMap, name: &str) -> String {
    joined(headers, name).trim().to_lowercase()
}

/// An HTML page (or a response of no type), not a download
pub fn is_html(headers: &HeaderMap) -> bool {
    let kind = lower(headers, "content-type");
    !lower(headers, "content-disposition").starts_with("attachment")
        && (kind.is_empty() || kind.starts_with("text/html"))
}

/// A response the layer renders: a `200` HTML page to a request that is not `HEAD`, not compressed, not a file (a
/// response with `Accept-Ranges`, which tower-http's `ServeDir` and `ServeFile` send)
pub fn is_page(method: &Method, status: StatusCode, headers: &HeaderMap) -> bool {
    method != Method::HEAD
        && status == StatusCode::OK
        && is_html(headers)
        && matches!(lower(headers, "content-encoding").as_str(), "" | "identity")
        && matches!(lower(headers, "accept-ranges").as_str(), "" | "none")
}

/// The page's `Vary` with the answer's names added (once each, in any case; `*` stays `*`)
pub fn merged_vary(current: &str, vary: &str) -> String {
    let mut names: Vec<&str> = current.split(',').map(str::trim).filter(|name| !name.is_empty()).collect();
    if names.contains(&"*") {
        return current.to_string();
    }
    let mut known: Vec<String> = names.iter().map(|name| name.to_lowercase()).collect();
    for name in vary.split(',').map(str::trim).filter(|name| !name.is_empty()) {
        if !known.contains(&name.to_lowercase()) {
            known.push(name.to_lowercase());
            names.push(name);
        }
    }
    names.join(", ")
}

/// Every `<mariner-island ssr ` turned into `<mariner-island `: those islands mount in the browser. A
/// `Content-Length` in `headers` is updated.
pub fn without_ssr(body: Bytes, headers: &mut HeaderMap) -> Bytes {
    if !contains(&body, SSR_FORM) {
        return body;
    }
    let mut page = Vec::with_capacity(body.len());
    let mut rest: &[u8] = &body;
    while let Some(at) = find(rest, SSR_FORM) {
        page.extend_from_slice(&rest[..at]);
        page.extend_from_slice(CLIENT_FORM);
        rest = &rest[at + SSR_FORM.len()..];
    }
    page.extend_from_slice(rest);
    if headers.contains_key(CONTENT_LENGTH) {
        headers.insert(CONTENT_LENGTH, HeaderValue::from(page.len()));
    }
    Bytes::from(page)
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|window| window == needle)
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    find(haystack, needle).is_some()
}

fn has_island(body: &[u8]) -> bool {
    body.windows(15).any(|window| window.eq_ignore_ascii_case(b"<mariner-island"))
}

/// The page endpoint's side in the backend: [`Pages::render`] takes a page's bytes and its response headers and
/// gives them back, its `ssr` islands rendered, or as they were with those islands left to the browser. It never
/// fails.
#[derive(Clone)]
pub struct Pages {
    client: PageClient,
    warn: Arc<dyn Fn(&str) + Send + Sync>,
}

impl Pages {
    /// The core for `config`, its warnings through `tracing::warn!`
    pub fn new(config: Config) -> Self {
        Pages { client: PageClient::new(config), warn: Arc::new(|message| tracing::warn!("{message}")) }
    }

    /// The same, its warnings given to `warn`
    pub fn with_warn(mut self, warn: impl Fn(&str) + Send + Sync + 'static) -> Self {
        self.warn = Arc::new(warn);
        self
    }

    pub fn config(&self) -> &Config {
        self.client.config()
    }

    /// Mariner is in front (the request's `Mariner-Proxy` header, or `Config::proxy`): it renders the page
    pub fn proxied(&self, request: &HeaderMap) -> bool {
        self.config().proxy || !joined(request, PROXY_HEADER).trim().is_empty()
    }

    /// Proxy mode: `Mariner-Base` on an HTML response, when a base is configured, unless it has one
    pub fn for_proxy(&self, headers: &mut HeaderMap) {
        let base = self.config().base.trim();
        if !base.is_empty()
            && is_html(headers)
            && !headers.contains_key(BASE_HEADER)
            && let Ok(value) = HeaderValue::from_str(base)
        {
            headers.insert(BASE_HEADER, value);
        }
    }

    /// The page with its `ssr` islands rendered: `headers` get the answer's `Cache-Control`, its `Vary` names, its
    /// cookies and the new `Content-Length`. On any failure: the page as it was with every `<mariner-island ssr ` a
    /// client-only island, and one warning. `url` is the visitor's URL, `request` their headers.
    pub async fn render(&self, body: Bytes, headers: &mut HeaderMap, url: &str, request: &HeaderMap) -> Bytes {
        if !has_island(&body) {
            return body;
        }
        match self.rendered(&body, headers, url, request).await {
            Ok(page) => page,
            Err(reason) => {
                (self.warn)(&format!(
                    "Mariner: the page endpoint failed, the page's islands render in the browser: {reason}"
                ));
                without_ssr(body, headers)
            }
        }
    }

    async fn rendered(
        &self,
        body: &[u8],
        headers: &mut HeaderMap,
        url: &str,
        request: &HeaderMap,
    ) -> Result<Bytes, String> {
        let charset = charset(&joined(headers, "content-type"));
        let html = decoded(body, &charset)?;
        let mut payload = PagePayload {
            html,
            request: PageRequest { url: url.to_string(), headers: self.config().forwarded(request) },
            headers: Default::default(),
            base: None,
        };
        for name in PAGE_HEADERS {
            let value = joined(headers, name);
            if !value.is_empty() {
                payload.headers.insert(name.to_string(), value);
            }
        }
        let base = self.config().base.trim();
        if !base.is_empty() {
            if !base.starts_with('/') || base.starts_with("//") {
                return Err(format!("MARINER_BASE is not a path starting with /: {base}"));
            }
            payload.base = Some(base.to_string());
        }
        let answer = self.client.post(&payload).await?;
        let page = encoded(&answer.html, &charset);
        let value =
            |text: &str| HeaderValue::from_str(text).map_err(|_| format!("the answer's header is not one: {text}"));
        if let Some(cache_control) = answer.cache_control.as_deref() {
            headers.insert(CACHE_CONTROL, value(cache_control)?);
        }
        if let Some(vary) = answer.vary.as_deref().filter(|vary| !vary.is_empty()) {
            let merged = merged_vary(&joined(headers, "vary"), vary);
            headers.insert(VARY, value(&merged)?);
        }
        for cookie in &answer.cookies {
            headers.append(SET_COOKIE, value(cookie)?);
        }
        headers.insert(CONTENT_LENGTH, HeaderValue::from(page.len()));
        let left: Vec<String> = answer
            .islands
            .iter()
            .filter_map(|island| {
                let error = island.error.as_deref().filter(|error| !error.is_empty())?;
                Some(match island.id.as_deref().filter(|id| !id.is_empty()) {
                    Some(id) => format!("{} ({id}): {error}", island.app),
                    None => format!("{}: {error}", island.app),
                })
            })
            .collect();
        if !left.is_empty() {
            (self.warn)(&format!("Mariner: islands left to the browser: {}", left.join("; ")));
        }
        Ok(page)
    }
}

fn charset(content_type: &str) -> String {
    let lower = content_type.to_lowercase();
    match lower.find("charset") {
        Some(at) => {
            let rest = lower[at + 7..].trim_start();
            match rest.strip_prefix('=') {
                Some(value) => {
                    let value = value.trim_start().trim_start_matches('"');
                    value
                        .split(|c: char| c.is_whitespace() || c == ';' || c == '"')
                        .next()
                        .unwrap_or("utf-8")
                        .to_string()
                }
                None => "utf-8".into(),
            }
        }
        None => "utf-8".into(),
    }
}

const LATIN1: [&str; 4] = ["iso-8859-1", "latin1", "l1", "iso_8859-1"];

// The page's text: UTF-8 (or US-ASCII) and ISO-8859-1
fn decoded(body: &[u8], charset: &str) -> Result<String, String> {
    match charset {
        "utf-8" | "utf8" | "us-ascii" | "ascii" => {
            String::from_utf8(body.to_vec()).map_err(|_| format!("the page is not {charset} text"))
        }
        _ if LATIN1.contains(&charset) => Ok(body.iter().map(|&byte| byte as char).collect()),
        _ => Err(format!("the page's charset {charset} is not one Mariner reads (UTF-8, ISO-8859-1)")),
    }
}

// The answer in the page's charset, the characters it lacks as character references
fn encoded(html: &str, charset: &str) -> Bytes {
    let limit = match charset {
        "us-ascii" | "ascii" => 0x7f,
        _ if LATIN1.contains(&charset) => 0xff,
        _ => return Bytes::copy_from_slice(html.as_bytes()),
    };
    let mut page = Vec::with_capacity(html.len());
    let mut reference = String::new();
    for character in html.chars() {
        if (character as u32) <= limit {
            page.push(character as u32 as u8);
        } else {
            reference.clear();
            let _ = write!(reference, "&#{};", character as u32);
            page.extend_from_slice(reference.as_bytes());
        }
    }
    Bytes::from(page)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn charsets() {
        assert_eq!(charset("text/html; charset=UTF-8"), "utf-8");
        assert_eq!(charset("text/html; charset=\"iso-8859-1\""), "iso-8859-1");
        assert_eq!(charset("text/html"), "utf-8");
        assert_eq!(&encoded("é 漢", "iso-8859-1")[..], b"\xe9 &#28450;");
        assert_eq!(decoded(b"Caf\xe9", "latin1").unwrap(), "Café");
    }
}
