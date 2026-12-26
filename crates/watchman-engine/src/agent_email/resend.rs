//! Direct Resend REST HTTPS client (`https://api.resend.com`, caller-supplied or Vault-stored key):
//! - `GET  /emails/receiving?limit=50` (Inbox / received emails)
//! - `GET  /emails?limit=50` (Outbox / sent emails)
//! - `GET  /emails/receiving/{id}` and `GET /emails/{id}` (full HTML/text body)
//! - `POST /emails` (send email)
//!
//! Always includes `User-Agent: Watchman/1.0` (Resend/Cloudflare rejects requests without one: 403/1010).

#![deny(unsafe_code)]

use serde_json::{Value, json};

use crate::integrations::connectors::load_connectors;
use crate::integrations::vault::vault_get;
use crate::{EmailAccountInfo, EmailSummary, MailMessage, client_with_timeout, post_json};

const RESEND_BASE: &str = "https://api.resend.com";
const RESEND_UA: &str = "Watchman/1.0";

fn resend_get_json(api_key: &str, path: &str) -> Result<Value, String> {
    let client = client_with_timeout(8_000);
    let url = format!("{RESEND_BASE}{path}");
    let mut resp = client
        .get(&url)
        .header("Authorization", &format!("Bearer {}", api_key.trim()))
        .header("Accept", "application/json")
        .header("User-Agent", RESEND_UA)
        .call()
        .map_err(|e| format!("Resend GET {path} failed: {e}"))?;
    let status = resp.status().as_u16();
    if status >= 400 {
        let err_body = resp.body_mut().read_to_string().unwrap_or_default();
        return Err(format!("Resend HTTP {status}: {}", err_body.trim()));
    }
    resp.body_mut()
        .read_json::<Value>()
        .map_err(|e| format!("Resend JSON parse failed: {e}"))
}

/// Discovers all connected Resend API connectors from Watchman's connector registry + OS Vault.
/// Returns `(connector_id, api_key, display_address)`.
pub fn find_resend_connectors() -> Vec<(String, String, String)> {
    let mut out = Vec::new();
    let cfg = load_connectors();
    for rec in cfg.connectors {
        if !rec.enabled {
            continue;
        }
        let is_resend = rec.auth.eq_ignore_ascii_case("resend")
            || rec.kind.eq_ignore_ascii_case("resend")
            || rec.label.to_ascii_lowercase().contains("resend");
        if !is_resend {
            continue;
        }
        let mut key: Option<String> = None;
        for field in ["RESEND_API_KEY", "api_key", "token", "key", "secret"] {
            if let Ok(Some(v)) = vault_get("connectors", &format!("{}:{field}", rec.id))
                && !v.trim().is_empty()
            {
                key = Some(v.trim().to_string());
                break;
            }
            if let Ok(Some(v)) = vault_get(&format!("connector:{}", rec.id), field)
                && !v.trim().is_empty()
            {
                key = Some(v.trim().to_string());
                break;
            }
        }
        if key.is_none()
            && let Ok(Some(v)) = vault_get("connectors", &rec.id)
            && !v.trim().is_empty()
        {
            key = Some(v.trim().to_string());
        }
        if let Some(api_key) = key {
            let setting_str = |k: &str| {
                rec.settings
                    .get(k)
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from)
            };
            let addr = setting_str("from_email")
                .or_else(|| setting_str("account_email"))
                .or_else(|| setting_str("address"))
                .or_else(|| setting_str("email"))
                .or_else(|| setting_str("domain"))
                .unwrap_or_else(|| {
                    if rec.label.trim().is_empty() {
                        "Resend".into()
                    } else {
                        rec.label.clone()
                    }
                });
            out.push((rec.id, api_key, addr));
        }
    }
    if out.is_empty()
        && let Ok(env_key) = std::env::var("RESEND_API_KEY")
        && !env_key.trim().is_empty()
    {
        out.push(("env-resend".into(), env_key.trim().to_string(), "Resend".into()));
    }
    out
}

fn join_addresses(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.trim().to_string(),
        Some(Value::Array(arr)) => arr
            .iter()
            .filter_map(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(", "),
        _ => String::new(),
    }
}

fn parse_resend_summary(row: &Value, folder: &str, account: &str) -> Option<EmailSummary> {
    let raw_id = row.get("id").and_then(Value::as_str)?.trim();
    if raw_id.is_empty() {
        return None;
    }
    let prefix = if folder == "incoming" {
        "resend-in:"
    } else {
        "resend-out:"
    };
    let subject = row
        .get("subject")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("(no subject)")
        .to_string();
    let from = join_addresses(row.get("from"));
    let to = join_addresses(row.get("to"));
    let created = row
        .get("created_at")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let last_event = row
        .get("last_event")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let snippet = row
        .get("text")
        .and_then(Value::as_str)
        .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            if !last_event.is_empty() {
                format!("Resend · {last_event}")
            } else if folder == "incoming" {
                format!("Received via Resend · {to}")
            } else {
                format!("Sent via Resend → {to}")
            }
        });
    Some(EmailSummary {
        id: format!("{prefix}{raw_id}"),
        folder: folder.into(),
        provider: "resend".into(),
        account: account.to_string(),
        from,
        to,
        subject,
        preview: snippet.chars().take(180).collect(),
        body_html: row
            .get("html")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        body_text: row
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        timestamp: created,
        unread: folder == "incoming",
        status: last_event,
        card_id: None,
    })
}

/// Fetches BOTH Resend received emails (Inbox) and sent emails (Outbox) across all connected Resend keys.
pub fn fetch_resend_mailbox_live() -> (Vec<EmailSummary>, Vec<EmailAccountInfo>) {
    let connectors = find_resend_connectors();
    let mut emails = Vec::new();
    let mut accounts = Vec::new();
    for (_cid, api_key, addr) in connectors {
        accounts.push(EmailAccountInfo {
            provider: "resend".into(),
            address: addr.clone(),
        });
        if let Ok(v) = resend_get_json(&api_key, "/emails/receiving?limit=50")
            && let Some(arr) = v.get("data").and_then(Value::as_array)
        {
            for row in arr {
                if let Some(em) = parse_resend_summary(row, "incoming", &addr) {
                    emails.push(em);
                }
            }
        }
        if let Ok(v) = resend_get_json(&api_key, "/emails?limit=50")
            && let Some(arr) = v.get("data").and_then(Value::as_array)
        {
            for row in arr {
                if let Some(em) = parse_resend_summary(row, "sent", &addr) {
                    emails.push(em);
                }
            }
        }
    }
    (emails, accounts)
}

/// Fetches full HTML/text body for a Resend message (`resend-in:<id>` or `resend-out:<id>`).
pub fn fetch_resend_message_detail(prefixed_id: &str) -> Result<MailMessage, String> {
    let (is_incoming, raw_id) = if let Some(rest) = prefixed_id.strip_prefix("resend-in:") {
        (true, rest)
    } else if let Some(rest) = prefixed_id.strip_prefix("resend-out:") {
        (false, rest)
    } else {
        return Err("Not a Resend email id.".into());
    };
    let path = if is_incoming {
        format!("/emails/receiving/{raw_id}")
    } else {
        format!("/emails/{raw_id}")
    };
    let connectors = find_resend_connectors();
    let mut last_err = "No Resend API key configured.".to_string();
    for (_cid, api_key, _) in connectors {
        match resend_get_json(&api_key, &path) {
            Ok(v) => {
                let data = v.get("data").unwrap_or(&v);
                return Ok(MailMessage {
                    id: prefixed_id.to_string(),
                    folder: if is_incoming { "incoming" } else { "sent" }.into(),
                    from: join_addresses(data.get("from")),
                    to: join_addresses(data.get("to")),
                    subject: data
                        .get("subject")
                        .and_then(Value::as_str)
                        .unwrap_or("(no subject)")
                        .into(),
                    body_html: data.get("html").and_then(Value::as_str).unwrap_or("").into(),
                    body_text: data.get("text").and_then(Value::as_str).unwrap_or("").into(),
                    timestamp: data
                        .get("created_at")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .into(),
                    unread: false,
                });
            }
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

pub fn send_resend_email(
    api_key: &str,
    from: &str,
    to: &str,
    subject: &str,
    text: &str,
) -> Result<Value, String> {
    if api_key.trim().is_empty() {
        return Err("Resend API key is required.".into());
    }
    if super::parse::parse_email_address(to).is_none() {
        return Err("Recipient email address is invalid.".into());
    }
    let client = client_with_timeout(15_000);
    post_json(
        &client,
        &format!("{RESEND_BASE}/emails"),
        json!({
            "from": from.trim(),
            "to": [to.trim()],
            "subject": subject,
            "text": text,
        }),
        Some(api_key.trim()),
    )
}
