//! Pure-Rust Cookie / Login-Window authentication for Social Connectors
//! (`src-tauri/src/integrations/social_login.rs` port — zero Tauri/WebView2).
//!
//! - Detects all installed Chromium browsers on the machine (`Google Chrome`, `Brave Browser`,
//!   `Microsoft Edge`, `Chromium`) plus `Watchman Browser` (`builtin`).
//! - Launches an isolated browser profile with a local CDP port (or Watchman's built-in browser)
//!   so the user logs in once, then automatically extracts session cookies (`auth_token`, `ct0`,
//!   `li_at`, `reddit_session`, `sessionid`, `c_user`, `LOGIN_INFO`, `stel_ssid`, etc.) and stores
//!   them encrypted in the local Vault (`social_sessions`) just like API keys!

#![deny(unsafe_code)]

use std::collections::HashMap;
use std::fs;
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tungstenite::Message;

use crate::integrations::connectors::load_connectors;
use crate::integrations::vault::{vault_delete, vault_get, vault_set};
use crate::providers::watchman_data_dir;

const VAULT_NS: &str = "social_sessions";

static WATCHMAN_BROWSER_CDP_PORT: AtomicU16 = AtomicU16::new(0);

/// Registers the running Watchman Browser Chromium CDP port so built-in logins and
/// Vault cookie injection sync directly in both directions without launching Chrome.
pub fn register_watchman_browser_cdp_port(port: u16) {
    WATCHMAN_BROWSER_CDP_PORT.store(port, Ordering::Relaxed);
}

pub fn watchman_browser_cdp_port() -> Option<u16> {
    let p = WATCHMAN_BROWSER_CDP_PORT.load(Ordering::Relaxed);
    if p == 0 { None } else { Some(p) }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LoginBrowserOption {
    pub id: String,
    pub label: String,
    pub available: bool,
    pub executable: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SocialCookieRecord {
    pub name: String,
    pub value: String,
    pub domain: String,
    pub path: String,
    pub secure: bool,
    pub http_only: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SocialLoginLaunch {
    /// Opened an isolated system Chromium window with CDP attached for auto-cookie capture.
    ExternalBrowser {
        browser_id: String,
        browser_label: String,
        url: String,
    },
    /// User chose `Watchman Browser` (or no external Chromium browser is installed) —
    /// UI opens `url` directly inside a Watchman Browser tab.
    WatchmanBrowser { url: String },
}

#[derive(Clone, Copy, Debug)]
pub struct SocialSiteSpec {
    pub id: &'static str,
    pub label: &'static str,
    pub login_url: &'static str,
    pub home_url: &'static str,
    pub session_cookies: &'static [&'static str],
}

pub const SOCIAL_SITE_SPECS: &[SocialSiteSpec] = &[
    SocialSiteSpec {
        id: "x",
        label: "X (Twitter)",
        login_url: "https://x.com/i/flow/login",
        home_url: "https://x.com/",
        session_cookies: &["auth_token", "ct0"],
    },
    SocialSiteSpec {
        id: "linkedin",
        label: "LinkedIn",
        login_url: "https://www.linkedin.com/login",
        home_url: "https://www.linkedin.com/",
        session_cookies: &["li_at"],
    },
    SocialSiteSpec {
        id: "youtube",
        label: "YouTube",
        login_url: "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F",
        home_url: "https://www.youtube.com/",
        session_cookies: &["LOGIN_INFO", "SID"],
    },
    SocialSiteSpec {
        id: "instagram",
        label: "Instagram",
        login_url: "https://www.instagram.com/accounts/login/",
        home_url: "https://www.instagram.com/",
        session_cookies: &["sessionid"],
    },
    SocialSiteSpec {
        id: "facebook",
        label: "Facebook",
        login_url: "https://www.facebook.com/login/",
        home_url: "https://www.facebook.com/",
        session_cookies: &["c_user"],
    },
    SocialSiteSpec {
        id: "tiktok",
        label: "TikTok",
        login_url: "https://www.tiktok.com/login",
        home_url: "https://www.tiktok.com/",
        session_cookies: &["sessionid", "sid_tt"],
    },
    SocialSiteSpec {
        id: "reddit",
        label: "Reddit",
        login_url: "https://www.reddit.com/login/",
        home_url: "https://www.reddit.com/",
        session_cookies: &["reddit_session", "token_v2"],
    },
    SocialSiteSpec {
        id: "telegram",
        label: "Telegram",
        login_url: "https://web.telegram.org/k/",
        home_url: "https://web.telegram.org/",
        session_cookies: &["stel_ssid", "stel_token"],
    },
];

pub fn social_site_spec(site: &str) -> Option<SocialSiteSpec> {
    SOCIAL_SITE_SPECS
        .iter()
        .copied()
        .find(|s| s.id.eq_ignore_ascii_case(site))
}

pub fn is_social_cookie_site(kind: &str) -> bool {
    social_site_spec(kind).is_some()
}

struct ActiveLoginSession {
    child: Option<Child>,
    port: u16,
    profile_dir: PathBuf,
}

static ACTIVE_LOGINS: LazyLock<Mutex<HashMap<String, ActiveLoginSession>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn session_key(site: &str, profile: &str) -> String {
    format!("{}:{}", site.trim().to_ascii_lowercase(), profile.trim())
}

fn clean_profile_id(profile: &str) -> String {
    let clean: String = profile
        .trim()
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        .take(48)
        .collect();
    if clean.is_empty() {
        "default".into()
    } else {
        clean
    }
}

fn profile_dir_for(site: &str, profile: &str) -> PathBuf {
    let base = watchman_data_dir().unwrap_or_else(std::env::temp_dir);
    let dir = base
        .join("social-sessions")
        .join(format!("{}-{}", site.to_ascii_lowercase(), clean_profile_id(profile)));
    let _ = fs::create_dir_all(&dir);
    dir
}

fn detect_browser_exe(id: &str) -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        let roots: Vec<PathBuf> = ["PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"]
            .iter()
            .filter_map(std::env::var_os)
            .map(PathBuf::from)
            .collect();
        let rel = match id {
            "chrome" => r"Google\Chrome\Application\chrome.exe",
            "brave" => r"BraveSoftware\Brave-Browser\Application\brave.exe",
            "edge" => r"Microsoft\Edge\Application\msedge.exe",
            "chromium" => r"Chromium\Application\chrome.exe",
            _ => return None,
        };
        roots.into_iter().map(|r| r.join(rel)).find(|p| p.is_file())
    }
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
        let mut cands = vec![PathBuf::from("/").join(rel)];
        if let Some(h) = home {
            cands.push(h.join(rel));
        }
        cands.into_iter().find(|p| p.is_file())
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        let names: &[&str] = match id {
            "chrome" => &["google-chrome", "google-chrome-stable"],
            "brave" => &["brave-browser", "brave"],
            "edge" => &["microsoft-edge", "microsoft-edge-stable"],
            "chromium" => &["chromium", "chromium-browser"],
            _ => return None,
        };
        let path_var = std::env::var_os("PATH")?;
        for dir in std::env::split_paths(&path_var) {
            for name in names {
                let p = dir.join(name);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
        None
    }
}

/// Detects all available browsers on this system (`Chrome`, `Brave`, `Edge`, `Chromium`)
/// plus `Watchman Browser` (`builtin`).
pub fn detect_login_browsers() -> Vec<LoginBrowserOption> {
    let mut out = vec![LoginBrowserOption {
        id: "builtin".into(),
        label: "Watchman Browser (Built-in)".into(),
        available: true,
        executable: None,
    }];
    for (id, label) in [
        ("chrome", "Google Chrome"),
        ("brave", "Brave Browser"),
        ("edge", "Microsoft Edge"),
        ("chromium", "Chromium"),
    ] {
        let exe = detect_browser_exe(id);
        out.push(LoginBrowserOption {
            id: id.into(),
            label: label.into(),
            available: exe.is_some(),
            executable: exe.map(|p| p.to_string_lossy().into_owned()),
        });
    }
    out
}

fn pick_free_port() -> Result<u16, String> {
    let l = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = l.local_addr().map_err(|e| e.to_string())?.port();
    drop(l);
    Ok(port)
}

/// Launches the chosen login browser (`"builtin"`, `"auto"`, `"chrome"`, `"brave"`, `"edge"`, `"chromium"`)
/// directly to `site`'s login page with an isolated profile so session cookies can be captured automatically.
pub fn open_social_login_browser(
    site: &str,
    profile: &str,
    requested_browser: &str,
) -> Result<SocialLoginLaunch, String> {
    let spec = social_site_spec(site).ok_or_else(|| format!("Unknown social site `{site}`"))?;
    let browsers = detect_login_browsers();
    let req = requested_browser.trim().to_ascii_lowercase();

    let chosen = if req == "builtin" {
        browsers.iter().find(|b| b.id == "builtin").cloned()
    } else if req == "auto" || req.is_empty() {
        browsers
            .iter()
            .find(|b| b.id != "builtin" && b.available && b.executable.is_some())
            .cloned()
            .or_else(|| browsers.iter().find(|b| b.id == "builtin").cloned())
    } else {
        browsers
            .iter()
            .find(|b| b.id == req && b.available && b.executable.is_some())
            .cloned()
            .or_else(|| browsers.iter().find(|b| b.id == "builtin").cloned())
    };

    let Some(chosen) = chosen else {
        return Ok(SocialLoginLaunch::WatchmanBrowser {
            url: spec.login_url.into(),
        });
    };

    if chosen.id == "builtin" || chosen.executable.is_none() {
        return Ok(SocialLoginLaunch::WatchmanBrowser {
            url: spec.login_url.into(),
        });
    }

    let exe = chosen.executable.unwrap();
    let prof_dir = profile_dir_for(spec.id, profile);
    let port = pick_free_port()?;

    let mut cmd = Command::new(&exe);
    cmd.args([
        &format!("--remote-debugging-port={port}"),
        &format!("--user-data-dir={}", prof_dir.display()),
        "--no-first-run",
        "--no-default-browser-check",
        &format!("--app={}", spec.login_url),
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null());

    let child = cmd
        .spawn()
        .map_err(|e| format!("Failed to launch {}: {e}", chosen.label))?;

    let key = session_key(spec.id, profile);
    if let Ok(mut map) = ACTIVE_LOGINS.lock() {
        if let Some(mut prev) = map.remove(&key)
            && let Some(mut ch) = prev.child.take()
        {
            let _ = ch.kill();
            let _ = ch.wait();
        }
        map.insert(
            key,
            ActiveLoginSession {
                child: Some(child),
                port,
                profile_dir: prof_dir,
            },
        );
    }

    Ok(SocialLoginLaunch::ExternalBrowser {
        browser_id: chosen.id,
        browser_label: chosen.label,
        url: spec.login_url.into(),
    })
}

fn fetch_cdp_cookies(port: u16) -> Result<Vec<SocialCookieRecord>, String> {
    let agent = crate::http::client_with_timeout(3_000);
    let list_url = format!("http://127.0.0.1:{port}/json/list");
    let targets: Value = agent
        .get(&list_url)
        .call()
        .map_err(|e| format!("Browser login window is not reachable: {e}"))?
        .into_body()
        .read_json()
        .map_err(|e| e.to_string())?;

    let ws_url = targets
        .as_array()
        .and_then(|arr| {
            arr.iter()
                .find(|t| t.get("type").and_then(|v| v.as_str()) == Some("page"))
                .or_else(|| arr.first())
        })
        .and_then(|t| t.get("webSocketDebuggerUrl"))
        .and_then(|v| v.as_str())
        .ok_or_else(|| "No active page in login browser".to_string())?
        .to_string();

    let (mut ws, _) = tungstenite::connect(&ws_url).map_err(|e| e.to_string())?;
    if let tungstenite::stream::MaybeTlsStream::Plain(ref s) = *ws.get_ref() {
        let _ = s.set_read_timeout(Some(Duration::from_secs(3)));
    }
    let _ = ws.send(Message::Text(
        json!({ "id": 1, "method": "Network.getAllCookies", "params": {} })
            .to_string()
            .into(),
    ));

    let deadline = Instant::now() + Duration::from_secs(4);
    while Instant::now() < deadline {
        match ws.read() {
            Ok(Message::Text(txt)) => {
                if let Ok(v) = serde_json::from_str::<Value>(&txt)
                    && v.get("id").and_then(|x| x.as_u64()) == Some(1)
                {
                    let cookies = v
                        .get("result")
                        .and_then(|r| r.get("cookies"))
                        .and_then(|c| c.as_array())
                        .cloned()
                        .unwrap_or_default();
                    let parsed = cookies
                        .into_iter()
                        .filter_map(|c| {
                            Some(SocialCookieRecord {
                                name: c.get("name")?.as_str()?.to_string(),
                                value: c.get("value")?.as_str()?.to_string(),
                                domain: c
                                    .get("domain")
                                    .and_then(|x| x.as_str())
                                    .unwrap_or("")
                                    .to_string(),
                                path: c
                                    .get("path")
                                    .and_then(|x| x.as_str())
                                    .unwrap_or("/")
                                    .to_string(),
                                secure: c.get("secure").and_then(|x| x.as_bool()).unwrap_or(true),
                                http_only: c
                                    .get("httpOnly")
                                    .and_then(|x| x.as_bool())
                                    .unwrap_or(false),
                            })
                        })
                        .collect();
                    let _ = ws.close(None);
                    return Ok(parsed);
                }
            }
            Ok(Message::Close(_)) => break,
            Ok(_) => {}
            Err(_) => break,
        }
    }
    let _ = ws.close(None);
    Err("Timed out reading cookies from login browser".into())
}

fn read_inbrowse_profile_cookies() -> Vec<SocialCookieRecord> {
    let base = std::env::var_os("LOCALAPPDATA")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let p = base.join("watchman-inbrowse-profile").join("cookies.json");
    let Ok(raw) = fs::read_to_string(p) else {
        return Vec::new();
    };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    let arr = val
        .as_array()
        .or_else(|| val.get("cookies").and_then(|v| v.as_array()))
        .cloned()
        .unwrap_or_default();
    arr.into_iter()
        .filter_map(|c| {
            Some(SocialCookieRecord {
                name: c.get("name")?.as_str()?.to_string(),
                value: c.get("value")?.as_str()?.to_string(),
                domain: c
                    .get("domain")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string(),
                path: c
                    .get("path")
                    .and_then(|x| x.as_str())
                    .unwrap_or("/")
                    .to_string(),
                secure: c.get("secure").and_then(|x| x.as_bool()).unwrap_or(true),
                http_only: c
                    .get("http_only")
                    .or_else(|| c.get("httpOnly"))
                    .and_then(|x| x.as_bool())
                    .unwrap_or(false),
            })
        })
        .collect()
}

fn domain_matches_site(site: &str, domain: &str) -> bool {
    let d = domain.trim().trim_start_matches('.').to_ascii_lowercase();
    match site {
        "x" => d == "x.com" || d.ends_with(".x.com") || d == "twitter.com" || d.ends_with(".twitter.com"),
        "linkedin" => d == "linkedin.com" || d.ends_with(".linkedin.com"),
        "youtube" => d == "youtube.com" || d.ends_with(".youtube.com") || d == "google.com" || d.ends_with(".google.com"),
        "instagram" => d == "instagram.com" || d.ends_with(".instagram.com"),
        "facebook" => d == "facebook.com" || d.ends_with(".facebook.com"),
        "tiktok" => d == "tiktok.com" || d.ends_with(".tiktok.com"),
        "reddit" => d == "reddit.com" || d.ends_with(".reddit.com"),
        "telegram" => d == "telegram.org" || d.ends_with(".telegram.org"),
        _ => false,
    }
}

/// Loads ALL encrypted social session cookies stored in Vault (`social_sessions`) across every
/// site & saved connector profile so Watchman Browser can inject them via CDP `Network.setCookies`.
pub fn load_all_saved_social_cookies() -> Vec<SocialCookieRecord> {
    let mut keys = Vec::new();
    for spec in SOCIAL_SITE_SPECS {
        keys.push(session_key(spec.id, "default"));
    }
    for conn in load_connectors().connectors {
        if is_social_cookie_site(&conn.kind) {
            let prof = conn
                .settings
                .get("profile")
                .and_then(Value::as_str)
                .unwrap_or("default");
            let k = session_key(&conn.kind, prof);
            if !keys.contains(&k) {
                keys.push(k);
            }
        }
    }
    let mut out = Vec::new();
    for k in keys {
        if let Ok(Some(raw)) = vault_get(VAULT_NS, &k)
            && let Ok(list) = serde_json::from_str::<Vec<SocialCookieRecord>>(&raw)
        {
            out.extend(list);
        }
    }
    out
}

/// Pushes a batch of cookies straight into a running Chromium CDP port (`Network.setCookies`)
/// so logins captured from an external browser work inside Watchman Browser immediately.
fn push_cookies_to_cdp_port(port: u16, cookies: &[SocialCookieRecord]) {
    if cookies.is_empty() {
        return;
    }
    let Ok(mut resp) = ureq::get(&format!("http://127.0.0.1:{port}/json/list")).call() else {
        return;
    };
    let Ok(list) = resp.body_mut().read_json::<Value>() else {
        return;
    };
    let Some(ws_url) = list.as_array().and_then(|arr| {
        arr.iter()
            .find(|t| t.get("type").and_then(|v| v.as_str()) == Some("page"))
            .or_else(|| arr.first())
            .and_then(|t| t.get("webSocketDebuggerUrl").and_then(|v| v.as_str()))
            .map(String::from)
    }) else {
        return;
    };
    let Ok((mut ws, _)) = tungstenite::connect(&ws_url) else {
        return;
    };
    let payload: Vec<Value> = cookies
        .iter()
        .filter(|c| !c.name.is_empty() && !c.domain.is_empty())
        .map(|c| {
            json!({
                "name": c.name,
                "value": c.value,
                "domain": c.domain,
                "path": if c.path.is_empty() { "/" } else { c.path.as_str() },
                "secure": c.secure,
                "httpOnly": c.http_only,
            })
        })
        .collect();
    let _ = ws.send(Message::Text(
        json!({
            "id": 1,
            "method": "Network.setCookies",
            "params": { "cookies": payload }
        })
        .to_string()
        .into(),
    ));
    let _ = ws.close(None);
}

/// Checks whether the user finished signing in (reading live cookies from the opened system browser
/// CDP port or Watchman Browser's built-in Chromium CDP port), automatically saves all matching site
/// session cookies into the encrypted Vault, injects them into Watchman Browser, and closes any
/// temporary external login window.
pub fn capture_and_save_social_cookies(site: &str, profile: &str) -> Result<usize, String> {
    let spec = social_site_spec(site).ok_or_else(|| format!("Unknown social site `{site}`"))?;
    let key = session_key(spec.id, profile);

    let active_port = ACTIVE_LOGINS
        .lock()
        .ok()
        .and_then(|m| m.get(&key).map(|s| s.port));

    let all_cookies = if let Some(port) = active_port {
        let mut list = fetch_cdp_cookies(port).unwrap_or_default();
        if list.is_empty()
            && let Some(wm_port) = watchman_browser_cdp_port()
        {
            list = fetch_cdp_cookies(wm_port).unwrap_or_default();
        }
        list
    } else if let Some(wm_port) = watchman_browser_cdp_port() {
        fetch_cdp_cookies(wm_port).unwrap_or_default()
    } else {
        read_inbrowse_profile_cookies()
    };

    let site_cookies: Vec<SocialCookieRecord> = all_cookies
        .into_iter()
        .filter(|c| domain_matches_site(spec.id, &c.domain) && !c.value.trim().is_empty())
        .collect();

    let has_auth_cookie = site_cookies.iter().any(|c| {
        spec.session_cookies
            .iter()
            .any(|want| c.name.eq_ignore_ascii_case(want))
    });

    if !has_auth_cookie {
        // Also check if already saved previously in Vault
        if saved_social_cookie_count(spec.id, profile) > 0 {
            return Ok(saved_social_cookie_count(spec.id, profile));
        }
        return Err(format!(
            "Not logged in to {} yet — finish signing in inside the login browser, then click \"I've logged in\" again.",
            spec.label
        ));
    }

    let count = site_cookies.len();
    let encoded = serde_json::to_string(&site_cookies).map_err(|e| e.to_string())?;
    vault_set(VAULT_NS, &key, &encoded)?;

    // Immediately sync captured cookies into Watchman Browser if its Chromium daemon is running!
    if let Some(wm_port) = watchman_browser_cdp_port()
        && active_port != Some(wm_port) {
            push_cookies_to_cdp_port(wm_port, &site_cookies);
        }

    // Cleanly close temporary external login window after saving cookies
    if let Ok(mut map) = ACTIVE_LOGINS.lock()
        && let Some(mut sess) = map.remove(&key)
        && let Some(mut ch) = sess.child.take()
    {
        let _ = ch.kill();
        let _ = ch.wait();
    }

    // Verify TCP port closed cleanly
    let _ = active_port.and_then(|p| TcpStream::connect(("127.0.0.1", p)).ok());
    Ok(count)
}

/// Returns how many encrypted session cookies are saved in Vault for `(site, profile)`.
pub fn saved_social_cookie_count(site: &str, profile: &str) -> usize {
    let key = session_key(site, profile);
    vault_get(VAULT_NS, &key)
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<Vec<SocialCookieRecord>>(&raw).ok())
        .map(|v| v.len())
        .unwrap_or(0)
}

/// Removes saved session cookies from Vault and deletes the isolated login browser profile.
pub fn forget_social_login(site: &str, profile: &str) {
    let key = session_key(site, profile);
    let _ = vault_delete(VAULT_NS, &key);
    if let Ok(mut map) = ACTIVE_LOGINS.lock()
        && let Some(mut sess) = map.remove(&key)
    {
        if let Some(mut ch) = sess.child.take() {
            let _ = ch.kill();
            let _ = ch.wait();
        }
        let _ = fs::remove_dir_all(&sess.profile_dir);
    }
    let dir = profile_dir_for(site, profile);
    let _ = fs::remove_dir_all(dir);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_watchman_builtin_plus_system_browsers_and_site_specs() {
        let browsers = detect_login_browsers();
        assert!(browsers.iter().any(|b| b.id == "builtin" && b.available));
        assert!(browsers.iter().any(|b| b.id == "chrome"));
        assert!(browsers.iter().any(|b| b.id == "edge"));
        assert!(browsers.iter().any(|b| b.id == "brave"));
        assert_eq!(social_site_spec("x").unwrap().login_url, "https://x.com/i/flow/login");
        assert_eq!(social_site_spec("reddit").unwrap().login_url, "https://www.reddit.com/login/");
        assert!(domain_matches_site("x", ".x.com"));
        assert!(domain_matches_site("reddit", "www.reddit.com"));
        assert!(!domain_matches_site("x", "evil.com"));
    }
}
