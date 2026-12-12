//! Server-rendered Mariner islands in Axum (and any tower) pages. Experimental.
//!
//! [`island`] and [`cargo`] write the island tags and an app's cargo script (with helpers for minijinja and askama
//! behind the `minijinja` and `askama` features); [`MarinerLayer`] pipes each page holding islands through Mariner's
//! page endpoint (`POST /{rootBase}/_mariner/page` with the page as it is), which renders its `ssr` islands on the
//! server, and sends the answer to the browser as it arrives (or, with [`PageForm::Json`], posts the page in the
//! endpoint's JSON form and sends the answer's page, buffered). [`Pages`] is the core, [`PageClient`] the call,
//! [`Config`] the settings.

mod body;
mod client;
mod config;
mod html;
mod layer;
mod pages;
#[cfg(unix)]
mod socket;

#[cfg(feature = "askama")]
pub mod askama;
#[cfg(feature = "minijinja")]
pub mod minijinja;

pub use body::{MarinerBody, PipedPage};
pub use client::{
    ISLAND_ERRORS_HEADER, ISLAND_REDIRECT_HEADER, IslandResult, PAGE_HEADER_PREFIX, PageAnswer, PageCall, PageClient,
    PagePayload, PageRequest, PipedAnswer, STREAM_HEADER, URL_HEADER, parse_answer,
};
pub use config::{
    Config, DEFAULT_FORWARD_HEADERS, DEFAULT_SOCKET_BUFFER, DEFAULT_TIMEOUT, PageForm, SocketBuffer, StreamMode,
    page_form, seconds, socket_buffer, stream_mode,
};
pub use html::{AttributeValue, HtmlError, IslandOptions, cargo, escape, island, island_start, json, props_json};
pub use layer::{MarinerLayer, MarinerService};
pub use pages::{
    BASE_HEADER, MAX_HELD, PROXY_HEADER, Pages, REDIRECTS_HEADER, is_html, is_page, merged_vary, without_ssr,
};
