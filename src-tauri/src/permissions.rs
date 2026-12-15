// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! What the system makes a person allow before Watchman can do some things:
//! the checks, the one-click asks, and the pages that hold each switch.
//!
//! Settings › Permissions and the first-run sheet
//! (`src/features/permissions/`) list one row per permission with its state
//! and an Allow button, and poll `permissions_status` about once a second
//! while open, so a switch flipped in System Settings shows up at once.
//!
//! # Per system
//!
//! - macOS: Accessibility, Screen Recording, Microphone, and Automation of
//!   System Events (`mac.rs`). None of them errors when missing: a click is
//!   dropped, a capture is wallpaper, a scripted command is refused, so each
//!   is asked about up front instead of being found out by failing.
//! - Windows: the microphone's privacy switches are read (`win.rs`).
//!   Accessibility and Screen Recording need no grant there and are reported
//!   as not needed.
//! - Elsewhere: nothing is listed.
//!
//! Speech Recognition and Calendars are deliberately not here: Watchman's
//! dictation runs its own model on the microphone's samples (`getUserMedia`,
//! `src/features/voice/model/dictation.ts`), and nothing in the app reads a
//! calendar, so neither system prompt would ever apply.
//!
//! # How an Allow click behaves
//!
//! The first click calls the system's own ask where there is one, and that is
//! remembered (the `prompted` file below). The system asks only once, so every later
//! click opens the exact Settings page instead (`settings_url`). That
//! one rule is `next_step`, and `permission_request` follows it.
//!
//! The Tauri commands are `permissions_status`, `permission_request` and
//! `permission_open_settings`; the window's `permissions.ts` is their only caller.

use std::path::Path;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

#[cfg(target_os = "macos")]
mod mac;
#[cfg(target_os = "macos")]
use mac as platform;

#[cfg(windows)]
mod win;
#[cfg(windows)]
use win as platform;

#[cfg(not(any(target_os = "macos", windows)))]
mod other;
#[cfg(not(any(target_os = "macos", windows)))]
use other as platform;

/// A permission the window lists. The names are what the window sends back.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Accessibility,
    ScreenRecording,
    Microphone,
    Camera,
    Automation,
    Calendar,
    Contacts,
    Photos,
    Documents,
    Location,
    Weather,
}

impl Kind {
    /// The name kept in the "already asked" / "allowed" files.
    pub(crate) fn key(self) -> &'static str {
        match self {
            Kind::Accessibility => "accessibility",
            Kind::ScreenRecording => "screen_recording",
            Kind::Microphone => "microphone",
            Kind::Camera => "camera",
            Kind::Automation => "automation",
            Kind::Calendar => "calendar",
            Kind::Contacts => "contacts",
            Kind::Photos => "photos",
            Kind::Documents => "documents",
            Kind::Location => "location",
            Kind::Weather => "weather",
        }
    }
}

/// Where a permission stands. Read back from its wire name too (`Deserialize`),
/// which is what `permissions_status` sends the window: a test holds the
/// two sides to the same names (`the_window_sends_and_reads_snake_case_names`).
/// Windows never builds `NotDetermined` itself (it has no ask to spend), and
/// the derive is also what keeps that variant from being dead code there.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    Granted,
    Denied,
    /// Never asked: the system's own ask will still show.
    NotDetermined,
    /// This system has no such switch.
    NotNeeded,
    /// The system would not say (a probe timed out, or nothing could be read).
    Unknown,
}

/// What an Allow click does now.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Step {
    /// The system's own ask.
    Prompt,
    /// The Settings page that holds the switch.
    OpenSettings,
    /// Nothing is left to do.
    None,
}

/// One row: the permission, its state, what its button does, and a fact
/// about this system worth showing under it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Entry {
    pub kind: Kind,
    pub state: State,
    pub next: Step,
    pub note: Option<&'static str>,
}

/// What a `permission_request` did, with the row as it stands afterwards.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Outcome {
    pub did: Step,
    pub entry: Entry,
}

/// What a button does for a state. `NotDetermined` still has the system's ask
/// to spend; a refusal or an unreadable state goes to the page where the switch
/// is, since asking again would show nothing.
pub(crate) fn next_step(state: State) -> Step {
    match state {
        State::NotDetermined => Step::Prompt,
        State::Denied | State::Unknown => Step::OpenSettings,
        State::Granted | State::NotNeeded => Step::None,
    }
}

/// The page that holds a permission's switch, for the system this runs on.
/// Both systems open it through the `open` crate, which hands a URI to the
/// shell (`/usr/bin/open`, `ShellExecuteW`). Written to be tested everywhere,
/// not only on the system that opens it.
pub(crate) fn settings_url(kind: Kind, mac: bool) -> Option<&'static str> {
    match (mac, kind) {
        (true, Kind::Accessibility) => {
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
        }
        (true, Kind::ScreenRecording) => {
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
        }
        (true, Kind::Microphone) => {
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone")
        }
        (true, Kind::Camera) => {
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Camera")
        }
        (true, Kind::Automation) => {
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Automation")
        }
        (true, Kind::Calendar) => {
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars")
        }
        (true, Kind::Contacts) => {
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Contacts")
        }
        (true, Kind::Photos) => {
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Photos")
        }
        (true, Kind::Documents) => {
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders")
        }
        (true, Kind::Location) => {
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices")
        }
        (true, Kind::Weather) => None,
        (false, Kind::Microphone) => Some("ms-settings:privacy-microphone"),
        (false, Kind::Camera) => Some("ms-settings:privacy-webcam"),
        (false, Kind::Calendar) => Some("ms-settings:privacy-calendar"),
        (false, Kind::Contacts) => Some("ms-settings:privacy-contacts"),
        (false, Kind::Photos) => Some("ms-settings:privacy-pictures"),
        (false, Kind::Documents) => Some("ms-settings:privacy-documents"),
        (false, Kind::Location) => Some("ms-settings:privacy-location"),
        (false, _) => None,
    }
}

fn open_settings(kind: Kind) -> Result<(), String> {
    let url = settings_url(kind, cfg!(target_os = "macos"))
        .ok_or("This system has no settings page for that.")?;
    open::that(url).map_err(|e| format!("Couldn't open the settings page: {e}"))
}

/// Accessibility and Screen Recording have no "not asked yet" in the system's
/// own answer, only yes or no. Whether Watchman already used the system's ask
/// tells the two apart: not granted and never asked is `NotDetermined`, not
/// granted after the ask is `Denied`.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn yes_no_state(granted: bool, asked_before: bool) -> State {
    match (granted, asked_before) {
        (true, _) => State::Granted,
        (false, true) => State::Denied,
        (false, false) => State::NotDetermined,
    }
}

/// What `AEDeterminePermissionToAutomateTarget` answered for System Events
/// (an `OSStatus`). It reads the answer without asking when called with
/// "ask" off.
/// - 0: allowed.
/// - -1743 (`errAEEventNotPermitted`): refused.
/// - -1744 (`errAEEventWouldRequireUserConsent`): never asked.
/// - -600 (`procNotFound`): System Events is not running. Nothing is known,
///   and nothing is refused either; asking starts it, and the answer then
///   follows, so this is a state that still has an ask to spend.
///
/// Anything else is a failure to read, shown as unknown.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn automation_state(status: i32) -> State {
    match status {
        0 => State::Granted,
        -1743 => State::Denied,
        -1744 | -600 => State::NotDetermined,
        _ => State::Unknown,
    }
}

/// `AVCaptureDevice.authorizationStatus`: 0 not determined, 1 restricted (by
/// a profile, which the person cannot lift here, so it reads as refused),
/// 2 denied, 3 authorized.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn av_state(status: isize) -> State {
    match status {
        0 => State::NotDetermined,
        1 | 2 => State::Denied,
        3 => State::Granted,
        _ => State::Unknown,
    }
}

/// Windows' microphone privacy switches, each read as the text Windows keeps
/// (`Allow` or `Deny`; nothing where the switch was never written). One
/// `Deny` anywhere shuts the microphone, so it wins; otherwise one `Allow`
/// says it is on; with nothing readable the state is unknown, not guessed.
#[cfg(any(windows, test))]
pub(crate) fn consent_state(values: &[Option<&str>]) -> State {
    let said = |word: &str| {
        values
            .iter()
            .flatten()
            .any(|v| v.eq_ignore_ascii_case(word))
    };
    if said("Deny") {
        State::Denied
    } else if said("Allow") {
        State::Granted
    } else {
        State::Unknown
    }
}

/// The kinds the ask was already used for. A small file in the app data
/// folder, one name per line, written whole beside itself and moved into
/// place (like `install_stamp.rs`) so a read never sees half of it. Kept
/// here, not in the window's storage, so the command that decides between "ask"
/// and "open Settings" owns what it decides on.
#[cfg(any(target_os = "macos", test))]
pub(crate) mod prompted {
    use super::*;
    use std::collections::BTreeSet;

    const FILE: &str = "permissions-asked";

    pub(crate) fn read(dir: &Path) -> BTreeSet<String> {
        std::fs::read_to_string(dir.join(FILE))
            .map(|text| {
                text.lines()
                    .map(str::trim)
                    .filter(|l| !l.is_empty())
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default()
    }

    pub(crate) fn was(dir: &Path, kind: Kind) -> bool {
        read(dir).contains(kind.key())
    }

    pub(crate) fn mark(dir: &Path, kind: Kind) -> Result<(), String> {
        let mut kinds = read(dir);
        if !kinds.insert(kind.key().to_string()) {
            return Ok(());
        }
        std::fs::create_dir_all(dir).map_err(|e| format!("cannot make {}: {e}", dir.display()))?;
        let body: String = kinds.iter().map(|k| format!("{k}\n")).collect();
        let partial = dir.join(format!("{FILE}.partial"));
        std::fs::write(&partial, body)
            .map_err(|e| format!("cannot write {}: {e}", partial.display()))?;
        std::fs::rename(&partial, dir.join(FILE))
            .map_err(|e| format!("cannot write {}: {e}", dir.join(FILE).display()))
    }
}

/// App-managed allow-list flags (e.g. `weather` live location/weather context) kept
/// beside `permissions-asked` so the user manages every assistant permission in ONE list.
pub(crate) mod granted_store {
    use super::*;
    use std::collections::BTreeSet;

    const FILE: &str = "permissions-allowed";

    pub(crate) fn read(dir: &Path) -> BTreeSet<String> {
        std::fs::read_to_string(dir.join(FILE))
            .map(|text| {
                text.lines()
                    .map(str::trim)
                    .filter(|l| !l.is_empty())
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default()
    }

    pub(crate) fn is_allowed(dir: &Path, kind: Kind) -> bool {
        read(dir).contains(kind.key())
    }

    pub(crate) fn allow(dir: &Path, kind: Kind) -> Result<(), String> {
        let mut kinds = read(dir);
        if !kinds.insert(kind.key().to_string()) {
            return Ok(());
        }
        std::fs::create_dir_all(dir).map_err(|e| format!("cannot make {}: {e}", dir.display()))?;
        let body: String = kinds.iter().map(|k| format!("{k}\n")).collect();
        let partial = dir.join(format!("{FILE}.partial"));
        std::fs::write(&partial, body)
            .map_err(|e| format!("cannot write {}: {e}", partial.display()))?;
        std::fs::rename(&partial, dir.join(FILE))
            .map_err(|e| format!("cannot write {}: {e}", dir.join(FILE).display()))
    }
}

/// Check whether `kind` is currently granted without triggering any OS prompt.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn is_granted(app: &AppHandle, kind: Kind) -> bool {
    let Ok(dir) = data_dir(app) else {
        return false;
    };
    matches!(
        platform::probe(kind, &dir).0,
        State::Granted | State::NotNeeded
    )
}

fn data_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

fn entry(kind: Kind, dir: &Path) -> Entry {
    let (state, note) = platform::probe(kind, dir);
    Entry {
        kind,
        state,
        next: next_step(state),
        note,
    }
}

fn status(dir: &Path) -> Vec<Entry> {
    platform::kinds()
        .iter()
        .map(|kind| entry(*kind, dir))
        .collect()
}

/// Does what the button says for `kind` now, and reads the row again.
/// Rereading first, not trusting the window's last poll: the state may have
/// changed since, and a Prompt spent on a state that is already Denied shows nothing.
fn request(kind: Kind, dir: &Path) -> Result<Outcome, String> {
    if !platform::kinds().contains(&kind) {
        return Err("This system has no such permission.".into());
    }
    let before = entry(kind, dir);
    match before.next {
        Step::Prompt => platform::prompt(kind, dir)?,
        Step::OpenSettings => open_settings(kind)?,
        Step::None => {}
    }
    Ok(Outcome {
        did: before.next,
        entry: entry(kind, dir),
    })
}

/// Every permission this system lists, with its state. Read off the main
/// thread: a probe can wait on the system (Automation asks another program).
#[tauri::command]
pub async fn permissions_status(app: AppHandle) -> Result<Vec<Entry>, String> {
    let dir = data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || status(&dir))
        .await
        .map_err(|e| e.to_string())
}

/// The Allow button: the system's ask the first time, its Settings page after.
/// Waits for the ask to be answered only where the system does (Automation).
#[tauri::command]
pub async fn permission_request(app: AppHandle, kind: Kind) -> Result<Outcome, String> {
    let dir = data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || request(kind, &dir))
        .await
        .map_err(|e| e.to_string())?
}

/// Opens the page that holds the switch, whatever the state is. For a row
/// whose button already asked and the person wants the page anyway.
#[tauri::command]
pub fn permission_open_settings(kind: Kind) -> Result<(), String> {
    if !platform::kinds().contains(&kind) {
        return Err("This system has no such permission.".into());
    }
    open_settings(kind)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_never_asked_permission_prompts_and_a_refused_one_opens_its_page() {
        assert_eq!(next_step(State::NotDetermined), Step::Prompt);
        assert_eq!(next_step(State::Denied), Step::OpenSettings);
        assert_eq!(next_step(State::Unknown), Step::OpenSettings);
        assert_eq!(next_step(State::Granted), Step::None);
        assert_eq!(next_step(State::NotNeeded), Step::None);
    }

    #[test]
    fn a_yes_or_no_permission_is_not_determined_until_the_ask_was_spent() {
        assert_eq!(yes_no_state(true, false), State::Granted);
        assert_eq!(yes_no_state(true, true), State::Granted);
        assert_eq!(yes_no_state(false, false), State::NotDetermined);
        assert_eq!(yes_no_state(false, true), State::Denied);
    }

    #[test]
    fn system_events_answers_decode_to_the_states_a_row_shows() {
        assert_eq!(automation_state(0), State::Granted);
        assert_eq!(automation_state(-1743), State::Denied);
        assert_eq!(automation_state(-1744), State::NotDetermined);
        assert_eq!(automation_state(-600), State::NotDetermined);
        assert_eq!(automation_state(-50), State::Unknown);
    }

    #[test]
    fn the_microphone_status_a_mac_reports_decodes_and_a_restriction_reads_as_refused() {
        assert_eq!(av_state(0), State::NotDetermined);
        assert_eq!(av_state(1), State::Denied);
        assert_eq!(av_state(2), State::Denied);
        assert_eq!(av_state(3), State::Granted);
        assert_eq!(av_state(9), State::Unknown);
    }

    #[test]
    fn one_deny_among_the_windows_switches_wins_and_nothing_readable_is_unknown() {
        assert_eq!(
            consent_state(&[Some("Allow"), Some("Allow")]),
            State::Granted
        );
        assert_eq!(consent_state(&[Some("Allow"), Some("Deny")]), State::Denied);
        assert_eq!(consent_state(&[None, Some("allow")]), State::Granted);
        assert_eq!(consent_state(&[None, None]), State::Unknown);
        assert_eq!(consent_state(&[Some("Prompt")]), State::Unknown);
    }

    #[test]
    fn each_macos_permission_opens_its_own_privacy_list() {
        let want = [
            (Kind::Accessibility, "Privacy_Accessibility"),
            (Kind::ScreenRecording, "Privacy_ScreenCapture"),
            (Kind::Microphone, "Privacy_Microphone"),
            (Kind::Camera, "Privacy_Camera"),
            (Kind::Automation, "Privacy_Automation"),
            (Kind::Calendar, "Privacy_Calendars"),
            (Kind::Contacts, "Privacy_Contacts"),
            (Kind::Photos, "Privacy_Photos"),
            (Kind::Documents, "Privacy_FilesAndFolders"),
            (Kind::Location, "Privacy_LocationServices"),
        ];
        for (kind, pane) in want {
            let url = settings_url(kind, true).unwrap();
            assert_eq!(
                url,
                format!("x-apple.systempreferences:com.apple.preference.security?{pane}")
            );
        }
        assert_eq!(settings_url(Kind::Weather, true), None);
    }

    #[test]
    fn windows_has_a_page_for_the_microphone_and_location_and_none_for_what_it_does_not_need() {
        assert_eq!(
            settings_url(Kind::Microphone, false),
            Some("ms-settings:privacy-microphone")
        );
        assert_eq!(
            settings_url(Kind::Camera, false),
            Some("ms-settings:privacy-webcam")
        );
        assert_eq!(
            settings_url(Kind::Calendar, false),
            Some("ms-settings:privacy-calendar")
        );
        assert_eq!(
            settings_url(Kind::Contacts, false),
            Some("ms-settings:privacy-contacts")
        );
        assert_eq!(
            settings_url(Kind::Photos, false),
            Some("ms-settings:privacy-pictures")
        );
        assert_eq!(
            settings_url(Kind::Documents, false),
            Some("ms-settings:privacy-documents")
        );
        assert_eq!(
            settings_url(Kind::Location, false),
            Some("ms-settings:privacy-location")
        );
        assert_eq!(settings_url(Kind::Accessibility, false), None);
        assert_eq!(settings_url(Kind::ScreenRecording, false), None);
        assert_eq!(settings_url(Kind::Automation, false), None);
        assert_eq!(settings_url(Kind::Weather, false), None);
    }

    #[test]
    fn the_window_sends_and_reads_snake_case_names() {
        let kind: Kind = serde_json::from_str("\"screen_recording\"").unwrap();
        assert_eq!(kind, Kind::ScreenRecording);
        assert_eq!(
            serde_json::to_string(&State::NotDetermined).unwrap(),
            "\"not_determined\""
        );
        let back: State = serde_json::from_str("\"not_determined\"").unwrap();
        assert_eq!(back, State::NotDetermined);
        assert_eq!(
            serde_json::to_string(&Step::OpenSettings).unwrap(),
            "\"open_settings\""
        );
    }

    fn scratch(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "watchman-permissions-{name}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_spent_ask_is_remembered_per_permission_across_reads() {
        let dir = scratch("asked");
        assert!(!prompted::was(&dir, Kind::Accessibility));
        prompted::mark(&dir, Kind::Accessibility).unwrap();
        prompted::mark(&dir, Kind::Accessibility).unwrap();
        assert!(prompted::was(&dir, Kind::Accessibility));
        assert!(!prompted::was(&dir, Kind::ScreenRecording));
        prompted::mark(&dir, Kind::ScreenRecording).unwrap();
        assert!(prompted::was(&dir, Kind::ScreenRecording));
        assert!(prompted::was(&dir, Kind::Accessibility));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_missing_asked_file_reads_as_nothing_asked() {
        let parent = scratch("none");
        let dir = parent.join("not-made");
        assert!(prompted::read(&dir).is_empty());
        std::fs::remove_dir_all(parent).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn on_windows_only_the_microphone_can_be_blocked() {
        let kinds = platform::kinds();
        assert!(kinds.contains(&Kind::Microphone));
        assert!(kinds.contains(&Kind::Camera));
        assert!(kinds.contains(&Kind::Calendar));
        assert!(kinds.contains(&Kind::Contacts));
        assert!(kinds.contains(&Kind::Photos));
        assert!(kinds.contains(&Kind::Documents));
        assert!(kinds.contains(&Kind::Location));
        assert!(kinds.contains(&Kind::Weather));
        assert!(!kinds.contains(&Kind::Automation));
        let dir = scratch("win");
        for entry in status(&dir) {
            if matches!(entry.kind, Kind::Accessibility | Kind::ScreenRecording) {
                assert_eq!(entry.state, State::NotNeeded);
                assert_eq!(entry.next, Step::None);
            }
        }
        // Granting Weather flips it to Granted in the unified allow list without OS popups.
        let outcome = request(Kind::Weather, &dir).expect("weather allow");
        assert_eq!(outcome.entry.state, State::Granted);
        assert_eq!(outcome.entry.next, Step::None);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn asking_for_a_permission_windows_does_not_have_is_refused() {
        let dir = scratch("win-refuse");
        assert!(request(Kind::Automation, &dir).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
