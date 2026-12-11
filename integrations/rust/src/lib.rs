//! Server-rendered Mariner islands in Axum (and any tower) pages. Experimental.
//!
//! [`island`] and [`cargo`] write the island tags and an app's cargo script (with helpers for minijinja and askama
//! behind the `minijinja` and `askama` features); [`MarinerLayer`] sends each page holding islands to Mariner's page
//! endpoint (`POST /{rootBase}/_mariner/page`), which renders its `ssr` islands on the server. [`Pages`] is the core,
//! [`PageClient`] the call, [`Config`] the settings.

mod body;
mod client;
mod config;
mod html;
mod layer;
mod pages;

#[cfg(feature = "askama")]
pub mod askama;
#[cfg(feature = "minijinja")]
pub mod minijinja;

pub use body::MarinerBody;
pub use client::{IslandResult, PageAnswer, PageClient, PagePayload, PageRequest, parse_answer};
pub use config::{Config, DEFAULT_FORWARD_HEADERS, DEFAULT_TIMEOUT, seconds};
pub use html::{AttributeValue, HtmlError, IslandOptions, cargo, escape, island, island_start, json, props_json};
pub use layer::{MarinerLayer, MarinerService};
pub use pages::{BASE_HEADER, MAX_HELD, PROXY_HEADER, Pages, is_html, is_page, merged_vary, without_ssr};
