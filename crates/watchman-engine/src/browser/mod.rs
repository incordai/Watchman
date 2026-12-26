//! Browser domain: safe URL validation, site rules store, and real `inbrowse :9187` HTTP client.
//! Zero embedded WebView — Watchman-RUST remains 100% pure Rust.

#![deny(unsafe_code)]

pub mod address;
pub mod client;
pub mod site_rules;

pub use address::*;
pub use client::*;
pub use site_rules::*;
