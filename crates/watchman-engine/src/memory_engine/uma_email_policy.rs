//! Live HTTP client wrappers for Uma's Company Email Access (`GET /v1/personal/email/accounts`),
//! Strictly Separated Investor vs. User Email Templates (`GET/POST/DELETE /v1/personal/outreach/templates`),
//! and Platform Native Formatting & Posting Rules (`GET /v1/personal/platform/rules`).
//!
//! Topic: uma email and platform policies

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{client_with_timeout, delete_json, engine_api, get_json, post_json};

/// One configured company email account returned by `inagent :9186`.
/// Topic: uma email access
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct UmaEmailAccountSummary {
    #[serde(default)]
    pub provider: String,
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub can_read: bool,
    #[serde(default)]
    pub can_draft: bool,
    #[serde(default)]
    pub can_send: bool,
}

/// Live snapshot of Uma's company email access plus separated per-pool sender defaults.
/// Topic: uma email access
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct UmaEmailAccountsSnapshot {
    #[serde(default)]
    pub can_read: bool,
    #[serde(default)]
    pub can_draft: bool,
    #[serde(default)]
    pub can_send: bool,
    #[serde(default)]
    pub active_send_route: Option<String>,
    #[serde(default)]
    pub default_account: Option<String>,
    #[serde(default)]
    pub accounts: Vec<UmaEmailAccountSummary>,
    #[serde(default)]
    pub next_step: Option<String>,
    #[serde(default)]
    pub investor_sender_email: Option<String>,
    #[serde(default)]
    pub user_sender_email: Option<String>,
}

/// One pool-pure reusable outreach email template (`investors` vs `users_customers`).
/// Topic: uma email templates
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct OutreachEmailTemplate {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub pool: String,
    #[serde(default)]
    pub purpose: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub subject_template: String,
    #[serde(default)]
    pub body_template: String,
    #[serde(default)]
    pub builtin: bool,
}

/// Platform-native formatting, Markdown support, length, and hashtag specification.
/// Topic: platform posting rules
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlatformRuleSummary {
    #[serde(default)]
    pub platform: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub max_chars: usize,
    #[serde(default)]
    pub max_hashtags: usize,
    #[serde(default)]
    pub recommended_hashtags: String,
    #[serde(default)]
    pub supports_markdown: bool,
    #[serde(default)]
    pub requires_assisted_submit: bool,
    #[serde(default)]
    pub best_style_tip: String,
    #[serde(default)]
    pub formatting_rules: Vec<String>,
    #[serde(default)]
    pub avoid_rules: Vec<String>,
}

/// Fetches live company email accounts, send/draft readiness, and per-pool sender defaults.
/// Topic: uma email access
pub fn fetch_uma_email_accounts_live() -> Result<UmaEmailAccountsSnapshot, String> {
    let agent = client_with_timeout(5_000);
    let val = get_json(&agent, &engine_api::inagent::email_accounts(), None)?;
    serde_json::from_value(val).map_err(|e| format!("parse email accounts: {e}"))
}

/// Saves strictly separated Investor vs. User company sender email addresses via Outreach config PATCH.
/// Topic: uma email access
pub fn save_outreach_sender_emails_live(
    investor_sender_email: &str,
    user_sender_email: &str,
) -> Result<(), String> {
    let agent = client_with_timeout(6_000);
    post_json(
        &agent,
        &engine_api::inagent::outreach_config(),
        json!({
            "investor_sender_email": investor_sender_email.trim(),
            "user_sender_email": user_sender_email.trim(),
        }),
        None,
    )?;
    Ok(())
}

/// Lists built-in and custom outreach email templates, optionally filtered strictly by pool.
/// Topic: uma email templates
pub fn fetch_outreach_templates_live(
    pool: Option<&str>,
) -> Result<Vec<OutreachEmailTemplate>, String> {
    let agent = client_with_timeout(5_000);
    let val = get_json(&agent, &engine_api::inagent::outreach_templates(pool), None)?;
    let arr = val
        .get("templates")
        .cloned()
        .unwrap_or_else(|| Value::Array(Vec::new()));
    serde_json::from_value(arr).map_err(|e| format!("parse outreach templates: {e}"))
}

/// Validates and upserts a pool-pure custom or overridden outreach email template.
/// Topic: uma email templates
pub fn save_outreach_template_live(
    tpl: &OutreachEmailTemplate,
) -> Result<Vec<OutreachEmailTemplate>, String> {
    let agent = client_with_timeout(6_000);
    let val = post_json(
        &agent,
        &engine_api::inagent::outreach_templates(None),
        serde_json::to_value(tpl).map_err(|e| format!("serialize template: {e}"))?,
        None,
    )?;
    let arr = val
        .get("templates")
        .cloned()
        .unwrap_or_else(|| Value::Array(Vec::new()));
    serde_json::from_value(arr).map_err(|e| format!("parse updated templates: {e}"))
}

/// Deletes a custom email template override (reverts built-in ids back to defaults).
/// Topic: uma email templates
pub fn delete_outreach_template_live(id: &str) -> Result<Vec<OutreachEmailTemplate>, String> {
    let agent = client_with_timeout(6_000);
    let val = delete_json(&agent, &engine_api::inagent::outreach_template(id), None)?;
    let arr = val
        .get("templates")
        .cloned()
        .unwrap_or_else(|| Value::Array(Vec::new()));
    serde_json::from_value(arr).map_err(|e| format!("parse remaining templates: {e}"))
}

/// Fetches deterministic native formatting, Markdown, length, and hashtag specs for all platforms.
/// Topic: platform posting rules
pub fn fetch_platform_rules_live() -> Result<Vec<PlatformRuleSummary>, String> {
    let agent = client_with_timeout(5_000);
    let val = get_json(&agent, &engine_api::inagent::platform_rules(), None)?;
    let arr = val
        .get("rules")
        .cloned()
        .unwrap_or_else(|| Value::Array(Vec::new()));
    serde_json::from_value(arr).map_err(|e| format!("parse platform rules: {e}"))
}
