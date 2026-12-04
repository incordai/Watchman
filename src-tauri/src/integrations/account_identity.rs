// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use std::path::{Path, PathBuf};

use base64::Engine as _;
use serde::Serialize;
use serde_json::Value;
use tauri::AppHandle;

use crate::dirs_home;

#[derive(Serialize, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderAccountIdentity {
    pub email: Option<String>,
    pub name: Option<String>,
    pub plan: Option<String>,
    pub organization: Option<String>,
}

/// Read the signed-in identity a provider CLI already cached on disk, so
/// no token is sent anywhere. Returns `None` when the profile is not signed in.
#[tauri::command]
pub async fn provider_account_identity(
    app: AppHandle,
    provider: String,
    account_id: Option<String>,
) -> Result<Option<ProviderAccountIdentity>, String> {
    let dir = crate::harness::provider_account_dir(&app, &provider, account_id.as_deref())?;
    tauri::async_runtime::spawn_blocking(move || match provider.as_str() {
        "claude" => Ok(claude_identity(dir)),
        "codex" => Ok(codex_identity(dir)),
        "antigravity" => Ok(antigravity_identity(dir)),
        _ => Err("Account identity is not supported for this provider".into()),
    })
    .await
    .map_err(|e| e.to_string())?
}

fn home() -> Option<PathBuf> {
    dirs_home().map(PathBuf::from)
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

fn text(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
}

fn capitalize(value: &str) -> String {
    let mut chars = value.chars();
    chars
        .next()
        .map(|first| first.to_uppercase().chain(chars).collect())
        .unwrap_or_default()
}

fn claude_identity(dir: Option<PathBuf>) -> Option<ProviderAccountIdentity> {
    let path = match dir {
        Some(dir) => dir.join(".claude.json"),
        None => home()?.join(".claude.json"),
    };
    parse_claude_identity(&read_json(&path)?)
}

/// Parse the `oauthAccount` block Claude Code writes to `.claude.json`.
fn parse_claude_identity(config: &Value) -> Option<ProviderAccountIdentity> {
    let account = config.get("oauthAccount")?;
    // organizationType is e.g. "claude_max", "claude_pro", "claude_team".
    let plan = text(account, "organizationType")
        .map(|kind| capitalize(kind.strip_prefix("claude_").unwrap_or(&kind)));
    Some(ProviderAccountIdentity {
        email: text(account, "emailAddress"),
        name: text(account, "displayName").or_else(|| text(account, "fullName")),
        plan,
        organization: text(account, "organizationName"),
    })
}

fn codex_identity(dir: Option<PathBuf>) -> Option<ProviderAccountIdentity> {
    let dir = match dir {
        Some(dir) => dir,
        None => std::env::var_os("CODEX_HOME")
            .map(PathBuf::from)
            .or_else(|| home().map(|home| home.join(".codex")))?,
    };
    parse_codex_identity(&read_json(&dir.join("auth.json"))?)
}

/// Parse the claims of the `id_token` in Codex's `auth.json`.
fn parse_codex_identity(auth: &Value) -> Option<ProviderAccountIdentity> {
    let id_token = auth.get("tokens")?.get("id_token")?.as_str()?;
    let payload = id_token.split('.').nth(1)?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload.trim_end_matches('='))
        .ok()?;
    let claims: Value = serde_json::from_slice(&bytes).ok()?;
    let openai = claims.get("https://api.openai.com/auth");
    let organization = openai
        .and_then(|auth| auth.get("organizations"))
        .and_then(Value::as_array)
        .and_then(|orgs| {
            orgs.iter()
                .find(|org| org.get("is_default").and_then(Value::as_bool) == Some(true))
        })
        .and_then(|org| text(org, "title"));
    Some(ProviderAccountIdentity {
        email: text(&claims, "email").or_else(|| {
            claims
                .get("https://api.openai.com/profile")
                .and_then(|profile| text(profile, "email"))
        }),
        name: text(&claims, "name"),
        plan: openai
            .and_then(|auth| text(auth, "chatgpt_plan_type"))
            .map(|plan| capitalize(&plan)),
        organization,
    })
}

fn decode_jwt_payload(jwt: &str) -> Option<Value> {
    let payload = jwt.split('.').nth(1)?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload.trim_end_matches('='))
        .ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn antigravity_identity(dir: Option<PathBuf>) -> Option<ProviderAccountIdentity> {
    if let Some(dir) = dir {
        let token_path = dir
            .join(".gemini")
            .join("antigravity-cli")
            .join("antigravity-oauth-token");
        let raw = std::fs::read_to_string(&token_path).ok()?;
        return parse_antigravity_identity(&raw);
    }
    if let Some(raw) = read_antigravity_os_credential() {
        if let Some(identity) = parse_antigravity_identity(&raw) {
            return Some(identity);
        }
    }
    let home_dir = home()?;
    let token_path = home_dir
        .join(".gemini")
        .join("antigravity-cli")
        .join("antigravity-oauth-token");
    let raw = std::fs::read_to_string(&token_path).ok()?;
    parse_antigravity_identity(&raw)
}

#[cfg(windows)]
fn read_antigravity_os_credential() -> Option<String> {
    use windows_sys::Win32::Security::Credentials::{
        CredFree, CredReadW, CREDENTIALW, CRED_TYPE_GENERIC,
    };
    let target: Vec<u16> = "gemini:antigravity"
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let mut cred: *mut CREDENTIALW = std::ptr::null_mut();
    // SAFETY: `target` is NUL-terminated; on success `cred` is freed with CredFree after copying.
    let bytes = unsafe {
        if CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut cred) == 0 || cred.is_null() {
            return None;
        }
        let c = &*cred;
        let data = if c.CredentialBlob.is_null() || c.CredentialBlobSize == 0 {
            Vec::new()
        } else {
            std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize).to_vec()
        };
        CredFree(cred.cast());
        data
    };
    let raw = String::from_utf8(bytes).ok()?;
    Some(raw.trim_end_matches('\0').to_string())
}

#[cfg(target_os = "macos")]
fn read_antigravity_os_credential() -> Option<String> {
    // Never shell out to `security find-generic-password` for third-party app Keychain items
    // by default — doing so triggers unsolicited macOS Keychain password prompts on launch/reinstall.
    if std::env::var("WATCHMAN_READ_EXTERNAL_KEYCHAIN")
        .ok()
        .as_deref()
        != Some("1")
    {
        return None;
    }
    use std::io::Read as _;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};
    let mut child = Command::new("security")
        .args([
            "find-generic-password",
            "-s",
            "gemini",
            "-a",
            "antigravity",
            "-w",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    return None;
                }
                let mut out = String::new();
                child.stdout.take()?.read_to_string(&mut out).ok()?;
                return Some(out);
            }
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(20));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn read_antigravity_os_credential() -> Option<String> {
    None
}

/// Parse Antigravity's OAuth token payload (from `antigravity-oauth-token` or
/// OS credential store), with optional `go-keyring-base64:` wrapper.
fn parse_antigravity_identity(raw: &str) -> Option<ProviderAccountIdentity> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let decoded_owned;
    let json_text = if let Some(b64) = trimmed.strip_prefix("go-keyring-base64:") {
        let b64 = b64.trim();
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(b64))
            .or_else(|_| base64::engine::general_purpose::URL_SAFE.decode(b64))
            .or_else(|_| base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(b64))
            .ok()?;
        decoded_owned = String::from_utf8(bytes).ok()?;
        decoded_owned.as_str()
    } else {
        trimmed
    };

    let value: Value = serde_json::from_str(json_text).ok()?;
    let token_obj = value.get("token");

    let jwt_claims = text(&value, "id_token")
        .or_else(|| token_obj.and_then(|t| text(t, "id_token")))
        .and_then(|jwt| decode_jwt_payload(&jwt));

    let email = text(&value, "id_token_email")
        .or_else(|| text(&value, "email"))
        .or_else(|| token_obj.and_then(|t| text(t, "id_token_email").or_else(|| text(t, "email"))))
        .or_else(|| jwt_claims.as_ref().and_then(|c| text(c, "email")));

    let name = text(&value, "name")
        .or_else(|| token_obj.and_then(|t| text(t, "name")))
        .or_else(|| jwt_claims.as_ref().and_then(|c| text(c, "name")));

    if email.is_none() && name.is_none() {
        return None;
    }

    Some(ProviderAccountIdentity {
        email,
        name,
        plan: None,
        organization: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn identity(
        email: Option<&str>,
        name: Option<&str>,
        plan: Option<&str>,
        organization: Option<&str>,
    ) -> Option<ProviderAccountIdentity> {
        Some(ProviderAccountIdentity {
            email: email.map(String::from),
            name: name.map(String::from),
            plan: plan.map(String::from),
            organization: organization.map(String::from),
        })
    }

    fn codex_auth(claims: Value) -> Value {
        let payload = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(serde_json::to_vec(&claims).unwrap());
        json!({ "tokens": { "id_token": format!("header.{payload}.signature") } })
    }

    #[test]
    fn claude_reads_oauth_account() {
        let config = json!({
            "oauthAccount": {
                "emailAddress": "ada@example.com",
                "displayName": "Ada",
                "fullName": "Ada Lovelace",
                "organizationType": "claude_team",
                "organizationName": "Acme"
            }
        });
        assert_eq!(
            parse_claude_identity(&config),
            identity(
                Some("ada@example.com"),
                Some("Ada"),
                Some("Team"),
                Some("Acme")
            )
        );
    }

    #[test]
    fn claude_falls_back_to_full_name_and_keeps_missing_email_optional() {
        let config = json!({
            "oauthAccount": { "fullName": "Ada Lovelace", "organizationType": "claude_max" }
        });
        assert_eq!(
            parse_claude_identity(&config),
            identity(None, Some("Ada Lovelace"), Some("Max"), None)
        );
    }

    #[test]
    fn claude_without_oauth_account_is_signed_out() {
        assert_eq!(parse_claude_identity(&json!({ "numStartups": 3 })), None);
    }

    #[test]
    fn codex_reads_id_token_claims() {
        let auth = codex_auth(json!({
            "email": "ada@example.com",
            "name": "Ada",
            "https://api.openai.com/auth": {
                "chatgpt_plan_type": "plus",
                "organizations": [
                    { "title": "Other", "is_default": false },
                    { "title": "Personal", "is_default": true }
                ]
            }
        }));
        assert_eq!(
            parse_codex_identity(&auth),
            identity(
                Some("ada@example.com"),
                Some("Ada"),
                Some("Plus"),
                Some("Personal")
            )
        );
    }

    #[test]
    fn codex_falls_back_to_namespaced_profile_email() {
        let auth = codex_auth(json!({
            "https://api.openai.com/profile": { "email": "ada@example.com" }
        }));
        assert_eq!(
            parse_codex_identity(&auth),
            identity(Some("ada@example.com"), None, None, None)
        );
    }

    #[test]
    fn codex_rejects_malformed_tokens() {
        let token = |id_token: &str| json!({ "tokens": { "id_token": id_token } });
        assert_eq!(parse_codex_identity(&token("no-dots")), None);
        assert_eq!(parse_codex_identity(&token("header.!!!.signature")), None);
        let not_json = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode("not json");
        assert_eq!(
            parse_codex_identity(&token(&format!("h.{not_json}.s"))),
            None
        );
        assert_eq!(
            parse_codex_identity(&json!({ "OPENAI_API_KEY": "sk-x" })),
            None
        );
    }

    #[test]
    fn antigravity_reads_plain_json_email() {
        let raw = r#"{"auth_method":"oauth","id_token_email":"ada@example.com","token":{"access_token":"tok"}}"#;
        assert_eq!(
            parse_antigravity_identity(raw),
            identity(Some("ada@example.com"), None, None, None)
        );
    }

    #[test]
    fn antigravity_reads_go_keyring_base64_payload() {
        let inner = r#"{"email":"grace@example.com","name":"Grace Hopper"}"#;
        let encoded = format!(
            "go-keyring-base64:{}",
            base64::engine::general_purpose::STANDARD.encode(inner)
        );
        assert_eq!(
            parse_antigravity_identity(&encoded),
            identity(Some("grace@example.com"), Some("Grace Hopper"), None, None)
        );
    }

    #[test]
    fn antigravity_decodes_nested_id_token_jwt_claims() {
        let payload = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(
            serde_json::to_vec(&json!({"email":"jwt@example.com","name":"JWT User"})).unwrap(),
        );
        let raw = json!({
            "token": {
                "id_token": format!("header.{payload}.sig")
            }
        })
        .to_string();
        assert_eq!(
            parse_antigravity_identity(&raw),
            identity(Some("jwt@example.com"), Some("JWT User"), None, None)
        );
    }

    #[test]
    fn antigravity_rejects_empty_and_unrecognized_payloads() {
        assert_eq!(parse_antigravity_identity(""), None);
        assert_eq!(parse_antigravity_identity("not-json"), None);
        assert_eq!(parse_antigravity_identity("go-keyring-base64:!!!"), None);
        assert_eq!(
            parse_antigravity_identity(r#"{"token":{"access_token":"x"}}"#),
            None
        );
    }
}
