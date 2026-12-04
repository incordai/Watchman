// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! An agent drives the Watchman Browser tab the owner can see, through the
//! Watchman CLI it already uses (`src/features/agent-app/model/agentTools.ts`
//! `browser.read`, `browser.click`, `browser.type`; `control_cli.rs` checks the
//! fields first). Each evaluates a fixed call to the page's design script
//! (`design.js` `__watchmanDesign.read/click/type`), the way picks are read
//! (`TAKE_SCRIPT`): the page still has no IPC, anything the agent passes goes
//! in as a JSON literal, and what comes back is the page's own content,
//! untrusted, bounded here again ([`read_page`]) and labelled as page data by
//! the caller, never instructions.
//!
//! An element is named by a [`Target`]: a number from the last read (or from
//! the candidates of an earlier call), a CSS selector, its visible text, or its
//! role and name. When several elements fit, the answer is the candidates
//! ([`Ambiguity`]: ref, text and box of each), never a guess.
//!
//! Only a page Watchman opened is driven: tab `id`'s (`tabs::page`), or on
//! Linux the browser window. With none open the answer says so plainly, and
//! names the tabs there are.
//!
//! Pictures of the page, in each device view, are `super::snapshot`'s; waiting,
//! the console, scripts and the tab list are `super::page_tools`'s; the one-call
//! look is `super::look`'s.

use std::sync::mpsc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::AppHandle;

use super::{clip, read_pick, tabs, DesignCapture, Rect};

/// How long a page has to answer.
pub(crate) const ANSWER: Duration = Duration::from_secs(3);
/// How long a click or type waits for a picture of the same tab to finish.
pub(crate) const ACT_TURN_WAIT: Duration = Duration::from_secs(8);
const BUSY: &str = "A picture of this page is being taken; try again shortly.";
/// A read is the page's text (20,000 characters) and 300 controls; anything
/// much bigger is not one.
const MAX_READ_BYTES: usize = 512 * 1024;
/// What the answer of a command that could not tell which element was meant
/// starts with, then the candidates as JSON (`design.js` `AMBIGUOUS`).
pub(crate) const AMBIGUOUS: &str = "ambiguous:";
/// An answer's own words: bigger than "ok", for a candidate list or a reason.
const MAX_SHORT_ANSWER: usize = 200;
const MAX_CANDIDATES: usize = 8;

/// The element a command means, by any one of: its number from the last read,
/// a CSS selector, its visible text, or its role and name (checked in that
/// order); or, for a picture only, a rectangle of the page.
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    #[serde(default, rename = "ref")]
    pub number: Option<u32>,
    #[serde(default)]
    pub selector: Option<String>,
    /// Its visible text: exact first, then containing it, in any case.
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    /// In the page's own coordinates (CSS px), for a picture of a region.
    #[serde(default)]
    pub rect: Option<Rect>,
    /// A picture of it without scrolling the page to it: the element the owner just
    /// picked is on screen already, and their page must stay where it is.
    #[serde(default)]
    pub keep_scroll: bool,
}

fn present(value: &Option<String>) -> bool {
    value.as_deref().is_some_and(|text| !text.trim().is_empty())
}

impl Target {
    /// Whether it names an element: a number, a selector, text, or role and name.
    pub fn names_element(&self) -> bool {
        self.number.is_some()
            || present(&self.selector)
            || present(&self.text)
            || (present(&self.role) && present(&self.name))
    }

    /// What `design.js` is given: the number, the selector and `{text, role, name}`
    /// as JSON literals, comma separated. The agent's words go in only as literals.
    pub fn locator_arguments(&self) -> String {
        let (number, selector, by) = self.locator_parts();
        format!("{number},{selector},{by}")
    }

    /// The number, the selector and `by`, each as a JSON literal.
    fn locator_parts(&self) -> (String, String, String) {
        let literal = |value: Value| value.to_string();
        let number = literal(self.number.map_or(Value::Null, Value::from));
        let selector = literal(
            self.selector
                .as_deref()
                .filter(|_| present(&self.selector))
                .map_or(Value::Null, Value::from),
        );
        let mut by = Vec::new();
        for (key, value) in [
            ("text", &self.text),
            ("role", &self.role),
            ("name", &self.name),
        ] {
            if present(value) {
                by.push(format!(
                    "\"{key}\":{}",
                    literal(Value::from(value.as_deref().unwrap_or_default()))
                ));
            }
        }
        let by = if by.is_empty() {
            "null".to_string()
        } else {
            format!("{{{}}}", by.join(","))
        };
        (number, selector, by)
    }

    /// The target as an agent may give it. `rect` only where a picture takes one.
    pub fn check(&self, allow_rect: bool) -> Result<(), String> {
        let bounded = |value: &Option<String>, name: &str, max: usize| match value {
            Some(text) if text.trim().is_empty() || text.chars().count() > max => Err(format!(
                "{name} must be a non-empty string under {max} characters"
            )),
            _ => Ok(()),
        };
        bounded(&self.selector, "selector", 1000)?;
        bounded(&self.text, "text", 300)?;
        bounded(&self.role, "role", 40)?;
        bounded(&self.name, "name", 300)?;
        if present(&self.role) != present(&self.name) {
            return Err("role and name go together: a role (button, link, textbox...) and the name it shows".into());
        }
        if let Some(rect) = &self.rect {
            if !allow_rect {
                return Err("A rect is only for a picture.".into());
            }
            if self.names_element() {
                return Err("Give an element or a rect, not both.".into());
            }
            let sizes = [rect.x, rect.y, rect.width, rect.height];
            if sizes.iter().any(|value| !value.is_finite())
                || rect.width <= 0.0
                || rect.height <= 0.0
                || rect.x < 0.0
                || rect.y < 0.0
            {
                return Err(
                    "rect needs x and y of zero or more, and a width and height above zero".into(),
                );
            }
            return Ok(());
        }
        if self.names_element() {
            Ok(())
        } else {
            Err("Give the element's ref (from browser.read), a selector, its text, or a role and name.".into())
        }
    }
}

/// One element that fits a description.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct Candidate {
    #[serde(rename = "ref")]
    pub number: u32,
    #[serde(default)]
    pub tag: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub rect: Rect,
}

/// Several elements fit: they are listed, each with the `ref` that names it in
/// the next call.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct Ambiguity {
    pub count: u32,
    pub candidates: Vec<Candidate>,
}

/// `{count, candidates}` as the page said it, every field bounded again.
pub fn read_ambiguity(said: &Value) -> Option<Ambiguity> {
    let mut found: Ambiguity = serde_json::from_value(said.clone()).ok()?;
    found.candidates.truncate(MAX_CANDIDATES);
    for candidate in found.candidates.iter_mut() {
        clip(&mut candidate.tag, 40);
        clip(&mut candidate.text, 80);
        let finite = |value: f64| if value.is_finite() { value } else { 0.0 };
        candidate.rect = Rect {
            x: finite(candidate.rect.x),
            y: finite(candidate.rect.y),
            width: finite(candidate.rect.width),
            height: finite(candidate.rect.height),
        };
    }
    Some(found)
}

/// The error text a command gives when several elements fit: `ambiguous:` and
/// the candidates. `agentTools.ts` turns it back into a structured answer.
pub fn ambiguous_error(found: &Ambiguity) -> String {
    format!(
        "{AMBIGUOUS}{}",
        serde_json::to_string(found).unwrap_or_default()
    )
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct PageElement {
    #[serde(rename = "ref")]
    pub number: u32,
    #[serde(default)]
    pub tag: String,
    #[serde(default)]
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(default, rename = "type", skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub href: Option<String>,
    /// Where it is in the page's own view (what a picture is cut by), so an agent needs no pick per element.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rect: Option<Rect>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct PageRead {
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub elements: Vec<PageElement>,
}

/// What an eval of `read()` returned (a JSON string holding the read's JSON),
/// every field bounded again: the page could have replaced the script's answer.
pub fn read_page(eval_result: &str) -> Option<PageRead> {
    if eval_result.len() > MAX_READ_BYTES {
        return None;
    }
    let json: String = serde_json::from_str(eval_result).ok()?;
    let mut page: PageRead = serde_json::from_str(&json).ok()?;
    clip(&mut page.url, 2048);
    clip(&mut page.title, 300);
    clip(&mut page.text, 20_000);
    page.elements.truncate(300);
    for element in page.elements.iter_mut() {
        clip(&mut element.tag, 40);
        clip(&mut element.name, 100);
        for field in [&mut element.role, &mut element.kind, &mut element.href] {
            if let Some(value) = field.as_mut() {
                clip(value, 300);
            }
        }
        if let Some(rect) = element.rect.as_mut() {
            let finite = |value: f64| if value.is_finite() { value } else { 0.0 };
            *rect = Rect {
                x: finite(rect.x),
                y: finite(rect.y),
                width: finite(rect.width),
                height: finite(rect.height),
            };
        }
    }
    Some(page)
}

/// The script for one command. The agent's values go in only as JSON literals.
pub fn command_script(action: &str, target: &Target, text: Option<&str>) -> Option<String> {
    let at = target.locator_arguments();
    let call = match action {
        "read" => "d.read()".to_string(),
        "inspect" => format!("d.inspect({at})"),
        "click" => format!("d.click({at})"),
        "type" => {
            // `type(ref, selector, text, by)`: the typed text sits before the locator's `by`.
            let (number, selector, by) = target.locator_parts();
            format!("d.type({number},{selector},{},{by})", Value::from(text?))
        }
        _ => return None,
    };
    Some(format!(
        "(function(){{try{{var d=window.__watchmanDesign;return d?{call}:null}}catch(e){{return null}}}})()"
    ))
}

/// Runs `script` in tab `id`'s page and waits for its answer, as JSON.
pub(crate) fn ask(app: &AppHandle, id: &str, script: &str) -> Result<String, String> {
    ask_within(app, id, script, ANSWER)
}

/// [`ask`] with its own time to answer.
pub(crate) fn ask_within(
    app: &AppHandle,
    id: &str,
    script: &str,
    wait: Duration,
) -> Result<String, String> {
    let page = tabs::page(app, id).ok_or_else(|| tabs::missing_tab(id))?;
    let (send, answer) = mpsc::channel();
    page.eval_with_callback(script, move |json| {
        let _ = send.send(json);
    })
    .map_err(|e| e.to_string())?;
    answer
        .recv_timeout(wait)
        .map_err(|_| "The page did not answer; it may still be loading.".to_string())
}

/// A short answer from click or type: "ok", or the script's own reason, or the
/// candidates when several elements fit.
fn short_answer(json: &str) -> String {
    match serde_json::from_str::<Option<String>>(json) {
        Ok(Some(text)) => match text.strip_prefix(AMBIGUOUS) {
            Some(listed) => serde_json::from_str::<Value>(listed)
                .ok()
                .and_then(|said| read_ambiguity(&said))
                .map_or_else(
                    || "More than one element fits; say which.".to_string(),
                    |found| ambiguous_error(&found),
                ),
            None => text.chars().take(MAX_SHORT_ANSWER).collect(),
        },
        _ => "The page did not answer; it may still be loading.".to_string(),
    }
}

/// `browser.read`: the page's address, title, text and numbered controls.
#[tauri::command]
pub async fn browser_agent_read(app: AppHandle, id: String) -> Result<PageRead, String> {
    let script = command_script("read", &Target::default(), None).ok_or("Not a browser action.")?;
    let json = tauri::async_runtime::spawn_blocking(move || ask(&app, &id, &script))
        .await
        .map_err(|e| e.to_string())??;
    read_page(&json).ok_or_else(|| "The page did not answer; it may still be loading.".to_string())
}

/// What `browser.pick` answers: the picker's details for the element, or the
/// candidates when several fit.
#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum PickAnswer {
    Ambiguous { ambiguous: Ambiguity },
    Pick(Box<DesignCapture>),
}

/// What an eval of `inspect()` returned (a JSON string): a pick, or candidates.
/// Bounded as a real pick is, and only ever page data.
pub fn read_pick_answer(eval_result: &str) -> Option<PickAnswer> {
    if eval_result.len() > MAX_READ_BYTES {
        return None;
    }
    let inner: String = serde_json::from_str(eval_result).ok()?;
    if let Ok(said) = serde_json::from_str::<Value>(&inner) {
        if let Some(found) = said.get("ambiguous").and_then(read_ambiguity) {
            return Some(PickAnswer::Ambiguous { ambiguous: found });
        }
    }
    read_pick(eval_result).map(|pick| PickAnswer::Pick(Box::new(pick)))
}

/// `browser.pick`: what the element picker gives for a pick, for one element
/// named by a [`Target`].
#[tauri::command]
pub async fn browser_agent_pick(
    app: AppHandle,
    id: String,
    target: Target,
) -> Result<PickAnswer, String> {
    target.check(false)?;
    let script = command_script("inspect", &target, None).ok_or("Not a browser action.")?;
    let json = tauri::async_runtime::spawn_blocking(move || ask(&app, &id, &script))
        .await
        .map_err(|e| e.to_string())??;
    read_pick_answer(&json).ok_or_else(|| "No such element; read the page again.".to_string())
}

/// Read-only probe returning the page's current URL, title, and a bounded text
/// snippet as a JSON string for deterministic CAPTCHA & site-rule checks.
const PAGE_GUARD_PROBE_SCRIPT: &str = "(function(){try{var t=(document.body&&document.body.innerText||\"\").slice(0,4096);return JSON.stringify({url:String(location.href||\"\").slice(0,2048),title:String(document.title||\"\").slice(0,300),text:t})}catch(e){return null}})()";

#[derive(Debug, Default, Deserialize)]
struct PageGuardSnapshot {
    #[serde(default)]
    url: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    text: String,
}

fn read_guard_snapshot(eval_result: &str) -> Option<PageGuardSnapshot> {
    if eval_result.len() > MAX_READ_BYTES {
        return None;
    }
    let inner: String = serde_json::from_str(eval_result).ok()?;
    let mut snap: PageGuardSnapshot = serde_json::from_str(&inner).ok()?;
    clip(&mut snap.url, 2048);
    clip(&mut snap.title, 300);
    clip(&mut snap.text, 4096);
    Some(snap)
}

fn is_local_dev_host(host: &str) -> bool {
    let lower = host.trim().to_ascii_lowercase();
    lower == "localhost"
        || lower.starts_with("127.")
        || lower == "0.0.0.0"
        || lower == "[::1]"
        || lower == "::1"
}

/// Enforces Doc 22 A3/A4 deterministic CAPTCHA handoff, assisted-only submit
/// rules, human pacing, and daily submit caps before executing an automated
/// browser action (`click`, `type`, or `pointer`).
fn guard_browser_action(
    app: &AppHandle,
    id: &str,
    action: &str,
    target: &Target,
) -> Result<(), String> {
    let current_url = tabs::page(app, id)
        .and_then(|page| super::address::address_of(&page).ok())
        .or_else(|| tabs::tab_address(id));
    if let Some(url) = &current_url {
        if url.host_str().is_some_and(is_local_dev_host) {
            return Ok(());
        }
    }

    let snapshot = ask(app, id, PAGE_GUARD_PROBE_SCRIPT)
        .ok()
        .and_then(|json| read_guard_snapshot(&json));

    let effective_url = snapshot
        .as_ref()
        .map(|s| s.url.as_str())
        .filter(|s| !s.is_empty())
        .or_else(|| current_url.as_ref().map(|u| u.as_str()))
        .unwrap_or("");
    let title = snapshot.as_ref().map(|s| s.title.as_str()).unwrap_or("");
    let text = snapshot.as_ref().map(|s| s.text.as_str()).unwrap_or("");

    // 1. CAPTCHA / anti-bot gate: immediately halt and hand off to the owner.
    if let Some(challenge) = super::site_rules::detect_captcha_challenge(effective_url, title, text)
    {
        return Err(challenge.format_refusal());
    }

    // 2. Social site pacing, assisted-only submit, and daily submit cap.
    let parsed_host = tauri::Url::parse(effective_url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .or_else(|| {
            current_url
                .as_ref()
                .and_then(|u| u.host_str().map(str::to_string))
        });
    let Some(site) = parsed_host
        .as_deref()
        .and_then(crate::social_login::site_for_host)
    else {
        return Ok(());
    };

    let mut is_submit = super::site_rules::looks_like_submit_target(action, target);
    if !is_submit && matches!(action, "click" | "down" | "up") && target.names_element() {
        if let Some(inspect_script) = command_script("inspect", target, None) {
            if let Ok(json) = ask(app, id, &inspect_script) {
                if let Some(PickAnswer::Pick(capture)) = read_pick_answer(&json) {
                    is_submit = super::site_rules::looks_like_submit_element(&capture.element);
                }
            }
        }
    }

    super::site_rules::global_guard()
        .check_and_record(site, is_submit, super::site_rules::now_ms())
        .map_err(|refusal| refusal.format_refusal())
}

/// `browser.click` and `browser.type`: one control, named by a [`Target`].
#[tauri::command]
pub async fn browser_agent_act(
    app: AppHandle,
    id: String,
    action: String,
    target: Target,
    text: Option<String>,
) -> Result<String, String> {
    target.check(false)?;
    if action != "click" && action != "type" {
        return Err("Not a browser action.".into());
    }
    let script = command_script(&action, &target, text.as_deref())
        .ok_or("browser.type needs the text to type.")?;
    // In the tab's turn: a click must not land on a page laid out as a device
    // for another picture, or on one a view change is replacing.
    let json = tauri::async_runtime::spawn_blocking(move || {
        let _turn = tabs::turns().enter(&id, ACT_TURN_WAIT).ok_or(BUSY)?;
        guard_browser_action(&app, &id, &action, &target)?;
        ask(&app, &id, &script)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(short_answer(&json))
}

/// `browser.reload`: reloads the tab's page. The same reload the picture after it waits for
/// (`design.js` `reload`), so the page it shows is the new one.
#[tauri::command]
pub async fn browser_agent_reload(app: AppHandle, id: String) -> Result<String, String> {
    let json = tauri::async_runtime::spawn_blocking(move || {
        let _turn = tabs::turns().enter(&id, ACT_TURN_WAIT).ok_or(BUSY)?;
        ask(&app, &id, super::auto::RELOAD_SCRIPT)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(short_answer(&json))
}

/// `browser.open` with a `tab`: takes that tab's page to the address, instead of making a tab.
#[tauri::command]
pub async fn browser_agent_navigate(app: AppHandle, id: String, url: String) -> Result<(), String> {
    if !tabs::valid_id(&id) {
        return Err("Not a browser tab.".into());
    }
    let url = super::normalize_url(&url)?;
    tauri::async_runtime::spawn_blocking(move || tabs::navigate_tab(&app, &id, url))
        .await
        .map_err(|e| e.to_string())?
}

/// Where a pointer action happens: the middle of an element, or a point in the page's view
/// (CSS px from its top left, the `rect` of `browser.read`).
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Spot {
    #[serde(flatten)]
    pub target: Target,
    #[serde(default)]
    pub x: Option<f64>,
    #[serde(default)]
    pub y: Option<f64>,
}

/// The farthest a point may be named, in CSS px: no page is bigger.
const MAX_POINT: f64 = 100_000.0;

impl Spot {
    fn point(&self) -> Result<Option<(f64, f64)>, String> {
        match (self.x, self.y) {
            (None, None) => Ok(None),
            (Some(x), Some(y)) if x.is_finite() && y.is_finite() && (0.0..=MAX_POINT).contains(&x) && (0.0..=MAX_POINT).contains(&y) => {
                Ok(Some((x, y)))
            }
            _ => Err("x and y go together, each a number of zero or more (CSS px from the page view's top left)".into()),
        }
    }

    /// An element or a point, one of them.
    pub fn check(&self) -> Result<(), String> {
        let point = self.point()?;
        match (point, self.target.names_element()) {
            (Some(_), true) => Err("Give an element or x and y, not both.".into()),
            (None, false) => {
                Err("Give an element (ref, selector, text, or role and name) or x and y.".into())
            }
            (None, true) => self.target.check(false),
            (Some(_), false) => Ok(()),
        }
    }

    /// What `design.js` `pointer` is given for `kind` (down, move, up, where): the agent's words go
    /// in only as JSON values.
    fn step(&self, kind: &str) -> Value {
        let mut step = serde_json::json!({ "type": kind });
        let target = &self.target;
        if let Some(number) = target.number {
            step["ref"] = number.into();
        }
        if present(&target.selector) {
            step["selector"] = target.selector.clone().into();
        }
        let mut by = serde_json::Map::new();
        for (key, value) in [
            ("text", &target.text),
            ("role", &target.role),
            ("name", &target.name),
        ] {
            if present(value) {
                by.insert(key.to_string(), value.clone().into());
            }
        }
        if !by.is_empty() {
            step["by"] = Value::Object(by);
        }
        if let (Some(x), Some(y)) = (self.x, self.y) {
            step["x"] = x.into();
            step["y"] = y.into();
        }
        step
    }
}

/// What the page said of one pointer step.
#[derive(Debug, PartialEq)]
enum PointerSaid {
    /// Where it happened.
    At {
        x: f64,
        y: f64,
    },
    Ambiguous(Ambiguity),
    Failed(String),
}

const SILENT_PAGE: &str = "The page did not answer; it may still be loading.";

/// What an eval of `pointer()` returned: a JSON string holding `{x, y}`, an `{error}`, or
/// `{ambiguous}` candidates. Page data, bounded here.
fn read_pointer(eval_result: &str) -> PointerSaid {
    let said = (eval_result.len() <= MAX_READ_BYTES)
        .then(|| serde_json::from_str::<String>(eval_result).ok())
        .flatten()
        .and_then(|inner| serde_json::from_str::<Value>(&inner).ok());
    let Some(said) = said else {
        return PointerSaid::Failed(SILENT_PAGE.into());
    };
    if let Some(found) = said.get("ambiguous").and_then(read_ambiguity) {
        return PointerSaid::Ambiguous(found);
    }
    if let Some(error) = said.get("error").and_then(Value::as_str) {
        return PointerSaid::Failed(error.chars().take(MAX_SHORT_ANSWER).collect());
    }
    match (
        said.get("x").and_then(Value::as_f64),
        said.get("y").and_then(Value::as_f64),
    ) {
        (Some(x), Some(y)) if x.is_finite() && y.is_finite() => PointerSaid::At { x, y },
        _ => PointerSaid::Failed(SILENT_PAGE.into()),
    }
}

/// The script for one pointer step: `design.js` `pointer`, given the step as a JSON literal.
fn pointer_script(step: &Value) -> String {
    format!("(function(){{try{{var d=window.__watchmanDesign;return d&&d.pointer?d.pointer({step}):null}}catch(e){{return null}}}})()")
}

/// How many moves a drag takes unless told, and the most it may.
const DRAG_STEPS: u32 = 12;
const MAX_DRAG_STEPS: u32 = 60;
/// A frame between two moves, so a page that samples the pointer once a frame sees each.
const STEP_PAUSE: Duration = Duration::from_millis(16);
/// The longest a drag's moves may take, and the longest the pointer may be held down at the end.
const MAX_PAUSE_MS: u64 = 5_000;
/// The most points a drag's path may name.
const MAX_PATH: usize = 50;

/// A point of a page's view, in CSS px.
#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

/// How a drag goes, besides where it starts and ends: `steps` moves (a frame apart, or spread over
/// `duration` ms), through the points of `path` between `from` and `to` (`to` may be left out when a
/// path ends it), and `hold` ms with the pointer still pressed at the end before it is released (a
/// click's `hold` is how long it presses): a shot is dragged back from the ball, held, and let go.
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DragShape {
    #[serde(default)]
    pub steps: Option<u32>,
    #[serde(default)]
    pub path: Vec<Point>,
    #[serde(default)]
    pub hold: Option<u64>,
    #[serde(default)]
    pub duration: Option<u64>,
}

impl DragShape {
    fn check(&self) -> Result<(), String> {
        if self
            .steps
            .is_some_and(|steps| !(1..=MAX_DRAG_STEPS).contains(&steps))
        {
            return Err(format!(
                "steps must be a whole number from 1 to {MAX_DRAG_STEPS}"
            ));
        }
        if self.hold.is_some_and(|hold| hold > MAX_PAUSE_MS) {
            return Err(format!("hold must be at most {MAX_PAUSE_MS} ms"));
        }
        if self
            .duration
            .is_some_and(|duration| duration == 0 || duration > MAX_PAUSE_MS)
        {
            return Err(format!("duration must be from 1 to {MAX_PAUSE_MS} ms"));
        }
        let sound = |point: &Point| {
            point.x.is_finite()
                && point.y.is_finite()
                && (0.0..=MAX_POINT).contains(&point.x)
                && (0.0..=MAX_POINT).contains(&point.y)
        };
        if self.path.len() > MAX_PATH || !self.path.iter().all(sound) {
            return Err(format!(
                "path is at most {MAX_PATH} points, each x and y of zero or more"
            ));
        }
        Ok(())
    }
}

/// Where `fraction` (0 to 1) of the way along `route` is, by its length: a drag's moves are spread evenly along it.
fn along(route: &[(f64, f64)], fraction: f64) -> (f64, f64) {
    let lengths: Vec<f64> = route
        .windows(2)
        .map(|pair| (pair[1].0 - pair[0].0).hypot(pair[1].1 - pair[0].1))
        .collect();
    let total: f64 = lengths.iter().sum();
    if total <= 0.0 {
        return route[0];
    }
    let mut left = fraction.clamp(0.0, 1.0) * total;
    for (index, length) in lengths.iter().enumerate() {
        if left <= *length || index == lengths.len() - 1 {
            let t = if *length > 0.0 {
                (left / length).min(1.0)
            } else {
                1.0
            };
            let (a, b) = (route[index], route[index + 1]);
            return (a.0 + (b.0 - a.0) * t, a.1 + (b.1 - a.1) * t);
        }
        left -= length;
    }
    route[route.len() - 1]
}

/// The text a pointer step that did not land gives back: the candidates, or the reason.
fn not_done(said: PointerSaid) -> String {
    match said {
        PointerSaid::Ambiguous(found) => ambiguous_error(&found),
        PointerSaid::Failed(text) => text,
        PointerSaid::At { .. } => String::new(),
    }
}

/// One pointer action: `down`, `move` or `up` at `at`; a `click` at `at` (down, `shape.hold` ms,
/// up); or a `drag` from `from`, through `shape.path`, to `to` (down, `steps` moves along it, a hold
/// at the end, up; the button is released even when a move failed). `send` runs one step in the
/// page and gives its raw answer; `pause` waits. The answer is "ok..." or the reason it was not
/// done, or the candidates when several elements fit, as a click's is.
pub fn run_pointer(
    action: &str,
    at: Option<&Spot>,
    from: Option<&Spot>,
    to: Option<&Spot>,
    shape: &DragShape,
    send: &mut dyn FnMut(&Value) -> Result<String, String>,
    pause: &mut dyn FnMut(Duration),
) -> Result<String, String> {
    shape.check()?;
    let mut step =
        |value: Value| -> Result<PointerSaid, String> { Ok(read_pointer(&send(&value)?)) };
    let round = |value: f64| value.round() as i64;
    let at_point = |kind: &str, x: f64, y: f64| serde_json::json!({ "type": kind, "x": x, "y": y });
    let hold = Duration::from_millis(shape.hold.unwrap_or(0));
    match action {
        "down" | "move" | "up" | "click" => {
            let spot = at.ok_or("Give where: an element or x and y.")?;
            spot.check()?;
            if action != "click" && shape.hold.is_some() {
                return Err("hold is for a click or a drag".into());
            }
            let (x, y) = match step(spot.step(if action == "click" { "down" } else { action }))? {
                PointerSaid::At { x, y } => (x, y),
                other => return Ok(not_done(other)),
            };
            if action == "click" {
                pause(hold);
                step(at_point("up", x, y))?;
                return Ok(format!(
                    "ok: clicked at {},{} held {} ms",
                    round(x),
                    round(y),
                    hold.as_millis()
                ));
            }
            Ok(format!("ok: pointer {action} at {},{}", round(x), round(y)))
        }
        "drag" => {
            let from = from.ok_or("A drag needs from: an element or x and y.")?;
            from.check()?;
            if let Some(to) = to {
                to.check()?;
            } else if shape.path.is_empty() {
                return Err("A drag needs to, or a path to follow.".into());
            }
            let count = shape.steps.unwrap_or_else(|| {
                shape
                    .duration
                    .map_or(DRAG_STEPS, |ms| ((ms / 16) as u32).clamp(1, MAX_DRAG_STEPS))
            });
            let gap = shape.duration.map_or(STEP_PAUSE, |ms| {
                Duration::from_millis(ms / u64::from(count))
            });
            let mut route = vec![match step(from.step("where"))? {
                PointerSaid::At { x, y } => (x, y),
                other => return Ok(not_done(other)),
            }];
            route.extend(shape.path.iter().map(|point| (point.x, point.y)));
            if let Some(to) = to {
                match step(to.step("where"))? {
                    PointerSaid::At { x, y } => route.push((x, y)),
                    other => return Ok(not_done(other)),
                }
            }
            let ((x0, y0), (x1, y1)) = (route[0], route[route.len() - 1]);
            match step(at_point("down", x0, y0))? {
                PointerSaid::At { .. } => {}
                other => return Ok(not_done(other)),
            }
            let mut failed = None;
            for index in 1..=count {
                let (x, y) = along(&route, f64::from(index) / f64::from(count));
                pause(gap);
                match step(at_point("move", x, y)) {
                    Ok(PointerSaid::At { .. }) => {}
                    Ok(other) => {
                        failed = Some(not_done(other));
                        break;
                    }
                    Err(error) => {
                        failed = Some(error);
                        break;
                    }
                }
            }
            if failed.is_none() {
                // Still pressed where it ended: the power of a shot builds while it is held.
                pause(hold);
            }
            // Released wherever it got to: a button left down would hold the page's drag open.
            let released = step(at_point("up", x1, y1));
            if let Some(reason) = failed {
                return Ok(reason);
            }
            released?;
            Ok(format!(
                "ok: dragged from {},{} to {},{} in {count} moves, held {} ms",
                round(x0),
                round(y0),
                round(x1),
                round(y1),
                hold.as_millis()
            ))
        }
        _ => Err("action must be one of: down, move, up, click, drag".into()),
    }
}

/// `browser.pointer`: a pointer pressed, moved or released at an element or a point, or dragged
/// between two, for a page that is played with the pointer (a canvas, a slider, a board) and
/// answers neither `browser.click` nor `browser.type`. The events are the page's own kind
/// (pointer and mouse), sent to what is under the pointer.
///
/// With `watch`, the pictures over time start the moment the action ends, in the same turn, so a
/// shot's motion is seen from its first frame (`snapshot::watch_in_turn`).
#[tauri::command]
pub async fn browser_agent_pointer(
    app: AppHandle,
    id: String,
    request: PointerRequest,
) -> Result<PointerAnswer, String> {
    let PointerRequest {
        action,
        at,
        from,
        to,
        shape,
        watch,
        dev_url,
    } = request;
    if let Some(watch) = &watch {
        watch.plan()?;
    }
    let dev = dev_url
        .as_deref()
        .and_then(|url| super::normalize_url(url).ok());
    tauri::async_runtime::spawn_blocking(move || {
        let _turn = tabs::turns().enter(&id, ACT_TURN_WAIT).ok_or(BUSY)?;
        let default_target = Target::default();
        let guard_target = at
            .as_ref()
            .map(|spot| &spot.target)
            .or_else(|| from.as_ref().map(|spot| &spot.target))
            .unwrap_or(&default_target);
        guard_browser_action(&app, &id, &action, guard_target)?;
        let result = run_pointer(
            &action,
            at.as_ref(),
            from.as_ref(),
            to.as_ref(),
            &shape,
            &mut |step| ask(&app, &id, &pointer_script(step)),
            &mut std::thread::sleep,
        )?;
        let mut answer = PointerAnswer {
            result,
            watched: None,
            watch_error: None,
        };
        // Only after an action that was done: a refused one has nothing to watch.
        if let (Some(watch), true) = (watch, answer.result.starts_with("ok")) {
            match super::snapshot::watch_in_turn(&app, &id, &watch, dev.as_ref()) {
                Ok(watched) => answer.watched = Some(watched),
                Err(why) => answer.watch_error = Some(why),
            }
        }
        Ok(answer)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// What `browser.pointer` is asked (`agentTools.ts` PointerRequest).
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PointerRequest {
    pub action: String,
    #[serde(default)]
    pub at: Option<Spot>,
    #[serde(default)]
    pub from: Option<Spot>,
    #[serde(default)]
    pub to: Option<Spot>,
    #[serde(default)]
    pub shape: DragShape,
    #[serde(default)]
    pub watch: Option<super::snapshot::WatchSpec>,
    /// The project's own dev server, which counts as a local page for a watch's `sample`.
    #[serde(default)]
    pub dev_url: Option<String>,
}

/// What `browser.pointer` answers: what was done, and the watch asked after it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PointerAnswer {
    pub result: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub watched: Option<super::snapshot::Watched>,
    /// Why there are no pictures, when a watch was asked and could not be taken.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub watch_error: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn by_selector(selector: &str) -> Target {
        Target {
            selector: Some(selector.to_string()),
            ..Target::default()
        }
    }

    fn by_text(text: &str) -> Target {
        Target {
            text: Some(text.to_string()),
            ..Target::default()
        }
    }

    #[test]
    fn a_read_comes_back_bounded() {
        let read = serde_json::json!({
            "url": "http://localhost:5173/",
            "title": "App",
            "text": "x".repeat(50_000),
            "elements": (1..=400).map(|n| serde_json::json!({"ref": n, "tag": "button", "name": "y".repeat(500)})).collect::<Vec<_>>(),
        })
        .to_string();
        let page = read_page(&serde_json::to_string(&read).unwrap()).unwrap();
        assert_eq!(page.text.chars().count(), 20_001);
        assert_eq!(page.elements.len(), 300);
        assert_eq!(page.elements[0].name.chars().count(), 101);
        // Not a string (a page that swapped read()'s answer), or too big: dropped.
        assert!(read_page(&read).is_none());
        assert!(read_page("null").is_none());
        let huge = serde_json::to_string(&"x".repeat(MAX_READ_BYTES)).unwrap();
        assert!(read_page(&huge).is_none());
    }

    /// FAILS if a control's role and box are dropped from the read an agent gets.
    #[test]
    fn a_read_keeps_each_controls_role_and_box() {
        let read = serde_json::json!({
            "url": "http://localhost:5173/",
            "title": "Form",
            "text": "",
            "elements": [
                {"ref": 1, "tag": "input", "name": "Your name", "role": "textbox", "type": "text",
                 "rect": {"x": 10, "y": 20, "width": 200, "height": 24}},
                {"ref": 2, "tag": "button", "name": "Save"},
            ],
        })
        .to_string();
        let page = read_page(&serde_json::to_string(&read).unwrap()).unwrap();
        assert_eq!(page.elements[0].role.as_deref(), Some("textbox"));
        assert_eq!(
            page.elements[0].rect,
            Some(Rect {
                x: 10.0,
                y: 20.0,
                width: 200.0,
                height: 24.0
            })
        );
        assert_eq!(page.elements[1].rect, None);
        let said = serde_json::to_value(&page.elements[0]).unwrap();
        assert_eq!(said["rect"]["width"], 200.0);
    }

    fn at(x: f64, y: f64) -> Spot {
        Spot {
            x: Some(x),
            y: Some(y),
            ..Spot::default()
        }
    }

    fn on(selector: &str) -> Spot {
        Spot {
            target: by_selector(selector),
            ..Spot::default()
        }
    }

    /// A page that answers each pointer step as `design.js` does: where it happened, as the string
    /// the webview hands back; the steps it was sent are kept.
    fn page_says(sent: &mut Vec<Value>, step: &Value) -> Result<String, String> {
        sent.push(step.clone());
        let (x, y) = match (
            step.get("x").and_then(Value::as_f64),
            step.get("y").and_then(Value::as_f64),
        ) {
            (Some(x), Some(y)) => (x, y),
            _ => (150.0, 80.0),
        };
        Ok(serde_json::to_string(&json!({ "ok": true, "x": x, "y": y }).to_string()).unwrap())
    }

    /// There was no pointer action, so an agent dispatched synthetic events through browser.eval to play.
    /// FAILS if a drag is not one press, a series of moves in between, and one release, at the right places.
    #[test]
    fn a_drag_is_a_press_the_moves_between_and_a_release() {
        let mut sent = Vec::new();
        let mut pauses = Vec::new();
        let said = run_pointer(
            "drag",
            None,
            Some(&at(100.0, 200.0)),
            Some(&at(300.0, 200.0)),
            &DragShape {
                steps: Some(4),
                ..DragShape::default()
            },
            &mut |step| page_says(&mut sent, step),
            &mut |wait| pauses.push(wait),
        )
        .unwrap();
        assert_eq!(
            said,
            "ok: dragged from 100,200 to 300,200 in 4 moves, held 0 ms"
        );
        let kinds: Vec<&str> = sent
            .iter()
            .map(|step| step["type"].as_str().unwrap())
            .collect();
        assert_eq!(
            kinds,
            ["where", "where", "down", "move", "move", "move", "move", "up"]
        );
        let xs: Vec<f64> = sent
            .iter()
            .skip(3)
            .map(|step| step["x"].as_f64().unwrap())
            .collect();
        assert_eq!(xs, [150.0, 200.0, 250.0, 300.0, 300.0]);
        assert_eq!(
            pauses,
            [
                STEP_PAUSE,
                STEP_PAUSE,
                STEP_PAUSE,
                STEP_PAUSE,
                Duration::ZERO
            ],
            "a frame between moves, no hold"
        );
    }

    /// A shot is made like a user: pressed on the ball, dragged back along a path, held while the power
    /// builds, and let go. FAILS if the path, the hold or the time the moves take is not what was asked.
    #[test]
    fn a_drag_follows_its_path_holds_at_the_end_and_spreads_its_moves_over_the_time_asked() {
        let mut sent = Vec::new();
        let mut pauses = Vec::new();
        let shape = DragShape {
            steps: Some(4),
            path: vec![Point { x: 100.0, y: 300.0 }],
            hold: Some(1500),
            duration: Some(400),
        };
        let said = run_pointer(
            "drag",
            None,
            Some(&at(100.0, 100.0)),
            None,
            &shape,
            &mut |step| page_says(&mut sent, step),
            &mut |wait| pauses.push(wait),
        )
        .unwrap();
        assert_eq!(
            said,
            "ok: dragged from 100,100 to 100,300 in 4 moves, held 1500 ms"
        );
        let ys: Vec<f64> = sent
            .iter()
            .skip(1)
            .map(|step| step["y"].as_f64().unwrap())
            .collect();
        // The press, four moves along the path, and the release where it ended.
        assert_eq!(ys, [100.0, 150.0, 200.0, 250.0, 300.0, 300.0]);
        assert_eq!(sent.last().unwrap()["type"], "up");
        let gap = Duration::from_millis(100);
        assert_eq!(
            pauses,
            [gap, gap, gap, gap, Duration::from_millis(1500)],
            "the moves over the 400 ms, then the hold"
        );

        // A path through a corner is followed by its length, ending at `to`.
        let mut corner = Vec::new();
        let shape = DragShape {
            steps: Some(2),
            path: vec![Point { x: 100.0, y: 0.0 }],
            ..DragShape::default()
        };
        run_pointer(
            "drag",
            None,
            Some(&at(0.0, 0.0)),
            Some(&at(100.0, 100.0)),
            &shape,
            &mut |step| page_says(&mut corner, step),
            &mut |_| {},
        )
        .unwrap();
        let moves: Vec<(f64, f64)> = corner
            .iter()
            .filter(|s| s["type"] == "move")
            .map(|s| (s["x"].as_f64().unwrap(), s["y"].as_f64().unwrap()))
            .collect();
        assert_eq!(moves, [(100.0, 0.0), (100.0, 100.0)]);
    }

    /// FAILS if a click cannot be held (a long press) or does not press and release at the same place.
    #[test]
    fn a_click_presses_holds_and_releases_in_one_place() {
        let mut sent = Vec::new();
        let mut pauses = Vec::new();
        let said = run_pointer(
            "click",
            Some(&at(40.0, 50.0)),
            None,
            None,
            &DragShape {
                hold: Some(800),
                ..DragShape::default()
            },
            &mut |step| page_says(&mut sent, step),
            &mut |wait| pauses.push(wait),
        )
        .unwrap();
        assert_eq!(said, "ok: clicked at 40,50 held 800 ms");
        let kinds: Vec<&str> = sent
            .iter()
            .map(|step| step["type"].as_str().unwrap())
            .collect();
        assert_eq!(kinds, ["down", "up"]);
        assert_eq!(sent[1], json!({ "type": "up", "x": 40.0, "y": 50.0 }));
        assert_eq!(pauses, [Duration::from_millis(800)]);
    }

    #[test]
    fn a_drag_between_elements_asks_where_each_is_and_names_it_as_a_literal() {
        let mut sent = Vec::new();
        let one = DragShape {
            steps: Some(1),
            ..DragShape::default()
        };
        run_pointer(
            "drag",
            None,
            Some(&on("#ball")),
            Some(&on("#pocket")),
            &one,
            &mut |step| page_says(&mut sent, step),
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(sent[0], json!({ "type": "where", "selector": "#ball" }));
        assert_eq!(sent[1], json!({ "type": "where", "selector": "#pocket" }));
        let named = Spot {
            target: Target {
                role: Some("button".into()),
                name: Some("Go".into()),
                ..Target::default()
            },
            ..Spot::default()
        };
        assert_eq!(
            named.step("down"),
            json!({ "type": "down", "by": { "role": "button", "name": "Go" } })
        );
        let quoted = on("\"),alert(1),(\"").step("down");
        let script = pointer_script(&quoted);
        assert!(
            script.contains(r#""selector":"\"),alert(1),(\"""#),
            "{script}"
        );
        assert!(
            script.contains("d.pointer({") && script.ends_with("catch(e){return null}})()"),
            "{script}"
        );
    }

    #[test]
    fn a_single_step_is_one_call_and_says_where_it_was() {
        let mut sent = Vec::new();
        for action in ["down", "move", "up"] {
            let said = run_pointer(
                action,
                Some(&at(12.4, 30.6)),
                None,
                None,
                &DragShape::default(),
                &mut |step| page_says(&mut sent, step),
                &mut |_| {},
            )
            .unwrap();
            assert_eq!(said, format!("ok: pointer {action} at 12,31"));
        }
        assert_eq!(sent.len(), 3);
        assert_eq!(sent[1], json!({ "type": "move", "x": 12.4, "y": 30.6 }));
    }

    /// FAILS if a button is left down after a move failed, or the failure is not said.
    #[test]
    fn a_failed_move_still_releases_and_says_why() {
        let mut sent = Vec::new();
        let said = run_pointer(
            "drag",
            None,
            Some(&at(1.0, 1.0)),
            Some(&at(9.0, 9.0)),
            &DragShape {
                steps: Some(5),
                ..DragShape::default()
            },
            &mut |step| {
                sent.push(step["type"].as_str().unwrap().to_string());
                let moves = sent.iter().filter(|kind| *kind == "move").count();
                if step["type"] == "move" && moves == 2 {
                    return Ok(serde_json::to_string(
                        &json!({ "error": "That point is outside the page's view." }).to_string(),
                    )
                    .unwrap());
                }
                Ok(serde_json::to_string(&json!({ "x": 1.0, "y": 1.0 }).to_string()).unwrap())
            },
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(said, "That point is outside the page's view.");
        assert_eq!(sent.last().map(String::as_str), Some("up"), "{sent:?}");
    }

    #[test]
    fn several_elements_that_fit_are_listed_not_guessed() {
        let found = json!({ "ambiguous": { "count": 2, "candidates": [
            { "ref": 1, "tag": "b", "text": "Same", "rect": { "x": 0, "y": 0, "width": 5, "height": 5 } },
            { "ref": 2, "tag": "i", "text": "Same", "rect": { "x": 0, "y": 9, "width": 5, "height": 5 } },
        ] } });
        let mut sent = 0;
        let said = run_pointer(
            "down",
            Some(&by_text_spot("Same")),
            None,
            None,
            &DragShape::default(),
            &mut |_| {
                sent += 1;
                Ok(serde_json::to_string(&found.to_string()).unwrap())
            },
            &mut |_| {},
        )
        .unwrap();
        assert!(said.starts_with(AMBIGUOUS), "{said}");
        assert_eq!(sent, 1);
    }

    fn by_text_spot(text: &str) -> Spot {
        Spot {
            target: by_text(text),
            ..Spot::default()
        }
    }

    #[test]
    fn a_pointer_action_is_checked_before_it_is_sent() {
        fn run(
            action: &str,
            at: Option<&Spot>,
            from: Option<&Spot>,
            to: Option<&Spot>,
            shape: DragShape,
        ) -> Result<String, String> {
            run_pointer(
                action,
                at,
                from,
                to,
                &shape,
                &mut |_| panic!("nothing should be sent"),
                &mut |_| {},
            )
        }
        let none = DragShape::default;
        assert!(
            run("down", None, None, None, none()).is_err(),
            "where is needed"
        );
        assert!(
            run("down", Some(&Spot::default()), None, None, none()).is_err(),
            "an element or a point"
        );
        assert!(
            run(
                "down",
                Some(&Spot {
                    x: Some(5.0),
                    ..Spot::default()
                }),
                None,
                None,
                none()
            )
            .is_err(),
            "x without y"
        );
        assert!(run("down", Some(&at(f64::NAN, 1.0)), None, None, none()).is_err());
        assert!(run("down", Some(&at(-1.0, 1.0)), None, None, none()).is_err());
        let both = Spot {
            x: Some(1.0),
            y: Some(1.0),
            ..on("#a")
        };
        assert!(
            run("down", Some(&both), None, None, none()).is_err(),
            "both an element and a point"
        );
        assert!(
            run("drag", None, Some(&at(1.0, 1.0)), None, none()).is_err(),
            "a drag needs an end or a path"
        );
        let steps = |steps| DragShape {
            steps: Some(steps),
            ..none()
        };
        assert!(run(
            "drag",
            None,
            Some(&at(1.0, 1.0)),
            Some(&at(2.0, 2.0)),
            steps(0)
        )
        .is_err());
        assert!(run(
            "drag",
            None,
            Some(&at(1.0, 1.0)),
            Some(&at(2.0, 2.0)),
            steps(61)
        )
        .is_err());
        let to = Some(&at(2.0, 2.0));
        assert!(run(
            "drag",
            None,
            Some(&at(1.0, 1.0)),
            to,
            DragShape {
                hold: Some(5001),
                ..none()
            }
        )
        .is_err());
        assert!(run(
            "drag",
            None,
            Some(&at(1.0, 1.0)),
            to,
            DragShape {
                duration: Some(0),
                ..none()
            }
        )
        .is_err());
        assert!(run(
            "drag",
            None,
            Some(&at(1.0, 1.0)),
            to,
            DragShape {
                duration: Some(5001),
                ..none()
            }
        )
        .is_err());
        let far = vec![Point { x: -1.0, y: 0.0 }];
        assert!(run(
            "drag",
            None,
            Some(&at(1.0, 1.0)),
            to,
            DragShape {
                path: far,
                ..none()
            }
        )
        .is_err());
        let long = vec![Point { x: 1.0, y: 1.0 }; MAX_PATH + 1];
        assert!(run(
            "drag",
            None,
            Some(&at(1.0, 1.0)),
            to,
            DragShape {
                path: long,
                ..none()
            }
        )
        .is_err());
        assert!(
            run(
                "down",
                Some(&at(1.0, 1.0)),
                None,
                None,
                DragShape {
                    hold: Some(10),
                    ..none()
                }
            )
            .is_err(),
            "hold is for a click or a drag"
        );
        assert!(run("fling", Some(&at(1.0, 1.0)), None, None, none()).is_err());
    }

    #[test]
    fn the_pages_answer_to_a_pointer_step_is_read_and_bounded() {
        let said = |value: Value| read_pointer(&serde_json::to_string(&value.to_string()).unwrap());
        assert_eq!(
            said(json!({ "ok": true, "x": 3.5, "y": 4.0 })),
            PointerSaid::At { x: 3.5, y: 4.0 }
        );
        assert_eq!(
            said(json!({ "error": "x".repeat(900) })),
            PointerSaid::Failed("x".repeat(MAX_SHORT_ANSWER))
        );
        assert!(matches!(
            said(json!({ "ok": true })),
            PointerSaid::Failed(_)
        ));
        assert_eq!(
            read_pointer("null"),
            PointerSaid::Failed(SILENT_PAGE.into())
        );
        assert_eq!(
            read_pointer(&serde_json::to_string(&"x".repeat(MAX_READ_BYTES)).unwrap()),
            PointerSaid::Failed(SILENT_PAGE.into())
        );
    }

    #[test]
    fn what_an_agent_types_cannot_become_page_code() {
        let script = command_script("type", &by_selector("#q"), Some("\"),alert(1),(\"")).unwrap();
        assert!(
            script.contains(r##"d.type(null,"#q","\"),alert(1),(\"",null)"##),
            "{script}"
        );
        let click = command_script(
            "click",
            &Target {
                number: Some(3),
                ..Target::default()
            },
            None,
        )
        .unwrap();
        assert!(click.contains("d.click(3,null,null)"));
        assert!(command_script("eval", &Target::default(), None).is_none());
        assert!(command_script(
            "type",
            &Target {
                number: Some(1),
                ..Target::default()
            },
            None
        )
        .is_none());
    }

    /// FAILS if an agent's words reach the page as code: the text, role and name
    /// go in only as JSON literals, in a fixed shape.
    #[test]
    fn text_role_and_name_are_literals_too() {
        let evil = "\"});alert(1);({\"";
        let script = command_script("click", &by_text(evil), None).unwrap();
        assert!(
            script.contains(r##"d.click(null,null,{"text":"\"});alert(1);({\""})"##),
            "{script}"
        );
        let role = Target {
            role: Some("button".into()),
            name: Some("Save".into()),
            ..Target::default()
        };
        assert!(command_script("inspect", &role, None)
            .unwrap()
            .contains(r#"d.inspect(null,null,{"role":"button","name":"Save"})"#));
        let typed = command_script("type", &by_text("Email"), Some("a@b.c")).unwrap();
        assert!(
            typed.contains(r#"d.type(null,null,"a@b.c",{"text":"Email"})"#),
            "{typed}"
        );
    }

    /// FAILS if a field the CLI and the window each check is let through here.
    #[test]
    fn a_target_needs_an_element_and_keeps_to_its_bounds() {
        assert!(by_selector("#save").check(false).is_ok());
        assert!(by_text("Save").check(false).is_ok());
        assert!(Target {
            number: Some(2),
            ..Target::default()
        }
        .check(false)
        .is_ok());
        assert!(Target {
            role: Some("button".into()),
            name: Some("Save".into()),
            ..Target::default()
        }
        .check(false)
        .is_ok());
        for bad in [
            Target::default(),
            by_selector("  "),
            by_text(""),
            by_text(&"x".repeat(301)),
            by_selector(&"x".repeat(1001)),
            // A role has no meaning without the name, and a name none without the role.
            Target {
                role: Some("button".into()),
                ..Target::default()
            },
            Target {
                name: Some("Save".into()),
                ..Target::default()
            },
            Target {
                role: Some("b".repeat(41)),
                name: Some("Save".into()),
                ..Target::default()
            },
        ] {
            assert!(bad.check(false).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_rect_is_for_pictures_and_stands_alone() {
        let rect = |x: f64, y: f64, width: f64, height: f64| Target {
            rect: Some(Rect {
                x,
                y,
                width,
                height,
            }),
            ..Target::default()
        };
        assert!(rect(0.0, 10.0, 200.0, 100.0).check(true).is_ok());
        assert!(
            rect(0.0, 10.0, 200.0, 100.0).check(false).is_err(),
            "a click has no use for one"
        );
        for bad in [
            rect(0.0, 0.0, 0.0, 10.0),
            rect(0.0, 0.0, 10.0, -1.0),
            rect(-1.0, 0.0, 5.0, 5.0),
            rect(f64::NAN, 0.0, 5.0, 5.0),
            rect(0.0, f64::INFINITY, 5.0, 5.0),
        ] {
            assert!(bad.check(true).is_err(), "{bad:?}");
        }
        let both = Target {
            rect: Some(Rect {
                x: 0.0,
                y: 0.0,
                width: 5.0,
                height: 5.0,
            }),
            selector: Some("#a".into()),
            ..Target::default()
        };
        assert!(both.check(true).is_err());
    }

    #[test]
    fn a_target_comes_from_the_windows_camel_case_fields() {
        let target: Target = serde_json::from_value(
            json!({ "ref": 3, "selector": null, "text": "Save", "rect": null }),
        )
        .unwrap();
        assert_eq!(
            target,
            Target {
                number: Some(3),
                text: Some("Save".into()),
                ..Target::default()
            }
        );
    }

    #[test]
    fn a_short_answer_is_the_scripts_own_words_only() {
        assert_eq!(short_answer("\"ok\""), "ok");
        assert_eq!(
            short_answer(&serde_json::to_string(&"z".repeat(1000)).unwrap()).len(),
            MAX_SHORT_ANSWER
        );
        assert!(short_answer("null").contains("did not answer"));
        assert!(short_answer("{\"a\":1}").contains("did not answer"));
    }

    /// FAILS if the candidates are cut to nothing like the 200 characters of "ok", or
    /// are not bounded again (the page wrote them), or a click guesses.
    #[test]
    fn several_matches_come_back_as_candidates_bounded() {
        let candidates: Vec<Value> = (1..=12)
            .map(|n| json!({ "ref": n, "tag": "button", "text": "t".repeat(200), "rect": { "x": 1, "y": 2, "width": 3, "height": 4 } }))
            .collect();
        let said = format!(
            "{AMBIGUOUS}{}",
            json!({ "count": 12, "candidates": candidates })
        );
        let answer = short_answer(&serde_json::to_string(&said).unwrap());
        let listed: Ambiguity =
            serde_json::from_str(answer.strip_prefix(AMBIGUOUS).unwrap()).unwrap();
        assert_eq!(listed.count, 12);
        assert_eq!(listed.candidates.len(), MAX_CANDIDATES);
        assert_eq!(listed.candidates[0].text.chars().count(), 81);
        assert_eq!(listed.candidates[7].number, 8);
        assert!(
            short_answer(&serde_json::to_string(&format!("{AMBIGUOUS}nonsense")).unwrap())
                .contains("More than one")
        );
    }

    #[test]
    fn a_pick_is_a_pick_or_the_candidates_and_nothing_else() {
        let pick = json!({
            "url": "http://localhost:5173/", "title": "App", "viewport": { "width": 390, "height": 844 },
            "element": { "tag": "button", "selector": "#save", "text": "Save" },
        })
        .to_string();
        let eval = serde_json::to_string(&pick).unwrap();
        assert!(matches!(read_pick_answer(&eval), Some(PickAnswer::Pick(_))));
        let several = json!({ "ambiguous": { "count": 2, "candidates": [
            { "ref": 1, "tag": "b", "text": "Same", "rect": { "x": 0, "y": 0, "width": 5, "height": 5 } },
            { "ref": 2, "tag": "i", "text": "Same", "rect": { "x": 0, "y": 9, "width": 5, "height": 5 } },
        ] } })
        .to_string();
        match read_pick_answer(&serde_json::to_string(&several).unwrap()) {
            Some(PickAnswer::Ambiguous { ambiguous }) => assert_eq!(ambiguous.candidates.len(), 2),
            other => panic!("{other:?}"),
        }
        assert!(read_pick_answer("null").is_none());
        assert!(read_pick_answer("\"{}\"").is_none());
    }
}
