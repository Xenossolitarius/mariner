#![cfg(all(feature = "minijinja", feature = "askama"))]

use askama::Template;
use mariner::IslandOptions;
use minijinja::value::{Serde, Value};
use minijinja::{Environment, context};
use serde_json::json;

#[test]
fn the_minijinja_functions() {
    let mut env = Environment::new();
    mariner::minijinja::add_to_environment(&mut env);
    env.add_template(
        "page.html",
        concat!(
            r#"<head>{{ mariner_cargo("cart", cargo, nonce) }}</head>"#,
            r#"<body>{{ mariner_island("cart", props, id="cart-1", fallback=text, timeout=500, class="wide", hidden=true) }}"#,
            r#"{{ mariner_island("menu", none, ssr=false, fallback=markup|safe, loading="idle", attributes={"data-x": "1"}) }}"#,
            r#"{{ mariner_island_start("cart", props, src="/m/cart/navigator.js") }}<p>{{ text }}</p></mariner-island></body>"#
        ),
    )
    .unwrap();
    let html = env
        .get_template("page.html")
        .unwrap()
        .render(context! {
            cargo => Value::from(Serde(json!({"tip": "<b>"}))), nonce => "r4nd0m",
            props => Value::from(Serde(json!({"count": 2}))),
            text => "<Loading>", markup => "<p>Menu</p>",
        })
        .unwrap();
    let start = r#"<head><script type="application/json" data-mariner="cargo" data-app="cart" nonce="r4nd0m">{"tip":""#;
    assert!(html.starts_with(start), "{html}");
    assert!(html.contains(concat!("\\u", "003cb>")), "{html}");
    for part in [
        r#"<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" id="cart-1" timeout="500""#,
        r#"<mariner-island name="menu" loading="idle" data-x="1"><p>Menu</p></mariner-island>"#,
        r#"<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" src="/m/cart/navigator.js"><p>&lt;Loading&gt;</p></mariner-island></body>"#,
        "&lt;Loading&gt;</mariner-island>",
        r#" class="wide""#,
        " hidden",
    ] {
        assert!(html.contains(part), "{part} is not in {html}");
    }
    let bad = |source: &'static str| {
        let mut env = Environment::new();
        mariner::minijinja::add_to_environment(&mut env);
        env.render_str(source, context! {}).is_err()
    };
    assert!(bad(r#"{{ mariner_island("cart", [1]) }}"#));
    assert!(bad(r#"{{ mariner_island("cart", none, timeout="soon") }}"#));
    assert!(bad(r#"{{ mariner_island("cart", none, ssr="no") }}"#));
    assert!(bad(r#"{{ mariner_island_start("cart", none, fallback="x") }}"#));
}

#[derive(Template)]
#[template(
    ext = "html",
    source = r#"<head>{{ mariner::askama::cargo("cart", cargo, Some(nonce))? }}</head><body>{{ mariner::askama::island_with("cart", cart, options)? }}{{ mariner::askama::island_start("menu", cart)? }}<p>{{ text }}</p></mariner-island></body>"#
)]
struct Page<'a> {
    cargo: serde_json::Value,
    nonce: &'a str,
    cart: serde_json::Value,
    options: IslandOptions,
    text: &'a str,
}

#[test]
fn the_askama_helpers() {
    let page = Page {
        cargo: json!({"tip": "<b>"}),
        nonce: "r4nd0m",
        cart: json!({"count": 2}),
        options: IslandOptions { id: Some("cart-1".into()), fallback: "<p>Loading</p>".into(), ..Default::default() },
        text: "<Loading>",
    };
    let html = page.render().unwrap();
    assert_eq!(
        html,
        concat!(
            r#"<head><script type="application/json" data-mariner="cargo" data-app="cart" nonce="r4nd0m">{"tip":""#,
            "\\u",
            r#"003cb>"}</script></head>"#,
            r#"<body><mariner-island ssr name="cart" props="{&quot;count&quot;:2}" id="cart-1"><p>Loading</p></mariner-island>"#,
            r#"<mariner-island ssr name="menu" props="{&quot;count&quot;:2}"><p>&#60;Loading&#62;</p></mariner-island></body>"#
        )
    );
}
