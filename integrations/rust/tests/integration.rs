//! Against a real page endpoint (sail dev, sail serve --render): skipped unless MARINER_RENDER_URL is set.
//! MARINER_TEST_APP names an ssr app it serves (default tides, the playground's).

use mariner::{Config, IslandOptions, PageClient, PagePayload, PageRequest, island};
use serde_json::json;

#[tokio::test]
async fn the_page_endpoint_renders_an_island() {
    if std::env::var("MARINER_RENDER_URL").unwrap_or_default().trim().is_empty() {
        eprintln!("MARINER_RENDER_URL is not set: skipped");
        return;
    }
    let app = std::env::var("MARINER_TEST_APP").ok().filter(|app| !app.is_empty()).unwrap_or_else(|| "tides".into());
    let island = island(&app, &json!({}), &IslandOptions { id: Some("it-1".into()), ..Default::default() }).unwrap();
    let payload = PagePayload {
        html: format!("<!doctype html><html><head><title>t</title></head><body>{island}</body></html>"),
        request: PageRequest { url: "http://localhost/".into(), headers: Default::default() },
        headers: Default::default(),
        base: None,
    };
    let answer = PageClient::new(Config::from_env()).post(&payload).await.unwrap();
    assert_eq!(answer.islands.len(), 1);
    assert_eq!(answer.islands[0].app, app);
    assert_eq!(answer.islands[0].error, None);
    assert!(answer.rendered);
    assert!(answer.html.contains(&format!("name=\"{app}\"")));
}
