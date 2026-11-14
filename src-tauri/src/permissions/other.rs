//! Linux and anything else: Watchman asks the system for nothing here, so no
//! permission is listed and the window shows none. Siblings: `mac.rs`, `win.rs`.

use std::path::Path;

use super::{Kind, State};

pub(super) fn kinds() -> &'static [Kind] {
    &[]
}

pub(super) fn probe(_kind: Kind, _dir: &Path) -> (State, Option<&'static str>) {
    (State::NotNeeded, None)
}

pub(super) fn prompt(_kind: Kind, _dir: &Path) -> Result<(), String> {
    Err("This system has no permission to ask for.".into())
}
