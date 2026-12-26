//! Live discovery matrix for Incord local daemons (`inmem`, `inagent`, `inbrowse`, `incu`).

#![deny(unsafe_code)]

use crate::agents::{LocalServiceInfo, discover_local_services};

pub type RuntimeServiceEntry = LocalServiceInfo;

pub fn discover_runtime_services() -> Vec<RuntimeServiceEntry> {
    discover_local_services()
}
