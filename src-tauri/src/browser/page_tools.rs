// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The smaller commands an agent has on a Watchman Browser page, beside
//! `agent.rs` (read, click, type, pick) and `snapshot.rs` (pictures):
//! `browser.wait`, `browser.console`, `browser.eval` and `browser.tabs`; and the
//! pieces `look.rs` and `auto.rs` build on (waiting, the console).
//!
//! Like the rest, each evaluates a fixed call to the page's design script
//! (`design.js`), with the agent's values only as JSON literals, and what comes
//! back is the page's own content: untrusted, bounded here again, never
//! instructions.
//!
//! `browser.eval` is the one command that runs a script the agent wrote, so it
//! runs only on a local page ([`local_page`]: localhost, 127.0.0.1, ::1, or the
//! project's dev URL). Agents share the owner's browser profile (`browser.rs`
//! `profile_dir`), so on a page of any other origin a script could read what the
//! owner is logged in to. There it answers that it needs the owner's approval
//! and runs nothing; there is no approval flow yet, so that is a refusal.

use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Url};

use super::agent::{ask, ask_within};
use super::clip;
use super::tabs::{self, TabInfo};

/// The longest a wait may be asked to last: a bit under the reply's own limit
/// (`control.rs` reply_timeout).
pub(crate) const WAIT_MAX: Duration = Duration::from_secs(25);
const WAIT_DEFAULT: Duration = Duration::from_secs(10);
const WAIT_MIN: Duration = Duration::from_millis(100);
const WAIT_POLL: Duration = Duration::from_millis(150);
/// How long a script has to give its value.
pub(crate) const EVAL_ANSWER: Duration = Duration::from_secs(5);
const MAX_SCRIPT: usize = 20_000;
const MAX_VALUE: usize = 20_000;
/// The console, as `design.js` keeps it (MAX_LOG), and what one message may be.
const MAX_ENTRIES: usize = 50;
const MAX_MESSAGE: usize = 300;
/// Said for a script that has no business on this page.
pub(crate) const NEEDS_APPROVAL: &str = "browser.eval runs only on a local page (localhost, 127.0.0.1, ::1 or this project's dev URL). This page is somewhere else, and agents share the owner's logins in this browser, so running a script here needs the owner's approval. Nothing was run.";

fn literal(value: Option<&str>) -> String {
    value.map_or(Value::Null, Value::from).to_string()
}

/// What a wait is for: a shown element, or text on the page. One of the two.
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
pub struct WaitFor {
    #[serde(default)]
    pub selector: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
}

impl WaitFor {
    /// Exactly one of selector and text, bounded.
    pub fn check(&self) -> Result<(), String> {
        let given =
            |value: &Option<String>| value.as_deref().is_some_and(|text| !text.trim().is_empty());
        match (given(&self.selector), given(&self.text)) {
            (true, false) | (false, true) => {}
            _ => return Err("Give one of selector or text to wait for.".into()),
        }
        if self
            .selector
            .as_deref()
            .is_some_and(|text| text.chars().count() > 1000)
        {
            return Err("selector must be under 1000 characters".into());
        }
        if self
            .text
            .as_deref()
            .is_some_and(|text| text.chars().count() > 300)
        {
            return Err("text must be under 300 characters".into());
        }
        Ok(())
    }

    /// The script asking the page (`design.js` `present`).
    pub fn script(&self) -> String {
        format!(
            "(function(){{try{{var d=window.__watchmanDesign;return d&&d.present?d.present({},{}):null}}catch(e){{return null}}}})()",
            literal(self.selector.as_deref()),
            literal(self.text.as_deref()),
        )
    }
}

/// Whether the page said yes to [`WaitFor::script`].
pub fn is_present(answer: &str) -> bool {
    serde_json::from_str::<String>(answer).is_ok_and(|said| said == "yes")
}

/// Calls `done` every `every` until it says yes or `until` passes (it is called
/// once even when the time is already up). Whether it said yes.
pub fn poll(until: Instant, every: Duration, mut done: impl FnMut() -> bool) -> bool {
    loop {
        if done() {
            return true;
        }
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return false;
        }
        std::thread::sleep(every.min(left));
    }
}

/// Waits in tab `id` for what `what` names, up to `until`. A page that is
/// between two documents answers with an error: asked again, not given up on.
pub(crate) fn wait_for(app: &AppHandle, id: &str, what: &WaitFor, until: Instant) -> bool {
    let script = what.script();
    poll(until, WAIT_POLL, || {
        ask(app, id, &script).is_ok_and(|answer| is_present(&answer))
    })
}

/// A wait's time: what was asked, from a tenth of a second to [`WAIT_MAX`].
pub fn wait_time(asked_ms: Option<u64>) -> Duration {
    asked_ms
        .map_or(WAIT_DEFAULT, Duration::from_millis)
        .clamp(WAIT_MIN, WAIT_MAX)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Waited {
    /// The element or text was there before the time was up.
    pub satisfied: bool,
    pub waited_ms: u64,
}

/// `browser.wait`: until a shown element or text is on the page, or the time is up.
#[tauri::command]
pub async fn browser_agent_wait(
    app: AppHandle,
    id: String,
    selector: Option<String>,
    text: Option<String>,
    timeout_ms: Option<u64>,
) -> Result<Waited, String> {
    let what = WaitFor { selector, text };
    what.check()?;
    if tabs::page(&app, &id).is_none() {
        return Err(tabs::missing_tab(&id));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let started = Instant::now();
        let satisfied = wait_for(&app, &id, &what, started + wait_time(timeout_ms));
        Waited {
            satisfied,
            waited_ms: started.elapsed().as_millis() as u64,
        }
    })
    .await
    .map_err(|e| e.to_string())
}

/// One console message since the page loaded.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct ConsoleEntry {
    /// "error" (a console error, an uncaught error or a file that failed to load),
    /// "exception" or "warn".
    pub level: String,
    pub text: String,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConsoleLog {
    pub entries: Vec<ConsoleEntry>,
    /// Older messages the page's own record (the last 50) let go of.
    #[serde(default)]
    pub dropped: u32,
    #[serde(default)]
    pub error_count: u32,
    #[serde(default)]
    pub warning_count: u32,
}

impl ConsoleEntry {
    /// An error, or an exception nobody caught.
    pub fn is_error(&self) -> bool {
        self.level == "error" || self.level == "exception"
    }
}

/// The console script (`design.js` `consoleLog`).
const CONSOLE_SCRIPT: &str =
    "(function(){try{var d=window.__watchmanDesign;return d&&d.consoleLog?d.consoleLog():null}catch(e){return null}})()";

/// What an eval of [`CONSOLE_SCRIPT`] returned (a JSON string holding the log),
/// every field bounded again: the page wrote it.
pub fn read_console(eval_result: &str) -> Option<ConsoleLog> {
    if eval_result.len() > 256 * 1024 {
        return None;
    }
    let json: String = serde_json::from_str(eval_result).ok()?;
    let mut log: ConsoleLog = serde_json::from_str(&json).ok()?;
    log.entries.truncate(MAX_ENTRIES);
    for entry in log.entries.iter_mut() {
        if !["error", "exception", "warn"].contains(&entry.level.as_str()) {
            entry.level = "log".to_string();
        }
        clip(&mut entry.text, MAX_MESSAGE);
    }
    log.error_count = log.entries.iter().filter(|entry| entry.is_error()).count() as u32;
    log.warning_count = log
        .entries
        .iter()
        .filter(|entry| entry.level == "warn")
        .count() as u32;
    Some(log)
}

/// Tab `id`'s console since its page loaded.
pub(crate) fn console_of(app: &AppHandle, id: &str) -> Result<ConsoleLog, String> {
    let answer = ask(app, id, CONSOLE_SCRIPT)?;
    read_console(&answer)
        .ok_or_else(|| "The page did not give its console; it may still be loading.".to_string())
}

/// `browser.console`: the console's messages since the page loaded.
#[tauri::command]
pub async fn browser_agent_console(app: AppHandle, id: String) -> Result<ConsoleLog, String> {
    tauri::async_runtime::spawn_blocking(move || console_of(&app, &id))
        .await
        .map_err(|e| e.to_string())?
}

/// Whether `url` is a local page: localhost, any loopback address (127.0.0.1,
/// ::1), or the same origin as the project's dev URL. Watchman's own hosts never.
pub fn local_page(url: &Url, dev: Option<&Url>) -> bool {
    if super::tauri_host(url) || !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    let loopback = match url.host() {
        Some(url::Host::Domain(name)) => {
            let name = name.to_ascii_lowercase();
            name == "localhost" || name.ends_with(".localhost")
        }
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    };
    loopback || dev.is_some_and(|dev| dev.origin() == url.origin())
}

/// The script `browser.eval` runs, which gives the value as JSON text. It runs
/// only while the page is still at `origin` (the page could have navigated since
/// the check), through the page's own `eval` so statements work, and says in
/// words what it cannot give: a Promise, or an error.
pub fn eval_script(script: &str, origin: &str) -> String {
    format!(
        "(function(){{try{{if(location.origin!=={})return \"The page moved away from the local page it was on; nothing was run.\";\
var v=(0,eval)({});\
if(v&&typeof v.then===\"function\")return \"That gave a Promise; ask for an expression whose value is there at once.\";\
var s=JSON.stringify(v);return s===undefined?\"undefined\":s}}catch(e){{return \"Error: \"+String(e&&e.message||e)}}}})()",
        Value::from(origin),
        Value::from(script),
    )
}

/// What a script gave, from the webview's answer to [`eval_script`], bounded.
pub fn read_eval(answer: &str) -> String {
    let mut value: String =
        serde_json::from_str(answer).unwrap_or_else(|_| "The page did not answer.".to_string());
    clip(&mut value, MAX_VALUE);
    value
}

#[derive(Debug, Serialize)]
pub struct Evaluated {
    /// The value as JSON text, or the error, or "undefined".
    pub value: String,
}

/// `browser.eval`: one script, on a local page only. `dev_url` is the project's
/// own dev server, which counts as local too.
#[tauri::command]
pub async fn browser_agent_eval(
    app: AppHandle,
    id: String,
    script: String,
    dev_url: Option<String>,
) -> Result<Evaluated, String> {
    if script.trim().is_empty() || script.len() > MAX_SCRIPT {
        return Err(format!(
            "script must be a non-empty string under {MAX_SCRIPT} bytes"
        ));
    }
    let dev = dev_url
        .as_deref()
        .and_then(|url| super::normalize_url(url).ok());
    tauri::async_runtime::spawn_blocking(move || {
        // In the tab's turn: a script must not run on a page laid out for a picture.
        let _turn = tabs::turns()
            .enter(&id, super::agent::ACT_TURN_WAIT)
            .ok_or("A picture of this page is being taken; try again shortly.")?;
        let page = tabs::page(&app, &id).ok_or_else(|| tabs::missing_tab(&id))?;
        let url = super::address::address_of(&page)?;
        if !local_page(&url, dev.as_ref()) {
            return Err(NEEDS_APPROVAL.to_string());
        }
        let run = eval_script(&script, &url.origin().ascii_serialization());
        ask_within(&app, &id, &run, EVAL_ANSWER).map(|answer| Evaluated {
            value: read_eval(&answer),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// `browser.tabs`: every open tab: id, address, title, view and whether it is shown.
#[tauri::command]
pub fn browser_agent_tabs() -> Vec<TabInfo> {
    tabs::list()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap()
    }

    /// FAILS if a script runs on a page that is not local: the owner's logins on
    /// another origin would be readable by it.
    #[test]
    fn a_script_runs_only_on_a_local_page() {
        for local in [
            "http://localhost:5173/",
            "http://LOCALHOST/app",
            "http://app.localhost:3000/",
            "http://127.0.0.1:8080/x",
            "http://127.9.9.9/",
            "http://[::1]:3000/",
            "https://localhost/",
        ] {
            assert!(local_page(&url(local), None), "{local}");
        }
        for elsewhere in [
            "https://example.com/",
            "https://bank.example.com/account",
            "http://localhost.evil.com/",
            "http://127.0.0.1.evil.com/",
            "http://192.168.1.5:5173/",
            "http://10.0.0.2/",
            "http://tauri.localhost/",
            "http://asset.localhost/",
            "file:///etc/passwd",
            "ftp://localhost/",
        ] {
            assert!(!local_page(&url(elsewhere), None), "{elsewhere}");
        }
    }

    #[test]
    fn the_projects_dev_url_counts_as_local_by_its_origin_only() {
        let dev = url("http://192.168.1.5:5173/");
        assert!(local_page(
            &url("http://192.168.1.5:5173/other/page?x=1"),
            Some(&dev)
        ));
        assert!(
            !local_page(&url("http://192.168.1.5:9999/"), Some(&dev)),
            "another port is another server"
        );
        assert!(
            !local_page(&url("https://192.168.1.5:5173/"), Some(&dev)),
            "another scheme is another origin"
        );
        assert!(!local_page(&url("http://192.168.1.6:5173/"), Some(&dev)));
        assert!(!local_page(&url("https://example.com/"), Some(&dev)));
    }

    #[test]
    fn what_a_refused_script_says_names_the_owner_and_runs_nothing() {
        assert!(
            NEEDS_APPROVAL.contains("owner's approval")
                && NEEDS_APPROVAL.contains("Nothing was run")
        );
    }

    /// FAILS if the script's own words can end the literal they sit in, or it
    /// runs on a page that is no longer the one that was checked.
    #[test]
    fn a_script_goes_in_as_a_literal_and_only_for_the_origin_checked() {
        let run = eval_script("1+1\"),alert(1),(\"", "http://localhost:5173");
        assert!(run.contains(r#"(0,eval)("1+1\"),alert(1),(\"")"#), "{run}");
        assert!(
            run.contains(r#"location.origin!=="http://localhost:5173""#),
            "{run}"
        );
        assert!(run.starts_with("(function(){try{") && run.ends_with("})()"));
    }

    #[test]
    fn a_value_comes_back_bounded() {
        assert_eq!(read_eval("\"42\""), "42");
        assert_eq!(
            read_eval(&serde_json::to_string(&"x".repeat(50_000)).unwrap())
                .chars()
                .count(),
            MAX_VALUE + 1
        );
        assert_eq!(read_eval("not json"), "The page did not answer.");
    }

    #[test]
    fn what_to_wait_for_is_one_thing_and_bounded() {
        let one = |selector: Option<&str>, text: Option<&str>| WaitFor {
            selector: selector.map(str::to_string),
            text: text.map(str::to_string),
        };
        assert!(one(Some("#ready"), None).check().is_ok());
        assert!(one(None, Some("Saved")).check().is_ok());
        for bad in [
            one(None, None),
            one(Some("#a"), Some("b")),
            one(Some("  "), None),
            one(None, Some("")),
            one(Some(&"x".repeat(1001)), None),
            one(None, Some(&"x".repeat(301))),
        ] {
            assert!(bad.check().is_err(), "{bad:?}");
        }
        let script = one(Some("#a\"),alert(1),(\""), None).script();
        assert!(
            script.contains(r##"d.present("#a\"),alert(1),(\"",null)"##),
            "{script}"
        );
        assert!(one(None, Some("Done"))
            .script()
            .contains(r#"d.present(null,"Done")"#));
    }

    #[test]
    fn a_wait_has_a_default_and_a_ceiling() {
        assert_eq!(wait_time(None), Duration::from_secs(10));
        assert_eq!(wait_time(Some(2_000)), Duration::from_secs(2));
        assert_eq!(wait_time(Some(0)), Duration::from_millis(100));
        assert_eq!(wait_time(Some(10 * 60 * 1000)), WAIT_MAX);
        assert!(is_present("\"yes\""));
        assert!(!is_present("\"no\"") && !is_present("null") && !is_present("yes"));
    }

    /// FAILS if the wait gives up before its time, never gives up, or does not
    /// look at least once when it has no time at all.
    #[test]
    fn polling_stops_when_it_is_answered_or_the_time_is_up() {
        let mut asked = 0;
        assert!(poll(
            Instant::now() + Duration::from_secs(5),
            Duration::from_millis(1),
            || {
                asked += 1;
                asked == 3
            }
        ));
        assert_eq!(asked, 3);
        let started = Instant::now();
        assert!(!poll(
            started + Duration::from_millis(60),
            Duration::from_millis(5),
            || false
        ));
        assert!(
            started.elapsed() >= Duration::from_millis(60)
                && started.elapsed() < Duration::from_secs(2)
        );
        let mut looked = 0;
        assert!(!poll(Instant::now(), Duration::from_millis(5), || {
            looked += 1;
            false
        }));
        assert_eq!(looked, 1);
    }

    fn console(entries: Value) -> String {
        serde_json::to_string(&json!({ "entries": entries, "dropped": 3 }).to_string()).unwrap()
    }

    /// FAILS if the log is not bounded again, counts are taken from the page's
    /// own claim, or an unknown level passes as an error.
    #[test]
    fn a_console_comes_back_bounded_and_counted_here() {
        let mut entries: Vec<Value> = (0..80)
            .map(|n| json!({ "level": "error", "text": format!("e{n}") }))
            .collect();
        entries[0] = json!({ "level": "warn", "text": "w".repeat(500) });
        entries[1] = json!({ "level": "exception", "text": "boom" });
        entries[2] = json!({ "level": "alert(1)", "text": "odd" });
        let log = read_console(&console(Value::Array(entries))).unwrap();
        assert_eq!(log.entries.len(), MAX_ENTRIES);
        assert_eq!(log.entries[0].text.chars().count(), MAX_MESSAGE + 1);
        assert_eq!(log.entries[2].level, "log");
        assert_eq!(log.dropped, 3);
        assert_eq!(log.warning_count, 1);
        assert_eq!(log.error_count, 48);
        assert!(read_console("null").is_none());
        assert!(read_console("\"nonsense\"").is_none());
    }

    #[test]
    fn an_exception_is_an_error_and_a_warning_is_not() {
        let entry = |level: &str| ConsoleEntry {
            level: level.into(),
            text: String::new(),
        };
        assert!(entry("error").is_error() && entry("exception").is_error());
        assert!(!entry("warn").is_error());
    }
}
