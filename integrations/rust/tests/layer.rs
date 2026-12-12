mod common;

use std::convert::Infallible;
use std::time::{Duration, Instant};

use axum::Router;
use axum::body::Body;
use axum::http::{HeaderMap, Request, StatusCode, header};
use axum::response::{Html, IntoResponse, Json, Response};
use axum::routing::get;
use bytes::Bytes;
use http_body_util::{BodyExt, Empty};
use hyper::body::Incoming;
use hyper_util::client::legacy::Client;
use hyper_util::rt::TokioExecutor;
use mariner::{Config, IslandOptions, MarinerLayer, PageForm, StreamMode, cargo, island};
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

// An island the fake redirects to its `to` prop, beside the cart
async fn redirecting_page() -> Response {
    let login = island("redirect-login", &json!({"to": "/login?next=1"}), &IslandOptions::default()).unwrap();
    let headers =
        [(header::SET_COOKIE, "session=1; Path=/"), (header::ETAG, "\"page\""), (header::CONTENT_LANGUAGE, "hr")];
    (headers, [("x-page", "kept")], Html(page().replace("<body>", &format!("<body>{login}")))).into_response()
}

fn site(dir: &std::path::Path) -> Router {
    Router::new()
        .route("/page", get(template_page))
        .route("/redirecting", get(redirecting_page))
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
        // The fake's markers: its answer paused for 600 ms after the page's first part, or broken off there
        .route("/paused", get(|| async { Html(page().replace("</body>", "<!-- fixture:pause=600 --></body>")) }))
        .route("/cut", get(|| async { Html(page().replace("</body>", "<!-- fixture:cut --></body>")) }))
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

/// The site on a real Axum server, on a free port, stopped when dropped
struct Served {
    url: String,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Served {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn serve(app: Router) -> Served {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let task = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    Served { url, task }
}

/// A visitor's GET over HTTP/1.1, the response's body unread
async fn visit(url: &str) -> http::Response<Incoming> {
    let client = Client::builder(TokioExecutor::new()).build_http::<Empty<Bytes>>();
    let request = Request::get(url).header(header::ACCEPT_ENCODING, "identity").body(Empty::new()).unwrap();
    client.request(request).await.unwrap()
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
    for form in [PageForm::Pipe, PageForm::Json] {
        let (app, warnings, _dir) = app(&url, Config { base: "/shop".into(), form, ..Config::default() });
        let page = request(&app, "GET", "/page?x=1", &[("cookie", "session=1"), ("accept-language", "hr")]).await;
        assert_eq!(page.status, StatusCode::OK);
        assert!(page.body.contains(r#"<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" id="cart-1" src="/fixture/cart/navigator.js">"#), "{form:?}: {}", page.body);
        assert!(page.body.contains(r#"<fixture-render app="cart">{&quot;count&quot;:2}</fixture-render>"#));
        let echo = common::echo_of(&page.body);
        assert_eq!(
            echo["request"],
            json!({"url": "http://shop.example/page?x=1", "headers": {"cookie": "session=1", "accept-language": "hr"}}),
            "{form:?}"
        );
        assert_eq!(echo["base"], "/shop");
        assert_eq!(echo["cargo"], json!({"cart": {"tip": "<b>"}}));
        assert_eq!(all(&page.headers, "cache-control"), ["no-store, private"], "{form:?}");
        assert_eq!(all(&page.headers, "vary"), ["Cookie"]);
        assert_eq!(
            all(&page.headers, "set-cookie"),
            ["session=1; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"]
        );
        assert_eq!(all(&page.headers, "content-length"), [page.body.len().to_string()], "{form:?}");
        assert!(warnings.lines().is_empty(), "{form:?}");
    }
}

#[tokio::test]
async fn the_visitors_url_can_be_given() {
    let url = fixture_url!();
    for form in [PageForm::Pipe, PageForm::Json] {
        let dir = tempdir::Dir::new();
        let (pages, _) = common::pages(&url, Config { form, ..Config::default() });
        let layer = MarinerLayer::with_pages(pages).request_url(|parts| format!("https://shop.example{}", parts.uri));
        let app = site(dir.path()).layer(layer);
        let page = request(&app, "GET", "/page?x=1", &[]).await;
        assert_eq!(common::echo_of(&page.body)["request"]["url"], "https://shop.example/page?x=1", "{form:?}");
    }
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
    assert!(!page.headers.contains_key("mariner-island-redirects"));
    assert!(warnings.lines().is_empty());
    let (app, _, _dir) = self::app(&url, Config { island_redirects: true, ..Config::default() });
    let page = request(&app, "GET", "/page", &[("mariner-proxy", "1")]).await;
    assert_eq!(all(&page.headers, "mariner-island-redirects"), ["1"]);
}

#[tokio::test]
async fn an_islands_redirect_is_the_pages() {
    let url = fixture_url!();
    for form in [PageForm::Pipe, PageForm::Json] {
        let (app, warnings, _dir) = app(&url, Config { form, island_redirects: true, ..Config::default() });
        // On a real server: its own length for the empty body
        let server = serve(app).await;
        let response = visit(&format!("{}/redirecting", server.url)).await;
        assert_eq!(response.status(), StatusCode::FOUND, "{form:?}");
        assert_eq!(all(response.headers(), "location"), ["/login?next=1"], "{form:?}");
        assert_eq!(all(response.headers(), "cache-control"), ["no-store"], "{form:?}");
        assert_eq!(all(response.headers(), "x-page"), ["kept"], "{form:?}");
        assert_eq!(
            all(response.headers(), "set-cookie"),
            ["session=1; Path=/", "mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"],
            "{form:?}"
        );
        for name in ["content-type", "content-language", "etag"] {
            assert!(!response.headers().contains_key(name), "{form:?}: {name}");
        }
        assert_eq!(all(response.headers(), "content-length"), ["0"], "{form:?}");
        assert!(response.into_body().collect().await.unwrap().to_bytes().is_empty(), "{form:?}");
        assert!(warnings.lines().is_empty(), "{form:?}: {:?}", warnings.lines());
    }
    // Not asked for, and a streamed page, whose status has left: the page, the island left to the browser
    for (form, stream, island_redirects) in [
        (PageForm::Pipe, StreamMode::Buffered, false),
        (PageForm::Json, StreamMode::Buffered, false),
        (PageForm::Pipe, StreamMode::InOrder, true),
    ] {
        let (app, warnings, _dir) = app(&url, Config { form, stream, island_redirects, ..Config::default() });
        let page = request(&app, "GET", "/redirecting", &[]).await;
        assert_eq!(page.status, StatusCode::OK, "{form:?} {stream:?}");
        assert!(!page.headers.contains_key("location"), "{form:?} {stream:?}");
        assert_eq!(all(&page.headers, "etag"), ["\"page\""], "{form:?} {stream:?}");
        assert!(page.body.contains(r#"<mariner-island name="redirect-login""#), "{form:?} {stream:?}: {}", page.body);
        assert!(page.body.contains(r#"<fixture-render app="cart">"#), "{form:?} {stream:?}: {}", page.body);
        if stream == StreamMode::Buffered {
            let lines = warnings.lines();
            assert_eq!(lines.len(), 1, "{form:?}: {lines:?}");
            assert!(lines[0].starts_with("Mariner: islands left to the browser: redirect-login: "), "{}", lines[0]);
        }
    }
}

#[tokio::test]
async fn a_failing_endpoint_leaves_the_page_as_it_was() {
    let url = fixture_url!();
    for form in [PageForm::Pipe, PageForm::Json] {
        let (app, warnings, _dir) = app(&url, Config { secret: "wrong".into(), form, ..Config::default() });
        let page = request(&app, "GET", "/page", &[]).await;
        assert_eq!(page.status, StatusCode::OK);
        assert!(
            page.body.contains(
                r#"<mariner-island name="cart" props="{&quot;count&quot;:2}" id="cart-1">Loading</mariner-island>"#
            ),
            "{form:?}: {}",
            page.body
        );
        assert_eq!(all(&page.headers, "set-cookie"), ["session=1; Path=/"]);
        let lines = warnings.lines();
        assert_eq!(lines.len(), 1, "{form:?}: {lines:?}");
        assert!(lines[0].contains("the page endpoint answered 401"), "{}", lines[0]);
    }
}

#[tokio::test]
async fn a_streamed_answer_goes_out_as_it_arrives() {
    let url = fixture_url!();
    let (app, warnings, _dir) = app(&url, Config { stream: StreamMode::AnyOrder, ..Config::default() });
    let server = serve(app).await;
    let started = Instant::now();
    let response = visit(&format!("{}/paused", server.url)).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert!(!response.headers().contains_key(header::CONTENT_LENGTH));
    assert_eq!(all(response.headers(), "transfer-encoding"), ["chunked"]);
    assert_eq!(all(response.headers(), "cache-control"), ["no-store, private"]);
    assert_eq!(all(response.headers(), "x-accel-buffering"), ["no"]);
    assert_eq!(all(response.headers(), "set-cookie"), ["mariner_seed=fixture-seed; Path=/; SameSite=Lax; HttpOnly"]);
    let mut body = response.into_body();
    let first = body.frame().await.unwrap().unwrap().into_data().unwrap();
    // The page's first part before the fake's pause ended, the rest after it
    assert!(started.elapsed() < Duration::from_millis(450), "the first part came after {:?}", started.elapsed());
    let rest = body.collect().await.unwrap().to_bytes();
    assert!(started.elapsed() >= Duration::from_millis(600), "the page ended after {:?}", started.elapsed());
    let html = String::from_utf8([first, rest].concat()).unwrap();
    assert!(html.contains(r#"<fixture-render app="cart">{}</fixture-render>"#), "{html}");
    assert!(html.ends_with("</body></html>"));
    assert!(warnings.lines().is_empty(), "{:?}", warnings.lines());
}

#[tokio::test]
async fn an_answer_that_breaks_off_aborts_the_response() {
    let url = fixture_url!();
    for stream in [StreamMode::Buffered, StreamMode::InOrder] {
        let (app, warnings, _dir) = app(&url, Config { stream, ..Config::default() });
        let server = serve(app).await;
        let response = visit(&format!("{}/cut", server.url)).await;
        assert_eq!(response.status(), StatusCode::OK);
        // Buffered: the answer's length, which the body never reaches; in order: chunked, never ended
        assert_eq!(response.headers().contains_key(header::CONTENT_LENGTH), stream == StreamMode::Buffered);
        let mut body = response.into_body();
        let mut page = Vec::new();
        let mut broke = false;
        while let Some(frame) = body.frame().await {
            match frame {
                Ok(frame) => page.extend_from_slice(&frame.into_data().unwrap_or_default()),
                Err(_) => {
                    broke = true;
                    break;
                }
            }
        }
        // Cut short, and the browser told so: the connection ends before the page does
        let page = String::from_utf8(page).unwrap();
        assert!(broke, "{stream:?}: the response ended as a whole page: {page}");
        assert!(page.starts_with("<!doctype html>") && !page.contains("<mariner-island"), "{stream:?}: {page}");
        let lines = warnings.lines();
        assert_eq!(lines.len(), 1, "{stream:?}: {lines:?}");
        assert!(lines[0].contains("the page endpoint's answer broke off"), "{}", lines[0]);
    }
}
