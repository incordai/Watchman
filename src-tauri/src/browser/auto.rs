// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The snapshot an agent is handed without asking (the owner: an agent should
//! not spend tool calls opening the browser and taking pictures). When an agent's
//! turn ends having changed UI files, and a Watchman Browser tab is showing the
//! project's dev server, Watchman looks at that tab for it: it waits for the page
//! to have taken the change (a reload, or a hot update in place, which
//! `design.js` `changes` and the poller in `browser.rs` notice; else it reloads
//! the page), draws it in the views the owner last used and a phone's, collects
//! the console's errors, and returns one short note. `src/features/browser/model/
//! autoSnapshot.ts` writes that note into the agent's next turn, paths only.
//!
//! The decision is [`decide`], all of it facts the window gathers at the turn's
//! end ([`AutoRequest`]): nothing here is a guess about which files are UI (the
//! project's settings say, by file kind) or which tab is the project's (a local
//! address, or the project's configured dev URL).
//!
//! Never more than once for a turn ([`SENT`]); never for an orchestration
//! worker, unless its lead asked (`lead_asked`); never blocks anything: it runs
//! after the turn is over, and what it cannot do is one plain line in the note.

use std::collections::BTreeMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Url};

use super::agent::ask;
use super::look::wait_loaded;
use super::page_tools::{console_of, local_page};
use super::snapshot::{take, Ask, Moment, Shot};
use super::tabs::{self, DeviceView, TabInfo};

/// How long the page gets to take an edit and finish loading.
const PAGE_WAIT: Duration = Duration::from_secs(8);
/// A hot update's moment to land in the page before it is drawn.
const AFTER_UPDATE: Duration = Duration::from_millis(700);
/// All the pictures may take.
const PICTURE_BUDGET: Duration = Duration::from_secs(25);
/// How many errors the note names, and how long each may be.
const NOTE_ERRORS: usize = 3;
const NOTE_ERROR_CHARS: usize = 160;
pub(crate) const RELOAD_SCRIPT: &str =
    "(function(){try{var d=window.__watchmanDesign;return d&&d.reload?d.reload():null}catch(e){return null}})()";

/// The turn each session was last looked at for. A turn is looked at once, so a
/// failure is not retried and a second UI change in the same turn is the same turn.
static SENT: Mutex<BTreeMap<String, String>> = Mutex::new(BTreeMap::new());

/// What the window knows when an agent's turn ends.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoRequest {
    pub session: String,
    /// The turn, by a key that is the same for all of it (its user message's id).
    pub turn: String,
    /// How long ago the turn began, in milliseconds.
    pub turn_age_ms: u64,
    /// The files the turn wrote (the agent's own edits, as the transcript records them).
    #[serde(default)]
    pub changed: Vec<String>,
    /// The file kinds (extensions) this project counts as UI, from its settings.
    #[serde(default)]
    pub ui_kinds: Vec<String>,
    /// The project's choice. Left unset it is on, which only matters when a tab is
    /// showing the project's dev server: with none there is nothing to take.
    #[serde(default)]
    pub setting: Option<bool>,
    /// The project's own dev server, when it has said which.
    #[serde(default)]
    pub dev_url: Option<String>,
    /// The session is a worker of an orchestration.
    #[serde(default)]
    pub orchestration_worker: bool,
    /// Its lead asked for snapshots, which makes a worker's own.
    #[serde(default)]
    pub lead_asked: bool,
    /// The views the owner last used and a phone's, in the order wanted.
    #[serde(default)]
    pub views: Vec<DeviceView>,
}

/// Why nothing is taken.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Skip {
    /// An orchestration worker whose lead did not ask.
    Worker,
    /// The project turned it off.
    Off,
    /// The turn changed no UI file.
    NoUiChange,
    /// This turn has been looked at already.
    AlreadyThisTurn,
    /// No tab is showing the project's dev server.
    NoDevTab,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    Skip(Skip),
    /// Look at this tab.
    Take {
        tab: String,
    },
}

/// Whether `path` is a file of one of `kinds` (extensions, with or without the dot).
pub fn is_ui_file(path: &str, kinds: &[String]) -> bool {
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    let Some((_, extension)) = name.rsplit_once('.') else {
        return false;
    };
    kinds
        .iter()
        .any(|kind| kind.trim_start_matches('.').eq_ignore_ascii_case(extension))
}

/// Whether any file the turn wrote is a UI file.
pub fn ui_changed(changed: &[String], kinds: &[String]) -> bool {
    changed.iter().any(|path| is_ui_file(path, kinds))
}

/// The tab showing the project's dev server, if any: one on the project's own
/// address when it has said which, else one on a local address; the one the owner
/// has on screen first.
pub fn dev_tab<'a>(tabs: &'a [TabInfo], dev: Option<&Url>) -> Option<&'a TabInfo> {
    let local = |tab: &&TabInfo| Url::parse(&tab.url).is_ok_and(|url| local_page(&url, dev));
    let on_dev = |tab: &&TabInfo| {
        dev.is_some_and(|dev| Url::parse(&tab.url).is_ok_and(|url| url.origin() == dev.origin()))
    };
    let candidates: Vec<&TabInfo> = tabs.iter().filter(local).collect();
    let preferred: Vec<&TabInfo> = candidates.iter().copied().filter(on_dev).collect();
    let pool = if preferred.is_empty() {
        candidates
    } else {
        preferred
    };
    pool.iter()
        .copied()
        .find(|tab| tab.shown)
        .or_else(|| pool.first().copied())
}

/// Whether to take a snapshot, and of which tab. `last_turn` is the turn this
/// session was last looked at for.
pub fn decide(request: &AutoRequest, tabs: &[TabInfo], last_turn: Option<&str>) -> Decision {
    if request.orchestration_worker && !request.lead_asked {
        return Decision::Skip(Skip::Worker);
    }
    if request.setting == Some(false) {
        return Decision::Skip(Skip::Off);
    }
    if !ui_changed(&request.changed, &request.ui_kinds) {
        return Decision::Skip(Skip::NoUiChange);
    }
    if last_turn == Some(request.turn.as_str()) {
        return Decision::Skip(Skip::AlreadyThisTurn);
    }
    let dev = request
        .dev_url
        .as_deref()
        .and_then(|url| super::normalize_url(url).ok());
    match dev_tab(tabs, dev.as_ref()) {
        Some(tab) => Decision::Take {
            tab: tab.id.clone(),
        },
        None => Decision::Skip(Skip::NoDevTab),
    }
}

/// The views to draw: each once, in order. macOS can draw only the view the tab
/// is in (`snapshot.rs`), which is "as it is on screen": no view named.
pub fn views_for(wanted: &[DeviceView], can_lay_out: bool) -> Vec<DeviceView> {
    if !can_lay_out {
        return Vec::new();
    }
    let mut views: Vec<DeviceView> = Vec::new();
    for view in wanted {
        if !views.contains(view) {
            views.push(*view);
        }
    }
    if views.is_empty() {
        views.push(DeviceView::Phone);
    }
    views
}

/// One picture, as the note names it.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct AutoPicture {
    pub view: String,
    pub path: String,
}

/// What the agent is told, as facts: `autoSnapshot.ts` words it.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AutoNote {
    pub tab: String,
    pub url: String,
    pub pictures: Vec<AutoPicture>,
    pub error_count: u32,
    /// The first few errors, each short.
    pub errors: Vec<String>,
    /// The page was reloaded because it had not taken the change by itself.
    pub reloaded: bool,
    /// Why there is no picture or no console, in one plain line.
    pub failure: Option<String>,
}

/// The note's errors: the first few, each cut short.
pub fn note_errors(entries: &[super::page_tools::ConsoleEntry]) -> Vec<String> {
    entries
        .iter()
        .filter(|entry| entry.is_error())
        .take(NOTE_ERRORS)
        .map(|entry| entry.text.chars().take(NOTE_ERROR_CHARS).collect())
        .collect()
}

fn pictures_of(shots: &[Shot]) -> Vec<AutoPicture> {
    shots
        .iter()
        .map(|shot| AutoPicture {
            view: shot.view.clone(),
            path: shot.path.clone(),
        })
        .collect()
}

/// When the turn began, from how long ago it did.
fn began(age_ms: u64) -> Instant {
    let now = Instant::now();
    now.checked_sub(Duration::from_millis(age_ms))
        .unwrap_or(now)
}

/// Looks at tab `id` after a turn's UI change.
fn look_after_turn(app: &AppHandle, id: &str, request: &AutoRequest) -> AutoNote {
    let mut note = AutoNote {
        tab: id.to_string(),
        ..AutoNote::default()
    };
    if let Some(tab) = tabs::list().into_iter().find(|tab| tab.id == id) {
        note.url = tab.url;
    }
    // A reload or a hot update since the turn began is the page having taken the
    // change; with neither, the page is reloaded.
    let changed = tabs::last_change(id).is_some_and(|at| at > began(request.turn_age_ms));
    let moment = if changed {
        std::thread::sleep(AFTER_UPDATE);
        Moment::Now
    } else {
        note.reloaded = ask(app, id, RELOAD_SCRIPT).is_ok();
        if note.reloaded {
            Moment::Acted
        } else {
            Moment::Now
        }
    };
    let _ = wait_loaded(app, id, Instant::now() + PAGE_WAIT);
    let views = views_for(&request.views, cfg!(not(target_os = "macos")));
    let want = Ask {
        full: false,
        target: None,
        moment,
        deadline: Instant::now() + PICTURE_BUDGET,
    };
    match take(app, id, &views, want) {
        Ok(shots) => note.pictures = pictures_of(&shots),
        Err(why) => note.failure = Some(format!("No picture: {why}")),
    }
    if let Ok(log) = console_of(app, id) {
        note.error_count = log.error_count;
        note.errors = note_errors(&log.entries);
    }
    note
}

/// At the end of an agent's turn: the note to hand its next turn, or `None` when
/// nothing is to be taken. Called by `autoSnapshot.ts`, from `useSubmitSession.ts`.
#[tauri::command]
pub async fn browser_auto_snapshot(
    app: AppHandle,
    request: AutoRequest,
) -> Result<Option<AutoNote>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let open = tabs::list();
        let mut sent = SENT.lock().unwrap_or_else(|e| e.into_inner());
        let decision = decide(
            &request,
            &open,
            sent.get(&request.session).map(String::as_str),
        );
        let Decision::Take { tab } = decision else {
            return None;
        };
        // Marked before it runs: a turn is looked at once, whatever comes of it.
        sent.insert(request.session.clone(), request.turn.clone());
        drop(sent);
        Some(look_after_turn(&app, &tab, &request))
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser::page_tools::ConsoleEntry;

    fn tab(id: &str, url: &str, shown: bool) -> TabInfo {
        TabInfo {
            id: id.into(),
            url: url.into(),
            title: String::new(),
            view: DeviceView::Desktop,
            shown,
        }
    }

    fn kinds() -> Vec<String> {
        ["tsx", ".css", "Html"]
            .iter()
            .map(|kind| kind.to_string())
            .collect()
    }

    /// A turn that changed `src/App.tsx`, with a dev server in a tab.
    fn request() -> AutoRequest {
        AutoRequest {
            session: "s1".into(),
            turn: "turn-1".into(),
            turn_age_ms: 90_000,
            changed: vec!["/work/project/src/App.tsx".into()],
            ui_kinds: kinds(),
            ..AutoRequest::default()
        }
    }

    fn dev_tabs() -> Vec<TabInfo> {
        vec![tab("t1", "http://localhost:5173/", true)]
    }

    /// FAILS if a turn that changed UI, with a dev tab open, takes no snapshot.
    #[test]
    fn a_ui_change_with_a_dev_tab_takes_one_snapshot_of_that_tab() {
        assert_eq!(
            decide(&request(), &dev_tabs(), None),
            Decision::Take { tab: "t1".into() }
        );
        assert_eq!(
            decide(&request(), &dev_tabs(), Some("an-earlier-turn")),
            Decision::Take { tab: "t1".into() }
        );
    }

    /// FAILS if a snapshot is taken when there is nothing to look at, nothing
    /// changed, the project said no, a worker's lead did not ask, or the turn
    /// has had its one.
    #[test]
    fn nothing_is_taken_without_a_ui_change_a_dev_tab_or_leave() {
        let none = |why| Decision::Skip(why);
        let only_server = AutoRequest {
            changed: vec!["/work/project/server/db.rs".into(), "README.md".into()],
            ..request()
        };
        assert_eq!(
            decide(&only_server, &dev_tabs(), None),
            none(Skip::NoUiChange)
        );
        let nothing = AutoRequest {
            changed: vec![],
            ..request()
        };
        assert_eq!(decide(&nothing, &dev_tabs(), None), none(Skip::NoUiChange));
        assert_eq!(decide(&request(), &[], None), none(Skip::NoDevTab));
        let elsewhere = vec![tab("t9", "https://example.com/", true)];
        assert_eq!(decide(&request(), &elsewhere, None), none(Skip::NoDevTab));
        let worker = AutoRequest {
            orchestration_worker: true,
            ..request()
        };
        assert_eq!(decide(&worker, &dev_tabs(), None), none(Skip::Worker));
        let asked = AutoRequest {
            orchestration_worker: true,
            lead_asked: true,
            ..request()
        };
        assert_eq!(
            decide(&asked, &dev_tabs(), None),
            Decision::Take { tab: "t1".into() }
        );
        let off = AutoRequest {
            setting: Some(false),
            ..request()
        };
        assert_eq!(decide(&off, &dev_tabs(), None), none(Skip::Off));
        assert_eq!(
            decide(&request(), &dev_tabs(), Some("turn-1")),
            none(Skip::AlreadyThisTurn)
        );
    }

    #[test]
    fn a_project_that_has_not_chosen_has_it_on_and_one_that_chose_yes_too() {
        let unset = AutoRequest {
            setting: None,
            ..request()
        };
        let yes = AutoRequest {
            setting: Some(true),
            ..request()
        };
        assert_eq!(
            decide(&unset, &dev_tabs(), None),
            Decision::Take { tab: "t1".into() }
        );
        assert_eq!(
            decide(&yes, &dev_tabs(), None),
            Decision::Take { tab: "t1".into() }
        );
    }

    /// FAILS if which files are UI is decided by anything but the settings' kinds.
    #[test]
    fn what_counts_as_ui_is_the_projects_file_kinds_not_names() {
        assert!(is_ui_file("src/App.tsx", &kinds()));
        assert!(
            is_ui_file("C:\\work\\styles\\main.CSS", &kinds()),
            "any case, either slash"
        );
        assert!(
            is_ui_file("index.html", &kinds()),
            "a kind may be written in any case"
        );
        assert!(!is_ui_file("src/server.rs", &kinds()));
        assert!(
            !is_ui_file("tsx", &kinds()),
            "a name with no extension is not a kind"
        );
        assert!(!is_ui_file("src/App.tsx.bak", &kinds()));
        assert!(
            !is_ui_file("src/App.tsx", &[]),
            "a project with no kinds has no UI files"
        );
        assert!(ui_changed(&["a.rs".into(), "b.tsx".into()], &kinds()));
        assert!(!ui_changed(&[], &kinds()));
    }

    /// FAILS if the tab chosen is not the project's: another site's, or the wrong port.
    #[test]
    fn the_dev_tab_is_a_local_one_on_the_projects_address_when_it_has_one() {
        let tabs = vec![
            tab("docs", "https://developer.mozilla.org/", true),
            tab("other", "http://localhost:3000/", true),
            tab("mine", "http://localhost:5173/app", false),
        ];
        // No dev URL: the local tab on screen.
        assert_eq!(
            dev_tab(&tabs, None).map(|tab| tab.id.as_str()),
            Some("other")
        );
        // A dev URL: the tab on that origin, on screen or not.
        let dev = Url::parse("http://localhost:5173").unwrap();
        assert_eq!(
            dev_tab(&tabs, Some(&dev)).map(|tab| tab.id.as_str()),
            Some("mine")
        );
        // A dev server on another machine's address counts when the project says so.
        let remote = vec![tab("lan", "http://192.168.1.5:5173/", false)];
        assert!(dev_tab(&remote, None).is_none());
        let lan = Url::parse("http://192.168.1.5:5173").unwrap();
        assert_eq!(
            dev_tab(&remote, Some(&lan)).map(|tab| tab.id.as_str()),
            Some("lan")
        );
        assert!(dev_tab(&[], None).is_none());
    }

    #[test]
    fn a_dev_url_the_project_gave_decides_the_tab_in_a_decision() {
        let tabs = vec![
            tab("a", "http://localhost:3000/", true),
            tab("b", "http://localhost:5173/", false),
        ];
        let with_dev = AutoRequest {
            dev_url: Some("localhost:5173".into()),
            ..request()
        };
        assert_eq!(
            decide(&with_dev, &tabs, None),
            Decision::Take { tab: "b".into() }
        );
    }

    #[test]
    fn the_views_are_each_once_a_phone_by_default_and_none_where_none_can_be_laid_out() {
        use DeviceView::{Desktop, Ipad, Phone};
        assert_eq!(
            views_for(&[Ipad, Phone, Ipad, Desktop], true),
            vec![Ipad, Phone, Desktop]
        );
        assert_eq!(views_for(&[], true), vec![Phone]);
        assert!(
            views_for(&[Ipad, Phone], false).is_empty(),
            "macOS draws the tab as it is"
        );
    }

    #[test]
    fn the_note_names_only_a_few_short_errors() {
        let entry = |level: &str, text: &str| ConsoleEntry {
            level: level.into(),
            text: text.into(),
        };
        let log = vec![
            entry("warn", "careful"),
            entry("error", &"x".repeat(500)),
            entry("exception", "two"),
            entry("error", "three"),
            entry("error", "four"),
        ];
        let named = note_errors(&log);
        assert_eq!(named.len(), NOTE_ERRORS);
        assert_eq!(named[0].chars().count(), NOTE_ERROR_CHARS);
        assert_eq!(&named[1..], ["two", "three"]);
        assert!(note_errors(&[]).is_empty());
    }

    #[test]
    fn a_request_arrives_as_the_window_sends_it() {
        let request: AutoRequest = serde_json::from_value(serde_json::json!({
            "session": "s1", "turn": "t", "turnAgeMs": 5000, "changed": ["a.tsx"], "uiKinds": ["tsx"],
            "setting": null, "devUrl": "localhost:5173", "orchestrationWorker": false, "leadAsked": false,
            "views": ["phone"],
        }))
        .unwrap();
        assert_eq!(request.turn_age_ms, 5000);
        assert_eq!(request.views, vec![DeviceView::Phone]);
        assert_eq!(request.setting, None);
    }

    #[test]
    fn a_turn_began_as_long_ago_as_it_says_and_never_before_the_clock() {
        assert!(began(60_000) < Instant::now());
        let _ = began(u64::MAX / 4);
    }
}
