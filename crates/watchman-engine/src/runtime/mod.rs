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
pub use server::*;
pub use ws::*;
