// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Watchman Browser as tabs of a Watchman window: each browser tab's page is a
//! child webview of the window (`Window::add_child`, tauri's `unstable`
//! feature), laid over the empty box the tab draws below its browser bar
//! (`src/features/browser/ui/BrowserTabView.tsx`, which reports that box with
//! `browser_tab_place`).
//!
//! Every page keeps the module's security model (`browser.rs` header): its own
//! storage (`hardened!`), no IPC (no capability lists a remote URL), http(s)
//! only and never Watchman's `*.localhost` hosts (`normalize_url`,
//! `allowed_navigation`), Watchman's blank page first (the asset-origin
//! reason), and design mode with its pick polled (`super::ensure_poller`).
//!
//! Linux can't place a webview inside a tab: tauri builds a child webview there
//! with `build_gtk` into the window's GtkBox, which stacks it beside the app
//! rather than over a box, and wry's `set_bounds` moves only a webview in a
//! GtkFixed or an X11 child. So [`TABS_SUPPORTED`] is the one place the OS is
//! decided: on Linux every tab command acts on the separate browser window
//! (`super::open_window`) instead, and the tab shows [`LINUX_NOTE`].
//!
//! Device views ([`DeviceView`]): Phone and iPad size the page to the device,
//! centred in the box and scaled down with the webview's zoom when the box is
//! smaller ([`place`]), and give it a mobile user agent. A user agent can only
//! be set when a webview is created, so switching to or from one reopens the
//! page at the same URL with it (`browser_tab_view`).
//!
//! Making or replacing a page takes the tab's turn (`super::turns`), and the tab
//! always names a page that is open or being made: the new page takes over
//! before the old one closes, and a tab closed meanwhile closes what was being
//! made. So no page is left over above the app.
//!
//! Commands, registered in `lib.rs`: `browser_capability`, `browser_tab_open`,
//! `browser_tab_place`, `browser_tab_view`, `browser_tab_go`,
//! `browser_tab_close`. Callers: `src/features/browser/model/browserTabs.ts`.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, Webview, WebviewBuilder,
    WebviewUrl,
};

use super::turns::TabTurns;
use super::{allowed_navigation, normalize_url, web_page, MACOS_DATA_STORE, START_PAGE};

/// Whether a browser tab can hold its page (Windows, macOS) or drives the
/// separate browser window (Linux; see the module note). Reported to the UI by
/// `browser_capability`; nothing else checks the OS.
pub(crate) const TABS_SUPPORTED: bool = cfg!(not(target_os = "linux"));
/// What a Linux browser tab says instead of showing the page.
pub(crate) const LINUX_NOTE: &str = "On Linux the page opens in its own Watchman Browser window: Linux's webview toolkit can't place a page inside a tab.";

/// Sent to the tab's window when its page's address or title changes.
pub const TAB_EVENT: &str = "browser-tab-state";
const TAB_PREFIX: &str = "browser-tab-";
/// Start script of every tab page: the browser's normal background for every page but Watchman Whiteboard (see
/// the file, and `build`). Tested in src/features/browser/model/boardLook.test.ts.
const OPAQUE_PAGES: &str = include_str!("opaque_pages.js");

/// iOS Safari's own, as browsers' device modes send them.
const PHONE_AGENT: &str = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const TABLET_AGENT: &str = "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum DeviceView {
    /// The whole box (a tab) or the window's own size (Linux).
    #[default]
    Desktop,
    /// 390×844.
    Phone,
    /// 820×1180, upright.
    Ipad,
    /// 1180×820, turned.
    IpadLandscape,
}

impl DeviceView {
    /// The page's viewport in CSS px; `None` for Desktop (whatever it is given).
    pub fn size(self) -> Option<(f64, f64)> {
        match self {
            DeviceView::Desktop => None,
            DeviceView::Phone => Some((390.0, 844.0)),
            DeviceView::Ipad => Some((820.0, 1180.0)),
            DeviceView::IpadLandscape => Some((1180.0, 820.0)),
        }
    }

    /// The user agent the page is opened with; `None` keeps the webview's own.
    pub fn user_agent(self) -> Option<&'static str> {
        match self {
            DeviceView::Desktop => None,
            DeviceView::Phone => Some(PHONE_AGENT),
            DeviceView::Ipad | DeviceView::IpadLandscape => Some(TABLET_AGENT),
        }
    }
}

/// A rectangle in logical px, relative to the window's content.
#[derive(Debug, Clone, Copy, Default, PartialEq, Deserialize, Serialize)]
pub struct Area {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Area {
    fn finite(self) -> Area {
        let f = |v: f64| if v.is_finite() { v.max(0.0) } else { 0.0 };
        Area {
            x: f(self.x),
            y: f(self.y),
            width: f(self.width),
            height: f(self.height),
        }
    }

    /// Whether the box has room for a page: a box of no size is the tab's, not shown.
    pub fn usable(self) -> bool {
        self.width >= MIN_ROOM && self.height >= MIN_ROOM
    }
}

/// The least a tab's box is, in logical px, for its page to be shown in it.
const MIN_ROOM: f64 = 16.0;
/// The size a page keeps while its tab's box has none (the tab is not shown): a page of 1x1 px
/// drew pictures of 1x1 and 2x2 px for an agent (2026-11-12). It stays hidden at this size.
const UNSHOWN_SIZE: (f64, f64) = (1280.0, 800.0);

/// Where the page goes in `area` and its zoom: Desktop fills it at 1; a device
/// is centred at its own size, scaled down (never up) to fit, with the zoom
/// that keeps its CSS viewport at the device's size. A box with no room (a tab
/// that is not shown) gives a page of [`UNSHOWN_SIZE`], so what is drawn of it is a page.
pub fn place(view: DeviceView, area: Area) -> (Area, f64) {
    let area = area.finite();
    let area = if area.usable() {
        area
    } else {
        Area {
            width: UNSHOWN_SIZE.0,
            height: UNSHOWN_SIZE.1,
            ..area
        }
    };
    let Some((width, height)) = view.size() else {
        return (area, 1.0);
    };
    let fit = (area.width / width).min(area.height / height).min(1.0);
    let scale = if fit.is_finite() && fit > 0.05 {
        fit
    } else {
        0.05
    };
    let (w, h) = (width * scale, height * scale);
    let page = Area {
        x: area.x + ((area.width - w) / 2.0).max(0.0),
        y: area.y + ((area.height - h) / 2.0).max(0.0),
        width: w,
        height: h,
    };
    (page, scale)
}

/// What the UI is told: Linux shows the note instead of a page.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserCapability {
    pub tabs: bool,
    pub note: Option<&'static str>,
}

#[tauri::command]
pub fn browser_capability() -> BrowserCapability {
    BrowserCapability {
        tabs: TABS_SUPPORTED,
        note: (!TABS_SUPPORTED).then_some(LINUX_NOTE),
    }
}

/// A tab's page and where it sits.
struct TabPage {
    /// The child webview's label, `browser-tab-<id>-<n>`: a new one each time
    /// the page is reopened for a user agent.
    label: String,
    /// The Watchman window it lives in, which gets its picks and state.
    owner: String,
    view: DeviceView,
    area: Area,
    visible: bool,
    /// The tab's element picker, as its page last reported it; a minimised
    /// one is minimised again on every new page (`super::picker_after_load`).
    picker: super::PickerState,
    /// The web address it last went to. A new page reports its own blank start
    /// page until it has loaded, so changing the view twice quickly failed with
    /// "no address to reopen" when asked of the webview alone (`browser_tab_view`).
    address: Url,
    /// The page's title as it last said it, for `browser.tabs`.
    title: String,
    /// When the page last changed: loaded, or (`design.js` `changes`) changed in
    /// place by a hot update. An agent's automatic snapshot asks whether the page
    /// changed since its turn began (`super::auto`).
    changed: Instant,
    /// What `design.js` `changes` last said, to tell a change from no change.
    change_stamp: String,
}

/// Sent to the tab's window when its picker is minimised, shown or picking
/// (`BrowserTabView.tsx` draws the picker icon from it).
pub const PICKER_EVENT: &str = "browser-picker-state";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PickerChange {
    id: String,
    minimised: bool,
    picking: bool,
}

/// Tab page `label`'s picker changed: kept for the next page, and told to
/// the tab. Called by `super::note_picker`.
pub(super) fn picker_changed(app: &AppHandle, label: &str, state: super::PickerState) {
    let found = {
        let mut tabs = TABS.lock().unwrap_or_else(|e| e.into_inner());
        tabs.iter_mut()
            .find(|(_, tab)| tab.label == label)
            .map(|(id, tab)| {
                tab.picker = state;
                (id.clone(), tab.owner.clone())
            })
    };
    if let Some((id, owner)) = found {
        let change = PickerChange {
            id,
            minimised: state.minimised,
            picking: state.picking,
        };
        let _ = app.emit_to(owner.as_str(), PICKER_EVENT, change);
    }
}

/// Whether tab `id`'s picker was minimised when its page last reported.
fn picker_minimised(id: &str) -> bool {
    TABS.lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(id)
        .is_some_and(|tab| tab.picker.minimised)
}

static TABS: Mutex<BTreeMap<String, TabPage>> = Mutex::new(BTreeMap::new());
static NEXT: AtomicU64 = AtomicU64::new(0);
static TURNS: TabTurns = TabTurns::new();
/// How long making or replacing a page waits for a picture of the tab to finish.
pub(crate) const TURN_WAIT: Duration =
    Duration::from_secs(super::snapshot::SNAPSHOT_WORST.as_secs() + 5);
const TAB_BUSY: &str = "This page is busy; try again shortly.";

/// Whose turn each tab's page is (`snapshot.rs`, `agent.rs`, and here).
pub(super) fn turns() -> &'static TabTurns {
    &TURNS
}

/// A new page's label, `browser-tab-<id>-<n>`.
fn next_label(id: &str) -> String {
    format!("{TAB_PREFIX}{id}-{}", NEXT.fetch_add(1, Ordering::SeqCst))
}

/// A tab id from the UI (`crypto.randomUUID()`): it names a webview label, so
/// nothing but letters, digits and dashes.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn checked(id: &str) -> Result<(), String> {
    if valid_id(id) {
        Ok(())
    } else {
        Err("Not a browser tab.".into())
    }
}

/// Whether `label` is a browser tab's page; `super::ensure_poller` asks.
pub(super) fn is_tab_label(label: &str) -> bool {
    label.starts_with(TAB_PREFIX)
}

/// The window a tab page's picks and state go to.
pub(super) fn owner_of(label: &str) -> Option<String> {
    let tabs = TABS.lock().unwrap_or_else(|e| e.into_inner());
    tabs.values()
        .find(|tab| tab.label == label)
        .map(|tab| tab.owner.clone())
}

/// The page tab `id` shows: its child webview, or on Linux the browser window.
/// Also used by the agent's browser commands (`super::agent`).
pub(crate) fn page(app: &AppHandle, id: &str) -> Option<Webview> {
    if !TABS_SUPPORTED {
        return app
            .get_webview_window(super::LABEL)
            .map(|window| window.as_ref().clone());
    }
    let label = TABS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(id)
        .map(|tab| tab.label.clone())?;
    app.get_webview(&label)
}

/// The device view tab `id`'s page was opened in: what a picture of it shows
/// when the system cannot lay the page out as another one (`snapshot.rs`, macOS).
#[cfg(target_os = "macos")]
pub(crate) fn shown_view(id: &str) -> Option<DeviceView> {
    TABS.lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(id)
        .map(|tab| tab.view)
}

/// One open tab, as `browser.tabs` lists it.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TabInfo {
    pub id: String,
    /// Where it is, without its query (which can carry a token).
    pub url: String,
    pub title: String,
    pub view: DeviceView,
    /// The tab is the one on screen, not hidden behind another.
    pub shown: bool,
}

/// An address without its query or fragment, for what an agent is told.
pub(crate) fn plain_address(url: &Url) -> String {
    let mut plain = url.clone();
    plain.set_query(None);
    plain.set_fragment(None);
    let _ = plain.set_username("");
    let _ = plain.set_password(None);
    clipped(plain.as_str(), 2048)
}

fn infos(tabs: &BTreeMap<String, TabPage>) -> Vec<TabInfo> {
    tabs.iter()
        .map(|(id, tab)| TabInfo {
            id: id.clone(),
            url: plain_address(&tab.address),
            title: clipped(&tab.title, 200),
            view: tab.view,
            shown: tab.visible,
        })
        .collect()
}

/// Every open tab (none on Linux, where the one browser window has no tabs).
pub(crate) fn list() -> Vec<TabInfo> {
    infos(&TABS.lock().unwrap_or_else(|e| e.into_inner()))
}

/// The last web address recorded for tab `id`, if it exists.
pub(crate) fn tab_address(id: &str) -> Option<Url> {
    TABS.lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(id)
        .map(|tab| tab.address.clone())
}

/// What an agent that named tab `id` is told when there is none: which tabs
/// there are, so it never ends up driving a different one.
pub(crate) fn missing_tab(id: &str) -> String {
    missing_tab_message(id, &list())
}

fn missing_tab_message(id: &str, open: &[TabInfo]) -> String {
    if open.is_empty() {
        return "No Watchman Browser page is open. Open one with browser.open or browser.look first.".to_string();
    }
    let known = open
        .iter()
        .map(|tab| format!("{} ({})", tab.id, tab.url))
        .collect::<Vec<_>>()
        .join(", ");
    let id = clipped(id, 64);
    if id.is_empty() {
        format!("No browser tab is chosen. Name one as \"tab\": {known}.")
    } else {
        format!("No browser tab has the id {id}. Open tabs: {known}.")
    }
}

/// Tab page `label` said its change count is `stamp` (`design.js` `changes`):
/// a different one from the last is the page changing in place. Called by the
/// poller (`super::ensure_poller`).
pub(super) fn note_changes(label: &str, stamp: &str) {
    let mut tabs = TABS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(tab) = tabs.values_mut().find(|tab| tab.label == label) {
        if tab.change_stamp != stamp {
            tab.change_stamp = stamp.to_string();
            tab.changed = Instant::now();
        }
    }
}

/// When tab `id`'s page last changed, by a load or an update in place.
pub(crate) fn last_change(id: &str) -> Option<Instant> {
    TABS.lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(id)
        .map(|tab| tab.changed)
}

/// The tab whose page is `label`.
pub(super) fn id_of_label(label: &str) -> Option<String> {
    TABS.lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .find(|(_, tab)| tab.label == label)
        .map(|(id, _)| id.clone())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TabState {
    id: String,
    url: Option<String>,
    title: Option<String>,
}

fn tell(app: &AppHandle, owner: &str, state: TabState) {
    let _ = app.emit_to(owner, TAB_EVENT, state);
}

fn clipped(text: &str, max: usize) -> String {
    text.trim().chars().take(max).collect()
}

/// The page [`build`] makes.
struct NewPage<'a> {
    label: &'a str,
    id: &'a str,
    view: DeviceView,
    area: Area,
    visible: bool,
    url: Url,
}

/// Builds tab `id`'s page, `label`, in `owner` and goes to `url`.
fn build(app: &AppHandle, owner: &tauri::Window, new: NewPage<'_>) -> Result<(), String> {
    let NewPage {
        label,
        id,
        view,
        area,
        visible,
        url,
    } = new;
    // When opening a configured social domain, mount that connector's isolated
    // browser profile (`<app local data>/social-sessions/<site>-<profile>`) and
    // deterministic macOS data-store identifier so the owner is already signed in.
    // Cookies are never read, logged, or returned to the frontend or LLM.
    let (dir, store_id, mounted_site) =
        match crate::social_login::connector_profile_for_url(app, &url) {
            Some(connector) => (
                connector.dir,
                connector.macos_store_id,
                Some(connector.site),
            ),
            None => (super::profile_dir(app)?, MACOS_DATA_STORE, None),
        };
    let (title_app, title_owner, title_id) =
        (app.clone(), owner.label().to_string(), id.to_string());
    let (load_app, load_owner, load_id) = (app.clone(), owner.label().to_string(), id.to_string());
    // First Watchman's own blank page, then the address: see `browser.rs`.
    // See-through, so Watchman Whiteboard shows the app behind it, its glass or its plain colour (the owner,
    // 2026-11-17); `OPAQUE_PAGES` gives every other page the browser's normal background, so no site is
    // see-through. macOS sets a webview's background only when it is made (tauri: set_background_color is not
    // implemented there), so it is decided here, for every page.
    let builder = WebviewBuilder::new(label, WebviewUrl::App(START_PAGE.into()))
        .transparent(true)
        .initialization_script(OPAQUE_PAGES)
        .initialization_script(super::design_script(false));
    let mut builder = hardened!(builder, dir, store_id, app, label)
        .on_document_title_changed(move |_, title| {
            if let Some(tab) = TABS
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get_mut(&title_id)
            {
                tab.title = clipped(&title, 300);
            }
            let state = TabState {
                id: title_id.clone(),
                url: None,
                title: Some(clipped(&title, 300)),
            };
            tell(&title_app, &title_owner, state);
        })
        .on_page_load(move |webview, payload| {
            let started = payload.event() == tauri::webview::PageLoadEvent::Started;
            super::picker_after_load(&webview, started, picker_minimised(&load_id));
            if web_page(payload.url()) {
                if let Some(tab) = TABS
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .get_mut(&load_id)
                {
                    tab.address = payload.url().clone();
                    if !started {
                        tab.changed = Instant::now();
                    }
                }
                let url = Some(clipped(payload.url().as_str(), 2048));
                tell(
                    &load_app,
                    &load_owner,
                    TabState {
                        id: load_id.clone(),
                        url,
                        title: None,
                    },
                );
            }
        });
    if let Some(agent) = view.user_agent() {
        builder = builder.user_agent(agent);
    }
    let (rect, zoom) = place(view, area);
    let webview = owner
        .add_child(
            builder,
            LogicalPosition::new(rect.x, rect.y),
            LogicalSize::new(rect.width.max(1.0), rect.height.max(1.0)),
        )
        .map_err(|e| format!("could not open the page: {e}"))?;
    let _ = webview.set_zoom(zoom);
    if !visible || !area.finite().usable() {
        let _ = webview.hide();
    }
    crate::app_log::line(
        "browser.page_built",
        &format!(
            "{id} {label} at {},{} {}x{} zoom={zoom} visible={visible} profile={}",
            rect.x,
            rect.y,
            rect.width,
            rect.height,
            mounted_site.unwrap_or("default")
        ),
    );
    super::ensure_poller(app.clone());
    if let Err(error) = webview.navigate(url) {
        let _ = webview.close();
        return Err(format!("could not open the page: {error}"));
    }
    Ok(())
}

/// Takes tab `id`, whose page is open, to `url`: an agent's `browser.open` with a `tab`, so a
/// page is not made new in a new tab each time (the agent's reloads made a tab each).
/// In the tab's turn, as every change of its page is.
pub(crate) fn navigate_tab(app: &AppHandle, id: &str, url: Url) -> Result<(), String> {
    let _turn = TURNS.enter(id, TURN_WAIT).ok_or(TAB_BUSY)?;
    let webview = page(app, id).ok_or_else(|| missing_tab(id))?;
    if let Some(tab) = TABS.lock().unwrap_or_else(|e| e.into_inner()).get_mut(id) {
        tab.address = url.clone();
    }
    webview.navigate(url).map_err(|e| e.to_string())
}

/// Opens `url` in browser tab `id` of the calling window, building its page
/// the first time; on Linux, in the browser window.
#[tauri::command]
pub async fn browser_tab_open(
    app: AppHandle,
    // A `Window`: once its first tab is open the caller is no longer a
    // `WebviewWindow`, and a second tab failed to open (`window::app_window`).
    caller: tauri::Window,
    id: String,
    url: String,
    area: Area,
    visible: bool,
    view: DeviceView,
) -> Result<(), String> {
    checked(&id)?;
    let url = normalize_url(&url)?;
    if !TABS_SUPPORTED {
        return super::open_window(&app, caller.label(), url, view);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _turn = TURNS.enter(&id, TURN_WAIT).ok_or(TAB_BUSY)?;
        if let Some(webview) = page(&app, &id) {
            if let Some(tab) = TABS.lock().unwrap_or_else(|e| e.into_inner()).get_mut(&id) {
                tab.address = url.clone();
            }
            return webview.navigate(url).map_err(|e| e.to_string());
        }
        let label = next_label(&id);
        let tab = TabPage {
            label: label.clone(),
            owner: caller.label().to_string(),
            view,
            area: area.finite(),
            visible,
            picker: super::PickerState::default(),
            address: url.clone(),
            title: String::new(),
            changed: Instant::now(),
            change_stamp: String::new(),
        };
        let kept = make_first_page(&id, tab, || {
            let new = NewPage {
                label: &label,
                id: &id,
                view,
                area,
                visible,
                url,
            };
            build(&app, &caller, new)
        })?;
        if !kept {
            close_page(&app, &label);
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
    // A page that fails to open said why only to the tab's own corner; the log keeps it.
    .inspect_err(|why| {
        crate::app_log::line("browser.tab_open_failed", why);
    })
}

/// Records tab `id` as `tab`, then makes its page: recorded first, so a close
/// while it is made is seen, since `browser_tab_close` takes no turn. `Ok(false)`:
/// the tab was closed meanwhile, and the page just made must go too.
fn make_first_page(
    id: &str,
    tab: TabPage,
    make: impl FnOnce() -> Result<(), String>,
) -> Result<bool, String> {
    let label = tab.label.clone();
    TABS.lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(id.to_string(), tab);
    let made = make();
    let mut tabs = TABS.lock().unwrap_or_else(|e| e.into_inner());
    let current = tabs.get(id).is_some_and(|tab| tab.label == label);
    if made.is_err() && current {
        tabs.remove(id);
    }
    made.map(|()| current)
}

fn close_page(app: &AppHandle, label: &str) {
    if let Some(webview) = app.get_webview(label) {
        let _ = webview.close();
    }
}

fn set_bounds(webview: &Webview, view: DeviceView, area: Area, visible: bool) {
    let (rect, zoom) = place(view, area);
    let _ = webview.set_position(LogicalPosition::new(rect.x, rect.y));
    let _ = webview.set_size(LogicalSize::new(rect.width.max(1.0), rect.height.max(1.0)));
    let _ = webview.set_zoom(zoom);
    // A box with no room shows nothing: the page keeps a size but stays hidden.
    let _ = if visible && area.finite().usable() {
        webview.show()
    } else {
        webview.hide()
    };
}

/// Keeps tab `id`'s page over its box, or hides it (another tab is shown, an
/// overlay covers it, the window is on the bar). Nothing on Linux.
#[tauri::command]
pub fn browser_tab_place(
    app: AppHandle,
    id: String,
    area: Area,
    visible: bool,
) -> Result<(), String> {
    checked(&id)?;
    if !TABS_SUPPORTED {
        return Ok(());
    }
    let view = {
        let mut tabs = TABS.lock().unwrap_or_else(|e| e.into_inner());
        let Some(tab) = tabs.get_mut(&id) else {
            return Ok(());
        };
        tab.area = area.finite();
        tab.visible = visible;
        tab.view
    };
    if let Some(webview) = page(&app, &id) {
        set_bounds(&webview, view, area, visible);
    }
    Ok(())
}

/// The address to reopen a page at: the webview's own when it is on a web page,
/// else the one it last went to (it is on its blank start page while loading).
fn reopen_address(current: Option<Url>, last: Url) -> Url {
    current.filter(web_page).unwrap_or(last)
}

/// Switches tab `id` to `view`. A change of user agent reopens the page at its
/// current address (a webview's agent is fixed when it is made).
#[tauri::command]
pub async fn browser_tab_view(app: AppHandle, id: String, view: DeviceView) -> Result<(), String> {
    checked(&id)?;
    if !TABS_SUPPORTED {
        return super::window_view(&app, view);
    }
    tauri::async_runtime::spawn_blocking(move || view_in_turn(&app, &id, view))
        .await
        .map_err(|e| e.to_string())?
}

/// `browser_tab_view` in the tab's turn, so it waits for a picture being taken
/// and for a view change before it, and each sees the page the last one left.
fn view_in_turn(app: &AppHandle, id: &str, view: DeviceView) -> Result<(), String> {
    let _turn = TURNS.enter(id, TURN_WAIT).ok_or(TAB_BUSY)?;
    let (before, area, visible, owner, address) = {
        let mut tabs = TABS.lock().unwrap_or_else(|e| e.into_inner());
        let Some(tab) = tabs.get_mut(id) else {
            return Ok(());
        };
        let before = tab.view;
        tab.view = view;
        (
            before,
            tab.area,
            tab.visible,
            tab.owner.clone(),
            tab.address.clone(),
        )
    };
    let webview = page(app, id);
    if before.user_agent() == view.user_agent() {
        if let Some(webview) = webview {
            set_bounds(&webview, view, area, visible);
        }
        return Ok(());
    }
    // Where the page is now, or while it is still loading, where it was going.
    let url = reopen_address(
        webview.and_then(|webview| super::address::address_of(&webview).ok()),
        address,
    );
    let reopened = match app.get_window(&owner) {
        Some(window) => replace_page(id, before, |label| {
            build(
                app,
                &window,
                NewPage {
                    label,
                    id,
                    view,
                    area,
                    visible,
                    url,
                },
            )
        }),
        None => {
            take_back_view(id, before);
            Err("The tab's window is gone.".to_string())
        }
    }?;
    match reopened {
        Reopened::Replaced { new, old } => {
            // Where the tab is now: it may have moved, or gone under an overlay,
            // while the page was made.
            let placed = TABS
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(id)
                .map(|tab| (tab.area, tab.visible));
            if let (Some((area, visible)), Some(webview)) = (placed, app.get_webview(&new)) {
                set_bounds(&webview, view, area, visible);
            }
            close_page(app, &old);
        }
        Reopened::TabClosed { built } => close_page(app, &built),
    }
    Ok(())
}

/// What became of a page made for a new user agent.
#[derive(Debug, PartialEq)]
enum Reopened {
    /// The tab now shows `new`; `old` is to be closed.
    Replaced { new: String, old: String },
    /// The tab closed while it was made: `built` is to be closed too.
    TabClosed { built: String },
}

/// The tab's view goes back to `before`: its page could not be reopened.
fn take_back_view(id: &str, before: DeviceView) {
    if let Some(tab) = TABS.lock().unwrap_or_else(|e| e.into_inner()).get_mut(id) {
        tab.view = before;
    }
}

/// Makes tab `id`'s next page, then has the tab take it over. The old page stays
/// open and named until then, so `page` never answers with a closed page or
/// nothing, and a failure leaves the tab as it was.
fn replace_page(
    id: &str,
    before: DeviceView,
    make: impl FnOnce(&str) -> Result<(), String>,
) -> Result<Reopened, String> {
    let label = next_label(id);
    if let Err(error) = make(&label) {
        take_back_view(id, before);
        return Err(error);
    }
    let mut tabs = TABS.lock().unwrap_or_else(|e| e.into_inner());
    Ok(match tabs.get_mut(id) {
        Some(tab) => Reopened::Replaced {
            new: label.clone(),
            old: std::mem::replace(&mut tab.label, label),
        },
        None => Reopened::TabClosed { built: label },
    })
}

/// The bar's buttons: what each evaluates in the page. Fixed scripts only;
/// nothing from the UI reaches the page.
pub fn go_script(action: &str) -> Option<&'static str> {
    match action {
        "back" => Some("history.back()"),
        "forward" => Some("history.forward()"),
        "reload" => Some("location.reload()"),
        // Starts or stops picking; a minimised picker is shown first.
        "pick" => Some("(function(){var d=window.__watchmanDesign;if(d&&d.pick)d.pick()})()"),
        // The bar's picker icon on a minimised picker: shows it again.
        "picker-open" => {
            Some("(function(){var d=window.__watchmanDesign;if(d&&d.showPicker)d.showPicker()})()")
        }
        _ => None,
    }
}

/// Back, forward, reload or Pick element in tab `id`'s page.
#[tauri::command]
pub fn browser_tab_go(app: AppHandle, id: String, action: String) -> Result<(), String> {
    checked(&id)?;
    let script = go_script(&action).ok_or("Not a browser action.")?;
    let webview = page(&app, &id).ok_or("No page is open in this tab.")?;
    webview.eval(script).map_err(|e| e.to_string())
}

/// Closes tab `id`'s page. On Linux the window stays: other tabs may use it.
#[tauri::command]
pub fn browser_tab_close(app: AppHandle, id: String) -> Result<(), String> {
    checked(&id)?;
    if !TABS_SUPPORTED {
        return Ok(());
    }
    // No turn here: this runs on the main thread, which a page's commands need.
    // Whoever holds the turn finds the record gone and closes what it made.
    let tab = TABS.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
    if let Some(tab) = tab {
        close_page(&app, &tab.label);
    }
    super::snapshot::forget(&app, &id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tab(label: &str, view: DeviceView) -> TabPage {
        TabPage {
            label: label.to_string(),
            owner: "main".to_string(),
            view,
            area: Area {
                x: 0.0,
                y: 0.0,
                width: 100.0,
                height: 100.0,
            },
            visible: true,
            picker: super::super::PickerState::default(),
            address: Url::parse("https://example.com/").unwrap(),
            title: String::new(),
            changed: Instant::now(),
            change_stamp: String::new(),
        }
    }

    fn label_of(id: &str) -> Option<String> {
        TABS.lock().unwrap().get(id).map(|tab| tab.label.clone())
    }

    fn view_of(id: &str) -> Option<DeviceView> {
        TABS.lock().unwrap().get(id).map(|tab| tab.view)
    }

    /// Finding 6. Fails if the old page's name goes before the new page exists:
    /// a second view change saw no page and returned without updating the view.
    #[test]
    fn the_old_page_stays_the_tabs_until_the_new_one_is_made() {
        let id = "reopen-a";
        TABS.lock()
            .unwrap()
            .insert(id.into(), tab("old-page", DeviceView::Phone));
        let mut named_while_made = None;
        let reopened = replace_page(id, DeviceView::Desktop, |new| {
            named_while_made = label_of(id);
            assert!(new.starts_with(&format!("{TAB_PREFIX}{id}-")));
            Ok(())
        })
        .unwrap();
        assert_eq!(named_while_made.as_deref(), Some("old-page"));
        let new = label_of(id).unwrap();
        assert_eq!(
            reopened,
            Reopened::Replaced {
                new,
                old: "old-page".into()
            }
        );
        TABS.lock().unwrap().remove(id);
    }

    /// Finding 6. Fails if a tab closed while its new page is made leaves that
    /// page open: an orphan above the app that nothing could close.
    #[test]
    fn a_tab_closed_while_its_page_is_made_closes_that_page_too() {
        let id = "reopen-b";
        TABS.lock()
            .unwrap()
            .insert(id.into(), tab("old-page", DeviceView::Phone));
        let mut made = String::new();
        let reopened = replace_page(id, DeviceView::Desktop, |new| {
            made = new.to_string();
            TABS.lock().unwrap().remove(id);
            Ok(())
        })
        .unwrap();
        assert_eq!(reopened, Reopened::TabClosed { built: made });
        assert_eq!(label_of(id), None, "the closed tab stays closed");
    }

    /// Finding 6. Fails if a failed reopen leaves the tab naming a page that does
    /// not exist, or on a view its page is not in.
    #[test]
    fn a_page_that_cannot_be_made_leaves_the_tab_as_it_was() {
        let id = "reopen-c";
        TABS.lock()
            .unwrap()
            .insert(id.into(), tab("old-page", DeviceView::Phone));
        let result = replace_page(id, DeviceView::Desktop, |_| Err("no".to_string()));
        assert_eq!(result, Err("no".to_string()));
        assert_eq!(label_of(id).as_deref(), Some("old-page"));
        assert_eq!(view_of(id), Some(DeviceView::Desktop));
        TABS.lock().unwrap().remove(id);
    }

    /// Finding 6, `browser_tab_open`. Fails if the tab is recorded only after its
    /// page is made: a close meanwhile finds nothing, and the page is orphaned.
    #[test]
    fn a_tab_closed_while_its_first_page_is_made_closes_that_page_too() {
        let id = "first-a";
        let kept = make_first_page(id, tab("first", DeviceView::Desktop), || {
            assert_eq!(label_of(id).as_deref(), Some("first"), "recorded first");
            TABS.lock().unwrap().remove(id);
            Ok(())
        });
        assert_eq!(kept, Ok(false));
        assert_eq!(label_of(id), None);

        let id = "first-b";
        assert_eq!(
            make_first_page(id, tab("first", DeviceView::Desktop), || Ok(())),
            Ok(true)
        );
        assert_eq!(label_of(id).as_deref(), Some("first"));
        TABS.lock().unwrap().remove(id);

        let id = "first-c";
        let failed = make_first_page(id, tab("first", DeviceView::Desktop), || {
            Err("no".to_string())
        });
        assert_eq!(failed, Err("no".to_string()));
        assert_eq!(
            label_of(id),
            None,
            "no tab is left naming a page that was never made"
        );
    }

    fn area(x: f64, y: f64, width: f64, height: f64) -> Area {
        Area {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn desktop_fills_the_box() {
        let box_ = area(10.0, 40.0, 1200.0, 700.0);
        assert_eq!(place(DeviceView::Desktop, box_), (box_, 1.0));
    }

    #[test]
    fn a_device_is_centred_at_its_own_size_when_it_fits() {
        let (page, zoom) = place(DeviceView::Phone, area(0.0, 0.0, 1000.0, 900.0));
        assert_eq!(zoom, 1.0);
        assert_eq!((page.width, page.height), (390.0, 844.0));
        assert_eq!((page.x, page.y), (305.0, 28.0));
    }

    #[test]
    fn a_device_too_big_for_the_box_is_scaled_down_keeping_its_viewport() {
        // iPad upright in a 700 px tall box: 1180 -> 700, so zoom 700/1180.
        let (page, zoom) = place(DeviceView::Ipad, area(0.0, 50.0, 1400.0, 700.0));
        assert!((zoom - 700.0 / 1180.0).abs() < 1e-9);
        assert!((page.height - 700.0).abs() < 1e-9);
        // The page's CSS viewport, its size over its zoom, is still the iPad's.
        assert!((page.width / zoom - 820.0).abs() < 1e-6);
        assert!((page.height / zoom - 1180.0).abs() < 1e-6);
        assert_eq!(page.y, 50.0);
        // Turned, it is the other way round.
        let (turned, _) = place(DeviceView::IpadLandscape, area(0.0, 0.0, 2000.0, 1000.0));
        assert_eq!((turned.width, turned.height), (1180.0, 820.0));
    }

    /// FAILS if a tab that is not shown (its box has no size) leaves its page 1x1 px, the size
    /// that made an agent's pictures 1x1 and 2x2.
    #[test]
    fn a_box_with_no_room_keeps_the_page_a_page_not_a_speck() {
        for view in [DeviceView::Desktop, DeviceView::Phone, DeviceView::Ipad] {
            let (page, zoom) = place(view, area(0.0, 0.0, 0.0, 0.0));
            assert!(
                page.width >= 300.0 && page.height >= 300.0,
                "{view:?}: {}x{}",
                page.width,
                page.height
            );
            assert!(zoom > 0.0);
        }
        assert_eq!(
            place(DeviceView::Desktop, area(5.0, 6.0, 1.0, 1.0)).0,
            area(5.0, 6.0, 1280.0, 800.0)
        );
        assert!(!area(0.0, 0.0, 1.0, 1.0).usable() && area(0.0, 0.0, 400.0, 300.0).usable());
        // A real box is untouched.
        let real = area(10.0, 40.0, 1200.0, 700.0);
        assert_eq!(place(DeviceView::Desktop, real), (real, 1.0));
    }

    #[test]
    fn a_box_from_the_page_cannot_break_the_maths() {
        let (page, zoom) = place(DeviceView::Phone, area(f64::NAN, -5.0, f64::INFINITY, 0.0));
        assert!(page.x.is_finite() && page.y.is_finite() && zoom > 0.0);
    }

    #[test]
    fn devices_get_a_mobile_agent_and_desktop_keeps_its_own() {
        assert_eq!(DeviceView::Desktop.user_agent(), None);
        assert!(DeviceView::Phone.user_agent().unwrap().contains("iPhone"));
        assert!(DeviceView::Ipad.user_agent().unwrap().contains("iPad"));
        assert_eq!(
            DeviceView::Ipad.user_agent(),
            DeviceView::IpadLandscape.user_agent()
        );
        let parsed: DeviceView = serde_json::from_str("\"ipad-landscape\"").unwrap();
        assert_eq!(parsed, DeviceView::IpadLandscape);
        assert!(serde_json::from_str::<DeviceView>("\"tv\"").is_err());
    }

    #[test]
    fn a_tab_id_can_only_name_a_tab() {
        assert!(valid_id("0f8b2c1e-4d6a-4b8e-9c3f-1a2b3c4d5e6f"));
        for id in ["", "../main", "main\"", "a b", &"x".repeat(65)] {
            assert!(!valid_id(id), "{id:?}");
        }
        assert!(is_tab_label("browser-tab-abc-0"));
        assert!(!is_tab_label("main"));
    }

    #[test]
    fn the_bar_runs_only_fixed_scripts() {
        for action in ["back", "forward", "reload", "pick", "picker-open"] {
            assert!(go_script(action).is_some(), "{action}");
        }
        assert!(go_script("alert(1)").is_none());
        assert!(go_script("").is_none());
    }

    #[test]
    fn linux_is_the_one_os_without_tabs() {
        assert_eq!(TABS_SUPPORTED, !cfg!(target_os = "linux"));
        assert_eq!(browser_capability().note.is_some(), !TABS_SUPPORTED);
    }

    fn two_tabs() -> BTreeMap<String, TabPage> {
        let mut first = tab("browser-tab-a-0", DeviceView::Phone);
        first.address = Url::parse("http://localhost:5173/app?token=abc#frag").unwrap();
        first.title = "Home".to_string();
        let mut second = tab("browser-tab-b-0", DeviceView::Desktop);
        second.visible = false;
        BTreeMap::from([("a".to_string(), first), ("b".to_string(), second)])
    }

    /// FAILS if the list leaves out a tab, its view or whether it is shown, or
    /// tells the agent an address's query or fragment (a token, say).
    #[test]
    fn the_tabs_are_listed_with_id_address_title_view_and_whether_shown() {
        let listed = infos(&two_tabs());
        assert_eq!(
            listed,
            vec![
                TabInfo {
                    id: "a".into(),
                    url: "http://localhost:5173/app".into(),
                    title: "Home".into(),
                    view: DeviceView::Phone,
                    shown: true
                },
                TabInfo {
                    id: "b".into(),
                    url: "https://example.com/".into(),
                    title: String::new(),
                    view: DeviceView::Desktop,
                    shown: false
                },
            ]
        );
        let json = serde_json::to_string(&listed[0]).unwrap();
        assert!(
            json.contains("\"view\":\"phone\"") && json.contains("\"shown\":true"),
            "{json}"
        );
        assert!(!json.contains("token"));
        assert!(infos(&BTreeMap::new()).is_empty());
    }

    /// FAILS if an agent that names a tab that is not there is told nothing of the
    /// ones that are, or is quietly given another.
    #[test]
    fn a_tab_that_is_not_there_is_named_with_the_ones_that_are() {
        let open = infos(&two_tabs());
        let said = missing_tab_message("zzz", &open);
        assert!(
            said.contains("zzz")
                && said.contains("a (http://localhost:5173/app)")
                && said.contains("b (https://example.com/)"),
            "{said}"
        );
        assert!(missing_tab_message("", &open).contains("Name one as \"tab\""));
        assert!(missing_tab_message("zzz", &[]).contains("browser.look"));
    }

    /// FAILS if a hot update (a change count that moves with no load) is not
    /// noticed, or an unmoved count counts as a change.
    #[test]
    fn a_page_that_changes_in_place_is_noticed_by_its_change_count() {
        let id = "changes-a";
        let mut page = tab("browser-tab-changes-a-0", DeviceView::Desktop);
        let first = Instant::now() - Duration::from_secs(60);
        page.changed = first;
        TABS.lock().unwrap().insert(id.into(), page);
        note_changes("browser-tab-changes-a-0", "");
        assert_eq!(last_change(id), Some(first), "the same count is no change");
        note_changes("browser-tab-changes-a-0", "1");
        assert!(
            last_change(id).is_some_and(|at| at > first),
            "a new count is a change"
        );
        assert_eq!(id_of_label("browser-tab-changes-a-0").as_deref(), Some(id));
        assert_eq!(id_of_label("browser-tab-nobody-0"), None);
        TABS.lock().unwrap().remove(id);
    }
}
