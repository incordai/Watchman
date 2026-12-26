//! Native TLS SMTP/IMAP mail server provider + local draft-approval engine (`agent_email/provider.rs` + `server.rs` port).
//!
//! Uses `wire.rs` (TLS/STARTTLS SMTP & IMAP) and `mime.rs` (RFC-2047/QP/multipart) together with
//! Watchman's encrypted AES-256-GCM vault (`integrations::vault`) so passwords are never written
//! to plaintext JSON files.

#![deny(unsafe_code)]

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};

use super::mime::{parse_mime_headers, parse_mime_message};
use super::wire::{ImapClient, MailDoor, MailLogin, MailSecurity, OutgoingMail, smtp_send};
use crate::integrations::{vault_get, vault_set};
use crate::providers::watchman_data_dir;

const ACCOUNT_CONFIG_FILE: &str = "agent-mail-server.json";
const DRAFTS_FILE: &str = "agent-mail-drafts.json";
const VAULT_SCOPE: &str = "agent_email";
const VAULT_PASSWORD_KEY: &str = "server_password";

static DRAFT_SEQ: AtomicU64 = AtomicU64::new(1);
static DRAFTS_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn drafts_lock() -> &'static Mutex<()> {
    DRAFTS_LOCK.get_or_init(|| Mutex::new(()))
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MailServerAccountConfig {
    pub address: String,
    pub display_name: String,
    pub username: String,
    pub smtp_host: String,
    pub smtp_port: u16,
    /// `"tls"` or `"starttls"` (never `"plain"` for remote servers).
    pub smtp_security: String,
    pub imap_host: String,
    pub imap_port: u16,
    /// `"tls"` or `"starttls"`.
    pub imap_security: String,
    #[serde(default = "default_inbox_folder")]
    pub folder: String,
}

fn default_inbox_folder() -> String {
    "INBOX".into()
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImapMessageHeader {
    pub uid: u32,
    pub from: String,
    pub subject: String,
    pub date: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImapMessageDetail {
    pub uid: u32,
    pub from: String,
    pub subject: String,
    pub date: String,
    pub text: String,
    pub html: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct EmailDraftItem {
    pub id: String,
    pub to: String,
    pub subject: String,
    pub body: String,
    pub reply_to_id: Option<String>,
    pub status: String, // "pending" | "sent" | "rejected"
    pub created_at_ms: i64,
    pub decided_at_ms: Option<i64>,
    pub error: Option<String>,
}

fn config_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join(ACCOUNT_CONFIG_FILE))
}

fn drafts_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join(DRAFTS_FILE))
}

pub fn load_mail_server_account() -> Option<MailServerAccountConfig> {
    let path = config_path()?;
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

pub fn save_mail_server_account(
    cfg: &MailServerAccountConfig,
    password: Option<&str>,
) -> Result<(), String> {
    let _ = MailSecurity::parse(&cfg.smtp_security)?;
    let _ = MailSecurity::parse(&cfg.imap_security)?;
    let _ = super::wire::clean_wire_address(&cfg.address)?;
    if cfg.smtp_host.trim().is_empty() || cfg.imap_host.trim().is_empty() {
        return Err("SMTP and IMAP hosts are required".into());
    }
    if cfg.smtp_port == 0 || cfg.imap_port == 0 {
        return Err("SMTP and IMAP ports must be non-zero".into());
    }
    if cfg.username.contains(['\r', '\n'])
        || cfg.folder.contains(['\r', '\n'])
        || cfg.smtp_host.contains(['\r', '\n'])
        || cfg.imap_host.contains(['\r', '\n'])
        || password.is_some_and(|p| p.contains(['\r', '\n']))
    {
        return Err("Mail server settings must not contain line breaks".into());
    }
    let path = config_path().ok_or("Watchman data directory unavailable")?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    fs::write(&path, body).map_err(|e| e.to_string())?;
    if let Some(pw) = password.filter(|s| !s.is_empty()) {
        vault_set(VAULT_SCOPE, VAULT_PASSWORD_KEY, pw)?;
    }
    Ok(())
}

fn configured_doors_and_login() -> Result<(MailServerAccountConfig, MailDoor, MailDoor, MailLogin), String> {
    let cfg = load_mail_server_account()
        .ok_or_else(|| "No custom SMTP/IMAP mail server is configured.".to_string())?;
    let password = vault_get(VAULT_SCOPE, VAULT_PASSWORD_KEY)?
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Mail server password is missing from the encrypted vault.".to_string())?;
    let smtp_door = MailDoor {
        host: cfg.smtp_host.trim().to_string(),
        port: cfg.smtp_port,
        security: MailSecurity::parse(&cfg.smtp_security)?,
    };
    let imap_door = MailDoor {
        host: cfg.imap_host.trim().to_string(),
        port: cfg.imap_port,
        security: MailSecurity::parse(&cfg.imap_security)?,
    };
    let login = MailLogin {
        user: if cfg.username.trim().is_empty() {
            cfg.address.clone()
        } else {
            cfg.username.clone()
        },
        password,
    };
    Ok((cfg, smtp_door, imap_door, login))
}

/// Tests real TLS/STARTTLS IMAP login + folder open for the configured mail server.
pub fn test_mail_server_connection() -> Result<String, String> {
    let (cfg, _smtp, imap_door, login) = configured_doors_and_login()?;
    let folder = if cfg.folder.trim().is_empty() {
        "INBOX"
    } else {
        cfg.folder.trim()
    };
    let mut imap = ImapClient::open(&imap_door, &login, folder)?;
    let count = imap.search_all()?.len();
    imap.logout();
    Ok(format!(
        "Connected to {}:{} ({folder}: {count} message(s))",
        imap_door.host, imap_door.port
    ))
}

/// Lists up to `limit` newest IMAP message headers for the configured mail server.
pub fn list_imap_messages(limit: usize) -> Result<Vec<ImapMessageHeader>, String> {
    let (cfg, _smtp, imap_door, login) = configured_doors_and_login()?;
    let folder = if cfg.folder.trim().is_empty() {
        "INBOX"
    } else {
        cfg.folder.trim()
    };
    let mut imap = ImapClient::open(&imap_door, &login, folder)?;
    let mut uids = imap.search_to(&cfg.address)?;
    if uids.is_empty() {
        uids = imap.search_all()?;
    }
    uids.sort_unstable();
    let take_n = limit.clamp(1, 100);
    let tail: Vec<u32> = uids.into_iter().rev().take(take_n).collect();
    let headers = imap.headers(&tail)?;
    imap.logout();
    let mut out = Vec::with_capacity(headers.len());
    for (uid, raw) in headers {
        let parsed = parse_mime_headers(&raw);
        out.push(ImapMessageHeader {
            uid,
            from: parsed.from,
            subject: parsed.subject,
            date: parsed.date,
        });
    }
    out.sort_by_key(|m| std::cmp::Reverse(m.uid));
    Ok(out)
}

/// Reads and MIME-decodes a single IMAP message by UID (without marking read).
pub fn read_imap_message(uid: u32) -> Result<ImapMessageDetail, String> {
    let (cfg, _smtp, imap_door, login) = configured_doors_and_login()?;
    let folder = if cfg.folder.trim().is_empty() {
        "INBOX"
    } else {
        cfg.folder.trim()
    };
    let mut imap = ImapClient::open(&imap_door, &login, folder)?;
    let raw = imap
        .message(uid)?
        .ok_or_else(|| format!("Message UID {uid} was not found in {folder}"))?;
    imap.logout();
    let parsed = parse_mime_message(&raw);
    Ok(ImapMessageDetail {
        uid,
        from: parsed.from,
        subject: parsed.subject,
        date: parsed.date,
        text: parsed.text,
        html: parsed.html,
    })
}

/// Deletes IMAP messages by UID (using `UIDPLUS` `UID EXPUNGE` when supported).
pub fn delete_imap_messages(uids: &[u32]) -> Result<(), String> {
    if uids.is_empty() {
        return Ok(());
    }
    let (cfg, _smtp, imap_door, login) = configured_doors_and_login()?;
    let folder = if cfg.folder.trim().is_empty() {
        "INBOX"
    } else {
        cfg.folder.trim()
    };
    let mut imap = ImapClient::open(&imap_door, &login, folder)?;
    imap.remove(uids)?;
    imap.logout();
    Ok(())
}

/* ── Local Draft-Approval Engine ────────────────────────────────────────── */

pub fn list_agent_email_drafts() -> Vec<EmailDraftItem> {
    drafts_path()
        .map(|p| load_drafts_in(&p))
        .unwrap_or_default()
}

pub(crate) fn load_drafts_in(path: &Path) -> Vec<EmailDraftItem> {
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Vec<EmailDraftItem>>(&raw).ok())
        .unwrap_or_default()
}

pub(crate) fn save_drafts_in(path: &Path, items: &[EmailDraftItem]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(items).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, &body).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).or_else(|_| {
        let _ = fs::remove_file(&tmp);
        fs::write(path, body).map_err(|e| e.to_string())
    })
}

/// Queues an outbound agent email draft for explicit owner approval before sending.
pub fn queue_agent_email_draft(
    to: &str,
    subject: &str,
    body: &str,
    reply_to_id: Option<String>,
) -> Result<EmailDraftItem, String> {
    let _ = super::wire::clean_wire_address(to.trim())?;
    let path = drafts_path().ok_or("Watchman data directory unavailable")?;
    queue_agent_email_draft_in(&path, to, subject, body, reply_to_id)
}

pub(crate) fn queue_agent_email_draft_in(
    path: &Path,
    to: &str,
    subject: &str,
    body: &str,
    reply_to_id: Option<String>,
) -> Result<EmailDraftItem, String> {
    let _guard = drafts_lock().lock().unwrap_or_else(|e| e.into_inner());
    let now = crate::current_unix_ms();
    let seq = DRAFT_SEQ.fetch_add(1, Ordering::Relaxed);
    let item = EmailDraftItem {
        id: format!("draft-{now}-{seq}"),
        to: to.trim().to_string(),
        subject: subject.trim().to_string(),
        body: body.to_string(),
        reply_to_id,
        status: "pending".into(),
        created_at_ms: now,
        decided_at_ms: None,
        error: None,
    };
    let mut items = load_drafts_in(path);
    items.push(item.clone());
    save_drafts_in(path, &items)?;
    Ok(item)
}

/// Rejects a pending draft so it will never be sent.
pub fn reject_email_draft(draft_id: &str) -> Result<EmailDraftItem, String> {
    let path = drafts_path().ok_or("Watchman data directory unavailable")?;
    reject_email_draft_in(&path, draft_id)
}

pub(crate) fn reject_email_draft_in(path: &Path, draft_id: &str) -> Result<EmailDraftItem, String> {
    let _guard = drafts_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut items = load_drafts_in(path);
    let item = items
        .iter_mut()
        .find(|d| d.id == draft_id)
        .ok_or_else(|| format!("Email draft `{draft_id}` not found"))?;
    if item.status != "pending" {
        return Err(format!(
            "Email draft `{draft_id}` is already `{}` and cannot be rejected",
            item.status
        ));
    }
    item.status = "rejected".into();
    item.decided_at_ms = Some(crate::current_unix_ms());
    let cloned = item.clone();
    save_drafts_in(path, &items)?;
    Ok(cloned)
}

/// Approves a pending draft and sends it via the configured TLS SMTP server.
/// Uses atomic `"pending" -> "sending"` state transition under `DRAFTS_LOCK` before
/// releasing the lock for network I/O, then reloads under lock to record the result
/// (preventing double-sends and lost updates from concurrent draft queueing).
pub fn approve_and_send_email_draft(draft_id: &str) -> Result<EmailDraftItem, String> {
    let path = drafts_path().ok_or("Watchman data directory unavailable")?;
    let (to, subject, body) = {
        let _guard = drafts_lock().lock().unwrap_or_else(|e| e.into_inner());
        let mut items = load_drafts_in(&path);
        let idx = items
            .iter()
            .position(|d| d.id == draft_id)
            .ok_or_else(|| format!("Email draft `{draft_id}` not found"))?;
        if items[idx].status != "pending" {
            return Err(format!(
                "Email draft `{draft_id}` is already `{}`",
                items[idx].status
            ));
        }
        items[idx].status = "sending".into();
        let snapshot = (
            items[idx].to.clone(),
            items[idx].subject.clone(),
            items[idx].body.clone(),
        );
        save_drafts_in(&path, &items)?;
        snapshot
    };
    let send_res = configured_doors_and_login().and_then(|(cfg, smtp_door, _imap, login)| {
        smtp_send(
            &smtp_door,
            Some(&login),
            &OutgoingMail {
                from: &cfg.address,
                from_name: &cfg.display_name,
                to: &to,
                subject: &subject,
                body: &body,
            },
        )
    });
    let now = crate::current_unix_ms();
    let _guard = drafts_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut items = load_drafts_in(&path);
    let idx = items
        .iter()
        .position(|d| d.id == draft_id)
        .ok_or_else(|| format!("Email draft `{draft_id}` disappeared during send"))?;
    match send_res {
        Ok(()) => {
            items[idx].status = "sent".into();
            items[idx].decided_at_ms = Some(now);
            items[idx].error = None;
            let cloned = items[idx].clone();
            save_drafts_in(&path, &items)?;
            Ok(cloned)
        }
        Err(err) => {
            items[idx].status = "pending".into();
            items[idx].error = Some(err.clone());
            let _ = save_drafts_in(&path, &items);
            Err(err)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn queues_and_rejects_local_email_drafts() {
        let p = std::env::temp_dir().join(format!(
            "watchman-email-drafts-test-{}-{}.json",
            std::process::id(),
            crate::current_unix_ms()
        ));
        let _ = fs::remove_file(&p);
        let d = queue_agent_email_draft_in(
            &p,
            "alice@example.com",
            "Re: Sync",
            "Looks good!",
            Some("msg-7".into()),
        )
        .unwrap();
        assert_eq!(d.status, "pending");
        assert_eq!(load_drafts_in(&p).len(), 1);
        let rej = reject_email_draft_in(&p, &d.id).unwrap();
        assert_eq!(rej.status, "rejected");
        assert!(rej.decided_at_ms.is_some());
        let _ = fs::remove_file(&p);
    }
}
