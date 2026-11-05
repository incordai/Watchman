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
//! Only a page Watchman opened is driven: tab `id`'s (`tabs::page`), or on
//! Linux the browser window. With none open the answer says so plainly.
//!
//! Pictures of the page, in each device view, are `super::snapshot`'s.

use std::sync::mpsc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use super::{clip, read_pick, tabs, DesignCapture};

/// How long a page has to answer.
pub(crate) const ANSWER: Duration = Duration::from_secs(3);
/// How long a click or type waits for a picture of the same tab to finish.
pub(crate) const ACT_TURN_WAIT: Duration = Duration::from_secs(8);
const BUSY: &str = "A picture of this page is being taken; try again shortly.";
/// A read is the page's text (20,000 characters) and 300 controls; anything
/// much bigger is not one.
const MAX_READ_BYTES: usize = 512 * 1024;
const NO_PAGE: &str = "No Watchman Browser page is open. Open one with browser.open first.";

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
pub fn command_script(
    action: &str,
    number: Option<u32>,
    selector: Option<&str>,
    text: Option<&str>,
) -> Option<String> {
    let literal = |value: serde_json::Value| value.to_string();
    let number = literal(number.map_or(serde_json::Value::Null, |n| n.into()));
    let selector = literal(selector.map_or(serde_json::Value::Null, |s| s.into()));
    let call = match action {
        "read" => "d.read()".to_string(),
        "inspect" => format!("d.inspect({number},{selector})"),
        "click" => format!("d.click({number},{selector})"),
        "type" => format!("d.type({number},{selector},{})", literal(text?.into())),
        _ => return None,
    };
    Some(format!(
        "(function(){{try{{var d=window.__watchmanDesign;return d?{call}:null}}catch(e){{return null}}}})()"
    ))
}

/// Runs `script` in tab `id`'s page and waits for its answer, as JSON.
fn ask(app: &AppHandle, id: &str, script: &str) -> Result<String, String> {
    let page = tabs::page(app, id).ok_or(NO_PAGE)?;
    let (send, answer) = mpsc::channel();
    page.eval_with_callback(script, move |json| {
        let _ = send.send(json);
    })
    .map_err(|e| e.to_string())?;
    answer
        .recv_timeout(ANSWER)
        .map_err(|_| "The page did not answer; it may still be loading.".to_string())
}

/// A short answer from click or type: "ok", or the script's own reason.
fn short_answer(json: &str) -> String {
    match serde_json::from_str::<Option<String>>(json) {
        Ok(Some(text)) => text.chars().take(200).collect(),
        _ => "The page did not answer; it may still be loading.".to_string(),
    }
}

/// `browser.read`: the page's address, title, text and numbered controls.
#[tauri::command]
pub async fn browser_agent_read(app: AppHandle, id: String) -> Result<PageRead, String> {
    let script = command_script("read", None, None, None).ok_or("Not a browser action.")?;
    let json = tauri::async_runtime::spawn_blocking(move || ask(&app, &id, &script))
        .await
        .map_err(|e| e.to_string())??;
    read_page(&json).ok_or_else(|| "The page did not answer; it may still be loading.".to_string())
}

/// `browser.pick`: what the owner's element picker gives for a pick, for one
/// element by its number from the last read or a CSS selector. Bounded as a real
/// pick is (`super::read_pick`), and only ever page data.
#[tauri::command]
pub async fn browser_agent_pick(
    app: AppHandle,
    id: String,
    number: Option<u32>,
    selector: Option<String>,
) -> Result<DesignCapture, String> {
    if number.is_none() && selector.as_deref().is_none_or(str::is_empty) {
        return Err("Give the element's ref (from browser.read) or a selector.".into());
    }
    let script = command_script("inspect", number, selector.as_deref(), None).ok_or("Not a browser action.")?;
    let json = tauri::async_runtime::spawn_blocking(move || ask(&app, &id, &script))
        .await
        .map_err(|e| e.to_string())??;
    read_pick(&json).ok_or_else(|| "No such element; read the page again.".to_string())
}

/// `browser.click` and `browser.type`: one control, by its number from the
/// last read or a CSS selector.
#[tauri::command]
pub async fn browser_agent_act(
    app: AppHandle,
    id: String,
    action: String,
    number: Option<u32>,
    selector: Option<String>,
    text: Option<String>,
) -> Result<String, String> {
    if number.is_none() && selector.as_deref().is_none_or(str::is_empty) {
        return Err("Give the element's ref (from browser.read) or a selector.".into());
    }
    if action != "click" && action != "type" {
        return Err("Not a browser action.".into());
    }
    let script = command_script(&action, number, selector.as_deref(), text.as_deref())
        .ok_or("browser.type needs the text to type.")?;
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
        let script = command_script("type", None, Some("#q"), Some("\"),alert(1),(\"")).unwrap();
        assert!(
            script.contains(r##"d.type(null,"#q","\"),alert(1),(\"")"##),
            "{script}"
        );
        let click = command_script("click", Some(3), None, None).unwrap();
        assert!(click.contains("d.click(3,null)"));
        assert!(command_script("eval", None, None, None).is_none());
        assert!(command_script("type", Some(1), None, None).is_none());
    }

    #[test]
    fn a_short_answer_is_the_scripts_own_words_only() {
        assert_eq!(short_answer("\"ok\""), "ok");
        assert_eq!(
            short_answer(&serde_json::to_string(&"z".repeat(1000)).unwrap()).len(),
            200
        );
        assert!(short_answer("null").contains("did not answer"));
        assert!(short_answer("{\"a\":1}").contains("did not answer"));
    }
}
