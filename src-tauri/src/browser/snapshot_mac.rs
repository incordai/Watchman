// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The two commands a picture of a page needs, answered by WKWebView on macOS
//! (`snapshot.rs` `Page for Webview`): `Runtime.evaluate` through
//! `evaluateJavaScript`, `Page.captureScreenshot` through `takeSnapshot`. Written
//! without the DevTools protocol, which WKWebView does not speak; what it cannot
//! do is not faked here but refused up in `snapshot.rs` (`views_to_draw`).
//!
//! WKWebView only answers on the main thread, which `Webview::with_webview`
//! runs its closure on; the answer comes back through a channel, bounded by the
//! caller's wait. The Objective-C is sent through `objc2`'s untyped `msg_send!`
//! (no new crate), and each message is one WebKit or AppKit documents.

use std::ffi::c_void;
use std::sync::mpsc;
use std::time::Duration;

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool};
use objc2::{class, msg_send, ClassType};
use objc2_foundation::NSString;
use serde_json::Value;
use tauri::Webview;

/// `NSBitmapImageFileTypePNG`.
const BITMAP_FILE_TYPE_PNG: usize = 4;

/// `Runtime.evaluate` of a fixed expression: its value as DevTools would answer.
/// A script error (a page between two documents) is an error, as there.
pub(super) fn evaluate(
    webview: &Webview,
    params: &Value,
    wait: Duration,
) -> Result<String, String> {
    let expression = params
        .get("expression")
        .and_then(Value::as_str)
        .ok_or_else(|| "Runtime.evaluate needs an expression.".to_string())?;
    let script = super::stringified(expression);
    let (send, answer) = mpsc::channel::<Result<Option<String>, String>>();
    webview
        .with_webview(move |platform| {
            // SAFETY: on the main thread, where `with_webview` runs this; `inner` is
            // the page's WKWebView, alive for the call.
            let view = unsafe { &*platform.inner().cast::<AnyObject>() };
            let script = NSString::from_str(&script);
            let handler =
                block2::RcBlock::new(move |value: *mut AnyObject, error: *mut AnyObject| {
                    // SAFETY: WebKit passes live objects or nil, for the length of this call.
                    let result = match unsafe { error.as_ref() } {
                        Some(error) => Err(describe(error)),
                        None => Ok(unsafe { value.as_ref() }.and_then(string_of)),
                    };
                    let _ = send.send(result);
                });
            // SAFETY: `evaluateJavaScript:completionHandler:` takes an NSString and a
            // block of (id, NSError *); WebKit copies the block.
            unsafe {
                let _: () =
                    msg_send![view, evaluateJavaScript: &*script, completionHandler: &*handler];
            }
        })
        .map_err(|error| error.to_string())?;
    let said = answer
        .recv_timeout(wait)
        .map_err(|_| super::NO_ANSWER.to_string())??;
    super::evaluate_answer(said.as_deref())
}

/// `Page.captureScreenshot` of the page as it is on screen: a PNG's base64, as
/// DevTools answers it.
pub(super) fn capture(webview: &Webview, wait: Duration) -> Result<String, String> {
    let (send, answer) = mpsc::channel::<Result<Vec<u8>, String>>();
    webview
        .with_webview(move |platform| {
            // SAFETY: as in `evaluate`.
            let view = unsafe { &*platform.inner().cast::<AnyObject>() };
            // SAFETY: a default WKSnapshotConfiguration draws the web view's whole bounds.
            let config: Retained<AnyObject> = unsafe { msg_send![class!(WKSnapshotConfiguration), new] };
            let handler = block2::RcBlock::new(move |image: *mut AnyObject, error: *mut AnyObject| {
                // SAFETY: WebKit passes live objects or nil, for the length of this call.
                let result = match unsafe { image.as_ref() } {
                    Some(image) => png_of(image).ok_or_else(|| "The picture could not be made a PNG.".to_string()),
                    None => Err(unsafe { error.as_ref() }
                        .map_or_else(|| "The page gave no picture.".to_string(), describe)),
                };
                let _ = send.send(result);
            });
            // SAFETY: `takeSnapshotWithConfiguration:completionHandler:` takes the
            // configuration and a block of (NSImage *, NSError *); WebKit copies the block.
            unsafe {
                let _: () = msg_send![view, takeSnapshotWithConfiguration: &*config, completionHandler: &*handler];
            }
        })
        .map_err(|error| error.to_string())?;
    let png = answer
        .recv_timeout(wait)
        .map_err(|_| super::NO_ANSWER.to_string())??;
    Ok(super::screenshot_answer(&png))
}

/// A JavaScript value that came back as a string, as Rust's.
fn string_of(value: &AnyObject) -> Option<String> {
    // SAFETY: `isKindOfClass:` is sent to a live object with a class.
    let is_string: Bool = unsafe { msg_send![value, isKindOfClass: NSString::class()] };
    // SAFETY: it is an NSString, as just asked.
    is_string
        .as_bool()
        .then(|| unsafe { &*(value as *const AnyObject).cast::<NSString>() }.to_string())
}

/// An NSError in words.
fn describe(error: &AnyObject) -> String {
    // SAFETY: every NSError has a `localizedDescription`.
    let said: Option<Retained<NSString>> = unsafe { msg_send![error, localizedDescription] };
    said.map_or_else(
        || "The page could not do that.".to_string(),
        |text| text.to_string(),
    )
}

/// An NSImage as PNG bytes: its TIFF form, read as a bitmap, written as PNG.
fn png_of(image: &AnyObject) -> Option<Vec<u8>> {
    // SAFETY: each message below is AppKit's, sent to the object the one before returned.
    unsafe {
        let tiff: Option<Retained<AnyObject>> = msg_send![image, TIFFRepresentation];
        let bitmap: Option<Retained<AnyObject>> =
            msg_send![class!(NSBitmapImageRep), imageRepWithData: &*tiff?];
        let none: Retained<AnyObject> = msg_send![class!(NSDictionary), dictionary];
        let png: Option<Retained<AnyObject>> =
            msg_send![&*bitmap?, representationUsingType: BITMAP_FILE_TYPE_PNG, properties: &*none];
        let png = png?;
        let length: usize = msg_send![&*png, length];
        let bytes: *const c_void = msg_send![&*png, bytes];
        (!bytes.is_null()).then(|| std::slice::from_raw_parts(bytes.cast::<u8>(), length).to_vec())
    }
}
