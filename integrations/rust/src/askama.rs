//! The helpers for askama templates (feature `askama`), marked safe:
//!
//! ```jinja
//! {{ mariner::askama::cargo("cart", cart_cargo, nonce.as_deref())? }}
//! {{ mariner::askama::island_with("cart", cart, island_options)? }}
//! {{ mariner::askama::island_start("cart", cart)? }}<p>Loading…</p></mariner-island>
//! ```
//!
//! `island_options` is a [`IslandOptions`] field of the template's struct (its `fallback` HTML written as it is).

use askama::filters::Safe;
use serde::Serialize;

use crate::html::{self, IslandOptions};

/// [`html::island`] without options
pub fn island<T: Serialize + ?Sized>(name: &str, props: &T) -> askama::Result<Safe<String>> {
    island_with(name, props, &IslandOptions::default())
}

/// [`html::island`]
pub fn island_with<T: Serialize + ?Sized>(
    name: &str,
    props: &T,
    options: &IslandOptions,
) -> askama::Result<Safe<String>> {
    html::island(name, props, options).map(Safe).map_err(askama::Error::custom)
}

/// [`html::island_start`] without options: the template writes the fallback and `</mariner-island>`
pub fn island_start<T: Serialize + ?Sized>(name: &str, props: &T) -> askama::Result<Safe<String>> {
    island_start_with(name, props, &IslandOptions::default())
}

/// [`html::island_start`]
pub fn island_start_with<T: Serialize + ?Sized>(
    name: &str,
    props: &T,
    options: &IslandOptions,
) -> askama::Result<Safe<String>> {
    html::island_start(name, props, options).map(Safe).map_err(askama::Error::custom)
}

/// [`html::cargo`]
pub fn cargo<T: Serialize + ?Sized>(app: &str, data: &T, nonce: Option<&str>) -> askama::Result<Safe<String>> {
    html::cargo(app, data, nonce).map(Safe).map_err(askama::Error::custom)
}
