//! Direct real-API & local-disk backend for Watchman Settings › Providers (all 4 tabs).
//! Organized cleanly into modular subfiles (`registry`, `accounts`, `clis`, `api_pool`, `hooks`).

#![deny(unsafe_code)]

pub mod accounts;
pub mod api_pool;
pub mod catalog;
pub mod claude_plugins;
pub mod clis;
pub mod copilot_models;
pub mod cursor_store;
pub mod hooks;
pub mod registry;
pub mod updates;

use std::collections::BTreeMap;

pub use accounts::*;
pub use api_pool::*;
pub use catalog::*;
pub use claude_plugins::*;
pub use clis::*;
pub use copilot_models::*;
pub use cursor_store::*;
pub use hooks::*;
pub use registry::*;
pub use updates::*;

use crate::usage::ProviderUsageItem;

#[derive(Clone, Debug, Default)]
pub struct ProvidersSnapshot {
    pub accounts: ProviderAccountsFile,
    pub identities: BTreeMap<String, AccountIdentity>,
    pub account_usage: BTreeMap<String, ProviderUsageItem>,
    pub account_models: BTreeMap<String, Vec<crate::AgentModelInfo>>,
    pub prefs: ProvidersPrefs,
    pub clis: Vec<CliBinaryStatus>,
    pub api_pool: Option<ApiPoolSnapshot>,
    pub api_pool_error: Option<String>,
    pub legacy_keys: Vec<LegacyKeyStatus>,
    pub api_fallback: Vec<String>,
    pub hooks: Option<Vec<ProviderHooksItem>>,
    pub hooks_error: Option<String>,
    pub claude_mod: Option<ClaudeModStatus>,
    pub claude_mod_error: Option<String>,
}

pub fn poll_providers_snapshot(force_refresh_models: bool) -> ProvidersSnapshot {
    let prefs = load_providers_prefs();
    let prefs_for_clis = prefs.clone();
    let accounts = load_provider_accounts();
    let accounts_for_id = accounts.clone();
    let accounts_for_usage = accounts.clone();
    let accounts_for_models = accounts.clone();

    let (
        identities,
        account_usage,
        account_models,
        clis,
        api_pool_res,
        legacy_keys,
        api_fallback,
        hooks_res,
        claude_mod_res,
    ) = std::thread::scope(|s| {
        let t_id = s.spawn(move || probe_all_account_identities(&accounts_for_id));
        let t_usage = s.spawn(move || poll_all_account_usages(&accounts_for_usage));
        let t_models = s.spawn(move || poll_all_account_models(&accounts_for_models));
        let t_clis = s.spawn(move || inspect_all_clis(&prefs_for_clis));
        let t_pool = s.spawn(move || fetch_api_pool(force_refresh_models));
        let t_legacy = s.spawn(load_legacy_cli_keys);
        let t_fb = s.spawn(load_incode_api_fallback);
        let t_hooks = s.spawn(fetch_provider_hooks);
        let t_cmod = s.spawn(fetch_claude_mod);

        (
            t_id.join().unwrap_or_default(),
            t_usage.join().unwrap_or_default(),
            t_models.join().unwrap_or_default(),
            t_clis.join().unwrap_or_default(),
            t_pool.join().unwrap_or_else(|_| Err("API pool thread panicked".into())),
            t_legacy.join().unwrap_or_default(),
            t_fb.join().unwrap_or_default(),
            t_hooks.join().unwrap_or_else(|_| Err("Hooks thread panicked".into())),
            t_cmod.join().unwrap_or_else(|_| Err("Claude mod thread panicked".into())),
        )
    });

    let (api_pool, api_pool_error) = match api_pool_res {
        Ok(p) => (Some(p), None),
        Err(e) => (None, Some(e)),
    };
    let (hooks, hooks_error) = match hooks_res {
        Ok(h) => (Some(h), None),
        Err(e) => (None, Some(e)),
    };
    let (claude_mod, claude_mod_error) = match claude_mod_res {
        Ok(m) => (Some(m), None),
        Err(e) => (None, Some(e)),
    };

    ProvidersSnapshot {
        accounts,
        identities,
        account_usage,
        account_models,
        prefs,
        clis,
        api_pool,
        api_pool_error,
        legacy_keys,
        api_fallback,
        hooks,
        hooks_error,
        claude_mod,
        claude_mod_error,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use serde_json::{Value, json};

    #[test]
    fn parses_api_pool_and_hooks_payloads() {
        let pool_json = json!({
            "ok": true,
            "serial_fallback": true,
            "prefer_free_first": true,
            "prefer_gemini_tts": false,
            "keys": [{
                "id": "k1",
                "provider": "gemini",
                "label": "Gemini Free #1",
                "tier": "free",
                "scope": "all",
                "masked_key": "AIza...9x",
                "enabled": true,
                "rpm_limit": 15,
                "rpd_limit": 250,
                "rpm_used": 2,
                "rpd_used": 14,
                "cooldown_secs": 0,
                "last_status": 200,
                "last_error": null,
                "ready": true
            }],
            "providers": [{
                "id": "gemini",
                "name": "Google Gemini API",
                "env_var": "GEMINI_API_KEY",
                "has_free_tier": true,
                "has_free_key": true,
                "has_paid_key": false,
                "catalog_source": "live_api",
                "models": [{
                    "id": "gemini-2.5-flash",
                    "label": "Gemini 2.5 Flash",
                    "free_available": true,
                    "free_rpm": 15,
                    "free_rpd": 250,
                    "paid_rpm": 1000,
                    "context_window": 1000000,
                    "available_now": true
                }]
            }]
        });
        let snap = parse_api_pool_json(&pool_json).expect("api pool parses");
        assert!(snap.serial_fallback);
        assert!(!snap.prefer_gemini_tts);
        assert_eq!(snap.keys.len(), 1);
        assert_eq!(snap.providers[0].models[0].id, "gemini-2.5-flash");

        let hooks_json = json!({
            "providers": [
                { "id": "claude", "label": "Claude Code", "installed": true, "on": true, "wired": ["~/.claude/settings.json"], "delivery": "mod" },
                { "id": "codex", "label": "Codex", "installed": true, "on": false, "wired": [] }
            ]
        });
        let hooks = parse_provider_hooks_list(&hooks_json);
        assert_eq!(hooks.len(), 2);
        assert_eq!(hooks[0].delivery.as_deref(), Some("mod"));
        assert!(!hooks[1].on);

        let mod_json = json!({
            "delivery": "mod",
            "files": { "dir": "~/.incord/claude-mod", "version": "1.2.0", "current": true },
            "profiles": [{ "profile": "default", "dir": "~/.claude", "installed": true, "version": "1.2.0", "current": true }]
        });
        let cmod = parse_claude_mod(&mod_json);
        assert_eq!(cmod.delivery, "mod");
        assert!(cmod.files_current);
        assert_eq!(cmod.profiles.len(), 1);
    }

    #[test]
    fn incode_fallback_and_custom_service_roundtrip() {
        let tmp = std::env::temp_dir().join(format!(
            "watchman-providers-test-{}.json",
            std::process::id()
        ));
        let _ = fs::remove_file(&tmp);

        save_incode_api_fallback_to(&tmp, &["openrouter::deepseek/r1".into(), "zai".into()])
            .expect("save fallback");
        assert_eq!(
            load_incode_api_fallback_from(&tmp),
            vec!["openrouter::deepseek/r1".to_string(), "zai".to_string()]
        );

        let svc = CustomApiService {
            name: "free-nim".into(),
            group: "Free NIM".into(),
            format: "openai".into(),
            url: "https://integrate.api.nvidia.com/v1/chat/completions".into(),
            key_env: "NVIDIA_NIM_KEY".into(),
            model: "nvidia/nemotron-ultra".into(),
        };
        add_incode_api_service_to(&tmp, &svc).expect("add custom service");
        let raw: Value =
            serde_json::from_str(&fs::read_to_string(&tmp).expect("read tmp")).expect("json");
        assert_eq!(raw["api_models"][0]["name"], "free-nim");
        assert_eq!(raw["api_models"][0]["key_env"], "NVIDIA_NIM_KEY");

        let _ = fs::remove_file(&tmp);
    }
}
