use std::collections::BTreeMap;
use std::time::Duration;

use http::HeaderMap;

/// The request headers sent along with the page by default (Laravel's `forward_headers`)
pub const DEFAULT_FORWARD_HEADERS: [&str; 4] = ["cookie", "mariner-release", "accept-language", "user-agent"];

/// How long the page endpoint has to start its answer by default (the JSON form: to answer)
pub const DEFAULT_TIMEOUT: Duration = Duration::from_millis(1500);

/// How the page endpoint sends the page back (`Config::stream`, `MARINER_STREAM`)
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum StreamMode {
    /// The page rendered whole, then sent (with its `Content-Length`)
    #[default]
    Buffered,
    /// The page streamed top to bottom, each island in its place once its app's HTML came
    InOrder,
    /// The page streamed with each island's fallback, then each app's HTML as its render finishes
    AnyOrder,
}

impl StreamMode {
    /// The mode's name, as `Mariner-Stream` says it: `buffered`, `in-order`, `any-order`
    pub fn as_str(self) -> &'static str {
        match self {
            StreamMode::Buffered => "buffered",
            StreamMode::InOrder => "in-order",
            StreamMode::AnyOrder => "any-order",
        }
    }
}

/// The page endpoint's form the call takes (`Config::form`, `MARINER_PAGE_FORM`)
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PageForm {
    /// The pipe: the page as the call's body, the answer the page itself, copied as it arrives (streamed when asked)
    #[default]
    Pipe,
    /// The JSON form: the page in a JSON object, the answer one (each island's outcome in it), read whole: buffered
    /// only
    Json,
}

impl PageForm {
    /// The form's name, as `MARINER_PAGE_FORM` says it: `pipe`, `json`
    pub fn as_str(self) -> &'static str {
        match self {
            PageForm::Pipe => "pipe",
            PageForm::Json => "json",
        }
    }
}

/// Where the render service is and what goes to it.
///
/// `url` is the render endpoint (`…/_mariner/render`, `MARINER_RENDER_URL`); the page endpoint is its sibling, the
/// trailing `/render` replaced with `/page`. Empty: nothing is rendered on the server, the islands mount in the
/// browser. `secret` (`MARINER_RENDER_SECRET`) goes as `Authorization: Bearer`, `timeout` (`MARINER_RENDER_TIMEOUT`,
/// seconds) is the deadline for the answer's first byte (the JSON form: for the whole answer), `base` (`MARINER_BASE`)
/// is the page base of the apps' routes, `stream` (`MARINER_STREAM`) how the page comes back, `form`
/// (`MARINER_PAGE_FORM`) the page endpoint's form the call takes (the pipe, or the JSON form: buffered only, `stream`
/// ignored), `proxy` (`MARINER_PROXY`) says Mariner is in front of every request (it renders the page itself).
/// `forward_cookies`: the cookies of the forwarded `Cookie` header (`None`: all).
#[derive(Clone, Debug)]
pub struct Config {
    pub url: String,
    pub secret: String,
    pub timeout: Duration,
    pub base: String,
    pub stream: StreamMode,
    pub form: PageForm,
    pub proxy: bool,
    pub forward_headers: Vec<String>,
    pub forward_cookies: Option<Vec<String>>,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            url: String::new(),
            secret: String::new(),
            timeout: DEFAULT_TIMEOUT,
            base: String::new(),
            stream: StreamMode::Buffered,
            form: PageForm::Pipe,
            proxy: false,
            forward_headers: DEFAULT_FORWARD_HEADERS.iter().map(|name| name.to_string()).collect(),
            forward_cookies: None,
        }
    }
}

/// `MARINER_RENDER_TIMEOUT`'s seconds; empty, not a number or not positive: [`DEFAULT_TIMEOUT`]
pub fn seconds(value: &str) -> Duration {
    match value.trim().parse::<f64>() {
        Ok(seconds) if seconds > 0.0 && seconds < 1e6 => Duration::from_secs_f64(seconds),
        _ => DEFAULT_TIMEOUT,
    }
}

/// `MARINER_STREAM` as the Laravel package reads its stream setting: `in-order` is [`StreamMode::InOrder`];
/// `any-order`, `stream` or a true value (`1`, `true`, `on`, `yes`) [`StreamMode::AnyOrder`]; anything else
/// [`StreamMode::Buffered`]
pub fn stream_mode(value: &str) -> StreamMode {
    match value.trim().to_lowercase().as_str() {
        "in-order" => StreamMode::InOrder,
        "any-order" | "stream" => StreamMode::AnyOrder,
        text if truthy(text) => StreamMode::AnyOrder,
        _ => StreamMode::Buffered,
    }
}

/// `MARINER_PAGE_FORM`: `json` (in any case) is [`PageForm::Json`]; `pipe`, nothing or anything else
/// [`PageForm::Pipe`] (`Config::from_vars` warns about anything else)
pub fn page_form(value: &str) -> PageForm {
    named_form(value).unwrap_or_default()
}

// The form a value names: none for a value that is no form
fn named_form(value: &str) -> Option<PageForm> {
    match value.trim().to_lowercase().as_str() {
        "" | "pipe" => Some(PageForm::Pipe),
        "json" => Some(PageForm::Json),
        _ => None,
    }
}

fn truthy(value: &str) -> bool {
    matches!(value.trim().to_lowercase().as_str(), "1" | "true" | "on" | "yes")
}

impl Config {
    /// The settings the environment gives, with the Laravel package's names
    pub fn from_env() -> Self {
        Self::from_vars(|name| std::env::var(name).ok())
    }

    /// The settings `var` gives (a variable's value by name). A `MARINER_PAGE_FORM` that is no form is the pipe, with
    /// one warning (`tracing::warn!`).
    pub fn from_vars(var: impl Fn(&str) -> Option<String>) -> Self {
        let text = |name: &str| var(name).unwrap_or_default().trim().to_string();
        let form = text("MARINER_PAGE_FORM");
        if named_form(&form).is_none() {
            tracing::warn!("Mariner: MARINER_PAGE_FORM={form} is not a form (pipe, json); the pipe is used");
        }
        Config {
            url: text("MARINER_RENDER_URL"),
            secret: text("MARINER_RENDER_SECRET"),
            timeout: seconds(&text("MARINER_RENDER_TIMEOUT")),
            base: text("MARINER_BASE"),
            stream: stream_mode(&text("MARINER_STREAM")),
            form: page_form(&form),
            proxy: truthy(&text("MARINER_PROXY")),
            ..Config::default()
        }
    }

    /// The page endpoint: the render endpoint's trailing `/render` replaced with `/page`; `None` when `url` is empty
    /// or ends otherwise (a failure: the islands mount in the browser)
    pub fn page_url(&self) -> Option<String> {
        let url = self.url.trim().trim_end_matches('/');
        url.strip_suffix("/render").map(|start| format!("{start}/page"))
    }

    /// The request headers that go with the page (names lower case): those `forward_headers` lists, the `Cookie`
    /// header with only the cookies `forward_cookies` names (all when `None`); empty values left out
    pub fn forwarded(&self, headers: &HeaderMap) -> BTreeMap<String, String> {
        let mut forwarded = BTreeMap::new();
        for name in &self.forward_headers {
            let name = name.trim().to_lowercase();
            if name.is_empty() {
                continue;
            }
            let values: Vec<&str> =
                headers.get_all(name.as_str()).iter().filter_map(|value| value.to_str().ok()).collect();
            let mut value = values.join(if name == "cookie" { "; " } else { ", " });
            if name == "cookie"
                && let Some(names) = &self.forward_cookies
            {
                value = value
                    .split(';')
                    .map(str::trim)
                    .filter(|pair| {
                        let cookie = pair.split('=').next().unwrap_or_default().trim();
                        names.iter().any(|wanted| wanted == cookie)
                    })
                    .collect::<Vec<_>>()
                    .join("; ");
            }
            if !value.is_empty() {
                forwarded.insert(name, value);
            }
        }
        forwarded
    }
}
