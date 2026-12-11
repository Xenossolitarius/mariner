mod common;

use std::convert::Infallible;

use axum::Router;
use axum::body::Body;
use axum::http::{HeaderMap, Request, StatusCode, header};
use axum::response::{Html, IntoResponse, Json, Response};
use axum::routing::get;
use bytes::Bytes;
use http_body_util::BodyExt;
use mariner::{Config, IslandOptions, MarinerLayer, cargo, island};
use serde_json::json;
use tower::ServiceExt;
use tower_http::services::ServeDir;

const ISLAND: &str = r#"<mariner-island ssr name="cart"></mariner-island>"#;

fn page() -> String {
    format!("<!doctype html><html><head></head><body>{ISLAND}</body></html>")
}

async fn template_page() -> Response {
    let options = IslandOptions { id: Some("cart-1".into()), fallback: "Loading".into(), ..Default::default() };
    let html = format!(
        "<!doctype html><html><head><title>Shop</title>{}</head><body>{}</body></html>",
        cargo("cart", &json!({"tip": "<b>"}), None).unwrap(),
        island("cart", &json!({"count": 2}), &options).unwrap()
    );
    ([(header::SET_COOKIE, "session=1; Path=/")], Html(html)).into_response()
}

fn site(dir: &std::path::Path) -> Router {
    Router::new()
        .route("/page", get(template_page))
        .route(
            "/streamed",
            get(|| async {
                let parts = vec![
                    Ok::<_, Infallible>(Bytes::from("<!doctype html><html><head></head><body>")),
                    Ok(Bytes::from(format!("{ISLAND}</body></html>"))),
                ];
                ([(header::CONTENT_TYPE, "text/html")], Body::from_stream(futures_util::stream::iter(parts)))
            }),
        )
        .route("/missing", get(|| async { (StatusCode::NOT_FOUND, Html(ISLAND)) }))
        .route("/data", get(|| async { Json(json!({"html": ISLAND})) }))
        .route(
            "/large",
            get(|| async { Html(page() + &"<p>filler</p>\n".repeat((mariner::MAX_HELD / 14 + 1) as usize)) }),
        )
        .nest_service("/static", ServeDir::new(dir))
}

struct Answer {
    status: StatusCode,
    headers: HeaderMap,
    body: String,
}

async fn request(app: &Router, method: &str, path: &str, headers: &[(&str, &str)]) -> Answer {
    let mut request = Request::builder().method(method).uri(path).header(header::HOST, "shop.example");
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    let response = app.clone().oneshot(request.body(Body::empty()).unwrap()).await.unwrap();
    let status = response.status();
    let headers = response.headers().clone();
    let body = response.into_body().collect().await.unwrap().to_bytes();
    Answer { status, headers, body: String::from_utf8(body.to_vec()).unwrap() }
}

fn all(headers: &HeaderMap, name: &str) -> Vec<String> {
    headers.get_all(name).iter().map(|value| value.to_str().unwrap().to_string()).collect()
}

fn app(url: &str, config: Config) -> (Router, common::Warnings, tempdir::Dir) {
    let dir = tempdir::Dir::new();
    std::fs::write(dir.path().join("static-page.html"), page()).unwrap();
    let (pages, warnings) = common::pages(url, config);
    (site(dir.path()).layer(MarinerLayer::with_pages(pages)), warnings, dir)
}

/// A temporary directory removed when dropped
mod tempdir {
    pub struct Dir(std::path::PathBuf);

    impl Dir {
        pub fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "mariner-rust-{}-{}",
                std::process::id(),
                std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
            ));
            std::fs::create_dir_all(&path).unwrap();
            Dir(path)
        }

        pub fn path(&self) -> &std::path::Path {
            &self.0
        }
    }

    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
}

#[tokio::test]
async fn a_page_is_rendered() {
    let url = fixture_url!();
    let (app, warnings, _dir) = app(&url, Config { base: "/shop".into(), ..Config::default() });
    let page = request(&app, "GET", "/page?x=1", &[("cookie", "session=1"), ("accept-language", "hr")]).await;
    assert_eq!(page.status, StatusCode::OK);
    assert!(page.body.contains(r#"<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" id="cart-1" src="/fixture/cart/navigator.js">"#), "{}", page.body);
    assert!(page.body.contains(r#"<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>"#));
    let echo = common::echo_of(&page.body);
    assert_eq!(
        echo["request"],
        json!({"url": "http://shop.example/page?x=1", "headers": {"cookie": "session=1", "accept-language": "hr"}})
    );
    assert_eq!(echo["base"], "/shop");
    assert_eq!(echo["cargo"], json!({"cart": {"tip": "<b>"}}));
    assert_eq!(all(&page.headers, "cache-control"), ["no-store, private"]);
    assert_eq!(all(&page.headers, "vary"), ["Cookie"]);
    assert_eq!(
        all(&page.headers, "set-cookie"),
        ["session=1; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"]
    );
    assert_eq!(all(&page.headers, "content-length"), [page.body.len().to_string()]);
    assert!(warnings.lines().is_empty());
}

#[tokio::test]
async fn the_visitors_url_can_be_given() {
    let url = fixture_url!();
    let dir = tempdir::Dir::new();
    let (pages, _) = common::pages(&url, Config::default());
    let layer = MarinerLayer::with_pages(pages).request_url(|parts| format!("https://shop.example{}", parts.uri));
    let app = site(dir.path()).layer(layer);
    let page = request(&app, "GET", "/page?x=1", &[]).await;
    assert_eq!(common::echo_of(&page.body)["request"]["url"], "https://shop.example/page?x=1");
}

#[tokio::test]
async fn what_is_not_a_page_passes() {
    let url = fixture_url!();
    let (app, warnings, _dir) = app(&url, Config::default());
    for path in ["/streamed", "/static/static-page.html"] {
        let passed = request(&app, "GET", path, &[]).await;
        assert_eq!(passed.status, StatusCode::OK, "{path}");
        assert!(passed.body.contains(ISLAND), "{path}: {}", passed.body);
    }
    let missing = request(&app, "GET", "/missing", &[]).await;
    assert_eq!(missing.status, StatusCode::NOT_FOUND);
    assert_eq!(missing.body, ISLAND);
    assert!(request(&app, "GET", "/data", &[]).await.body.contains(r#"<mariner-island ssr name=\"cart\""#));
    let large = request(&app, "GET", "/large", &[]).await;
    assert!(large.body.contains(ISLAND));
    assert!(large.body.len() as u64 > mariner::MAX_HELD);
    let head = request(&app, "HEAD", "/page", &[]).await;
    assert_eq!(all(&head.headers, "set-cookie"), ["session=1; Path=/"]);
    assert!(warnings.lines().is_empty());
}

#[tokio::test]
async fn proxy_mode_adds_the_base_and_calls_nothing() {
    let url = fixture_url!();
    let (app, warnings, _dir) = app(&url, Config { base: "/shop".into(), secret: "wrong".into(), ..Config::default() });
    let page = request(&app, "GET", "/page", &[("mariner-proxy", "1")]).await;
    assert!(page.body.contains(r#"<mariner-island ssr name="cart""#));
    assert_eq!(all(&page.headers, "mariner-base"), ["/shop"]);
    assert_eq!(all(&page.headers, "set-cookie"), ["session=1; Path=/"]);
    assert!(all(&request(&app, "GET", "/data", &[("mariner-proxy", "1")]).await.headers, "mariner-base").is_empty());
    assert_eq!(
        all(&request(&app, "GET", "/streamed", &[("mariner-proxy", "1")]).await.headers, "mariner-base"),
        ["/shop"]
    );
    assert!(warnings.lines().is_empty());
}

#[tokio::test]
async fn a_failing_endpoint_leaves_the_page_as_it_was() {
    let url = fixture_url!();
    let (app, warnings, _dir) = app(&url, Config { secret: "wrong".into(), ..Config::default() });
    let page = request(&app, "GET", "/page", &[]).await;
    assert_eq!(page.status, StatusCode::OK);
    assert!(
        page.body.contains(
            r#"<mariner-island name="cart" props="{&quot;count&quot;:2}" id="cart-1">Loading</mariner-island>"#
        )
    );
    assert_eq!(all(&page.headers, "set-cookie"), ["session=1; Path=/"]);
    let lines = warnings.lines();
    assert_eq!(lines.len(), 1);
    assert!(lines[0].contains("the page endpoint answered 401"), "{}", lines[0]);
}
