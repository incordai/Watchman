// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Linux and anything else: Watchman asks the system for nothing here, so no
//! permission is listed and the window shows none. Siblings: `mac.rs`, `win.rs`.

use std::path::Path;

use super::{granted_store, Kind, State};

/// Linux and other non-macOS/Windows devices: assistant capabilities are managed
/// in ONE unified app allow list (`permissions-allowed`), without OS TCC popups.
pub(super) fn kinds() -> &'static [Kind] {
    &[
        Kind::Documents,
        Kind::Photos,
        Kind::Calendar,
        Kind::Contacts,
        Kind::Location,
        Kind::Weather,
    ]
}

pub(super) fn probe(kind: Kind, dir: &Path) -> (State, Option<&'static str>) {
    match kind {
        Kind::Calendar
        | Kind::Contacts
        | Kind::Photos
        | Kind::Documents
        | Kind::Location
        | Kind::Weather => (
            if granted_store::is_allowed(dir, kind) {
                State::Granted
            } else {
                State::NotDetermined
            },
            None,
        ),
        _ => (State::NotNeeded, None),
    }
}

pub(super) fn prompt(kind: Kind, dir: &Path) -> Result<(), String> {
    if kinds().contains(&kind) {
        return granted_store::allow(dir, kind);
    }
    Err("This system has no permission to ask for.".into())
}
