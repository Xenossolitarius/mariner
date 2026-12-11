//! The fake page endpoint (integrations/fixtures/page-endpoint.mjs), started once per test binary with `SECRET`; it
//! exits when its stdin closes (this process went away). Without Node the tests that need it return at once.
#![allow(dead_code)]

use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};

use mariner::{Config, Pages};

pub const SECRET: &str = "fixture-secret";
pub const PAGE: &str = concat!(
    "<!doctype html><html><head><title>Shop</title></head><body>",
    "<mariner-island ssr name=\"cart\" props=\"{&quot;count&quot;:2}\">Loading…</mariner-island>",
    "</body></html>"
);

// The child keeps its stdin open while this process runs
static FIXTURE: OnceLock<Option<(String, Mutex<Child>)>> = OnceLock::new();

fn node() -> Option<String> {
    if let Ok(node) = std::env::var("NODE")
        && !node.is_empty()
    {
        return Some(node);
    }
    std::env::split_paths(&std::env::var_os("PATH")?)
        .map(|dir| dir.join("node"))
        .find(|path| path.is_file())
        .map(|path| path.to_string_lossy().into_owned())
}

/// The fake's render URL (its page endpoint is the sibling …/_mariner/page); `None` without Node
pub fn render_url() -> Option<String> {
    FIXTURE
        .get_or_init(|| {
            let node = node()?;
            let script = concat!(env!("CARGO_MANIFEST_DIR"), "/../fixtures/page-endpoint.mjs");
            let mut child = Command::new(node)
                .args([script, "--secret", SECRET])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .expect("the fake page endpoint did not start");
            let mut line = String::new();
            BufReader::new(child.stdout.take().unwrap()).read_line(&mut line).unwrap();
            let url = line.strip_prefix("ready ").expect("the fake page endpoint did not start").trim().to_string();
            Some((url, Mutex::new(child)))
        })
        .as_ref()
        .map(|(url, _)| url.clone())
}

/// Returns from the test when Node is not there
#[macro_export]
macro_rules! fixture_url {
    () => {
        match common::render_url() {
            Some(url) => url,
            None => {
                eprintln!("node is not installed: the fake page endpoint's test is skipped");
                return;
            }
        }
    };
}

/// What the fake read from the call, from the echo script it put in the page's head
pub fn echo_of(html: &str) -> serde_json::Value {
    let start = html.find("id=\"fixture-echo\"").unwrap_or_else(|| panic!("the page has no fixture echo:\n{html}"));
    let text = &html[start..];
    let text = &text[text.find('>').unwrap() + 1..];
    serde_json::from_str(&text[..text.find("</script>").unwrap()]).unwrap()
}

/// The warnings a core logged
#[derive(Clone, Default)]
pub struct Warnings(Arc<Mutex<Vec<String>>>);

impl Warnings {
    pub fn lines(&self) -> Vec<String> {
        self.0.lock().unwrap().clone()
    }
}

/// The core for `config` against the fake (its URL and secret unless given), its warnings kept
pub fn pages(url: &str, config: Config) -> (Pages, Warnings) {
    let config = Config {
        url: if config.url.is_empty() {
            url.to_string()
        } else if config.url == "-" {
            String::new()
        } else {
            config.url
        },
        secret: if config.secret.is_empty() { SECRET.to_string() } else { config.secret },
        ..config
    };
    let warnings = Warnings::default();
    let kept = warnings.0.clone();
    (Pages::new(config).with_warn(move |line| kept.lock().unwrap().push(line.to_string())), warnings)
}
