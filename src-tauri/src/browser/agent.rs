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
        self.number.is_some() || present(&self.selector) || present(&self.text) || (present(&self.role) && present(&self.name))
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
        let selector = literal(self.selector.as_deref().filter(|_| present(&self.selector)).map_or(Value::Null, Value::from));
        let mut by = Vec::new();
        for (key, value) in [("text", &self.text), ("role", &self.role), ("name", &self.name)] {
            if present(value) {
                by.push(format!("\"{key}\":{}", literal(Value::from(value.as_deref().unwrap_or_default()))));
            }
        }
        let by = if by.is_empty() { "null".to_string() } else { format!("{{{}}}", by.join(",")) };
        (number, selector, by)
    }

    /// The target as an agent may give it. `rect` only where a picture takes one.
    pub fn check(&self, allow_rect: bool) -> Result<(), String> {
        let bounded = |value: &Option<String>, name: &str, max: usize| match value {
            Some(text) if text.trim().is_empty() || text.chars().count() > max => {
                Err(format!("{name} must be a non-empty string under {max} characters"))
            }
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
            if sizes.iter().any(|value| !value.is_finite()) || rect.width <= 0.0 || rect.height <= 0.0 || rect.x < 0.0 || rect.y < 0.0 {
                return Err("rect needs x and y of zero or more, and a width and height above zero".into());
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
    format!("{AMBIGUOUS}{}", serde_json::to_string(found).unwrap_or_default())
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
pub(crate) fn ask_within(app: &AppHandle, id: &str, script: &str, wait: Duration) -> Result<String, String> {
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
                .map_or_else(|| "More than one element fits; say which.".to_string(), |found| ambiguous_error(&found)),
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
    Pick(DesignCapture),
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
    read_pick(eval_result).map(PickAnswer::Pick)
}

/// `browser.pick`: what the element picker gives for a pick, for one element
/// named by a [`Target`].
#[tauri::command]
pub async fn browser_agent_pick(app: AppHandle, id: String, target: Target) -> Result<PickAnswer, String> {
    target.check(false)?;
    let script = command_script("inspect", &target, None).ok_or("Not a browser action.")?;
    let json = tauri::async_runtime::spawn_blocking(move || ask(&app, &id, &script))
        .await
        .map_err(|e| e.to_string())??;
    read_pick_answer(&json).ok_or_else(|| "No such element; read the page again.".to_string())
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
    let script = command_script(&action, &target, text.as_deref()).ok_or("browser.type needs the text to type.")?;
    // In the tab's turn: a click must not land on a page laid out as a device
    // for another picture, or on one a view change is replacing.
    let json = tauri::async_runtime::spawn_blocking(move || {
        let _turn = tabs::turns().enter(&id, ACT_TURN_WAIT).ok_or(BUSY)?;
        ask(&app, &id, &script)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(short_answer(&json))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn by_selector(selector: &str) -> Target {
        Target { selector: Some(selector.to_string()), ..Target::default() }
    }

    fn by_text(text: &str) -> Target {
        Target { text: Some(text.to_string()), ..Target::default() }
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

    #[test]
    fn what_an_agent_types_cannot_become_page_code() {
        let script = command_script("type", &by_selector("#q"), Some("\"),alert(1),(\"")).unwrap();
        assert!(script.contains(r##"d.type(null,"#q","\"),alert(1),(\"",null)"##), "{script}");
        let click = command_script("click", &Target { number: Some(3), ..Target::default() }, None).unwrap();
        assert!(click.contains("d.click(3,null,null)"));
        assert!(command_script("eval", &Target::default(), None).is_none());
        assert!(command_script("type", &Target { number: Some(1), ..Target::default() }, None).is_none());
    }

    /// FAILS if an agent's words reach the page as code: the text, role and name
    /// go in only as JSON literals, in a fixed shape.
    #[test]
    fn text_role_and_name_are_literals_too() {
        let evil = "\"});alert(1);({\"";
        let script = command_script("click", &by_text(evil), None).unwrap();
        assert!(script.contains(r##"d.click(null,null,{"text":"\"});alert(1);({\""})"##), "{script}");
        let role = Target { role: Some("button".into()), name: Some("Save".into()), ..Target::default() };
        assert!(command_script("inspect", &role, None).unwrap().contains(r#"d.inspect(null,null,{"role":"button","name":"Save"})"#));
        let typed = command_script("type", &by_text("Email"), Some("a@b.c")).unwrap();
        assert!(typed.contains(r#"d.type(null,null,"a@b.c",{"text":"Email"})"#), "{typed}");
    }

    /// FAILS if a field the CLI and the window each check is let through here.
    #[test]
    fn a_target_needs_an_element_and_keeps_to_its_bounds() {
        assert!(by_selector("#save").check(false).is_ok());
        assert!(by_text("Save").check(false).is_ok());
        assert!(Target { number: Some(2), ..Target::default() }.check(false).is_ok());
        assert!(Target { role: Some("button".into()), name: Some("Save".into()), ..Target::default() }.check(false).is_ok());
        for bad in [
            Target::default(),
            by_selector("  "),
            by_text(""),
            by_text(&"x".repeat(301)),
            by_selector(&"x".repeat(1001)),
            // A role has no meaning without the name, and a name none without the role.
            Target { role: Some("button".into()), ..Target::default() },
            Target { name: Some("Save".into()), ..Target::default() },
            Target { role: Some("b".repeat(41)), name: Some("Save".into()), ..Target::default() },
        ] {
            assert!(bad.check(false).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_rect_is_for_pictures_and_stands_alone() {
        let rect = |x: f64, y: f64, width: f64, height: f64| Target { rect: Some(Rect { x, y, width, height }), ..Target::default() };
        assert!(rect(0.0, 10.0, 200.0, 100.0).check(true).is_ok());
        assert!(rect(0.0, 10.0, 200.0, 100.0).check(false).is_err(), "a click has no use for one");
        for bad in [rect(0.0, 0.0, 0.0, 10.0), rect(0.0, 0.0, 10.0, -1.0), rect(-1.0, 0.0, 5.0, 5.0), rect(f64::NAN, 0.0, 5.0, 5.0), rect(0.0, f64::INFINITY, 5.0, 5.0)] {
            assert!(bad.check(true).is_err(), "{bad:?}");
        }
        let both = Target { rect: Some(Rect { x: 0.0, y: 0.0, width: 5.0, height: 5.0 }), selector: Some("#a".into()), ..Target::default() };
        assert!(both.check(true).is_err());
    }

    #[test]
    fn a_target_comes_from_the_windows_camel_case_fields() {
        let target: Target = serde_json::from_value(json!({ "ref": 3, "selector": null, "text": "Save", "rect": null })).unwrap();
        assert_eq!(target, Target { number: Some(3), text: Some("Save".into()), ..Target::default() });
    }

    #[test]
    fn a_short_answer_is_the_scripts_own_words_only() {
        assert_eq!(short_answer("\"ok\""), "ok");
        assert_eq!(short_answer(&serde_json::to_string(&"z".repeat(1000)).unwrap()).len(), MAX_SHORT_ANSWER);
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
        let said = format!("{AMBIGUOUS}{}", json!({ "count": 12, "candidates": candidates }));
        let answer = short_answer(&serde_json::to_string(&said).unwrap());
        let listed: Ambiguity = serde_json::from_str(answer.strip_prefix(AMBIGUOUS).unwrap()).unwrap();
        assert_eq!(listed.count, 12);
        assert_eq!(listed.candidates.len(), MAX_CANDIDATES);
        assert_eq!(listed.candidates[0].text.chars().count(), 81);
        assert_eq!(listed.candidates[7].number, 8);
        assert!(short_answer(&serde_json::to_string(&format!("{AMBIGUOUS}nonsense")).unwrap()).contains("More than one"));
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
