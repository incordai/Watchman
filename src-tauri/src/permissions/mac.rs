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

use super::{
    automation_state, av_state, granted_store, open_settings, prompted, yes_no_state, Kind, State,
};

type CFTypeRef = *const c_void;

/// `AEAddressDesc`: a descriptor type and the handle to its data.
#[repr(C)]
struct AEDesc {
    descriptor_type: u32,
    data_handle: *mut c_void,
}

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> u8;
    fn AXIsProcessTrustedWithOptions(options: CFTypeRef) -> u8;
    static kAXTrustedCheckOptionPrompt: CFTypeRef;

    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;

    fn AECreateDesc(type_code: u32, data: *const c_void, size: isize, result: *mut AEDesc) -> i16;
    fn AEDisposeDesc(desc: *mut AEDesc) -> i16;
    fn AEDeterminePermissionToAutomateTarget(
        target: *const AEDesc,
        event_class: u32,
        event_id: u32,
        ask_user_if_needed: u8,
    ) -> i32;
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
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
}

#[link(name = "AVFoundation", kind = "framework")]
unsafe extern "C" {}

#[link(name = "CoreLocation", kind = "framework")]
unsafe extern "C" {}

#[link(name = "Contacts", kind = "framework")]
unsafe extern "C" {}

#[link(name = "Photos", kind = "framework")]
unsafe extern "C" {}

const SYSTEM_EVENTS: &str = "com.apple.systemevents";
const APPLE_CALENDAR: &str = "com.apple.iCal";
/// `typeApplicationBundleID` ('bund') and `typeWildCard` ('****').
const TYPE_BUNDLE_ID: u32 = u32::from_be_bytes(*b"bund");
const TYPE_WILDCARD: u32 = u32::from_be_bytes(*b"****");
/// `AVMediaTypeAudio`'s and `AVMediaTypeVideo`'s FourCC values.
const MEDIA_AUDIO: &str = "soun";
const MEDIA_VIDEO: &str = "vide";
/// How long a read of Automation may take before the row shows unknown. A
/// busy or frozen System Events can stall the system's answer for good.
const AUTOMATION_READ_WAIT: Duration = Duration::from_millis(1500);

/// The order the window lists them in — one unified Allow List for all desktop
/// and assistant capabilities, with Required permissions (Project Folders &
/// Microphone) first and Optional permissions (Gallery, Calendar, Contacts,
/// Automation, Accessibility, Screen Recording, Location/Geo, Weather) below.
pub(super) fn kinds() -> &'static [Kind] {
    &[
        Kind::Documents,
        Kind::Microphone,
        Kind::Camera,
        Kind::Photos,
        Kind::Calendar,
        Kind::Contacts,
        Kind::Automation,
        Kind::Accessibility,
        Kind::ScreenRecording,
        Kind::Location,
        Kind::Weather,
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
        Kind::Camera => av_state(camera_status()),
        Kind::Automation => read_automation_for(SYSTEM_EVENTS),
        Kind::Calendar => read_automation_for(APPLE_CALENDAR),
        Kind::Contacts => contacts_state(dir),
        Kind::Photos => photos_state(dir),
        Kind::Documents => documents_state(dir),
        Kind::Location => location_state(dir),
        Kind::Weather => {
            if granted_store::is_allowed(dir, Kind::Weather) {
                State::Granted
            } else {
                State::NotDetermined
            }
        }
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
        Kind::Camera => ask_camera(),
        Kind::Automation => {
            if ask_automation_for(SYSTEM_EVENTS) == State::Denied {
                // Refused before, so the system showed nothing: the page is
                // the only way left to turn it on.
                open_settings(kind)?;
            }
        }
        Kind::Calendar => {
            if ask_automation_for(APPLE_CALENDAR) == State::Denied {
                open_settings(kind)?;
            }
        }
        Kind::Contacts => {
            prompted::mark(dir, kind)?;
            if !ask_contacts() {
                open_settings(kind)?;
            }
        }
        Kind::Photos => {
            prompted::mark(dir, kind)?;
            if !ask_photos() {
                open_settings(kind)?;
            }
        }
        Kind::Location => {
            prompted::mark(dir, kind)?;
            if !ask_location() {
                open_settings(kind)?;
            }
        }
        Kind::Documents => {
            prompted::mark(dir, kind)?;
            // Request macOS Files & Folders access for every common project folder
            // (Desktop, Documents, Downloads) in one pass during setup so coding
            // and Orchestrator never trigger mid-session folder popups later.
            let dirs = protected_project_dirs();
            if dirs.is_empty() || dirs.iter().any(|p| std::fs::read_dir(p).is_err()) {
                open_settings(kind)?;
            }
        }
        Kind::Weather => {
            granted_store::allow(dir, Kind::Weather)?;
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

fn media_device(media_type: &str) -> Option<(&'static AnyClass, Retained<NSString>)> {
    let class = AnyClass::get(c"AVCaptureDevice")?;
    Some((class, NSString::from_str(media_type)))
}

fn av_media_status(media_type: &str) -> isize {
    let Some((class, media)) = media_device(media_type) else {
        return -1;
    };
    // SAFETY: `authorizationStatusForMediaType:` is a class method taking an
    // NSString and returning an NSInteger.
    unsafe { msg_send![class, authorizationStatusForMediaType: &*media] }
}

fn ask_av_media(media_type: &str) {
    let Some((class, media)) = media_device(media_type) else {
        return;
    };
    let done = RcBlock::new(|_granted: Bool| {});
    // SAFETY: `requestAccessForMediaType:completionHandler:` takes an
    // NSString and a block of one BOOL; the system copies the block, so
    // dropping ours after the call is fine.
    unsafe {
        let _: () = msg_send![class, requestAccessForMediaType: &*media, completionHandler: &*done];
    }
}

fn microphone_status() -> isize {
    av_media_status(MEDIA_AUDIO)
}

fn camera_status() -> isize {
    av_media_status(MEDIA_VIDEO)
}

/// The microphone's ask. Returns at once: the answer comes later through the
/// status, which the window polls, so nothing here waits on the person.
fn ask_microphone() {
    ask_av_media(MEDIA_AUDIO);
}

/// The camera's ask (`AVCaptureDevice.requestAccessForMediaType("vide")`).
fn ask_camera() {
    ask_av_media(MEDIA_VIDEO);
}

/// Trigger macOS's native CoreLocation permission prompt so Watchman is registered in
/// System Settings › Privacy & Security › Location Services (macOS has no "+" button there).
/// Keeps one `CLLocationManager` alive for the process so macOS does not dismiss the dialog early.
fn ask_location() -> bool {
    let Some(class) = AnyClass::get(c"CLLocationManager") else {
        return false;
    };
    let status: i32 = unsafe { msg_send![class, authorizationStatus] };
    // Only trigger the native prompt when NotDetermined (0). If Denied/Restricted (1/2),
    // return false so the caller opens System Settings directly where Watchman is now listed.
    if status != 0 {
        return false;
    }
    static LOCATION_MGR: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    let mgr_ptr = *LOCATION_MGR.get_or_init(|| unsafe {
        let obj: *mut objc2::runtime::AnyObject = msg_send![class, new];
        obj as usize
    });
    if mgr_ptr == 0 {
        return false;
    }
    let mgr = mgr_ptr as *mut objc2::runtime::AnyObject;
    unsafe {
        let _: () = msg_send![mgr, requestWhenInUseAuthorization];
        let _: () = msg_send![mgr, startUpdatingLocation];
    }
    true
}

/// Read CoreLocation authorization status without prompting.
fn location_state(dir: &Path) -> State {
    let Some(class) = AnyClass::get(c"CLLocationManager") else {
        return yes_no_state(false, prompted::was(dir, Kind::Location));
    };
    // SAFETY: `authorizationStatus` is a class method on `CLLocationManager` returning CLAuthorizationStatus (i32).
    let status: i32 = unsafe { msg_send![class, authorizationStatus] };
    match status {
        3 | 4 => State::Granted,
        1 | 2 => State::Denied,
        0 => yes_no_state(false, prompted::was(dir, Kind::Location)),
        _ => State::Unknown,
    }
}

/// Read Contacts authorization without prompting.
fn contacts_state(dir: &Path) -> State {
    let Some(class) = AnyClass::get(c"CNContactStore") else {
        return yes_no_state(false, prompted::was(dir, Kind::Contacts));
    };
    // CNEntityTypeContacts = 0
    let status: isize = unsafe { msg_send![class, authorizationStatusForEntityType: 0isize] };
    av_state(status)
}

/// Request Contacts access via CNContactStore when NotDetermined. Returns true if triggered.
fn ask_contacts() -> bool {
    let Some(class) = AnyClass::get(c"CNContactStore") else {
        return false;
    };
    let status: isize = unsafe { msg_send![class, authorizationStatusForEntityType: 0isize] };
    if status != 0 {
        return false;
    }
    let done = RcBlock::new(|_granted: Bool, _err: *mut objc2::runtime::AnyObject| {});
    unsafe {
        let store: *mut objc2::runtime::AnyObject = msg_send![class, new];
        if store.is_null() {
            return false;
        }
        let _: () = msg_send![store, requestAccessForEntityType: 0isize, completionHandler: &*done];
        let _: () = msg_send![store, release];
    }
    true
}

/// Read Photos / Gallery authorization without prompting.
fn photos_state(dir: &Path) -> State {
    let Some(class) = AnyClass::get(c"PHPhotoLibrary") else {
        return yes_no_state(false, prompted::was(dir, Kind::Photos));
    };
    let status: isize = unsafe { msg_send![class, authorizationStatus] };
    match status {
        3 | 4 => State::Granted,
        1 | 2 => State::Denied,
        0 => yes_no_state(false, prompted::was(dir, Kind::Photos)),
        _ => State::Unknown,
    }
}

/// Request Photos / Gallery access via PHPhotoLibrary when NotDetermined. Returns true if triggered.
fn ask_photos() -> bool {
    let Some(class) = AnyClass::get(c"PHPhotoLibrary") else {
        return false;
    };
    let status: isize = unsafe { msg_send![class, authorizationStatus] };
    if status != 0 {
        return false;
    }
    let done = RcBlock::new(|_status: isize| {});
    unsafe {
        let _: () = msg_send![class, requestAuthorization: &*done];
    }
    true
}

/// Common macOS TCC-protected project folders (`Desktop`, `Documents`, `Downloads`)
/// that exist on this user's machine.
fn protected_project_dirs() -> Vec<std::path::PathBuf> {
    let Ok(home) = std::env::var("HOME") else {
        return Vec::new();
    };
    let home = std::path::Path::new(&home);
    ["Desktop", "Documents", "Downloads"]
        .into_iter()
        .map(|name| home.join(name))
        .filter(|path| path.exists())
        .collect()
}

/// Check Project Folders access (Desktop, Documents, Downloads) without triggering
/// a macOS TCC prompt before the user clicks Allow in the unified setup box.
fn documents_state(dir: &Path) -> State {
    if !prompted::was(dir, Kind::Documents) {
        return State::NotDetermined;
    }
    let dirs = protected_project_dirs();
    let ok = !dirs.is_empty() && dirs.iter().all(|path| std::fs::read_dir(path).is_ok());
    yes_no_state(ok, true)
}

/// One call to the system about `bundle_id`: `ask` shows its dialog when
/// the person was never asked, and then waits for the answer.
fn determine_automation_for(bundle_id: &str, ask: bool) -> i32 {
    let id = bundle_id.as_bytes();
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

/// Automation's state for `bundle_id`, read without asking and without waiting forever.
fn read_automation_for(bundle_id: &'static str) -> State {
    static READING_EVENTS: AtomicBool = AtomicBool::new(false);
    static READING_CAL: AtomicBool = AtomicBool::new(false);
    let flag = if bundle_id == APPLE_CALENDAR {
        &READING_CAL
    } else {
        &READING_EVENTS
    };
    if flag.swap(true, Ordering::SeqCst) {
        return State::Unknown;
    }
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let state = automation_state(determine_automation_for(bundle_id, false));
        flag.store(false, Ordering::SeqCst);
        let _ = tx.send(state);
    });
    rx.recv_timeout(AUTOMATION_READ_WAIT)
        .unwrap_or(State::Unknown)
}

/// Automation's ask for `bundle_id`. The target app must be running for the system
/// to answer (`-600` otherwise), so it is started hidden first and the ask retried.
fn ask_automation_for(bundle_id: &str) -> State {
    let _ = std::process::Command::new("/usr/bin/open")
        .args(["-g", "-b", bundle_id])
        .status();
    let mut status = determine_automation_for(bundle_id, true);
    for _ in 0..10 {
        if status != -600 {
            break;
        }
        std::thread::sleep(Duration::from_millis(300));
        status = determine_automation_for(bundle_id, true);
    }
    automation_state(status)
}
