//! Against a real page endpoint (sail dev, sail serve --render): skipped unless MARINER_RENDER_URL is set.
//! MARINER_TEST_APP names an ssr app it serves (default tides, the playground's). The pipe in each mode (the page
//! rendered whole, in order and in any order), then the JSON form (buffered only). With MARINER_RENDER_SOCKET every
//! call goes over that Unix domain socket (`sail serve --render --socket`; `Config::from_env` reads it).

use std::sync::{Arc, Mutex};
use std::time::Duration;

use bytes::Bytes;
use http::{HeaderMap, HeaderValue};
use mariner::{Config, IslandOptions, PageClient, PageForm, PagePayload, PageRequest, Pages, StreamMode, island};
use serde_json::json;

#[tokio::test]
async fn the_page_endpoint_renders_an_island() {
    if std::env::var("MARINER_RENDER_URL").unwrap_or_default().trim().is_empty() {
        eprintln!("MARINER_RENDER_URL is not set: skipped");
        return;
    }
    let app = std::env::var("MARINER_TEST_APP").ok().filter(|app| !app.is_empty()).unwrap_or_else(|| "tides".into());
    let options = IslandOptions { id: Some("it-1".into()), fallback: "Loading".into(), ..Default::default() };
    let island = island(&app, &json!({}), &options).unwrap();
    let page = format!("<!doctype html><html><head><title>t</title></head><body>{island}</body></html>");
    let calls = [
        (PageForm::Pipe, StreamMode::Buffered),
        (PageForm::Pipe, StreamMode::InOrder),
        (PageForm::Pipe, StreamMode::AnyOrder),
        (PageForm::Json, StreamMode::Buffered),
    ];
    if let Some(socket) = Config::from_env().socket {
        eprintln!("over the socket {}", socket.display());
    }
    for (form, stream) in calls {
        let mut config = Config { stream, form, ..Config::from_env() };
        if std::env::var("MARINER_RENDER_TIMEOUT").unwrap_or_default().trim().is_empty() {
            // sail dev's first render of an app can take seconds
            config.timeout = Duration::from_secs(5);
        }
        let warnings = Arc::new(Mutex::new(Vec::<String>::new()));
        let kept = warnings.clone();
        let pages = Pages::new(config.clone()).with_warn(move |line| kept.lock().unwrap().push(line.to_string()));
        let mut headers = HeaderMap::new();
        headers.insert("content-type", HeaderValue::from_static("text/html; charset=utf-8"));
        headers.insert("cache-control", HeaderValue::from_static("private, max-age=60"));
        let body = pages.render(Bytes::from(page.clone()), &mut headers, "http://localhost/", &HeaderMap::new()).await;
        let html = String::from_utf8(body.to_vec()).unwrap();
        assert!(warnings.lock().unwrap().is_empty(), "{form:?} {stream:?}: {:?}", warnings.lock().unwrap());
        assert!(html.contains(&format!("name=\"{app}\"")), "{form:?} {stream:?}: {html}");
        assert!(html.contains("id=\"it-1\""), "{form:?} {stream:?}: {html}");
        assert!(html.trim_end().ends_with("</body></html>"), "{form:?} {stream:?}: {html}");
        let cache_control = headers.get("cache-control").and_then(|value| value.to_str().ok()).unwrap_or_default();
        match stream {
            StreamMode::Buffered => {
                assert!(html.contains("<mariner-island ssr "), "{form:?}: {html}");
                assert!(!html.contains(">Loading</mariner-island>"), "{form:?}: the island kept its fallback: {html}");
            }
            StreamMode::InOrder => {
                assert!(html.contains("<mariner-swap hidden></mariner-swap>"), "{html}");
                assert_eq!(cache_control, "no-store, private");
            }
            StreamMode::AnyOrder => {
                assert!(html.contains("<mariner-island stream "), "{html}");
                assert!(html.contains(&format!("<template data-mariner-result=\"{app}\">")), "{html}");
                assert_eq!(cache_control, "no-store, private");
            }
        }
        if form == PageForm::Json {
            // The JSON form's answer as data: each island's outcome
            let payload = PagePayload {
                html: page.clone(),
                request: PageRequest { url: "http://localhost/".into(), headers: Default::default() },
                headers: Default::default(),
                base: None,
            };
            let answer = PageClient::new(config).post(&payload).await.unwrap();
            assert_eq!(answer.islands.len(), 1);
            assert_eq!(answer.islands[0].app, app);
            assert_eq!(answer.islands[0].error, None);
            assert!(answer.rendered);
            assert!(answer.html.contains(&format!("name=\"{app}\"")));
        }
    }
}
