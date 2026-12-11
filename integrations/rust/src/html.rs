use std::fmt;

use serde::Serialize;

/// An island's options besides its name and props. `fallback` is HTML the template made, written as it is;
/// `client_only` leaves out `ssr` (the island mounts in the browser only); `timeout` in milliseconds.
#[derive(Clone, Debug, Default)]
pub struct IslandOptions {
    pub fallback: String,
    pub id: Option<String>,
    pub src: Option<String>,
    pub loading: Option<String>,
    pub timeout: Option<u64>,
    pub client_only: bool,
    /// Extra attributes, in order (the helper's own names skipped)
    pub attributes: Vec<(String, AttributeValue)>,
}

/// An extra attribute's value: text (`""` writes the name alone), or a flag (`true` the name alone, `false` nothing)
#[derive(Clone, Debug, PartialEq)]
pub enum AttributeValue {
    Text(String),
    Flag(bool),
}

impl From<&str> for AttributeValue {
    fn from(value: &str) -> Self {
        AttributeValue::Text(value.to_string())
    }
}

impl From<String> for AttributeValue {
    fn from(value: String) -> Self {
        AttributeValue::Text(value)
    }
}

impl From<bool> for AttributeValue {
    fn from(value: bool) -> Self {
        AttributeValue::Flag(value)
    }
}

/// A value the helpers cannot write: props that are not a JSON object, a bad attribute name, a value JSON cannot hold
#[derive(Debug, Clone, PartialEq)]
pub struct HtmlError(pub String);

impl fmt::Display for HtmlError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for HtmlError {}

// The attributes the helper writes from its own options
const OWN: [&str; 7] = ["ssr", "name", "props", "id", "src", "loading", "timeout"];

/// `&`, `<`, `>`, `"` and `'` as character references: an attribute value or text
pub fn escape(value: &str) -> String {
    let mut escaped = String::with_capacity(value.len());
    for character in value.chars() {
        match character {
            '&' => escaped.push_str("&amp;"),
            '<' => escaped.push_str("&lt;"),
            '>' => escaped.push_str("&gt;"),
            '"' => escaped.push_str("&quot;"),
            '\'' => escaped.push_str("&#39;"),
            _ => escaped.push(character),
        }
    }
    escaped
}

const LINE_SEPARATOR: char = '\u{2028}';
const PARAGRAPH_SEPARATOR: char = '\u{2029}';

/// JSON as the render service writes it: U+2028 and U+2029 as JSON's escapes
pub fn json<T: Serialize + ?Sized>(value: &T) -> Result<String, HtmlError> {
    let text = serde_json::to_string(value).map_err(|error| HtmlError(format!("Mariner: {error}")))?;
    Ok(text.replace(LINE_SEPARATOR, concat!("\\u", "2028")).replace(PARAGRAPH_SEPARATOR, concat!("\\u", "2029")))
}

/// An island's props as JSON text: a value that serializes to a JSON object, else an error; `null` (`()`, `None`):
/// no props
pub fn props_json<T: Serialize + ?Sized>(props: &T) -> Result<Option<String>, HtmlError> {
    let text = json(props)?;
    if text == "null" {
        return Ok(None);
    }
    if !text.starts_with('{') {
        return Err(HtmlError(format!("Mariner: an island's props are names and values (a JSON object), not {text}")));
    }
    Ok(Some(text))
}

fn attribute_name(name: &str) -> bool {
    let mut characters = name.chars();
    matches!(characters.next(), Some(first) if first.is_ascii_alphabetic() || first == '_' || first == ':')
        && characters.all(|character| character.is_ascii_alphanumeric() || "_:.-".contains(character))
}

/// An island's start tag, `<mariner-island ssr name="…" props="…">`: `ssr` first (`client_only`: none), the props
/// JSON in the attribute, HTML-escaped, then `id`, `src`, `loading`, `timeout` and the extra attributes. The template
/// writes the fallback and `</mariner-island>` after it.
pub fn island_start<T: Serialize + ?Sized>(
    name: &str,
    props: &T,
    options: &IslandOptions,
) -> Result<String, HtmlError> {
    let mut html = String::from("<mariner-island");
    if !options.client_only {
        html.push_str(" ssr");
    }
    html.push_str(&format!(" name=\"{}\"", escape(name)));
    if let Some(props) = props_json(props)? {
        html.push_str(&format!(" props=\"{}\"", escape(&props)));
    }
    for (attribute, value) in [("id", &options.id), ("src", &options.src), ("loading", &options.loading)] {
        if let Some(value) = value.as_deref().filter(|value| !value.is_empty()) {
            html.push_str(&format!(" {attribute}=\"{}\"", escape(value)));
        }
    }
    if let Some(timeout) = options.timeout {
        html.push_str(&format!(" timeout=\"{timeout}\""));
    }
    for (attribute, value) in &options.attributes {
        if !attribute_name(attribute) {
            return Err(HtmlError(format!("Mariner: \"{attribute}\" is no attribute name")));
        }
        if OWN.contains(&attribute.to_lowercase().as_str()) {
            continue;
        }
        match value {
            AttributeValue::Flag(false) => {}
            AttributeValue::Flag(true) => html.push_str(&format!(" {attribute}")),
            AttributeValue::Text(text) if text.is_empty() => html.push_str(&format!(" {attribute}")),
            AttributeValue::Text(text) => html.push_str(&format!(" {attribute}=\"{}\"", escape(text))),
        }
    }
    html.push('>');
    Ok(html)
}

/// `<mariner-island ssr name="…" props="…">fallback</mariner-island>` (see [`island_start`])
pub fn island<T: Serialize + ?Sized>(name: &str, props: &T, options: &IslandOptions) -> Result<String, HtmlError> {
    Ok(island_start(name, props, options)? + &options.fallback + "</mariner-island>")
}

/// `<script type="application/json" data-mariner="cargo" data-app="…">`, the app's cargo for this page view, as
/// Mariner's `embeddedCargo` writes it: the JSON not HTML-escaped, `<` (and U+2028, U+2029) as JSON escapes; the
/// app's name and the nonce attribute-escaped
pub fn cargo<T: Serialize + ?Sized>(app: &str, data: &T, nonce: Option<&str>) -> Result<String, HtmlError> {
    let text = json(data)?.replace('<', concat!("\\u", "003c"));
    let nonce = match nonce {
        Some(nonce) if !nonce.is_empty() => format!(" nonce=\"{}\"", escape(nonce)),
        _ => String::new(),
    };
    Ok(format!(
        "<script type=\"application/json\" data-mariner=\"cargo\" data-app=\"{}\"{nonce}>{text}</script>",
        escape(app)
    ))
}
