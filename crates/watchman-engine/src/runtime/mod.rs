//! Runtime domain: live local Incord service discovery, paired devices store,
//! LAN/relay phone linking, pub/sub event bus, pure-Rust WebSocket server, RPC client & catalog.

#![deny(unsafe_code)]

pub mod client;
pub mod devices;
pub mod discovery;
pub mod engine_proxy;
pub mod events;
pub mod link_local;
pub mod methods;
pub mod phone_link;
// Wire-compatibility modules enabling the hosted `watchman.incord.ai` PWA to control Watchman-RUST.
pub mod pwa_agents_git;
pub mod pwa_compat;
#[cfg(test)]
mod pwa_compat_tests;
pub mod pwa_files;
pub mod pwa_git;
pub mod pwa_status;
pub mod server;
pub mod ws;

pub use client::*;
pub use devices::*;
pub use discovery::*;
pub use engine_proxy::*;
pub use events::*;
pub use link_local::*;
pub use methods::*;
pub use phone_link::*;
// Re-export PWA compatibility RPC handlers and live desktop session sync helpers.
pub use pwa_agents_git::*;
pub use pwa_compat::*;
pub use pwa_files::*;
pub use pwa_git::*;
pub use pwa_status::*;
pub use server::*;
pub use ws::*;
