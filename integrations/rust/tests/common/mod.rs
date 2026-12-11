//! The fake page endpoint (integrations/fixtures/page-endpoint.mjs), started once per test binary with `SECRET` (on a
//! port, and on a Unix domain socket for the socket tests); it exits when its stdin closes (this process went away),
//! removing its socket file. Without Node the tests that need it return at once.
#![allow(dead_code)]

use std::io::{BufRead, BufReader};
use std::path::PathBuf;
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
// The second one, on a socket
static SOCKET_FIXTURE: OnceLock<Option<(String, PathBuf, Mutex<Child>)>> = OnceLock::new();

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

// The fake started with `options`: its render URL and the child
fn start(node: String, options: &[&str]) -> (String, Child) {
    let script = concat!(env!("CARGO_MANIFEST_DIR"), "/../fixtures/page-endpoint.mjs");
    let mut child = Command::new(node)
        .arg(script)
        .args(["--secret", SECRET])
        .args(options)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("the fake page endpoint did not start");
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap()).read_line(&mut line).unwrap();
    let url = line.strip_prefix("ready ").expect("the fake page endpoint did not start").trim().to_string();
    (url, child)
}

/// The fake's render URL (its page endpoint is the sibling …/_mariner/page); `None` without Node
pub fn render_url() -> Option<String> {
    FIXTURE
        .get_or_init(|| {
            let (url, child) = start(node()?, &[]);
            Some((url, Mutex::new(child)))
        })
        .as_ref()
        .map(|(url, _)| url.clone())
}

/// A socket path of this test binary in the system's temp dir (`TMPDIR`): `mariner-rs-{pid}-{name}.sock`, short
/// enough for a Unix domain socket (macOS takes 103 bytes)
pub fn socket_path(name: &str) -> PathBuf {
    let path = std::env::temp_dir().join(format!("mariner-rs-{}-{name}.sock", std::process::id()));
    assert!(
        path.as_os_str().len() <= 103,
        "the socket path is too long for a Unix domain socket (set TMPDIR to a shorter dir): {}",
        path.display()
    );
    path
}

/// The fake on a Unix domain socket: its render URL (`http://localhost/mariner/_mariner/render`, the URL a backend
/// keeps) and the socket's path; `None` without Node
pub fn socket_fixture() -> Option<(String, PathBuf)> {
    SOCKET_FIXTURE
        .get_or_init(|| {
            let path = socket_path("fixture");
            let (url, child) = start(node()?, &["--socket", path.to_str().unwrap()]);
            Some((url, path, Mutex::new(child)))
        })
        .as_ref()
        .map(|(url, path, _)| (url.clone(), path.clone()))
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

/// Returns from the test when Node is not there: the fake on a socket, `(url, path)`
#[macro_export]
macro_rules! socket_fixture {
    () => {
        match common::socket_fixture() {
            Some(fixture) => fixture,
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

/// What `tracing::warn!` (any event) logged on this thread while `run` ran: each message
pub fn traced<T>(run: impl FnOnce() -> T) -> (T, Vec<String>) {
    let lines = Arc::new(Mutex::new(Vec::new()));
    let value = tracing::subscriber::with_default(Traced(lines.clone()), run);
    let lines = lines.lock().unwrap().clone();
    (value, lines)
}

// A subscriber keeping each event's message
struct Traced(Arc<Mutex<Vec<String>>>);

impl tracing::Subscriber for Traced {
    fn enabled(&self, _: &tracing::Metadata<'_>) -> bool {
        true
    }

    fn new_span(&self, _: &tracing::span::Attributes<'_>) -> tracing::span::Id {
        tracing::span::Id::from_u64(1)
    }

    fn record(&self, _: &tracing::span::Id, _: &tracing::span::Record<'_>) {}

    fn record_follows_from(&self, _: &tracing::span::Id, _: &tracing::span::Id) {}

    fn event(&self, event: &tracing::Event<'_>) {
        let mut message = String::new();
        event.record(&mut |field: &tracing::field::Field, value: &dyn std::fmt::Debug| {
            if field.name() == "message" {
                message = format!("{value:?}");
            }
        });
        self.0.lock().unwrap().push(message);
    }

    fn enter(&self, _: &tracing::span::Id) {}

    fn exit(&self, _: &tracing::span::Id) {}
}
