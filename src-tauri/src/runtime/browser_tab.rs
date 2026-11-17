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
//! `open_from_runtime`): in the focused Watchman window's active project, or
//! a new tab when no project is open; on Linux in the browser window.

use serde::{Deserialize, Serialize};
use tauri::Url;

use super::actions::app;
use super::rpc::{write_method, ErrorCode, Host, Method, RpcError};

pub const OPEN_LOCAL: &str = "browser.openLocal";

pub fn all() -> Vec<Method> {
    vec![write_method(
        OPEN_LOCAL,
        "Owner only: show a page served on this computer ({url}: http(s) on localhost, 127.0.0.0/8 or [::1]) in a Watchman browser tab of the active project.",
        open_local,
    )]
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OpenLocal {
    url: String,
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
    let app = app(host)?;
    let tab = crate::browser::open_from_runtime(app, url)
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
