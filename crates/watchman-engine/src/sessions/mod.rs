//! Session domain: memory priming, cache guard, structured event log, background capture,
//! portable bundles, per-CLI transcript parsers, safe attachment reader, search, inverted store index,
//! transfer packet, and local store.

#![deny(unsafe_code)]

pub mod attachments;
pub mod cache_guard;
pub mod capture;
pub mod cloud_session;
pub mod events;
pub mod haru;
pub mod memory;
pub mod reply_question;
pub mod search;
pub mod sqlite_import;
pub mod store_index;
pub mod transcript_parsers;
pub mod transfer;

pub use attachments::*;
pub use cache_guard::*;
pub use capture::*;
pub use cloud_session::*;
pub use events::*;
pub use haru::*;
pub use memory::*;
pub use reply_question::*;
pub use search::*;
pub use sqlite_import::*;
pub use store_index::*;
pub use transcript_parsers::*;
pub use transfer::*;
