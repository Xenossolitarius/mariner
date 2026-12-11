//! A proxy in the environment (`HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, lower case too) is never used: hyper-util's
//! client reads none, and a call over the socket connects to the socket. The only test of this binary: it sets the
//! process's environment.
#![cfg(unix)]

mod common;

use bytes::Bytes;
use http::HeaderMap;
use mariner::{Config, PageForm};

#[tokio::test]
async fn a_proxy_in_the_environment_is_not_used() {
    // The fakes started first, without the bogus proxy in their environment
    let (url, socket) = socket_fixture!();
    let tcp = fixture_url!();
    for name in ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"] {
        // SAFETY: the only test of this binary, before any call: no other thread reads the environment
        unsafe { std::env::set_var(name, "http://127.0.0.1:9") };
    }
    for name in ["NO_PROXY", "no_proxy"] {
        // SAFETY: as above
        unsafe { std::env::remove_var(name) };
    }
    for form in [PageForm::Pipe, PageForm::Json] {
        let configs = [
            ("socket", Config { socket: Some(socket.clone()), form, ..Config::default() }, url.as_str()),
            ("tcp", Config { form, ..Config::default() }, tcp.as_str()),
        ];
        for (transport, config, url) in configs {
            let (pages, warnings) = common::pages(url, config);
            let mut headers = HeaderMap::new();
            headers.insert("content-type", "text/html; charset=utf-8".parse().unwrap());
            let page = Bytes::from_static(common::PAGE.as_bytes());
            let html = pages.render(page, &mut headers, "http://shop.example/", &HeaderMap::new()).await;
            let html = String::from_utf8(html.to_vec()).unwrap();
            assert!(html.contains(r#"<fixture-render app="cart">"#), "{form:?} {transport}: {html}");
            assert!(warnings.lines().is_empty(), "{form:?} {transport}: {:?}", warnings.lines());
            if transport == "socket" {
                assert_eq!(common::echo_of(&html)["socket"]["host"], "localhost");
            }
        }
    }
}
