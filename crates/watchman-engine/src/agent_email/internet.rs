//! Disposable `mail.tm` HTTPS client (`agent_email/internet.rs` pure-Rust port).

#![deny(unsafe_code)]

use serde_json::{Value, json};

use crate::{client_with_timeout, delete_json, get_json, post_json};

const MAIL_TM_BASE: &str = "https://api.mail.tm";

pub fn mailtm_domains() -> Result<Vec<String>, String> {
    let client = client_with_timeout(8_000);
    let v = get_json(&client, &format!("{MAIL_TM_BASE}/domains"), None)?;
    Ok(v.get("hydra:member")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|d| d.get("domain").and_then(Value::as_str).map(String::from))
                .collect()
        })
        .unwrap_or_default())
}

pub fn mailtm_create_account(address: &str, password: &str) -> Result<Value, String> {
    let client = client_with_timeout(8_000);
    post_json(
        &client,
        &format!("{MAIL_TM_BASE}/accounts"),
        json!({ "address": address, "password": password }),
        None,
    )
}

pub fn mailtm_token(address: &str, password: &str) -> Result<String, String> {
    let client = client_with_timeout(8_000);
    let v = post_json(
        &client,
        &format!("{MAIL_TM_BASE}/token"),
        json!({ "address": address, "password": password }),
        None,
    )?;
    v.get("token")
        .and_then(Value::as_str)
        .map(String::from)
        .ok_or_else(|| "mail.tm did not return a token.".into())
}

pub fn mailtm_list_messages(token: &str) -> Result<Value, String> {
    let client = client_with_timeout(8_000);
    get_json(&client, &format!("{MAIL_TM_BASE}/messages"), Some(token))
}

pub fn mailtm_delete_account(id: &str, token: &str) -> Result<Value, String> {
    if !super::parse::is_valid_inbox_id(id) {
        return Err("Invalid mail.tm account id.".into());
    }
    let client = client_with_timeout(8_000);
    delete_json(&client, &format!("{MAIL_TM_BASE}/accounts/{id}"), Some(token))
}
