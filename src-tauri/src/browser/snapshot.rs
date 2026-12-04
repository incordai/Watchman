// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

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
//! macOS has no DevTools protocol, so it answers the two commands a picture
//! needs from WKWebView itself (`snapshot_mac.rs`): `Runtime.evaluate` through
//! `evaluateJavaScript` and `Page.captureScreenshot` through `takeSnapshot`.
//! What the web view cannot do there is not faked ([`snapshot_tab_as_shown`]):
//!   * a device view cannot be laid out over the page. `Emulation.*` has no
//!     counterpart, and a user agent can only be set when a page is made, so a
//!     picture is of the page as its tab shows it now, in the view the tab was
//!     opened in. Asking for any other view is refused in words, not answered
//!     with a picture that looks like it;
//!   * a whole-page picture is refused too: `takeSnapshot` draws what the web
//!     view shows, and growing the view to the page's height is not something
//!     this has been checked to do;
//!   * the picture is the web view's own pixels, so a Retina screen gives twice
//!     the width and height of `Emulation`'s one-to-one picture, and a tab
//!     hidden behind another draws nothing ([`NO_ANSWER`]);
//!   * a picture of one element or region has no DevTools clip to ask for: the
//!     page scrolls it into view, the viewport is drawn, and the part is cut out
//!     of that picture in Rust ([`crop_png`], by the Retina ratio of the picture
//!     to the viewport). So on macOS only the part on screen can be drawn, and
//!     the answer's `note` says when some of it was not.
//!
//! Linux (WebKitGTK `get_snapshot`) has no code yet: the call says so plainly
//! and the agent still has `browser.read`.
//!
//! One picture at a time per tab (`super::turns`), so a saved file always matches
//! its view's name; everything a call does is bounded ([`Moment::budget`]), and
//! `control_cli.rs` replies_wait_longer_than_the_steps_behind_them holds that
//! under `control.rs` reply_timeout.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Webview};

use super::agent::Target;
use super::tabs::{self, DeviceView};
use super::turns::TabTurns;

/// How long the page has to answer one command.
const ANSWER: Duration = Duration::from_secs(10);
/// How long one command putting the page back gets. Each is sent whatever went
/// before it, so they sit outside a call's budget ([`SNAPSHOT_WORST`]).
const RESTORE_ANSWER: Duration = Duration::from_secs(3);
/// All a picture may take, from asking to writing the file, queueing behind
/// another on the same tab included.
const SNAPSHOT_BUDGET: Duration = Duration::from_secs(25);
/// The same for the picture after a click or type, which has waited for the
/// click itself first (`agent.rs` ACT_TURN_WAIT and ANSWER).
const ACTED_BUDGET: Duration = Duration::from_secs(20);
/// The longest `browser_agent_snapshot` can run: its budget, then the last
/// view's two commands putting the page back.
pub(crate) const SNAPSHOT_WORST: Duration =
    Duration::from_secs(SNAPSHOT_BUDGET.as_secs() + 2 * RESTORE_ANSWER.as_secs());
/// How long a page gets to finish loading before it is drawn as it is.
const READY_WAIT: Duration = Duration::from_secs(6);
const READY_POLL: Duration = Duration::from_millis(200);
/// Time for the page to lay itself out again at a new size.
#[cfg(any(not(target_os = "macos"), test))]
const SETTLE: Duration = Duration::from_millis(500);
/// Time a click or type gets to change the page, and a new address to draw.
const ACTION_SETTLE: Duration = Duration::from_millis(600);
/// The longest a page that is leaving, or between two documents, is waited for.
const NAVIGATION_WAIT: Duration = Duration::from_secs(5);
const ACTION_POLL: Duration = Duration::from_millis(100);
/// The desktop view's size. A tab's own "desktop" is whatever size its box is,
/// which says nothing about a desktop layout when the window is narrow. Used by
/// the DevTools capture, which macOS does not use (it draws the page itself).
#[cfg(any(not(target_os = "macos"), test))]
const DESKTOP_SIZE: (f64, f64) = (1280.0, 800.0);
/// The agent a desktop picture is drawn with. A tab in Phone or iPad view was
/// made with a mobile agent, which no longer showing the device would not undo.
#[cfg(any(not(target_os = "macos"), test))]
const DESKTOP_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
/// The tallest whole-page picture: browsers can't draw a bigger one.
const MAX_FULL_HEIGHT: f64 = 16_000.0;

const NO_PAGE: &str = "No Watchman Browser page is open. Open one with browser.open first.";
const NO_ANSWER: &str = "The page did not draw in time; it may be hidden behind another tab.";
const BUSY: &str = "Another picture of this page is still being taken; try again shortly.";
const NOT_OPENED: &str = "The new page did not open in time.";
const NOT_ON_THIS_SYSTEM: &str =
    "Pictures of a page aren't available on Linux; use browser.read for its text and controls.";
/// What a picture of one element or region says when its box is not on the page.
const OFF_SCREEN: &str = "That element or region has no part inside the page to draw.";
const NO_PICTURE: &str = "The page gave no picture.";
/// Space kept around an element or region in its picture, in CSS px.
const REGION_MARGIN: f64 = 8.0;
/// The biggest element or region picture: browsers can't draw a bigger one.
const MAX_PART: (f64, f64) = (4000.0, MAX_FULL_HEIGHT);
const CACHE_FOLDER: &str = "browser-snapshots";
/// What macOS says to a whole-page picture ([`snapshot_tab_as_shown`]).
#[cfg(any(target_os = "macos", test))]
const NO_FULL_PAGE: &str = "A whole-page picture isn't available on macOS; ask without full for the page as it fits on screen.";

#[cfg(target_os = "macos")]
#[path = "snapshot_mac.rs"]
mod mac;

/// When a picture is asked for, which decides what it waits for first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Moment {
    /// `browser.snapshot`, `browser.read`: the page as it is.
    #[default]
    Now,
    /// `browser.open`: the tab's page may not exist yet, or may still be on its
    /// blank start page.
    Opened,
    /// `browser.click`, `browser.type`: what that did may not have happened yet.
    Acted,
}

impl Moment {
    /// All a call at this moment may take, before putting the page back.
    pub(crate) const fn budget(self) -> Duration {
        match self {
            Moment::Now | Moment::Opened => SNAPSHOT_BUDGET,
            Moment::Acted => ACTED_BUDGET,
        }
    }
}

/// One picture of the page.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shot {
    /// "phone", "ipad", "ipad-landscape", "desktop", or "current": as it is on screen.
    pub view: String,
    pub path: String,
    pub width: u32,
    pub height: u32,
    /// What to know about the picture when it is not simply what was asked for:
    /// part of the element was off screen, or too big to draw whole.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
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

/// `Emulation.setDeviceMetricsOverride`'s parameters for `view` (the DevTools
/// capture; not on macOS).
#[cfg(any(not(target_os = "macos"), test))]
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

/// A box in CSS px.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Clip {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Where an element (or a rectangle) is once the page has scrolled it into view
/// (`design.js` `region`): in the page's own coordinates, which a DevTools clip
/// takes, and in the viewport's, which a crop of the viewport's picture takes.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Region {
    pub page: Clip,
    pub view: Clip,
    pub viewport: super::Size,
    pub document: super::Size,
}

/// `clip` with `margin` around it, kept inside `bounds` (width, height; a bound
/// of nothing is no bound) and no bigger than [`MAX_PART`]. `None` when no
/// part of it is left to draw, or a number is not a number: the page chose these.
pub fn padded(clip: Clip, margin: f64, bounds: (f64, f64)) -> Option<Clip> {
    let values = [
        clip.x,
        clip.y,
        clip.width,
        clip.height,
        margin,
        bounds.0,
        bounds.1,
    ];
    if values.iter().any(|value| !value.is_finite()) || clip.width <= 0.0 || clip.height <= 0.0 {
        return None;
    }
    let right = if bounds.0 > 0.0 { bounds.0 } else { f64::MAX };
    let bottom = if bounds.1 > 0.0 { bounds.1 } else { f64::MAX };
    let left = (clip.x - margin).max(0.0);
    let top = (clip.y - margin).max(0.0);
    let width = (clip.x + clip.width + margin).min(right) - left;
    let height = (clip.y + clip.height + margin).min(bottom) - top;
    (width >= 1.0 && height >= 1.0).then(|| Clip {
        x: left,
        y: top,
        width: width.min(MAX_PART.0),
        height: height.min(MAX_PART.1),
    })
}

/// Whether `clip` lies inside `bounds` (a half pixel of rounding allowed).
fn within(clip: Clip, bounds: (f64, f64)) -> bool {
    clip.x >= -0.5
        && clip.y >= -0.5
        && clip.x + clip.width <= bounds.0 + 0.5
        && clip.y + clip.height <= bounds.1 + 0.5
}

/// `Page.captureScreenshot`'s parameters for just `clip`, in the page's own
/// coordinates (beyond the viewport, so an element need not be on screen).
pub fn capture_clip_params(clip: Clip) -> Value {
    json!({
        "format": "png",
        "captureBeyondViewport": true,
        "clip": { "x": clip.x, "y": clip.y, "width": clip.width, "height": clip.height, "scale": 1 },
    })
}

/// The script asking the page where `target` is (`design.js` `region`).
pub fn region_script(target: &Target) -> String {
    // Numbers `Target::check` has already found finite, written in a fixed order.
    let rect = target.rect.as_ref().map_or("null".to_string(), |rect| {
        format!(
            r#"{{"x":{},"y":{},"width":{},"height":{}}}"#,
            rect.x, rect.y, rect.width, rect.height
        )
    });
    format!(
        "(function(){{try{{var d=window.__watchmanDesign;return d?d.region({},{rect},{}):null}}catch(e){{return null}}}})()",
        target.locator_arguments(),
        target.keep_scroll
    )
}

/// What `design.js` `region` said, from `Runtime.evaluate`'s answer: the region,
/// or why there is none, in words (the candidates, when several elements fit).
pub fn read_region(answer: &str) -> Result<Region, String> {
    let answer: Value = serde_json::from_str(answer).map_err(|_| NO_PICTURE.to_string())?;
    let said = answer
        .pointer("/result/value")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            "The page did not say where that is; it may still be loading.".to_string()
        })?;
    let said: Value = serde_json::from_str(said).map_err(|_| NO_PICTURE.to_string())?;
    if let Some(found) = said.get("ambiguous") {
        let found = super::agent::read_ambiguity(found).ok_or_else(|| NO_PICTURE.to_string())?;
        return Err(super::agent::ambiguous_error(&found));
    }
    if let Some(error) = said.get("error").and_then(Value::as_str) {
        return Err(error.chars().take(200).collect());
    }
    serde_json::from_value(said).map_err(|_| NO_PICTURE.to_string())
}

/// `bytes`, a PNG, cut to `clip` in its own pixels. Colour and depth stay what
/// they were (8 bits a channel; 16 are narrowed), the picture the web view gave
/// is not resampled. Used where there is no DevTools clip (macOS).
pub fn crop_png(
    bytes: &[u8],
    left: u32,
    top: u32,
    width: u32,
    height: u32,
) -> Result<Vec<u8>, String> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().map_err(|error| error.to_string())?;
    let size = reader
        .output_buffer_size()
        .ok_or_else(|| NO_PICTURE.to_string())?;
    let mut pixels = vec![0u8; size];
    let frame = reader
        .next_frame(&mut pixels)
        .map_err(|error| error.to_string())?;
    let (full_width, full_height) = (frame.width, frame.height);
    let right = left.checked_add(width).filter(|right| *right <= full_width);
    let bottom = top
        .checked_add(height)
        .filter(|bottom| *bottom <= full_height);
    let (Some(right), Some(bottom)) = (right, bottom) else {
        return Err("The part to cut is outside the picture.".to_string());
    };
    if width == 0 || height == 0 {
        return Err("The part to cut has no size.".to_string());
    }
    let channels = frame.color_type.samples();
    let row = full_width as usize * channels;
    let mut cut = Vec::with_capacity(width as usize * height as usize * channels);
    for y in top..bottom {
        let start = y as usize * row + left as usize * channels;
        cut.extend_from_slice(&pixels[start..start + (right - left) as usize * channels]);
    }
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(frame.color_type);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().map_err(|error| error.to_string())?;
        writer
            .write_image_data(&cut)
            .map_err(|error| error.to_string())?;
    }
    Ok(out)
}

/// The pixels (left, top, width, height) of `clip` (CSS px in the viewport) in a
/// viewport picture `picture` px across and down of a viewport `viewport_width`
/// CSS px across: a Retina screen draws twice as many pixels as there are CSS px.
fn pixels_of(clip: Clip, picture: (u32, u32), viewport_width: f64) -> Option<(u32, u32, u32, u32)> {
    if viewport_width <= 0.0 || !viewport_width.is_finite() {
        return None;
    }
    let scale = f64::from(picture.0) / viewport_width;
    let edge = |value: f64| (value * scale).round().max(0.0) as u32;
    let (left, top) = (edge(clip.x).min(picture.0), edge(clip.y).min(picture.1));
    let right = edge(clip.x + clip.width).min(picture.0);
    let bottom = edge(clip.y + clip.height).min(picture.1);
    let (width, height) = (right.checked_sub(left)?, bottom.checked_sub(top)?);
    (width > 0 && height > 0).then_some((left, top, width, height))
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
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .ok()?;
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
        .and_then(|value| {
            value
                .pointer("/result/value")
                .and_then(Value::as_str)
                .map(|state| state == "complete")
        })
        .unwrap_or(false)
}

/// The script macOS runs for a `Runtime.evaluate` expression: `evaluateJavaScript`
/// hands back a value, not DevTools' result object, so the expression's value
/// is made a JSON string there and read back by [`evaluate_answer`].
#[cfg(any(target_os = "macos", test))]
fn stringified(expression: &str) -> String {
    format!("JSON.stringify({expression})")
}

/// `Runtime.evaluate`'s answer from what [`stringified`] gave back, `None` when
/// the expression had no value. The shape the helpers above read.
#[cfg(any(target_os = "macos", test))]
fn evaluate_answer(json: Option<&str>) -> Result<String, String> {
    let Some(json) = json else {
        return Ok(json!({ "result": {} }).to_string());
    };
    let value: Value = serde_json::from_str(json)
        .map_err(|_| "The page gave an answer that isn't JSON.".to_string())?;
    Ok(json!({ "result": { "value": value } }).to_string())
}

/// `Page.captureScreenshot`'s answer for a picture: what [`picture_of`] reads.
#[cfg(any(target_os = "macos", test))]
fn screenshot_answer(png: &[u8]) -> String {
    json!({ "data": base64::engine::general_purpose::STANDARD.encode(png) }).to_string()
}

/// The views macOS draws for a request: none for "as it is on screen", else
/// only the view the tab is in, or an error saying what cannot be done.
#[cfg(any(target_os = "macos", test))]
fn views_to_draw(
    views: &[DeviceView],
    full: bool,
    shown: DeviceView,
) -> Result<Vec<DeviceView>, String> {
    if full {
        return Err(NO_FULL_PAGE.to_string());
    }
    if let Some(other) = views.iter().find(|view| **view != shown) {
        return Err(format!(
            "On macOS a picture shows the page as its tab shows it now, in {} view; it can't be laid out as {} without reopening the page. Ask without views for the tab as it is, or switch the tab's device view first.",
            view_name(shown),
            view_name(*other),
        ));
    }
    Ok(if views.is_empty() {
        Vec::new()
    } else {
        vec![shown]
    })
}

/// What a page's document says about itself after a click, from
/// [`STAMP_QUESTION`]. The page can lie here; all that costs is a bounded wait.
#[derive(Debug, Clone, PartialEq)]
pub struct PageStamp {
    href: String,
    origin: f64,
    /// `document.readyState` is "complete".
    ready: bool,
    /// The click started leaving this document (`design.js` `leaving`).
    leaving: bool,
}

const STAMP_QUESTION: &str = "(function(){var d=window.__watchmanDesign;return {href:location.href,origin:performance.timeOrigin,state:document.readyState,leaving:!!(d&&d.leaving&&d.leaving())}})()";

/// The stamp in `Runtime.evaluate`'s answer to [`STAMP_QUESTION`].
pub fn page_stamp(answer: &str) -> Option<PageStamp> {
    let answer: Value = serde_json::from_str(answer).ok()?;
    let value = answer.pointer("/result/value")?;
    Some(PageStamp {
        href: value.get("href")?.as_str()?.to_string(),
        origin: value.get("origin")?.as_f64()?,
        ready: value.get("state")?.as_str()? == "complete",
        leaving: value.get("leaving")?.as_bool()?,
    })
}

/// Whether a page has finished what a click or type started, with `now` its
/// latest stamp (`None`: no answer, so between two documents), `quiet` since its
/// address last changed and `waited` since asking. Every click gets
/// [`ACTION_SETTLE`]; a page leaving or loading is waited for up to
/// [`NAVIGATION_WAIT`], and is then drawn as it is.
pub fn action_is_settled(now: Option<&PageStamp>, quiet: Duration, waited: Duration) -> bool {
    if waited >= NAVIGATION_WAIT {
        return true;
    }
    quiet >= ACTION_SETTLE && now.is_some_and(|stamp| stamp.ready && !stamp.leaving)
}

/// The commands a picture is drawn through: a tab's page, or a test's stand-in.
trait Page {
    /// Sends one DevTools command and waits up to `wait` for its answer, as JSON.
    fn command(
        &self,
        method: &'static str,
        params: &Value,
        wait: Duration,
    ) -> Result<String, String>;
    /// Whether it is on a web page, not its blank start page.
    fn on_web_page(&self) -> bool;
    /// Whether a picture of one part is a crop of the viewport's picture: macOS's
    /// web view has no DevTools clip, so there the part is cut out of the picture
    /// of what is on screen (`crop_png`). Elsewhere the page draws only the clip.
    fn crops_viewport(&self) -> bool {
        cfg!(target_os = "macos")
    }
}

impl Page for Webview {
    #[cfg(windows)]
    fn command(
        &self,
        method: &'static str,
        params: &Value,
        wait: Duration,
    ) -> Result<String, String> {
        use std::sync::mpsc;
        use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
        use webview2_windows_core::{HSTRING, PCWSTR};

        let params = params.to_string();
        let (send, answer) = mpsc::channel::<Result<String, String>>();
        let failed = send.clone();
        self.with_webview(move |platform| {
            let name = HSTRING::from(method);
            let params = HSTRING::from(params);
            let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                move |result, json| {
                    let _ = send.send(result.map(|_| json).map_err(|error| error.to_string()));
                    Ok(())
                },
            ));
            // SAFETY: on the webview's own thread, where `with_webview` runs this; the
            // strings live until the call returns, and WebView2 copies them.
            let sent = unsafe {
                platform.controller().CoreWebView2().and_then(|core| {
                    core.CallDevToolsProtocolMethod(
                        PCWSTR(name.as_ptr()),
                        PCWSTR(params.as_ptr()),
                        &handler,
                    )
                })
            };
            if let Err(error) = sent {
                let _ = failed.send(Err(error.to_string()));
            }
        })
        .map_err(|error| error.to_string())?;
        answer
            .recv_timeout(wait)
            .map_err(|_| NO_ANSWER.to_string())?
    }

    /// Only the two commands a picture of the page as it is needs; the
    /// `Emulation.*` ones have nothing to map to ([`snapshot_tab_as_shown`]).
    #[cfg(target_os = "macos")]
    fn command(
        &self,
        method: &'static str,
        params: &Value,
        wait: Duration,
    ) -> Result<String, String> {
        match method {
            "Runtime.evaluate" => mac::evaluate(self, params, wait),
            "Page.captureScreenshot" => mac::capture(self, wait),
            other => Err(format!("{other} isn't available for a page on macOS.")),
        }
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    fn command(
        &self,
        _method: &'static str,
        _params: &Value,
        _wait: Duration,
    ) -> Result<String, String> {
        Err(NOT_ON_THIS_SYSTEM.to_string())
    }

    fn on_web_page(&self) -> bool {
        super::address::address_of(self).is_ok_and(|url| super::web_page(&url))
    }
}

/// Sends one command with what is left of the call's time.
fn ask(
    page: &impl Page,
    method: &'static str,
    params: &Value,
    deadline: Instant,
) -> Result<String, String> {
    let left = deadline.saturating_duration_since(Instant::now());
    if left.is_zero() {
        return Err(NO_ANSWER.to_string());
    }
    page.command(method, params, left.min(ANSWER))
}

/// Waits for a just-opened tab to have its page, and that page to be going
/// somewhere rather than on its blank start page. Holds no turn:
/// `tabs::browser_tab_open` needs one to make the page.
fn wait_until_opened<P: Page>(
    find: &impl Fn() -> Option<P>,
    deadline: Instant,
) -> Result<(), String> {
    loop {
        if find().is_some_and(|page| page.on_web_page()) {
            return Ok(());
        }
        if Instant::now() >= deadline {
            return Err(NOT_OPENED.to_string());
        }
        std::thread::sleep(READY_POLL);
    }
}

/// Gives a click or type time to change the page, and a navigation it started
/// time to land: the old document still answers "complete" until the new one
/// commits, and `el.click()` returned long before that.
fn wait_for_action(page: &impl Page, deadline: Instant) {
    let question = json!({ "expression": STAMP_QUESTION, "returnByValue": true });
    let asked = Instant::now();
    let mut quiet_since = asked;
    let mut address: Option<(String, f64)> = None;
    loop {
        let now = ask(page, "Runtime.evaluate", &question, deadline)
            .ok()
            .and_then(|answer| page_stamp(&answer));
        if let Some(stamp) = &now {
            let here = (stamp.href.clone(), stamp.origin);
            if address.as_ref().is_some_and(|before| *before != here) {
                quiet_since = Instant::now();
            }
            address = Some(here);
        }
        if action_is_settled(now.as_ref(), quiet_since.elapsed(), asked.elapsed())
            || Instant::now() >= deadline
        {
            return;
        }
        std::thread::sleep(ACTION_POLL);
    }
}

/// Waits for the page to finish loading, up to `READY_WAIT`; it is then drawn as
/// it is. A page that answers with an error is between two documents and is
/// asked again; one that doesn't answer at all won't draw either.
fn wait_until_loaded(page: &impl Page, deadline: Instant) -> Result<(), String> {
    let asked = Instant::now();
    let question = json!({ "expression": "document.readyState", "returnByValue": true });
    loop {
        match ask(page, "Runtime.evaluate", &question, deadline) {
            Ok(answer) if page_is_ready(&answer) => return Ok(()),
            Err(error) if error == NO_ANSWER => return Err(error),
            _ => {}
        }
        if asked.elapsed() >= READY_WAIT {
            return Ok(());
        }
        std::thread::sleep(READY_POLL);
    }
}

/// What a picture is of.
#[derive(Clone, Copy)]
enum Capture<'a> {
    /// What the viewport shows.
    Viewport,
    /// All of the page.
    Whole,
    /// One element, or a rectangle of the page.
    Part(&'a Target),
}

/// What a request asks a picture of: the part named, else the whole page when
/// `full`, else what is on screen.
fn capture_of(full: bool, target: Option<&Target>) -> Capture<'_> {
    match (target, full) {
        (Some(target), _) => Capture::Part(target),
        (None, true) => Capture::Whole,
        (None, false) => Capture::Viewport,
    }
}

/// The file a picture of `what` in `view` is saved as: a part beside, not over,
/// the page's own picture, so each file still matches its name.
fn file_name(view: &str, what: Capture<'_>) -> String {
    match what {
        Capture::Part(_) => format!("{view}-part.png"),
        Capture::Viewport | Capture::Whole => format!("{view}.png"),
    }
}

/// The least a page is on screen, in px, for a picture of it to be worth keeping.
const MIN_PICTURE_SIDE: f64 = 16.0;

/// What a picture of a page with no room on screen says instead of being a speck: the tab's box
/// had no size (its tab was not shown, or something the app draws covered it).
fn no_room(width: f64, height: f64) -> String {
    format!(
        "No picture was kept: the page is only {}x{} px on screen, because its tab is not shown or something the app draws covers it. Show the tab in Watchman, with no dialog or panel over it, and ask again.",
        width.round(),
        height.round()
    )
}

const CUT_OFF: &str ="Part of that is outside the screen, so the picture shows only the part inside it; scroll or ask in a bigger view for the rest.";
const TOO_BIG: &str =
    "That is bigger than a picture can be, so the picture is cut where a picture ends.";

/// One element or region, drawn: with a DevTools clip, or (no clip on macOS) cut
/// out of the picture of the viewport. Scrolling it into view comes first
/// (`design.js` `region`), whichever way it is drawn. With a note when it could
/// not be drawn whole.
fn draw_part(
    page: &impl Page,
    target: &Target,
    deadline: Instant,
) -> Result<(Vec<u8>, Option<String>), String> {
    let question = json!({ "expression": region_script(target), "returnByValue": true });
    let region = read_region(&ask(page, "Runtime.evaluate", &question, deadline)?)?;
    // A page with no room on screen is 1x1 CSS px, and anything cut from it a speck.
    if region.viewport.width < MIN_PICTURE_SIDE || region.viewport.height < MIN_PICTURE_SIDE {
        return Err(no_room(region.viewport.width, region.viewport.height));
    }
    if page.crops_viewport() {
        let viewport = (region.viewport.width, region.viewport.height);
        let clip = padded(region.view, REGION_MARGIN, viewport).ok_or(OFF_SCREEN)?;
        let answer = ask(
            page,
            "Page.captureScreenshot",
            &capture_params(None),
            deadline,
        )?;
        let picture = picture_of(&answer).ok_or(NO_PICTURE)?;
        let size = png_size(&picture).ok_or(NO_PICTURE)?;
        let (left, top, width, height) =
            pixels_of(clip, size, region.viewport.width).ok_or(OFF_SCREEN)?;
        let note = (!within(region.view, viewport)).then(|| CUT_OFF.to_string());
        return Ok((crop_png(&picture, left, top, width, height)?, note));
    }
    let document = (region.document.width, region.document.height);
    let clip = padded(region.page, REGION_MARGIN, document).ok_or(OFF_SCREEN)?;
    let answer = ask(
        page,
        "Page.captureScreenshot",
        &capture_clip_params(clip),
        deadline,
    )?;
    let picture = picture_of(&answer).ok_or(NO_PICTURE)?;
    let note = (region.page.width > MAX_PART.0 || region.page.height > MAX_PART.1)
        .then(|| TOO_BIG.to_string());
    Ok((picture, note))
}

/// The script that hides Watchman's own bar and picker pill in the page (`design.js` `chrome`), or
/// shows them again: they sit in the corner of the page and would be in an agent's picture.
fn chrome_script(shown: bool) -> String {
    format!(
        "(function(){{var d=window.__watchmanDesign;return d&&d.chrome?d.chrome({shown}):null}})()"
    )
}

/// How long the page is given to repaint without its bar before the picture is taken.
const CHROME_SETTLE: Duration = Duration::from_millis(60);

/// Takes one picture of the page as it is laid out now, without Watchman's own bar, and writes it
/// to `path`. The bar is shown again whatever happened.
fn draw(
    page: &impl Page,
    what: Capture<'_>,
    path: PathBuf,
    view: &str,
    deadline: Instant,
) -> Result<Shot, String> {
    let hidden = ask(
        page,
        "Runtime.evaluate",
        &json!({ "expression": chrome_script(false), "returnByValue": true }),
        deadline,
    )
    .is_ok();
    if hidden {
        std::thread::sleep(CHROME_SETTLE);
    }
    let shot = draw_page(page, what, path, view, deadline);
    if hidden {
        let _ = page.command(
            "Runtime.evaluate",
            &json!({ "expression": chrome_script(true), "returnByValue": true }),
            RESTORE_ANSWER,
        );
    }
    shot
}

/// [`draw`] without the bar's hiding.
fn draw_page(
    page: &impl Page,
    what: Capture<'_>,
    path: PathBuf,
    view: &str,
    deadline: Instant,
) -> Result<Shot, String> {
    let (bytes, note) = match what {
        Capture::Part(target) => draw_part(page, target, deadline)?,
        Capture::Whole => {
            let content = content_size(&ask(page, "Page.getLayoutMetrics", &json!({}), deadline)?);
            let answer = ask(
                page,
                "Page.captureScreenshot",
                &capture_params(content),
                deadline,
            )?;
            (picture_of(&answer).ok_or(NO_PICTURE)?, None)
        }
        Capture::Viewport => {
            let answer = ask(
                page,
                "Page.captureScreenshot",
                &capture_params(None),
                deadline,
            )?;
            (picture_of(&answer).ok_or(NO_PICTURE)?, None)
        }
    };
    let (width, height) = png_size(&bytes).ok_or(NO_PICTURE)?;
    // Never a speck handed back as a picture: 1x1 and 2x2 came back with no word of why (2026-11-12).
    if !matches!(what, Capture::Part(_))
        && (f64::from(width) < MIN_PICTURE_SIDE || f64::from(height) < MIN_PICTURE_SIDE)
    {
        return Err(no_room(f64::from(width), f64::from(height)));
    }
    std::fs::write(&path, &bytes)
        .map_err(|error| format!("Could not save the picture: {error}"))?;
    Ok(Shot {
        view: view.to_string(),
        path: path.to_string_lossy().into_owned(),
        width,
        height,
        note,
    })
}

/// The agent a picture in `view` is drawn with: always one, so a desktop picture
/// of a tab in Phone view is not a phone's (the DevTools capture; not on macOS).
#[cfg(any(not(target_os = "macos"), test))]
pub fn capture_agent(view: DeviceView) -> &'static str {
    view.user_agent().unwrap_or(DESKTOP_AGENT)
}

/// Lays the page out as `view` and draws it.
#[cfg(any(not(target_os = "macos"), test))]
fn lay_out_and_draw(
    page: &impl Page,
    view: DeviceView,
    what: Capture<'_>,
    path: PathBuf,
    deadline: Instant,
) -> Result<Shot, String> {
    ask(
        page,
        "Emulation.setDeviceMetricsOverride",
        &metrics_for(view),
        deadline,
    )?;
    ask(
        page,
        "Emulation.setUserAgentOverride",
        &json!({ "userAgent": capture_agent(view) }),
        deadline,
    )?;
    std::thread::sleep(SETTLE);
    draw(page, what, path, view_name(view), deadline)
}

/// Lays the page out as `view`, draws it, and always puts the page back: also
/// after a command that timed out, since a busy page can still apply it later,
/// and commands reach it in order. An empty agent drops the override.
#[cfg(any(not(target_os = "macos"), test))]
fn draw_as(
    page: &impl Page,
    view: DeviceView,
    what: Capture<'_>,
    path: PathBuf,
    deadline: Instant,
) -> Result<Shot, String> {
    let shot = lay_out_and_draw(page, view, what, path, deadline);
    let _ = page.command(
        "Emulation.setUserAgentOverride",
        &json!({ "userAgent": "" }),
        RESTORE_ANSWER,
    );
    let _ = page.command(
        "Emulation.clearDeviceMetricsOverride",
        &json!({}),
        RESTORE_ANSWER,
    );
    shot
}

/// What was asked of [`snapshot_tab`].
struct Request<'a> {
    views: &'a [DeviceView],
    full: bool,
    /// One element or region instead of the page.
    target: Option<&'a Target>,
    moment: Moment,
    deadline: Instant,
}

/// Takes the pictures in tab `id`'s turn. The page is found in the turn, since a
/// view change before it may have replaced the page.
#[cfg(any(not(target_os = "macos"), test))]
fn snapshot_tab<P: Page>(
    turns: &TabTurns,
    id: &str,
    find: impl Fn() -> Option<P>,
    folder: &Path,
    request: Request<'_>,
) -> Result<Vec<Shot>, String> {
    let Request {
        views,
        full,
        target,
        moment,
        deadline,
    } = request;
    if moment == Moment::Opened {
        wait_until_opened(&find, deadline)?;
    }
    let left = deadline.saturating_duration_since(Instant::now());
    let _turn = turns.enter(id, left).ok_or(BUSY)?;
    let page = find().ok_or(NO_PAGE)?;
    if moment == Moment::Acted {
        wait_for_action(&page, deadline);
    }
    wait_until_loaded(&page, deadline)?;
    std::fs::create_dir_all(folder)
        .map_err(|error| format!("Could not save the picture: {error}"))?;
    let what = capture_of(full, target);
    if views.is_empty() {
        return Ok(vec![draw(
            &page,
            what,
            folder.join(file_name("current", what)),
            "current",
            deadline,
        )?]);
    }
    views
        .iter()
        .map(|view| {
            draw_as(
                &page,
                *view,
                what,
                folder.join(file_name(view_name(*view), what)),
                deadline,
            )
        })
        .collect()
}

/// [`snapshot_tab`] for a system that cannot lay a page out as a device (macOS):
/// the same turn, waits and files, but the page is drawn as its tab shows it,
/// named for the view the tab is in (`shown`, read in the turn since a view
/// change before it may have replaced the page). What cannot be drawn is refused
/// before anything waits ([`views_to_draw`]).
#[cfg(any(target_os = "macos", test))]
fn snapshot_tab_as_shown<P: Page>(
    turns: &TabTurns,
    id: &str,
    find: impl Fn() -> Option<P>,
    shown: impl Fn() -> Option<DeviceView>,
    folder: &Path,
    request: Request<'_>,
) -> Result<Vec<Shot>, String> {
    let Request {
        views,
        full,
        target,
        moment,
        deadline,
    } = request;
    if moment == Moment::Opened {
        wait_until_opened(&find, deadline)?;
    }
    let left = deadline.saturating_duration_since(Instant::now());
    let _turn = turns.enter(id, left).ok_or(BUSY)?;
    let page = find().ok_or(NO_PAGE)?;
    let drawn = views_to_draw(views, full, shown().ok_or(NO_PAGE)?)?;
    if moment == Moment::Acted {
        wait_for_action(&page, deadline);
    }
    wait_until_loaded(&page, deadline)?;
    std::fs::create_dir_all(folder)
        .map_err(|error| format!("Could not save the picture: {error}"))?;
    let what = capture_of(false, target);
    let view = drawn.first().map_or("current", |view| view_name(*view));
    Ok(vec![draw(
        &page,
        what,
        folder.join(file_name(view, what)),
        view,
        deadline,
    )?])
}

/// What `browser.watch` asks: `frames` pictures `every` ms apart (so a motion is seen over time),
/// and `sample`, a script run just before each picture, which gives the numbers that go with it
/// (positions, speeds). Runs on a local page only, as `browser.eval` does.
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WatchSpec {
    #[serde(default)]
    pub frames: Option<u32>,
    /// Milliseconds between two pictures: a page this slow to draw is watched as fast as it draws.
    #[serde(default)]
    pub every: Option<u64>,
    #[serde(default)]
    pub sample: Option<String>,
}

pub(crate) const WATCH_DEFAULT_FRAMES: u32 = 8;
pub(crate) const WATCH_MAX_FRAMES: u32 = 20;
const WATCH_DEFAULT_EVERY_MS: u64 = 200;
const WATCH_MIN_EVERY_MS: u64 = 50;
const WATCH_MAX_EVERY_MS: u64 = 2_000;
/// The longest a watch is meant to span, from the first picture to the last.
const WATCH_MAX_SPAN_MS: u64 = 20_000;
const WATCH_MAX_SAMPLE: usize = 4_000;
/// All a watch may take, from asking to writing the last file: its span, and each picture's draw.
const WATCH_BUDGET: Duration = Duration::from_secs(WATCH_MAX_SPAN_MS / 1000 + 25);
/// The longest `browser_agent_watch` can run: its budget, then putting the bar back.
pub(crate) const WATCH_WORST: Duration =
    Duration::from_secs(WATCH_BUDGET.as_secs() + RESTORE_ANSWER.as_secs());

impl WatchSpec {
    /// How many pictures and how far apart, checked.
    pub fn plan(&self) -> Result<(u32, Duration), String> {
        let frames = self.frames.unwrap_or(WATCH_DEFAULT_FRAMES);
        let every = self.every.unwrap_or(WATCH_DEFAULT_EVERY_MS);
        if !(2..=WATCH_MAX_FRAMES).contains(&frames) {
            return Err(format!(
                "frames must be a whole number from 2 to {WATCH_MAX_FRAMES}"
            ));
        }
        if !(WATCH_MIN_EVERY_MS..=WATCH_MAX_EVERY_MS).contains(&every) {
            return Err(format!("every must be a whole number of milliseconds from {WATCH_MIN_EVERY_MS} to {WATCH_MAX_EVERY_MS}"));
        }
        if u64::from(frames - 1) * every > WATCH_MAX_SPAN_MS {
            return Err(format!(
                "frames over every must span at most {} seconds",
                WATCH_MAX_SPAN_MS / 1000
            ));
        }
        if self
            .sample
            .as_deref()
            .is_some_and(|script| script.trim().is_empty() || script.len() > WATCH_MAX_SAMPLE)
        {
            return Err(format!(
                "sample must be a non-empty script under {WATCH_MAX_SAMPLE} bytes"
            ));
        }
        Ok((frames, Duration::from_millis(every)))
    }
}

/// One picture of a watch.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchFrame {
    pub index: u32,
    /// When it was taken, in ms from the first: what really was, not what was asked.
    pub at_ms: u64,
    pub path: String,
    pub width: u32,
    pub height: u32,
    /// What `sample` gave just before it, as JSON text.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
}

/// A watch: its pictures in time order, and all of them side by side in one picture, `sheet`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Watched {
    pub frames: Vec<WatchFrame>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sheet: Option<String>,
    /// What to know about it: it stopped early, or the sheet could not be made.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// What `sample` gave, from `Runtime.evaluate`'s answer: its string value, bounded.
fn sampled(answer: Result<String, String>) -> String {
    let mut value = answer
        .ok()
        .and_then(|json| serde_json::from_str::<Value>(&json).ok())
        .and_then(|value| {
            value
                .pointer("/result/value")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .unwrap_or_else(|| "The page did not answer.".to_string());
    super::clip(&mut value, 2_000);
    value
}

/// This tab's folder of pictures.
fn folder_of(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    if !tabs::valid_id(id) {
        return Err(NO_PAGE.to_string());
    }
    let cache = app
        .path()
        .app_cache_dir()
        .map_err(|error| error.to_string())?;
    Ok(cache.join(CACHE_FOLDER).join(id))
}

/// What a call to [`take`] asks for besides the views: the moment, and one
/// element or region instead of the whole page.
pub(crate) struct Ask<'a> {
    pub full: bool,
    pub target: Option<&'a Target>,
    pub moment: Moment,
    /// When the call's time is up: `moment.budget()` from now for a picture of
    /// its own, or what a bigger call (`look.rs`) has left of its own.
    pub deadline: Instant,
}

/// Takes tab `id`'s pictures of `views`, or of the page as it is on screen with none.
pub(crate) fn take(
    app: &AppHandle,
    id: &str,
    views: &[DeviceView],
    want: Ask<'_>,
) -> Result<Vec<Shot>, String> {
    let Ask {
        full,
        target,
        moment,
        deadline,
    } = want;
    if !cfg!(any(windows, target_os = "macos")) {
        return Err(NOT_ON_THIS_SYSTEM.to_string());
    }
    if full && target.is_some() {
        return Err(
            "A picture of one element or region can't also be the whole page; leave out full."
                .to_string(),
        );
    }
    // A page that is still opening is waited for below; any other tab that has no
    // page is named, with the ones there are, not guessed at.
    if moment != Moment::Opened && tabs::page(app, id).is_none() {
        return Err(tabs::missing_tab(id));
    }
    let folder = folder_of(app, id)?;
    let request = Request {
        views,
        full,
        target,
        moment,
        deadline,
    };
    #[cfg(target_os = "macos")]
    let shots = snapshot_tab_as_shown(
        tabs::turns(),
        id,
        || tabs::page(app, id),
        || tabs::shown_view(id),
        &folder,
        request,
    );
    #[cfg(not(target_os = "macos"))]
    let shots = snapshot_tab(tabs::turns(), id, || tabs::page(app, id), &folder, request);
    // Closed while it was drawn: `browser_tab_close` can't wait for the turn.
    if tabs::page(app, id).is_none() {
        forget(app, id);
    }
    shots
}

/// How long the picture that goes with the owner's pick may take: the page is
/// on screen, since they just clicked in it.
const PICK_BUDGET: Duration = Duration::from_secs(8);
/// How many of the owner's pick pictures are kept, each under its own name: one
/// not yet sent must not be drawn over by the next pick.
const PICK_SLOTS: u32 = 6;
static PICKS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

/// The file name of the `count`th pick's picture.
fn pick_file_name(count: u32) -> String {
    format!("pick-{}.png", count % PICK_SLOTS)
}

/// A picture of just the element the owner picked in tab `id`, for the chat that
/// gets the pick: drawn where the page is (it is not scrolled), in the view the
/// tab is in, saved apart from the agent's own pictures. `None` when it could not
/// be drawn (Linux, a page that would not answer, an element that has since gone):
/// the pick still goes to the chat as text, as before.
pub(crate) fn pick_picture(app: &AppHandle, id: &str, selector: &str) -> Option<String> {
    if selector.trim().is_empty() {
        return None;
    }
    let target = Target {
        selector: Some(selector.to_string()),
        keep_scroll: true,
        ..Target::default()
    };
    let want = Ask {
        full: false,
        target: Some(&target),
        moment: Moment::Now,
        deadline: Instant::now() + PICK_BUDGET,
    };
    let shot = match take(app, id, &[], want) {
        Ok(shots) => shots.into_iter().next()?,
        Err(why) => {
            crate::app_log::line("browser.pick_picture_failed", &why);
            return None;
        }
    };
    let count = PICKS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let kept = Path::new(&shot.path).with_file_name(pick_file_name(count));
    std::fs::copy(&shot.path, &kept).ok()?;
    Some(kept.to_string_lossy().into_owned())
}

/// Takes the pictures of a watch, in the tab's turn the caller holds. The first one at once, each
/// next `every` after the one before it was asked for (when a picture takes longer, it is as often
/// as the page draws, and `at_ms` says when each really was). `sample` is a script ready to run
/// (`page_tools::eval_script`). Watchman's own bar is out of every picture.
fn watch_page(
    page: &impl Page,
    frames: u32,
    every: Duration,
    sample: Option<&str>,
    folder: &Path,
    deadline: Instant,
) -> Result<Watched, String> {
    std::fs::create_dir_all(folder)
        .map_err(|error| format!("Could not save the pictures: {error}"))?;
    wait_until_loaded(page, deadline)?;
    let hidden = ask(
        page,
        "Runtime.evaluate",
        &json!({ "expression": chrome_script(false), "returnByValue": true }),
        deadline,
    )
    .is_ok();
    if hidden {
        std::thread::sleep(CHROME_SETTLE);
    }
    let started = Instant::now();
    let mut taken = Vec::new();
    let mut pictures = Vec::new();
    let mut note = None;
    for index in 0..frames {
        if let Some(wait) = (started + every * index).checked_duration_since(Instant::now()) {
            std::thread::sleep(wait);
        }
        let at_ms = started.elapsed().as_millis() as u64;
        let value = sample.map(|script| {
            sampled(ask(
                page,
                "Runtime.evaluate",
                &json!({ "expression": script, "returnByValue": true }),
                deadline,
            ))
        });
        let drawn = ask(
            page,
            "Page.captureScreenshot",
            &capture_params(None),
            deadline,
        )
        .and_then(|answer| picture_of(&answer).ok_or_else(|| NO_PICTURE.to_string()));
        let bytes = match drawn {
            Ok(bytes) => bytes,
            Err(why) => {
                note = Some(format!(
                    "Stopped after {} of {frames} pictures: {why}",
                    taken.len()
                ));
                break;
            }
        };
        let (width, height) = png_size(&bytes).ok_or(NO_PICTURE)?;
        if f64::from(width) < MIN_PICTURE_SIDE || f64::from(height) < MIN_PICTURE_SIDE {
            note = Some(format!(
                "Stopped after {} of {frames} pictures: {}",
                taken.len(),
                no_room(f64::from(width), f64::from(height))
            ));
            break;
        }
        let path = folder.join(format!("watch-{index:02}.png"));
        std::fs::write(&path, &bytes)
            .map_err(|error| format!("Could not save the picture: {error}"))?;
        taken.push(WatchFrame {
            index,
            at_ms,
            path: path.to_string_lossy().into_owned(),
            width,
            height,
            value,
        });
        pictures.push(bytes);
    }
    if hidden {
        let _ = page.command(
            "Runtime.evaluate",
            &json!({ "expression": chrome_script(true), "returnByValue": true }),
            RESTORE_ANSWER,
        );
    }
    if taken.is_empty() {
        return Err(note.unwrap_or_else(|| NO_PICTURE.to_string()));
    }
    let sheet_path = folder.join("watch-sheet.png");
    let made = super::sheet::contact_sheet(&pictures)
        .and_then(|bytes| std::fs::write(&sheet_path, bytes).map_err(|error| error.to_string()));
    let sheet = match made {
        Ok(()) => Some(sheet_path.to_string_lossy().into_owned()),
        Err(why) => {
            let missing = format!("No sheet of them side by side: {why}");
            note = Some(match note {
                Some(earlier) => format!("{earlier} {missing}"),
                None => missing,
            });
            None
        }
    };
    Ok(Watched {
        frames: taken,
        sheet,
        note,
    })
}

/// A watch of tab `id`'s page, in the tab's turn the caller holds. `dev` is the project's own dev URL: with a
/// `sample`, only a local page runs it.
pub(crate) fn watch_in_turn(
    app: &AppHandle,
    id: &str,
    spec: &WatchSpec,
    dev: Option<&url::Url>,
) -> Result<Watched, String> {
    if !cfg!(any(windows, target_os = "macos")) {
        return Err(NOT_ON_THIS_SYSTEM.to_string());
    }
    let (frames, every) = spec.plan()?;
    let page = tabs::page(app, id).ok_or_else(|| tabs::missing_tab(id))?;
    let script = match spec.sample.as_deref() {
        None => None,
        Some(sample) => {
            let url = super::address::address_of(&page)?;
            if !super::page_tools::local_page(&url, dev) {
                return Err(super::page_tools::NEEDS_APPROVAL.to_string());
            }
            Some(super::page_tools::eval_script(
                sample,
                &url.origin().ascii_serialization(),
            ))
        }
    };
    let folder = folder_of(app, id)?;
    watch_page(
        &page,
        frames,
        every,
        script.as_deref(),
        &folder,
        Instant::now() + WATCH_BUDGET,
    )
}

/// `browser.watch`: pictures of tab `id` over time, with what `sample` gives at each. Alone, for a page
/// that moves by itself; after an action it is asked of that action (`browser.pointer`'s `watch`), so it
/// starts the moment the action ends.
#[tauri::command]
pub async fn browser_agent_watch(
    app: AppHandle,
    id: String,
    spec: WatchSpec,
    dev_url: Option<String>,
) -> Result<Watched, String> {
    spec.plan()?;
    let dev = dev_url
        .as_deref()
        .and_then(|url| super::normalize_url(url).ok());
    tauri::async_runtime::spawn_blocking(move || {
        let _turn = tabs::turns()
            .enter(&id, super::agent::ACT_TURN_WAIT)
            .ok_or(BUSY)?;
        watch_in_turn(&app, &id, &spec, dev.as_ref())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// How long the picture of a page that must go under an overlay gets. The page stays shown until it is made, so a slow
/// answer costs a moment of overlay hidden behind the page, never a blank one.
const FREEZE_WAIT: Duration = Duration::from_secs(2);

/// The page as it is drawn now, a PNG's base64, for the tab to show in place of the page while a menu, dialog or notice
/// covers the box (the owner, 2026-11-20: the page went BLANK whenever a notification appeared). The native view sits above
/// every HTML overlay, so one that cannot share the box with it hides it (`src/shared/lib/nativeOverlay.ts`); this is what
/// the box shows meanwhile. Windows through the page's own DevTools `Page.captureScreenshot`, macOS through `takeSnapshot`
/// (`snapshot_mac.rs`), as every picture is; Linux has no tabs. No turn is taken and nothing is written: the picture goes to
/// the window that asked and nowhere else.
pub(crate) fn frozen_picture(app: &AppHandle, id: &str) -> Result<String, String> {
    if !cfg!(any(windows, target_os = "macos")) {
        return Err(NOT_ON_THIS_SYSTEM.to_string());
    }
    let webview = tabs::page(app, id).ok_or_else(|| tabs::missing_tab(id))?;
    let answer = webview.command("Page.captureScreenshot", &capture_params(None), FREEZE_WAIT)?;
    frozen_data(&answer)
}

/// The base64 of the PNG in `Page.captureScreenshot`'s answer; only a real PNG counts, as for every picture.
fn frozen_data(answer: &str) -> Result<String, String> {
    picture_of(answer).ok_or_else(|| "The page gave no picture.".to_string())?;
    let said: Value = serde_json::from_str(answer).map_err(|e| e.to_string())?;
    said.get("data")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| "The page gave no picture.".to_string())
}

/// `browser_tab_picture`: [`frozen_picture`] for the tab's own window. Called by `browserTabs.ts`.
#[tauri::command]
pub async fn browser_tab_picture(app: AppHandle, id: String) -> Result<String, String> {
    tabs::valid_id(&id)
        .then_some(())
        .ok_or_else(|| "A browser tab's id is letters, digits and dashes.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || frozen_picture(&app, &id))
        .await
        .map_err(|e| e.to_string())?
}

/// Mouse coordinates normalized to the page's viewport.
/// Topic: browser screenshots
#[derive(Deserialize, Serialize)]
struct ScreenshotPointer {
    x: f64,
    y: f64,
}

/// The native PNG and optional pointer that the workspace adds to the image.
/// Topic: browser screenshots
#[derive(Serialize)]
pub struct UserScreenshot {
    data: String,
    pointer: Option<ScreenshotPointer>,
}

/// Accepts only a point inside the viewport from the untrusted page.
/// Topic: browser screenshots
fn read_screenshot_pointer(answer: &str) -> Option<ScreenshotPointer> {
    let result: Value = serde_json::from_str(answer).ok()?;
    let point: ScreenshotPointer =
        serde_json::from_value(result.pointer("/result/value")?.clone()).ok()?;
    screenshot_pointer(point.x, point.y)
}

/// Keeps a valid hotspot inside the image for page and hardware coordinates.
/// Topic: browser screenshots
fn screenshot_pointer(x: f64, y: f64) -> Option<ScreenshotPointer> {
    ((0.0..1.0).contains(&x) && (0.0..1.0).contains(&y)).then_some(ScreenshotPointer { x, y })
}

/// The shortcut can see the hardware cursor over any part of the webview,
/// including embedded frames. A toolbar click falls back to the page's point.
/// Topic: browser screenshots
fn native_screenshot_pointer(window: &tauri::Window, page: &Webview) -> Option<ScreenshotPointer> {
    // Window origin, child offset, and cursor all share physical coordinates.
    let cursor = window.cursor_position().ok()?;
    let origin = window.inner_position().ok()?;
    let offset = page.position().ok()?;
    let size = page.size().ok()?;
    screenshot_pointer(
        (cursor.x - f64::from(origin.x) - f64::from(offset.x)) / f64::from(size.width),
        (cursor.y - f64::from(origin.y) - f64::from(offset.y)) / f64::from(size.height),
    )
}

/// Captures the visible page for the owner window's draft, using the same
/// native PNG capture as the tab's frozen view.
/// Topic: browser screenshots
#[tauri::command]
pub async fn browser_tab_capture(
    window: tauri::Window,
    id: String,
) -> Result<UserScreenshot, String> {
    if !tabs::TABS_SUPPORTED {
        return Err(NOT_ON_THIS_SYSTEM.to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let app = window.app_handle();
        let deadline = Instant::now() + PICK_BUDGET;
        let _turn = tabs::turns().enter(&id, PICK_BUDGET).ok_or(BUSY)?;
        let page = tabs::page(app, &id)
            .filter(|page| page.window().label() == window.label())
            .ok_or(NO_PAGE)?;
        // The actual hotspot wins while inside the page. A click on the
        // toolbar instead uses the last pointer position inside the page.
        let pointer = native_screenshot_pointer(&window, &page).or_else(|| {
            page.command(
                "Runtime.evaluate",
                &json!({
                    "expression": "window.__watchmanDesign?.screenshotPointer() ?? null",
                    "returnByValue": true
                }),
                FREEZE_WAIT.min(deadline.saturating_duration_since(Instant::now())),
            )
            .ok()
            .and_then(|answer| read_screenshot_pointer(&answer))
        });
        let answer = ask(
            &page,
            "Page.captureScreenshot",
            &capture_params(None),
            deadline,
        )?;
        Ok(UserScreenshot {
            data: frozen_data(&answer)?,
            pointer,
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Removes a closed tab's pictures. Called by `tabs::browser_tab_close`.
pub(super) fn forget(app: &AppHandle, id: &str) {
    if let Ok(folder) = folder_of(app, id) {
        let _ = std::fs::remove_dir_all(folder);
    }
}

/// `browser.snapshot`: pictures of tab `id`, one per view in `views`, or as it is
/// on screen with none; `full` draws the whole page rather than what fits. Each
/// `browser.open`, `click`, `type` and `read` also comes here, saying which
/// `moment` it is. Called by `useOrchestrationHost.ts`.
#[tauri::command]
pub async fn browser_agent_snapshot(
    app: AppHandle,
    id: String,
    views: Vec<DeviceView>,
    full: bool,
    moment: Option<Moment>,
    target: Option<Target>,
) -> Result<Vec<Shot>, String> {
    let moment = moment.unwrap_or_default();
    if let Some(target) = &target {
        target.check(true)?;
    }
    tauri::async_runtime::spawn_blocking(move || {
        let want = Ask {
            full,
            target: target.as_ref(),
            moment,
            deadline: Instant::now() + moment.budget(),
        };
        take(&app, &id, &views, want)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Only a finite, in-view mouse position can be painted on the screenshot.
    /// Topic: tests
    #[test]
    fn screenshot_pointer_stays_inside_the_viewport() {
        let point = read_screenshot_pointer(r#"{"result":{"value":{"x":0.25,"y":0.75}}}"#).unwrap();
        assert_eq!((point.x, point.y), (0.25, 0.75));
        assert!(read_screenshot_pointer(r#"{"result":{"value":null}}"#).is_none());
        assert!(read_screenshot_pointer(r#"{"result":{"value":{"x":1.1,"y":0.75}}}"#).is_none());
    }
    use std::collections::VecDeque;
    use std::sync::{Arc, Mutex};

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
        assert_eq!(
            capture_params(Some((1280.0, 90_000.0)))["clip"]["height"],
            MAX_FULL_HEIGHT
        );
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

    /// A page answering the commands as a real one does: one layout and one
    /// agent, which whoever sent the last command decides.
    #[derive(Clone, Default)]
    struct FakePage(Arc<Mutex<FakeState>>);

    #[derive(Default)]
    struct FakeState {
        size: Option<(u32, u32)>,
        agent: String,
        log: Vec<String>,
        /// The next answers to the stamp question: (document, ready, leaving),
        /// or `None` for an error between two documents. The last one stays.
        stamps: VecDeque<Option<(&'static str, bool, bool)>>,
        document: &'static str,
        /// These methods time out.
        fails: Vec<&'static str>,
        /// Every command takes its whole wait and times out.
        hangs: bool,
        /// `on_web_page` says no this many times first.
        blank_for: usize,
        /// What `design.js` `region` answers, as its JSON; `None`: the page does not say.
        region: Option<String>,
        /// A picture of a part is cut from the viewport's (macOS), not clipped by the page.
        crops: bool,
        /// How many pixels the viewport's picture has for each CSS px (a Retina screen).
        density: u32,
        /// The `clip` of each `Page.captureScreenshot` that had one.
        clips: Vec<Value>,
        /// Watchman's own bar is hidden in the page now (`design.js` `chrome`).
        bar_hidden: bool,
        /// Whether the bar was hidden at each picture taken.
        bar_hidden_at_pictures: Vec<bool>,
        /// How many times the sample script (`SAMPLE`) has run: it answers that number.
        samples: u32,
        /// This many more pictures are drawn, then each fails; `None`: no limit.
        pictures_left: Option<u32>,
    }

    /// The script a watch's test samples with.
    const SAMPLE: &str = "ball.x";

    impl Page for FakePage {
        fn command(
            &self,
            method: &'static str,
            params: &Value,
            wait: Duration,
        ) -> Result<String, String> {
            let mut state = self.0.lock().unwrap();
            state.log.push(method.to_string());
            if state.hangs {
                drop(state);
                std::thread::sleep(wait);
                return Err(NO_ANSWER.to_string());
            }
            if state.fails.contains(&method) {
                return Err(NO_ANSWER.to_string());
            }
            match method {
                "Emulation.setDeviceMetricsOverride" => {
                    let side = |name: &str| params[name].as_f64().unwrap() as u32;
                    state.size = Some((side("width"), side("height")));
                    Ok("{}".into())
                }
                "Emulation.clearDeviceMetricsOverride" => {
                    state.size = None;
                    Ok("{}".into())
                }
                "Emulation.setUserAgentOverride" => {
                    state.agent = params["userAgent"].as_str().unwrap().to_string();
                    Ok("{}".into())
                }
                "Page.captureScreenshot" if state.pictures_left == Some(0) => {
                    Err(NO_ANSWER.to_string())
                }
                "Page.captureScreenshot" => {
                    if let Some(left) = state.pictures_left.as_mut() {
                        *left -= 1;
                    }
                    let (width, height) = state.size.unwrap_or((800, 600));
                    let line = format!("drawn on {} as {}", state.document, state.agent);
                    state.log.push(line);
                    let hidden = state.bar_hidden;
                    state.bar_hidden_at_pictures.push(hidden);
                    if let Some(clip) = params
                        .get("clip")
                        .filter(|_| params["captureBeyondViewport"] == true)
                    {
                        let side = |name: &str| clip[name].as_f64().unwrap() as u32;
                        state.clips.push(clip.clone());
                        let data = base64::engine::general_purpose::STANDARD
                            .encode(png(side("width"), side("height")));
                        return Ok(json!({ "data": data }).to_string());
                    }
                    let density = state.density.max(1);
                    let bytes = if state.crops {
                        real_png(width * density, height * density)
                    } else {
                        png(width, height)
                    };
                    let data = base64::engine::general_purpose::STANDARD.encode(bytes);
                    Ok(json!({ "data": data }).to_string())
                }
                "Runtime.evaluate" if params["expression"] == SAMPLE => {
                    let value = state.samples.to_string();
                    state.samples += 1;
                    Ok(json!({ "result": { "value": value } }).to_string())
                }
                "Runtime.evaluate"
                    if params["expression"]
                        .as_str()
                        .is_some_and(|text| text.contains("d.chrome(")) =>
                {
                    state.bar_hidden = params["expression"]
                        .as_str()
                        .is_some_and(|text| text.contains("d.chrome(false)"));
                    Ok(json!({ "result": { "value": "ok" } }).to_string())
                }
                "Runtime.evaluate"
                    if params["expression"]
                        .as_str()
                        .is_some_and(|text| text.contains("d.region(")) =>
                {
                    match state.region.clone() {
                        Some(said) => Ok(
                            json!({ "result": { "type": "string", "value": said } }).to_string()
                        ),
                        None => Ok(json!({ "result": {} }).to_string()),
                    }
                }
                "Runtime.evaluate" if params["expression"] == STAMP_QUESTION => {
                    let stamp = if state.stamps.len() > 1 {
                        state.stamps.pop_front().flatten()
                    } else {
                        state.stamps.front().copied().flatten()
                    };
                    let Some((document, ready, leaving)) = stamp else {
                        return Err("Inspected target navigated or closed".to_string());
                    };
                    state.document = document;
                    let page = json!({
                        "href": document,
                        "origin": 1.0,
                        "state": if ready { "complete" } else { "loading" },
                        "leaving": leaving,
                    });
                    Ok(json!({ "result": { "value": page } }).to_string())
                }
                "Runtime.evaluate" => Ok(json!({ "result": { "value": "complete" } }).to_string()),
                _ => Ok("{}".into()),
            }
        }

        fn on_web_page(&self) -> bool {
            let mut state = self.0.lock().unwrap();
            if state.blank_for > 0 {
                state.blank_for -= 1;
                return false;
            }
            true
        }

        fn crops_viewport(&self) -> bool {
            self.0.lock().unwrap().crops
        }
    }

    /// A real, decodable `width` by `height` picture: each pixel's red is its column
    /// and its green its row (mod 256), so a crop can be told by what it holds.
    fn real_png(width: u32, height: u32) -> Vec<u8> {
        let mut pixels = Vec::new();
        for y in 0..height {
            for x in 0..width {
                pixels.extend_from_slice(&[(x % 256) as u8, (y % 256) as u8, 0, 255]);
            }
        }
        let mut out = Vec::new();
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&pixels)
            .unwrap();
        out
    }

    /// A folder of its own for one test's pictures.
    fn folder(test: &str) -> PathBuf {
        let folder =
            std::env::temp_dir().join(format!("watchman-snapshot-{}-{test}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        folder
    }

    fn soon(wait: Duration) -> Instant {
        Instant::now() + wait
    }

    fn request(views: &[DeviceView], moment: Moment, wait: Duration) -> Request<'_> {
        Request {
            views,
            full: false,
            target: None,
            moment,
            deadline: soon(wait),
        }
    }

    /// Finding 3: parallel snapshots of one tab. Fails without the tab's turn:
    /// one's layout is drawn under another's name, or at the tab's own size.
    #[test]
    fn overlapping_pictures_of_a_tab_each_show_their_own_view() {
        let page = FakePage::default();
        let turns = TabTurns::new();
        let saved = folder("overlap");
        let asks: [&[DeviceView]; 5] = [
            &[DeviceView::Phone],
            &[DeviceView::Desktop],
            &[],
            &[DeviceView::Ipad],
            &[DeviceView::IpadLandscape],
        ];
        let shots: Vec<Shot> = std::thread::scope(|scope| {
            let runs: Vec<_> = asks
                .iter()
                .map(|views| {
                    let (page, turns, saved) = (page.clone(), &turns, saved.clone());
                    scope.spawn(move || {
                        let find = || Some(page.clone());
                        snapshot_tab(
                            turns,
                            "tab",
                            find,
                            &saved,
                            request(views, Moment::Now, Duration::from_secs(20)),
                        )
                        .unwrap()
                    })
                })
                .collect();
            runs.into_iter()
                .flat_map(|run| run.join().unwrap())
                .collect()
        });
        assert_eq!(shots.len(), asks.len());
        for shot in shots {
            let expected = match shot.view.as_str() {
                "current" => (800, 600),
                "desktop" => (1280, 800),
                "phone" => (390, 844),
                "ipad" => (820, 1180),
                "ipad-landscape" => (1180, 820),
                other => panic!("{other}"),
            };
            assert_eq!((shot.width, shot.height), expected, "{}", shot.view);
            let file = std::fs::read(&shot.path).unwrap();
            assert_eq!(png_size(&file), Some(expected), "{}", shot.view);
        }
        let state = page.0.lock().unwrap();
        assert_eq!(
            (state.size, state.agent.as_str()),
            (None, ""),
            "the page is put back"
        );
        drop(state);
        let _ = std::fs::remove_dir_all(saved);
    }

    /// Finding 5: a tab in Phone view keeps its mobile agent unless told
    /// otherwise. Fails if a desktop picture sends no agent of its own, or the
    /// override is left on.
    #[test]
    fn a_desktop_picture_is_drawn_as_a_desktop_and_the_agent_is_put_back() {
        for agent in [DESKTOP_AGENT, capture_agent(DeviceView::Desktop)] {
            assert!(
                !["iPhone", "iPad", "Mobile"]
                    .iter()
                    .any(|word| agent.contains(word)),
                "{agent}"
            );
        }
        assert!(capture_agent(DeviceView::Phone).contains("iPhone"));
        let page = FakePage::default();
        let saved = folder("agent");
        let find = || Some(page.clone());
        let shots = snapshot_tab(
            &TabTurns::new(),
            "tab",
            find,
            &saved,
            request(&[DeviceView::Desktop], Moment::Now, Duration::from_secs(5)),
        );
        assert_eq!(shots.unwrap().len(), 1);
        let state = page.0.lock().unwrap();
        let drawn = format!("drawn on  as {DESKTOP_AGENT}");
        assert!(state.log.contains(&drawn), "{:?}", state.log);
        assert_eq!(state.agent, "", "the tab's own agent is back");
        drop(state);
        let _ = std::fs::remove_dir_all(saved);
    }

    /// Finding 7: fails if a set that timed out skips the clear. A busy page can
    /// still apply it later, which left the owner's page at device size.
    #[test]
    fn the_page_is_put_back_whatever_failed() {
        for failing in [
            "Emulation.setDeviceMetricsOverride",
            "Emulation.setUserAgentOverride",
            "Page.captureScreenshot",
        ] {
            let page = FakePage::default();
            page.0.lock().unwrap().fails.push(failing);
            let saved = folder("restore");
            let find = || Some(page.clone());
            let shots = snapshot_tab(
                &TabTurns::new(),
                "tab",
                find,
                &saved,
                request(&[DeviceView::Phone], Moment::Now, Duration::from_secs(5)),
            );
            assert!(shots.is_err(), "{failing}");
            let state = page.0.lock().unwrap();
            let sent_after = |method: &str| {
                let failed = state.log.iter().position(|line| line == failing).unwrap();
                state.log[failed + 1..].iter().any(|line| line == method)
            };
            assert!(
                sent_after("Emulation.clearDeviceMetricsOverride"),
                "{failing}: {:?}",
                state.log
            );
            assert!(
                state.log.ends_with(&[
                    "Emulation.setUserAgentOverride".to_string(),
                    "Emulation.clearDeviceMetricsOverride".to_string(),
                ]),
                "{failing}: {:?}",
                state.log
            );
            assert_eq!(state.size, None, "{failing}");
            drop(state);
            let _ = std::fs::remove_dir_all(saved);
        }
    }

    /// Finding 4: fails if the picture after a click doesn't wait: the old
    /// document answers "complete" until the new one commits.
    #[test]
    fn the_picture_after_a_click_shows_where_it_went() {
        let page = FakePage::default();
        page.0.lock().unwrap().stamps = VecDeque::from([
            Some(("old", true, false)),
            Some(("old", true, true)),
            Some(("old", true, true)),
            None,
            Some(("new", false, false)),
            Some(("new", true, false)),
        ]);
        let saved = folder("click");
        let find = || Some(page.clone());
        let shots = snapshot_tab(
            &TabTurns::new(),
            "tab",
            find,
            &saved,
            request(&[], Moment::Acted, Duration::from_secs(5)),
        );
        assert_eq!(shots.unwrap().len(), 1);
        let state = page.0.lock().unwrap();
        assert!(
            state
                .log
                .iter()
                .any(|line| line.starts_with("drawn on new")),
            "{:?}",
            state.log
        );
        assert!(
            !state
                .log
                .iter()
                .any(|line| line.starts_with("drawn on old")),
            "{:?}",
            state.log
        );
        drop(state);
        let _ = std::fs::remove_dir_all(saved);
    }

    /// Finding 4, the waits themselves. Fails if a leaving, loading or silent page
    /// counts as settled, or is waited for without end.
    #[test]
    fn a_click_is_given_a_short_settle_and_a_bounded_wait_for_a_navigation() {
        let stamp = |ready, leaving| PageStamp {
            href: "a".into(),
            origin: 1.0,
            ready,
            leaving,
        };
        let long = ACTION_SETTLE * 2;
        assert!(!action_is_settled(
            Some(&stamp(true, false)),
            Duration::ZERO,
            Duration::ZERO
        ));
        assert!(action_is_settled(Some(&stamp(true, false)), long, long));
        assert!(!action_is_settled(Some(&stamp(true, true)), long, long));
        assert!(!action_is_settled(Some(&stamp(false, false)), long, long));
        assert!(!action_is_settled(None, long, long));
        for now in [Some(stamp(true, true)), Some(stamp(false, false)), None] {
            assert!(action_is_settled(now.as_ref(), long, NAVIGATION_WAIT));
        }
        // An address that just changed (a client-side route) gets to draw.
        assert!(!action_is_settled(
            Some(&stamp(true, false)),
            Duration::ZERO,
            long
        ));
    }

    #[test]
    fn reads_a_pages_stamp() {
        let page =
            json!({ "href": "http://a/", "origin": 2.5, "state": "complete", "leaving": true });
        let stamp = page_stamp(&json!({ "result": { "value": page } }).to_string()).unwrap();
        assert_eq!(
            stamp,
            PageStamp {
                href: "http://a/".into(),
                origin: 2.5,
                ready: true,
                leaving: true
            }
        );
        assert!(page_stamp(&json!({ "result": { "type": "object" } }).to_string()).is_none());
        assert!(page_stamp("not json").is_none());
    }

    /// Finding 1: fails if a new tab's blank start page is drawn as the page.
    #[test]
    fn a_page_just_opened_is_drawn_once_it_has_left_its_start_page() {
        let page = FakePage::default();
        page.0.lock().unwrap().blank_for = 3;
        let saved = folder("opened");
        let find = || Some(page.clone());
        let shots = snapshot_tab(
            &TabTurns::new(),
            "tab",
            find,
            &saved,
            request(&[], Moment::Opened, Duration::from_secs(5)),
        );
        assert_eq!(shots.unwrap().len(), 1);
        assert_eq!(page.0.lock().unwrap().blank_for, 0);
        let _ = std::fs::remove_dir_all(saved);
    }

    /// Findings 1 and 8: a tab that never gets a page is no picture, in time.
    #[test]
    fn a_tab_that_never_opens_gives_no_picture_in_time() {
        let find = || None::<FakePage>;
        let asked = Instant::now();
        let shots = snapshot_tab(
            &TabTurns::new(),
            "tab",
            find,
            &folder("never"),
            request(&[], Moment::Opened, Duration::from_millis(300)),
        );
        assert_eq!(shots.err().as_deref(), Some(NOT_OPENED));
        assert!(asked.elapsed() < Duration::from_secs(2));
    }

    /// Finding 8: fails if a command gets its own 10 s whatever the call has left.
    #[test]
    fn a_page_that_wont_answer_is_bounded_by_the_calls_budget() {
        let page = FakePage::default();
        page.0.lock().unwrap().hangs = true;
        let find = || Some(page.clone());
        let asked = Instant::now();
        let shots = snapshot_tab(
            &TabTurns::new(),
            "tab",
            find,
            &folder("hung"),
            request(&[], Moment::Now, Duration::from_millis(300)),
        );
        assert_eq!(shots.err().as_deref(), Some(NO_ANSWER));
        assert!(
            asked.elapsed() < Duration::from_secs(3),
            "{:?}",
            asked.elapsed()
        );
    }

    /// Finding 3: a queued picture gives up inside its budget, not after it.
    #[test]
    fn a_picture_queued_behind_a_stuck_one_gives_up_in_time() {
        let turns = TabTurns::new();
        let _held = turns.enter("tab", Duration::ZERO).unwrap();
        let page = FakePage::default();
        let find = || Some(page.clone());
        let shots = snapshot_tab(
            &turns,
            "tab",
            find,
            &folder("queued"),
            request(&[], Moment::Now, Duration::from_millis(100)),
        );
        assert_eq!(shots.err().as_deref(), Some(BUSY));
    }

    #[test]
    fn a_short_or_strange_file_has_no_size() {
        assert_eq!(png_size(b"\x89PNG"), None);
        assert_eq!(png_size(&[0u8; 40]), None);
    }

    #[test]
    fn a_page_is_ready_only_when_it_says_it_has_loaded() {
        let answer =
            |state: &str| json!({ "result": { "type": "string", "value": state } }).to_string();
        assert!(page_is_ready(&answer("complete")));
        assert!(!page_is_ready(&answer("loading")));
        assert!(!page_is_ready(&answer("interactive")));
        assert!(!page_is_ready("{}"));
    }

    #[test]
    fn a_views_file_has_a_fixed_name() {
        for view in [
            DeviceView::Phone,
            DeviceView::Ipad,
            DeviceView::IpadLandscape,
            DeviceView::Desktop,
        ] {
            assert!(view_name(view)
                .chars()
                .all(|c| c.is_ascii_lowercase() || c == '-'));
        }
    }

    // macOS: no `Emulation.*`, so a picture is of the page as its tab shows it.

    fn drawn_as_shown(
        test: &str,
        page: &FakePage,
        shown: DeviceView,
        views: &[DeviceView],
        full: bool,
    ) -> Result<Vec<Shot>, String> {
        let saved = folder(test);
        let find = || Some(page.clone());
        let request = Request {
            views,
            full,
            target: None,
            moment: Moment::Now,
            deadline: soon(Duration::from_secs(5)),
        };
        let shots = snapshot_tab_as_shown(
            &TabTurns::new(),
            "tab",
            find,
            || Some(shown),
            &saved,
            request,
        );
        let _ = std::fs::remove_dir_all(saved);
        shots
    }

    /// FAILS if a view the system can't lay out is answered with a picture
    /// named for it, or a whole page with the page it fits on screen.
    #[test]
    fn a_view_the_tab_is_not_in_and_a_whole_page_are_refused_in_words() {
        let phone = DeviceView::Phone;
        assert_eq!(views_to_draw(&[], false, phone), Ok(vec![]));
        assert_eq!(
            views_to_draw(&[phone, phone], false, phone),
            Ok(vec![phone])
        );
        assert_eq!(
            views_to_draw(&[], true, phone),
            Err(NO_FULL_PAGE.to_string())
        );
        let refused = views_to_draw(&[phone, DeviceView::Ipad], false, phone).unwrap_err();
        assert!(
            refused.contains("phone view") && refused.contains("as ipad"),
            "{refused}"
        );
    }

    /// FAILS if a macOS picture sends an `Emulation.*` command (the web view has
    /// none to answer it) or writes a different file than the Windows one.
    #[test]
    fn a_picture_of_the_tabs_own_view_sends_no_emulation_and_keeps_the_file_name() {
        let page = FakePage::default();
        let shots = drawn_as_shown(
            "shown",
            &page,
            DeviceView::Phone,
            &[DeviceView::Phone],
            false,
        )
        .unwrap();
        assert_eq!(shots.len(), 1);
        assert_eq!(shots[0].view, "phone");
        assert!(shots[0].path.ends_with("phone.png"), "{}", shots[0].path);
        let log = page.0.lock().unwrap().log.clone();
        assert!(
            !log.iter().any(|line| line.starts_with("Emulation.")),
            "{log:?}"
        );
        assert!(
            log.contains(&"Page.captureScreenshot".to_string()),
            "{log:?}"
        );

        let none = FakePage::default();
        let current = drawn_as_shown("current", &none, DeviceView::Desktop, &[], false).unwrap();
        assert_eq!(
            (
                current[0].view.as_str(),
                current[0].path.ends_with("current.png")
            ),
            ("current", true)
        );
    }

    /// FAILS if a refused request still waits for the page or draws it.
    #[test]
    fn a_refused_request_draws_nothing() {
        let page = FakePage::default();
        let refused = drawn_as_shown(
            "refused",
            &page,
            DeviceView::Desktop,
            &[DeviceView::Phone],
            false,
        );
        assert!(refused.unwrap_err().contains("desktop view"));
        let whole = drawn_as_shown("full", &page, DeviceView::Desktop, &[], true);
        assert_eq!(whole.err().as_deref(), Some(NO_FULL_PAGE));
        assert!(
            page.0.lock().unwrap().log.is_empty(),
            "{:?}",
            page.0.lock().unwrap().log
        );
    }

    #[test]
    fn a_tab_with_no_page_or_view_gives_no_picture() {
        let saved = folder("nopage");
        let none = || None::<FakePage>;
        let request = Request {
            views: &[],
            full: false,
            target: None,
            moment: Moment::Now,
            deadline: soon(Duration::from_secs(1)),
        };
        let shots = snapshot_tab_as_shown(
            &TabTurns::new(),
            "tab",
            none,
            || Some(DeviceView::Desktop),
            &saved,
            request,
        );
        assert_eq!(shots.err().as_deref(), Some(NO_PAGE));
    }

    /// What the web view hands back is read back as the DevTools answers the
    /// waits and the picture are written for.
    #[test]
    fn the_web_views_answers_read_as_devtools_answers() {
        assert_eq!(
            stringified("document.readyState"),
            "JSON.stringify(document.readyState)"
        );
        assert!(page_is_ready(
            &evaluate_answer(Some("\"complete\"")).unwrap()
        ));
        assert!(!page_is_ready(
            &evaluate_answer(Some("\"loading\"")).unwrap()
        ));
        assert!(!page_is_ready(&evaluate_answer(None).unwrap()));
        let stamp =
            json!({ "href": "http://a/", "origin": 2.5, "state": "complete", "leaving": false })
                .to_string();
        let read = page_stamp(&evaluate_answer(Some(&stamp)).unwrap()).unwrap();
        assert_eq!(
            read,
            PageStamp {
                href: "http://a/".into(),
                origin: 2.5,
                ready: true,
                leaving: false
            }
        );
        assert!(evaluate_answer(Some("not json")).is_err());

        let bytes = png(390, 844);
        assert_eq!(picture_of(&screenshot_answer(&bytes)), Some(bytes));
        assert!(picture_of(&screenshot_answer(b"<html>")).is_none());
    }

    /// THE PAGE UNDER AN OVERLAY IS A PICTURE, NOT A BLANK BOX: what the tab shows in its place is the base64 of the PNG the
    /// page drew, and only a real PNG counts.
    #[test]
    fn the_picture_a_hidden_page_leaves_is_the_pngs_base64_and_nothing_else() {
        let bytes = png(390, 844);
        let answer = screenshot_answer(&bytes);
        let data = frozen_data(&answer).unwrap();
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(&data)
                .unwrap(),
            bytes
        );
        assert!(
            frozen_data(&screenshot_answer(b"<html>")).is_err(),
            "a page that drew something else gives no picture"
        );
        assert!(frozen_data("not json").is_err());
        assert!(frozen_data("{}").is_err());
    }

    // One element or region.

    fn clip(x: f64, y: f64, width: f64, height: f64) -> Clip {
        Clip {
            x,
            y,
            width,
            height,
        }
    }

    /// FAILS if the margin is not added, the box leaves the page, or a box with
    /// nothing inside the page (or a made-up number) is drawn.
    #[test]
    fn the_clip_is_the_box_and_a_margin_kept_inside_the_page() {
        assert_eq!(
            padded(clip(100.0, 200.0, 50.0, 30.0), 8.0, (1000.0, 3000.0)),
            Some(clip(92.0, 192.0, 66.0, 46.0))
        );
        // At the page's edge the margin stops there.
        assert_eq!(
            padded(clip(2.0, 3.0, 50.0, 30.0), 8.0, (1000.0, 3000.0)),
            Some(clip(0.0, 0.0, 60.0, 41.0))
        );
        assert_eq!(
            padded(clip(990.0, 0.0, 50.0, 30.0), 8.0, (1000.0, 3000.0)),
            Some(clip(982.0, 0.0, 18.0, 38.0))
        );
        // A page that did not say how big it is bounds nothing.
        assert_eq!(
            padded(clip(10.0, 10.0, 20.0, 20.0), 0.0, (0.0, 0.0)),
            Some(clip(10.0, 10.0, 20.0, 20.0))
        );
        for nothing in [
            clip(2000.0, 0.0, 50.0, 30.0),
            clip(0.0, 5000.0, 50.0, 30.0),
            clip(10.0, 10.0, 0.0, 30.0),
            clip(10.0, 10.0, 50.0, -1.0),
            clip(f64::NAN, 0.0, 50.0, 30.0),
            clip(0.0, 0.0, f64::INFINITY, 30.0),
        ] {
            assert_eq!(padded(nothing, 8.0, (1000.0, 3000.0)), None, "{nothing:?}");
        }
        let huge = padded(clip(0.0, 0.0, 9000.0, 40_000.0), 0.0, (9000.0, 40_000.0)).unwrap();
        assert_eq!((huge.width, huge.height), (MAX_PART.0, MAX_PART.1));
        assert_eq!(
            capture_clip_params(clip(1.0, 2.0, 3.0, 4.0))["clip"]["height"],
            4.0
        );
        assert_eq!(
            capture_clip_params(clip(1.0, 2.0, 3.0, 4.0))["captureBeyondViewport"],
            true
        );
    }

    fn by_selector(selector: &str) -> Target {
        Target {
            selector: Some(selector.to_string()),
            ..Target::default()
        }
    }

    #[test]
    fn the_page_is_asked_where_the_target_is_with_its_values_as_literals() {
        let script = region_script(&by_selector("#a\"),alert(1),(\""));
        assert!(
            script.contains(r##"d.region(null,"#a\"),alert(1),(\"",null,null,false)"##),
            "{script}"
        );
        let by_text = Target {
            text: Some("Save".into()),
            ..Target::default()
        };
        assert!(
            region_script(&by_text).contains(r#"d.region(null,null,{"text":"Save"},null,false)"#)
        );
        let rect = Target {
            rect: Some(super::super::Rect {
                x: 1.0,
                y: 2.0,
                width: 30.0,
                height: 40.0,
            }),
            ..Target::default()
        };
        assert!(region_script(&rect)
            .contains(r#"null,null,null,{"x":1,"y":2,"width":30,"height":40},false)"#));
        // The owner's own pick: drawn where it is, the page not moved.
        let kept = Target {
            keep_scroll: true,
            ..by_selector("#card")
        };
        assert!(region_script(&kept).contains(r##"d.region(null,"#card",null,null,true)"##));
    }

    fn said(value: Value) -> String {
        json!({ "result": { "type": "string", "value": value.to_string() } }).to_string()
    }

    #[test]
    fn a_region_is_read_or_its_absence_said_in_words() {
        let region = json!({
            "view": { "x": 40, "y": 300, "width": 200, "height": 120 },
            "page": { "x": 40, "y": 400, "width": 200, "height": 120 },
            "viewport": { "width": 390, "height": 844 },
            "document": { "width": 390, "height": 2000 },
        });
        let got = read_region(&said(region)).unwrap();
        assert_eq!(got.page, clip(40.0, 400.0, 200.0, 120.0));
        assert_eq!(got.viewport.width, 390.0);
        assert!(read_region(&said(
            json!({ "error": "No such element; nothing matches that selector." })
        ))
        .unwrap_err()
        .contains("No such element"));
        let several = json!({ "ambiguous": { "count": 2, "candidates": [
            { "ref": 4, "tag": "button", "text": "Delete", "rect": { "x": 1, "y": 2, "width": 3, "height": 4 } },
            { "ref": 5, "tag": "button", "text": "Delete", "rect": { "x": 1, "y": 9, "width": 3, "height": 4 } },
        ] } });
        let refused = read_region(&said(several)).unwrap_err();
        assert!(
            refused.starts_with("ambiguous:") && refused.contains("\"ref\":5"),
            "{refused}"
        );
        assert!(read_region("{}").is_err());
        assert!(read_region(&said(json!({ "view": 1 }))).is_err());
    }

    /// FAILS if a crop takes the wrong pixels (rows, columns) or changes the colours.
    #[test]
    fn a_crop_keeps_exactly_the_pixels_asked_for() {
        let cropped = crop_png(&real_png(8, 6), 2, 1, 3, 2).unwrap();
        let mut reader = png::Decoder::new(std::io::Cursor::new(&cropped))
            .read_info()
            .unwrap();
        let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
        let frame = reader.next_frame(&mut pixels).unwrap();
        assert_eq!((frame.width, frame.height), (3, 2));
        assert_eq!(&pixels[0..4], &[2, 1, 0, 255]);
        assert_eq!(&pixels[8..12], &[4, 1, 0, 255]);
        assert_eq!(&pixels[12..16], &[2, 2, 0, 255]);
        assert!(
            crop_png(&real_png(8, 6), 6, 1, 3, 2).is_err(),
            "past the right edge"
        );
        assert!(
            crop_png(&real_png(8, 6), 0, 5, 1, 2).is_err(),
            "past the bottom"
        );
        assert!(crop_png(&real_png(8, 6), 0, 0, 0, 2).is_err());
        assert!(crop_png(b"not a picture", 0, 0, 1, 1).is_err());
    }

    /// FAILS if a Retina picture is cut as if it were one pixel per CSS px.
    #[test]
    fn a_crop_is_scaled_to_the_density_of_the_picture() {
        let part = clip(10.0, 20.0, 30.0, 40.0);
        assert_eq!(pixels_of(part, (390, 844), 390.0), Some((10, 20, 30, 40)));
        assert_eq!(pixels_of(part, (780, 1688), 390.0), Some((20, 40, 60, 80)));
        // Cut at the picture's end, never past it.
        assert_eq!(
            pixels_of(clip(380.0, 830.0, 30.0, 40.0), (390, 844), 390.0),
            Some((380, 830, 10, 14))
        );
        assert_eq!(
            pixels_of(clip(500.0, 0.0, 10.0, 10.0), (390, 844), 390.0),
            None
        );
        assert_eq!(pixels_of(part, (390, 844), 0.0), None);
    }

    fn part_region(view: Clip, page: Clip) -> String {
        json!({
            "view": { "x": view.x, "y": view.y, "width": view.width, "height": view.height },
            "page": { "x": page.x, "y": page.y, "width": page.width, "height": page.height },
            "viewport": { "width": 800, "height": 600 },
            "document": { "width": 800, "height": 2000 },
        })
        .to_string()
    }

    /// Windows: the page draws just the clip, in its own coordinates, in each view.
    #[test]
    fn a_picture_of_one_element_is_a_clip_of_the_page_in_each_view() {
        let page = FakePage::default();
        page.0.lock().unwrap().region = Some(part_region(
            clip(40.0, 300.0, 200.0, 120.0),
            clip(40.0, 400.0, 200.0, 120.0),
        ));
        let target = by_selector("#card");
        let saved = folder("part");
        let find = || Some(page.clone());
        let request = Request {
            views: &[DeviceView::Phone, DeviceView::Desktop],
            full: false,
            target: Some(&target),
            moment: Moment::Now,
            deadline: soon(Duration::from_secs(10)),
        };
        let shots = snapshot_tab(&TabTurns::new(), "tab", find, &saved, request).unwrap();
        assert_eq!(
            shots
                .iter()
                .map(|shot| shot.view.as_str())
                .collect::<Vec<_>>(),
            ["phone", "desktop"]
        );
        for shot in &shots {
            assert!(
                shot.path.ends_with(&format!("{}-part.png", shot.view)),
                "{}",
                shot.path
            );
            assert_eq!(
                (shot.width, shot.height),
                (216, 136),
                "40 and 200 plus a margin each side"
            );
            assert_eq!(shot.note, None);
        }
        let state = page.0.lock().unwrap();
        assert_eq!(state.clips.len(), 2);
        assert_eq!(
            (state.clips[0]["x"].as_f64(), state.clips[0]["y"].as_f64()),
            (Some(32.0), Some(392.0))
        );
        assert_eq!(
            (state.size, state.agent.as_str()),
            (None, ""),
            "the page is put back"
        );
        drop(state);
        let _ = std::fs::remove_dir_all(saved);
    }

    /// FAILS if the page's whole picture is written over by a picture of a part.
    #[test]
    fn a_part_is_saved_beside_the_pages_own_picture() {
        assert_eq!(file_name("phone", Capture::Viewport), "phone.png");
        assert_eq!(file_name("phone", Capture::Whole), "phone.png");
        assert_eq!(
            file_name("current", Capture::Part(&Target::default())),
            "current-part.png"
        );
        assert!(matches!(capture_of(true, None), Capture::Whole));
        assert!(matches!(capture_of(false, None), Capture::Viewport));
        let target = by_selector("a");
        assert!(matches!(capture_of(true, Some(&target)), Capture::Part(_)));
    }

    /// FAILS if an ambiguous or missing element is drawn anyway, or still waits
    /// for a picture of nothing.
    #[test]
    fn an_element_that_cannot_be_told_is_answered_not_drawn() {
        let several = json!({ "ambiguous": { "count": 2, "candidates": [
            { "ref": 1, "tag": "b", "text": "Same", "rect": { "x": 0, "y": 0, "width": 5, "height": 5 } },
            { "ref": 2, "tag": "i", "text": "Same", "rect": { "x": 0, "y": 9, "width": 5, "height": 5 } },
        ] } });
        let missing = json!({ "error": "No such element; nothing matches that selector." });
        for (answer, expected) in [(several, "ambiguous:"), (missing, "No such element")] {
            let page = FakePage::default();
            page.0.lock().unwrap().region = Some(answer.to_string());
            let target = by_selector("#x");
            let saved = folder("unclear");
            let find = || Some(page.clone());
            let request = Request {
                views: &[],
                full: false,
                target: Some(&target),
                moment: Moment::Now,
                deadline: soon(Duration::from_secs(5)),
            };
            let error = snapshot_tab(&TabTurns::new(), "tab", find, &saved, request).unwrap_err();
            assert!(error.starts_with(expected), "{error}");
            assert!(!page
                .0
                .lock()
                .unwrap()
                .log
                .contains(&"Page.captureScreenshot".to_string()));
            let _ = std::fs::remove_dir_all(saved);
        }
    }

    /// Watchman's own bar and picker pill sat in the corner of every picture an agent asked for.
    /// FAILS if the bar is in the picture, or is left hidden afterwards, on a good or a failed draw.
    #[test]
    fn watchmans_own_bar_is_left_out_of_a_picture_and_put_back() {
        let page = FakePage::default();
        let saved = folder("bar");
        let find = || Some(page.clone());
        snapshot_tab(
            &TabTurns::new(),
            "tab",
            find,
            &saved,
            request(&[], Moment::Now, Duration::from_secs(5)),
        )
        .unwrap();
        {
            let state = page.0.lock().unwrap();
            assert_eq!(
                state.bar_hidden_at_pictures,
                [true],
                "the bar was in the picture"
            );
            assert!(!state.bar_hidden, "the bar was left hidden");
        }
        let _ = std::fs::remove_dir_all(&saved);

        let failing = FakePage::default();
        failing
            .0
            .lock()
            .unwrap()
            .fails
            .push("Page.captureScreenshot");
        let find = || Some(failing.clone());
        assert!(snapshot_tab(
            &TabTurns::new(),
            "tab",
            find,
            &saved,
            request(&[], Moment::Now, Duration::from_secs(5))
        )
        .is_err());
        assert!(
            !failing.0.lock().unwrap().bar_hidden,
            "the bar was left hidden after a failed picture"
        );
        let _ = std::fs::remove_dir_all(saved);
    }

    /// A page whose pictures are real and small, so a sheet can be made of them.
    fn watched_page() -> FakePage {
        let page = FakePage::default();
        {
            let mut state = page.0.lock().unwrap();
            state.crops = true;
            state.size = Some((64, 48));
        }
        page
    }

    /// The owner's agent could see a game only as one still picture and could not tell whether a ball moved.
    /// FAILS if a watch does not give pictures over time, with what was sampled at each, side by side in one.
    #[test]
    fn a_watch_is_pictures_over_time_with_what_was_sampled_at_each() {
        let page = watched_page();
        let saved = folder("watch");
        let asked = Instant::now();
        let watched = watch_page(
            &page,
            4,
            Duration::from_millis(60),
            Some(SAMPLE),
            &saved,
            soon(Duration::from_secs(10)),
        )
        .unwrap();
        assert!(
            asked.elapsed() >= Duration::from_millis(180),
            "the pictures were not spread over time"
        );
        assert_eq!(watched.frames.len(), 4);
        assert_eq!(
            watched
                .frames
                .iter()
                .map(|frame| frame.value.as_deref())
                .collect::<Vec<_>>(),
            [Some("0"), Some("1"), Some("2"), Some("3")]
        );
        assert_eq!(
            watched
                .frames
                .iter()
                .map(|frame| frame.index)
                .collect::<Vec<_>>(),
            [0, 1, 2, 3]
        );
        for pair in watched.frames.windows(2) {
            assert!(
                pair[1].at_ms >= pair[0].at_ms + 30,
                "{} then {}",
                pair[0].at_ms,
                pair[1].at_ms
            );
        }
        assert!(watched.frames.iter().all(
            |frame| Path::new(&frame.path).exists() && (frame.width, frame.height) == (64, 48)
        ));
        let sheet = watched.sheet.expect("a sheet of them side by side");
        assert_eq!(
            png_size(&std::fs::read(&sheet).unwrap()),
            Some((3 * 64 + 2 * 4, 2 * 48 + 4))
        );
        assert_eq!(watched.note, None);
        let state = page.0.lock().unwrap();
        assert_eq!(
            state.bar_hidden_at_pictures, [true; 4],
            "the bar was in a picture"
        );
        assert!(!state.bar_hidden, "the bar was left hidden");
        drop(state);
        let _ = std::fs::remove_dir_all(saved);
    }

    /// FAILS if a watch that stopped part-way hides it: what it has is given, and why it stopped.
    #[test]
    fn a_watch_that_stops_early_gives_what_it_has_and_says_why() {
        let page = watched_page();
        page.0.lock().unwrap().pictures_left = Some(2);
        let saved = folder("watch-early");
        let watched = watch_page(
            &page,
            5,
            Duration::from_millis(50),
            None,
            &saved,
            soon(Duration::from_secs(10)),
        )
        .unwrap();
        assert_eq!(watched.frames.len(), 2);
        assert!(watched.frames.iter().all(|frame| frame.value.is_none()));
        assert!(
            watched
                .note
                .as_deref()
                .is_some_and(|note| note.starts_with("Stopped after 2 of 5 pictures")),
            "{:?}",
            watched.note
        );

        let none = watched_page();
        none.0.lock().unwrap().pictures_left = Some(0);
        let error = watch_page(
            &none,
            3,
            Duration::from_millis(50),
            None,
            &saved,
            soon(Duration::from_secs(10)),
        )
        .unwrap_err();
        assert!(error.starts_with("Stopped after 0 of 3"), "{error}");
        assert!(
            !none.0.lock().unwrap().bar_hidden,
            "the bar is put back when nothing was drawn"
        );
        let _ = std::fs::remove_dir_all(saved);
    }

    #[test]
    fn a_watch_of_a_page_with_no_room_is_refused_in_words() {
        let page = FakePage::default();
        page.0.lock().unwrap().size = Some((2, 2));
        let saved = folder("watch-speck");
        let error = watch_page(
            &page,
            3,
            Duration::from_millis(50),
            None,
            &saved,
            soon(Duration::from_secs(10)),
        )
        .unwrap_err();
        assert!(error.contains("only 2x2 px"), "{error}");
        let _ = std::fs::remove_dir_all(saved);
    }

    #[test]
    fn what_a_watch_may_ask_is_bounded() {
        let spec = |frames: Option<u32>, every: Option<u64>, sample: Option<&str>| WatchSpec {
            frames,
            every,
            sample: sample.map(str::to_string),
        };
        assert_eq!(
            spec(None, None, None).plan().unwrap(),
            (8, Duration::from_millis(200))
        );
        assert_eq!(
            spec(Some(20), Some(1000), Some("x")).plan().unwrap(),
            (20, Duration::from_millis(1000))
        );
        for bad in [
            spec(Some(1), None, None),
            spec(Some(21), None, None),
            spec(None, Some(49), None),
            spec(None, Some(2001), None),
            spec(Some(20), Some(2000), None),
            spec(None, None, Some("  ")),
            spec(None, None, Some(&"x".repeat(WATCH_MAX_SAMPLE + 1))),
        ] {
            assert!(bad.plan().is_err(), "{bad:?}");
        }
    }

    #[test]
    fn the_scripts_hide_and_show_the_bar_through_the_design_script() {
        assert!(chrome_script(false).contains("d.chrome(false)"));
        assert!(chrome_script(true).contains("d.chrome(true)"));
    }

    /// A hidden tab's page was 1x1 or 2x2 px and the pictures came back that size with no word
    /// of why (2026-11-12). FAILS if a speck is saved and handed back as a picture.
    #[test]
    fn a_picture_with_no_room_is_refused_in_words_not_handed_back_as_a_speck() {
        for (width, height) in [(1, 1), (2, 2), (800, 8)] {
            let page = FakePage::default();
            page.0.lock().unwrap().size = Some((width, height));
            let saved = folder("speck");
            let find = || Some(page.clone());
            let error = snapshot_tab(
                &TabTurns::new(),
                "tab",
                find,
                &saved,
                request(&[], Moment::Now, Duration::from_secs(5)),
            )
            .unwrap_err();
            assert!(
                error.contains(&format!("only {width}x{height} px")),
                "{error}"
            );
            assert!(error.contains("tab is not shown"), "{error}");
            assert!(!saved.join("current.png").exists(), "a speck was saved");
            let _ = std::fs::remove_dir_all(saved);
        }
    }

    /// FAILS if a picture of an element is cut from a page that has no room, or its refusal says nothing.
    #[test]
    fn an_element_in_a_page_with_no_room_is_refused_in_words() {
        let page = FakePage::default();
        page.0.lock().unwrap().region = Some(
            json!({
                "view": { "x": 0, "y": 0, "width": 1, "height": 1 },
                "page": { "x": 0, "y": 0, "width": 1, "height": 1 },
                "viewport": { "width": 1, "height": 1 },
                "document": { "width": 1, "height": 1 },
            })
            .to_string(),
        );
        let target = by_selector("#card");
        let saved = folder("no-room-part");
        let find = || Some(page.clone());
        let request = Request {
            views: &[],
            full: false,
            target: Some(&target),
            moment: Moment::Now,
            deadline: soon(Duration::from_secs(5)),
        };
        let error = snapshot_tab(&TabTurns::new(), "tab", find, &saved, request).unwrap_err();
        assert!(error.contains("only 1x1 px"), "{error}");
        assert!(!page
            .0
            .lock()
            .unwrap()
            .log
            .contains(&"Page.captureScreenshot".to_string()));
        let _ = std::fs::remove_dir_all(saved);
    }

    fn cropped_on_mac(region: String, density: u32) -> (Shot, FakePage) {
        let page = FakePage::default();
        {
            let mut state = page.0.lock().unwrap();
            state.region = Some(region);
            state.crops = true;
            state.density = density;
        }
        let target = by_selector("#card");
        // A folder of its own for every call: the tests that use this run side by side, and one
        // clearing a shared folder while another saves into it lost that picture.
        static CALL: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let call = CALL.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let saved = folder(&format!("cropped-{call}"));
        let find = || Some(page.clone());
        let request = Request {
            views: &[],
            full: false,
            target: Some(&target),
            moment: Moment::Now,
            deadline: soon(Duration::from_secs(5)),
        };
        let shots = snapshot_tab_as_shown(
            &TabTurns::new(),
            "tab",
            find,
            || Some(DeviceView::Desktop),
            &saved,
            request,
        )
        .unwrap();
        let shot = shots.into_iter().next().unwrap();
        let _ = std::fs::remove_dir_all(saved);
        (shot, page)
    }

    /// macOS: the viewport is drawn, then cut to the box in its own pixels.
    #[test]
    fn on_macos_the_part_is_cut_from_the_viewport_picture_at_its_density() {
        let on_screen = part_region(
            clip(40.0, 300.0, 200.0, 120.0),
            clip(40.0, 300.0, 200.0, 120.0),
        );
        let (shot, page) = cropped_on_mac(on_screen.clone(), 1);
        assert_eq!(
            (shot.width, shot.height, shot.view.as_str()),
            (216, 136, "current")
        );
        assert_eq!(shot.note, None);
        let log = page.0.lock().unwrap().log.clone();
        assert!(
            !log.iter().any(|line| line.starts_with("Emulation.")),
            "{log:?}"
        );
        let (retina, _) = cropped_on_mac(on_screen, 2);
        assert_eq!((retina.width, retina.height), (432, 272));
    }

    /// FAILS if a part that runs off the screen is cut silently: the note says so.
    #[test]
    fn on_macos_a_part_off_the_screen_says_so() {
        let low = part_region(
            clip(40.0, 550.0, 200.0, 120.0),
            clip(40.0, 550.0, 200.0, 120.0),
        );
        let (shot, _) = cropped_on_mac(low, 1);
        assert_eq!(shot.note.as_deref(), Some(CUT_OFF));
        assert_eq!(
            (shot.width, shot.height),
            (216, 58),
            "only what is inside the viewport"
        );
    }

    /// FAILS if a second pick's picture takes the name of the first before it is sent,
    /// or the names are not bounded.
    #[test]
    fn each_pick_picture_has_a_name_of_its_own_among_a_few() {
        let names: Vec<String> = (0..PICK_SLOTS).map(pick_file_name).collect();
        let mut unique = names.clone();
        unique.sort();
        unique.dedup();
        assert_eq!(unique.len(), PICK_SLOTS as usize);
        assert_eq!(
            pick_file_name(PICK_SLOTS),
            names[0],
            "the oldest is the first to be reused"
        );
        assert!(names.iter().all(|name| name.starts_with("pick-")
            && name.ends_with(".png")
            && !name.contains('/')));
        assert_ne!(
            pick_file_name(0),
            file_name("current", Capture::Part(&Target::default()))
        );
    }

    #[test]
    fn what_cannot_be_asked_of_a_page_is_refused_before_it_is() {
        assert!(NOT_ON_THIS_SYSTEM.contains("Linux"));
        assert!(Target::default().check(true).is_err());
    }
}
