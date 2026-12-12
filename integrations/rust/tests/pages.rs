mod common;

use std::convert::Infallible;
use std::time::{Duration, Instant};

use axum::Router;
use axum::response::Json;
use bytes::Bytes;
use common::traced;
use futures_util::StreamExt;
use http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use http_body::Body;
use http_body_util::BodyExt;
use mariner::{Config, IslandOptions, PageForm, Pages, StreamMode, cargo, is_page, island, merged_vary};
use serde_json::json;

const URL: &str = "https://shop.example/product/1?color=red";
// Both forms of the page endpoint
const FORMS: [PageForm; 2] = [PageForm::Pipe, PageForm::Json];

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

fn has(body: &[u8], part: &[u8]) -> bool {
    body.windows(part.len()).any(|window| window == part)
}

#[tokio::test]
async fn the_answer_is_applied() {
    let url = fixture_url!();
    for form in FORMS {
        let (pages, warnings) = common::pages(&url, Config { form, ..Config::default() });
        let mut response = response_headers(common::PAGE);
        let html = render(&pages, common::PAGE, &mut response, &visitor()).await;
        assert!(
            html.contains(
                r#"<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" src="/fixture/cart/navigator.js">"#
            ),
            "{form:?}: {html}"
        );
        assert!(html.contains(r#"<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>"#));
        assert!(html.find(r#"data-mariner-css="cart""#).unwrap() < html.find("</head>").unwrap());
        // The request had no seed: the fake drew one
        assert_eq!(get(&response, "cache-control"), "no-store, private", "{form:?}");
        assert_eq!(get(&response, "vary"), "Accept-Encoding, Cookie");
        assert_eq!(
            all(&response, "set-cookie"),
            ["session=abc; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"]
        );
        assert_eq!(get(&response, "content-length"), html.len().to_string());
        assert_eq!(get(&response, "content-type"), "text/html; charset=utf-8");
        assert!(warnings.lines().is_empty(), "{form:?}");
    }
}

#[tokio::test]
async fn what_the_call_sends() {
    let url = fixture_url!();
    for form in FORMS {
        let (pages, _) = common::pages(&url, Config { base: "/shop".into(), form, ..Config::default() });
        let mut response = response_headers(common::PAGE);
        response
            .insert("content-security-policy", HeaderValue::from_static("script-src 'nonce-r4nd0m' 'strict-dynamic'"));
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
            }}),
            "{form:?}"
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
        match form {
            PageForm::Pipe => assert_eq!(echo["stream"], "buffered"),
            // The JSON form: the fake read a JSON body (it echoes no stream mode for one)
            PageForm::Json => assert_eq!(echo.get("stream"), None),
        }
        assert!(html.contains(r#"id="fixture-echo" nonce="r4nd0m""#));
        // A returning visitor: no cookie drawn, the page's private kept
        assert_eq!(get(&response, "cache-control"), "no-cache, private", "{form:?}");
        assert_eq!(all(&response, "set-cookie"), ["session=abc; Path=/"]);
    }
}

#[tokio::test]
async fn forwarded_headers_and_cookies_are_configurable() {
    let url = fixture_url!();
    for form in FORMS {
        let config = Config {
            forward_headers: vec!["Cookie".into(), "X-Private".into()],
            forward_cookies: Some(vec!["mariner_release".into(), "mariner_seed".into()]),
            form,
            ..Config::default()
        };
        let (pages, _) = common::pages(&url, config);
        let html = render(&pages, common::PAGE, &mut response_headers(common::PAGE), &visitor()).await;
        // The visitor's headers exactly: no User-Agent of hyper's
        assert_eq!(
            common::echo_of(&html)["request"]["headers"],
            json!({"cookie": "mariner_release=cart@v2", "x-private": "not forwarded"}),
            "{form:?}"
        );
    }
    // Cookie headers in several fields (HTTP/2) are one
    let split = headers(&[("cookie", "a=1"), ("cookie", "mariner_seed=s")]);
    assert_eq!(Config::default().forwarded(&split).get("cookie").unwrap(), "a=1; mariner_seed=s");
}

#[tokio::test]
async fn props_and_cargo_are_read_back_by_the_endpoint() {
    let url = fixture_url!();
    for form in FORMS {
        let (pages, _) = common::pages(&url, Config { form, ..Config::default() });
        let title = "Fish & \"Chips\" <b> </script> \u{2028} é 漢字";
        let options = IslandOptions { fallback: "Loading".into(), id: Some("cart-1".into()), ..Default::default() };
        let page = format!(
            "<!doctype html><html><head>{}</head><body>{}</body></html>",
            cargo("cart", &json!({"tip": title}), None).unwrap(),
            island("cart", &json!({"title": title}), &options).unwrap()
        );
        let html = render(&pages, &page, &mut response_headers(&page), &visitor()).await;
        let echo = common::echo_of(&html);
        assert_eq!(echo["islands"], json!([{"app": "cart", "id": "cart-1", "props": {"title": title}}]), "{form:?}");
        assert_eq!(echo["cargo"], json!({"cart": {"tip": title}}));
    }
}

#[tokio::test]
async fn the_islands_left_to_the_browser_are_logged() {
    let url = fixture_url!();
    for form in FORMS {
        let (pages, warnings) = common::pages(&url, Config { form, ..Config::default() });
        let broken = IslandOptions { fallback: "fallback".into(), id: Some("b-1".into()), ..Default::default() };
        let page = format!(
            "<html><head></head><body>{}{}</body></html>",
            island("broken-cart", &json!({}), &broken).unwrap(),
            island("cart", &json!({}), &IslandOptions::default()).unwrap()
        );
        let html = render(&pages, &page, &mut response_headers(&page), &visitor()).await;
        assert!(html.contains(r#"<mariner-island name="broken-cart""#), "{form:?}");
        assert!(html.contains(r#"<fixture-render app="cart">"#));
        assert_eq!(
            warnings.lines(),
            ["Mariner: islands left to the browser: broken-cart (b-1): fixture: broken-cart failed"],
            "{form:?}"
        );
    }
}

#[tokio::test]
async fn no_call_without_an_island() {
    for form in FORMS {
        // The URL would fail: no call is made
        let (pages, warnings) =
            common::pages("", Config { url: "http://127.0.0.1:1/_mariner/render".into(), form, ..Config::default() });
        let page = "<html><body><p>No islands</p></body></html>";
        let mut response = response_headers(page);
        assert_eq!(render(&pages, page, &mut response, &visitor()).await, page);
        assert_eq!(get(&response, "cache-control"), "private, max-age=60");
        assert!(warnings.lines().is_empty(), "{form:?}");
        // In any case
        let upper = r#"<html><body><MARINER-ISLAND ssr name="cart"></MARINER-ISLAND></body></html>"#;
        render(&pages, upper, &mut response_headers(upper), &visitor()).await;
        assert_eq!(warnings.lines().len(), 1, "{form:?}");
    }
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
    assert!(!page.contains_key("mariner-island-redirects"));
    let redirecting = Pages::new(Config { island_redirects: true, ..Config::default() });
    redirecting.for_proxy(&mut none);
    assert_eq!(all(&none, "mariner-island-redirects"), ["1"]);
    let mut off = headers(&[("content-type", "text/html"), ("mariner-island-redirects", "0")]);
    redirecting.for_proxy(&mut off);
    assert_eq!(all(&off, "mariner-island-redirects"), ["0"]);
    redirecting.for_proxy(&mut data);
    assert!(!data.contains_key("mariner-island-redirects"));
}

#[tokio::test]
async fn an_islands_redirect() {
    let url = fixture_url!();
    let login = island("redirect-login", &json!({"to": "/login"}), &IslandOptions::default()).unwrap();
    let page = common::PAGE.replace("<body>", &format!("<body>{login}"));
    for form in FORMS {
        let (pages, warnings) = common::pages(&url, Config { form, island_redirects: true, ..Config::default() });
        // `pipe` gives its status
        let mut response = response_headers(&page);
        let redirect = pages.pipe(Bytes::from(page.clone()), &mut response, URL, &visitor()).await;
        assert_eq!(redirect.status(), StatusCode::FOUND, "{form:?}");
        assert!(redirect.is_end_stream(), "{form:?}");
        assert_eq!(get(&response, "location"), "/login", "{form:?}");
        assert_eq!(get(&response, "cache-control"), "no-store", "{form:?}");
        assert_eq!(get(&response, "vary"), "Accept-Encoding", "{form:?}");
        assert!(!response.contains_key("content-type") && !response.contains_key("content-length"), "{form:?}");
        assert!(warnings.lines().is_empty(), "{form:?}: {:?}", warnings.lines());
        // `render` has none to give: the page
        let mut response = response_headers(&page);
        let html = render(&pages, &page, &mut response, &visitor()).await;
        assert!(html.contains(r#"<mariner-island name="redirect-login""#), "{form:?}: {html}");
        assert!(html.contains(r#"<fixture-render app="cart">"#), "{form:?}: {html}");
        assert!(!response.contains_key("location"), "{form:?}");
        assert_eq!(warnings.lines().len(), 1, "{form:?}: {:?}", warnings.lines());
    }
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

/// An endpoint answering every call 200 with JSON (served until the test's runtime ends)
async fn not_a_page() -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let app = Router::new().fallback(|| async { Json(json!({"html": ""})) });
    tokio::spawn(async move { axum::serve(listener, app).await });
    format!("http://{address}/_mariner/render")
}

#[tokio::test]
async fn a_failure_leaves_the_islands_to_the_browser() {
    let url = fixture_url!();
    let stub = not_a_page().await;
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
        (
            "a streamed 500",
            Config { stream: StreamMode::InOrder, ..Config::default() },
            "<!-- fixture:status=500 -->",
            "the page endpoint answered 500: fixture: status 500",
        ),
        (
            "not a page",
            Config { url: stub, ..Config::default() },
            "",
            "the answer is not a page (Content-Type: application/json)",
        ),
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
    left_to_the_browser(&url, failures).await;
}

// Each failure (its name, the core's config, a marker in the page, the reason the warning gives): the page as it was,
// its islands without ssr, its own headers, one warning
async fn left_to_the_browser(url: &str, failures: Vec<(&str, Config, &str, &str)>) {
    for (failure, config, marker, reason) in failures {
        let (pages, warnings) = common::pages(url, config);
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
    for form in FORMS {
        let config = Config { timeout: Duration::from_millis(300), form, ..Config::default() };
        let (pages, warnings) = common::pages(&url, config);
        let page = common::PAGE.replace("</body>", "<!-- fixture:delay=1500 --></body>");
        let started = Instant::now();
        let html = render(&pages, &page, &mut response_headers(&page), &visitor()).await;
        assert!(started.elapsed() < Duration::from_millis(1200), "{form:?}");
        assert!(html.contains(r#"<mariner-island name="cart""#));
        let lines = warnings.lines();
        assert!(lines[0].contains("the page endpoint did not answer within 0.3 s"), "{form:?}: {lines:?}");
    }
}

#[tokio::test]
async fn a_page_in_another_charset() {
    let url = fixture_url!();
    // In Latin-1: é a byte, 漢 a reference the fake reads as the character
    let latin = concat!(
        "<html><head></head><body><p>Caf\u{e9}</p>",
        "<mariner-island ssr name=\"cart\" props=\"{&quot;t&quot;:&quot;\u{e9} &#28450;&quot;}\"></mariner-island>",
        "</body></html>"
    );
    let latin: Vec<u8> = latin.chars().map(|character| character as u32 as u8).collect();
    let rendered = b"<fixture-render app=\"cart\">{&quot;t&quot;:&quot;\xe9 &#28450;&quot;}</fixture-render>";
    for stream in [StreamMode::Buffered, StreamMode::AnyOrder] {
        let (pages, warnings) = common::pages(&url, Config { stream, ..Config::default() });
        let mut response = headers(&[("content-type", "text/html; charset=iso-8859-1"), ("content-length", "1")]);
        let page = pages.pipe(Bytes::from(latin.clone()), &mut response, URL, &visitor()).await;
        // Written back in Latin-1: its length not the answer's
        assert!(page.is_piped());
        assert!(!response.contains_key("content-length"), "{stream:?}");
        assert_eq!(page.size_hint().exact(), None);
        let body = page.collect().await.unwrap().to_bytes();
        assert!(has(&body, b"<p>Caf\xe9</p>"), "{stream:?}");
        assert!(has(&body, rendered), "{stream:?}: {}", String::from_utf8_lossy(&body));
        assert!(warnings.lines().is_empty());
    }
    // The JSON form: the answer's page written back in Latin-1 whole, its length
    let (pages, warnings) = common::pages(&url, Config { form: PageForm::Json, ..Config::default() });
    let mut response = headers(&[("content-type", "text/html; charset=iso-8859-1"), ("content-length", "1")]);
    let page = pages.pipe(Bytes::from(latin), &mut response, URL, &visitor()).await;
    assert!(!page.is_piped());
    let length = page.size_hint().exact();
    let body = page.collect().await.unwrap().to_bytes();
    assert_eq!((get(&response, "content-length"), length), (body.len().to_string().as_str(), Some(body.len() as u64)));
    assert!(has(&body, b"<p>Caf\xe9</p>"));
    assert!(has(&body, rendered), "{}", String::from_utf8_lossy(&body));
    assert!(warnings.lines().is_empty());
    // render: the page whole, its length; the JSON form's page too
    for form in FORMS {
        let (pages, _) = common::pages(&url, Config { form, ..Config::default() });
        let island = island("cart", &json!({}), &IslandOptions::default()).unwrap();
        let mut latin = b"<html><head></head><body><p>Caf\xe9</p>".to_vec();
        latin.extend_from_slice(island.as_bytes());
        latin.extend_from_slice(b"</body></html>");
        let mut response = headers(&[("content-type", "text/html; charset=iso-8859-1")]);
        let body = pages.render(Bytes::from(latin), &mut response, URL, &visitor()).await;
        assert!(has(&body, b"<p>Caf\xe9</p>"), "{form:?}");
        assert!(String::from_utf8_lossy(&body).contains(r#"<fixture-render app="cart">"#), "{form:?}");
        assert_eq!(get(&response, "content-length"), body.len().to_string());
    }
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
    assert!(!config.island_redirects);
    for (value, redirects) in [(" On ", true), ("1", true), ("0", false)] {
        let config = Config::from_vars(|name| (name == "MARINER_ISLAND_REDIRECTS").then(|| value.to_string()));
        assert_eq!(config.island_redirects, redirects, "{value}");
    }
    // MARINER_STREAM, as the Laravel package reads it
    assert_eq!(config.stream, StreamMode::Buffered);
    let modes = [
        ("", StreamMode::Buffered),
        ("false", StreamMode::Buffered),
        ("buffered", StreamMode::Buffered),
        ("0", StreamMode::Buffered),
        ("soon", StreamMode::Buffered),
        ("In-Order", StreamMode::InOrder),
        (" in-order ", StreamMode::InOrder),
        ("any-order", StreamMode::AnyOrder),
        ("stream", StreamMode::AnyOrder),
        ("true", StreamMode::AnyOrder),
        ("1", StreamMode::AnyOrder),
        ("on", StreamMode::AnyOrder),
        ("Yes", StreamMode::AnyOrder),
    ];
    for (value, mode) in modes {
        let config = Config::from_vars(|name| (name == "MARINER_STREAM").then(|| value.to_string()));
        assert_eq!(config.stream, mode, "{value:?}");
    }
    assert_eq!(StreamMode::InOrder.as_str(), "in-order");
}

#[tokio::test]
async fn the_timeout_is_for_the_first_byte() {
    // The page up to its first island at once, the rest 800 ms later: past the timeout, still the answer
    let url = fixture_url!();
    let (pages, warnings) = common::pages(&url, Config { timeout: Duration::from_millis(300), ..Config::default() });
    let page = common::PAGE.replace("</body>", "<!-- fixture:pause=800 --></body>");
    let started = Instant::now();
    let html = render(&pages, &page, &mut response_headers(&page), &visitor()).await;
    assert!(started.elapsed() >= Duration::from_millis(800), "{:?}", started.elapsed());
    assert!(html.contains(r#"<fixture-render app="cart">"#), "{html}");
    assert!(html.ends_with("</body></html>"));
    assert!(warnings.lines().is_empty(), "{:?}", warnings.lines());
}

#[tokio::test]
async fn a_streamed_page() {
    let url = fixture_url!();
    for stream in [StreamMode::InOrder, StreamMode::AnyOrder] {
        let (pages, warnings) = common::pages(&url, Config { stream, ..Config::default() });
        let mut response = response_headers(common::PAGE);
        let body = Bytes::from_static(common::PAGE.as_bytes());
        let page = pages.pipe(body, &mut response, URL, &visitor()).await;
        assert_eq!(get(&response, "cache-control"), "no-store, private", "{stream:?}");
        assert_eq!(get(&response, "x-accel-buffering"), "no");
        assert_eq!(
            all(&response, "set-cookie"),
            ["session=abc; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"]
        );
        // Chunked: no length
        assert!(!response.contains_key("content-length"), "{stream:?}");
        assert_eq!(page.size_hint().exact(), None);
        assert_eq!(get(&response, "content-type"), "text/html; charset=utf-8");
        let html = String::from_utf8(page.collect().await.unwrap().to_bytes().to_vec()).unwrap();
        assert!(html.contains(r#"<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>"#), "{html}");
        assert_eq!(common::echo_of(&html)["stream"], stream.as_str());
        assert!(warnings.lines().is_empty(), "{:?}", warnings.lines());
    }
}

#[tokio::test]
async fn an_answer_that_breaks_off() {
    let url = fixture_url!();
    for stream in [StreamMode::Buffered, StreamMode::InOrder] {
        let (pages, warnings) = common::pages(&url, Config { stream, ..Config::default() });
        let page = common::PAGE.replace("</body>", "<!-- fixture:cut --></body>");
        let mut response = response_headers(&page);
        let html = render(&pages, &page, &mut response, &visitor()).await;
        // The page as far as it came: up to its first island
        assert!(html.starts_with("<!doctype html>") && !html.contains("<mariner-island"), "{stream:?}: {html}");
        assert_eq!(get(&response, "content-length"), html.len().to_string());
        let lines = warnings.lines();
        assert_eq!(lines.len(), 1, "{stream:?}: {lines:?}");
        assert!(
            lines[0].starts_with("Mariner: the page endpoint's answer broke off, the page is cut short: "),
            "{}",
            lines[0]
        );
        // pipe: the body ends with an error
        let (pages, _) = common::pages(&url, Config { stream, ..Config::default() });
        let mut piped = pages.pipe(Bytes::from(page.clone()), &mut response_headers(&page), URL, &visitor()).await;
        assert!(piped.frame().await.unwrap().unwrap().is_data());
        assert!(piped.frame().await.unwrap().is_err(), "{stream:?}");
        assert!(piped.frame().await.is_none());
    }
}

#[tokio::test]
async fn a_failure_in_the_json_form_leaves_the_islands_to_the_browser() {
    let url = fixture_url!();
    let json = || Config { form: PageForm::Json, ..Config::default() };
    let failures: Vec<(&str, Config, &str, &str)> = vec![
        ("no URL", Config { url: "-".into(), ..json() }, "", "MARINER_RENDER_URL is not set"),
        (
            "not /render",
            Config { url: "http://127.0.0.1:1/_mariner/other".into(), ..json() },
            "",
            "MARINER_RENDER_URL does not end with /render",
        ),
        (
            "https",
            Config { url: "https://127.0.0.1:1/_mariner/render".into(), ..json() },
            "",
            "MARINER_RENDER_URL is not an http:// URL",
        ),
        (
            "a closed port",
            Config { url: format!("http://127.0.0.1:{}/_mariner/render", closed_port()), ..json() },
            "",
            "the page endpoint did not answer (",
        ),
        ("a 500", json(), "<!-- fixture:status=500 -->", "the page endpoint answered 500: fixture: status 500"),
        ("bad JSON", json(), "<!-- fixture:bad-json -->", "the answer is not JSON"),
        ("no html", json(), "<!-- fixture:bad-answer -->", "the answer has no html"),
        ("a wrong secret", Config { secret: "wrong".into(), ..json() }, "", "the page endpoint answered 401"),
        (
            "a bad base",
            Config { base: "//elsewhere".into(), ..json() },
            "",
            "MARINER_BASE is not a path starting with /: //elsewhere",
        ),
        ("a charset it cannot read", json(), "", "the page's charset shift_jis is not one Mariner reads"),
    ];
    left_to_the_browser(&url, failures).await;
}

/// An endpoint answering every call 200 with JSON whose first bytes come at once and the rest 800 ms later (served
/// until the test's runtime ends)
async fn slow_json() -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let app = Router::new().fallback(|| async {
        let parts = futures_util::stream::iter([0, 800]).then(|wait| async move {
            tokio::time::sleep(Duration::from_millis(wait)).await;
            Ok::<_, Infallible>(Bytes::from_static(if wait == 0 { b"{\"html\": \"" } else { b"<p>late</p>\"}" }))
        });
        ([(header::CONTENT_TYPE, "application/json")], axum::body::Body::from_stream(parts))
    });
    tokio::spawn(async move { axum::serve(listener, app).await });
    format!("http://{address}/_mariner/render")
}

#[tokio::test]
async fn the_json_forms_timeout_is_for_the_whole_answer() {
    // The answer started in time, its end past the timeout: a failure (the pipe's is for the first byte only)
    let config = Config {
        url: slow_json().await,
        form: PageForm::Json,
        timeout: Duration::from_millis(300),
        ..Config::default()
    };
    let (pages, warnings) = common::pages("", config);
    let started = Instant::now();
    let html = render(&pages, common::PAGE, &mut response_headers(common::PAGE), &visitor()).await;
    assert!(started.elapsed() < Duration::from_millis(700), "{:?}", started.elapsed());
    assert!(html.contains(r#"<mariner-island name="cart""#), "{html}");
    let lines = warnings.lines();
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert!(lines[0].contains("the page endpoint did not answer within 0.3 s"), "{lines:?}");
}

#[tokio::test]
async fn the_json_form_is_buffered_only() {
    let url = fixture_url!();
    for mode in ["in-order", "any-order"] {
        let config = Config::from_vars(|name| match name {
            "MARINER_PAGE_FORM" => Some("json".into()),
            "MARINER_STREAM" => Some(mode.into()),
            _ => None,
        });
        let (pages, warnings) = common::pages(&url, config);
        for _ in 0..2 {
            let mut response = response_headers(common::PAGE);
            let html = render(&pages, common::PAGE, &mut response, &visitor()).await;
            // The JSON form's answer (the fake read no stream mode), whole, with its length
            assert!(html.contains(r#"<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>"#), "{html}");
            assert_eq!(common::echo_of(&html).get("stream"), None, "{mode}");
            assert_eq!(get(&response, "content-length"), html.len().to_string());
            assert!(!response.contains_key("x-accel-buffering"), "{mode}");
        }
        // Once for the two pages
        assert_eq!(
            warnings.lines(),
            [format!("Mariner: the JSON form is buffered only; MARINER_STREAM={mode} is ignored")]
        );
    }
}

#[test]
fn the_page_form() {
    // MARINER_PAGE_FORM: unset or pipe the pipe, json (in any case) the JSON form, anything else the pipe, warned
    let forms = [
        (None, PageForm::Pipe),
        (Some(""), PageForm::Pipe),
        (Some("pipe"), PageForm::Pipe),
        (Some(" Pipe "), PageForm::Pipe),
        (Some("json"), PageForm::Json),
        (Some("JSON"), PageForm::Json),
        (Some("soap"), PageForm::Pipe),
        (Some("true"), PageForm::Pipe),
    ];
    for (value, form) in forms {
        let (config, lines) =
            traced(|| Config::from_vars(|name| value.filter(|_| name == "MARINER_PAGE_FORM").map(str::to_string)));
        assert_eq!(config.form, form, "{value:?}");
        match value {
            Some(text @ ("soap" | "true")) => assert_eq!(
                lines,
                [format!("Mariner: MARINER_PAGE_FORM={text} is not a form (pipe, json); the pipe is used")]
            ),
            _ => assert!(lines.is_empty(), "{value:?}: {lines:?}"),
        }
    }
    assert_eq!(Config::default().form, PageForm::Pipe);
    assert_eq!(mariner::page_form(" Json "), PageForm::Json);
    assert_eq!(mariner::page_form("xml"), PageForm::Pipe);
    assert_eq!((PageForm::Pipe.as_str(), PageForm::Json.as_str()), ("pipe", "json"));
}
