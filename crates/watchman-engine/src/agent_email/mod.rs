//! Agent Email domain: address/header parsing, MIME extractor, mailbox rate limiter,
//! direct Resend client, local Mailpit client/starter, disposable mail.tm, and live `inagent` mail client.

#![deny(unsafe_code)]

pub mod client;
pub mod html_email;
pub mod internet;
pub mod local;
pub mod local_server;
pub mod mime;
pub mod parse;
pub mod rate_limit;
pub mod resend;
pub mod wire;
pub mod wire_provider;

pub use client::*;
pub use html_email::*;
pub use internet::*;
pub use local::*;
pub use local_server::*;
pub use mime::*;
pub use parse::*;
pub use rate_limit::*;
pub use resend::*;
pub use wire::*;
pub use wire_provider::*;
