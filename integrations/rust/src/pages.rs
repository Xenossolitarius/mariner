use std::fmt::Write;
use std::sync::{Arc, Once};

use bytes::Bytes;
use http::header::{
    CACHE_CONTROL, CONTENT_DISPOSITION, CONTENT_ENCODING, CONTENT_LANGUAGE, CONTENT_LENGTH, CONTENT_TYPE, ETAG,
    LAST_MODIFIED, LOCATION, SET_COOKIE, VARY,
};
use http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use http_body_util::BodyExt;
use serde_json::Value;

use crate::body::PipedPage;
use crate::client::{
    ISLAND_ERRORS_HEADER, ISLAND_REDIRECT_HEADER, PageCall, PageClient, PagePayload, PageRequest, joined,
};
use crate::config::{Config, PageForm, StreamMode};

pub(crate) type Warn = Arc<dyn Fn(&str) + Send + Sync>;

/// The request header Mariner in front sends (`sail serve --proxy`, `sail dev --proxy`)
pub const PROXY_HEADER: &str = "mariner-proxy";
/// The response header telling Mariner in front the page base
pub const BASE_HEADER: &str = "mariner-base";
/// The response header telling Mariner in front to answer an island's redirect as the page's
pub const REDIRECTS_HEADER: &str = "mariner-island-redirects";
/// The most of a page the layer holds (the page endpoint's own limit): a larger body passes as it is
pub const MAX_HELD: u64 = 8 << 20;

// The page headers the answer depends on
const PAGE_HEADERS: [&str; 3] = ["cache-control", "content-security-policy", "vary"];
// The page's headers a redirect in its place does not carry: they say what the body is
const BODY_HEADERS: [HeaderName; 7] =
    [CONTENT_DISPOSITION, CONTENT_ENCODING, CONTENT_LANGUAGE, CONTENT_LENGTH, CONTENT_TYPE, ETAG, LAST_MODIFIED];
// The island helper's exact form, which the failure path turns into a client-only island
const SSR_FORM: &[u8] = b"<mariner-island ssr ";
const CLIENT_FORM: &[u8] = b"<mariner-island ";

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

/// The page endpoint's side in the backend: [`Pages::pipe`] takes a page's bytes and its response headers and gives
/// the page as it goes to the visitor, its `ssr` islands rendered (Mariner's answer as it arrives; with the JSON form
/// the answer's page, whole), or as it was with those islands left to the browser; [`Pages::render`] the same read
/// whole. Neither fails.
#[derive(Clone)]
pub struct Pages {
    client: PageClient,
    warn: Warn,
    // The JSON form with a streamed mode warned about: once per core
    json_streamed: Arc<Once>,
}

impl Pages {
    /// The core for `config`, its warnings through `tracing::warn!`
    pub fn new(config: Config) -> Self {
        Pages {
            client: PageClient::new(config),
            warn: Arc::new(|message| tracing::warn!("{message}")),
            json_streamed: Arc::new(Once::new()),
        }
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

    /// Proxy mode: `Mariner-Base` on an HTML response, when a base is configured, and `Mariner-Island-Redirects` with
    /// `Config::island_redirects`, unless it has them
    pub fn for_proxy(&self, headers: &mut HeaderMap) {
        if !is_html(headers) {
            return;
        }
        let base = self.config().base.trim();
        if !base.is_empty()
            && !headers.contains_key(BASE_HEADER)
            && let Ok(value) = HeaderValue::from_str(base)
        {
            headers.insert(BASE_HEADER, value);
        }
        if self.config().island_redirects && !headers.contains_key(REDIRECTS_HEADER) {
            headers.insert(REDIRECTS_HEADER, HeaderValue::from_static("1"));
        }
    }

    /// The page through the page endpoint's pipe, once the answer's first part came: `headers` (the page's response
    /// headers) get the answer's `Cache-Control`, its `Vary` names, its cookies after the page's own,
    /// `X-Accel-Buffering` and its `Content-Length` (a buffered answer to a UTF-8 page; else none), and the body is
    /// the answer as it arrives (in the page's charset). Until that first part any failure gives the page as it was,
    /// every `<mariner-island ssr ` a client-only island, and one warning; a page without `<mariner-island` (in any
    /// case) is given as it is, no call made. After it the answer is the page: one that breaks off ends the body with
    /// an error (one warning), so the server aborts the response. `url` is the visitor's URL, `request` their headers.
    ///
    /// With the JSON form (`Config::form`) the page goes in a JSON object and the answer is read whole, within the
    /// timeout: the body is its page whole, `headers` get its `Cache-Control`, its `Vary` names, its cookies and the
    /// page's `Content-Length`, the islands it left to the browser one warning. It is buffered only: a streamed
    /// `Config::stream` is ignored, with one warning (the first time).
    ///
    /// With `Config::island_redirects`, a page whose island redirected while it rendered is a `302` to where it went
    /// instead ([`PipedPage::status`], which the response is to have): no body, `headers` the page's without what says
    /// what its body is, `Location`, `Cache-Control: no-store` and the answer's cookies (buffered answers only).
    pub async fn pipe(&self, body: Bytes, headers: &mut HeaderMap, url: &str, request: &HeaderMap) -> PipedPage {
        self.answered(body, headers, url, request, self.config().island_redirects).await
    }

    // `pipe`; `redirects`: an island's redirect in place of the page
    async fn answered(
        &self,
        body: Bytes,
        headers: &mut HeaderMap,
        url: &str,
        request: &HeaderMap,
        redirects: bool,
    ) -> PipedPage {
        if !has_island(&body) {
            return PipedPage::whole(body);
        }
        let page = match self.config().form {
            PageForm::Pipe => self.piped(&body, headers, url, request, redirects).await,
            PageForm::Json => {
                let stream = self.config().stream;
                if stream != StreamMode::Buffered {
                    self.json_streamed.call_once(|| {
                        (self.warn)(&format!(
                            "Mariner: the JSON form is buffered only; MARINER_STREAM={} is ignored",
                            stream.as_str()
                        ));
                    });
                }
                self.rendered(&body, headers, url, request, redirects).await
            }
        };
        match page {
            Ok(page) => page,
            Err(reason) => {
                (self.warn)(&format!(
                    "Mariner: the page endpoint failed, the page's islands render in the browser: {reason}"
                ));
                PipedPage::whole(without_ssr(body, headers))
            }
        }
    }

    /// [`Pages::pipe`] read whole, for a caller that needs the page's bytes: `headers` get the answer's headers and
    /// the page's `Content-Length`. It never fails: an answer that broke off gives the page as far as it came.
    /// `Config::island_redirects` does not apply (there is no status to give): it gives the page.
    pub async fn render(&self, body: Bytes, headers: &mut HeaderMap, url: &str, request: &HeaderMap) -> Bytes {
        let mut page = self.answered(body, headers, url, request, false).await;
        if !page.is_piped() {
            return page.into_whole();
        }
        let mut whole = Vec::new();
        while let Some(Ok(frame)) = page.frame().await {
            if let Ok(data) = frame.into_data() {
                whole.extend_from_slice(&data);
            }
        }
        headers.insert(CONTENT_LENGTH, HeaderValue::from(whole.len()));
        Bytes::from(whole)
    }

    async fn piped(
        &self,
        body: &Bytes,
        headers: &mut HeaderMap,
        url: &str,
        request: &HeaderMap,
        redirects: bool,
    ) -> Result<PipedPage, String> {
        let charset = charset(&joined(headers, "content-type"));
        let (page, recoder) = utf8_page(body, &charset)?;
        let mut call = PageCall {
            page,
            url: url.to_string(),
            headers: self.config().forwarded(request),
            stream: self.config().stream,
            ..PageCall::default()
        };
        for name in PAGE_HEADERS {
            let value = joined(headers, name);
            if !value.is_empty() {
                call.page_headers.insert(name.to_string(), value);
            }
        }
        let base = self.config().base.trim();
        if !base.is_empty() {
            if !base.starts_with('/') || base.starts_with("//") {
                return Err(format!("MARINER_BASE is not a path starting with /: {base}"));
            }
            call.base = Some(base.to_string());
        }
        let mut answer = self.client.pipe(call).await?;
        let location = answer.headers.get(ISLAND_REDIRECT_HEADER).filter(|location| !location.is_empty());
        if let Some(location) = location.filter(|_| redirects) {
            redirect_to(headers, location.clone(), answer.headers.get_all(SET_COOKIE).iter().cloned());
            // The page read to its end and left: the connection is kept for the next call
            while let Some(Ok(_)) = answer.body.frame().await {}
            return Ok(PipedPage::redirect());
        }
        self.apply(&answer.headers, answer.length.filter(|_| recoder.is_none()), headers);
        Ok(PipedPage::piped(answer.first, answer.body, recoder, self.warn.clone()))
    }

    // The page through the JSON form: the answer's page in the page's charset, its headers on the page's
    async fn rendered(
        &self,
        body: &Bytes,
        headers: &mut HeaderMap,
        url: &str,
        request: &HeaderMap,
        redirects: bool,
    ) -> Result<PipedPage, String> {
        let charset = charset(&joined(headers, "content-type"));
        let (page, recoder) = utf8_page(body, &charset)?;
        let html = String::from_utf8(page.into()).map_err(|_| format!("the page is not {charset} text"))?;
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
        let value =
            |text: &str| HeaderValue::from_str(text).map_err(|_| format!("the answer's header is not one: {text}"));
        if let Some(location) = answer.redirect.as_deref().filter(|location| redirects && !location.is_empty()) {
            let cookies: Vec<_> = answer.cookies.iter().map(|cookie| value(cookie)).collect::<Result<_, _>>()?;
            redirect_to(headers, value(location)?, cookies);
            return Ok(PipedPage::redirect());
        }
        // Back in the page's charset, the characters it lacks as character references
        let page = match recoder {
            Some(mut recoder) => recoder.recode(answer.html.as_bytes()),
            None => Bytes::from(answer.html),
        };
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
        Ok(PipedPage::whole(page))
    }

    // The answer's headers on the page's: Cache-Control replaced, Vary merged, Set-Cookie added, X-Accel-Buffering,
    // Content-Length the answer's (none when it streams or the page is written in another charset); its islands left
    // to the browser one warning
    fn apply(&self, answer: &HeaderMap, length: Option<u64>, headers: &mut HeaderMap) {
        let cache_control = joined(answer, "cache-control");
        if !cache_control.is_empty()
            && let Ok(value) = HeaderValue::from_str(&cache_control)
        {
            headers.insert(CACHE_CONTROL, value);
        }
        let vary = joined(answer, "vary");
        if !vary.is_empty()
            && let Ok(value) = HeaderValue::from_str(&merged_vary(&joined(headers, "vary"), &vary))
        {
            headers.insert(VARY, value);
        }
        for cookie in answer.get_all(SET_COOKIE) {
            headers.append(SET_COOKIE, cookie.clone());
        }
        if let Some(value) = answer.get("x-accel-buffering") {
            headers.insert("x-accel-buffering", value.clone());
        }
        headers.remove(CONTENT_LENGTH);
        if let Some(length) = length {
            headers.insert(CONTENT_LENGTH, HeaderValue::from(length));
        }
        let report = answer.get_all(ISLAND_ERRORS_HEADER).iter().map(|value| String::from_utf8_lossy(value.as_bytes()));
        let report = report.collect::<Vec<_>>().join(", ");
        if !report.is_empty() {
            (self.warn)(&format!("Mariner: islands left to the browser: {}", island_errors(&report)));
        }
    }
}

// The page's headers made a redirect's in its place: where to, never stored, without what says what the body is
fn redirect_to(headers: &mut HeaderMap, location: HeaderValue, cookies: impl IntoIterator<Item = HeaderValue>) {
    for name in &BODY_HEADERS {
        headers.remove(name);
    }
    headers.insert(LOCATION, location);
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    for cookie in cookies {
        headers.append(SET_COOKIE, cookie);
    }
}

// The islands of Mariner-Island-Errors, "app (id): error; …" (the header as it came when it is not that JSON)
fn island_errors(report: &str) -> String {
    let Ok(Value::Array(islands)) = serde_json::from_str::<Value>(report) else {
        return report.to_string();
    };
    let text = |island: &Value, name: &str| island.get(name).and_then(Value::as_str).unwrap_or_default().to_string();
    let left: Vec<String> = islands
        .iter()
        .filter(|island| island.is_object())
        .map(|island| {
            let (app, id, error) = (text(island, "app"), text(island, "id"), text(island, "error"));
            if id.is_empty() { format!("{app}: {error}") } else { format!("{app} ({id}): {error}") }
        })
        .collect();
    left.join("; ")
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

// The page in UTF-8, as the page endpoint takes it, and the recoder writing the answer back in the page's charset
// (none: UTF-8 itself): a UTF-8 page as it is, US-ASCII checked, ISO-8859-1 converted; no other charset is read
fn utf8_page(body: &Bytes, charset: &str) -> Result<(Bytes, Option<Recoder>), String> {
    match charset {
        "utf-8" | "utf8" => Ok((body.clone(), None)),
        "us-ascii" | "ascii" => match std::str::from_utf8(body) {
            Ok(_) => Ok((body.clone(), Some(Recoder::new(0x7f)))),
            Err(_) => Err(format!("the page is not {charset} text")),
        },
        _ if LATIN1.contains(&charset) => {
            let page: String = body.iter().map(|&byte| byte as char).collect();
            Ok((Bytes::from(page), Some(Recoder::new(0xff))))
        }
        _ => Err(format!("the page's charset {charset} is not one Mariner reads (UTF-8, ISO-8859-1)")),
    }
}

/// Writes the answer's UTF-8 in a charset of one byte per character up to `limit`, part by part: a character it lacks
/// as a character reference, a character split between two parts kept for the next, a byte that is no UTF-8 (and a
/// character left unfinished at the end) as U+FFFD's reference
pub(crate) struct Recoder {
    limit: u32,
    carry: Vec<u8>,
}

impl Recoder {
    pub(crate) fn new(limit: u32) -> Self {
        Recoder { limit, carry: Vec::new() }
    }

    /// One part of the answer in the page's charset
    pub(crate) fn recode(&mut self, part: &[u8]) -> Bytes {
        let joined = if self.carry.is_empty() {
            None
        } else {
            let mut joined = std::mem::take(&mut self.carry);
            joined.extend_from_slice(part);
            Some(joined)
        };
        let mut text = joined.as_deref().unwrap_or(part);
        let mut out = Vec::with_capacity(text.len());
        loop {
            match std::str::from_utf8(text) {
                Ok(valid) => {
                    self.write(valid, &mut out);
                    break;
                }
                Err(error) => {
                    let (valid, rest) = text.split_at(error.valid_up_to());
                    self.write(std::str::from_utf8(valid).unwrap_or_default(), &mut out);
                    match error.error_len() {
                        // A character the next part ends
                        None => {
                            self.carry = rest.to_vec();
                            break;
                        }
                        Some(length) => {
                            out.extend_from_slice(b"&#65533;");
                            text = &rest[length..];
                        }
                    }
                }
            }
        }
        Bytes::from(out)
    }

    /// The end of the answer: a character it left unfinished
    pub(crate) fn finish(&mut self) -> Option<Bytes> {
        if self.carry.is_empty() {
            return None;
        }
        self.carry.clear();
        Some(Bytes::from_static(b"&#65533;"))
    }

    fn write(&self, text: &str, out: &mut Vec<u8>) {
        let mut reference = String::new();
        for character in text.chars() {
            if (character as u32) <= self.limit {
                out.push(character as u32 as u8);
            } else {
                reference.clear();
                let _ = write!(reference, "&#{};", character as u32);
                out.extend_from_slice(reference.as_bytes());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn charsets() {
        assert_eq!(charset("text/html; charset=UTF-8"), "utf-8");
        assert_eq!(charset("text/html; charset=\"iso-8859-1\""), "iso-8859-1");
        assert_eq!(charset("text/html"), "utf-8");
        let (page, recoder) = utf8_page(&Bytes::from_static(b"Caf\xe9"), "latin1").unwrap();
        assert_eq!(&page[..], "Café".as_bytes());
        assert!(recoder.is_some());
        assert!(utf8_page(&Bytes::from_static(b"Caf\xe9"), "us-ascii").is_err());
        assert!(utf8_page(&Bytes::from_static(b"Caf\xe9"), "utf-8").unwrap().1.is_none());
    }

    #[test]
    fn the_recoder() {
        // A character Latin-1 lacks as a reference; one split between two parts of the answer whole
        let mut recoder = Recoder::new(0xff);
        let answer = "é 漢 ü".as_bytes();
        let parts: Vec<Bytes> =
            [&answer[..1], &answer[1..5], &answer[5..]].iter().map(|part| recoder.recode(part)).collect();
        assert_eq!(parts.concat(), b"\xe9 &#28450; \xfc");
        assert_eq!(&parts[0][..], b"");
        // An answer ending inside a character, a byte that is no UTF-8
        assert_eq!(&recoder.recode(b"a\xe6\xbc")[..], b"a");
        assert_eq!(recoder.finish().as_deref(), Some(&b"&#65533;"[..]));
        assert_eq!(recoder.finish(), None);
        assert_eq!(&recoder.recode(b"\xffb")[..], b"&#65533;b");
        // US-ASCII
        assert_eq!(&Recoder::new(0x7f).recode("Café".as_bytes())[..], b"Caf&#233;");
    }
}
