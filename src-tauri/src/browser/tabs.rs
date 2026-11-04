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
//! Commands, registered in `lib.rs`: `browser_capability`, `browser_tab_open`,
//! `browser_tab_place`, `browser_tab_view`, `browser_tab_go`,
//! `browser_tab_close`. Callers: `src/features/browser/model/browserTabs.ts`.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, Webview, WebviewBuilder,
    WebviewUrl,
};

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
}

/// Where the page goes in `area` and its zoom: Desktop fills it at 1; a device
/// is centred at its own size, scaled down (never up) to fit, with the zoom
/// that keeps its CSS viewport at the device's size.
pub fn place(view: DeviceView, area: Area) -> (Area, f64) {
    let area = area.finite();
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

/// Builds tab `id`'s page in `owner` and goes to `url`.
fn build(
    app: &AppHandle,
    owner: &tauri::Window,
    id: &str,
    view: DeviceView,
    area: Area,
    visible: bool,
    url: Url,
) -> Result<String, String> {
    let label = format!("{TAB_PREFIX}{id}-{}", NEXT.fetch_add(1, Ordering::SeqCst));
    let dir = super::profile_dir(app)?;
    let (title_app, title_owner, title_id) =
        (app.clone(), owner.label().to_string(), id.to_string());
    let (load_app, load_owner, load_id) = (app.clone(), owner.label().to_string(), id.to_string());
    // First Watchman's own blank page, then the address: see `browser.rs`.
    let builder = WebviewBuilder::new(&label, WebviewUrl::App(START_PAGE.into()))
        .initialization_script(super::design_script(false));
    let mut builder = hardened!(builder, dir, app, label)
        .on_document_title_changed(move |_, title| {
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
    if !visible {
        let _ = webview.hide();
    }
    super::ensure_poller(app.clone());
    webview
        .navigate(url)
        .map_err(|e| format!("could not open the page: {e}"))?;
    Ok(label)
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
    let existing = page(&app, &id);
    if let Some(webview) = existing {
        if let Some(tab) = TABS.lock().unwrap_or_else(|e| e.into_inner()).get_mut(&id) {
            tab.address = url.clone();
        }
        return webview.navigate(url).map_err(|e| e.to_string());
    }
    let owner = caller;
    let label = build(&app, &owner, &id, view, area, visible, url.clone())?;
    TABS.lock().unwrap_or_else(|e| e.into_inner()).insert(
        id,
        TabPage {
            label,
            owner: owner.label().to_string(),
            view,
            area: area.finite(),
            visible,
            picker: super::PickerState::default(),
            address: url,
        },
    );
    Ok(())
}

fn set_bounds(webview: &Webview, view: DeviceView, area: Area, visible: bool) {
    let (rect, zoom) = place(view, area);
    let _ = webview.set_position(LogicalPosition::new(rect.x, rect.y));
    let _ = webview.set_size(LogicalSize::new(rect.width.max(1.0), rect.height.max(1.0)));
    let _ = webview.set_zoom(zoom);
    let _ = if visible {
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
    let Some(webview) = page(&app, &id) else {
        return Ok(());
    };
    let (before, area, visible, owner, address) = {
        let mut tabs = TABS.lock().unwrap_or_else(|e| e.into_inner());
        let Some(tab) = tabs.get_mut(&id) else {
            return Ok(());
        };
        let before = tab.view;
        tab.view = view;
        (before, tab.area, tab.visible, tab.owner.clone(), tab.address.clone())
    };
    if before.user_agent() == view.user_agent() {
        set_bounds(&webview, view, area, visible);
        return Ok(());
    }
    // Where the page is now, or while it is still loading, where it was going.
    let url = reopen_address(webview.url().ok(), address);
    let window = app.get_window(&owner).ok_or("The tab's window is gone.")?;
    let _ = webview.close();
    let label = build(&app, &window, &id, view, area, visible, url)?;
    if let Some(tab) = TABS.lock().unwrap_or_else(|e| e.into_inner()).get_mut(&id) {
        tab.label = label;
    }
    Ok(())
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
    let tab = TABS.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
    if let Some(webview) = tab.and_then(|tab| app.get_webview(&tab.label)) {
        let _ = webview.close();
    }
    super::snapshot::forget(&app, &id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
