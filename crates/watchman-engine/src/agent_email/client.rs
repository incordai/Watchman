//! Live `inagent :9186` email & outreach client using verified `inagentClient.ts` routes:
//! - `GET  personal/email/mailbox?folder=all`
//! - `GET  personal/email/message?id=...&folder=...`
//! - `POST personal/email/draft` (`send_now: true|false`, `from`, `provider`, `attachments`, `include_booking_link`)
//! - `POST personal/approvals/{card_id}/decide`
//! - `GET  personal/outreach/dna`

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    EmailAccountInfo, EmailSummary, LeadSummary, client_with_timeout, engine_api, get_json,
    post_json, read_owner_token,
};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MailMessage {
    pub id: String,
    pub folder: String,
    pub from: String,
    pub to: String,
    pub subject: String,
    pub body_html: String,
    pub body_text: String,
    pub timestamp: String,
    pub unread: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SendMailRequest {
    pub to: String,
    pub from: Option<String>,
    pub provider: Option<String>,
    pub subject: String,
    pub text: String,
    pub reply_to_id: Option<String>,
    pub attachments: Vec<String>,
    pub include_booking_link: bool,
    pub send_now: bool,
}

fn format_timestamp(item: &Value) -> String {
    if let Some(s) = item
        .get("created_at")
        .or_else(|| item.get("date"))
        .or_else(|| item.get("timestamp"))
        .and_then(Value::as_str)
        && !s.trim().is_empty()
    {
        return s.to_string();
    }
    if let Some(ts) = item
        .get("timestamp_unix")
        .and_then(Value::as_i64)
        .filter(|&n| n > 0)
    {
        let secs = if ts > 1_000_000_000_000 { ts / 1000 } else { ts };
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(secs);
        let diff = (now - secs).max(0);
        if diff < 60 {
            return "just now".into();
        }
        if diff < 3600 {
            return format!("{}m ago", diff / 60);
        }
        if diff < 86400 {
            return format!("{}h ago", diff / 3600);
        }
        return format!("{}d ago", diff / 86400);
    }
    String::new()
}

fn split_html_and_text(item: &Value) -> (String, String) {
    let explicit_html = item
        .get("html")
        .or_else(|| item.get("body_html"))
        .or_else(|| item.get("html_body"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let explicit_text = item
        .get("text")
        .or_else(|| item.get("body_text"))
        .or_else(|| item.get("text_body"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let raw_body = item.get("body").and_then(Value::as_str).unwrap_or("");

    let body_html = if !explicit_html.trim().is_empty() {
        explicit_html
    } else if super::html_email::looks_like_html(raw_body) {
        raw_body.to_string()
    } else {
        String::new()
    };

    let body_text = if !explicit_text.trim().is_empty() {
        explicit_text
    } else if !raw_body.trim().is_empty() && !super::html_email::looks_like_html(raw_body) {
        raw_body.to_string()
    } else {
        String::new()
    };

    (body_html, body_text)
}

fn parse_email_list(arr: &[Value], folder: &str) -> Vec<EmailSummary> {
    let normalized_folder = match folder {
        "draft" | "drafts" => "drafts",
        "sent" => "sent",
        _ => "incoming",
    };
    arr.iter()
        .map(|item| {
            let (body_html, body_text) = split_html_and_text(item);
            let raw_preview = item
                .get("snippet")
                .or_else(|| item.get("preview"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let preview = if !raw_preview.trim().is_empty()
                && !super::html_email::looks_like_html(raw_preview)
            {
                raw_preview.to_string()
            } else if !body_text.trim().is_empty() {
                body_text.lines().take(2).collect::<Vec<_>>().join(" ")
            } else if !body_html.trim().is_empty() {
                super::html_email::parse_email_document(&body_html, "", "")
                    .plain_text
                    .lines()
                    .take(2)
                    .collect::<Vec<_>>()
                    .join(" ")
            } else {
                String::new()
            };
            EmailSummary {
                id: item.get("id").and_then(Value::as_str).unwrap_or("").into(),
                folder: normalized_folder.into(),
                provider: item
                    .get("provider")
                    .and_then(Value::as_str)
                    .unwrap_or("email")
                    .into(),
                account: item
                    .get("account")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .into(),
                from: item.get("from").and_then(Value::as_str).unwrap_or("").into(),
                to: item.get("to").and_then(Value::as_str).unwrap_or("").into(),
                subject: item
                    .get("subject")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("(no subject)")
                    .into(),
                preview,
                body_html,
                body_text,
                timestamp: format_timestamp(item),
                unread: !item.get("read").and_then(Value::as_bool).unwrap_or(true),
                status: item
                    .get("status")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .into(),
                card_id: item.get("card_id").and_then(Value::as_i64),
            }
        })
        .collect()
}

pub fn fetch_email_mailbox_live() -> Result<(Vec<EmailSummary>, Vec<EmailAccountInfo>), String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let inagent_res = get_json(
        &client,
        &engine_api::inagent::email_mailbox("all", None),
        tok.as_deref(),
    );
    let mut out = Vec::new();
    let mut accounts = Vec::new();
    if let Ok(v) = &inagent_res {
        for f in ["incoming", "drafts", "sent"] {
            if let Some(arr) = v.get(f).and_then(Value::as_array) {
                out.extend(parse_email_list(arr, f));
            }
        }
        if let Some(arr) = v.pointer("/access/accounts").and_then(Value::as_array) {
            for acc in arr {
                let provider = acc
                    .get("provider")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let address = acc
                    .get("address")
                    .or_else(|| acc.get("account"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if !address.is_empty() || !provider.is_empty() {
                    accounts.push(EmailAccountInfo { provider, address });
                }
            }
        }
        if accounts.is_empty()
            && let Some(addr) = v.pointer("/access/account").and_then(Value::as_str)
            && !addr.trim().is_empty()
        {
            let prov = v
                .pointer("/access/active_send_route")
                .and_then(Value::as_str)
                .unwrap_or("email")
                .to_string();
            accounts.push(EmailAccountInfo {
                provider: prov,
                address: addr.trim().to_string(),
            });
        }
    }

    // Also pull live Resend Inbox (`/emails/receiving`) + Outbox (`/emails`) whenever a Resend API key is connected
    let (resend_emails, resend_accounts) = super::resend::fetch_resend_mailbox_live();
    for em in resend_emails {
        if !out.iter().any(|existing| existing.id == em.id) {
            out.push(em);
        }
    }
    for acc in resend_accounts {
        if !accounts
            .iter()
            .any(|a| a.provider.eq_ignore_ascii_case(&acc.provider) && a.address.eq_ignore_ascii_case(&acc.address))
        {
            accounts.push(acc);
        }
    }
    out.sort_by(|a, b| b.timestamp.cmp(&a.timestamp));

    if out.is_empty() && accounts.is_empty()
        && let Err(e) = inagent_res
    {
        return Err(e);
    }
    Ok((out, accounts))
}

pub fn list_email_messages(folder: &str, limit: usize) -> Result<Vec<EmailSummary>, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let v = get_json(
        &client,
        &engine_api::inagent::email_mailbox(folder, None),
        tok.as_deref(),
    )?;
    let mut out = Vec::new();
    match folder {
        "all" => {
            for f in ["incoming", "drafts", "sent"] {
                if let Some(arr) = v.get(f).and_then(Value::as_array) {
                    out.extend(parse_email_list(arr, f));
                }
            }
        }
        other => {
            if let Some(arr) = v.get(other).and_then(Value::as_array) {
                out.extend(parse_email_list(arr, other));
            }
        }
    }
    out.truncate(limit.clamp(1, 200));
    Ok(out)
}

pub fn get_email_message(id: &str, folder: &str) -> Result<MailMessage, String> {
    if id.starts_with("resend-in:") || id.starts_with("resend-out:") {
        return super::resend::fetch_resend_message_detail(id);
    }
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let api_folder = if folder == "drafts" { "draft" } else { folder };
    let v = get_json(
        &client,
        &engine_api::inagent::email_message(id, api_folder),
        tok.as_deref(),
    )?;
    let (body_html, body_text) = split_html_and_text(&v);
    Ok(MailMessage {
        id: v.get("id").and_then(Value::as_str).unwrap_or(id).into(),
        folder: folder.into(),
        from: v.get("from").and_then(Value::as_str).unwrap_or("").into(),
        to: v.get("to").and_then(Value::as_str).unwrap_or("").into(),
        subject: v.get("subject").and_then(Value::as_str).unwrap_or("").into(),
        body_html,
        body_text,
        timestamp: format_timestamp(&v),
        unread: false,
    })
}

pub fn send_email_message(req: &SendMailRequest) -> Result<Value, String> {
    if super::parse::parse_email_address(&req.to).is_none() {
        return Err("Recipient email address is invalid.".into());
    }
    let client = client_with_timeout(15_000);
    let tok = read_owner_token();
    let mut payload = json!({
        "to": req.to,
        "subject": req.subject,
        "body": req.text,
        "attachments": req.attachments,
        "include_booking_link": req.include_booking_link,
        "send_now": req.send_now,
    });
    if let Some(ref from) = req.from
        && !from.trim().is_empty()
    {
        payload["from"] = Value::String(from.trim().to_string());
    }
    if let Some(ref provider) = req.provider
        && !provider.trim().is_empty()
    {
        payload["provider"] = Value::String(provider.trim().to_string());
    }
    post_json(
        &client,
        &engine_api::inagent::email_draft(),
        payload,
        tok.as_deref(),
    )
}

pub fn decide_email_draft_card(card_id: i64, decision: &str) -> Result<Value, String> {
    let client = client_with_timeout(10_000);
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::inagent::approval_decide(card_id),
        json!({ "decision": decision }),
        tok.as_deref(),
    )
}

pub fn list_outreach_prospects() -> Result<Vec<LeadSummary>, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let v = get_json(&client, &engine_api::inagent::outreach_dna(), tok.as_deref())?;
    let mut out = Vec::new();
    let arr = v
        .get("leads")
        .or_else(|| v.get("prospects"))
        .and_then(Value::as_array);
    if let Some(items) = arr {
        for item in items {
            out.push(LeadSummary {
                id: item.get("id").and_then(Value::as_str).unwrap_or("").into(),
                name: item.get("name").and_then(Value::as_str).unwrap_or("").into(),
                role: item.get("role").and_then(Value::as_str).unwrap_or("").into(),
                company: item.get("company").and_then(Value::as_str).unwrap_or("").into(),
                email: item.get("email").and_then(Value::as_str).unwrap_or("").into(),
                website: item.get("website").and_then(Value::as_str).unwrap_or("").into(),
                status: item.get("status").and_then(Value::as_str).unwrap_or("").into(),
                graph_synced: item.get("graph_node_id").and_then(Value::as_str).is_some(),
            });
        }
    }
    Ok(out)
}
