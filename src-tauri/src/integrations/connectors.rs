// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Connectors, kept by Watchman on this machine (Settings › Connectors,
//! `src/features/spaces/model/connectors.ts`): one signed-in account or source
//! set up once, then used by companies, agents and research.
//!
//! A connector's record (kind, label, how it signs in, the public parts of its
//! settings, its log-in profile) is kept in `<app local data>/connectors.json`
//! with who uses it. Its secrets (a GitHub token, Reddit's API client id and
//! secret, an X bearer token, a mailbox app password, a database URL, an agent
//! mail server's SMTP and IMAP passwords, a Resend API key) are kept only in the
//! OS credential store, through `provider_keys.rs` (`credential`, `save`,
//! `locked`), under service "Watchman connectors" and user `<id>:<FIELD>`. They
//! are written once from the connector dialog and never read back to the
//! frontend: only `social_calls.rs`, `agent_email/provider.rs` and
//! `connector_test` read one, to make a request, and `research_engine.rs`, to
//! copy the GitHub token and the X access research uses into the memory
//! engine's research store.
//! A "My account" connector keeps no secret here: its
//! session is the log-in window's profile (`social_login.rs`).
//!
//! Before this, the page called memory-engine routes that were never built;
//! this module replaces them.

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Manager};

const SERVICE: &str = "Watchman connectors";
const FILE: &str = "connectors.json";
const MAX_LABEL: usize = 200;
const MAX_SECRET: usize = 8192;

/// One read-modify-write of the file at a time.
static FILE_LOCK: Mutex<()> = Mutex::new(());

/// The kind of a mail service the owner gives agents for their inboxes (Settings › Connectors › Email for agents,
/// `agent_email/provider.rs`): "server" is the owner's own mail server (SMTP and IMAP), "resend" is Resend. The built-in
/// mail.tm keeps no record. They are listed, tested and removed like every connector; the choice of one is `Store.agent_mail`.
pub(crate) const AGENT_MAIL: &str = "agent_mail";

/// Kinds and the ways each may sign in.
pub(crate) fn auth_allowed(kind: &str, auth: &str) -> bool {
    matches!(
        (kind, auth),
        ("database" | "email", "credentials")
            | ("agent_mail", "server" | "resend")
            | ("github" | "discord", "token")
            | ("reddit" | "x", "login-window" | "api")
            | (
                "linkedin"
                    | "youtube"
                    | "instagram"
                    | "facebook"
                    | "tiktok"
                    | "whatsapp"
                    | "telegram"
                    | "gmail_web",
                "login-window"
            )
    )
}

/// The secret fields a connector of this kind and way keeps in the credential store.
pub(crate) fn secret_fields(kind: &str, auth: &str) -> &'static [&'static str] {
    match (kind, auth) {
        ("github", "token") => &["GITHUB_TOKEN"],
        ("discord", "token") => &["DISCORD_BOT_TOKEN"],
        ("reddit", "api") => &["REDDIT_CLIENT_ID", "REDDIT_CLIENT_SECRET"],
        ("x", "api") => &["X_BEARER_TOKEN"],
        ("email", "credentials") => &["EMAIL_APP_PASSWORD"],
        ("agent_mail", "server") => &["SMTP_PASSWORD", "IMAP_PASSWORD"],
        ("agent_mail", "resend") => &["RESEND_API_KEY"],
        ("database", "credentials") => &["DATABASE_URL"],
        _ => &[],
    }
}

/// Words a public setting may not hold: anything secret goes to `secrets`.
const SECRET_WORDS: [&str; 6] = [
    "password",
    "secret",
    "token",
    "conn_string",
    "cookie",
    "key",
];

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub(crate) struct Record {
    pub id: String,
    pub kind: String,
    pub label: String,
    pub auth: String,
    #[serde(default)]
    pub profile: String,
    #[serde(default)]
    pub config: Map<String, Value>,
    #[serde(default)]
    pub created_at: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub(crate) struct UseRecord {
    pub id: String,
    pub connector_id: String,
    pub owner_kind: String,
    pub owner_id: String,
    #[serde(default)]
    pub department_id: Option<String>,
    #[serde(rename = "use")]
    pub use_kind: String,
    pub mode: String,
}

#[derive(Serialize, Deserialize, Default, Debug)]
pub(crate) struct Store {
    #[serde(default)]
    pub connectors: Vec<Record>,
    #[serde(default)]
    pub uses: Vec<UseRecord>,
    /// The `agent_mail` connector agents' internet inboxes are made on; empty is the built-in mail.tm.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub agent_mail: String,
}

fn store_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("no app data folder: {e}"))?;
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("could not create the app data folder: {e}"))?;
    Ok(dir.join(FILE))
}

pub(crate) fn read_store(path: &PathBuf) -> Result<Store, String> {
    match std::fs::read_to_string(path) {
        Ok(text) => {
            serde_json::from_str(&text).map_err(|e| format!("{FILE} could not be read: {e}"))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Store::default()),
        Err(e) => Err(format!("{FILE} could not be read: {e}")),
    }
}

/// Written beside, then moved over: a crash mid-write never leaves half a file.
pub(crate) fn write_store(path: &PathBuf, store: &Store) -> Result<(), String> {
    let text = serde_json::to_string_pretty(store).map_err(|e| e.to_string())?;
    let temp = path.with_extension("json.tmp");
    std::fs::write(&temp, text).map_err(|e| format!("could not save connectors: {e}"))?;
    std::fs::rename(&temp, path).map_err(|e| format!("could not save connectors: {e}"))
}

fn with_store<T>(
    app: &AppHandle,
    change: impl FnOnce(&mut Store) -> Result<T, String>,
) -> Result<T, String> {
    let path = store_path(app)?;
    let _guard = FILE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut store = read_store(&path)?;
    let out = change(&mut store)?;
    write_store(&path, &store)?;
    Ok(out)
}

pub(crate) fn find(app: &AppHandle, id: &str) -> Result<Record, String> {
    let path = store_path(app)?;
    let _guard = FILE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    read_store(&path)?
        .connectors
        .into_iter()
        .find(|c| c.id == id)
        .ok_or_else(|| "That connector no longer exists.".to_string())
}

/// Every connector's record, for Rust code that picks one to sign in with
/// (`research_engine.rs` github_connector). Records hold no secret.
pub(crate) fn all(app: &AppHandle) -> Result<Vec<Record>, String> {
    let path = store_path(app)?;
    let _guard = FILE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    Ok(read_store(&path)?.connectors)
}

fn first_login_profile(store: &Store, site: &str) -> Option<String> {
    store.connectors.iter().find_map(|record| {
        if record.kind == site && record.auth == "login-window" {
            crate::social_login::clean_profile(&record.profile).ok()
        } else {
            None
        }
    })
}

/// Returns the first configured `"login-window"` connector's cleaned `profile`
/// for `site`, reading `connectors.json` safely without touching secrets or cookies.
pub(crate) fn login_profile_for_site(app: &AppHandle, site: &str) -> Option<String> {
    let path = store_path(app).ok()?;
    let _guard = FILE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let store = read_store(&path).ok()?;
    first_login_profile(&store, site)
}

fn clean_id(id: &str) -> Result<&str, String> {
    let ok = !id.is_empty()
        && id.len() <= 64
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    ok.then_some(id)
        .ok_or_else(|| "Not a connector id.".to_string())
}

/// A connector checked before anything is saved: known kind and way, a label,
/// public settings with nothing secret in them, exactly the secrets its way needs.
pub(crate) fn validate(
    kind: &str,
    auth: &str,
    label: &str,
    config: &Map<String, Value>,
    secrets: &Map<String, Value>,
    profile: &str,
) -> Result<(), String> {
    if !auth_allowed(kind, auth) {
        return Err(format!("{kind} cannot sign in that way."));
    }
    if label.trim().is_empty() || label.len() > MAX_LABEL {
        return Err("The connector needs a short name.".into());
    }
    if let Some(field) = config.keys().find(|k| {
        SECRET_WORDS
            .iter()
            .any(|w| k.to_ascii_lowercase().contains(w))
    }) {
        return Err(format!(
            "\"{field}\" is a secret and is kept apart from the settings."
        ));
    }
    let wanted = secret_fields(kind, auth);
    for field in wanted {
        let value = secrets
            .get(*field)
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if value.is_empty() || value.len() > MAX_SECRET || value.contains(['\r', '\n', '\0']) {
            return Err(format!("{field} is missing or not valid."));
        }
    }
    if let Some(extra) = secrets.keys().find(|k| !wanted.contains(&k.as_str())) {
        return Err(format!("{extra} is not kept for this connector."));
    }
    if auth == "login-window" {
        crate::social_login::clean_profile(profile)?;
    }
    if kind == AGENT_MAIL {
        crate::agent_email::check_settings(auth, config)?;
    }
    Ok(())
}

/// The agent mail service chosen (an `agent_mail` connector's id, empty for mail.tm) and every one saved. A choice whose
/// connector is gone reads as mail.tm.
pub(crate) fn agent_mail(app: &AppHandle) -> Result<(String, Vec<Record>), String> {
    let path = store_path(app)?;
    let _guard = FILE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let store = read_store(&path)?;
    let saved: Vec<Record> = store
        .connectors
        .into_iter()
        .filter(|c| c.kind == AGENT_MAIL)
        .collect();
    let chosen = if saved.iter().any(|c| c.id == store.agent_mail) {
        store.agent_mail
    } else {
        String::new()
    };
    Ok((chosen, saved))
}

/// Replaces an `agent_mail` connector's public settings (its addresses and who may use them), checked as on creation. Its
/// secrets are not touched.
pub(crate) fn set_agent_mail_config(
    app: &AppHandle,
    id: &str,
    config: Map<String, Value>,
) -> Result<(), String> {
    clean_id(id)?;
    with_store(app, |store| {
        let record = store
            .connectors
            .iter_mut()
            .find(|c| c.id == id && c.kind == AGENT_MAIL)
            .ok_or_else(|| "That mail service no longer exists.".to_string())?;
        if let Some(field) = config.keys().find(|k| {
            SECRET_WORDS
                .iter()
                .any(|w| k.to_ascii_lowercase().contains(w))
        }) {
            return Err(format!(
                "\"{field}\" is a secret and is kept apart from the settings."
            ));
        }
        crate::agent_email::check_settings(&record.auth, &config)?;
        record.config = config;
        Ok(())
    })
}

/// Chooses the agent mail service: an `agent_mail` connector's id, or empty for mail.tm.
pub(crate) fn choose_agent_mail(app: &AppHandle, id: &str) -> Result<(), String> {
    if !id.is_empty() {
        clean_id(id)?;
    }
    with_store(app, |store| {
        if !id.is_empty()
            && !store
                .connectors
                .iter()
                .any(|c| c.id == id && c.kind == AGENT_MAIL)
        {
            return Err("That mail service no longer exists.".into());
        }
        store.agent_mail = id.to_string();
        Ok(())
    })
}

const VAULT_NS: &str = "connectors";

fn vault_slot(id: &str, field: &str) -> String {
    format!("{id}:{field}")
}

/// One secret of a connector, for the Rust code that makes its request. Never
/// returned by a command.
pub(crate) fn secret(id: &str, field: &str) -> Result<String, String> {
    let slot = vault_slot(id, field);
    match crate::vault::get_or_migrate(VAULT_NS, &slot, SERVICE, &slot) {
        Ok(Some(value)) => Ok(value),
        Ok(None) => {
            Err("This connector's saved sign-in is missing. Remove it and add it again.".into())
        }
        Err(_) => Err("The system credential store could not be read.".into()),
    }
}

fn forget_secrets(id: &str, kind: &str, auth: &str) {
    for field in secret_fields(kind, auth) {
        let slot = vault_slot(id, field);
        let _ = crate::vault::delete_with_legacy(VAULT_NS, &slot, SERVICE, &slot);
    }
}

/// What the frontend sees of a connector: never a secret.
#[derive(Serialize, Debug)]
pub struct ConnectorView {
    id: String,
    kind: String,
    label: String,
    auth: String,
    profile: String,
    config: Map<String, Value>,
    status: &'static str,
    error: String,
}

impl From<&Record> for ConnectorView {
    fn from(r: &Record) -> Self {
        ConnectorView {
            id: r.id.clone(),
            kind: r.kind.clone(),
            label: r.label.clone(),
            auth: r.auth.clone(),
            profile: r.profile.clone(),
            config: r.config.clone(),
            status: "ok",
            error: String::new(),
        }
    }
}

#[tauri::command(async)]
pub fn connectors_list(app: AppHandle) -> Result<Vec<ConnectorView>, String> {
    let path = store_path(&app)?;
    let _guard = FILE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    Ok(read_store(&path)?
        .connectors
        .iter()
        .map(ConnectorView::from)
        .collect())
}

/// Saves a connector: its secrets into the credential store first (a record
/// is never kept without them), then its record. Returns its id.
#[tauri::command(async)]
pub fn connector_create(
    app: AppHandle,
    kind: String,
    auth: String,
    label: String,
    config: Map<String, Value>,
    secrets: Map<String, Value>,
    profile: String,
) -> Result<String, String> {
    validate(&kind, &auth, &label, &config, &secrets, &profile)?;
    let id = format!("c{}", uuid::Uuid::new_v4().simple());
    for field in secret_fields(&kind, &auth) {
        let value = secrets
            .get(*field)
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if let Err(e) = crate::vault::set(VAULT_NS, &vault_slot(&id, field), value) {
            forget_secrets(&id, &kind, &auth);
            return Err(e);
        }
    }
    let created_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let record = Record {
        id: id.clone(),
        kind: kind.clone(),
        label: label.trim().to_string(),
        auth: auth.clone(),
        profile: if auth == "login-window" {
            profile
        } else {
            String::new()
        },
        config,
        created_at,
    };
    with_store(&app, |store| {
        store.connectors.push(record);
        Ok(())
    })
    .inspect_err(|_| forget_secrets(&id, &kind, &auth))?;
    crate::inagent_service::restart(&app);
    Ok(id)
}

/// Removes a connector, every use of it, its secrets and its log-in profile.
#[tauri::command]
pub async fn connector_remove(app: AppHandle, id: String) -> Result<(), String> {
    let id = clean_id(&id)?.to_string();
    let removed = with_store(&app, |store| {
        let found = store.connectors.iter().position(|c| c.id == id);
        store.uses.retain(|u| u.connector_id != id);
        // Agents go back to mail.tm when the service they used is removed.
        if store.agent_mail == id {
            store.agent_mail.clear();
        }
        Ok(found.map(|i| store.connectors.remove(i)))
    })?;
    if let Some(record) = removed {
        forget_secrets(&record.id, &record.kind, &record.auth);
        if record.auth == "login-window" && !record.profile.is_empty() {
            crate::social_login::social_login_forget(app.clone(), record.kind, record.profile)
                .await?;
        }
        crate::inagent_service::restart(&app);
    }
    Ok(())
}

#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct TestResult {
    ok: bool,
    message: String,
}

impl TestResult {
    /// A test's plain words: what worked, or why not. Also the agent mail built-ins' test (`agent_email/provider.rs`).
    pub(crate) fn of(answer: Result<String, String>) -> Self {
        match answer {
            Ok(message) => TestResult { ok: true, message },
            Err(message) => TestResult { ok: false, message },
        }
    }
}

/// Whether a connector still works, in words naming it; never a secret in them.
#[tauri::command]
pub async fn connector_test(app: AppHandle, id: String) -> Result<TestResult, String> {
    let record = find(&app, clean_id(&id)?)?;
    let ok =
        |message: String| -> Result<TestResult, String> { Ok(TestResult { ok: true, message }) };
    let bad =
        |message: String| -> Result<TestResult, String> { Ok(TestResult { ok: false, message }) };
    match (record.kind.as_str(), record.auth.as_str()) {
        ("reddit" | "x", "login-window") => {
            match crate::social_login::research_session_cookies(&app, &record.kind, &record.profile)
                .await
            {
                Ok(_) => ok(format!("{} is logged in.", record.label)),
                Err(why) => bad(why),
            }
        }
        ("whatsapp", "login-window") => {
            #[cfg(target_os = "macos")]
            {
                if let Ok(home) = std::env::var("HOME") {
                    let wa_db = PathBuf::from(home)
                        .join("Library/Group Containers/group.net.whatsapp.WhatsApp.shared/ChatStorage.sqlite");
                    if wa_db.is_file() {
                        return ok(format!(
                            "{} is connected via local WhatsApp Desktop.",
                            record.label
                        ));
                    }
                }
            }
            match app.path().app_local_data_dir() {
                Ok(dir) => {
                    let chrom = dir
                        .join("social-sessions")
                        .join(format!("whatsapp-{}", record.profile.trim()))
                        .join("chromium");
                    let has_session = std::fs::read_dir(&chrom)
                        .ok()
                        .and_then(|mut it| it.next())
                        .is_some();
                    if has_session {
                        ok(format!(
                            "{} browser session is saved. If chats don't sync, install WhatsApp Desktop or re-scan QR in the login window.",
                            record.label
                        ))
                    } else {
                        bad(format!(
                            "{} is not signed in yet — open the login window to scan QR or install WhatsApp Desktop.",
                            record.label
                        ))
                    }
                }
                Err(e) => bad(format!("Could not check WhatsApp session: {e}")),
            }
        }
        ("email", "credentials") => {
            let host = record
                .config
                .get("host")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let username = record
                .config
                .get("username")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let has_pass = secret(&record.id, "EMAIL_APP_PASSWORD")
                .map(|p| !p.trim().is_empty())
                .unwrap_or(false);
            let apple_mail_ready = {
                #[cfg(target_os = "macos")]
                {
                    std::env::var("HOME")
                        .ok()
                        .and_then(|home| {
                            std::fs::read_dir(PathBuf::from(home).join("Library/Mail")).ok()
                        })
                        .is_some_and(|rd| {
                            rd.flatten().any(|e| {
                                e.file_name().to_str().is_some_and(|n| n.starts_with('V'))
                                    && e.path().join("MailData/Envelope Index").is_file()
                            })
                        })
                }
                #[cfg(not(target_os = "macos"))]
                {
                    false
                }
            };
            if apple_mail_ready {
                ok(format!(
                    "{} is connected via local Apple Mail (zero IMAP password issues).",
                    record.label
                ))
            } else if host.is_empty() || username.is_empty() || !has_pass {
                bad(format!(
                    "{} is missing IMAP host, username, or app password.",
                    record.label
                ))
            } else {
                ok(format!(
                    "{} IMAP credentials are saved ({host}).",
                    record.label
                ))
            }
        }
        (_, "login-window") => ok(format!("{}'s log-in is kept in its window.", record.label)),
        ("github", "token") | ("reddit", "api") => {
            let record = record.clone();
            tauri::async_runtime::spawn_blocking(move || crate::social_calls::check_api(&record))
                .await
                .map_err(|e| e.to_string())?
                .map_or_else(bad, ok)
        }
        ("discord", "token") => {
            let record = record.clone();
            tauri::async_runtime::spawn_blocking(move || check_discord_bot(&record))
                .await
                .map_err(|e| e.to_string())?
                .map_or_else(bad, ok)
        }
        // A check would spend X API quota; the first search checks it.
        ("x", "api") => ok(format!(
            "{}'s bearer token is saved; the first search checks it.",
            record.label
        )),
        // One real call of the mail service: a message round trip, or Resend's key check (`agent_email/provider.rs`).
        (AGENT_MAIL, _) => crate::agent_email::provider::test_saved(&app, &record)
            .await
            .map_or_else(bad, ok),
        _ => ok(format!("{} is saved on this machine.", record.label)),
    }
}

/// Verifies a saved Discord Bot token + optional Guild ID via Discord REST API (never leaks the token).
fn check_discord_bot(record: &Record) -> Result<String, String> {
    let tok = secret(&record.id, "DISCORD_BOT_TOKEN")?;
    let tok = tok.trim();
    if tok.is_empty() {
        return Err("Discord bot token is empty.".into());
    }
    let auth = format!("Bot {tok}");
    let me_resp = ureq::get("https://discord.com/api/v10/users/@me")
        .set("Authorization", &auth)
        .timeout(std::time::Duration::from_secs(8))
        .call()
        .map_err(|e| format!("Discord bot token check failed: {e}"))?;
    let me_body = me_resp
        .into_string()
        .map_err(|e| format!("Could not read Discord bot profile: {e}"))?;
    let me: Value = serde_json::from_str(&me_body)
        .map_err(|e| format!("Could not parse Discord bot profile: {e}"))?;
    let bot_name = me
        .get("username")
        .and_then(Value::as_str)
        .unwrap_or("Bot");
    let guild_id = record
        .config
        .get("guild_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(gid) = guild_id {
        let g_url = format!("https://discord.com/api/v10/guilds/{gid}?with_counts=true");
        let g_resp = ureq::get(&g_url)
            .set("Authorization", &auth)
            .timeout(std::time::Duration::from_secs(8))
            .call()
            .map_err(|_| {
                format!(
                    "Bot @{bot_name} authenticated, but could not access server {gid} — make sure the bot is invited to that server."
                )
            })?;
        let g_body = g_resp
            .into_string()
            .map_err(|e| format!("Could not read Discord server info: {e}"))?;
        let guild: Value = serde_json::from_str(&g_body)
            .map_err(|e| format!("Could not parse Discord server info: {e}"))?;
        let gname = guild.get("name").and_then(Value::as_str).unwrap_or(gid);
        let members = guild
            .get("approximate_member_count")
            .and_then(Value::as_u64)
            .map(|n| format!(" ({n} members)"))
            .unwrap_or_default();
        Ok(format!(
            "{} (@{bot_name}) connected to {gname}{members}.",
            record.label
        ))
    } else {
        Ok(format!("{} (@{bot_name}) authenticated.", record.label))
    }
}

#[derive(Serialize)]
pub struct UseView {
    id: String,
    connector_id: String,
    #[serde(rename = "use")]
    use_kind: String,
    mode: String,
    owner: Value,
    status: &'static str,
    last_sync_at: Option<u64>,
    items_synced: u64,
    error: String,
}

#[tauri::command(async)]
pub fn connector_uses_list(
    app: AppHandle,
    owner_kind: String,
    owner_id: String,
) -> Result<Vec<UseView>, String> {
    let path = store_path(&app)?;
    let _guard = FILE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    Ok(read_store(&path)?
        .uses
        .into_iter()
        .filter(|u| u.owner_kind == owner_kind && u.owner_id == owner_id)
        .map(|u| UseView {
            id: u.id,
            connector_id: u.connector_id,
            use_kind: u.use_kind,
            mode: u.mode,
            owner: serde_json::json!({ "department_id": u.department_id }),
            status: "never",
            last_sync_at: None,
            items_synced: 0,
            error: String::new(),
        })
        .collect())
}

#[tauri::command(async)]
pub fn connector_use_add(
    app: AppHandle,
    connector_id: String,
    owner_kind: String,
    owner_id: String,
    department_id: Option<String>,
    use_kind: String,
    mode: String,
) -> Result<String, String> {
    clean_id(&connector_id)?;
    if !matches!(owner_kind.as_str(), "company" | "agent")
        || owner_id.trim().is_empty()
        || owner_id.len() > 128
    {
        return Err("Not an owner Watchman knows.".into());
    }
    if !matches!(use_kind.as_str(), "memory" | "access")
        || !matches!(mode.as_str(), "live" | "once")
    {
        return Err("Not a way to use a connector.".into());
    }
    let id = format!("u{}", uuid::Uuid::new_v4().simple());
    with_store(&app, |store| {
        if !store.connectors.iter().any(|c| c.id == connector_id) {
            return Err("That connector no longer exists.".into());
        }
        store.uses.push(UseRecord {
            id: id.clone(),
            connector_id,
            owner_kind,
            owner_id,
            department_id: department_id.filter(|d| !d.trim().is_empty()),
            use_kind,
            mode,
        });
        Ok(())
    })?;
    Ok(id)
}

#[tauri::command(async)]
pub fn connector_use_remove(app: AppHandle, id: String) -> Result<(), String> {
    let id = clean_id(&id)?.to_string();
    with_store(&app, |store| {
        store.uses.retain(|u| u.id != id);
        Ok(())
    })
}

/// Filling memory from a connector is the memory engine's work, which it
/// doesn't do yet: say so rather than pretend.
#[tauri::command(async)]
pub fn connector_use_sync(_id: String) -> Result<u64, String> {
    Err("Filling memory from a connector isn't available yet: the memory engine doesn't read connectors so far.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map(pairs: &[(&str, &str)]) -> Map<String, Value> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), Value::String(v.to_string())))
            .collect()
    }

    #[test]
    fn each_kind_signs_in_only_its_own_ways() {
        assert!(auth_allowed("reddit", "api"));
        assert!(auth_allowed("reddit", "login-window"));
        assert!(auth_allowed("x", "api"));
        assert!(auth_allowed("github", "token"));
        assert!(auth_allowed("whatsapp", "login-window"));
        assert!(auth_allowed("telegram", "login-window"));
        assert!(auth_allowed("gmail_web", "login-window"));
        assert!(!auth_allowed("whatsapp", "api"));
        assert!(!auth_allowed("telegram", "token"));
        assert!(!auth_allowed("gmail_web", "credentials"));
        assert!(!auth_allowed("linkedin", "api"));
        assert!(!auth_allowed("github", "login-window"));
        assert!(!auth_allowed("myspace", "token"));
        assert_eq!(
            secret_fields("reddit", "api"),
            ["REDDIT_CLIENT_ID", "REDDIT_CLIENT_SECRET"]
        );
        assert!(secret_fields("x", "login-window").is_empty());
        assert!(secret_fields("whatsapp", "login-window").is_empty());
        assert!(secret_fields("telegram", "login-window").is_empty());
        assert!(secret_fields("gmail_web", "login-window").is_empty());
    }

    #[test]
    fn login_profile_lookup_returns_first_clean_login_window_connector() {
        let store = Store {
            connectors: vec![
                Record {
                    id: "c1".into(),
                    kind: "x".into(),
                    label: "X API".into(),
                    auth: "api".into(),
                    profile: String::new(),
                    config: Map::new(),
                    created_at: 1,
                },
                Record {
                    id: "c2".into(),
                    kind: "whatsapp".into(),
                    label: "WhatsApp bad".into(),
                    auth: "login-window".into(),
                    profile: "../escape".into(),
                    config: Map::new(),
                    created_at: 2,
                },
                Record {
                    id: "c3".into(),
                    kind: "whatsapp".into(),
                    label: "WhatsApp main".into(),
                    auth: "login-window".into(),
                    profile: "conn-whatsapp-1".into(),
                    config: Map::new(),
                    created_at: 3,
                },
                Record {
                    id: "c4".into(),
                    kind: "gmail_web".into(),
                    label: "Gmail".into(),
                    auth: "login-window".into(),
                    profile: "conn-gmail_web-2".into(),
                    config: Map::new(),
                    created_at: 4,
                },
            ],
            uses: vec![],
            agent_mail: String::new(),
        };
        assert_eq!(
            first_login_profile(&store, "whatsapp").as_deref(),
            Some("conn-whatsapp-1")
        );
        assert_eq!(
            first_login_profile(&store, "gmail_web").as_deref(),
            Some("conn-gmail_web-2")
        );
        assert_eq!(first_login_profile(&store, "x"), None);
        assert_eq!(first_login_profile(&store, "telegram"), None);
    }

    #[test]
    fn secrets_never_ride_in_the_public_settings() {
        let ok = validate(
            "github",
            "token",
            "GitHub",
            &map(&[("repos", "a/b")]),
            &map(&[("GITHUB_TOKEN", "t")]),
            "",
        );
        assert!(ok.is_ok());
        for field in [
            "token",
            "password",
            "client_secret",
            "apiKey",
            "conn_string",
            "session_cookie",
        ] {
            let err = validate(
                "github",
                "token",
                "GitHub",
                &map(&[(field, "SECRET-VALUE-1")]),
                &map(&[("GITHUB_TOKEN", "t")]),
                "",
            )
            .expect_err(field);
            // The refusal names the field, never its value.
            assert!(
                err.contains(field) && !err.contains("SECRET-VALUE-1"),
                "{err}"
            );
        }
    }

    #[test]
    fn exactly_the_secrets_a_way_needs() {
        let reddit = |secrets: &[(&str, &str)]| {
            validate("reddit", "api", "Reddit", &Map::new(), &map(secrets), "")
        };
        assert!(reddit(&[("REDDIT_CLIENT_ID", "id"), ("REDDIT_CLIENT_SECRET", "s")]).is_ok());
        assert!(reddit(&[("REDDIT_CLIENT_ID", "id")]).is_err());
        assert!(reddit(&[
            ("REDDIT_CLIENT_ID", "id"),
            ("REDDIT_CLIENT_SECRET", "s"),
            ("EXTRA", "1")
        ])
        .is_err());
        assert!(reddit(&[("REDDIT_CLIENT_ID", "id"), ("REDDIT_CLIENT_SECRET", "a\nb")]).is_err());
        // My account keeps no secret, and needs a safe profile.
        assert!(validate(
            "x",
            "login-window",
            "X",
            &Map::new(),
            &Map::new(),
            "conn-x-1"
        )
        .is_ok());
        assert!(validate("x", "login-window", "X", &Map::new(), &Map::new(), "../etc").is_err());
    }

    #[test]
    fn the_store_round_trips_and_a_missing_file_is_empty() {
        let dir = std::env::temp_dir().join(format!("wm-connectors-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(FILE);
        let _ = std::fs::remove_file(&path);
        assert!(read_store(&path).unwrap().connectors.is_empty());
        let store = Store {
            connectors: vec![Record {
                id: "c1".into(),
                kind: "github".into(),
                label: "GitHub".into(),
                auth: "token".into(),
                profile: String::new(),
                config: map(&[("repos", "a/b")]),
                created_at: 1,
            }],
            uses: vec![],
            agent_mail: String::new(),
        };
        write_store(&path, &store).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(
            !text.to_lowercase().contains("token\":"),
            "no secret field in the file"
        );
        assert_eq!(read_store(&path).unwrap().connectors, store.connectors);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
