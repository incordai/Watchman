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

use super::{consent_state, Kind, State};

const CONSENT: &str =
    r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone";

const ELEVATED_NOTE: &str = "Windows needs no permission for this. Windows of programs run as administrator stay out of reach unless Watchman itself runs as administrator.";

pub(super) fn kinds() -> &'static [Kind] {
    &[Kind::Microphone, Kind::Accessibility, Kind::ScreenRecording]
}

pub(super) fn probe(kind: Kind, _dir: &Path) -> (State, Option<&'static str>) {
    match kind {
        Kind::Microphone => (microphone(), None),
        Kind::Accessibility => (State::NotNeeded, Some(ELEVATED_NOTE)),
        Kind::ScreenRecording | Kind::Automation => (State::NotNeeded, None),
    }
}

/// Never called on Windows: no state here is `NotDetermined`, so no button
/// is a Prompt. Refuses plainly if a caller tries.
pub(super) fn prompt(_kind: Kind, _dir: &Path) -> Result<(), String> {
    Err("Windows does not ask a desktop program for this; open its settings page instead.".into())
}

fn microphone() -> State {
    let account = read(HKEY_CURRENT_USER, CONSENT);
    let desktop = read(HKEY_CURRENT_USER, &format!(r"{CONSENT}\NonPackaged"));
    let machine = read(HKEY_LOCAL_MACHINE, CONSENT);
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
