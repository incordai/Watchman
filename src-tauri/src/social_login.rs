// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Log-in windows for sources that are read through the member's own session
//! (X, LinkedIn).
//!
//! Each connection gets its own browser profile: a window whose data directory
//! is `<app local data>/social-sessions/<site>-<profile>`. The member logs in
//! there; the session stays in that profile on this machine. Watchman asks
//! whether the site's session cookie is present, and for research only
//! (`research_session_cookies`) reads the few named cookies Inbrowse needs:
//! `connectors.rs` connector_test to say whether the member is logged in, and
//! `research_engine.rs` to copy the X connector's into the memory engine's
//! research store (owner decision B, 2026-11-17: the engine reads X with
//! Watchman closed), kept there as plugin keys are. They never reach the
//! frontend or a log.
//!
//! These windows show remote sites. They get no IPC: the capability files grant
//! nothing to remote origins, and no initialisation script is injected.

use std::path::PathBuf;

use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder};

/// A site read through the member's own session.
#[derive(Clone, Copy)]
struct Site {
    id: &'static str,
    title: &'static str,
    login_url: &'static str,
    /// Where the session cookie is read from.
    home_url: &'static str,
    /// Cookies the site sets only for a signed-in member; any one present means signed in.
    session_cookies: &'static [&'static str],
    /// The cookies research reads the site with as the member (the memory
    /// engine hands them to Inbrowse, `research_engine.rs` copies them there);
    /// empty where research does not use the site.
    research_cookies: &'static [&'static str],
}

const SITES: &[Site] = &[
    Site {
        id: "x",
        title: "Log in to X",
        login_url: "https://x.com/i/flow/login",
        home_url: "https://x.com/",
        session_cookies: &["auth_token"],
        research_cookies: &["auth_token", "ct0"],
    },
    Site {
        id: "linkedin",
        title: "Log in to LinkedIn",
        login_url: "https://www.linkedin.com/login",
        home_url: "https://www.linkedin.com/",
        session_cookies: &["li_at"],
        research_cookies: &[],
    },
    Site {
        id: "youtube",
        title: "Log in to YouTube",
        login_url: "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F",
        home_url: "https://www.youtube.com/",
        session_cookies: &["LOGIN_INFO", "SID"],
        research_cookies: &[],
    },
    Site {
        id: "instagram",
        title: "Log in to Instagram",
        login_url: "https://www.instagram.com/accounts/login/",
        home_url: "https://www.instagram.com/",
        session_cookies: &["sessionid"],
        research_cookies: &[],
    },
    Site {
        id: "facebook",
        title: "Log in to Facebook",
        login_url: "https://www.facebook.com/login/",
        home_url: "https://www.facebook.com/",
        session_cookies: &["c_user"],
        research_cookies: &[],
    },
    Site {
        id: "tiktok",
        title: "Log in to TikTok",
        login_url: "https://www.tiktok.com/login",
        home_url: "https://www.tiktok.com/",
        session_cookies: &["sessionid", "sid_tt"],
        research_cookies: &[],
    },
    Site {
        id: "reddit",
        title: "Log in to Reddit",
        login_url: "https://www.reddit.com/login/",
        home_url: "https://www.reddit.com/",
        session_cookies: &["reddit_session"],
        research_cookies: &["reddit_session"],
    },
];

impl Site {
    fn parse(site: &str) -> Result<Self, String> {
        SITES
            .iter()
            .copied()
            .find(|s| s.id == site)
            .ok_or_else(|| format!("unknown site \"{site}\""))
    }
}

/// A profile id names one connection's browser profile; only [a-z0-9-] so it is
/// safe both as a window label and as a folder name.
pub(crate) fn clean_profile(profile: &str) -> Result<String, String> {
    let ok = !profile.is_empty()
        && profile.len() <= 64
        && profile
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    if ok {
        Ok(profile.to_string())
    } else {
        Err("profile must be 1-64 characters of a-z, 0-9 and -".into())
    }
}

fn label(site: Site, profile: &str) -> String {
    format!("social-login-{}-{profile}", site.id)
}

fn profile_dir(app: &AppHandle, site: Site, profile: &str) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("no app data folder: {e}"))?;
    Ok(base
        .join("social-sessions")
        .join(format!("{}-{profile}", site.id)))
}

/// Opens (or brings forward) the log-in window for one connection.
#[tauri::command]
pub async fn social_login_open(
    app: AppHandle,
    site: String,
    profile: String,
) -> Result<(), String> {
    let site = Site::parse(&site)?;
    let profile = clean_profile(&profile)?;
    let label = label(site, &profile);
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.unminimize();
        window.show().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
        return Ok(());
    }
    let dir = profile_dir(&app, site, &profile)?;
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("could not create the session folder: {e}"))?;
    let url = Url::parse(site.login_url).map_err(|e| e.to_string())?;
    WebviewWindowBuilder::new(&app, &label, WebviewUrl::External(url))
        .title(site.title)
        .inner_size(480.0, 720.0)
        .data_directory(dir)
        // Sign-in can pass through the site's own or a single-sign-on page; only https ever loads.
        .on_navigation(|url| url.scheme() == "https")
        .build()
        .map_err(|e| format!("could not open the log-in window: {e}"))?;
    Ok(())
}

/// Whether the member is signed in in that window. Async: on Windows, reading
/// cookies from a synchronous command deadlocks WebView2 (tauri `cookies` docs).
#[tauri::command]
pub async fn social_login_status(
    app: AppHandle,
    site: String,
    profile: String,
) -> Result<bool, String> {
    let site = Site::parse(&site)?;
    let profile = clean_profile(&profile)?;
    let window = app
        .get_webview_window(&label(site, &profile))
        .ok_or_else(|| "The log-in window is closed. Open it and log in first.".to_string())?;
    let home = Url::parse(site.home_url).map_err(|e| e.to_string())?;
    let cookies = window
        .cookies_for_url(home)
        .map_err(|e| format!("could not read the session: {e}"))?;
    Ok(cookies
        .iter()
        .any(|c| site.session_cookies.contains(&c.name()) && !c.value().is_empty()))
}

/// One session cookie, as Inbrowse's `browser_set_cookie` takes it. Never
/// serialized toward the frontend: only `research_engine.rs` sends these, to
/// the memory engine's research store.
#[derive(Clone)]
pub(crate) struct SessionCookie {
    pub name: String,
    pub value: String,
    pub domain: String,
    pub path: String,
    pub secure: bool,
    pub http_only: bool,
}

/// The cookies research hands to Inbrowse for one connection (the site's
/// `research_cookies`), read from its log-in profile at call time. The
/// connection's own window is used when open; otherwise a hidden window on
/// the same profile folder is made for the read and destroyed after it, so
/// the session never leaves its profile except into that one call.
pub(crate) async fn research_session_cookies(
    app: &AppHandle,
    site: &str,
    profile: &str,
) -> Result<Vec<SessionCookie>, String> {
    let site = Site::parse(site)?;
    let profile = clean_profile(profile)?;
    if site.research_cookies.is_empty() {
        return Err(format!("{} is not read by research.", site.id));
    }
    let home = Url::parse(site.home_url).map_err(|e| e.to_string())?;
    let read = |window: &tauri::WebviewWindow| {
        window
            .cookies_for_url(home.clone())
            .map_err(|e| format!("could not read the saved log-in: {e}"))
    };
    let cookies = if let Some(window) = app.get_webview_window(&label(site, &profile)) {
        read(&window)?
    } else {
        let dir = profile_dir(app, site, &profile)?;
        if !dir.is_dir() {
            return Err("There is no saved log-in for this connection. Log in first.".into());
        }
        let hidden = format!("social-read-{}-{profile}", site.id);
        let blank = Url::parse("about:blank").map_err(|e| e.to_string())?;
        let window = WebviewWindowBuilder::new(app, &hidden, WebviewUrl::External(blank))
            .visible(false)
            .data_directory(dir)
            .build()
            .map_err(|e| format!("could not open the saved log-in: {e}"))?;
        let result = read(&window);
        let _ = window.destroy();
        result?
    };
    let fallback_domain = home.host_str().unwrap_or_default().to_string();
    let found: Vec<SessionCookie> = cookies
        .iter()
        .filter(|c| site.research_cookies.contains(&c.name()) && !c.value().is_empty())
        .map(|c| SessionCookie {
            name: c.name().to_string(),
            value: c.value().to_string(),
            domain: c
                .domain()
                .map(str::to_string)
                .unwrap_or_else(|| fallback_domain.clone()),
            path: c.path().unwrap_or("/").to_string(),
            secure: c.secure().unwrap_or(true),
            http_only: c.http_only().unwrap_or(true),
        })
        .collect();
    if found.is_empty() {
        return Err("The saved log-in has run out. Log in again in Settings › Connectors.".into());
    }
    Ok(found)
}

/// Closes the log-in window; the session stays in its profile.
#[tauri::command]
pub async fn social_login_close(
    app: AppHandle,
    site: String,
    profile: String,
) -> Result<(), String> {
    let site = Site::parse(&site)?;
    let profile = clean_profile(&profile)?;
    if let Some(window) = app.get_webview_window(&label(site, &profile)) {
        window.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Forgets a connection's session: closes its window and deletes its profile.
#[tauri::command]
pub async fn social_login_forget(
    app: AppHandle,
    site: String,
    profile: String,
) -> Result<(), String> {
    let site = Site::parse(&site)?;
    let profile = clean_profile(&profile)?;
    if let Some(window) = app.get_webview_window(&label(site, &profile)) {
        let _ = window.destroy();
    }
    let dir = profile_dir(&app, site, &profile)?;
    match std::fs::remove_dir_all(&dir) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("could not remove the saved session: {e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profile_ids_are_safe_for_labels_and_folders() {
        assert!(clean_profile("co-1a2b-x").is_ok());
        for bad in ["", "../etc", "A", "a b", "x/y", &"a".repeat(65)] {
            assert!(clean_profile(bad).is_err(), "{bad:?} should be refused");
        }
    }

    #[test]
    fn only_known_sites_open() {
        assert_eq!(Site::parse("x").unwrap().session_cookies, &["auth_token"]);
        assert_eq!(Site::parse("linkedin").unwrap().session_cookies, &["li_at"]);
        assert!(Site::parse("myspace").is_err());
        assert_eq!(label(Site::parse("x").unwrap(), "p1"), "social-login-x-p1");
    }

    #[test]
    fn research_reads_only_the_named_session_cookies_of_its_sites() {
        assert_eq!(
            Site::parse("x").unwrap().research_cookies,
            &["auth_token", "ct0"]
        );
        assert_eq!(
            Site::parse("reddit").unwrap().research_cookies,
            &["reddit_session"]
        );
        // Sites research does not read hand nothing over.
        for site in ["linkedin", "facebook", "instagram", "tiktok", "youtube"] {
            assert!(
                Site::parse(site).unwrap().research_cookies.is_empty(),
                "{site}"
            );
        }
    }

    #[test]
    fn every_site_is_https_with_a_session_cookie() {
        let mut ids = std::collections::HashSet::new();
        for site in SITES {
            assert!(ids.insert(site.id), "{} listed twice", site.id);
            assert!(
                clean_profile(site.id).is_ok(),
                "{} must be a safe label part",
                site.id
            );
            for url in [site.login_url, site.home_url] {
                assert_eq!(Url::parse(url).unwrap().scheme(), "https", "{url}");
            }
            assert!(
                !site.session_cookies.is_empty(),
                "{} has no session cookie",
                site.id
            );
        }
    }
}
