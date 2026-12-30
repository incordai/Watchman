//! Memory engine domain: runtime base URLs/versioning, local `inmem` daemon lifecycle,
//! live snapshot polling, and typed wrappers for all remaining `engineApi.ts` endpoints.

#![deny(unsafe_code)]

pub mod agent_settings;
pub mod agents_full;
pub mod automations;
pub mod automations_full;
pub mod boot_gate;
pub mod config;
pub mod dashboard;
pub mod dna_extra;
pub mod dna_full;
pub mod dna_observe;
pub mod extra_apis;
pub mod extra_writes;
pub mod host;
pub mod memory_full;
pub mod memory_topics_records;
pub mod network_model;
pub mod profile;
pub mod roadmap;
pub mod setup_sources;
pub mod snapshot;
pub mod sse;
pub mod teams;
pub mod uma_email_policy;

pub use agent_settings::*;
pub use agents_full::*;
pub use automations::*;
pub use automations_full::*;
pub use boot_gate::*;
pub use config::*;
pub use dashboard::*;
pub use dna_extra::*;
pub use dna_full::*;
pub use dna_observe::*;
pub use extra_apis::*;
pub use extra_writes::*;
pub use host::*;
pub use memory_full::*;
pub use memory_topics_records::*;
pub use network_model::*;
pub use profile::*;
pub use roadmap::*;
pub use setup_sources::*;
pub use snapshot::*;
pub use sse::*;
pub use teams::*;
pub use uma_email_policy::*;
