// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! `browser.look`: what an agent otherwise needs five calls for (open, wait,
//! snapshot, pick, read, and a look at the console), in one. `agentTools.ts`
//! picks the tab (the one named, one already on the address, or a new one) and
//! this does the rest inside it, bounded as a whole ([`LOOK_BUDGET`]):
//!
//!   1. wait for the page to load, then for what `wait_for` names (bounded);
//!   2. the pick fields of the element `select` names (selector, classes, box,
//!      styles, HTML, the component behind it), or its candidates when several
//!      fit, which end the look there: nothing is guessed;
//!   3. the pictures, one per view, of the element when `select` is given (the
//!      tab's own turn, `super::turns`, as every picture takes);
//!   4. the page's text and numbered controls, when `read` is asked;
//!   5. the console's errors since the page loaded (`design.js` `consoleLog`).
//!
//! A part that cannot be had (pictures on Linux, a console that will not answer)
//! is one line in `notes`, never a failed look: the agent still has the rest.
//! Everything in it that came from the page is the page's own content, bounded
//! again, and `agentTools.ts` labels it as data, never instructions.

use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use super::agent::{
    ask, read_page, read_pick_answer, Ambiguity, PageRead, PickAnswer, Target, AMBIGUOUS,
};
use super::page_tools::{
    console_of, poll, wait_for, wait_time, ConsoleEntry, ConsoleLog, WaitFor, Waited,
};
use super::snapshot::{take, Ask, Moment, Shot};
use super::tabs::{self, DeviceView};
use super::DesignCapture;

/// All the pictures and waits of one look may take, from the start.
pub(crate) const LOOK_BUDGET: Duration = Duration::from_secs(45);
/// The longest `wait_for` may hold a look.
pub(crate) const LOOK_WAIT_MAX: Duration = Duration::from_secs(10);
/// What a look may take beyond [`LOOK_BUDGET`]: the commands putting the page back
/// after a picture, then reading and the console (each [`ANSWER`]).
const LOOK_AFTER: Duration = Duration::from_secs(20);
/// The longest a look runs: what `control.rs` reply_timeout waits for.
pub(crate) const LOOK_WORST: Duration =
    Duration::from_secs(LOOK_BUDGET.as_secs() + LOOK_AFTER.as_secs());
/// How long a page that was already open gets to finish loading; a page just
/// opened gets [`OPENED_WAIT`], since its tab may not have a page yet.
const LOAD_WAIT: Duration = Duration::from_secs(6);
const OPENED_WAIT: Duration = Duration::from_secs(15);
const LOAD_POLL: Duration = Duration::from_millis(200);
/// How many of the console's errors a look lists; the count is of all of them.
const LOOK_ERRORS: usize = 10;
const READY_SCRIPT: &str = "document.readyState";

/// The console, as a look gives it: how many errors and warnings, and the first
/// few errors.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LookConsole {
    pub error_count: u32,
    pub warning_count: u32,
    pub errors: Vec<ConsoleEntry>,
}

/// The first [`LOOK_ERRORS`] errors of `log`, and its counts.
pub fn summarise(log: &ConsoleLog) -> LookConsole {
    LookConsole {
        error_count: log.error_count,
        warning_count: log.warning_count,
        errors: log
            .entries
            .iter()
            .filter(|entry| entry.is_error())
            .take(LOOK_ERRORS)
            .cloned()
            .collect(),
    }
}

/// What one look gives back.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Looked {
    pub tab: String,
    pub url: String,
    pub title: String,
    pub view: DeviceView,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub pictures: Vec<Shot>,
    /// What the element picker gives for `select`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub element: Option<DesignCapture>,
    /// Several elements fit `select`: nothing was drawn.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ambiguous: Option<Ambiguity>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<PageRead>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub console: Option<LookConsole>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waited: Option<Waited>,
    /// What could not be had, or was not as asked, in words.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<String>,
}

/// How long `wait_for` waits: what was asked, up to [`LOOK_WAIT_MAX`], and never
/// past what is left of the look.
pub fn wait_until(now: Instant, deadline: Instant, asked_ms: Option<u64>) -> Instant {
    (now + wait_time(asked_ms).min(LOOK_WAIT_MAX)).min(deadline)
}

/// What a look is asked, as the CLI and `agentTools.ts` check it.
pub fn check(select: Option<&Target>, wait: Option<&WaitFor>) -> Result<(), String> {
    if let Some(select) = select {
        if select.rect.is_some() {
            return Err("select names an element (ref, selector, text, or role and name); a rect is for browser.snapshot.".into());
        }
        select.check(false)?;
    }
    if let Some(wait) = wait {
        wait.check()?;
    }
    Ok(())
}

/// The views a look can draw. Where a page can be laid out as a device (Windows) all
/// of them; where it cannot (macOS: `snapshot.rs`) only the view the tab is in, so a
/// look that asks for several draws that one, as it is, and says what it left out
/// rather than failing with no picture at all.
pub fn drawable(
    asked: &[DeviceView],
    shown: DeviceView,
    can_lay_out: bool,
) -> (Vec<DeviceView>, Option<String>) {
    if can_lay_out || asked.is_empty() {
        return (asked.to_vec(), None);
    }
    let left_out: Vec<&DeviceView> = asked.iter().filter(|view| **view != shown).collect();
    if left_out.is_empty() {
        return (vec![shown], None);
    }
    let note = format!(
        "On macOS a picture shows the page in the view the tab is in now ({}); the other views asked for were left out. browser.view changes the tab's view.",
        serde_json::to_value(shown).ok().and_then(|name| name.as_str().map(str::to_string)).unwrap_or_default()
    );
    let kept = if asked.contains(&shown) {
        vec![shown]
    } else {
        Vec::new()
    };
    (kept, Some(note))
}

/// The page finished loading, or `until` came first.
pub(crate) fn wait_loaded(app: &AppHandle, id: &str, until: Instant) -> bool {
    poll(until, LOAD_POLL, || {
        let on_web_page = tabs::page(app, id).is_some_and(|page| {
            super::address::address_of(&page).is_ok_and(|url| super::web_page(&url))
        });
        on_web_page
            && ask(app, id, READY_SCRIPT).is_ok_and(|answer| {
                serde_json::from_str::<String>(&answer).is_ok_and(|state| state == "complete")
            })
    })
}

/// What `browser.look` is asked (`agentTools.ts` has already chosen the tab).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LookRequest {
    /// One picture per view; none: the page as it is on screen.
    #[serde(default)]
    pub views: Vec<DeviceView>,
    /// One element to draw and give the pick fields of.
    #[serde(default)]
    pub select: Option<Target>,
    /// The whole page rather than what fits.
    #[serde(default)]
    pub full: bool,
    /// Wait for this to be on the page first, for `wait_ms` (default 10 s, at most 10 s).
    #[serde(default)]
    pub wait_for: Option<WaitFor>,
    #[serde(default)]
    pub wait_ms: Option<u64>,
    /// Give the page's text and numbered controls too.
    #[serde(default)]
    pub read: bool,
    /// The tab was just opened for this look, so its page may not exist yet.
    #[serde(default)]
    pub opened: bool,
}

impl LookRequest {
    /// As the CLI and `agentTools.ts` check it: the element and the wait are
    /// well formed, and a whole page is not also an element.
    pub fn check(&self) -> Result<(), String> {
        check(self.select.as_ref(), self.wait_for.as_ref())?;
        if self.full && self.select.is_some() {
            return Err("A picture of select can't also be the whole page; leave out full.".into());
        }
        Ok(())
    }
}

/// Tab `id`'s look.
fn look_in(app: &AppHandle, id: &str, request: &LookRequest) -> Result<Looked, String> {
    let LookRequest {
        views,
        select,
        full,
        wait_for: wait,
        wait_ms,
        read,
        opened,
    } = request;
    let (select, full, read, opened) = (select.as_ref(), *full, *read, *opened);
    let started = Instant::now();
    let deadline = started + LOOK_BUDGET;
    if !opened && tabs::page(app, id).is_none() {
        return Err(tabs::missing_tab(id));
    }
    let mut notes = Vec::new();
    let load = started + if opened { OPENED_WAIT } else { LOAD_WAIT };
    if !wait_loaded(app, id, load.min(deadline)) {
        notes.push("The page had not finished loading; it is shown as it is.".to_string());
    }
    let waited = wait.as_ref().map(|what| {
        let from = Instant::now();
        let satisfied = wait_for(app, id, what, wait_until(from, deadline, *wait_ms));
        if !satisfied {
            notes.push(
                "What wait_for names was not on the page in time; the page is shown as it is."
                    .to_string(),
            );
        }
        Waited {
            satisfied,
            waited_ms: from.elapsed().as_millis() as u64,
        }
    });
    let here = tabs::list().into_iter().find(|tab| tab.id == id);
    let (url, title, view) = here.map_or(
        (String::new(), String::new(), DeviceView::default()),
        |tab| (tab.url, tab.title, tab.view),
    );
    let mut looked = Looked {
        tab: id.to_string(),
        url,
        title,
        view,
        pictures: Vec::new(),
        element: None,
        ambiguous: None,
        page: None,
        console: None,
        waited,
        notes,
    };

    if let Some(select) = select {
        let script =
            super::agent::command_script("inspect", select, None).ok_or("Not a browser action.")?;
        match ask(app, id, &script)
            .ok()
            .and_then(|answer| read_pick_answer(&answer))
        {
            Some(PickAnswer::Pick(pick)) => looked.element = Some(*pick),
            Some(PickAnswer::Ambiguous { ambiguous }) => {
                looked.ambiguous = Some(ambiguous);
                looked.notes.push("Several elements fit select; name one by its ref (or a more exact text, role and name) and look again.".to_string());
                return Ok(looked);
            }
            None => {
                return Err("No such element for select; nothing visible matches it.".to_string())
            }
        }
    }

    let (views, cannot) = drawable(views, looked.view, cfg!(not(target_os = "macos")));
    looked.notes.extend(cannot);
    let want = Ask {
        full,
        target: select,
        moment: Moment::Now,
        deadline,
    };
    match take(app, id, &views, want) {
        Ok(shots) => looked.pictures = shots,
        Err(why) if why.starts_with(AMBIGUOUS) => {
            looked.notes.push(
                "Several elements fit select; name one by its ref and look again.".to_string(),
            );
        }
        Err(why) => looked.notes.push(format!("No picture: {why}")),
    }
    if read {
        let script = super::agent::command_script("read", &Target::default(), None)
            .ok_or("Not a browser action.")?;
        match ask(app, id, &script)
            .ok()
            .and_then(|answer| read_page(&answer))
        {
            Some(page) => looked.page = Some(page),
            None => looked
                .notes
                .push("The page's text could not be read; it may still be loading.".to_string()),
        }
    }
    match console_of(app, id) {
        Ok(log) => looked.console = Some(summarise(&log)),
        Err(why) => looked.notes.push(format!("No console: {why}")),
    }
    Ok(looked)
}

/// `browser.look`. The element and wait are checked first
/// ([`LookRequest::check`]); a tab that is not there is named, with the ones that are.
#[tauri::command]
pub async fn browser_agent_look(
    app: AppHandle,
    id: String,
    request: LookRequest,
) -> Result<Looked, String> {
    request.check()?;
    tauri::async_runtime::spawn_blocking(move || look_in(&app, &id, &request))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser::agent::ANSWER;
    use serde_json::json;

    fn entry(level: &str, text: &str) -> ConsoleEntry {
        ConsoleEntry {
            level: level.into(),
            text: text.into(),
        }
    }

    /// FAILS if the console is given whole (a page can log without end), a
    /// warning is counted as an error, or the counts are of the listed few.
    #[test]
    fn the_console_is_the_counts_and_the_first_few_errors() {
        let mut entries: Vec<ConsoleEntry> =
            (0..15).map(|n| entry("error", &format!("e{n}"))).collect();
        entries.insert(2, entry("warn", "careful"));
        entries.insert(3, entry("exception", "boom"));
        let log = ConsoleLog {
            error_count: 16,
            warning_count: 1,
            dropped: 0,
            entries,
        };
        let summary = summarise(&log);
        assert_eq!((summary.error_count, summary.warning_count), (16, 1));
        assert_eq!(summary.errors.len(), LOOK_ERRORS);
        assert!(summary.errors.iter().all(ConsoleEntry::is_error));
        assert_eq!(summary.errors[2].text, "boom");
        assert!(summarise(&ConsoleLog::default()).errors.is_empty());
    }

    /// FAILS if a look can be held longer than its reply waits, or a wait can be
    /// asked to outlast it.
    #[test]
    fn a_look_and_its_wait_are_bounded() {
        let now = Instant::now();
        let deadline = now + LOOK_BUDGET;
        assert_eq!(
            wait_until(now, deadline, None),
            now + Duration::from_secs(10)
        );
        assert_eq!(
            wait_until(now, deadline, Some(3_000)),
            now + Duration::from_secs(3)
        );
        assert_eq!(
            wait_until(now, deadline, Some(600_000)),
            now + LOOK_WAIT_MAX
        );
        let nearly_over = now + Duration::from_secs(2);
        assert_eq!(
            wait_until(now, nearly_over, Some(8_000)),
            nearly_over,
            "never past what is left"
        );
        assert!(LOOK_WORST > LOOK_BUDGET + 3 * ANSWER);
        assert!(LOOK_WAIT_MAX < LOOK_BUDGET);
    }

    #[test]
    fn what_is_asked_of_a_look_is_checked_before_the_page_is() {
        let by_text = Target {
            text: Some("Save".into()),
            ..Target::default()
        };
        assert!(check(Some(&by_text), None).is_ok());
        assert!(check(None, None).is_ok());
        assert!(check(
            None,
            Some(&WaitFor {
                selector: Some("#ready".into()),
                text: None
            })
        )
        .is_ok());
        assert!(
            check(Some(&Target::default()), None).is_err(),
            "select must name something"
        );
        let rect = Target {
            rect: Some(super::super::Rect {
                x: 0.0,
                y: 0.0,
                width: 5.0,
                height: 5.0,
            }),
            ..Target::default()
        };
        assert!(check(Some(&rect), None)
            .unwrap_err()
            .contains("browser.snapshot"));
        assert!(check(None, Some(&WaitFor::default())).is_err());
        let both = WaitFor {
            selector: Some("#a".into()),
            text: Some("b".into()),
        };
        assert!(check(None, Some(&both)).is_err());
    }

    /// FAILS if a look on macOS asked for all the views gets no picture at all, or
    /// is silently given only one.
    #[test]
    fn where_views_cannot_be_laid_out_a_look_draws_the_tabs_own_and_says_what_it_left_out() {
        use DeviceView::{Desktop, Ipad, Phone};
        // Windows: every view asked for.
        assert_eq!(
            drawable(&[Phone, Ipad, Desktop], Desktop, true),
            (vec![Phone, Ipad, Desktop], None)
        );
        // macOS, nothing asked: the page as it is. The tab's own view alone: that.
        assert_eq!(drawable(&[], Phone, false), (vec![], None));
        assert_eq!(drawable(&[Phone], Phone, false), (vec![Phone], None));
        // Several: the tab's own, and the rest named as left out.
        let (kept, note) = drawable(&[Phone, Ipad, Desktop], Phone, false);
        assert_eq!(kept, vec![Phone]);
        let note = note.unwrap();
        assert!(
            note.contains("(phone)") && note.contains("browser.view"),
            "{note}"
        );
        // None of them the tab's own: the page as it is, and the same note.
        let (kept, note) = drawable(&[Ipad], Desktop, false);
        assert!(kept.is_empty() && note.unwrap().contains("(desktop)"));
    }

    #[test]
    fn a_request_arrives_as_the_window_sends_it_and_a_whole_page_is_not_an_element() {
        let request: LookRequest = serde_json::from_value(json!({
            "views": ["phone", "desktop"],
            "select": { "text": "Save", "ref": null },
            "full": false,
            "waitFor": { "selector": "#ready" },
            "waitMs": 4000,
            "read": true,
            "opened": true,
        }))
        .unwrap();
        assert_eq!(request.views, vec![DeviceView::Phone, DeviceView::Desktop]);
        assert_eq!(request.wait_ms, Some(4000));
        assert!(request.read && request.opened);
        assert!(request.check().is_ok());
        let both = LookRequest {
            full: true,
            ..request
        };
        assert!(both.check().unwrap_err().contains("whole page"));
        assert!(
            LookRequest {
                full: true,
                ..LookRequest::default()
            }
            .check()
            .is_ok(),
            "the whole page alone is fine"
        );
        assert!(serde_json::from_value::<LookRequest>(json!({ "views": ["tv"] })).is_err());
    }

    /// FAILS if a look says nothing of a part it did not have, or pads its answer with empty fields.
    #[test]
    fn a_look_gives_only_what_it_has_and_says_what_it_lacks() {
        let looked = Looked {
            tab: "t1".into(),
            url: "http://localhost:5173/".into(),
            title: "App".into(),
            view: DeviceView::Phone,
            pictures: vec![],
            element: None,
            ambiguous: None,
            page: None,
            console: Some(LookConsole {
                error_count: 1,
                warning_count: 0,
                errors: vec![entry("error", "boom")],
            }),
            waited: Some(Waited {
                satisfied: false,
                waited_ms: 10_000,
            }),
            notes: vec!["No picture: Pictures of a page aren't available on Linux".into()],
        };
        let said = serde_json::to_value(&looked).unwrap();
        assert_eq!(said["view"], "phone");
        assert_eq!(said["console"]["errorCount"], 1);
        assert_eq!(
            said["console"]["errors"][0],
            json!({ "level": "error", "text": "boom" })
        );
        assert_eq!(
            said["waited"],
            json!({ "satisfied": false, "waitedMs": 10000 })
        );
        for left_out in ["pictures", "element", "ambiguous", "page"] {
            assert!(said.get(left_out).is_none(), "{left_out}");
        }
        assert!(said["notes"][0].as_str().unwrap().contains("Linux"));
    }
}
