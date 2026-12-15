// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Windows: the microphone's privacy switches, and the two permissions
//! Windows has no switch for.
//!
//! - Microphone: Settings › Privacy › Microphone keeps its switches in the
//!   registry under `CapabilityAccessManager\ConsentStore\microphone`, as
//!   `Allow` or `Deny`. Read here: the account-wide switch, the one for desktop
//!   programs (`NonPackaged`, which is what Watchman is), and the machine-wide
//!   one in HKLM that a policy can set. There is no prompt to call: Windows
//!   never asks a desktop program, so Allow opens the page. The per-program
//!   list under `NonPackaged` is not read: the program that captures is
//!   WebView2's helper, not Watchman's own executable, so its entry would
//!   answer for the wrong program.
//! - Accessibility: UI Automation needs no grant. One limit is worth showing:
//!   windows of programs run as administrator are out of reach unless the
//!   program controlling them is elevated too (UIPI), so the row says so.
//! - Screen Recording: Windows has no such switch.
//!
//! Sibling: `mac.rs`, which answers the same four calls for macOS.

use std::path::Path;

use windows_sys::Win32::Foundation::ERROR_SUCCESS;
use windows_sys::Win32::System::Registry::{
    RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ,
};

use super::{consent_state, granted_store, Kind, State};

const CONSENT: &str =
    r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone";
const CAMERA_CONSENT: &str =
    r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\webcam";
const CALENDAR_CONSENT: &str =
    r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\appointments";
const CONTACTS_CONSENT: &str =
    r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\contacts";
const PHOTOS_CONSENT: &str = r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\picturesLibrary";
const DOCUMENTS_CONSENT: &str = r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\documentsLibrary";
const LOCATION_CONSENT: &str =
    r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\location";

const ELEVATED_NOTE: &str = "Windows needs no permission for this. Windows of programs run as administrator stay out of reach unless Watchman itself runs as administrator.";

pub(super) fn kinds() -> &'static [Kind] {
    &[
        Kind::Documents,
        Kind::Microphone,
        Kind::Camera,
        Kind::Photos,
        Kind::Calendar,
        Kind::Contacts,
        Kind::Accessibility,
        Kind::ScreenRecording,
        Kind::Location,
        Kind::Weather,
    ]
}

pub(super) fn probe(kind: Kind, dir: &Path) -> (State, Option<&'static str>) {
    match kind {
        Kind::Microphone => (read_consent(CONSENT), None),
        Kind::Camera => (read_consent(CAMERA_CONSENT), None),
        Kind::Calendar => (read_consent(CALENDAR_CONSENT), None),
        Kind::Contacts => (read_consent(CONTACTS_CONSENT), None),
        Kind::Photos => (read_consent(PHOTOS_CONSENT), None),
        Kind::Documents => (read_consent(DOCUMENTS_CONSENT), None),
        Kind::Location => (read_consent(LOCATION_CONSENT), None),
        Kind::Accessibility => (State::NotNeeded, Some(ELEVATED_NOTE)),
        Kind::ScreenRecording | Kind::Automation => (State::NotNeeded, None),
        Kind::Weather => (
            if granted_store::is_allowed(dir, Kind::Weather) {
                State::Granted
            } else {
                State::NotDetermined
            },
            None,
        ),
    }
}

/// On Windows, OS-managed switches open Settings directly, while app-level
/// allow-list items (`Weather`) are granted immediately in one click.
pub(super) fn prompt(kind: Kind, dir: &Path) -> Result<(), String> {
    if kind == Kind::Weather {
        return granted_store::allow(dir, Kind::Weather);
    }
    Err("Windows does not ask a desktop program for this; open its settings page instead.".into())
}

fn read_consent(subkey: &str) -> State {
    let account = read(HKEY_CURRENT_USER, subkey);
    let desktop = read(HKEY_CURRENT_USER, &format!(r"{subkey}\NonPackaged"));
    let machine = read(HKEY_LOCAL_MACHINE, subkey);
    consent_state(&[account.as_deref(), desktop.as_deref(), machine.as_deref()])
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// The `Value` text under `subkey`, or nothing if the key or value is not
/// there (or is longer than any answer Windows writes).
fn read(root: HKEY, subkey: &str) -> Option<String> {
    let subkey = wide(subkey);
    let name = wide("Value");
    let mut buffer = [0u16; 32];
    let mut bytes = std::mem::size_of_val(&buffer) as u32;
    // SAFETY: both names are NUL-terminated and outlive the call, and `bytes`
    // is the size in bytes of `buffer`, which the call writes into.
    let status = unsafe {
        RegGetValueW(
            root,
            subkey.as_ptr(),
            name.as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            buffer.as_mut_ptr().cast(),
            &mut bytes,
        )
    };
    if status != ERROR_SUCCESS {
        return None;
    }
    let chars = (bytes as usize / 2).min(buffer.len());
    let text = String::from_utf16_lossy(&buffer[..chars]);
    Some(text.trim_end_matches('\0').to_string())
}
