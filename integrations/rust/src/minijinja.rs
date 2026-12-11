//! The helpers as minijinja functions (feature `minijinja`):
//!
//! ```jinja
//! {{ mariner_cargo("cart", cart_cargo, nonce) }}
//! {{ mariner_island("cart", cart, id="cart", fallback="Loading…", loading="visible", class="wide") }}
//! {{ mariner_island_start("cart", cart, attributes={"data-x": "1"}) }}<p>Loading…</p></mariner-island>
//! ```
//!
//! The keyword arguments: `fallback` (a string is escaped, a safe one (`|safe`, markup) written as it is), `id`,
//! `src`, `loading`, `timeout`, `ssr` (false: a client-only island), `attributes` (a map), any other name an extra
//! attribute. They return safe strings: the template writes them as they are.

use minijinja::value::{Kwargs, Value, ValueKind};
use minijinja::{Environment, Error, ErrorKind};

use crate::html::{self, AttributeValue, IslandOptions};

/// Adds `mariner_island`, `mariner_island_start` and `mariner_cargo` to `env`
pub fn add_to_environment(env: &mut Environment<'_>) {
    env.add_function("mariner_island", island);
    env.add_function("mariner_island_start", island_start);
    env.add_function("mariner_cargo", cargo);
}

fn failed(error: impl std::fmt::Display) -> Error {
    Error::new(ErrorKind::InvalidOperation, error.to_string())
}

fn absent(value: &Value) -> bool {
    value.is_undefined() || value.is_none()
}

fn text(name: &str, value: &Value) -> Result<Option<String>, Error> {
    if absent(value) {
        return Ok(None);
    }
    match value.kind() {
        ValueKind::String | ValueKind::Number => Ok(Some(value.to_string())),
        _ => Err(failed(format!("Mariner: {name} is a string, not {value}"))),
    }
}

fn attribute(name: &str, value: &Value) -> Option<(String, AttributeValue)> {
    if absent(value) {
        return None;
    }
    Some(match value.kind() {
        ValueKind::Bool => (name.to_string(), AttributeValue::Flag(value.is_true())),
        _ => (name.to_string(), AttributeValue::Text(value.to_string())),
    })
}

fn options(kwargs: &Kwargs) -> Result<IslandOptions, Error> {
    let mut options = IslandOptions::default();
    for name in kwargs.args() {
        let value: Value = kwargs.get(name)?;
        match name {
            "fallback" if absent(&value) => {}
            "fallback" if value.is_safe() => options.fallback = value.to_string(),
            "fallback" => options.fallback = html::escape(&value.to_string()),
            "id" => options.id = text(name, &value)?,
            "src" => options.src = text(name, &value)?,
            "loading" => options.loading = text(name, &value)?,
            "timeout" => {
                options.timeout =
                    match text(name, &value)? {
                        None => None,
                        Some(timeout) => Some(timeout.parse().map_err(|_| {
                            failed(format!("Mariner: timeout is a number of milliseconds, not {timeout}"))
                        })?),
                    }
            }
            "ssr" => match value.kind() {
                ValueKind::Bool => options.client_only = !value.is_true(),
                _ => return Err(failed(format!("Mariner: ssr is true or false, not {value}"))),
            },
            "attributes" if absent(&value) => {}
            "attributes" => {
                if value.kind() != ValueKind::Map {
                    return Err(failed("Mariner: attributes is a map of names and values"));
                }
                for key in value.try_iter()? {
                    let item = value.get_item(&key)?;
                    options.attributes.extend(attribute(&key.to_string(), &item));
                }
            }
            _ => options.attributes.extend(attribute(name, &value)),
        }
    }
    Ok(options)
}

fn props_of(props: &Option<Value>) -> Option<&Value> {
    props.as_ref().filter(|props| !absent(props))
}

fn island(name: String, props: Option<Value>, kwargs: Kwargs) -> Result<Value, Error> {
    let options = options(&kwargs)?;
    let html = match props_of(&props) {
        Some(props) => html::island(&name, props, &options),
        None => html::island(&name, &(), &options),
    };
    html.map(Value::from_safe_string).map_err(failed)
}

fn island_start(name: String, props: Option<Value>, kwargs: Kwargs) -> Result<Value, Error> {
    let options = options(&kwargs)?;
    if !options.fallback.is_empty() {
        return Err(failed("Mariner: mariner_island_start takes no fallback: write it after the tag"));
    }
    let html = match props_of(&props) {
        Some(props) => html::island_start(&name, props, &options),
        None => html::island_start(&name, &(), &options),
    };
    html.map(Value::from_safe_string).map_err(failed)
}

fn cargo(app: String, data: Value, nonce: Option<String>) -> Result<Value, Error> {
    html::cargo(&app, &data, nonce.as_deref()).map(Value::from_safe_string).map_err(failed)
}
