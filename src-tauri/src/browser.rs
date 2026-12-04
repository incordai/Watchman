// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Watchman Browser: a window for the user's dev server or any web page, with
//! design mode — pick an element and its HTML, styles and React component go
//! into the chat composer of the Watchman window that opened the browser.
//!
//! The page is untrusted. It never gets IPC (no capability lists a remote URL),
//! loads with its own storage apart from the app's, and may only navigate to
//! http(s) — never to Watchman's own `*.localhost` hosts. Design mode's script
//! (`browser/design.js`) is injected before the page's own scripts; Rust reads a
//! pick back by evaluating it, and clamps every field again here, since the
//! page could have tampered with the result.
//!
//! On Windows and macOS the browser is a tab of a Watchman window, its page a
//! child webview (`browser/tabs.rs`); on Linux, where a webview can't sit
//! inside a tab, it is this module's separate window, driven by the same tab.
//!
//! Every page opens on Watchman's own blank page, then goes to the address.
//! Tauri serves its `asset` protocol (the app-data files `convertFileSrc` reads)
//! to every webview, with `Access-Control-Allow-Origin` set to the origin of
//! the window's *first* URL (tauri 2.11 `manager/webview.rs`, `window_origin`).
//! Opened straight on a site, that site could read those files; opened on the
//! app's own origin, which no web page has, none can.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

pub(crate) const LABEL: &str = "browser";
const TITLE: &str = "Watchman Browser";
/// Watchman's blank page (`public/browser-start.html`), the window's first URL.
const START_PAGE: &str = "browser-start.html";
/// Keeps the browser's cookies and storage apart from the app's on macOS,
/// where WebKit ignores `data_directory` (macOS 14+).
const MACOS_DATA_STORE: [u8; 16] = *b"watchman-browser";
/// Tauri's own hosts on Windows and Android; elsewhere they're custom schemes,
/// which the http(s) rule already refuses.
const TAURI_HOSTS: [&str; 3] = ["tauri.localhost", "asset.localhost", "ipc.localhost"];
const DESIGN_SCRIPT: &str = include_str!("browser/design.js");
pub const CAPTURE_EVENT: &str = "browser-design-capture";
pub(crate) const SCREENSHOT_SHORTCUT_EVENT: &str = "browser-screenshot-shortcut";
/// How often an open browser is asked for a pick. One small eval; a pick shows
/// up in the composer within this long of the click.
const POLL: Duration = Duration::from_millis(300);
/// `take()` returns its pick already as a JSON string, so what comes back here
/// is always a string or null: a page can't hand the webview's serializer
/// something it can't encode (NaN crashes WebKit's).
const TAKE_SCRIPT: &str =
    "(function(){try{var d=window.__watchmanDesign;return d?(d.take()||(d.takeScreenshotRequest()?'screenshot':null)):null}catch(e){return null}})()";
/// A pick is a few KB; anything much bigger is not one.
const MAX_PICK_BYTES: usize = 256 * 1024;

/// The smallest browser window: a phone's width fits.
const MIN_WINDOW: (f64, f64) = (360.0, 360.0);
/// Sent to a Watchman window to open an address as a browser tab
/// (`App.tsx` listens; `browser_open` sends it on Windows and macOS).
pub const OPEN_TAB_EVENT: &str = "browser-open-tab";
/// How long the agent's `browser.open` waits to hear which tab its page opened
/// in. `browserTabs.ts` OPEN_TAB_KNOWN_MS is the same, and waits it; here it
/// counts towards `control.rs` reply_timeout (`control_cli.rs`'s test of it).
#[cfg(test)]
pub(crate) const OPEN_TAB_KNOWN_WAIT: Duration = Duration::from_secs(3);

/// Whether the pick poller (`ensure_poller`) is running.
static POLLING: AtomicBool = AtomicBool::new(false);
/// The Watchman window that opened the browser window; its composer gets the
/// window's picks. A tab's picks go to its own window (`tabs::owner_of`).
static TARGET: Mutex<Option<String>> = Mutex::new(None);
/// The browser window's device view (Linux, where tabs drive the window) and
/// its size before a device view resized it, put back for Desktop.
static WINDOW_VIEW: Mutex<(DeviceView, Option<(f64, f64)>)> =
    Mutex::new((DeviceView::Desktop, None));

/// The security settings every Watchman Browser page is built with, the window
/// (`open_window`) and each tab (`tabs::build`): storage apart from the app's,
/// http(s) navigation only, and a popup opened in the same page or refused
/// (a bare `window.open()`, about:blank, is never loaded over the page).
macro_rules! hardened {
    ($builder:expr, $dir:expr, $app:expr, $label:expr) => {{
        hardened!($builder, $dir, MACOS_DATA_STORE, $app, $label)
    }};
    ($builder:expr, $dir:expr, $store_id:expr, $app:expr, $label:expr) => {{
        let popup_app: AppHandle = $app.clone();
        let popup_label: String = $label.to_string();
        $builder
            .data_directory($dir)
            .data_store_identifier($store_id)
            .on_navigation(allowed_navigation)
            .on_new_window(move |url, _| {
                if web_page(&url) {
                    let app = popup_app.clone();
                    let label = popup_label.clone();
                    std::thread::spawn(move || {
                        if let Some(webview) = app.get_webview(&label) {
                            let _ = webview.navigate(url);
                        }
                    });
                }
                tauri::webview::NewWindowResponse::Deny
            })
    }};
}

// Their commands are registered by path in `lib.rs` (`browser::tabs::…`):
// a re-export would leave tauri's generated command items behind.
mod address;
pub mod agent;
pub mod auto;
pub mod devices;
pub mod look;
#[cfg(target_os = "macos")]
pub mod notices;
pub mod page_tools;
mod sheet;
pub mod site_rules;
pub mod snapshot;
pub mod tabs;
pub mod tooltip;
mod turns;
use tabs::DeviceView;

/// `localhost:5173` and other host:port go to http, anything scheme-less else
/// to https. Only http(s) is ever opened.
pub fn normalize_url(input: &str) -> Result<Url, String> {
    let text = input.trim();
    if text.is_empty() {
        return Err("Enter an address to open.".into());
    }
    let lower = text.to_ascii_lowercase();
    let candidate = if lower.starts_with("http://") || lower.starts_with("https://") {
        text.to_string()
    } else if looks_local(&lower) || host_with_port(&lower) {
        format!("http://{text}")
    } else if has_scheme(&lower) && port_of(&lower).is_none() {
        return Err("Only http and https pages open in the browser.".into());
    } else {
        format!("https://{text}")
    };
    let url = Url::parse(&candidate).map_err(|e| format!("{text} is not an address: {e}"))?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err("Only http and https pages open in the browser.".into());
    }
    // `allowed_navigation` would stop the load anyway; refusing here lets the
    // caller (a link in an agent's reply, `openLink.ts`) know it didn't open.
    if tauri_host(&url) {
        return Err("Watchman's own pages don't open in the browser.".into());
    }
    Ok(url)
}

fn looks_local(lower: &str) -> bool {
    ["localhost", "127.", "0.0.0.0", "[::1]"]
        .iter()
        .any(|prefix| lower.starts_with(prefix))
}

/// The host of `host:1234` or `host:1234/path`: an address with a port, which
/// `example.com:` would otherwise read as a URL scheme.
fn port_of(lower: &str) -> Option<&str> {
    let head = lower.split('/').next().unwrap_or("");
    let (host, port) = head.rsplit_once(':')?;
    (!host.is_empty() && !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()))
        .then_some(host)
}

/// A dev server's address: a dotless name (`devbox:8080`) or an IPv4 address
/// (`192.168.1.5:3000`) with a port. `example.com:8443` is a site, not this.
fn host_with_port(lower: &str) -> bool {
    port_of(lower)
        .is_some_and(|host| !host.contains('.') || host.parse::<std::net::Ipv4Addr>().is_ok())
}

fn has_scheme(lower: &str) -> bool {
    match lower.split_once(':') {
        Some((scheme, _)) => {
            !scheme.is_empty()
                && scheme
                    .bytes()
                    .next()
                    .is_some_and(|b| b.is_ascii_alphabetic())
                && scheme
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'.' || b == b'-')
        }
        None => false,
    }
}

fn tauri_host(url: &Url) -> bool {
    url.host_str().is_some_and(|host| {
        let host = host.trim_end_matches('.').to_ascii_lowercase();
        TAURI_HOSTS.contains(&host.as_str())
    })
}

/// Watchman's blank start page, wherever the app is served from.
fn start_page(url: &Url) -> bool {
    url.path() == format!("/{START_PAGE}")
        && (url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost"))
}

/// An http(s) page that isn't Watchman's own UI or files.
fn web_page(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https") && !tauri_host(url)
}

/// Web pages, the blank start page and about:blank; never Watchman's own UI.
fn allowed_navigation(url: &Url) -> bool {
    web_page(url) || start_page(url) || url.as_str() == "about:blank"
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NameValue {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
pub struct Size {
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReactInfo {
    #[serde(default)]
    pub components: Vec<String>,
    #[serde(default)]
    pub source: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PickedElement {
    pub tag: String,
    #[serde(default)]
    pub selector: String,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub html: String,
    #[serde(default)]
    pub classes: Vec<String>,
    #[serde(default)]
    pub attributes: Vec<NameValue>,
    #[serde(default)]
    pub rect: Rect,
    #[serde(default)]
    pub styles: Vec<NameValue>,
    #[serde(default)]
    pub react: Option<ReactInfo>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DesignCapture {
    pub url: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub viewport: Size,
    pub element: PickedElement,
}

fn clip(text: &mut String, max: usize) {
    if text.chars().count() > max {
        *text = text.chars().take(max).collect::<String>() + "…";
    }
}

fn clip_all(items: &mut Vec<String>, count: usize, max: usize) {
    items.truncate(count);
    items.iter_mut().for_each(|item| clip(item, max));
}

fn clip_pairs(items: &mut Vec<NameValue>, count: usize) {
    items.truncate(count);
    for item in items.iter_mut() {
        clip(&mut item.name, 60);
        clip(&mut item.value, 300);
    }
}

fn finite(value: f64) -> f64 {
    if value.is_finite() {
        value
    } else {
        0.0
    }
}

/// What an eval of `TAKE_SCRIPT` returned: a JSON string holding a pick's JSON.
pub fn read_pick(eval_result: &str) -> Option<DesignCapture> {
    if eval_result.len() > MAX_PICK_BYTES {
        return None;
    }
    let json: String = serde_json::from_str(eval_result).ok()?;
    sanitize_capture(&json)
}

/// The page wrote this object, so every field is bounded again here, whatever
/// the injected script already did. `None` for anything that isn't a pick.
pub fn sanitize_capture(json: &str) -> Option<DesignCapture> {
    let mut capture: DesignCapture = serde_json::from_str(json).ok()?;
    let url = Url::parse(&capture.url).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    clip(&mut capture.url, 2048);
    clip(&mut capture.title, 300);
    capture.viewport.width = finite(capture.viewport.width);
    capture.viewport.height = finite(capture.viewport.height);
    let el = &mut capture.element;
    clip(&mut el.tag, 40);
    if el.tag.is_empty() {
        return None;
    }
    clip(&mut el.selector, 700);
    clip(&mut el.path, 900);
    clip(&mut el.text, 400);
    clip(&mut el.html, 6000);
    clip_all(&mut el.classes, 20, 100);
    clip_pairs(&mut el.attributes, 20);
    clip_pairs(&mut el.styles, 20);
    el.rect = Rect {
        x: finite(el.rect.x),
        y: finite(el.rect.y),
        width: finite(el.rect.width),
        height: finite(el.rect.height),
    };
    if let Some(react) = el.react.as_mut() {
        clip_all(&mut react.components, 6, 100);
        if let Some(source) = react.source.as_mut() {
            clip(source, 500);
        }
    }
    Some(capture)
}

/// What the chat is sent when the owner picks an element: the pick, and the path
/// of a picture of just that element when one could be taken, which the chat
/// attaches beside the text (`App.tsx`, `designCapture.ts`), so the agent sees the
/// component and not only its HTML.
#[derive(Debug, Clone, Serialize)]
pub struct PickEvent {
    #[serde(flatten)]
    pub capture: DesignCapture,
    pub image: Option<String>,
}

fn deliver(app: &AppHandle, page: &str, eval_result: String) {
    let Some(capture) = read_pick(&eval_result) else {
        return;
    };
    let owner = if tabs::is_tab_label(page) {
        tabs::owner_of(page)
    } else {
        TARGET.lock().unwrap_or_else(|e| e.into_inner()).clone()
    };
    let target = owner
        .filter(|label| app.get_webview_window(label).is_some())
        .unwrap_or_else(|| "main".to_string());
    // The picture waits for the tab's turn and the page's answer, which the poller
    // must not: taken on a thread of its own, and sent with the pick, or without it
    // if it could not be had.
    let (app, page) = (app.clone(), page.to_string());
    std::thread::spawn(move || {
        let image = tabs::id_of_label(&page)
            .and_then(|id| snapshot::pick_picture(&app, &id, &capture.element.selector));
        let _ = app.emit_to(target.as_str(), CAPTURE_EVENT, PickEvent { capture, image });
    });
}

/// Asks every open browser page (the window and each tab) for a pick, every
/// `POLL`, from one thread started with the first page.
fn ensure_poller(app: AppHandle) {
    if POLLING.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || loop {
        std::thread::sleep(POLL);
        for (label, webview) in app.webviews() {
            if label != LABEL && !tabs::is_tab_label(&label) {
                continue;
            }
            let handle = app.clone();
            let page = label.clone();
            let _ = webview.eval_with_callback(TAKE_SCRIPT, move |json| {
                // Route a trusted keypress to the toolbar of this exact tab.
                if json == "\"screenshot\"" {
                    // macOS uses the app menu accelerator across child webviews.
                    if !cfg!(target_os = "macos") {
                        if let (Some(id), Some(owner)) =
                            (tabs::id_of_label(&page), tabs::owner_of(&page))
                        {
                            let _ = handle.emit_to(owner.as_str(), SCREENSHOT_SHORTCUT_EVENT, id);
                        }
                    }
                } else if json != "null" && !json.is_empty() {
                    deliver(&handle, &page, json);
                }
            });
            if tabs::is_tab_label(&label) {
                let page = label.clone();
                let _ = webview.eval_with_callback(CHANGES_SCRIPT, move |json| {
                    if let Ok(stamp) = serde_json::from_str::<String>(&json) {
                        tabs::note_changes(&page, &stamp);
                    }
                });
            }
            let handle = app.clone();
            let _ = webview.eval_with_callback(PICKER_SCRIPT, move |json| {
                note_picker(&handle, &label, &json);
            });
        }
    });
}

/// Whether a page's element picker is minimised, and picking: what
/// `design.js` `picker()` reports, polled with the picks.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickerState {
    pub minimised: bool,
    pub picking: bool,
}

/// Asks the page how many times it has changed after going quiet (`design.js`
/// `changes`): a hot update moves it with no load, which the automatic snapshot
/// after an agent's UI edit counts as the page having changed.
const CHANGES_SCRIPT: &str =
    "(function(){try{var d=window.__watchmanDesign;return d&&d.changes?d.changes():null}catch(e){return null}})()";
/// Asks the page for its picker's state; always a string or null, as TAKE_SCRIPT.
const PICKER_SCRIPT: &str =
    "(function(){try{var d=window.__watchmanDesign;return d&&d.picker?d.picker():null}catch(e){return null}})()";
/// Puts a page's picker back to minimised after a load (`picker_after_load`).
pub(crate) const MINIMISE_SCRIPT: &str =
    "(function(){var d=window.__watchmanDesign;if(d&&d.minimisePicker)d.minimisePicker()})()";

/// What an eval of `PICKER_SCRIPT` returned: one of the four states the
/// script reports, or `None` for anything else (the page could have answered).
pub fn read_picker(eval_result: &str) -> Option<PickerState> {
    let text: String = serde_json::from_str(eval_result).ok()?;
    let (minimised, picking) = match text.as_str() {
        "open" => (false, false),
        "open picking" => (false, true),
        "minimised" => (true, false),
        "minimised picking" => (true, true),
        _ => return None,
    };
    Some(PickerState { minimised, picking })
}

/// The last picker state seen per page label, and the pages between a load's
/// start and its end: a fresh page reports its picker open before
/// `picker_after_load` minimises it again, and that report is not the owner's.
static PICKERS: Mutex<BTreeMap<String, PickerState>> = Mutex::new(BTreeMap::new());
static LOADING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
/// Whether the browser window's picker is minimised, kept across its loads.
static WINDOW_PICKER_MINIMISED: AtomicBool = AtomicBool::new(false);

fn note_picker(app: &AppHandle, label: &str, json: &str) {
    let Some(state) = read_picker(json) else {
        return;
    };
    if LOADING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(label)
    {
        return;
    }
    let before = PICKERS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(label.to_string(), state);
    if before == Some(state) {
        return;
    }
    if tabs::is_tab_label(label) {
        tabs::picker_changed(app, label, state);
    } else {
        WINDOW_PICKER_MINIMISED.store(state.minimised, Ordering::SeqCst);
    }
}

/// A page's load began (`started`) or ended. At the end, a picker the owner
/// had minimised is minimised again (`minimised`), so a new page never
/// brings back what they put away. Called from each page's `on_page_load`
/// (`open_window`, `tabs::build`).
fn picker_after_load(webview: &tauri::Webview, started: bool, minimised: bool) {
    let label = webview.label().to_string();
    let mut loading = LOADING.lock().unwrap_or_else(|e| e.into_inner());
    if started {
        loading.insert(label);
        return;
    }
    if minimised {
        let _ = webview.eval(MINIMISE_SCRIPT);
    }
    PICKERS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&label);
    loading.remove(&label);
}

/// The browser's own storage, apart from the app's; shared by every page.
fn profile_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("no app data folder: {e}"))?
        .join("browser-profile");
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("could not create the browser's storage: {e}"))?;
    Ok(dir)
}

/// The marker `design.js` holds for its page bar; replaced to leave the bar
/// out of a tab, whose bar is Watchman's own (`BrowserTabView.tsx`).
const BAR_MARKER: &str = "var SHOW_BAR = true;";

/// Design mode for a page: with its own bar (the window) or without (a tab).
fn design_script(show_bar: bool) -> String {
    if show_bar {
        DESIGN_SCRIPT.to_string()
    } else {
        DESIGN_SCRIPT.replacen(BAR_MARKER, "var SHOW_BAR = false;", 1)
    }
}

fn bring_forward(window: &WebviewWindow) -> Result<(), String> {
    let _ = window.unminimize();
    window.show().map_err(|e| e.to_string())?;
    window.set_focus().map_err(|e| e.to_string())
}

/// What `OPEN_TAB_EVENT` carries. `request` names this opening for whoever needs
/// to know which tab it became (`browserTabs.ts` openInBrowserTab), and comes
/// back from `App.tsx` by `noteOpenedBrowserTab`.
#[derive(Clone, Serialize)]
struct OpenTab<'a> {
    url: &'a str,
    request: Option<&'a str>,
    /// The asker's folder (an agent session's, or the program's for `browser.openLocal`): `App.tsx` puts the tab in
    /// that folder's project, else in the Chat page's tabs (`boardLook.ts` boardPlacement). Left out when none.
    #[serde(skip_serializing_if = "Option::is_none")]
    cwd: Option<&'a str>,
}

/// Opens `url` as a browser tab of a Watchman window (Windows, macOS: the
/// calling window when it has tabs, else `main`; its `App.tsx` gets
/// `OPEN_TAB_EVENT` and opens the tab), or on Linux in the browser window.
/// Answers whether it went to a tab, so `request` will be answered.
/// Callers: `openLink.ts` (chat and session links), `browserTabs.ts`
/// openInBrowserTab (the agent's `browser.open`).
#[tauri::command]
pub async fn browser_open(
    app: AppHandle,
    // A `Window`, and the target found with `app_window`: a window that
    // already holds a browser tab is not a `WebviewWindow`, so this command
    // failed there, and `get_webview_window` missed it and the link opened in
    // the separate browser window instead of a tab (localtest89).
    caller: tauri::Window,
    url: String,
    request: Option<String>,
    // The agent session's folder for its `browser.open` (`browserTabs.ts` askForBrowserTab); a bad one is no place.
    cwd: Option<String>,
) -> Result<bool, String> {
    let url = normalize_url(&url)?;
    let label = if crate::window::is_workspace_window(caller.label()) {
        caller.label().to_string()
    } else {
        crate::window::MAIN_LABEL.to_string()
    };
    let cwd = crate::runtime::browser_tab::local_folder(cwd.as_deref()).unwrap_or(None);
    open_in(
        &app,
        &label,
        caller.label(),
        url,
        request.as_deref(),
        cwd.as_deref(),
    )
}

/// Opens `url` as `browser_open` does a clicked link, for a caller with no
/// window of its own: the runtime's `browser.openLocal` (`runtime/browser_tab.rs`,
/// which has checked that `url` is a page on this computer). The tab goes to
/// the focused Watchman window, else `main`, else the first workspace window;
/// that window's `App.tsx` puts it in the project of `cwd` (the asking
/// program's folder), else in the Chat page's tabs; with no `cwd`, in its
/// active project, or in a new tab when no project is open. Answers whether
/// it went to a tab.
pub fn open_from_runtime(app: &AppHandle, url: Url, cwd: Option<&str>) -> Result<bool, String> {
    if !web_page(&url) {
        return Err("Watchman's own pages don't open in the browser.".into());
    }
    let windows = crate::window::workspace_windows(app);
    let label = windows
        .iter()
        .find(|window| window.is_focused().unwrap_or(false))
        .or_else(|| {
            windows
                .iter()
                .find(|window| window.label() == crate::window::MAIN_LABEL)
        })
        .or_else(|| windows.first())
        .map(|window| window.label().to_string())
        .unwrap_or_else(|| crate::window::MAIN_LABEL.to_string());
    open_in(app, &label, &label, url, None, cwd)
}

/// A tab of workspace window `label` (Windows, macOS), or the browser window
/// with its picks going to `picks_to` (Linux, or no such window).
fn open_in(
    app: &AppHandle,
    label: &str,
    picks_to: &str,
    url: Url,
    request: Option<&str>,
    cwd: Option<&str>,
) -> Result<bool, String> {
    if tabs::TABS_SUPPORTED {
        if let Some(window) = crate::window::app_window(app, label) {
            let tab = OpenTab {
                url: url.as_str(),
                request,
                cwd,
            };
            window
                .emit_to(label, OPEN_TAB_EVENT, tab)
                .map_err(|e| e.to_string())?;
            let _ = window.unminimize();
            window.show().map_err(|e| e.to_string())?;
            window.set_focus().map_err(|e| e.to_string())?;
            return Ok(true);
        }
    }
    let view = WINDOW_VIEW.lock().unwrap_or_else(|e| e.into_inner()).0;
    open_window(app, picks_to, url, view)?;
    Ok(false)
}

/// Opens `url` in the browser window, or in a new one; picks go to `caller`.
/// Callers: `browser_open`, and on Linux the tab commands (`tabs.rs`).
fn open_window(app: &AppHandle, caller: &str, url: Url, view: DeviceView) -> Result<(), String> {
    *TARGET.lock().unwrap_or_else(|e| e.into_inner()) = Some(caller.to_string());
    if let Some(window) = app.get_webview_window(LABEL) {
        window.navigate(url).map_err(|e| e.to_string())?;
        if WINDOW_VIEW.lock().unwrap_or_else(|e| e.into_inner()).0 != view {
            window_view(app, view)?;
        }
        return bring_forward(&window);
    }
    let dir = profile_dir(app)?;
    // First Watchman's own blank page, then the address: see the module note.
    let builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App(START_PAGE.into()))
        .title(TITLE)
        .inner_size(1180.0, 820.0)
        .min_inner_size(MIN_WINDOW.0, MIN_WINDOW.1)
        .initialization_script(design_script(true));
    let mut builder = hardened!(builder, dir, app, LABEL)
        .on_document_title_changed(|window, title| {
            let title = title.trim();
            let _ = window.set_title(&if title.is_empty() {
                TITLE.to_string()
            } else {
                format!("{title} — {TITLE}")
            });
        })
        .on_page_load(|webview, payload| {
            let started = payload.event() == tauri::webview::PageLoadEvent::Started;
            let minimised = WINDOW_PICKER_MINIMISED.load(Ordering::SeqCst);
            picker_after_load(webview.as_ref(), started, minimised);
        });
    if let Some(agent) = view.user_agent() {
        builder = builder.user_agent(agent);
    }
    let window = builder
        .build()
        .map_err(|e| format!("could not open the browser: {e}"))?;
    // window-state has put it back where it was last; that screen may be gone.
    crate::screen_fit::keep_on_screen(&window.as_ref().window(), MIN_WINDOW);
    WINDOW_VIEW.lock().unwrap_or_else(|e| e.into_inner()).0 = DeviceView::Desktop;
    if view != DeviceView::Desktop {
        size_window(&window, view);
    }
    ensure_poller(app.clone());
    window
        .navigate(url)
        .map_err(|e| format!("could not open the page: {e}"))
}

/// Sizes the browser window for `view`: a device at its size (zoomed down to
/// fit the screen's work area), Desktop back to the size it had before.
fn size_window(window: &WebviewWindow, view: DeviceView) {
    let mut state = WINDOW_VIEW.lock().unwrap_or_else(|e| e.into_inner());
    let scale = window.scale_factor().unwrap_or(1.0);
    if state.0 == DeviceView::Desktop {
        if let Ok(size) = window.inner_size() {
            let size = size.to_logical::<f64>(scale);
            state.1 = Some((size.width, size.height));
        }
    }
    state.0 = view;
    let zoom = match view.size() {
        None => {
            if let Some((width, height)) = state.1.take() {
                let _ = window.set_size(LogicalSize::new(width, height));
            }
            1.0
        }
        Some(_) => {
            let work = window
                .current_monitor()
                .ok()
                .flatten()
                .map(|m| m.work_area().size.to_logical::<f64>(m.scale_factor()))
                .unwrap_or(LogicalSize::new(1280.0, 800.0));
            // Room for the window's own frame and title bar.
            let room = tabs::Area {
                x: 0.0,
                y: 0.0,
                width: work.width - 16.0,
                height: work.height - 64.0,
            };
            let (page, zoom) = tabs::place(view, room);
            let _ = window.set_size(LogicalSize::new(page.width, page.height));
            zoom
        }
    };
    let _ = window.set_zoom(zoom);
}

/// Switches the browser window to `view` (Linux's tabs). A change of user
/// agent reopens the window at the same address, since a webview's agent is
/// fixed when it is made. Called by `tabs::browser_tab_view`.
fn window_view(app: &AppHandle, view: DeviceView) -> Result<(), String> {
    let Some(window) = app.get_webview_window(LABEL) else {
        WINDOW_VIEW.lock().unwrap_or_else(|e| e.into_inner()).0 = view;
        return Ok(());
    };
    let before = WINDOW_VIEW.lock().unwrap_or_else(|e| e.into_inner()).0;
    if before.user_agent() == view.user_agent() {
        size_window(&window, view);
        return Ok(());
    }
    // The window's page, by the label they share: a page with no address yet is none, not a crash.
    let url = app
        .get_webview(LABEL)
        .and_then(|page| address::address_of(&page).ok())
        .filter(web_page);
    let caller = TARGET
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .unwrap_or_else(|| "main".into());
    window.destroy().map_err(|e| e.to_string())?;
    let Some(url) = url else {
        return Ok(());
    };
    let app = app.clone();
    // The label is free once the window is gone; wait for that, briefly.
    std::thread::spawn(move || {
        for _ in 0..40 {
            if app.get_webview_window(LABEL).is_none() {
                let _ = open_window(&app, &caller, url, view);
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// THE OWNER, 2026-11-17: the board opened as a standalone page. The asker's folder goes with the opening to
    /// `App.tsx`, which places the tab by it (`boardLook.ts` boardPlacement). FAILS if the folder is dropped, or an
    /// opening with none sends an empty one (an older `App.tsx` reads only url and request).
    #[test]
    fn the_opening_carries_the_askers_folder_when_there_is_one() {
        let with = serde_json::to_value(OpenTab {
            url: "http://127.0.0.1:47830/",
            request: None,
            cwd: Some("/Users/o/app"),
        })
        .unwrap();
        assert_eq!(with["cwd"], "/Users/o/app");
        let without = serde_json::to_value(OpenTab {
            url: "http://127.0.0.1:47830/",
            request: Some("r1"),
            cwd: None,
        })
        .unwrap();
        assert!(without.get("cwd").is_none(), "{without}");
        assert_eq!(without["request"], "r1");
    }

    #[test]
    fn local_addresses_open_over_http_and_the_rest_over_https() {
        assert_eq!(
            normalize_url("localhost:5173").unwrap().as_str(),
            "http://localhost:5173/"
        );
        assert_eq!(
            normalize_url("127.0.0.1:3000/app").unwrap().as_str(),
            "http://127.0.0.1:3000/app"
        );
        assert_eq!(
            normalize_url("devbox:8080").unwrap().as_str(),
            "http://devbox:8080/"
        );
        assert_eq!(
            normalize_url("192.168.1.5:3000").unwrap().as_str(),
            "http://192.168.1.5:3000/"
        );
        assert_eq!(
            normalize_url("example.com").unwrap().as_str(),
            "https://example.com/"
        );
        assert_eq!(
            normalize_url("example.com:8443").unwrap().as_str(),
            "https://example.com:8443/"
        );
        assert_eq!(
            normalize_url(" https://a.dev/x?y=1 ").unwrap().as_str(),
            "https://a.dev/x?y=1"
        );
        assert_eq!(
            normalize_url("HTTP://Example.com").unwrap().as_str(),
            "http://example.com/"
        );
    }

    #[test]
    fn anything_but_a_web_page_is_refused() {
        for input in [
            "",
            "   ",
            "file:///C:/Windows",
            "javascript:alert(1)",
            "data:text/html,x",
            "about:config",
            "chrome://settings",
            "http://",
        ] {
            assert!(normalize_url(input).is_err(), "{input:?} was accepted");
        }
        assert!(allowed_navigation(&Url::parse("about:blank").unwrap()));
        assert!(!allowed_navigation(
            &Url::parse("file:///etc/passwd").unwrap()
        ));
        assert!(!allowed_navigation(&Url::parse("watchman://x").unwrap()));
    }

    #[test]
    fn a_page_can_never_reach_watchmans_own_ui_or_files() {
        for url in [
            "http://tauri.localhost/",
            "http://tauri.localhost/index.html",
            "https://asset.localhost/C%3A%5Csecret",
            "http://ipc.localhost/plugin:x",
            "http://TAURI.localhost./",
            "tauri://localhost/",
            "asset://localhost/x",
            "ipc://localhost/x",
        ] {
            let url = Url::parse(url).unwrap();
            assert!(!allowed_navigation(&url), "{url} was allowed");
            assert!(!web_page(&url), "{url} is a web page");
        }
        // Nor is it opened on request: a link in an agent's reply is untrusted.
        for input in [
            "http://tauri.localhost/index.html",
            "https://asset.localhost/C%3A%5Csecret",
            "ipc.localhost/plugin:x",
            "http://TAURI.localhost./",
        ] {
            assert!(normalize_url(input).is_err(), "{input} was opened");
        }
        // Only the blank start page, and only as a navigation, not a popup.
        let start = Url::parse("http://tauri.localhost/browser-start.html").unwrap();
        assert!(allowed_navigation(&start));
        assert!(!web_page(&start));
        assert!(allowed_navigation(
            &Url::parse("tauri://localhost/browser-start.html").unwrap()
        ));
        // A dev server on a *.localhost name is still a web page.
        assert!(web_page(
            &Url::parse("http://myapp.localhost:3000/").unwrap()
        ));
    }

    /// Every webview, this browser's too, can ask the asset protocol for files,
    /// so its scope is only the image folders the UI shows (chat_background.rs,
    /// project_logo.rs, notes.rs), never app data as a whole: that holds the
    /// database and the Linear token.
    #[test]
    fn the_asset_protocol_serves_only_the_image_folders() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let scope = config["app"]["security"]["assetProtocol"]["scope"]
            .as_array()
            .expect("an asset scope list");
        // The pet picker's downloaded sheets (pets.rs, 2026-10-24): only the
        // sheet file itself. `pets/<id>/` also holds `pet.json` and a
        // half-written `.part`, which no window needs, so the scope names the
        // one file rather than the whole folder.
        let allowed = [
            "$APPDATA/backgrounds/**",
            "$APPDATA/project-logos/**",
            "$APPDATA/note-assets/**",
            "$APPDATA/pets/*/spritesheet.webp",
        ];
        assert!(!scope.is_empty());
        for entry in scope {
            let entry = entry.as_str().unwrap();
            assert!(allowed.contains(&entry), "asset scope reaches {entry}");
        }

        // And Tauri's own matcher, on this platform's real paths, agrees.
        let data =
            std::env::temp_dir().join(format!("watchman-asset-scope-{}", std::process::id()));
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().identifier = data.to_string_lossy().into_owned();
        context.config_mut().app.security.asset_protocol.scope =
            serde_json::from_value(serde_json::Value::Array(scope.clone())).unwrap();
        let app = tauri::test::mock_builder().build(context).unwrap();
        let assets = app.asset_protocol_scope();
        let base = app.path().app_data_dir().unwrap();
        for shown in [
            "backgrounds/b.png",
            "project-logos/p.svg",
            "note-assets/n1/i.png",
            "pets/kai/spritesheet.webp",
        ] {
            assert!(assets.is_allowed(base.join(shown)), "{shown} is not served");
        }
        for private in [
            "linear-token",
            "watchman.db",
            "terminal-history/t.txt",
            "chat-workspace/x",
            "pets/kai/pet.json",
            "pets/kai/spritesheet.part",
            "pets/x/y/spritesheet.webp",
        ] {
            assert!(
                !assets.is_allowed(base.join(private)),
                "{private} is served"
            );
        }
    }

    /// Fails if `design.js` loses the marker: a tab would show the page bar too.
    /// Fails if a page could report a picker state the bar can't draw, or if
    /// a minimised picker is not minimised again after the next load.
    #[test]
    fn a_picker_state_is_one_of_four_and_a_minimised_one_stays_minimised() {
        let read = |text: &str| read_picker(&serde_json::to_string(text).unwrap());
        assert_eq!(
            read("open"),
            Some(PickerState {
                minimised: false,
                picking: false
            })
        );
        assert_eq!(
            read("open picking"),
            Some(PickerState {
                minimised: false,
                picking: true
            })
        );
        assert_eq!(
            read("minimised"),
            Some(PickerState {
                minimised: true,
                picking: false
            })
        );
        for forged in ["", "gone", "open picking now", "MINIMISED"] {
            assert_eq!(read(forged), None, "{forged:?}");
        }
        assert_eq!(read_picker("null"), None);
        assert_eq!(read_picker("{\"minimised\":true}"), None);
        assert!(MINIMISE_SCRIPT.contains("minimisePicker()"));
        assert!(DESIGN_SCRIPT.contains("minimisePicker: function"));
    }

    #[test]
    fn a_tab_page_has_no_page_bar_and_the_window_keeps_it() {
        assert_eq!(DESIGN_SCRIPT.matches(BAR_MARKER).count(), 1);
        assert!(design_script(true).contains(BAR_MARKER));
        assert!(!design_script(false).contains(BAR_MARKER));
        assert!(design_script(false).contains("var SHOW_BAR = false;"));
    }

    #[test]
    fn the_browser_is_not_a_workspace_window() {
        // It shows a web page: it can't answer a quit poll or show a dialog.
        assert!(!crate::window::is_workspace_window(LABEL));
    }

    #[test]
    fn a_pick_comes_back_as_a_json_string() {
        let eval_result = serde_json::to_string(&pick("<b>x</b>")).unwrap();
        assert_eq!(read_pick(&eval_result).unwrap().element.tag, "button");
        // Not a string (a page that swapped take()'s result), or too big: dropped.
        assert!(read_pick(&pick("<b>x</b>")).is_none());
        assert!(read_pick("null").is_none());
        let huge = serde_json::to_string(&"x".repeat(MAX_PICK_BYTES)).unwrap();
        assert!(read_pick(&huge).is_none());
    }

    fn pick(html: &str) -> String {
        serde_json::json!({
            "url": "http://localhost:5173/settings",
            "title": "Settings",
            "viewport": { "width": 1200, "height": 800 },
            "element": {
                "tag": "button",
                "selector": "#save",
                "html": html,
                "classes": ["btn", "primary"],
                "attributes": [{ "name": "id", "value": "save" }],
                "rect": { "x": 10, "y": 20, "width": 80, "height": 32 },
                "styles": [{ "name": "color", "value": "rgb(255, 255, 255)" }],
                "react": { "components": ["SaveButton", "Form"], "source": "src/Save.tsx:12:5" }
            }
        })
        .to_string()
    }

    #[test]
    fn a_pick_is_read_and_its_fields_bounded() {
        let capture = sanitize_capture(&pick("<button id=\"save\">Save</button>")).unwrap();
        assert_eq!(capture.element.tag, "button");
        assert_eq!(
            capture.element.react.as_ref().unwrap().components,
            ["SaveButton", "Form"]
        );

        let huge = sanitize_capture(&pick(&"x".repeat(50_000))).unwrap();
        assert_eq!(huge.element.html.chars().count(), 6001);
    }

    #[test]
    fn anything_that_is_not_a_pick_is_dropped() {
        assert!(sanitize_capture("null").is_none());
        assert!(sanitize_capture("\"text\"").is_none());
        assert!(sanitize_capture("{\"url\":\"http://x/\"}").is_none());
        let mut forged: serde_json::Value = serde_json::from_str(&pick("<b>")).unwrap();
        forged["url"] = "file:///C:/secrets.txt".into();
        assert!(sanitize_capture(&forged.to_string()).is_none());
    }

    /// FAILS if the chat's event loses the pick's own fields to the picture, or says
    /// nothing of the picture when there is none: the window reads `image` as a path
    /// to attach, or null for text alone.
    #[test]
    fn a_pick_goes_to_the_chat_with_the_path_of_its_picture_or_none() {
        let capture = sanitize_capture(&pick("<b>")).unwrap();
        let with = serde_json::to_value(PickEvent {
            capture: capture.clone(),
            image: Some("/cache/pick-0.png".into()),
        })
        .unwrap();
        assert_eq!(with["image"], "/cache/pick-0.png");
        assert_eq!(with["url"], "http://localhost:5173/settings");
        assert_eq!(with["element"]["selector"], "#save");
        assert_eq!(with["viewport"]["width"], 1200.0);
        let without = serde_json::to_value(PickEvent {
            capture,
            image: None,
        })
        .unwrap();
        assert!(without["image"].is_null());
        assert_eq!(without["element"]["tag"], "button");
    }

    /// FAILS if the poller's change count is not asked as a fixed call, the way a
    /// pick and the picker's state are.
    #[test]
    fn the_change_count_is_asked_with_a_fixed_script() {
        assert!(CHANGES_SCRIPT.contains("d.changes()"));
        assert!(!CHANGES_SCRIPT.contains('$') && CHANGES_SCRIPT.starts_with("(function(){try{"));
    }
}
