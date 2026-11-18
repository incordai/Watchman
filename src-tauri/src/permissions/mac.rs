// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! macOS: Accessibility, Screen Recording, Microphone, and Automation of
//! System Events, each read and asked for through the system's own calls.
//!
//! # What each one is, and why it is here
//!
//! None of them errors when missing: a click is dropped, a capture is
//! wallpaper, a command to System Events is refused. So each is asked about
//! before it is needed, and the person is shown which one is missing.
//!
//! - Accessibility: `AXIsProcessTrusted` reads it; `AXIsProcessTrustedWithOptions`
//!   with the prompt option asks. The answer is only yes or no.
//! - Screen Recording: `CGPreflightScreenCaptureAccess` reads it;
//!   `CGRequestScreenCaptureAccess` asks. Also only yes or no, and a grant
//!   takes effect only after Watchman relaunches (the window offers that).
//! - Microphone: `AVCaptureDevice`'s status and `requestAccess`, the one with a
//!   real "not asked yet".
//! - Automation: `AEDeterminePermissionToAutomateTarget` for System Events,
//!   read with "ask" off and asked with it on. Asking waits until the
//!   person answers, and the target must be running for the system to say anything.
//!
//! Accessibility and Screen Recording have no "not asked yet", so
//! Watchman remembers that it used the ask (`prompted`, in the parent) and the
//! state follows from that (`yes_no_state`). The system asks only once, so a
//! later click opens the page instead (`next_step`).
//!
//! # No new package
//!
//! Plain C calls into frameworks the app already links, declared below, and the
//! Objective-C runtime through `objc2` and `block2`, which are already
//! dependencies, for `AVCaptureDevice`. Every Core Foundation reference made
//! here is released here.
//!
//! The entitlement and the usage text each needs are in
//! `src-tauri/Entitlements.plist` and `Info.plist` (Automation:
//! `com.apple.security.automation.apple-events` and `NSAppleEventsUsageDescription`).
//! Without them the system refuses without asking.
//!
//! Sibling: `win.rs`, which answers the same calls on Windows.

use std::ffi::c_void;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::Duration;

use block2::RcBlock;
use objc2::msg_send;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, Bool};
use objc2_foundation::NSString;

use super::{automation_state, av_state, open_settings, prompted, yes_no_state, Kind, State};

type CFTypeRef = *const c_void;

/// `AEAddressDesc`: a descriptor type and the handle to its data.
#[repr(C)]
struct AEDesc {
    descriptor_type: u32,
    data_handle: *mut c_void,
}

#[link(name = "ApplicationServices", kind = "framework")]
#[link(name = "CoreFoundation", kind = "framework")]
#[link(name = "AVFoundation", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> u8;
    fn AXIsProcessTrustedWithOptions(options: CFTypeRef) -> u8;
    static kAXTrustedCheckOptionPrompt: CFTypeRef;

    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;

    static kCFBooleanTrue: CFTypeRef;
    // Only their addresses are passed, as CFDictionaryCreate asks.
    static kCFTypeDictionaryKeyCallBacks: c_void;
    static kCFTypeDictionaryValueCallBacks: c_void;
    fn CFDictionaryCreate(
        allocator: CFTypeRef,
        keys: *const CFTypeRef,
        values: *const CFTypeRef,
        count: isize,
        key_callbacks: *const c_void,
        value_callbacks: *const c_void,
    ) -> CFTypeRef;
    fn CFRelease(object: CFTypeRef);

    fn AECreateDesc(type_code: u32, data: *const c_void, size: isize, result: *mut AEDesc) -> i16;
    fn AEDisposeDesc(desc: *mut AEDesc) -> i16;
    fn AEDeterminePermissionToAutomateTarget(
        target: *const AEDesc,
        event_class: u32,
        event_id: u32,
        ask_user_if_needed: u8,
    ) -> i32;
}

const SYSTEM_EVENTS: &str = "com.apple.systemevents";
/// `typeApplicationBundleID` ('bund') and `typeWildCard` ('****').
const TYPE_BUNDLE_ID: u32 = u32::from_be_bytes(*b"bund");
const TYPE_WILDCARD: u32 = u32::from_be_bytes(*b"****");
/// `AVMediaTypeAudio`'s value.
const MEDIA_AUDIO: &str = "soun";
/// How long a read of Automation may take before the row shows unknown. A
/// busy or frozen System Events can stall the system's answer for good.
const AUTOMATION_READ_WAIT: Duration = Duration::from_millis(1500);

/// The order the window lists them in.
pub(super) fn kinds() -> &'static [Kind] {
    &[
        Kind::Microphone,
        Kind::Accessibility,
        Kind::ScreenRecording,
        Kind::Automation,
    ]
}

pub(super) fn probe(kind: Kind, dir: &Path) -> (State, Option<&'static str>) {
    let state = match kind {
        Kind::Accessibility => {
            // SAFETY: an argument-free read of this process's own state; it
            // neither prompts nor changes anything.
            let trusted = unsafe { AXIsProcessTrusted() } != 0;
            yes_no_state(trusted, prompted::was(dir, kind))
        }
        Kind::ScreenRecording => {
            // SAFETY: as above: a read that never prompts.
            let granted = unsafe { CGPreflightScreenCaptureAccess() };
            yes_no_state(granted, prompted::was(dir, kind))
        }
        Kind::Microphone => av_state(microphone_status()),
        Kind::Automation => read_automation(),
    };
    (state, None)
}

/// The system's own ask for `kind`, once. Called only for a `NotDetermined` row.
pub(super) fn prompt(kind: Kind, dir: &Path) -> Result<(), String> {
    match kind {
        Kind::Accessibility => {
            // Remembered before the ask: it is spent however it is answered.
            prompted::mark(dir, kind)?;
            ask_accessibility();
        }
        Kind::ScreenRecording => {
            prompted::mark(dir, kind)?;
            // SAFETY: shows the system's dialog (or nothing, if already
            // answered) and returns; no argument.
            unsafe { CGRequestScreenCaptureAccess() };
        }
        Kind::Microphone => ask_microphone(),
        Kind::Automation => {
            if ask_automation() == State::Denied {
                // Refused before, so the system showed nothing: the page is
                // the only way left to turn it on.
                open_settings(kind)?;
            }
        }
    }
    Ok(())
}

/// Accessibility's ask: the system's dialog, with its button to the list.
/// Needs a dictionary holding the one "prompt" option, released after.
fn ask_accessibility() {
    // SAFETY: `keys` and `values` each hold one valid Core Foundation
    // constant and outlive the call; the callbacks are the system's own
    // statics. The dictionary created is released once, after its only use.
    unsafe {
        let keys = [kAXTrustedCheckOptionPrompt];
        let values = [kCFBooleanTrue];
        let options = CFDictionaryCreate(
            std::ptr::null(),
            keys.as_ptr(),
            values.as_ptr(),
            1,
            &raw const kCFTypeDictionaryKeyCallBacks,
            &raw const kCFTypeDictionaryValueCallBacks,
        );
        AXIsProcessTrustedWithOptions(options);
        if !options.is_null() {
            CFRelease(options);
        }
    }
}

/// `AVCaptureDevice`, looked up by name so the framework's link is the only
/// thing it needs, and the audio media type's name.
fn audio_device() -> Option<(&'static AnyClass, Retained<NSString>)> {
    let class = AnyClass::get(c"AVCaptureDevice")?;
    Some((class, NSString::from_str(MEDIA_AUDIO)))
}

fn microphone_status() -> isize {
    let Some((class, audio)) = audio_device() else {
        return -1;
    };
    // SAFETY: `authorizationStatusForMediaType:` is a class method taking an
    // NSString and returning an NSInteger.
    unsafe { msg_send![class, authorizationStatusForMediaType: &*audio] }
}

/// The microphone's ask. Returns at once: the answer comes later through the
/// status, which the window polls, so nothing here waits on the person.
fn ask_microphone() {
    let Some((class, audio)) = audio_device() else {
        return;
    };
    let done = RcBlock::new(|_granted: Bool| {});
    // SAFETY: `requestAccessForMediaType:completionHandler:` takes an
    // NSString and a block of one BOOL; the system copies the block, so
    // dropping ours after the call is fine.
    unsafe {
        let _: () = msg_send![class, requestAccessForMediaType: &*audio, completionHandler: &*done];
    }
}

/// One call to the system about System Events: `ask` shows its dialog when
/// the person was never asked, and then waits for the answer.
fn determine_automation(ask: bool) -> i32 {
    let id = SYSTEM_EVENTS.as_bytes();
    let mut target = AEDesc {
        descriptor_type: 0,
        data_handle: std::ptr::null_mut(),
    };
    // SAFETY: `id` outlives the call, which copies it; `target` is disposed
    // exactly once, and only after it was created.
    unsafe {
        let made = AECreateDesc(
            TYPE_BUNDLE_ID,
            id.as_ptr().cast(),
            id.len() as isize,
            &mut target,
        );
        if made != 0 {
            return i32::from(made);
        }
        let status = AEDeterminePermissionToAutomateTarget(
            &target,
            TYPE_WILDCARD,
            TYPE_WILDCARD,
            ask.into(),
        );
        AEDisposeDesc(&mut target);
        status
    }
}

/// Automation's state, read without asking and without waiting forever. One
/// read at a time: a stalled read is left to finish on its own, and the
/// polls in the meantime say unknown instead of piling up behind it.
fn read_automation() -> State {
    static READING: AtomicBool = AtomicBool::new(false);
    if READING.swap(true, Ordering::SeqCst) {
        return State::Unknown;
    }
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let state = automation_state(determine_automation(false));
        READING.store(false, Ordering::SeqCst);
        let _ = tx.send(state);
    });
    rx.recv_timeout(AUTOMATION_READ_WAIT)
        .unwrap_or(State::Unknown)
}

/// Automation's ask. System Events must be running for the system to answer
/// (`-600` otherwise), so it is started hidden first and the ask retried
/// while it comes up. Waits for the person to answer.
fn ask_automation() -> State {
    let _ = std::process::Command::new("/usr/bin/open")
        .args(["-g", "-b", SYSTEM_EVENTS])
        .status();
    let mut status = determine_automation(true);
    for _ in 0..10 {
        if status != -600 {
            break;
        }
        std::thread::sleep(Duration::from_millis(300));
        status = determine_automation(true);
    }
    automation_state(status)
}
