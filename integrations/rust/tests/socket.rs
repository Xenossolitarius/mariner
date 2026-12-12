//! The calls over a Unix domain socket (`Config::socket`, `MARINER_RENDER_SOCKET`): the fake page endpoint started a
//! second time with `--socket`, its echo's `socket` (the call's `Host` header, the number of the connection it came on)
#![cfg(unix)]

mod common;

use std::future::IntoFuture;
use std::os::fd::{AsFd, BorrowedFd, RawFd};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use axum::Router;
use bytes::Bytes;
use http::{HeaderMap, HeaderValue, StatusCode, header};
use http_body::Body;
use http_body_util::BodyExt;
use mariner::{Config, DEFAULT_SOCKET_BUFFER, IslandOptions, PageForm, Pages, SocketBuffer, StreamMode, island};
use serde_json::json;
use socket2::{SockAddr, SockRef};

const URL: &str = "https://shop.example/product/1?color=red";
// Both forms of the page endpoint
const FORMS: [PageForm; 2] = [PageForm::Pipe, PageForm::Json];

fn response_headers(page: &str) -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert("content-type", HeaderValue::from_static("text/html; charset=utf-8"));
    headers.insert("content-length", HeaderValue::from_str(&page.len().to_string()).unwrap());
    headers.insert("cache-control", HeaderValue::from_static("private, max-age=60"));
    headers.append("set-cookie", HeaderValue::from_static("session=abc; Path=/"));
    headers
}

async fn render(pages: &Pages, page: &str, headers: &mut HeaderMap) -> String {
    let body = pages.render(Bytes::copy_from_slice(page.as_bytes()), headers, URL, &HeaderMap::new()).await;
    String::from_utf8(body.to_vec()).unwrap()
}

fn get<'a>(headers: &'a HeaderMap, name: &str) -> &'a str {
    headers.get(name).map(|value| value.to_str().unwrap()).unwrap_or("")
}

// The core for the fake on its socket (`url` the URL it keeps)
fn over(url: &str, socket: &Path, config: Config) -> (Pages, common::Warnings) {
    common::pages(url, Config { socket: Some(socket.to_path_buf()), ..config })
}

#[tokio::test]
async fn a_call_goes_over_the_socket() {
    let (url, socket) = socket_fixture!();
    assert_eq!(url, "http://localhost/mariner/_mariner/render");
    for form in FORMS {
        let (pages, warnings) = over(&url, &socket, Config { form, ..Config::default() });
        let mut response = response_headers(common::PAGE);
        let html = render(&pages, common::PAGE, &mut response).await;
        assert!(
            html.contains(r#"<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>"#),
            "{form:?}: {html}"
        );
        let echo = common::echo_of(&html);
        // The URL's host goes as the Host header, the socket says where to connect
        assert_eq!(echo["socket"]["host"], "localhost", "{form:?}");
        assert_eq!(echo["request"]["url"], URL);
        assert_eq!(echo["authorization"], format!("Bearer {}", common::SECRET));
        assert_eq!(get(&response, "cache-control"), "no-store, private", "{form:?}");
        assert_eq!(get(&response, "content-length"), html.len().to_string());
        assert!(warnings.lines().is_empty(), "{form:?}: {:?}", warnings.lines());
    }
}

#[tokio::test]
async fn the_host_header_is_the_urls() {
    let (url, socket) = socket_fixture!();
    for host in ["localhost:3000", "render.internal", "127.0.0.1:1"] {
        let url = url.replace("localhost", host);
        let (pages, warnings) = over(&url, &socket, Config::default());
        let html = render(&pages, common::PAGE, &mut response_headers(common::PAGE)).await;
        assert_eq!(common::echo_of(&html)["socket"]["host"], host);
        assert!(warnings.lines().is_empty(), "{host}: {:?}", warnings.lines());
    }
}

#[tokio::test]
async fn a_streamed_page_over_the_socket() {
    let (url, socket) = socket_fixture!();
    for stream in [StreamMode::InOrder, StreamMode::AnyOrder] {
        let (pages, warnings) = over(&url, &socket, Config { stream, ..Config::default() });
        let mut response = response_headers(common::PAGE);
        let body = Bytes::from_static(common::PAGE.as_bytes());
        let page = pages.pipe(body, &mut response, URL, &HeaderMap::new()).await;
        assert_eq!(get(&response, "cache-control"), "no-store, private", "{stream:?}");
        assert_eq!(get(&response, "x-accel-buffering"), "no");
        assert!(!response.contains_key("content-length"), "{stream:?}");
        assert_eq!(page.size_hint().exact(), None);
        let html = String::from_utf8(page.collect().await.unwrap().to_bytes().to_vec()).unwrap();
        assert!(html.contains(r#"<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>"#), "{html}");
        let echo = common::echo_of(&html);
        assert_eq!(echo["stream"], stream.as_str());
        assert_eq!(echo["socket"]["host"], "localhost");
        assert!(warnings.lines().is_empty(), "{:?}", warnings.lines());
    }
}

#[tokio::test]
async fn calls_reuse_a_kept_connection() {
    let (url, socket) = socket_fixture!();
    // A page of many reads: one left half read would close the connection
    let login = island("redirect-login", &json!({"to": "/login"}), &IslandOptions::default()).unwrap()
        + &"<p>filler</p>\n".repeat(50_000);
    for form in FORMS {
        let (pages, warnings) = over(&url, &socket, Config { form, island_redirects: true, ..Config::default() });
        let mut connections = Vec::new();
        for _ in 0..3 {
            let html = render(&pages, common::PAGE, &mut response_headers(common::PAGE)).await;
            connections.push(common::echo_of(&html)["socket"]["connection"].as_u64().unwrap());
            // The connection goes back to the pool once its answer was read (a task of hyper's): a moment for it
            tokio::time::sleep(Duration::from_millis(50)).await;
            // An island's redirect, its answer's page read and left: the connection goes back too
            let page = Bytes::from(login.clone());
            let redirect = pages.pipe(page, &mut response_headers(&login), URL, &HeaderMap::new()).await;
            assert_eq!(redirect.status(), StatusCode::FOUND, "{form:?}");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert_eq!(connections, [connections[0]; 3], "{form:?}");
        // Another core has a pool of its own
        let (other, _) = over(&url, &socket, Config { form, ..Config::default() });
        let html = render(&other, common::PAGE, &mut response_headers(common::PAGE)).await;
        assert_ne!(common::echo_of(&html)["socket"]["connection"], connections[0], "{form:?}");
        assert!(warnings.lines().is_empty(), "{form:?}: {:?}", warnings.lines());
    }
}

#[tokio::test]
async fn a_socket_that_does_not_answer_leaves_the_islands_to_the_browser() {
    let (url, _) = socket_fixture!();
    // A socket file nothing listens on: the connection refused
    let stale = common::socket_path("stale");
    let _ = std::fs::remove_file(&stale);
    drop(std::os::unix::net::UnixListener::bind(&stale).unwrap());
    let failures = [
        ("no such file", common::socket_path("missing"), "No such file or directory"),
        ("refused", stale.clone(), "Connection refused"),
    ];
    for form in FORMS {
        for (failure, socket, reason) in &failures {
            let (pages, warnings) = over(&url, socket, Config { form, ..Config::default() });
            let mut response = response_headers(common::PAGE);
            let html = render(&pages, common::PAGE, &mut response).await;
            assert!(html.contains(r#"<mariner-island name="cart" props="#), "{form:?} {failure}: {html}");
            assert!(!html.contains("ssr"), "{form:?} {failure}");
            assert_eq!(get(&response, "content-length"), html.len().to_string());
            assert_eq!(get(&response, "cache-control"), "private, max-age=60");
            let lines = warnings.lines();
            assert_eq!(lines.len(), 1, "{form:?} {failure}: {lines:?}");
            let expected = format!(
                "Mariner: the page endpoint failed, the page's islands render in the browser: the page endpoint did not \
                 answer ({}: {reason}",
                socket.display()
            );
            assert!(lines[0].starts_with(&expected), "{form:?} {failure}: {}", lines[0]);
        }
    }
    std::fs::remove_file(&stale).unwrap();
}

#[tokio::test]
async fn the_timeout_over_the_socket() {
    let (url, socket) = socket_fixture!();
    for form in FORMS {
        let (pages, warnings) =
            over(&url, &socket, Config { timeout: Duration::from_millis(300), form, ..Config::default() });
        let page = common::PAGE.replace("</body>", "<!-- fixture:delay=1500 --></body>");
        let started = Instant::now();
        let html = render(&pages, &page, &mut response_headers(&page)).await;
        assert!(started.elapsed() < Duration::from_millis(1200), "{form:?}");
        assert!(html.contains(r#"<mariner-island name="cart""#));
        let lines = warnings.lines();
        assert!(lines[0].contains("the page endpoint did not answer within 0.3 s"), "{form:?}: {lines:?}");
    }
}

#[test]
fn the_socket_setting() {
    assert_eq!(Config::default().socket, None);
    let socket = |value: Option<&str>| {
        Config::from_vars(|name| (name == "MARINER_RENDER_SOCKET").then_some(value).flatten().map(str::to_string))
            .socket
    };
    assert_eq!(socket(Some("/run/mariner/m.sock")), Some(PathBuf::from("/run/mariner/m.sock")));
    assert_eq!(socket(Some(" /run/mariner/m.sock ")), Some(PathBuf::from("/run/mariner/m.sock")));
    assert_eq!(socket(Some("")), None);
    assert_eq!(socket(Some("  ")), None);
    assert_eq!(socket(None), None);
}

#[tokio::test]
async fn an_empty_socket_path_is_tcp() {
    let url = fixture_url!();
    let (pages, warnings) = common::pages(&url, Config { socket: Some(PathBuf::new()), ..Config::default() });
    let html = render(&pages, common::PAGE, &mut response_headers(common::PAGE)).await;
    assert!(html.contains(r#"<fixture-render app="cart">"#), "{html}");
    // The fake on a port echoes no socket
    assert_eq!(common::echo_of(&html).get("socket"), None);
    assert!(warnings.lines().is_empty(), "{:?}", warnings.lines());
}

#[test]
fn the_socket_buffer_setting() {
    assert_eq!(Config::default().socket_buffer, SocketBuffer::Default);
    assert_eq!(SocketBuffer::Default.size(), Some(DEFAULT_SOCKET_BUFFER));
    assert_eq!(DEFAULT_SOCKET_BUFFER, 131072);
    assert_eq!((SocketBuffer::Off.size(), SocketBuffer::Size(4096).size()), (None, Some(4096)));
    let config = |value: Option<&str>| {
        common::traced(|| {
            Config::from_vars(|name| value.filter(|_| name == "MARINER_RENDER_SOCKET_BUFFER").map(str::to_string))
        })
    };
    let values = [
        (None, SocketBuffer::Default),
        (Some(""), SocketBuffer::Default),
        (Some("  "), SocketBuffer::Default),
        (Some("0"), SocketBuffer::Off),
        (Some("off"), SocketBuffer::Off),
        (Some(" OFF "), SocketBuffer::Off),
        (Some("None"), SocketBuffer::Off),
        (Some("false"), SocketBuffer::Off),
        (Some("No"), SocketBuffer::Off),
        (Some("131072"), SocketBuffer::Size(131072)),
        (Some("1024"), SocketBuffer::Size(1024)),
        (Some("128k"), SocketBuffer::Size(131072)),
        (Some("128K"), SocketBuffer::Size(131072)),
        (Some("256kb"), SocketBuffer::Size(262144)),
        (Some("64KiB"), SocketBuffer::Size(65536)),
        (Some("1m"), SocketBuffer::Size(1 << 20)),
        (Some("2MB"), SocketBuffer::Size(2 << 20)),
        (Some("4mib"), SocketBuffer::Size(4 << 20)),
        (Some(" 512 k "), SocketBuffer::Size(512 << 10)),
    ];
    for (value, buffer) in values {
        let (config, lines) = config(value);
        assert_eq!(config.socket_buffer, buffer, "{value:?}");
        assert!(lines.is_empty(), "{value:?}: {lines:?}");
    }
    // Anything else: one warning naming the variable and the value, then the default
    for value in ["1023", "1k1", "12q", "-5", "1.5m", "k", "128 kilobytes", "1g", "2048m", "99999999999999999999"] {
        let (config, lines) = config(Some(value));
        assert_eq!(config.socket_buffer, SocketBuffer::Default, "{value}");
        assert_eq!(
            lines,
            [format!(
                "Mariner: MARINER_RENDER_SOCKET_BUFFER={value} is not a size (bytes, 128k, 1m; at least 1024; or off); \
                 128 KiB is used"
            )]
        );
    }
    assert_eq!(mariner::socket_buffer(" 128k "), SocketBuffer::Size(131072));
    assert_eq!(mariner::socket_buffer("lots"), SocketBuffer::Default);
    // The config field over the environment
    let environment = |name: &str| (name == "MARINER_RENDER_SOCKET_BUFFER").then(|| "64k".to_string());
    assert_eq!(Config::from_vars(environment).socket_buffer, SocketBuffer::Size(65536));
    let config = Config { socket_buffer: SocketBuffer::Off, ..Config::from_vars(environment) };
    assert_eq!(config.socket_buffer, SocketBuffer::Off);
}

// Answers every call with a page (the body read first, so the connection is kept)
fn page_stub() -> Router {
    Router::new().fallback(|_: Bytes| async {
        ([(header::CONTENT_TYPE, "text/html; charset=utf-8")], "<!doctype html><p>rendered</p>")
    })
}

// A socket's receive and send buffers (SO_RCVBUF, SO_SNDBUF)
fn buffers(socket: &impl AsFd) -> (usize, usize) {
    let socket = SockRef::from(socket);
    (socket.recv_buffer_size().unwrap(), socket.send_buffer_size().unwrap())
}

// The buffers of this process's sockets connected to a peer `to` takes: the client's own kept connections, found by
// their file descriptors
fn connections(to: impl Fn(&SockAddr) -> bool) -> Vec<(usize, usize)> {
    let mut found = Vec::new();
    for entry in std::fs::read_dir("/dev/fd").unwrap().flatten() {
        let Ok(fd) = entry.file_name().to_string_lossy().parse::<RawFd>() else { continue };
        // SAFETY: the descriptor is only asked for its peer and its buffers: one that is no socket, or closed
        // meanwhile (the listing's own, another test's), answers an error; the ones kept are the client's open
        // connections to this test's own server
        let fd = unsafe { BorrowedFd::borrow_raw(fd) };
        if SockRef::from(&fd).peer_addr().is_ok_and(|peer| to(&peer)) {
            found.push(buffers(&fd));
        }
    }
    found
}

#[tokio::test]
async fn a_socket_connection_has_its_buffers_raised() {
    let cases =
        [("default", SocketBuffer::Default), ("size", SocketBuffer::Size(256 << 10)), ("off", SocketBuffer::Off)];
    for (case, socket_buffer) in cases {
        // A server of the test's own: the client's connections are the only ones to its socket
        let path = common::socket_path(&format!("buffer-{case}"));
        let _ = std::fs::remove_file(&path);
        let listener = tokio::net::UnixListener::bind(&path).unwrap();
        tokio::spawn(axum::serve(listener, page_stub()).into_future());
        // The OS's buffers: a plain connection's
        let plain = buffers(&std::os::unix::net::UnixStream::connect(&path).unwrap());
        let config = Config { socket: Some(path.clone()), socket_buffer, ..Config::default() };
        let (pages, warnings) = common::pages("http://localhost/mariner/_mariner/render", config);
        let html = render(&pages, common::PAGE, &mut response_headers(common::PAGE)).await;
        assert!(html.contains("<p>rendered</p>"), "{case}: {html}");
        assert!(warnings.lines().is_empty(), "{case}: {:?}", warnings.lines());
        // The connection back in the pool, still open
        tokio::time::sleep(Duration::from_millis(50)).await;
        let found = connections(|peer| peer.as_pathname() == Some(path.as_path()));
        eprintln!("{case}: the client's buffers {found:?}, a plain connection's {plain:?}");
        assert_eq!(found.len(), 1, "{case}: {found:?}");
        let (received, sent) = found[0];
        match socket_buffer.size() {
            // Raised where the OS gives less (macOS: 8 KiB), never lowered (Linux: about 208 KiB)
            Some(size) => {
                assert!(received >= plain.0 && sent >= plain.1, "{case}: {found:?} against {plain:?}");
                if cfg!(target_os = "macos") {
                    assert!(received >= size && sent >= size, "{case}: {found:?}");
                }
            }
            // The OS's
            None => assert_eq!(found[0], plain, "{case}"),
        }
        drop(pages);
        std::fs::remove_file(&path).unwrap();
    }
}

#[tokio::test]
async fn a_tcp_connection_keeps_the_os_buffers() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(axum::serve(listener, page_stub()).into_future());
    // A size above what the OS gives a TCP socket (macOS tunes them up to 4 MiB), and what setting it reads back
    let size = 6 << 20;
    let probe = socket2::Socket::new(socket2::Domain::IPV4, socket2::Type::STREAM, None).unwrap();
    probe.set_recv_buffer_size(size).unwrap();
    probe.set_send_buffer_size(size).unwrap();
    let set = buffers(&probe);
    let url = format!("http://{address}/mariner/_mariner/render");
    let config = Config { socket_buffer: SocketBuffer::Size(size), ..Config::default() };
    let (pages, warnings) = common::pages(&url, config);
    let html = render(&pages, common::PAGE, &mut response_headers(common::PAGE)).await;
    assert!(html.contains("<p>rendered</p>"), "{html}");
    assert!(warnings.lines().is_empty(), "{:?}", warnings.lines());
    tokio::time::sleep(Duration::from_millis(50)).await;
    let found = connections(|peer| peer.as_socket() == Some(address));
    eprintln!("tcp: the client's buffers {found:?}, set ones read back {set:?}");
    assert_eq!(found.len(), 1, "{found:?}");
    assert!(found[0].0 < set.0 && found[0].1 < set.1, "{found:?} against {set:?}");
}
