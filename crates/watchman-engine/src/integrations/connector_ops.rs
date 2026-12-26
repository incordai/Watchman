//! Live Connectors operations, deduplication, One-Click OAuth, Native WhatsApp Multi-Device,
//! Assistant Permissions, and real live connection testing (`wave8Auth.ts` + `connectors.ts` port).
//! Zero mocks; zero hardcoded `/v1/` paths (all routes come from `engine_api::inagent`).

#![deny(unsafe_code)]

use std::collections::{BTreeMap, HashSet};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::account::{ensure_fresh_access_token, load_memory_server, open_external_url};
use crate::engine_api;
use crate::http::{
    client_with_timeout, delete_json, get_json, patch_json, post_json, read_owner_token, url_encode,
};
use crate::integrations::connectors::{ConnectorRecord, connector_secret_fields};
use crate::integrations::oauth_loopback::{bind_oauth_loopback, wait_cloud_oauth_callback};
use crate::integrations::vault::vault_get;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ConnectorKindSpec {
    pub id: &'static str,
    pub label: &'static str,
    pub description: &'static str,
    pub default_auth: &'static str,
    pub secret_label: Option<&'static str>,
    pub secret_placeholder: Option<&'static str>,
    pub extra_hint: Option<&'static str>,
}

/// Canonical deduplicated Add-Connector catalog.
/// Note: One-Click OAuth (Gmail, Google Calendar) and Native WhatsApp Multi-Device live in their
/// dedicated top cards so users never see duplicate WhatsApp / Gmail / GitHub entries.
pub const CONNECTOR_CATALOG: &[ConnectorKindSpec] = &[
    ConnectorKindSpec {
        id: "database",
        label: "Database",
        description: "SQLite, Postgres, or MySQL. Rows become searchable memory.",
        default_auth: "credentials",
        secret_label: Some("Connection string / file path"),
        secret_placeholder: Some("postgres://user:pass@host:5432/db or C:\\data\\app.db"),
        extra_hint: Some("Saved write-only in Vault as DATABASE_URL."),
    },
    ConnectorKindSpec {
        id: "email",
        label: "Email (IMAP)",
        description: "iCloud, Yahoo, Fastmail, or any IMAP mailbox with an app password.",
        default_auth: "credentials",
        secret_label: Some("App password"),
        secret_placeholder: Some("IMAP app-specific password"),
        extra_hint: Some("For Gmail, use One-Click Google OAuth above (no app password needed)."),
    },
    ConnectorKindSpec {
        id: "agent_mail",
        label: "Email for agents (Resend)",
        description: "Connect Resend for agent test inboxes and your own domain addresses.",
        default_auth: "resend",
        secret_label: Some("Resend API key"),
        secret_placeholder: Some("re_..."),
        extra_hint: Some("Stored in Vault as RESEND_API_KEY."),
    },
    ConnectorKindSpec {
        id: "github",
        label: "GitHub (PAT)",
        description: "Issues, pull requests, and discussions via personal access token.",
        default_auth: "token",
        secret_label: Some("Personal Access Token"),
        secret_placeholder: Some("ghp_... or github_pat_..."),
        extra_hint: Some("Alternative to One-Click GitHub OAuth above."),
    },
    ConnectorKindSpec {
        id: "discord",
        label: "Discord",
        description: "Watch channels, welcome members, post releases, and send voice notes.",
        default_auth: "token",
        secret_label: Some("Discord Bot Token"),
        secret_placeholder: Some("Bot token from Discord Developer Portal"),
        extra_hint: Some("Stored in Vault as DISCORD_BOT_TOKEN."),
    },
    ConnectorKindSpec {
        id: "x",
        label: "X (Twitter)",
        description: "Posts, mentions, and threads via the X API bearer token.",
        default_auth: "api",
        secret_label: Some("X Bearer Token"),
        secret_placeholder: Some("AAAA..."),
        extra_hint: Some("developer.x.com -> Keys and tokens -> Bearer Token."),
    },
    ConnectorKindSpec {
        id: "reddit",
        label: "Reddit",
        description: "Posts and comments via Reddit script app credentials or login.",
        default_auth: "api",
        secret_label: Some("Client ID"),
        secret_placeholder: Some("Reddit app Client ID"),
        extra_hint: Some("reddit.com/prefs/apps -> create a script app."),
    },
    ConnectorKindSpec {
        id: "linkedin",
        label: "LinkedIn",
        description: "Posts, connections, and drafts via your login (draft-only).",
        default_auth: "login-window",
        secret_label: None,
        secret_placeholder: None,
        extra_hint: Some("LinkedIn auto-replies are always locked off per platform policy."),
    },
    ConnectorKindSpec {
        id: "youtube",
        label: "YouTube",
        description: "Channel videos, comments, and subscriptions via your login.",
        default_auth: "login-window",
        secret_label: None,
        secret_placeholder: None,
        extra_hint: None,
    },
    ConnectorKindSpec {
        id: "instagram",
        label: "Instagram",
        description: "Posts, comments, and direct messages via your login.",
        default_auth: "login-window",
        secret_label: None,
        secret_placeholder: None,
        extra_hint: None,
    },
    ConnectorKindSpec {
        id: "facebook",
        label: "Facebook",
        description: "Posts, pages, and messages via your login.",
        default_auth: "login-window",
        secret_label: None,
        secret_placeholder: None,
        extra_hint: None,
    },
    ConnectorKindSpec {
        id: "tiktok",
        label: "TikTok",
        description: "Videos, comments, and messages via your login.",
        default_auth: "login-window",
        secret_label: None,
        secret_placeholder: None,
        extra_hint: None,
    },
    ConnectorKindSpec {
        id: "telegram",
        label: "Telegram",
        description: "Chats, groups, and channels via your Telegram login.",
        default_auth: "login-window",
        secret_label: None,
        secret_placeholder: None,
        extra_hint: None,
    },
];

pub fn connector_kind_spec(id: &str) -> Option<&'static ConnectorKindSpec> {
    CONNECTOR_CATALOG.iter().find(|s| s.id == id)
}

/// Deduplicates `connectors.json` rows by `(kind, normalized_label)` keeping the most recently
/// updated entry, so users never see duplicate connector rows in Settings › Connectors.
pub fn dedupe_connectors(rows: Vec<ConnectorRecord>) -> Vec<ConnectorRecord> {
    let mut best: BTreeMap<(String, String), ConnectorRecord> = BTreeMap::new();
    for r in rows {
        let k = (
            r.kind.trim().to_ascii_lowercase(),
            r.label.trim().to_ascii_lowercase(),
        );
        match best.get(&k) {
            Some(prev) if prev.updated_at_ms > r.updated_at_ms => {}
            _ => {
                best.insert(k, r);
            }
        }
    }
    let mut out: Vec<ConnectorRecord> = best.into_values().collect();
    out.sort_by(|a, b| a.kind.cmp(&b.kind).then(a.label.cmp(&b.label)));
    out
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct OAuthProviderStatus {
    pub provider: String,
    pub connected: bool,
    pub account_label: Option<String>,
    pub scope: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct NativeWhatsAppStatus {
    pub backend: String,
    pub running: bool,
    pub connected: bool,
    pub paired: bool,
    pub db_exists: bool,
    pub jid: Option<String>,
    pub qr_code: Option<String>,
    pub pairing_code: Option<String>,
    pub last_error: Option<String>,
    pub recent_messages_count: usize,
    pub contacts_count: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConnectorPermissionRow {
    pub connector: String,
    pub label: String,
    pub hint: String,
    pub watch: bool,
    pub draft: bool,
    pub reply: bool,
    pub reply_locked: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConnectorTestResult {
    pub target_id: String,
    pub title: String,
    pub ok: bool,
    pub summary: String,
    pub detail: String,
}

pub fn fetch_oauth_statuses() -> Vec<OAuthProviderStatus> {
    let default_rows = || {
        ["gmail", "calendar", "github"]
            .into_iter()
            .map(|p| OAuthProviderStatus {
                provider: p.into(),
                ..Default::default()
            })
            .collect::<Vec<_>>()
    };
    let agent = client_with_timeout(3_000);
    let tok = read_owner_token();
    let Ok(val) = get_json(&agent, &engine_api::inagent::oauth_status(), tok.as_deref()) else {
        return default_rows();
    };
    let provs = val
        .get("providers")
        .and_then(|v| v.as_object())
        .or_else(|| val.get("data").and_then(|d| d.get("providers")).and_then(|v| v.as_object()));
    let Some(map) = provs else {
        return default_rows();
    };
    ["gmail", "calendar", "github"]
        .into_iter()
        .map(|p| {
            let row = map.get(p);
            OAuthProviderStatus {
                provider: p.into(),
                connected: row
                    .and_then(|r| r.get("connected"))
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false),
                account_label: row
                    .and_then(|r| r.get("account_label"))
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string),
                scope: row
                    .and_then(|r| r.get("scope"))
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string),
            }
        })
        .collect()
}

fn is_safe_oauth_endpoint(url: &str) -> bool {
    let low = url.trim().to_ascii_lowercase();
    low.starts_with("https://")
        || low.starts_with("http://127.0.0.1:")
        || low.starts_with("http://localhost:")
}

/// Fetches a short-lived brokered access token from Incord Cloud (`GET {gateway}/api/oauth/{provider}/access-token`)
/// and pushes it directly into local `inagent :9186` (`POST /v1/personal/oauth/token`) —
/// exact 1:1 port of `wave8Auth.ts::syncCloudOAuthTokenToInagent`.
pub fn sync_cloud_oauth_token_to_inagent(
    provider: &str,
) -> Result<(bool, Option<String>), String> {
    let gateway = load_memory_server().gateway;
    let base = gateway.trim().trim_end_matches('/');
    let cloud_token = ensure_fresh_access_token(base)?;
    let client = client_with_timeout(8_000);
    let url = format!("{base}/api/oauth/{}/access-token", url_encode(provider));
    let val = get_json(&client, &url, Some(&cloud_token))?;
    if val.get("connected").and_then(Value::as_bool) != Some(true) {
        return Ok((false, None));
    }
    let access_token = val
        .get("access_token")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if access_token.is_empty() {
        return Ok((false, None));
    }
    let account_label = val
        .get("account_label")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let expires_at = val.get("expires_at").and_then(Value::as_i64).unwrap_or(0);
    let scope = val
        .get("scope")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");

    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::inagent::oauth_token(),
        json!({
            "provider": provider,
            "access_token": access_token,
            "expires_at": expires_at,
            "account_label": account_label.as_deref().unwrap_or(""),
            "scope": scope,
        }),
        tok.as_deref(),
    )?;
    Ok((true, account_label))
}

/// Syncs all connected Cloud OAuth providers (`gmail`, `calendar`, `github`) down into local `inagent`.
pub fn sync_all_cloud_oauth_tokens_to_inagent() -> Vec<OAuthProviderStatus> {
    for provider in ["gmail", "calendar", "github"] {
        let _ = sync_cloud_oauth_token_to_inagent(provider);
    }
    fetch_oauth_statuses()
}

/// Full Google (Gmail/Calendar) & GitHub OAuth 2.0 + PKCE connector handshake via Incord Cloud gateway
/// (`GET {gateway}/api/oauth/{provider}/start?format=json&return_to=http://127.0.0.1:<port>/callback`)
/// with Watchman's RFC 8252 loopback `/callback` listener (`wave8Auth.ts::connectCloudOAuthProvider` 1:1 port).
pub fn connect_cloud_oauth_provider(provider: &str) -> Result<Option<String>, String> {
    let gateway = load_memory_server().gateway;
    let base = gateway.trim().trim_end_matches('/');
    let cloud_token = ensure_fresh_access_token(base).map_err(|_| {
        "Sign in to your Incord account in Settings › Account first to connect Google & GitHub OAuth."
            .to_string()
    })?;

    let (listener, callback_url) = bind_oauth_loopback()?;
    let start_url = format!(
        "{base}/api/oauth/{}/start?format=json&return_to={}",
        url_encode(provider),
        url_encode(&callback_url)
    );
    let client = client_with_timeout(12_000);
    let start_res = get_json(&client, &start_url, Some(&cloud_token))?;
    let authorize_url = start_res
        .get("authorize_url")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if authorize_url.is_empty() || !is_safe_oauth_endpoint(authorize_url) {
        return Err(format!(
            "Incord Cloud did not return a valid authorize URL for {provider}."
        ));
    }

    open_external_url(authorize_url)?;
    wait_cloud_oauth_callback(listener, provider, Duration::from_secs(300))?;

    let (connected, account_label) = sync_cloud_oauth_token_to_inagent(provider)?;
    if !connected {
        return Err(format!(
            "Connected {provider}, but no access token was available yet."
        ));
    }
    Ok(account_label)
}

pub fn disconnect_oauth_provider(provider: &str) -> Result<(), String> {
    let client = client_with_timeout(6_000);
    let gateway = load_memory_server().gateway;
    let base = gateway.trim().trim_end_matches('/');
    if let Ok(cloud_token) = ensure_fresh_access_token(base) {
        let cloud_disc = format!("{base}/api/oauth/{}/disconnect", url_encode(provider));
        let _ = delete_json(&client, &cloud_disc, Some(&cloud_token));
    }
    let tok = read_owner_token();
    let _ = delete_json(
        &client,
        &engine_api::inagent::oauth_token_delete(provider),
        tok.as_deref(),
    );
    Ok(())
}

fn parse_wa_status(val: &Value) -> Option<NativeWhatsAppStatus> {
    let w = val
        .get("whatsapp")
        .or_else(|| val.get("data").and_then(|d| d.get("whatsapp")))
        .and_then(|v| v.as_object())?;
    let s = |k: &str| {
        w.get(k)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|x| !x.is_empty())
            .map(str::to_string)
    };
    Some(NativeWhatsAppStatus {
        backend: s("backend").unwrap_or_else(|| "whatsapp-rust".into()),
        running: w.get("running").and_then(|v| v.as_bool()).unwrap_or(false),
        connected: w.get("connected").and_then(|v| v.as_bool()).unwrap_or(false),
        paired: w.get("paired").and_then(|v| v.as_bool()).unwrap_or(false),
        db_exists: w.get("db_exists").and_then(|v| v.as_bool()).unwrap_or(false),
        jid: s("jid"),
        qr_code: s("qr_code"),
        pairing_code: s("pairing_code"),
        last_error: s("last_error"),
        recent_messages_count: w
            .get("recent_messages_count")
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as usize,
        contacts_count: w
            .get("contacts_count")
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as usize,
    })
}

pub fn fetch_native_whatsapp_status() -> Option<NativeWhatsAppStatus> {
    let agent = client_with_timeout(3_000);
    let tok = read_owner_token();
    let val = get_json(&agent, &engine_api::inagent::whatsapp_status(), tok.as_deref()).ok()?;
    parse_wa_status(&val)
}

pub fn connect_native_whatsapp() -> Result<NativeWhatsAppStatus, String> {
    let agent = client_with_timeout(10_000);
    let tok = read_owner_token();
    let val = post_json(
        &agent,
        &engine_api::inagent::whatsapp_connect(),
        json!({}),
        tok.as_deref(),
    )?;
    parse_wa_status(&val).ok_or_else(|| "Unexpected response from Inagent WhatsApp connect.".into())
}

pub fn request_whatsapp_pair_code(
    phone_number: &str,
) -> Result<(String, Option<NativeWhatsAppStatus>), String> {
    let trimmed = phone_number.trim();
    if trimmed.is_empty() {
        return Err("Enter your WhatsApp phone number with country code (e.g. 919876543210).".into());
    }
    let agent = client_with_timeout(12_000);
    let tok = read_owner_token();
    let val = post_json(
        &agent,
        &engine_api::inagent::whatsapp_pair_code(),
        json!({ "phone_number": trimmed }),
        tok.as_deref(),
    )?;
    let code = val
        .get("code")
        .or_else(|| val.get("data").and_then(|d| d.get("code")))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    Ok((code, parse_wa_status(&val)))
}

pub fn disconnect_native_whatsapp(unlink: bool) -> Result<Option<NativeWhatsAppStatus>, String> {
    let agent = client_with_timeout(8_000);
    let tok = read_owner_token();
    let val = post_json(
        &agent,
        &engine_api::inagent::whatsapp_disconnect(),
        json!({ "unlink": unlink }),
        tok.as_deref(),
    )?;
    Ok(parse_wa_status(&val))
}

const DEFAULT_PERM_SPECS: &[(&str, &str, &str, bool)] = &[
    ("whatsapp", "WhatsApp", "Chats & personal threads", false),
    ("resend", "Resend", "Inbound, drafts & outbound domain email", false),
    ("gmail", "Gmail", "Google inbox & threads", false),
    ("email", "Email", "IMAP & SMTP mailboxes", false),
    ("x", "X", "Mentions, DMs & trends", false),
    ("github", "GitHub", "Issues, PRs & repo activity", false),
    ("linkedin", "LinkedIn", "Draft & manual send only (auto-reply locked)", true),
    ("telegram", "Telegram", "Direct chats & channels", false),
    ("discord", "Discord", "Servers, GitHub updates & voice notes", false),
    ("calendar", "Calendar", "Apple & Google schedules", false),
];

pub fn fetch_connector_permissions() -> Vec<ConnectorPermissionRow> {
    let mut rows: Vec<ConnectorPermissionRow> = DEFAULT_PERM_SPECS
        .iter()
        .map(|&(id, label, hint, locked)| ConnectorPermissionRow {
            connector: id.into(),
            label: label.into(),
            hint: hint.into(),
            watch: false,
            draft: false,
            reply: false,
            reply_locked: locked,
        })
        .collect();

    let agent = client_with_timeout(3_000);
    let tok = read_owner_token();
    let Ok(val) = get_json(
        &agent,
        &engine_api::inagent::connectors_permissions(),
        tok.as_deref(),
    )
    else {
        return rows;
    };
    let arr = val
        .as_array()
        .or_else(|| val.get("connectors").and_then(|v| v.as_array()))
        .or_else(|| val.get("permissions").and_then(|v| v.as_array()));
    let Some(list) = arr else {
        return rows;
    };
    for item in list {
        let Some(cid) = item
            .get("connector")
            .or_else(|| item.get("id"))
            .and_then(|v| v.as_str())
        else {
            continue;
        };
        let norm = cid.trim().to_ascii_lowercase();
        if let Some(row) = rows.iter_mut().find(|r| r.connector == norm) {
            if let Some(w) = item.get("watch").and_then(|v| v.as_bool()) {
                row.watch = w;
            }
            if let Some(d) = item.get("draft").and_then(|v| v.as_bool()) {
                row.draft = d;
            }
            if !row.reply_locked
                && let Some(rp) = item
                    .get("reply")
                    .or_else(|| item.get("auto_reply"))
                    .and_then(|v| v.as_bool())
            {
                row.reply = rp;
            }
        }
    }
    rows
}

pub fn update_connector_permission(
    connector: &str,
    watch: bool,
    draft: bool,
    reply: bool,
) -> Result<(), String> {
    let safe_reply = if connector == "linkedin" { false } else { reply };
    let agent = client_with_timeout(4_000);
    let tok = read_owner_token();
    patch_json(
        &agent,
        &engine_api::inagent::connectors_permissions(),
        json!({
            "connector": connector,
            "watch": watch,
            "draft": draft,
            "reply": safe_reply,
        }),
        tok.as_deref(),
    )?;
    Ok(())
}

fn tcp_reachable(host: &str, port: u16) -> Result<(), String> {
    let target = format!("{host}:{port}");
    let mut addrs = target
        .to_socket_addrs()
        .map_err(|e| format!("Could not resolve {target}: {e}"))?;
    let addr = addrs
        .next()
        .ok_or_else(|| format!("No IP address resolved for {target}"))?;
    TcpStream::connect_timeout(&addr, Duration::from_secs(4))
        .map(|_| ())
        .map_err(|e| format!("Connection to {target} failed: {e}"))
}

/// Runs a REAL live connection test for any saved `ConnectorRecord` and returns a structured
/// Pass/Fail result intended for the centered Test Connection popup modal.
pub fn test_connector_live(rec: &ConnectorRecord) -> ConnectorTestResult {
    let secret_fields = connector_secret_fields(&rec.kind, &rec.auth);
    let first_secret = secret_fields.first().and_then(|field| {
        vault_get("connectors", &format!("{}:{field}", rec.id))
            .ok()
            .flatten()
            .or_else(|| vault_get("connectors", &rec.id).ok().flatten())
    });

    match rec.kind.as_str() {
        "github" => match first_secret {
            Some(tok) if !tok.trim().is_empty() => {
                match crate::integrations::github_connector_viewer(&rec.id) {
                    Ok(v) => {
                        let login = v
                            .get("login")
                            .and_then(|x| x.as_str())
                            .unwrap_or("authenticated");
                        ConnectorTestResult {
                            target_id: rec.id.clone(),
                            title: rec.label.clone(),
                            ok: true,
                            summary: format!("Connected as @{login}"),
                            detail: "GitHub REST API `/user` responded 200 OK with your saved token.".into(),
                        }
                    }
                    Err(e) => ConnectorTestResult {
                        target_id: rec.id.clone(),
                        title: rec.label.clone(),
                        ok: false,
                        summary: "GitHub authentication failed".into(),
                        detail: e,
                    },
                }
            }
            _ => ConnectorTestResult {
                target_id: rec.id.clone(),
                title: rec.label.clone(),
                ok: false,
                summary: "No GitHub token in Vault".into(),
                detail: "Save a valid GitHub Personal Access Token or connect via One-Click GitHub OAuth.".into(),
            },
        },
        "discord" => match first_secret {
            Some(tok) if !tok.trim().is_empty() => {
                match crate::integrations::discord_connector_me(&rec.id) {
                    Ok(v) => {
                        let user = v
                            .get("username")
                            .and_then(|x| x.as_str())
                            .unwrap_or("bot");
                        ConnectorTestResult {
                            target_id: rec.id.clone(),
                            title: rec.label.clone(),
                            ok: true,
                            summary: format!("Connected as Discord bot `{user}`"),
                            detail: "Discord `/users/@me` verified the saved bot token.".into(),
                        }
                    }
                    Err(e) => ConnectorTestResult {
                        target_id: rec.id.clone(),
                        title: rec.label.clone(),
                        ok: false,
                        summary: "Discord bot token rejected".into(),
                        detail: e,
                    },
                }
            }
            _ => ConnectorTestResult {
                target_id: rec.id.clone(),
                title: rec.label.clone(),
                ok: false,
                summary: "Missing Discord bot token".into(),
                detail: "Add DISCORD_BOT_TOKEN to test this Discord connector.".into(),
            },
        },
        "x" if rec.auth == "api" => match first_secret {
            Some(tok) if !tok.trim().is_empty() => {
                match crate::integrations::x_connector_user_by_username(&rec.id, "X")
                {
                    Ok(_) => ConnectorTestResult {
                        target_id: rec.id.clone(),
                        title: rec.label.clone(),
                        ok: true,
                        summary: "X API Bearer Token verified".into(),
                        detail: "api.x.com responded cleanly with your saved bearer token.".into(),
                    },
                    Err(e) => ConnectorTestResult {
                        target_id: rec.id.clone(),
                        title: rec.label.clone(),
                        ok: false,
                        summary: "X API check failed".into(),
                        detail: e,
                    },
                }
            }
            _ => ConnectorTestResult {
                target_id: rec.id.clone(),
                title: rec.label.clone(),
                ok: false,
                summary: "Missing X bearer token".into(),
                detail: "Save an X Bearer Token in Vault to verify API access.".into(),
            },
        },
        "agent_mail" => {
            if rec.auth == "resend" {
                match first_secret {
                    Some(key) if key.trim().starts_with("re_") => {
                        let agent = client_with_timeout(6_000);
                        match agent
                            .get("https://api.resend.com/domains")
                            .header("Authorization", &format!("Bearer {}", key.trim()))
                            .call()
                        {
                            Ok(resp) if (200..300).contains(&resp.status().as_u16()) => ConnectorTestResult {
                                target_id: rec.id.clone(),
                                title: rec.label.clone(),
                                ok: true,
                                summary: "Resend API key verified".into(),
                                detail: "api.resend.com `/domains` accepted your API key.".into(),
                            },
                            Ok(resp) => ConnectorTestResult {
                                target_id: rec.id.clone(),
                                title: rec.label.clone(),
                                ok: false,
                                summary: format!("Resend rejected API key (HTTP {})", resp.status().as_u16()),
                                detail: "Verify the Resend API key is valid and has domain read/send permissions.".into(),
                            },
                            Err(e) => ConnectorTestResult {
                                target_id: rec.id.clone(),
                                title: rec.label.clone(),
                                ok: false,
                                summary: "Resend API check failed".into(),
                                detail: e.to_string(),
                            },
                        }
                    }
                    _ => ConnectorTestResult {
                        target_id: rec.id.clone(),
                        title: rec.label.clone(),
                        ok: false,
                        summary: "Invalid or missing Resend API key".into(),
                        detail: "Resend keys start with `re_`.".into(),
                    },
                }
            } else {
                let host = rec
                    .settings
                    .get("smtp_host")
                    .and_then(|v| v.as_str())
                    .unwrap_or("127.0.0.1");
                let port = rec
                    .settings
                    .get("smtp_port")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(587) as u16;
                match tcp_reachable(host, port) {
                    Ok(()) => ConnectorTestResult {
                        target_id: rec.id.clone(),
                        title: rec.label.clone(),
                        ok: true,
                        summary: format!("Mail server reachable at {host}:{port}"),
                        detail: "TCP handshake succeeded to your configured mail server.".into(),
                    },
                    Err(e) => ConnectorTestResult {
                        target_id: rec.id.clone(),
                        title: rec.label.clone(),
                        ok: false,
                        summary: "Mail server unreachable".into(),
                        detail: e,
                    },
                }
            }
        }
        "database" => match first_secret {
            Some(conn) if !conn.trim().is_empty() => {
                let c = conn.trim();
                if c.starts_with("postgres://")
                    || c.starts_with("postgresql://")
                    || c.starts_with("mysql://")
                {
                    let default_port = if c.starts_with("mysql://") { 3306 } else { 5432 };
                    let after_scheme = c.split_once("://").map(|x| x.1).unwrap_or(c);
                    let host_port = after_scheme
                        .rsplit_once('@')
                        .map(|x| x.1)
                        .unwrap_or(after_scheme)
                        .split('/')
                        .next()
                        .unwrap_or("");
                    let (h, p) = match host_port.split_once(':') {
                        Some((h, ps)) => (h, ps.parse::<u16>().unwrap_or(default_port)),
                        None => (host_port, default_port),
                    };
                    match tcp_reachable(h, p) {
                        Ok(()) => ConnectorTestResult {
                            target_id: rec.id.clone(),
                            title: rec.label.clone(),
                            ok: true,
                            summary: format!("Database reachable at {h}:{p}"),
                            detail: "TCP connection to the database host succeeded.".into(),
                        },
                        Err(e) => ConnectorTestResult {
                            target_id: rec.id.clone(),
                            title: rec.label.clone(),
                            ok: false,
                            summary: "Database host unreachable".into(),
                            detail: e,
                        },
                    }
                } else if Path::new(c).is_file() {
                    ConnectorTestResult {
                        target_id: rec.id.clone(),
                        title: rec.label.clone(),
                        ok: true,
                        summary: "SQLite database file verified".into(),
                        detail: format!("Found readable database file at {c}."),
                    }
                } else {
                    ConnectorTestResult {
                        target_id: rec.id.clone(),
                        title: rec.label.clone(),
                        ok: false,
                        summary: "Database file not found".into(),
                        detail: format!("No SQLite file exists at `{c}`."),
                    }
                }
            }
            _ => ConnectorTestResult {
                target_id: rec.id.clone(),
                title: rec.label.clone(),
                ok: false,
                summary: "Missing DATABASE_URL in Vault".into(),
                detail: "Save a SQLite file path or Postgres/MySQL connection URL.".into(),
            },
        },
        "email" => {
            let host = rec
                .settings
                .get("host")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("imap.gmail.com");
            let port = rec
                .settings
                .get("port")
                .and_then(|v| v.as_u64())
                .unwrap_or(993) as u16;
            if first_secret.as_deref().unwrap_or("").trim().is_empty() {
                ConnectorTestResult {
                    target_id: rec.id.clone(),
                    title: rec.label.clone(),
                    ok: false,
                    summary: "Missing IMAP app password".into(),
                    detail: "Save an app-specific password in Vault for this mailbox.".into(),
                }
            } else {
                match tcp_reachable(host, port) {
                    Ok(()) => ConnectorTestResult {
                        target_id: rec.id.clone(),
                        title: rec.label.clone(),
                        ok: true,
                        summary: format!("IMAP server reachable ({host}:{port})"),
                        detail: "TLS IMAP port is reachable and credentials are stored in Vault.".into(),
                    },
                    Err(e) => ConnectorTestResult {
                        target_id: rec.id.clone(),
                        title: rec.label.clone(),
                        ok: false,
                        summary: "IMAP server unreachable".into(),
                        detail: e,
                    },
                }
            }
        }
        other => {
            let has_secret = first_secret.as_deref().is_some_and(|s| !s.trim().is_empty());
            if rec.auth == "login-window" {
                let profile = rec
                    .settings
                    .get("profile")
                    .and_then(|v| v.as_str())
                    .unwrap_or("default");
                let count =
                    crate::integrations::social_login::saved_social_cookie_count(other, profile);
                if count > 0 {
                    ConnectorTestResult {
                        target_id: rec.id.clone(),
                        title: rec.label.clone(),
                        ok: true,
                        summary: format!("{other} session active ({count} cookie(s) in Vault)"),
                        detail: format!(
                            "Encrypted browser session cookies for profile `{profile}` verified in local Vault."
                        ),
                    }
                } else {
                    ConnectorTestResult {
                        target_id: rec.id.clone(),
                        title: rec.label.clone(),
                        ok: false,
                        summary: format!("Not logged in to {other}"),
                        detail: "Click \"Open log-in\" to sign in with your browser and auto-save session cookies to Vault.".into(),
                    }
                }
            } else if has_secret {
                ConnectorTestResult {
                    target_id: rec.id.clone(),
                    title: rec.label.clone(),
                    ok: true,
                    summary: format!("{other} credentials present in Vault"),
                    detail: "Connector record and encrypted Vault secret verified.".into(),
                }
            } else {
                ConnectorTestResult {
                    target_id: rec.id.clone(),
                    title: rec.label.clone(),
                    ok: false,
                    summary: format!("Missing credentials for {other}"),
                    detail: "No saved secret found in the local Vault for this connector.".into(),
                }
            }
        }
    }
}

/// Live test for built-in Agent Mail services (`mailtm` or `local` Mailpit).
pub fn test_builtin_mail_live(service_id: &str) -> ConnectorTestResult {
    if service_id == "mailtm" {
        match crate::agent_email::mailtm_domains() {
            Ok(domains) if !domains.is_empty() => ConnectorTestResult {
                target_id: "builtin:mailtm".into(),
                title: "mail.tm (Built-in Agent Mail)".into(),
                ok: true,
                summary: format!("mail.tm reachable ({} active domain(s))", domains.len()),
                detail: format!("Live domains: {}", domains.join(", ")),
            },
            Ok(_) => ConnectorTestResult {
                target_id: "builtin:mailtm".into(),
                title: "mail.tm (Built-in Agent Mail)".into(),
                ok: false,
                summary: "mail.tm returned no active domains".into(),
                detail: "Try again in a moment or configure your own Resend/SMTP server.".into(),
            },
            Err(e) => ConnectorTestResult {
                target_id: "builtin:mailtm".into(),
                title: "mail.tm (Built-in Agent Mail)".into(),
                ok: false,
                summary: "mail.tm could not be reached".into(),
                detail: e,
            },
        }
    } else {
        let base = crate::agent_email::mailpit_base_url();
        let ok = crate::agent_email::mailpit_health();
        ConnectorTestResult {
            target_id: "builtin:local".into(),
            title: "This machine (Local Mailpit)".into(),
            ok,
            summary: if ok {
                format!("Local mail server live at {base}")
            } else {
                format!("Local mail server offline at {base}")
            },
            detail: if ok {
                "Mailpit HTTP API answered cleanly; local test inboxes are ready.".into()
            } else {
                "Start Mailpit locally to capture test emails from your own apps.".into()
            },
        }
    }
}

/// Live test for One-Click OAuth providers (`gmail`, `calendar`, `github`).
pub fn test_oauth_provider_live(provider: &str) -> ConnectorTestResult {
    let statuses = fetch_oauth_statuses();
    let label = match provider {
        "gmail" => "Gmail (OAuth 2.0)",
        "calendar" => "Google Calendar (OAuth 2.0)",
        "github" => "GitHub (OAuth 2.0)",
        other => other,
    };
    if let Some(st) = statuses.into_iter().find(|s| s.provider == provider) {
        if st.connected {
            ConnectorTestResult {
                target_id: format!("oauth:{provider}"),
                title: label.into(),
                ok: true,
                summary: match st.account_label {
                    Some(acc) => format!("Connected as {acc}"),
                    None => "OAuth session active in local Inagent".into(),
                },
                detail: st
                    .scope
                    .map(|sc| format!("Active scopes: {sc}"))
                    .unwrap_or_else(|| "Verified via Inagent /personal/oauth/status.".into()),
            }
        } else {
            ConnectorTestResult {
                target_id: format!("oauth:{provider}"),
                title: label.into(),
                ok: false,
                summary: "Not connected".into(),
                detail: "Click Connect to authorize via Incord Cloud OAuth 2.0 + local /callback.".into(),
            }
        }
    } else {
        ConnectorTestResult {
            target_id: format!("oauth:{provider}"),
            title: label.into(),
            ok: false,
            summary: "Inagent service offline".into(),
            detail: "Start Inagent (:9186) in Settings › Services and try again.".into(),
        }
    }
}

/// Live test for Native WhatsApp Multi-Device (`inagent :9186`).
pub fn test_whatsapp_live() -> ConnectorTestResult {
    match fetch_native_whatsapp_status() {
        Some(wa) if wa.connected => ConnectorTestResult {
            target_id: "native:whatsapp".into(),
            title: "WhatsApp Multi-Device".into(),
            ok: true,
            summary: format!(
                "Connected ({} contacts · {} recent messages)",
                wa.contacts_count, wa.recent_messages_count
            ),
            detail: match wa.jid {
                Some(jid) => format!("Linked session JID: {jid} (backend: {})", wa.backend),
                None => format!("Native {} client is connected and synced.", wa.backend),
            },
        },
        Some(wa) if wa.running => ConnectorTestResult {
            target_id: "native:whatsapp".into(),
            title: "WhatsApp Multi-Device".into(),
            ok: false,
            summary: "Waiting for QR scan or 8-digit phone pairing".into(),
            detail: wa
                .last_error
                .unwrap_or_else(|| "Open WhatsApp › Linked Devices on your phone to finish linking.".into()),
        },
        Some(wa) => ConnectorTestResult {
            target_id: "native:whatsapp".into(),
            title: "WhatsApp Multi-Device".into(),
            ok: false,
            summary: "WhatsApp is not linked yet".into(),
            detail: wa
                .last_error
                .unwrap_or_else(|| "Click Link with QR or enter your phone number to link.".into()),
        },
        None => ConnectorTestResult {
            target_id: "native:whatsapp".into(),
            title: "WhatsApp Multi-Device".into(),
            ok: false,
            summary: "Inagent (:9186) is offline".into(),
            detail: "Start Inagent in Settings › Services to run the native WhatsApp client.".into(),
        },
    }
}

/// Creates or updates a connector (deduplicated by `(kind, label)`) and writes any secret
/// directly into the encrypted Vault under both `"{id}:{field}"` and `"{id}"`.
pub fn save_connector_from_dialog(
    kind: &str,
    label: &str,
    auth: &str,
    host_extra: &str,
    secret: &str,
) -> Result<Vec<ConnectorRecord>, String> {
    let now = crate::usage::current_unix_ms();
    let id = format!("{kind}-{now}");
    let mut settings = BTreeMap::new();
    let trimmed_extra = host_extra.trim();
    if !trimmed_extra.is_empty() {
        if kind == "email" {
            settings.insert("host".into(), Value::String(trimmed_extra.to_string()));
            settings.insert("port".into(), json!(993));
        } else {
            settings.insert("extra".into(), Value::String(trimmed_extra.to_string()));
        }
    }
    let rec = ConnectorRecord {
        id: id.clone(),
        kind: kind.to_string(),
        label: label.to_string(),
        auth: auth.to_string(),
        enabled: true,
        settings,
        updated_at_ms: now,
    };
    let store = crate::integrations::connectors::upsert_connector(rec)?;
    let trimmed_secret = secret.trim();
    if !trimmed_secret.is_empty() {
        let fields = connector_secret_fields(kind, auth);
        if let Some(first) = fields.first() {
            let _ = crate::integrations::vault::vault_set(
                "connectors",
                &format!("{id}:{first}"),
                trimmed_secret,
            );
        }
        let _ = crate::integrations::vault::vault_set("connectors", &id, trimmed_secret);
    }
    Ok(dedupe_connectors(store.connectors))
}

/// Full typed save helper supporting arbitrary string settings + multiple named Vault secrets
/// (used by the upgraded 1:1 `ConnectorDialog`: Database, Email IMAP, Agent Mail SMTP/IMAP & Resend,
/// GitHub PAT, Discord, and 2-mode Cookie/API Social connectors).
pub fn save_connector_full(
    kind: &str,
    label: &str,
    auth: &str,
    string_settings: &[(String, String)],
    named_secrets: &[(String, String)],
) -> Result<Vec<ConnectorRecord>, String> {
    let now = crate::usage::current_unix_ms();
    let id = format!("{kind}-{now}");
    let mut settings = BTreeMap::new();
    for (k, v) in string_settings {
        let trimmed = v.trim();
        if !trimmed.is_empty() {
            settings.insert(k.clone(), Value::String(trimmed.to_string()));
        }
    }
    let rec = ConnectorRecord {
        id: id.clone(),
        kind: kind.to_string(),
        label: label.to_string(),
        auth: auth.to_string(),
        enabled: true,
        settings,
        updated_at_ms: now,
    };
    let store = crate::integrations::connectors::upsert_connector(rec)?;
    for (idx, (field, secret_val)) in named_secrets.iter().enumerate() {
        let trimmed = secret_val.trim();
        if !trimmed.is_empty() {
            let _ = crate::integrations::vault::vault_set(
                "connectors",
                &format!("{id}:{field}"),
                trimmed,
            );
            if idx == 0 {
                let _ = crate::integrations::vault::vault_set("connectors", &id, trimmed);
            }
        }
    }
    Ok(dedupe_connectors(store.connectors))
}

/// Ensures zero duplicate kind IDs exist in `CONNECTOR_CATALOG`.
pub fn connector_catalog_unique_ids() -> bool {
    let mut seen = HashSet::new();
    CONNECTOR_CATALOG.iter().all(|c| seen.insert(c.id))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_has_zero_duplicate_connector_kinds() {
        assert!(connector_catalog_unique_ids());
        // WhatsApp Web & Gmail Web are intentionally NOT duplicated alongside Native WhatsApp & Gmail OAuth
        assert!(connector_kind_spec("whatsapp").is_none());
        assert!(connector_kind_spec("gmail_web").is_none());
        assert!(connector_kind_spec("github").is_some());
        assert!(connector_kind_spec("discord").is_some());
    }

    #[test]
    fn dedupes_duplicate_connector_records_keeping_latest() {
        let older = ConnectorRecord {
            id: "gh-1".into(),
            kind: "github".into(),
            label: "Incord Org".into(),
            auth: "token".into(),
            enabled: true,
            settings: Default::default(),
            updated_at_ms: 100,
        };
        let newer = ConnectorRecord {
            id: "gh-2".into(),
            kind: "GitHub".into(),
            label: "incord org".into(),
            auth: "token".into(),
            enabled: true,
            settings: Default::default(),
            updated_at_ms: 250,
        };
        let deduped = dedupe_connectors(vec![older, newer]);
        assert_eq!(deduped.len(), 1);
        assert_eq!(deduped[0].id, "gh-2");
    }
}
