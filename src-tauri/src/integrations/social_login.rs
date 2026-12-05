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

use std::collections::{BTreeMap, HashMap, HashSet};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Child, Command};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder};
use tungstenite::Message;

const KEYCHAIN_SERVICE: &str = "Watchman connectors";
const SESSION_BUNDLE_USER: &str = "all-social-sessions";
const CDP_TIMEOUT: Duration = Duration::from_secs(3);
const HIDDEN_WEBVIEW_HYDRATE_ATTEMPTS: usize = 10;
const HIDDEN_WEBVIEW_HYDRATE_DELAY: Duration = Duration::from_millis(150);

#[cfg(any(target_os = "macos", test))]
const MACOS_DESKTOP_USER_AGENT: &str =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15";
#[cfg(target_os = "windows")]
const WINDOWS_DESKTOP_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36";
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
const LINUX_DESKTOP_USER_AGENT: &str =
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36";

fn desktop_user_agent() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        MACOS_DESKTOP_USER_AGENT
    }
    #[cfg(target_os = "windows")]
    {
        WINDOWS_DESKTOP_USER_AGENT
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        LINUX_DESKTOP_USER_AGENT
    }
}

/// A browser Watchman can open for signing in to a social connector.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct LoginBrowserOption {
    pub id: String,
    pub label: String,
    pub available: bool,
    pub executable: Option<String>,
}

struct ExternalSession {
    child: Option<Child>,
    port: u16,
    browser_id: String,
    profile_dir: PathBuf,
}

static EXTERNAL_SESSIONS: LazyLock<Mutex<HashMap<String, ExternalSession>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
type SessionCookiesBySite = BTreeMap<String, Vec<SessionCookie>>;

static SESSION_COOKIES_CACHE: LazyLock<Mutex<Option<SessionCookiesBySite>>> =
    LazyLock::new(|| Mutex::new(None));
static POPUP_SEQ: AtomicU64 = AtomicU64::new(1);

fn session_bundle_key(site: Site, profile: &str) -> String {
    format!("{}:{profile}", site.id)
}

#[cfg(not(target_os = "linux"))]
fn find_first_existing(candidates: &[PathBuf]) -> Option<PathBuf> {
    candidates.iter().find(|p| p.is_file()).cloned()
}

#[cfg(target_os = "linux")]
fn find_in_path(names: &[&str]) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        for name in names {
            let full = dir.join(name);
            if full.is_file() {
                return Some(full);
            }
        }
    }
    None
}

fn detect_browser_executable(id: &str) -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME").map(PathBuf::from);
        let rel = match id {
            "chrome" => "Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "brave" => "Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
            "edge" => "Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "chromium" => "Applications/Chromium.app/Contents/MacOS/Chromium",
            _ => return None,
        };
        let mut candidates = vec![PathBuf::from("/").join(rel)];
        if let Some(h) = home {
            candidates.push(h.join(rel));
        }
        find_first_existing(&candidates)
    }
    #[cfg(target_os = "windows")]
    {
        let roots: Vec<PathBuf> = ["PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"]
            .iter()
            .filter_map(std::env::var_os)
            .map(PathBuf::from)
            .collect();
        let rel = match id {
            "chrome" => "Google\\Chrome\\Application\\chrome.exe",
            "brave" => "BraveSoftware\\Brave-Browser\\Application\\brave.exe",
            "edge" => "Microsoft\\Edge\\Application\\msedge.exe",
            "chromium" => "Chromium\\Application\\chrome.exe",
            _ => return None,
        };
        let candidates: Vec<PathBuf> = roots.into_iter().map(|r| r.join(rel)).collect();
        find_first_existing(&candidates)
    }
    #[cfg(target_os = "linux")]
    {
        match id {
            "chrome" => find_in_path(&["google-chrome", "google-chrome-stable"]),
            "brave" => find_in_path(&["brave-browser", "brave"]),
            "edge" => find_in_path(&["microsoft-edge", "microsoft-edge-stable"]),
            "chromium" => find_in_path(&["chromium", "chromium-browser"]),
            _ => None,
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = id;
        None
    }
}

/// Lists installed Chromium browsers on this machine plus Watchman's Built-in WebView.
pub(crate) fn detect_login_browsers() -> Vec<LoginBrowserOption> {
    let specs = [
        ("chrome", "Google Chrome"),
        ("brave", "Brave Browser"),
        ("edge", "Microsoft Edge"),
        ("chromium", "Chromium"),
    ];
    let mut out: Vec<LoginBrowserOption> = specs
        .into_iter()
        .map(|(id, label)| {
            let exe = detect_browser_executable(id);
            LoginBrowserOption {
                id: id.to_string(),
                label: label.to_string(),
                available: exe.is_some(),
                executable: exe.map(|p| p.to_string_lossy().into_owned()),
            }
        })
        .collect();
    out.push(LoginBrowserOption {
        id: "builtin".to_string(),
        label: "Watchman Built-in WebView".to_string(),
        available: true,
        executable: None,
    });
    out
}

/// Resolves a requested browser choice (`None`, `"auto"`, `"chrome"`, `"builtin"`, etc.)
/// against the detected browser list. Never fails — falls back cleanly to `"builtin"`.
fn resolve_browser_choice(
    requested: Option<&str>,
    available: &[LoginBrowserOption],
) -> LoginBrowserOption {
    let req = requested
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase)
        .unwrap_or_else(|| "auto".to_string());
    if req == "builtin" {
        return available
            .iter()
            .find(|b| b.id == "builtin")
            .cloned()
            .unwrap_or_else(|| LoginBrowserOption {
                id: "builtin".to_string(),
                label: "Watchman Built-in WebView".to_string(),
                available: true,
                executable: None,
            });
    }
    if req != "auto" {
        if let Some(chosen) = available
            .iter()
            .find(|b| b.id == req && b.available && b.executable.is_some())
        {
            return chosen.clone();
        }
    }
    if let Some(first_ext) = available
        .iter()
        .find(|b| b.id != "builtin" && b.available && b.executable.is_some())
    {
        return first_ext.clone();
    }
    available
        .iter()
        .find(|b| b.id == "builtin")
        .cloned()
        .unwrap_or_else(|| LoginBrowserOption {
            id: "builtin".to_string(),
            label: "Watchman Built-in WebView".to_string(),
            available: true,
            executable: None,
        })
}

/// Lists login browsers available on this machine for Settings › Connectors.
#[tauri::command]
pub fn social_login_browsers() -> Vec<LoginBrowserOption> {
    detect_login_browsers()
}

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
    Site {
        id: "whatsapp",
        title: "Log in to WhatsApp Web",
        login_url: "https://web.whatsapp.com/",
        home_url: "https://web.whatsapp.com/",
        session_cookies: &["wa_web_lang_pref"],
        research_cookies: &[],
    },
    Site {
        id: "telegram",
        title: "Log in to Telegram Web",
        login_url: "https://web.telegram.org/k/",
        home_url: "https://web.telegram.org/",
        session_cookies: &["stel_ssid", "stel_token"],
        research_cookies: &[],
    },
    Site {
        id: "gmail_web",
        title: "Log in to Gmail",
        login_url: "https://mail.google.com/",
        home_url: "https://mail.google.com/",
        session_cookies: &["SID", "HSID", "SSID"],
        research_cookies: &[],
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

/// A profile id names one connection's browser profile; only [a-z0-9_-] so it is
/// safe both as a window label and as a folder name.
pub(crate) fn clean_profile(profile: &str) -> Result<String, String> {
    let ok = !profile.is_empty()
        && profile.len() <= 64
        && profile
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_');
    if ok {
        Ok(profile.to_string())
    } else {
        Err("profile must be 1-64 characters of a-z, 0-9, - and _".into())
    }
}

fn matches_domain(host: &str, domain: &str) -> bool {
    host == domain
        || (host.len() > domain.len()
            && host.ends_with(domain)
            && host.as_bytes()[host.len() - domain.len() - 1] == b'.')
}

/// Maps an exact or subdomain host to a known social connector site ID.
pub(crate) fn site_for_host(host: &str) -> Option<&'static str> {
    let host = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() {
        return None;
    }
    if matches_domain(&host, "x.com") || matches_domain(&host, "twitter.com") {
        Some("x")
    } else if matches_domain(&host, "linkedin.com") {
        Some("linkedin")
    } else if matches_domain(&host, "reddit.com") {
        Some("reddit")
    } else if matches_domain(&host, "web.whatsapp.com") {
        Some("whatsapp")
    } else if matches_domain(&host, "web.telegram.org") {
        Some("telegram")
    } else if matches_domain(&host, "mail.google.com") {
        Some("gmail_web")
    } else if matches_domain(&host, "youtube.com") {
        Some("youtube")
    } else if matches_domain(&host, "instagram.com") {
        Some("instagram")
    } else if matches_domain(&host, "facebook.com") {
        Some("facebook")
    } else if matches_domain(&host, "tiktok.com") {
        Some("tiktok")
    } else {
        None
    }
}

/// Deterministic 16-byte WebKit data-store identifier for macOS isolation of one
/// social connector profile, derived from `b"watchman-social:" + site + ":" + profile`.
pub(crate) fn macos_store_id(site: &str, profile: &str) -> [u8; 16] {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(b"watchman-social:");
    hasher.update(site.as_bytes());
    hasher.update(b":");
    hasher.update(profile.as_bytes());
    let digest = hasher.finalize();
    let mut id = [0u8; 16];
    id.copy_from_slice(&digest[..16]);
    id
}

/// An isolated connector browser profile mounted by Watchman Browser when opening
/// a configured social domain. Never carries or logs cookies.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ConnectorBrowserProfile {
    pub site: &'static str,
    pub profile: String,
    pub dir: PathBuf,
    pub macos_store_id: [u8; 16],
}

/// Resolves the isolated connector browser profile for `url` if `url` is an
/// http(s) social site with a configured `"login-window"` connector whose
/// profile directory already exists on disk.
pub(crate) fn connector_profile_for_url(
    app: &AppHandle,
    url: &Url,
) -> Option<ConnectorBrowserProfile> {
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let host = url.host_str()?;
    let site_id = site_for_host(host)?;
    let site = Site::parse(site_id).ok()?;
    let profile = crate::connectors::login_profile_for_site(app, site_id)?;
    let profile = clean_profile(&profile).ok()?;
    let dir = profile_dir(app, site, &profile).ok()?;
    if !dir.is_dir() {
        return None;
    }
    Some(ConnectorBrowserProfile {
        site: site.id,
        macos_store_id: macos_store_id(site.id, &profile),
        profile,
        dir,
    })
}

/// Checks whether a profile directory has non-empty IndexedDB or Local Storage
/// data (used by WhatsApp Web and Telegram Web where auth lives in Web Storage).
fn has_non_empty_web_storage(dir: &std::path::Path) -> bool {
    fn walk(path: &std::path::Path, inside_storage: bool, depth: usize) -> bool {
        if depth > 6 {
            return false;
        }
        let Ok(entries) = std::fs::read_dir(path) else {
            return false;
        };
        for entry in entries.flatten() {
            let entry_path = entry.path();
            if let Ok(meta) = entry.metadata() {
                if meta.is_file() {
                    if inside_storage && meta.len() > 0 {
                        return true;
                    }
                } else if meta.is_dir() {
                    let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                    let next_inside = inside_storage
                        || name == "indexeddb"
                        || name == "local storage"
                        || name == "localstorage";
                    if walk(&entry_path, next_inside, depth + 1) {
                        return true;
                    }
                }
            }
        }
        false
    }
    dir.is_dir() && walk(dir, false, 0)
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

/// Whether a cookie's domain belongs to `site` (handles leading dots and related login domains).
fn site_cookie_matches(site: Site, cookie_domain: &str) -> bool {
    let host = cookie_domain
        .trim()
        .trim_start_matches('.')
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if host.is_empty() {
        return false;
    }
    match site.id {
        "x" => matches_domain(&host, "x.com") || matches_domain(&host, "twitter.com"),
        "linkedin" => matches_domain(&host, "linkedin.com"),
        "reddit" => matches_domain(&host, "reddit.com"),
        "whatsapp" => matches_domain(&host, "whatsapp.com"),
        "telegram" => matches_domain(&host, "telegram.org"),
        "gmail_web" => {
            matches_domain(&host, "google.com") || matches_domain(&host, "mail.google.com")
        }
        "youtube" => matches_domain(&host, "youtube.com") || matches_domain(&host, "google.com"),
        "instagram" => matches_domain(&host, "instagram.com"),
        "facebook" => matches_domain(&host, "facebook.com"),
        "tiktok" => matches_domain(&host, "tiktok.com"),
        _ => false,
    }
}

/// Filters and deduplicates cookies for `site`, prioritizing session + research cookies
/// so the persisted credential stays compact on every OS (including Windows Credential Manager).
fn filter_site_cookies(site: Site, cookies: Vec<SessionCookie>) -> Vec<SessionCookie> {
    let mut seen = HashSet::new();
    let mut important = Vec::new();
    for c in cookies {
        if c.name.is_empty() || c.value.is_empty() {
            continue;
        }
        if !site_cookie_matches(site, &c.domain) {
            continue;
        }
        let is_key = site.session_cookies.contains(&c.name.as_str())
            || site.research_cookies.contains(&c.name.as_str());
        if !is_key {
            continue;
        }
        let dedup = (
            c.name.clone(),
            c.domain.trim_start_matches('.').to_ascii_lowercase(),
            c.path.clone(),
        );
        if seen.insert(dedup) {
            important.push(c);
        }
    }
    important
}

fn has_session_cookie(site: Site, cookies: &[SessionCookie]) -> bool {
    cookies.iter().any(|c| {
        site.session_cookies.contains(&c.name.as_str())
            && !c.value.is_empty()
            && site_cookie_matches(site, &c.domain)
    })
}

fn read_session_bundle() -> Result<BTreeMap<String, Vec<SessionCookie>>, String> {
    let mut cached = SESSION_COOKIES_CACHE
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some(map) = cached.as_ref() {
        return Ok(map.clone());
    }
    let map = match crate::vault::get_or_migrate(
        "social_sessions",
        SESSION_BUNDLE_USER,
        KEYCHAIN_SERVICE,
        SESSION_BUNDLE_USER,
    )? {
        Some(raw) => {
            serde_json::from_str::<BTreeMap<String, Vec<SessionCookie>>>(&raw).unwrap_or_default()
        }
        None => BTreeMap::new(),
    };
    *cached = Some(map.clone());
    Ok(map)
}

fn write_session_bundle(map: &BTreeMap<String, Vec<SessionCookie>>) -> Result<(), String> {
    let encoded =
        serde_json::to_string(map).map_err(|e| format!("could not encode social sessions: {e}"))?;
    crate::vault::set("social_sessions", SESSION_BUNDLE_USER, &encoded)?;
    let mut cached = SESSION_COOKIES_CACHE
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    *cached = Some(map.clone());
    Ok(())
}

/// Saves a connector's session/research cookies in the OS credential store (one bundle item
/// shared across all social connectors, kept across app updates/reinstalls like API keys).
fn save_persisted_cookies(
    site: Site,
    profile: &str,
    cookies: &[SessionCookie],
) -> Result<(), String> {
    let filtered = filter_site_cookies(site, cookies.to_vec());
    if filtered.is_empty() {
        return Ok(());
    }
    let mut map = read_session_bundle().unwrap_or_default();
    map.insert(session_bundle_key(site, profile), filtered);
    write_session_bundle(&map)
}

fn load_persisted_cookies(site: Site, profile: &str) -> Result<Option<Vec<SessionCookie>>, String> {
    let map = read_session_bundle()?;
    Ok(map.get(&session_bundle_key(site, profile)).cloned())
}

fn delete_persisted_cookies(site: Site, profile: &str) {
    if let Ok(mut map) = read_session_bundle() {
        if map.remove(&session_bundle_key(site, profile)).is_some() {
            let _ = write_session_bundle(&map);
        }
    }
}

fn pick_free_loopback_port() -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("could not allocate a local debugging port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("could not inspect local port: {e}"))?
        .port();
    drop(listener);
    Ok(port)
}

/// Parses a Chrome DevTools Protocol `Storage.getCookies` or `Network.getAllCookies`
/// JSON response into `Vec<SessionCookie>`. Pure for unit testing.
fn parse_cdp_cookies_response(raw: &str) -> Result<Vec<SessionCookie>, String> {
    let parsed: Value =
        serde_json::from_str(raw).map_err(|e| format!("invalid CDP cookie reply: {e}"))?;
    if let Some(err) = parsed.get("error") {
        let msg = err
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("CDP command failed");
        return Err(msg.to_string());
    }
    let list = parsed
        .pointer("/result/cookies")
        .and_then(Value::as_array)
        .ok_or_else(|| "CDP reply did not include cookies".to_string())?;
    let mut out = Vec::with_capacity(list.len());
    for item in list {
        let name = item.get("name").and_then(Value::as_str).unwrap_or_default();
        let value = item
            .get("value")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if name.is_empty() || value.is_empty() {
            continue;
        }
        out.push(SessionCookie {
            name: name.to_string(),
            value: value.to_string(),
            domain: item
                .get("domain")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
            path: item
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or("/")
                .to_string(),
            secure: item.get("secure").and_then(Value::as_bool).unwrap_or(true),
            http_only: item
                .get("httpOnly")
                .and_then(Value::as_bool)
                .unwrap_or(true),
        });
    }
    Ok(out)
}

fn cdp_ws_url_for_port(port: u16) -> Result<String, String> {
    let list_url = format!("http://127.0.0.1:{port}/json/list");
    if let Ok(resp) = ureq::get(&list_url).timeout(CDP_TIMEOUT).call() {
        if let Ok(text) = resp.into_string() {
            if let Ok(Value::Array(targets)) = serde_json::from_str::<Value>(&text) {
                if let Some(ws) = targets
                    .iter()
                    .find(|t| t.get("type").and_then(Value::as_str) == Some("page"))
                    .or_else(|| targets.first())
                    .and_then(|t| t.get("webSocketDebuggerUrl"))
                    .and_then(Value::as_str)
                {
                    if ws.starts_with("ws://127.0.0.1:") || ws.starts_with("ws://localhost:") {
                        return Ok(ws.to_string());
                    }
                }
            }
        }
    }
    let version_url = format!("http://127.0.0.1:{port}/json/version");
    let resp = ureq::get(&version_url)
        .timeout(CDP_TIMEOUT)
        .call()
        .map_err(|e| format!("could not reach the login browser: {e}"))?;
    let text = resp
        .into_string()
        .map_err(|e| format!("could not read login browser version: {e}"))?;
    let parsed: Value = serde_json::from_str(&text)
        .map_err(|e| format!("login browser returned invalid metadata: {e}"))?;
    let ws = parsed
        .get("webSocketDebuggerUrl")
        .and_then(Value::as_str)
        .ok_or_else(|| "login browser did not expose a local debugger socket".to_string())?;
    if !ws.starts_with("ws://127.0.0.1:") && !ws.starts_with("ws://localhost:") {
        return Err("refusing non-loopback browser debugger socket".into());
    }
    Ok(ws.to_string())
}

fn cdp_call_cookies(ws_url: &str, method: &str) -> Result<Vec<SessionCookie>, String> {
    let (mut socket, _) = tungstenite::connect(ws_url)
        .map_err(|e| format!("could not connect to login browser: {e}"))?;
    let req = serde_json::json!({ "id": 1, "method": method }).to_string();
    socket
        .send(Message::Text(req.into()))
        .map_err(|e| format!("could not query login browser cookies: {e}"))?;
    for _ in 0..12 {
        match socket.read() {
            Ok(Message::Text(text)) => {
                let s = text.as_str();
                if let Ok(v) = serde_json::from_str::<Value>(s) {
                    if v.get("id").and_then(Value::as_u64) == Some(1) {
                        let _ = socket.close(None);
                        return parse_cdp_cookies_response(s);
                    }
                }
            }
            Ok(Message::Ping(p)) => {
                let _ = socket.send(Message::Pong(p));
            }
            Ok(Message::Close(_)) => break,
            Ok(_) => continue,
            Err(e) => return Err(format!("could not read login browser cookies: {e}")),
        }
    }
    let _ = socket.close(None);
    Err("login browser did not return cookies in time".into())
}

fn read_cdp_cookies(port: u16) -> Result<Vec<SessionCookie>, String> {
    let ws_url = cdp_ws_url_for_port(port)?;
    cdp_call_cookies(&ws_url, "Storage.getCookies")
        .or_else(|_| cdp_call_cookies(&ws_url, "Network.getAllCookies"))
}

fn external_session_info(key: &str) -> Option<(u16, String, PathBuf)> {
    let mut map = EXTERNAL_SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
    let mut dead = false;
    let info = if let Some(sess) = map.get_mut(key) {
        if let Some(child) = sess.child.as_mut() {
            if matches!(child.try_wait(), Ok(Some(_))) {
                dead = true;
            }
        }
        if dead {
            None
        } else {
            Some((sess.port, sess.browser_id.clone(), sess.profile_dir.clone()))
        }
    } else {
        None
    };
    if dead {
        map.remove(key);
    }
    info
}

fn close_external_session(key: &str) {
    let removed = {
        let mut map = EXTERNAL_SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
        map.remove(key)
    };
    if let Some(mut sess) = removed {
        if let Ok(ws_url) = cdp_ws_url_for_port(sess.port) {
            if let Ok((mut sock, _)) = tungstenite::connect(&ws_url) {
                let _ = sock.send(Message::Text(r#"{"id":2,"method":"Browser.close"}"#.into()));
                let _ = sock.close(None);
            }
        }
        if let Some(mut child) = sess.child.take() {
            for _ in 0..8 {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(75));
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn read_webview_cookies(
    window: &tauri::WebviewWindow,
    site: Site,
    home: &Url,
) -> Result<Vec<SessionCookie>, String> {
    let fallback_domain = home.host_str().unwrap_or_default().to_string();
    let convert = |list: Vec<tauri::webview::Cookie<'static>>| -> Vec<SessionCookie> {
        list.into_iter()
            .filter(|c| !c.value().is_empty())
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
            .collect()
    };
    let mut collected = window
        .cookies_for_url(home.clone())
        .map(convert)
        .unwrap_or_default();
    if !has_session_cookie(site, &collected) {
        if let Ok(all) = window.cookies() {
            let extra = convert(all);
            collected.extend(extra);
        }
    }
    Ok(collected)
}

fn popup_prefix(site: Site, profile: &str) -> String {
    format!("social-popup-{}-{profile}-", site.id)
}

fn close_site_popups(app: &AppHandle, site: Site, profile: &str) {
    let prefix = popup_prefix(site, profile);
    for (win_label, win) in app.webview_windows() {
        if win_label.starts_with(&prefix) {
            let _ = win.close();
        }
    }
}

fn open_builtin_login_window(
    app: &AppHandle,
    site: Site,
    profile: &str,
    dir: PathBuf,
) -> Result<(), String> {
    let win_label = label(site, profile);
    if let Some(window) = app.get_webview_window(&win_label) {
        let _ = window.unminimize();
        window.show().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
        return Ok(());
    }
    let url = Url::parse(site.login_url).map_err(|e| e.to_string())?;
    let store_id = macos_store_id(site.id, profile);
    let ua = desktop_user_agent();

    let popup_app = app.clone();
    let popup_dir = dir.clone();
    let popup_site = site;
    let popup_profile = profile.to_string();

    WebviewWindowBuilder::new(app, &win_label, WebviewUrl::External(url))
        .title(site.title)
        .inner_size(520.0, 760.0)
        .user_agent(ua)
        .data_directory(dir)
        .data_store_identifier(store_id)
        // Sign-in can pass through the site's own or a single-sign-on page; only https ever loads.
        .on_navigation(|url| url.scheme() == "https")
        // Allow HTTPS OAuth/SSO popups (e.g. "Continue with Google" on LinkedIn/X/Reddit)
        // inside a linked popup sharing the exact same isolated profile & cookie store.
        .on_new_window(move |popup_url, _| {
            if popup_url.scheme() == "https" {
                let seq = POPUP_SEQ.fetch_add(1, Ordering::Relaxed);
                let child_label = format!("social-popup-{}-{popup_profile}-{seq}", popup_site.id);
                let app_clone = popup_app.clone();
                let dir_clone = popup_dir.clone();
                let title = format!("{} — Sign in", popup_site.title);
                std::thread::spawn(move || {
                    let _ = WebviewWindowBuilder::new(
                        &app_clone,
                        &child_label,
                        WebviewUrl::External(popup_url),
                    )
                    .title(title)
                    .inner_size(500.0, 680.0)
                    .user_agent(ua)
                    .data_directory(dir_clone)
                    .data_store_identifier(store_id)
                    .on_navigation(|u| u.scheme() == "https")
                    .build();
                });
            }
            tauri::webview::NewWindowResponse::Deny
        })
        .build()
        .map_err(|e| format!("could not open the log-in window: {e}"))?;
    Ok(())
}

/// Opens (or brings forward) the log-in window for one connection using either the
/// user's selected Chromium browser (isolated profile) or Watchman's Built-in WebView.
/// Returns the browser ID used (`"chrome"`, `"brave"`, `"edge"`, `"chromium"`, or `"builtin"`).
#[tauri::command]
pub async fn social_login_open(
    app: AppHandle,
    site: String,
    profile: String,
    browser: Option<String>,
) -> Result<String, String> {
    let site = Site::parse(&site)?;
    let profile = clean_profile(&profile)?;
    let key = label(site, &profile);

    let dir = profile_dir(&app, site, &profile)?;
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("could not create the session folder: {e}"))?;

    let available = detect_login_browsers();
    let chosen = resolve_browser_choice(browser.as_deref(), &available);

    if chosen.id != "builtin" {
        if let Some(exe) = chosen.executable.as_deref() {
            if let Some((port, active_id, _)) = external_session_info(&key) {
                if active_id == chosen.id {
                    let new_tab = format!("http://127.0.0.1:{port}/json/new?{}", site.login_url);
                    let _ = ureq::put(&new_tab).timeout(CDP_TIMEOUT).call();
                    return Ok(active_id);
                }
                close_external_session(&key);
            }
            let chromium_dir = dir.join("chromium");
            std::fs::create_dir_all(&chromium_dir)
                .map_err(|e| format!("could not create browser profile folder: {e}"))?;
            let port = pick_free_loopback_port()?;
            let mut cmd = Command::new(exe);
            cmd.arg(format!("--user-data-dir={}", chromium_dir.display()))
                .arg(format!("--remote-debugging-port={port}"))
                .arg("--no-first-run")
                .arg("--no-default-browser-check")
                .arg("--new-window")
                .arg(site.login_url);
            let child = cmd
                .spawn()
                .map_err(|e| format!("could not open {}: {e}", chosen.label))?;
            let mut map = EXTERNAL_SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
            map.insert(
                key,
                ExternalSession {
                    child: Some(child),
                    port,
                    browser_id: chosen.id.clone(),
                    profile_dir: chromium_dir,
                },
            );
            return Ok(chosen.id);
        }
    }

    open_builtin_login_window(&app, site, &profile, dir)?;
    Ok("builtin".to_string())
}

/// Whether the member is signed in for that connection. Persists signed-in session
/// cookies into the OS credential store immediately so app updates never wipe them.
#[tauri::command]
pub async fn social_login_status(
    app: AppHandle,
    site: String,
    profile: String,
) -> Result<bool, String> {
    let site = Site::parse(&site)?;
    let profile = clean_profile(&profile)?;
    let key = label(site, &profile);

    // 1. Active external Chrome/Brave/Edge login window (via local CDP).
    if let Some((port, _, chromium_dir)) = external_session_info(&key) {
        let cookies = tauri::async_runtime::spawn_blocking(move || read_cdp_cookies(port))
            .await
            .map_err(|e| format!("cookie check failed: {e}"))
            .and_then(|r| r)
            .unwrap_or_default();
        if has_session_cookie(site, &cookies) {
            let _ = save_persisted_cookies(site, &profile, &cookies);
            return Ok(true);
        }
        if matches!(site.id, "whatsapp" | "telegram") && has_non_empty_web_storage(&chromium_dir) {
            let _ = save_persisted_cookies(site, &profile, &cookies);
            return Ok(true);
        }
        return Ok(false);
    }

    // 2. Open Watchman Built-in WebView window.
    if let Some(window) = app.get_webview_window(&key) {
        let home = Url::parse(site.home_url).map_err(|e| e.to_string())?;
        let cookies = read_webview_cookies(&window, site, &home)?;
        if has_session_cookie(site, &cookies) {
            let _ = save_persisted_cookies(site, &profile, &cookies);
            return Ok(true);
        }
        if matches!(site.id, "whatsapp" | "telegram") {
            if let Ok(dir) = profile_dir(&app, site, &profile) {
                return Ok(has_non_empty_web_storage(&dir));
            }
        }
        return Ok(false);
    }

    // 3. Closed window: check OS Keychain persisted cookies or saved Web Storage.
    if let Ok(Some(saved)) = load_persisted_cookies(site, &profile) {
        if has_session_cookie(site, &saved) {
            return Ok(true);
        }
    }
    if matches!(site.id, "whatsapp" | "telegram") {
        if let Ok(dir) = profile_dir(&app, site, &profile) {
            if has_non_empty_web_storage(&dir) {
                return Ok(true);
            }
        }
    }
    Err("The log-in window is closed. Open it and log in first.".to_string())
}

/// One session cookie, as Inbrowse's `browser_set_cookie` takes it. Never
/// serialized toward the frontend: only `research_engine.rs` sends these, to
/// the memory engine's research store, and this module persists them inside
/// the OS credential store.
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq, Eq)]
pub(crate) struct SessionCookie {
    pub name: String,
    pub value: String,
    pub domain: String,
    pub path: String,
    pub secure: bool,
    pub http_only: bool,
}

fn select_research_cookies(site: Site, cookies: Vec<SessionCookie>) -> Vec<SessionCookie> {
    let mut seen = HashSet::new();
    let mut found = Vec::new();
    for c in cookies {
        if site.research_cookies.contains(&c.name.as_str())
            && !c.value.is_empty()
            && site_cookie_matches(site, &c.domain)
            && seen.insert(c.name.clone())
        {
            found.push(c);
        }
    }
    found
}

/// The cookies research hands to Inbrowse for one connection (the site's
/// `research_cookies`):
/// 1. Live open login window (External Chrome/Brave CDP or Built-in WebView)
/// 2. Persisted OS Keychain bundle (instant, survives every macOS/Windows update)
/// 3. Fallback hidden WebView with macOS hydration retry (migrates pre-Keychain profiles)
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
    let key = label(site, &profile);

    // 1a. Live external browser session via CDP.
    if let Some((port, _, _)) = external_session_info(&key) {
        if let Ok(Ok(cookies)) =
            tauri::async_runtime::spawn_blocking(move || read_cdp_cookies(port)).await
        {
            let found = select_research_cookies(site, cookies.clone());
            if !found.is_empty() {
                let _ = save_persisted_cookies(site, &profile, &cookies);
                return Ok(found);
            }
        }
    }

    // 1b. Live Built-in WebView window.
    let home = Url::parse(site.home_url).map_err(|e| e.to_string())?;
    if let Some(window) = app.get_webview_window(&key) {
        let cookies = read_webview_cookies(&window, site, &home)?;
        let found = select_research_cookies(site, cookies.clone());
        if !found.is_empty() {
            let _ = save_persisted_cookies(site, &profile, &cookies);
            return Ok(found);
        }
    }

    // 2. Persisted OS Keychain cookies (survives app updates and closed windows).
    if let Ok(Some(saved)) = load_persisted_cookies(site, &profile) {
        let found = select_research_cookies(site, saved);
        if !found.is_empty() {
            return Ok(found);
        }
    }

    // 3. Legacy profile fallback: hidden WebView with hydration retry loop so macOS
    // WKWebView has time to load `Cookies.binarycookies` from its WebsiteDataStore.
    let dir = profile_dir(app, site, &profile)?;
    if !dir.is_dir() {
        return Err("There is no saved log-in for this connection. Log in first.".into());
    }
    let hidden = format!("social-read-{}-{profile}", site.id);
    let blank = Url::parse("about:blank").map_err(|e| e.to_string())?;
    let window = WebviewWindowBuilder::new(app, &hidden, WebviewUrl::External(blank))
        .visible(false)
        .user_agent(desktop_user_agent())
        .data_directory(dir)
        .data_store_identifier(macos_store_id(site.id, &profile))
        .build()
        .map_err(|e| format!("could not open the saved log-in: {e}"))?;

    let mut found = Vec::new();
    let mut all_read = Vec::new();
    for attempt in 0..HIDDEN_WEBVIEW_HYDRATE_ATTEMPTS {
        if let Ok(cookies) = read_webview_cookies(&window, site, &home) {
            let matched = select_research_cookies(site, cookies.clone());
            if !matched.is_empty() {
                found = matched;
                all_read = cookies;
                break;
            }
        }
        if attempt + 1 < HIDDEN_WEBVIEW_HYDRATE_ATTEMPTS {
            let _ = tauri::async_runtime::spawn_blocking(|| {
                std::thread::sleep(HIDDEN_WEBVIEW_HYDRATE_DELAY);
            })
            .await;
        }
    }
    let _ = window.destroy();

    if found.is_empty() {
        return Err("The saved log-in has run out. Log in again in Settings › Connectors.".into());
    }
    let _ = save_persisted_cookies(site, &profile, &all_read);
    Ok(found)
}

/// Closes the log-in window (Built-in or external Chromium); harvests & persists any
/// signed-in cookies into the OS credential store first so they survive app updates.
#[tauri::command]
pub async fn social_login_close(
    app: AppHandle,
    site: String,
    profile: String,
) -> Result<(), String> {
    let site = Site::parse(&site)?;
    let profile = clean_profile(&profile)?;
    let key = label(site, &profile);

    if let Some((port, _, _)) = external_session_info(&key) {
        if let Ok(Ok(cookies)) =
            tauri::async_runtime::spawn_blocking(move || read_cdp_cookies(port)).await
        {
            if has_session_cookie(site, &cookies) {
                let _ = save_persisted_cookies(site, &profile, &cookies);
            }
        }
        let close_key = key.clone();
        let _ =
            tauri::async_runtime::spawn_blocking(move || close_external_session(&close_key)).await;
    }

    close_site_popups(&app, site, &profile);
    if let Some(window) = app.get_webview_window(&key) {
        if let Ok(home) = Url::parse(site.home_url) {
            if let Ok(cookies) = read_webview_cookies(&window, site, &home) {
                if has_session_cookie(site, &cookies) {
                    let _ = save_persisted_cookies(site, &profile, &cookies);
                }
            }
        }
        window.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Forgets a connection's session: closes its window, deletes its OS Keychain cookies,
/// and removes its profile folder.
#[tauri::command]
pub async fn social_login_forget(
    app: AppHandle,
    site: String,
    profile: String,
) -> Result<(), String> {
    let site = Site::parse(&site)?;
    let profile = clean_profile(&profile)?;
    let key = label(site, &profile);

    let close_key = key.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || close_external_session(&close_key)).await;
    close_site_popups(&app, site, &profile);
    if let Some(window) = app.get_webview_window(&key) {
        let _ = window.destroy();
    }
    delete_persisted_cookies(site, &profile);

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
        for site in [
            "linkedin",
            "facebook",
            "instagram",
            "tiktok",
            "youtube",
            "whatsapp",
            "telegram",
            "gmail_web",
        ] {
            assert!(
                Site::parse(site).unwrap().research_cookies.is_empty(),
                "{site}"
            );
        }
    }

    #[test]
    fn site_for_host_maps_all_ten_sites_and_subdomains_and_rejects_others() {
        let cases = [
            ("x.com", Some("x")),
            ("mobile.x.com", Some("x")),
            ("twitter.com", Some("x")),
            ("www.twitter.com", Some("x")),
            ("linkedin.com", Some("linkedin")),
            ("www.linkedin.com", Some("linkedin")),
            ("reddit.com", Some("reddit")),
            ("old.reddit.com", Some("reddit")),
            ("web.whatsapp.com", Some("whatsapp")),
            ("sub.web.whatsapp.com", Some("whatsapp")),
            ("web.telegram.org", Some("telegram")),
            ("mail.google.com", Some("gmail_web")),
            ("youtube.com", Some("youtube")),
            ("www.youtube.com", Some("youtube")),
            ("m.youtube.com", Some("youtube")),
            ("instagram.com", Some("instagram")),
            ("www.instagram.com", Some("instagram")),
            ("facebook.com", Some("facebook")),
            ("m.facebook.com", Some("facebook")),
            ("tiktok.com", Some("tiktok")),
            ("www.tiktok.com", Some("tiktok")),
            // Case-insensitive and trailing dot
            ("MAIL.GOOGLE.COM.", Some("gmail_web")),
            ("Web.WhatsApp.Com", Some("whatsapp")),
            // Non-social or lookalike hosts must not match
            ("example.com", None),
            ("notx.com", None),
            ("evil-linkedin.com", None),
            ("google.com", None),
            ("docs.google.com", None),
            ("whatsapp.com", None),
            ("telegram.org", None),
            ("localhost", None),
            ("", None),
        ];
        for (host, expected) in cases {
            assert_eq!(site_for_host(host), expected, "host={host}");
        }
    }

    #[test]
    fn macos_store_id_is_deterministic_and_isolated_per_site_and_profile() {
        let a1 = macos_store_id("whatsapp", "conn-1");
        let a2 = macos_store_id("whatsapp", "conn-1");
        let b = macos_store_id("whatsapp", "conn-2");
        let c = macos_store_id("telegram", "conn-1");
        assert_eq!(a1, a2);
        assert_ne!(a1, b);
        assert_ne!(a1, c);
        assert_ne!(a1, [0u8; 16]);
    }

    #[test]
    fn whatsapp_telegram_gmail_web_sites_have_expected_urls_and_cookies() {
        let wa = Site::parse("whatsapp").unwrap();
        assert_eq!(wa.title, "Log in to WhatsApp Web");
        assert_eq!(wa.login_url, "https://web.whatsapp.com/");
        assert_eq!(wa.home_url, "https://web.whatsapp.com/");
        assert_eq!(wa.session_cookies, &["wa_web_lang_pref"]);

        let tg = Site::parse("telegram").unwrap();
        assert_eq!(tg.title, "Log in to Telegram Web");
        assert_eq!(tg.login_url, "https://web.telegram.org/k/");
        assert_eq!(tg.home_url, "https://web.telegram.org/");
        assert_eq!(tg.session_cookies, &["stel_ssid", "stel_token"]);

        let gm = Site::parse("gmail_web").unwrap();
        assert_eq!(gm.title, "Log in to Gmail");
        assert_eq!(gm.login_url, "https://mail.google.com/");
        assert_eq!(gm.home_url, "https://mail.google.com/");
        assert_eq!(gm.session_cookies, &["SID", "HSID", "SSID"]);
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

    #[test]
    fn detect_login_browsers_always_includes_builtin() {
        let browsers = detect_login_browsers();
        let builtin = browsers
            .iter()
            .find(|b| b.id == "builtin")
            .expect("builtin");
        assert!(builtin.available);
        assert!(builtin.executable.is_none());
    }

    #[test]
    fn resolve_browser_choice_prefers_external_on_auto_and_honors_builtin() {
        let list = vec![
            LoginBrowserOption {
                id: "chrome".into(),
                label: "Google Chrome".into(),
                available: true,
                executable: Some("/Applications/Google Chrome.app".into()),
            },
            LoginBrowserOption {
                id: "brave".into(),
                label: "Brave Browser".into(),
                available: true,
                executable: Some("/Applications/Brave Browser.app".into()),
            },
            LoginBrowserOption {
                id: "builtin".into(),
                label: "Watchman Built-in WebView".into(),
                available: true,
                executable: None,
            },
        ];
        assert_eq!(resolve_browser_choice(None, &list).id, "chrome");
        assert_eq!(resolve_browser_choice(Some("auto"), &list).id, "chrome");
        assert_eq!(resolve_browser_choice(Some("brave"), &list).id, "brave");
        assert_eq!(resolve_browser_choice(Some("builtin"), &list).id, "builtin");
        // Unknown or unavailable falls back to auto (first available external).
        assert_eq!(resolve_browser_choice(Some("edge"), &list).id, "chrome");

        let only_builtin = vec![list[2].clone()];
        assert_eq!(
            resolve_browser_choice(Some("auto"), &only_builtin).id,
            "builtin"
        );
    }

    #[test]
    fn site_cookie_matches_handles_subdomains_leading_dots_and_rejects_lookalikes() {
        let x = Site::parse("x").unwrap();
        assert!(site_cookie_matches(x, ".x.com"));
        assert!(site_cookie_matches(x, "twitter.com"));
        assert!(!site_cookie_matches(x, "notx.com"));

        let li = Site::parse("linkedin").unwrap();
        assert!(site_cookie_matches(li, ".www.linkedin.com"));
        assert!(!site_cookie_matches(li, "evil-linkedin.com"));

        let wa = Site::parse("whatsapp").unwrap();
        assert!(site_cookie_matches(wa, ".web.whatsapp.com"));
        assert!(site_cookie_matches(wa, ".whatsapp.com"));

        let gm = Site::parse("gmail_web").unwrap();
        assert!(site_cookie_matches(gm, ".google.com"));
        assert!(site_cookie_matches(gm, "mail.google.com"));
    }

    #[test]
    fn parse_cdp_cookies_response_extracts_and_filters_research_cookies() {
        let raw = r#"{
            "id": 1,
            "result": {
                "cookies": [
                    {"name": "auth_token", "value": "tok123", "domain": ".x.com", "path": "/", "secure": true, "httpOnly": true},
                    {"name": "ct0", "value": "csrf456", "domain": ".x.com", "path": "/", "secure": true, "httpOnly": false},
                    {"name": "auth_token", "value": "evil", "domain": ".notx.com", "path": "/", "secure": true, "httpOnly": true},
                    {"name": "guest_id", "value": "g1", "domain": ".x.com", "path": "/", "secure": true, "httpOnly": false}
                ]
            }
        }"#;
        let all = parse_cdp_cookies_response(raw).expect("valid cdp json");
        let x = Site::parse("x").unwrap();
        assert!(has_session_cookie(x, &all));
        let research = select_research_cookies(x, all.clone());
        let names: Vec<&str> = research.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, vec!["auth_token", "ct0"]);
        assert_eq!(research[0].domain, ".x.com");
    }

    #[test]
    fn desktop_user_agent_advertises_modern_browser_for_whatsapp() {
        let ua = desktop_user_agent();
        assert!(ua.contains("Safari/"), "UA must include Safari/: {ua}");
        assert!(MACOS_DESKTOP_USER_AGENT.contains("Version/18."));
    }
}
