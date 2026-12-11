use mariner::{AttributeValue, IslandOptions, cargo, escape, island, island_start};
use serde_json::json;

const TRICKY: &str = "Fish & \"Chips\" <b> 'x' </script> \u{2028}\u{2029} é 漢字";

fn unescaped(attribute: &str) -> String {
    attribute
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

#[test]
fn the_island_tag() {
    let options = IslandOptions {
        fallback: "<p>Loading</p>".into(),
        id: Some("cart-1".into()),
        loading: Some("visible".into()),
        timeout: Some(2000),
        ..Default::default()
    };
    assert_eq!(
        island("cart", &json!({"count": 2}), &options).unwrap(),
        r#"<mariner-island ssr name="cart" props="{&quot;count&quot;:2}" id="cart-1" loading="visible" timeout="2000"><p>Loading</p></mariner-island>"#
    );
    let client = IslandOptions { client_only: true, src: Some("/x/cart/navigator.js".into()), ..Default::default() };
    assert_eq!(
        island("cart", &(), &client).unwrap(),
        r#"<mariner-island name="cart" src="/x/cart/navigator.js"></mariner-island>"#
    );
    assert_eq!(
        island_start("cart", &json!({}), &IslandOptions::default()).unwrap(),
        r#"<mariner-island ssr name="cart" props="{}">"#
    );
}

#[test]
fn props_are_escaped_and_read_back() {
    let tag = island("cart", &json!({"title": TRICKY}), &IslandOptions::default()).unwrap();
    for raw in ["<b>", "</script", "\u{2028}", "\u{2029}", "\"Chips\"", "'x'", "& "] {
        assert!(!tag.contains(raw), "{raw:?} is in the tag unescaped: {tag}");
    }
    assert!(tag.contains(concat!("\\u", "2028", "\\u", "2029")));
    let attribute = tag.split("props=\"").nth(1).unwrap().split('"').next().unwrap();
    // What a browser reads from the attribute, then JSON.parse
    let props: serde_json::Value = serde_json::from_str(&unescaped(attribute)).unwrap();
    assert_eq!(props["title"], TRICKY);
}

#[test]
fn the_cargo_script() {
    let script = cargo("a\"b", &json!({"tip": TRICKY}), Some("n\"1")).unwrap();
    let start = r#"<script type="application/json" data-mariner="cargo" data-app="a&quot;b" nonce="n&quot;1">"#;
    assert!(script.starts_with(start), "{script}");
    let text = script.strip_prefix(start).unwrap().strip_suffix("</script>").unwrap();
    for raw in ["<", "\u{2028}", "\u{2029}"] {
        assert!(!text.contains(raw), "{raw:?} is in the script unescaped: {text}");
    }
    assert!(text.contains(concat!("\\u", "003c/script")));
    let data: serde_json::Value = serde_json::from_str(text).unwrap();
    assert_eq!(data["tip"], TRICKY);
    assert_eq!(
        cargo("cart", &(), None).unwrap(),
        r#"<script type="application/json" data-mariner="cargo" data-app="cart">null</script>"#
    );
}

#[test]
fn extra_attributes() {
    let attributes: Vec<(String, AttributeValue)> = vec![
        ("class".into(), "wide \"x\"".into()),
        ("hidden".into(), true.into()),
        ("data-empty".into(), "".into()),
        ("data-off".into(), false.into()),
        ("NAME".into(), "ignored".into()),
        ("ssr".into(), true.into()),
    ];
    let options = IslandOptions { attributes, ..Default::default() };
    assert_eq!(
        island("cart", &(), &options).unwrap(),
        r#"<mariner-island ssr name="cart" class="wide &quot;x&quot;" hidden data-empty></mariner-island>"#
    );
    let bad = IslandOptions { attributes: vec![("on\"x".into(), "1".into())], ..Default::default() };
    assert!(island("cart", &(), &bad).is_err());
}

#[test]
fn props_are_a_json_object() {
    assert!(island("cart", &json!([1]), &IslandOptions::default()).is_err());
    assert!(island("cart", "text", &IslandOptions::default()).is_err());
    assert!(island("cart", &3, &IslandOptions::default()).is_err());
    #[derive(serde::Serialize)]
    struct Cart {
        count: u32,
    }
    assert_eq!(
        island_start("cart", &Cart { count: 2 }, &IslandOptions::default()).unwrap(),
        r#"<mariner-island ssr name="cart" props="{&quot;count&quot;:2}">"#
    );
    assert_eq!(
        island_start("cart", &None::<Cart>, &IslandOptions::default()).unwrap(),
        r#"<mariner-island ssr name="cart">"#
    );
}

#[test]
fn escapes() {
    assert_eq!(escape(r#"<a href="x">'&'</a>"#), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
}
