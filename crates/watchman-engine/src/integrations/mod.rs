//! Integrations domain: connectors store (`connectors.json`), scoped secret metadata vault,
//! tracker REST clients, calendar/reminders, link preview, loopback OAuth, media cache/capture,
//! rate limits, social API calls, and LAN IP.

#![deny(unsafe_code)]

pub mod calendar;
pub mod connector_ops;
pub mod connectors;
pub mod inbox_items;
pub mod inbox_settings;
pub mod lan;
pub mod link_preview;
pub mod media;
pub mod oauth_loopback;
pub mod rate_limits;
pub mod social_calls;
pub mod social_login;
pub mod tracker_ops;
pub mod trackers;
pub mod vault;

pub use calendar::*;
pub use connector_ops::*;
pub use connectors::*;
pub use inbox_items::*;
pub use inbox_settings::*;
pub use lan::*;
pub use link_preview::*;
pub use media::*;
pub use oauth_loopback::*;
pub use rate_limits::*;
pub use social_calls::*;
pub use social_login::*;
pub use tracker_ops::*;
pub use trackers::*;
pub use vault::*;
