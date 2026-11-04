//! What a Watchman Browser page looks like, for the agent (the owner, 2026-11-04:
//! so an agent checks a page here, phone, iPad and desktop, without opening
//! Playwright). `browser.snapshot` and the snapshot each `browser.open`, `click`,
//! `type` and `read` comes back with (`agentTools.ts`) both end here.
//!
//! On Windows it speaks the page's own DevTools protocol through WebView2, the
//! commands Playwright itself uses: `Emulation.setDeviceMetricsOverride` lays the
//! page out as a device without reopening it, and `Page.captureScreenshot` draws
//! it. Only fixed commands are sent; nothing an agent passes reaches them but a
//! view from the fixed list and a yes or no for the whole page.
//!
//! The picture is written to this app's cache folder, one file per tab and view,
//! replaced each time and removed with the tab (`tabs::browser_tab_close`), and
//! never sent anywhere. The answer is its path.
//!
//! macOS (WKWebView takeSnapshot) and Linux (WebKitGTK get_snapshot) have no
//! DevTools protocol to speak and need their own code: there the call says so
//! plainly and the agent still has `browser.read`.

use std::path::PathBuf;
use std::time::{Duration, Instant};

use base64::Engine;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Webview};

use super::tabs::{self, DeviceView};

/// How long the page has to answer one command.
#[cfg(windows)]
const ANSWER: Duration = Duration::from_secs(10);
/// How long a page gets to finish loading before it is drawn as it is.
const READY_WAIT: Duration = Duration::from_secs(6);
const READY_POLL: Duration = Duration::from_millis(200);
/// Time for the page to lay itself out again at a new size.
const SETTLE: Duration = Duration::from_millis(500);
/// The desktop view's size. A tab's own "desktop" is whatever size its box is,
/// which says nothing about a desktop layout when the window is narrow.
const DESKTOP_SIZE: (f64, f64) = (1280.0, 800.0);
/// The tallest whole-page picture: browsers can't draw a bigger one.
const MAX_FULL_HEIGHT: f64 = 16_000.0;

const NO_PAGE: &str = "No Watchman Browser page is open. Open one with browser.open first.";
const CACHE_FOLDER: &str = "browser-snapshots";

/// One picture of the page.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shot {
    /// "phone", "ipad", "ipad-landscape", "desktop", or "current": as it is on screen.
    view: String,
    path: String,
    width: u32,
    height: u32,
}

/// The view's name, as its file and in the answer.
fn view_name(view: DeviceView) -> &'static str {
    match view {
        DeviceView::Desktop => "desktop",
        DeviceView::Phone => "phone",
        DeviceView::Ipad => "ipad",
        DeviceView::IpadLandscape => "ipad-landscape",
    }
}

/// `Emulation.setDeviceMetricsOverride`'s parameters for `view`.
pub fn metrics_for(view: DeviceView) -> Value {
    let (width, height) = view.size().unwrap_or(DESKTOP_SIZE);
    json!({
        "width": width,
        "height": height,
        "deviceScaleFactor": 1,
        "mobile": view != DeviceView::Desktop,
    })
}

/// `Page.captureScreenshot`'s parameters: the viewport, or all of a page
/// `content` (width, height) big.
pub fn capture_params(content: Option<(f64, f64)>) -> Value {
    match content {
        None => json!({ "format": "png" }),
        Some((width, height)) => json!({
            "format": "png",
            "captureBeyondViewport": true,
            "clip": { "x": 0, "y": 0, "width": width, "height": height.min(MAX_FULL_HEIGHT), "scale": 1 },
        }),
    }
}

/// The page's whole size, from `Page.getLayoutMetrics`.
pub fn content_size(answer: &str) -> Option<(f64, f64)> {
    let metrics: Value = serde_json::from_str(answer).ok()?;
    let size = metrics.get("cssContentSize")?;
    let width = size.get("width")?.as_f64()?;
    let height = size.get("height")?.as_f64()?;
    (width > 0.0 && height > 0.0).then_some((width, height))
}

/// The picture out of `Page.captureScreenshot`'s answer; only a real PNG counts.
pub fn picture_of(answer: &str) -> Option<Vec<u8>> {
    let answer: Value = serde_json::from_str(answer).ok()?;
    let data = answer.get("data")?.as_str()?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(data).ok()?;
    png_size(&bytes).map(|_| bytes)
}

/// A PNG's width and height, from its header.
pub fn png_size(bytes: &[u8]) -> Option<(u32, u32)> {
    const SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
    if bytes.len() < 24 || !bytes.starts_with(SIGNATURE) || &bytes[12..16] != b"IHDR" {
        return None;
    }
    let width = u32::from_be_bytes(bytes[16..20].try_into().ok()?);
    let height = u32::from_be_bytes(bytes[20..24].try_into().ok()?);
    Some((width, height))
}

/// Whether `Runtime.evaluate` of `document.readyState` says the page has loaded.
pub fn page_is_ready(answer: &str) -> bool {
    serde_json::from_str::<Value>(answer)
        .ok()
        .and_then(|value| value.pointer("/result/value").and_then(Value::as_str).map(|state| state == "complete"))
        .unwrap_or(false)
}

/// Sends one DevTools command to the page and waits for its answer, as JSON.
#[cfg(windows)]
fn command(page: &Webview, method: &'static str, params: &Value) -> Result<String, String> {
    use std::sync::mpsc;
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use webview2_windows_core::{HSTRING, PCWSTR};

    let params = params.to_string();
    let (send, answer) = mpsc::channel::<Result<String, String>>();
    let failed = send.clone();
    page.with_webview(move |platform| {
        let name = HSTRING::from(method);
        let params = HSTRING::from(params);
        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, json| {
            let _ = send.send(result.map(|_| json).map_err(|error| error.to_string()));
            Ok(())
        }));
        // SAFETY: on the webview's own thread, where `with_webview` runs this; the
        // strings live until the call returns, and WebView2 copies them.
        let sent = unsafe {
            platform.controller().CoreWebView2().and_then(|core| {
                core.CallDevToolsProtocolMethod(PCWSTR(name.as_ptr()), PCWSTR(params.as_ptr()), &handler)
            })
        };
        if let Err(error) = sent {
            let _ = failed.send(Err(error.to_string()));
        }
    })
    .map_err(|error| error.to_string())?;
    answer
        .recv_timeout(ANSWER)
        .map_err(|_| "The page did not draw in time; it may be hidden behind another tab.".to_string())?
}

#[cfg(not(windows))]
fn command(_page: &Webview, _method: &'static str, _params: &Value) -> Result<String, String> {
    Err("Pictures of a page aren't available on this system yet; use browser.read for its text and controls.".into())
}

/// Waits for the page to finish loading, up to `READY_WAIT`; it is then drawn as it is.
fn wait_until_loaded(page: &Webview) -> Result<(), String> {
    let asked = Instant::now();
    let question = json!({ "expression": "document.readyState", "returnByValue": true });
    loop {
        if page_is_ready(&command(page, "Runtime.evaluate", &question)?) || asked.elapsed() >= READY_WAIT {
            return Ok(());
        }
        std::thread::sleep(READY_POLL);
    }
}

/// Takes one picture of the page as it is laid out now and writes it to `path`.
fn draw(page: &Webview, full: bool, path: PathBuf, view: &str) -> Result<Shot, String> {
    let content = if full {
        content_size(&command(page, "Page.getLayoutMetrics", &json!({}))?)
    } else {
        None
    };
    let answer = command(page, "Page.captureScreenshot", &capture_params(content))?;
    let bytes = picture_of(&answer).ok_or("The page gave no picture.")?;
    let (width, height) = png_size(&bytes).ok_or("The page gave no picture.")?;
    std::fs::write(&path, &bytes).map_err(|error| format!("Could not save the picture: {error}"))?;
    Ok(Shot { view: view.to_string(), path: path.to_string_lossy().into_owned(), width, height })
}

/// Lays the page out as `view`, draws it, and always puts the page back.
fn draw_as(page: &Webview, view: DeviceView, full: bool, path: PathBuf) -> Result<Shot, String> {
    command(page, "Emulation.setDeviceMetricsOverride", &metrics_for(view))?;
    let agent = view.user_agent();
    if let Some(agent) = agent {
        let _ = command(page, "Emulation.setUserAgentOverride", &json!({ "userAgent": agent }));
    }
    std::thread::sleep(SETTLE);
    let shot = draw(page, full, path, view_name(view));
    if agent.is_some() {
        let _ = command(page, "Emulation.setUserAgentOverride", &json!({ "userAgent": "" }));
    }
    let _ = command(page, "Emulation.clearDeviceMetricsOverride", &json!({}));
    shot
}

/// This tab's folder of pictures.
fn folder_of(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    if !tabs::valid_id(id) {
        return Err(NO_PAGE.to_string());
    }
    let cache = app.path().app_cache_dir().map_err(|error| error.to_string())?;
    Ok(cache.join(CACHE_FOLDER).join(id))
}

/// Takes tab `id`'s pictures of `views`, or of the page as it is on screen with none.
fn take(app: &AppHandle, id: &str, views: &[DeviceView], full: bool) -> Result<Vec<Shot>, String> {
    let page = tabs::page(app, id).ok_or(NO_PAGE)?;
    wait_until_loaded(&page)?;
    let folder = folder_of(app, id)?;
    std::fs::create_dir_all(&folder).map_err(|error| format!("Could not save the picture: {error}"))?;
    if views.is_empty() {
        return Ok(vec![draw(&page, full, folder.join("current.png"), "current")?]);
    }
    views
        .iter()
        .map(|view| draw_as(&page, *view, full, folder.join(format!("{}.png", view_name(*view)))))
        .collect()
}

/// Removes a closed tab's pictures. Called by `tabs::browser_tab_close`.
pub(super) fn forget(app: &AppHandle, id: &str) {
    if let Ok(folder) = folder_of(app, id) {
        let _ = std::fs::remove_dir_all(folder);
    }
}

/// `browser.snapshot`: pictures of tab `id`, one per view in `views`, or as it is
/// on screen with none; `full` draws the whole page rather than what fits.
#[tauri::command]
pub async fn browser_agent_snapshot(
    app: AppHandle,
    id: String,
    views: Vec<DeviceView>,
    full: bool,
) -> Result<Vec<Shot>, String> {
    tauri::async_runtime::spawn_blocking(move || take(&app, &id, &views, full))
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A real PNG's first bytes for a `width` by `height` picture.
    fn png(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        bytes.extend_from_slice(&width.to_be_bytes());
        bytes.extend_from_slice(&height.to_be_bytes());
        bytes
    }

    #[test]
    fn each_view_is_laid_out_at_its_own_size() {
        assert_eq!(metrics_for(DeviceView::Phone)["width"], 390.0);
        assert_eq!(metrics_for(DeviceView::Phone)["height"], 844.0);
        assert_eq!(metrics_for(DeviceView::Phone)["mobile"], true);
        assert_eq!(metrics_for(DeviceView::Ipad)["width"], 820.0);
        assert_eq!(metrics_for(DeviceView::IpadLandscape)["width"], 1180.0);
        assert_eq!(metrics_for(DeviceView::Desktop)["width"], 1280.0);
        assert_eq!(metrics_for(DeviceView::Desktop)["mobile"], false);
    }

    #[test]
    fn a_whole_page_is_clipped_to_its_size_and_no_taller_than_a_browser_can_draw() {
        assert!(capture_params(None).get("clip").is_none());
        let page = capture_params(Some((1280.0, 3000.0)));
        assert_eq!(page["clip"]["height"], 3000.0);
        assert_eq!(page["captureBeyondViewport"], true);
        assert_eq!(capture_params(Some((1280.0, 90_000.0)))["clip"]["height"], MAX_FULL_HEIGHT);
    }

    #[test]
    fn reads_the_pages_size() {
        let answer = json!({ "cssContentSize": { "width": 390, "height": 2100 } }).to_string();
        assert_eq!(content_size(&answer), Some((390.0, 2100.0)));
        assert_eq!(content_size("{}"), None);
        assert_eq!(content_size("not json"), None);
    }

    #[test]
    fn only_a_real_png_counts_as_a_picture() {
        let data = base64::engine::general_purpose::STANDARD.encode(png(390, 844));
        let good = json!({ "data": data }).to_string();
        assert_eq!(png_size(&picture_of(&good).unwrap()), Some((390, 844)));

        let html = base64::engine::general_purpose::STANDARD.encode(b"<html>not a picture</html>");
        assert!(picture_of(&json!({ "data": html }).to_string()).is_none());
        assert!(picture_of(&json!({ "data": "%%%" }).to_string()).is_none());
        assert!(picture_of("{}").is_none());
    }

    #[test]
    fn a_short_or_strange_file_has_no_size() {
        assert_eq!(png_size(b"\x89PNG"), None);
        assert_eq!(png_size(&[0u8; 40]), None);
    }

    #[test]
    fn a_page_is_ready_only_when_it_says_it_has_loaded() {
        let answer = |state: &str| json!({ "result": { "type": "string", "value": state } }).to_string();
        assert!(page_is_ready(&answer("complete")));
        assert!(!page_is_ready(&answer("loading")));
        assert!(!page_is_ready(&answer("interactive")));
        assert!(!page_is_ready("{}"));
    }

    #[test]
    fn a_views_file_has_a_fixed_name() {
        for view in [DeviceView::Phone, DeviceView::Ipad, DeviceView::IpadLandscape, DeviceView::Desktop] {
            assert!(view_name(view).chars().all(|c| c.is_ascii_lowercase() || c == '-'));
        }
    }
}
