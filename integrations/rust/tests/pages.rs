mod common;

use std::time::{Duration, Instant};

use bytes::Bytes;
use http::{HeaderMap, HeaderValue, Method, StatusCode};
use mariner::{Config, IslandOptions, Pages, cargo, is_page, island, merged_vary};
use serde_json::json;

const URL: &str = "https://shop.example/product/1?color=red";

fn headers(pairs: &[(&'static str, &str)]) -> HeaderMap {
    let mut map = HeaderMap::new();
    for (name, value) in pairs {
        map.append(*name, HeaderValue::from_str(value).unwrap());
    }
    map
}

fn visitor() -> HeaderMap {
    headers(&[
        ("cookie", "session=abc; mariner_release=cart@v2; theme=dark"),
        ("accept-language", "hr, en;q=0.8"),
        ("user-agent", "cargo test"),
        ("mariner-release", "cart@v2"),
        ("x-private", "not forwarded"),
    ])
}

fn response_headers(page: &str) -> HeaderMap {
    headers(&[
        ("content-type", "text/html; charset=utf-8"),
        ("content-length", &page.len().to_string()),
        ("cache-control", "private, max-age=60"),
        ("vary", "Accept-Encoding"),
        ("set-cookie", "session=abc; Path=/"),
    ])
}

async fn render(pages: &Pages, page: &str, headers: &mut HeaderMap, request: &HeaderMap) -> String {
    let body = pages.render(Bytes::copy_from_slice(page.as_bytes()), headers, URL, request).await;
    String::from_utf8(body.to_vec()).unwrap()
}

fn get<'a>(headers: &'a HeaderMap, name: &str) -> &'a str {
    headers.get(name).map(|value| value.to_str().unwrap()).unwrap_or("")
}

fn all(headers: &HeaderMap, name: &str) -> Vec<String> {
    headers.get_all(name).iter().map(|value| value.to_str().unwrap().to_string()).collect()
}

#[tokio::test]
async fn the_answer_is_applied() {
    let url = fixture_url!();
    let (pages, warnings) = common::pages(&url, Config::default());
    let mut response = response_headers(common::PAGE);
    let html = render(&pages, common::PAGE, &mut response, &visitor()).await;
    assert!(
        html.contains(
            r#"<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" src="/fixture/cart/navigator.js">"#
        ),
        "{html}"
    );
    assert!(html.contains(r#"<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>"#));
    assert!(html.find(r#"data-mariner-css="cart""#).unwrap() < html.find("</head>").unwrap());
    // The request had no seed: the fake drew one
    assert_eq!(get(&response, "cache-control"), "no-store, private");
    assert_eq!(get(&response, "vary"), "Accept-Encoding, Cookie");
    assert_eq!(
        all(&response, "set-cookie"),
        ["session=abc; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"]
    );
    assert_eq!(get(&response, "content-length"), html.len().to_string());
    assert_eq!(get(&response, "content-type"), "text/html; charset=utf-8");
    assert!(warnings.lines().is_empty());
}

#[tokio::test]
async fn what_the_call_sends() {
    let url = fixture_url!();
    let (pages, _) = common::pages(&url, Config { base: "/shop".into(), ..Config::default() });
    let mut response = response_headers(common::PAGE);
    response.insert("content-security-policy", HeaderValue::from_static("script-src 'nonce-r4nd0m' 'strict-dynamic'"));
    let mut request = visitor();
    request.insert(
        "cookie",
        HeaderValue::from_static("session=abc; mariner_release=cart@v2; theme=dark; mariner_seed=s1"),
    );
    let html = render(&pages, common::PAGE, &mut response, &request).await;
    let echo = common::echo_of(&html);
    assert_eq!(
        echo["request"],
        json!({"url": URL, "headers": {
            "cookie": "session=abc; mariner_release=cart@v2; theme=dark; mariner_seed=s1",
            "mariner-release": "cart@v2", "accept-language": "hr, en;q=0.8", "user-agent": "cargo test"
        }})
    );
    assert_eq!(
        echo["headers"],
        json!({
            "cache-control": "private, max-age=60",
            "content-security-policy": "script-src 'nonce-r4nd0m' 'strict-dynamic'",
            "vary": "Accept-Encoding"
        })
    );
    assert_eq!(echo["base"], "/shop");
    assert_eq!(echo["authorization"], format!("Bearer {}", common::SECRET));
    assert!(html.contains(r#"id="fixture-echo" nonce="r4nd0m""#));
    // A returning visitor: no cookie drawn, the page's private kept
    assert_eq!(get(&response, "cache-control"), "no-cache, private");
    assert_eq!(all(&response, "set-cookie"), ["session=abc; Path=/"]);
}

#[tokio::test]
async fn forwarded_headers_and_cookies_are_configurable() {
    let url = fixture_url!();
    let config = Config {
        forward_headers: vec!["Cookie".into(), "X-Private".into()],
        forward_cookies: Some(vec!["mariner_release".into(), "mariner_seed".into()]),
        ..Config::default()
    };
    let (pages, _) = common::pages(&url, config);
    let html = render(&pages, common::PAGE, &mut response_headers(common::PAGE), &visitor()).await;
    assert_eq!(
        common::echo_of(&html)["request"]["headers"],
        json!({"cookie": "mariner_release=cart@v2", "x-private": "not forwarded"})
    );
    // Cookie headers in several fields (HTTP/2) are one
    let split = headers(&[("cookie", "a=1"), ("cookie", "mariner_seed=s")]);
    assert_eq!(Config::default().forwarded(&split).get("cookie").unwrap(), "a=1; mariner_seed=s");
}

#[tokio::test]
async fn props_and_cargo_are_read_back_by_the_endpoint() {
    let url = fixture_url!();
    let (pages, _) = common::pages(&url, Config::default());
    let title = "Fish & \"Chips\" <b> </script> \u{2028} é 漢字";
    let options = IslandOptions { fallback: "Loading".into(), id: Some("cart-1".into()), ..Default::default() };
    let page = format!(
        "<!doctype html><html><head>{}</head><body>{}</body></html>",
        cargo("cart", &json!({"tip": title}), None).unwrap(),
        island("cart", &json!({"title": title}), &options).unwrap()
    );
    let html = render(&pages, &page, &mut response_headers(&page), &visitor()).await;
    let echo = common::echo_of(&html);
    assert_eq!(echo["islands"], json!([{"app": "cart", "id": "cart-1", "props": {"title": title}}]));
    assert_eq!(echo["cargo"], json!({"cart": {"tip": title}}));
}

#[tokio::test]
async fn the_islands_left_to_the_browser_are_logged() {
    let url = fixture_url!();
    let (pages, warnings) = common::pages(&url, Config::default());
    let broken = IslandOptions { fallback: "fallback".into(), id: Some("b-1".into()), ..Default::default() };
    let page = format!(
        "<html><head></head><body>{}{}</body></html>",
        island("broken-cart", &json!({}), &broken).unwrap(),
        island("cart", &json!({}), &IslandOptions::default()).unwrap()
    );
    let html = render(&pages, &page, &mut response_headers(&page), &visitor()).await;
    assert!(html.contains(r#"<mariner-island name="broken-cart""#));
    assert!(html.contains(r#"<fixture-render app="cart">"#));
    assert_eq!(
        warnings.lines(),
        ["Mariner: islands left to the browser: broken-cart (b-1): fixture: broken-cart failed"]
    );
}

#[tokio::test]
async fn no_call_without_an_island() {
    // The URL would fail: no call is made
    let (pages, warnings) =
        common::pages("", Config { url: "http://127.0.0.1:1/_mariner/render".into(), ..Config::default() });
    let page = "<html><body><p>No islands</p></body></html>";
    let mut response = response_headers(page);
    assert_eq!(render(&pages, page, &mut response, &visitor()).await, page);
    assert_eq!(get(&response, "cache-control"), "private, max-age=60");
    assert!(warnings.lines().is_empty());
    // In any case
    let upper = r#"<html><body><MARINER-ISLAND ssr name="cart"></MARINER-ISLAND></body></html>"#;
    render(&pages, upper, &mut response_headers(upper), &visitor()).await;
    assert_eq!(warnings.lines().len(), 1);
}

#[tokio::test]
async fn proxy_mode() {
    let proxying = Pages::new(Config { base: "/shop".into(), ..Config::default() });
    assert!(!proxying.proxied(&visitor()));
    assert!(proxying.proxied(&headers(&[("mariner-proxy", "1")])));
    assert!(Pages::new(Config { proxy: true, ..Config::default() }).proxied(&visitor()));
    let mut page = response_headers("");
    proxying.for_proxy(&mut page);
    assert_eq!(get(&page, "mariner-base"), "/shop");
    let mut own = headers(&[("content-type", "text/html"), ("mariner-base", "/own")]);
    proxying.for_proxy(&mut own);
    assert_eq!(all(&own, "mariner-base"), ["/own"]);
    let mut data = headers(&[("content-type", "application/json")]);
    proxying.for_proxy(&mut data);
    assert!(!data.contains_key("mariner-base"));
    let mut none = headers(&[("content-type", "text/html")]);
    Pages::new(Config::default()).for_proxy(&mut none);
    assert!(!none.contains_key("mariner-base"));
}

#[test]
fn which_responses_are_pages() {
    let page = |method: Method, status: u16, pairs: &[(&'static str, &str)]| {
        is_page(&method, StatusCode::from_u16(status).unwrap(), &headers(pairs))
    };
    assert!(page(Method::GET, 200, &[("content-type", "text/html; charset=utf-8")]));
    assert!(page(Method::POST, 200, &[]));
    assert!(page(
        Method::GET,
        200,
        &[("content-type", "TEXT/HTML"), ("content-encoding", "identity"), ("accept-ranges", "none")]
    ));
    assert!(!page(Method::HEAD, 200, &[("content-type", "text/html")]));
    assert!(!page(Method::GET, 404, &[("content-type", "text/html")]));
    assert!(!page(Method::GET, 200, &[("content-type", "application/json")]));
    assert!(!page(
        Method::GET,
        200,
        &[("content-type", "text/html"), ("content-disposition", "attachment; filename=a.html")]
    ));
    assert!(!page(Method::GET, 200, &[("content-type", "text/html"), ("content-encoding", "gzip")]));
    assert!(!page(Method::GET, 200, &[("content-type", "text/html"), ("accept-ranges", "bytes")]));
}

#[test]
fn vary_is_merged() {
    assert_eq!(merged_vary("", "Cookie"), "Cookie");
    assert_eq!(merged_vary("Accept-Encoding", "Cookie"), "Accept-Encoding, Cookie");
    assert_eq!(merged_vary("cookie", "Cookie, Accept"), "cookie, Accept");
    assert_eq!(merged_vary("*", "Cookie"), "*");
}

fn closed_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
}

#[tokio::test]
async fn a_failure_leaves_the_islands_to_the_browser() {
    let url = fixture_url!();
    let failures: Vec<(&str, Config, &str, &str)> = vec![
        ("no URL", Config { url: "-".into(), ..Config::default() }, "", "MARINER_RENDER_URL is not set"),
        (
            "not /render",
            Config { url: "http://127.0.0.1:1/_mariner/other".into(), ..Config::default() },
            "",
            "MARINER_RENDER_URL does not end with /render",
        ),
        (
            "https",
            Config { url: "https://127.0.0.1:1/_mariner/render".into(), ..Config::default() },
            "",
            "MARINER_RENDER_URL is not an http:// URL",
        ),
        (
            "a closed port",
            Config { url: format!("http://127.0.0.1:{}/_mariner/render", closed_port()), ..Config::default() },
            "",
            "the page endpoint did not answer (",
        ),
        (
            "a 500",
            Config::default(),
            "<!-- fixture:status=500 -->",
            "the page endpoint answered 500: fixture: status 500",
        ),
        ("bad JSON", Config::default(), "<!-- fixture:bad-json -->", "the answer is not JSON"),
        ("no html", Config::default(), "<!-- fixture:bad-answer -->", "the answer has no html"),
        (
            "a wrong secret",
            Config { secret: "wrong".into(), ..Config::default() },
            "",
            "the page endpoint answered 401",
        ),
        (
            "a bad base",
            Config { base: "//elsewhere".into(), ..Config::default() },
            "",
            "MARINER_BASE is not a path starting with /: //elsewhere",
        ),
        ("a charset it cannot read", Config::default(), "", "the page's charset shift_jis is not one Mariner reads"),
    ];
    for (failure, config, marker, reason) in failures {
        let (pages, warnings) = common::pages(&url, config);
        let page = common::PAGE.replace("</body>", &format!("{marker}</body>"));
        let mut response = response_headers(&page);
        if failure == "a charset it cannot read" {
            response.insert("content-type", HeaderValue::from_static("text/html; charset=Shift_JIS"));
        }
        let html = render(&pages, &page, &mut response, &visitor()).await;
        assert!(html.contains(r#"<mariner-island name="cart" props="#), "{failure}: {html}");
        assert!(!html.contains("ssr"), "{failure}");
        assert_eq!(get(&response, "content-length"), html.len().to_string(), "{failure}");
        assert_eq!(get(&response, "cache-control"), "private, max-age=60", "{failure}");
        assert_eq!(all(&response, "set-cookie"), ["session=abc; Path=/"], "{failure}");
        let lines = warnings.lines();
        assert_eq!(lines.len(), 1, "{failure}: {lines:?}");
        assert!(lines[0].starts_with("Mariner: the page endpoint failed, the page's islands render in the browser: "));
        assert!(lines[0].contains(reason), "{failure}: {}", lines[0]);
    }
}

#[tokio::test]
async fn the_timeout() {
    let url = fixture_url!();
    let (pages, warnings) = common::pages(&url, Config { timeout: Duration::from_millis(300), ..Config::default() });
    let page = common::PAGE.replace("</body>", "<!-- fixture:delay=1500 --></body>");
    let started = Instant::now();
    let html = render(&pages, &page, &mut response_headers(&page), &visitor()).await;
    assert!(started.elapsed() < Duration::from_millis(1200));
    assert!(html.contains(r#"<mariner-island name="cart""#));
    assert!(warnings.lines()[0].contains("the page endpoint did not answer within 0.3 s"), "{:?}", warnings.lines());
}

#[tokio::test]
async fn a_page_in_another_charset() {
    let url = fixture_url!();
    let (pages, _) = common::pages(&url, Config::default());
    let island = island("cart", &json!({}), &IslandOptions::default()).unwrap();
    let mut latin = b"<html><head></head><body><p>Caf\xe9</p>".to_vec();
    latin.extend_from_slice(island.as_bytes());
    latin.extend_from_slice(b"</body></html>");
    let mut response = headers(&[("content-type", "text/html; charset=iso-8859-1")]);
    let body = pages.render(Bytes::from(latin), &mut response, URL, &visitor()).await;
    assert!(body.windows(11).any(|window| window == b"<p>Caf\xe9</p>"));
    assert!(String::from_utf8_lossy(&body).contains(r#"<fixture-render app="cart">"#));
    assert_eq!(get(&response, "content-length"), body.len().to_string());
}

#[test]
fn the_page_url_and_the_environment() {
    let page_url = |url: &str| Config { url: url.into(), ..Config::default() }.page_url();
    assert_eq!(
        page_url("http://localhost:4951/_mariner/render/").as_deref(),
        Some("http://localhost:4951/_mariner/page")
    );
    assert_eq!(page_url("http://localhost:4951/_mariner/renderer"), None);
    assert_eq!(page_url(""), None);
    let config = Config::from_vars(|name| {
        Some(
            match name {
                "MARINER_RENDER_URL" => " http://mariner/_mariner/render ",
                "MARINER_RENDER_SECRET" => "s",
                "MARINER_RENDER_TIMEOUT" => "2.5",
                "MARINER_BASE" => "/shop",
                "MARINER_PROXY" => "Yes",
                _ => return None,
            }
            .to_string(),
        )
    });
    assert_eq!(
        (config.url.as_str(), config.secret.as_str(), config.timeout, config.base.as_str(), config.proxy),
        ("http://mariner/_mariner/render", "s", Duration::from_millis(2500), "/shop", true)
    );
    assert_eq!(config.forward_headers, ["cookie", "mariner-release", "accept-language", "user-agent"]);
    assert_eq!(config.forward_cookies, None);
    assert_eq!(mariner::seconds("soon"), mariner::DEFAULT_TIMEOUT);
    assert_eq!(mariner::seconds("-1"), mariner::DEFAULT_TIMEOUT);
    assert!(!Config::from_vars(|name| (name == "MARINER_PROXY").then(|| "0".to_string())).proxy);
}
