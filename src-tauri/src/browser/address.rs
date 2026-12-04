// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The address a tab's page is at, read without ever panicking.
//!
//! `Webview::url()` on macOS is wry's `url_from_webview`, which unwraps WKWebView's `URL`. WebKit
//! answers nil for a page that has no committed address: while the first navigation is still
//! going, or after one that was refused or failed (a dev server not up yet on `localhost:3000`).
//! That unwrap ran on the main thread inside the event loop and ended the whole app, with no
//! `app.exit` line in `watchman.log` and one entry in `crash-log.json` ("called `Option::unwrap()`
//! on a `None` value", wry-0.55.1 src/wkwebview/mod.rs:1349; 2026-11-13, an agent's `browser.look`
//! of `http://localhost:3000`, 0.3 s after the tab opened). Nothing in Watchman calls
//! `Webview::url()` on a page any more: it asks here, where no address is an answer, not a crash
//! (`no_page_calls_the_webview_url_that_panics` keeps it so).

use tauri::{Url, Webview};

/// What a page with no address yet is told.
pub(crate) const NO_ADDRESS: &str = "The page has no address yet.";

/// How long the main thread has to answer.
#[cfg(target_os = "macos")]
const ANSWER_WITHIN: std::time::Duration = std::time::Duration::from_secs(2);

/// What WebKit answered (`None`: nil, or an empty string) as an address.
fn parse_address(said: Option<&str>) -> Result<Url, String> {
    let text = said
        .filter(|text| !text.is_empty())
        .ok_or_else(|| NO_ADDRESS.to_string())?;
    Url::parse(text).map_err(|error| format!("The page's address is not an address ({error})."))
}

/// Where the page is now; an error, never a panic, when it is not anywhere yet.
/// Called by `look`, `page_tools`, `snapshot` and `tabs`; calls `parse_address`.
#[cfg(target_os = "macos")]
pub(crate) fn address_of(webview: &Webview) -> Result<Url, String> {
    use std::sync::mpsc;

    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2_foundation::NSString;

    let (send, answer) = mpsc::channel::<Option<String>>();
    webview
        .with_webview(move |platform| {
            // SAFETY: on the main thread, where `with_webview` runs this; `inner` is the page's
            // WKWebView, alive for the call.
            let view = unsafe { &*platform.inner().cast::<AnyObject>() };
            // SAFETY: `URL` and `absoluteString` are WebKit's and Foundation's, each answering an
            // object or nil, which is what is asked for here.
            let url: Option<Retained<AnyObject>> = unsafe { msg_send![view, URL] };
            let text: Option<Retained<NSString>> =
                url.and_then(|url| unsafe { msg_send![&*url, absoluteString] });
            let _ = send.send(text.map(|text| text.to_string()));
        })
        .map_err(|error| error.to_string())?;
    let said = answer
        .recv_timeout(ANSWER_WITHIN)
        .map_err(|_| "The page did not answer in time.".to_string())?;
    parse_address(said.as_deref())
}

/// Where the page is now (other systems answer an error themselves).
#[cfg(not(target_os = "macos"))]
pub(crate) fn address_of(webview: &Webview) -> Result<Url, String> {
    parse_address(webview.url().ok().map(|url| url.to_string()).as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_with_no_address_is_an_answer_not_a_crash() {
        assert_eq!(parse_address(None).unwrap_err(), NO_ADDRESS);
        assert_eq!(parse_address(Some("")).unwrap_err(), NO_ADDRESS);
    }

    #[test]
    fn an_address_is_read_as_one() {
        assert_eq!(
            parse_address(Some("http://localhost:3000/"))
                .unwrap()
                .as_str(),
            "http://localhost:3000/"
        );
        assert!(parse_address(Some("not an address"))
            .unwrap_err()
            .contains("not an address"));
    }

    /// The call that ended the app: `Webview::url()` / `WebviewWindow::url()` on a page that may have no
    /// address. Only this file may make it (the non-macOS `address_of`); `payload.url()` of a page-load
    /// event is another type's, and is safe.
    #[test]
    fn no_page_calls_the_webview_url_that_panics() {
        fn sources(dir: &std::path::Path, found: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    sources(&path, found);
                } else if path.extension().is_some_and(|ext| ext == "rs") {
                    found.push(path);
                }
            }
        }
        let mut files = Vec::new();
        sources(
            &std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
            &mut files,
        );
        assert!(
            files.len() > 50,
            "the source folder was not read: {} files",
            files.len()
        );
        let mut offenders = Vec::new();
        for file in files {
            if file.file_name().is_some_and(|name| name == "address.rs") {
                continue;
            }
            let text = std::fs::read_to_string(&file).unwrap();
            for (number, line) in text.lines().enumerate() {
                let code = line.split("//").next().unwrap_or("");
                if code.contains(".url()") && !code.contains("payload.url()") {
                    offenders.push(format!(
                        "{}:{}: {}",
                        file.display(),
                        number + 1,
                        line.trim()
                    ));
                }
            }
        }
        assert!(offenders.is_empty(), "Webview::url() panics on macOS for a page with no address; use browser::address::address_of:\n{}", offenders.join("\n"));
    }
}
