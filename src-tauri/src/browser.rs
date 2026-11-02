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
//! The window opens on Watchman's own blank page, then goes to the address.
//! Tauri serves its `asset` protocol (the app-data files `convertFileSrc` reads)
//! to every webview, with `Access-Control-Allow-Origin` set to the origin of
//! the window's *first* URL (tauri 2.11 `manager/webview.rs`, `window_origin`).
//! Opened straight on a site, that site could read those files; opened on the
//! app's own origin, which no web page has, none can.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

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
/// How often an open browser is asked for a pick. One small eval; a pick shows
/// up in the composer within this long of the click.
const POLL: Duration = Duration::from_millis(300);
/// `take()` returns its pick already as a JSON string, so what comes back here
/// is always a string or null: a page can't hand the webview's serializer
/// something it can't encode (NaN crashes WebKit's).
const TAKE_SCRIPT: &str =
    "(function(){try{var d=window.__watchmanDesign;return d?d.take():null}catch(e){return null}})()";
/// A pick is a few KB; anything much bigger is not one.
const MAX_PICK_BYTES: usize = 256 * 1024;

/// Which open browser a poller belongs to: a reopened window starts a new one,
/// and the old poller stops.
static GENERATION: AtomicU64 = AtomicU64::new(0);
/// The Watchman window that opened the browser; its composer gets the picks.
static TARGET: Mutex<Option<String>> = Mutex::new(None);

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

fn deliver(app: &AppHandle, eval_result: String) {
    let Some(capture) = read_pick(&eval_result) else {
        return;
    };
    let target = TARGET
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .filter(|label| app.get_webview_window(label).is_some())
        .unwrap_or_else(|| "main".to_string());
    let _ = app.emit_to(target.as_str(), CAPTURE_EVENT, capture);
}

fn poll(app: AppHandle, generation: u64) {
    std::thread::spawn(move || loop {
        std::thread::sleep(POLL);
        if GENERATION.load(Ordering::SeqCst) != generation {
            return;
        }
        let Some(window) = app.get_webview_window(LABEL) else {
            return;
        };
        let handle = app.clone();
        let _ = window.eval_with_callback(TAKE_SCRIPT, move |json| {
            if json != "null" && !json.is_empty() {
                deliver(&handle, json);
            }
        });
    });
}

fn bring_forward(window: &WebviewWindow) -> Result<(), String> {
    let _ = window.unminimize();
    window.show().map_err(|e| e.to_string())?;
    window.set_focus().map_err(|e| e.to_string())
}

/// Opens `url` in the browser window, or in a new one; picks go to `caller`.
#[tauri::command]
pub async fn browser_open(
    app: AppHandle,
    caller: WebviewWindow,
    url: String,
) -> Result<(), String> {
    let url = normalize_url(&url)?;
    *TARGET.lock().unwrap_or_else(|e| e.into_inner()) = Some(caller.label().to_string());
    if let Some(window) = app.get_webview_window(LABEL) {
        window.navigate(url).map_err(|e| e.to_string())?;
        return bring_forward(&window);
    }
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("no app data folder: {e}"))?
        .join("browser-profile");
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("could not create the browser's storage: {e}"))?;
    let popup_app = app.clone();
    // First Watchman's own blank page, then the address: see the module note.
    let window = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App(START_PAGE.into()))
        .title(TITLE)
        .inner_size(1180.0, 820.0)
        .min_inner_size(480.0, 360.0)
        .data_directory(dir)
        .data_store_identifier(MACOS_DATA_STORE)
        .initialization_script(DESIGN_SCRIPT)
        .on_navigation(allowed_navigation)
        // A popup or target=_blank link opens here instead of a second window;
        // a bare `window.open()` (about:blank) is refused, not loaded over the page.
        .on_new_window(move |url, _| {
            if web_page(&url) {
                let app = popup_app.clone();
                std::thread::spawn(move || {
                    if let Some(window) = app.get_webview_window(LABEL) {
                        let _ = window.navigate(url);
                    }
                });
            }
            tauri::webview::NewWindowResponse::Deny
        })
        .on_document_title_changed(|window, title| {
            let title = title.trim();
            let _ = window.set_title(&if title.is_empty() {
                TITLE.to_string()
            } else {
                format!("{title} — {TITLE}")
            });
        })
        .build()
        .map_err(|e| format!("could not open the browser: {e}"))?;
    // window-state has put it back where it was last; that screen may be gone.
    crate::screen_fit::keep_on_screen(&window, (480.0, 360.0));
    let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    poll(app, generation);
    window
        .navigate(url)
        .map_err(|e| format!("could not open the page: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
