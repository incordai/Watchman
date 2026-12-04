// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! `browser.openLocal`: show a page served on this computer in a Watchman
//! browser tab, for a program that runs outside a Watchman agent turn (the
//! owner, 2026-11-17: the Watchman Whiteboard, started by an agent in a plain
//! terminal while Watchman was running, opened in the system browser).
//!
//! Inside an agent turn the agent has `watchman app browser.open`
//! (`control_cli.rs`), which takes any web page and answers the tab's id.
//! This is narrower, because whoever holds the owner token in `runtime.json`
//! can call it with no turn and no person watching: the address must be
//! http(s) on loopback (`localhost`, `127.0.0.0/8`, `[::1]`), with an explicit
//! scheme and no user name or password, so it can show a local page (the
//! board, a dev server) and never send the window to a site on the network.
//! Owner only (`rpc.rs` OWNER_ONLY): a phone or another device never opens
//! pages on the desktop. The tab opens as a clicked link does (`browser.rs`
//! `open_from_runtime`): with `cwd` (the asking program's folder), in that
//! folder's project, else in the Chat page's tabs; without, in the focused
//! Watchman window's active project, or a new tab when no project is open; on
//! Linux in the browser window.

use serde::{Deserialize, Serialize};
use tauri::Url;

use super::actions::app;
use super::rpc::{write_method, ErrorCode, Host, Method, RpcError};

pub const OPEN_LOCAL: &str = "browser.openLocal";

pub fn all() -> Vec<Method> {
    vec![write_method(
        OPEN_LOCAL,
        "Owner only: show a page served on this computer ({url}: http(s) on localhost, 127.0.0.0/8 or [::1]; optional {cwd}: the asker's absolute folder) in a Watchman browser tab of that folder's project, else the Chat page's tabs; without cwd, the active project.",
        open_local,
    )]
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OpenLocal {
    url: String,
    /// The asking program's working folder (the Watchman Whiteboard sends the agent's): the tab opens in that
    /// folder's project, else in the Chat page's tabs (`App.tsx` openBrowserTab, `boardLook.ts` boardPlacement).
    /// Absent: as before. Checked by [`local_folder`].
    #[serde(default)]
    cwd: Option<String>,
}

/// The longest folder `browser.openLocal` takes.
const MAX_FOLDER_CHARS: usize = 4096;

/// The folder an opening is placed by: trimmed, absolute, plain text and not huge; `None` for none or blank.
pub fn local_folder(input: Option<&str>) -> Result<Option<String>, String> {
    let Some(text) = input.map(str::trim).filter(|t| !t.is_empty()) else {
        return Ok(None);
    };
    if text.chars().count() > MAX_FOLDER_CHARS || text.chars().any(char::is_control) {
        return Err("cwd must be a folder path, plain text".into());
    }
    if !std::path::Path::new(text).is_absolute() {
        return Err("cwd must be an absolute folder path".into());
    }
    Ok(Some(text.to_string()))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Opened {
    /// `tab` (Windows, macOS: the window was asked to open a tab) or `window`
    /// (Linux: the browser window).
    shown_in: &'static str,
}

/// The address, if it is an http(s) page on this computer; otherwise why not.
pub fn local_page(input: &str) -> Result<Url, String> {
    let text = input.trim();
    let lower = text.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return Err("url must start with http:// or https://".into());
    }
    let url = Url::parse(text).map_err(|e| format!("{text} is not an address: {e}"))?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err("url must not carry a user name or password".into());
    }
    let loopback = match url.host() {
        Some(url::Host::Domain(name)) => name.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    };
    if !loopback {
        return Err(
            "only a page on this computer opens here (localhost, 127.0.0.0/8 or [::1])".into(),
        );
    }
    Ok(url)
}

fn open_local(host: &dyn Host, params: OpenLocal) -> Result<Opened, RpcError> {
    let url = local_page(&params.url).map_err(|e| RpcError::new(ErrorCode::InvalidParams, e))?;
    let cwd = local_folder(params.cwd.as_deref())
        .map_err(|e| RpcError::new(ErrorCode::InvalidParams, e))?;
    let app = app(host)?;
    let tab = crate::browser::open_from_runtime(app, url, cwd.as_deref())
        .map_err(|e| RpcError::new(ErrorCode::Unavailable, e))?;
    Ok(Opened {
        shown_in: if tab { "tab" } else { "window" },
    })
}

#[cfg(test)]
mod tests {
    use super::super::devices::Access;
    use super::super::rpc::tests::TestHost;
    use super::super::rpc::{call_as, Caller, Registry, OWNER_ONLY};
    use super::*;
    use serde_json::json;

    /// FAILS if a page on the network, another scheme or a URL with a login
    /// gets through: the owner token would then send the window anywhere.
    #[test]
    fn takes_only_http_pages_on_this_computer() {
        for ok in [
            "http://127.0.0.1:47830/#t=TOKEN",
            "http://localhost:5173/app?x=1",
            "HTTP://LOCALHOST:5173/",
            "https://127.0.0.1:47831/",
            "http://127.4.5.6:8080/",
            "https://[::1]:8443/board",
            "  http://127.0.0.1:1/  ",
        ] {
            assert!(local_page(ok).is_ok(), "{ok}");
        }
        for refused in [
            "",
            "127.0.0.1:47830",
            "localhost:5173",
            "https://example.com/",
            "http://10.0.0.2:47830/",
            "http://192.168.1.5:3000/",
            "http://0.0.0.0:3000/",
            "http://localhost.example.com/",
            "http://tauri.localhost/index.html",
            "http://user:pass@127.0.0.1:47830/",
            "http://user@localhost/",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "ftp://127.0.0.1/",
        ] {
            assert!(local_page(refused).is_err(), "{refused:?} was let through");
        }
    }

    fn call(
        host: &TestHost,
        caller: &Caller,
        params: serde_json::Value,
    ) -> Result<serde_json::Value, RpcError> {
        call_as(
            caller,
            OPEN_LOCAL,
            params,
            &Registry::new(all()).unwrap(),
            host,
        )
    }

    #[test]
    fn checks_the_address_before_it_needs_the_app() {
        let host = TestHost::new();
        let bad = call(
            &host,
            &Caller::Owner,
            json!({"url": "https://example.com/"}),
        )
        .unwrap_err();
        assert_eq!(bad.code, ErrorCode::InvalidParams);
        let extra = call(
            &host,
            &Caller::Owner,
            json!({"url": "http://127.0.0.1:1/", "tab": "t1"}),
        );
        assert_eq!(extra.unwrap_err().code, ErrorCode::InvalidParams);
        assert_eq!(
            call(&host, &Caller::Owner, json!({})).unwrap_err().code,
            ErrorCode::InvalidParams
        );
        // A good address with no window to show it in (a test host, `watchman serve`).
        let none = call(
            &host,
            &Caller::Owner,
            json!({"url": "http://127.0.0.1:47830/"}),
        )
        .unwrap_err();
        assert_eq!(none.code, ErrorCode::Unavailable);
    }

    /// THE OWNER, 2026-11-17: the board opened as a standalone page, in no project and not in the Chat page.
    /// The asking agent's working folder rides with the address, so `App.tsx` puts the tab in that folder's project,
    /// else in the Chat page's tabs (`boardLook.ts` boardPlacement). FAILS if a relative folder, one with control
    /// characters or a huge one is taken, or a good absolute one is refused; none is fine (as before).
    #[test]
    fn takes_the_agents_folder_only_as_a_plain_absolute_path() {
        let abs = if cfg!(windows) {
            "C:\\Projects\\app"
        } else {
            "/Users/o/app"
        };
        assert_eq!(local_folder(None), Ok(None));
        assert_eq!(local_folder(Some("   ")), Ok(None));
        assert_eq!(local_folder(Some(abs)), Ok(Some(abs.to_string())));
        assert_eq!(
            local_folder(Some(&format!("  {abs}  "))),
            Ok(Some(abs.to_string()))
        );
        let long = format!("{abs}{}", "x".repeat(5000));
        let two_lines = format!("{abs}\nother");
        for bad in ["relative/dir", "app", two_lines.as_str(), long.as_str()] {
            assert!(local_folder(Some(bad)).is_err(), "{bad:?} was taken");
        }
    }

    /// FAILS if the folder is not checked before the app is needed, or a good one is refused.
    #[test]
    fn a_folder_rides_with_the_address_and_is_checked_first() {
        let host = TestHost::new();
        let abs = if cfg!(windows) {
            "C:\\Projects\\app"
        } else {
            "/Users/o/app"
        };
        let bad = call(
            &host,
            &Caller::Owner,
            json!({"url": "http://127.0.0.1:47830/", "cwd": "relative/dir"}),
        )
        .unwrap_err();
        assert_eq!(bad.code, ErrorCode::InvalidParams);
        // A good folder gets as far as needing a window (none in a test host).
        let none = call(
            &host,
            &Caller::Owner,
            json!({"url": "http://127.0.0.1:47830/", "cwd": abs}),
        )
        .unwrap_err();
        assert_eq!(none.code, ErrorCode::Unavailable);
    }

    /// FAILS if a phone or any added device can open pages on the desktop.
    #[test]
    fn only_the_owner_opens_a_page() {
        assert!(OWNER_ONLY.contains(&OPEN_LOCAL));
        let host = TestHost::new();
        let device = Caller::Device {
            id: "d-1".into(),
            access: Access::Full,
        };
        let refused = call(&host, &device, json!({"url": "http://127.0.0.1:47830/"})).unwrap_err();
        assert_eq!(refused.code, ErrorCode::Forbidden);
        assert!(Registry::new(all()).unwrap().writes(OPEN_LOCAL, &json!({})));
        // Served by the running Watchman, beside every other method.
        let served = Registry::new(super::super::all_methods()).unwrap().list();
        assert!(served.iter().any(|m| m.name == OPEN_LOCAL));
    }
}
