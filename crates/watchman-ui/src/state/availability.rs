//! Universal provider & model availability gating (exact 1:1 port of `cliFallback.ts`).
//!
//! Covers EVERY provider in Watchman — zero hardcoded shortcuts:
//! - All 12 agent CLIs (`claude`, `codex`, `copilot`, `incode`, `cursor`, `grok`,
//!   `opencode`, `pi`, `omp`, `fx`, `hermes`, `antigravity`)
//! - Antigravity per-model quota buckets (`Gemini Models` vs `Claude and GPT models`)
//! - Incode CLI wrappers (`incode:antigravity::...`, `codex::...`, `claude-code::...`)
//! - All API providers (`api:*`, `incord`, `openrouter`, `anthropic`, `openai`, `gemini`, `zai`, `fal`, `runware`, `atlascloud`)
//!   with exact `:free` router exception when a valid key only has $0 prepaid balance
//! - Local on-device model (`local` / Incord Mini)

#![forbid(unsafe_code)]

use watchman_engine::harness_title;

use super::{ModelDisabledReason, WatchmanState};

/// Minimum positive USD API balance before an API route is treated as depleted (`cliFallback.ts`).
const MIN_API_BALANCE_USD: f64 = 0.05;

impl WatchmanState {
    /// Canonical provider id normalization (`agy` -> `antigravity`).
    pub fn normalize_provider_id(raw: &str) -> String {
        watchman_engine::normalize_provider_id(raw)
    }

    /// Returns why a specific `(agent, model)` pair cannot be selected right now
    /// (not installed, signed out / expired, 429 rate limit, 100% usage limit, or $0 API credits),
    /// or `None` when ready to select.
    pub fn model_disabled_reason(
        &self,
        agent_name: &str,
        model_id: Option<&str>,
    ) -> Option<ModelDisabledReason> {
        let norm = Self::normalize_provider_id(agent_name);

        // 1. Local on-device model (`local`)
        if norm == "local" {
            if !self.engine.inmem.online {
                return Some(ModelDisabledReason {
                    badge: "Offline",
                    detail: "Incord Mini requires local inmem :9180 to be running.".into(),
                });
            }
            return None;
        }

        // 2. API route (`api:<route>` or `incode` wrapping `<route>::<model>`)
        if norm == "api" || norm.starts_with("api:") || norm == "incode" {
            if let Some(m) = model_id {
                let raw = m
                    .trim_start_matches("incode:")
                    .trim_start_matches("api:")
                    .trim();
                if let Some((route_raw, model_part)) = raw.split_once("::") {
                    let route = route_raw.trim().to_ascii_lowercase();
                    // Check if Incode wraps an agent CLI (`antigravity::...`, `codex::...`, `claude-code::...`)
                    if let Some(driven_cli) = incode_driven_cli(&route) {
                        return self.cli_disabled_reason(driven_cli, Some(model_part));
                    }
                    return self.api_route_disabled_reason(&route, model_part);
                }
            }
            if let Some(route) = norm.strip_prefix("api:") {
                return self.api_route_disabled_reason(route, model_id.unwrap_or(""));
            }
            // Bare `incode` harness: check CLI installation
            if norm == "incode" && !self.is_cli_installed("incode") {
                return Some(ModelDisabledReason {
                    badge: "Not installed",
                    detail: "Incord Code CLI (incode) was not found.".into(),
                });
            }
            return None;
        }

        // 3. Any of the 12 agent CLIs (`claude`, `codex`, `copilot`, `cursor`, `grok`,
        //    `opencode`, `pi`, `omp`, `fx`, `hermes`, `antigravity`, `incode`)
        self.cli_disabled_reason(&norm, model_id)
    }

    /// Convenience wrapper checking provider-level availability (no specific model bucket).
    pub fn provider_unavailable_reason(&self, agent_name: &str) -> Option<&'static str> {
        self.model_disabled_reason(agent_name, None).map(|r| r.badge)
    }

    /// Canonical credit & sign-in gate shared by EVERY agent (Sessions, Chat, Orchestrator,
    /// Background Jobs, Fallback): true ONLY when `(provider, account_id, model)` is installed,
    /// genuinely signed in (or valid API key), has no auth/credit error, AND has >= 5% remaining
    /// quota headroom (used <= 95%, matching `cliFallback.ts::MIN_FALLBACK_HEADROOM_PERCENT`).
    pub fn is_account_in_credit(
        &self,
        provider: &str,
        account_id: &str,
        model_id: Option<&str>,
    ) -> bool {
        let norm = Self::normalize_provider_id(provider);
        if norm == "local" {
            return self.engine.inmem.online;
        }
        if norm == "api" || norm.starts_with("api:") {
            return self.model_disabled_reason(provider, model_id).is_none();
        }
        if !self.is_cli_installed(&norm) {
            return false;
        }
        let is_api_key = self
            .providers
            .snapshot
            .accounts
            .list_for(&norm)
            .iter()
            .find(|a| a.id == account_id)
            .is_some_and(|a| a.is_api_key());
        let signed_in = is_api_key
            || self
                .identity_for_account(&norm, account_id)
                .is_some_and(|i| i.signed_in)
            || self
                .usage_for_account(&norm, account_id)
                .is_some_and(|u| u.status == "ok" && u.error.is_none());
        if !signed_in && norm != "incode" {
            return false;
        }
        if let Some(u) = self.usage_for_account(&norm, account_id) {
            if u.status == "unavailable" || u.error.is_some() {
                return false;
            }
            if let Some(h) =
                self.account_headroom_percent(&norm, account_id, model_id.unwrap_or(""))
                && h < 5
            {
                return false;
            }
        }
        true
    }

    fn is_cli_installed(&self, norm: &str) -> bool {
        if let Some(info) = self
            .engine
            .agents
            .iter()
            .find(|a| Self::normalize_provider_id(&a.name) == norm)
        {
            return info.installed;
        }
        if let Some(cli) = self
            .providers
            .snapshot
            .clis
            .iter()
            .find(|c| Self::normalize_provider_id(&c.harness) == norm)
        {
            return cli.available;
        }
        true
    }

    /// Checks if an API company route in the Incode API company bar is unavailable (no key / 429 / $0 credits).
    pub fn api_company_disabled_reason(&self, route: &str) -> Option<ModelDisabledReason> {
        let clean = route.trim().to_ascii_lowercase();
        if let Some(driven_cli) = incode_driven_cli(&clean) {
            return self.cli_disabled_reason(driven_cli, None);
        }
        self.api_route_disabled_reason(&clean, "")
    }

    fn cli_disabled_reason(
        &self,
        norm: &str,
        model_id: Option<&str>,
    ) -> Option<ModelDisabledReason> {
        let title = harness_title(norm);

        if !self.is_cli_installed(norm) {
            return Some(ModelDisabledReason {
                badge: "Not installed",
                detail: format!("{title} CLI is not installed on this machine."),
            });
        }

        let active_id = self.active_account_id_for(norm);
        let usage = self.usage_for_account(norm, &active_id);
        let is_api_key_account = self
            .providers
            .snapshot
            .accounts
            .list_for(norm)
            .iter()
            .find(|a| a.id == active_id)
            .is_some_and(|a| a.is_api_key());
        let ident_signed_in = is_api_key_account
            || self
                .identity_for_account(norm, &active_id)
                .is_some_and(|i| i.signed_in);
        let live_ok = usage.is_some_and(|u| u.status == "ok");

        // 1. Check live usage errors & 100% exhaustion (including per-model Antigravity buckets!)
        if let Some(u) = usage {
            if let Some(err) = u.error.as_deref() {
                let low = err.to_ascii_lowercase();
                if low.contains("expired") || low.contains("sign-in") || low.contains("auth") {
                    return Some(ModelDisabledReason {
                        badge: "Signed out",
                        detail: format!("{title}: {err}"),
                    });
                }
                if low.contains("429") || low.contains("rate limit") || low.contains("too many") {
                    return Some(ModelDisabledReason {
                        badge: "429 limit",
                        detail: format!("{title}: {err}"),
                    });
                }
                if low.contains("credit") || low.contains("402") || low.contains("exhaust") {
                    return Some(ModelDisabledReason {
                        badge: "Out of credits",
                        detail: format!("{title}: {err}"),
                    });
                }
            }

            if u.status == "unavailable" {
                return Some(ModelDisabledReason {
                    badge: "Signed out",
                    detail: format!("{title} is not signed in or unavailable."),
                });
            }

            // Per-model bucket check for Antigravity (`Gemini Models` vs `Claude and GPT models`)
            if norm == "antigravity" && !u.groups.is_empty() {
                if let Some(m) = model_id {
                    let low_m = m.to_ascii_lowercase();
                    let wants_claude_gpt = low_m.contains("claude") || low_m.contains("gpt");
                    if let Some(group) = u.groups.iter().find(|g| {
                        let gl = g.label.to_ascii_lowercase();
                        if wants_claude_gpt {
                            gl.contains("claude") || gl.contains("gpt")
                        } else {
                            gl.contains("gemini")
                        }
                    }) {
                        let bucket_max = [&group.session, &group.weekly]
                            .into_iter()
                            .flatten()
                            .map(|w| w.used_percent)
                            .max()
                            .unwrap_or(0);
                        if bucket_max >= 100 {
                            return Some(ModelDisabledReason {
                                badge: "Limit reached",
                                detail: format!("{title} ({}) quota is 100% used.", group.label),
                            });
                        }
                        // This specific bucket still has room!
                        return None;
                    }
                } else {
                    // Provider-level check (no specific model): only unavailable when ALL buckets are 100% full!
                    let any_bucket_open = u.groups.iter().any(|g| {
                        let bmax = [&g.session, &g.weekly]
                            .into_iter()
                            .flatten()
                            .map(|w| w.used_percent)
                            .max()
                            .unwrap_or(0);
                        bmax < 100
                    });
                    if any_bucket_open {
                        return None;
                    }
                    return Some(ModelDisabledReason {
                        badge: "Limit reached",
                        detail: format!("{title} usage limit is 100% used across all model groups."),
                    });
                }
            }

            if u.tightest_percent().is_some_and(|pct| pct >= 100) {
                return Some(ModelDisabledReason {
                    badge: "Limit reached",
                    detail: format!("{title} usage limit is 100% used."),
                });
            }
        }

        // 2. Enforce sign-in check for ALL authenticated CLIs (when identities have been probed)
        let requires_login = matches!(
            norm,
            "claude" | "codex" | "antigravity" | "grok" | "copilot" | "opencode" | "cursor" | "hermes"
        );
        if requires_login && !ident_signed_in && !live_ok {
            return Some(ModelDisabledReason {
                badge: "Not signed in",
                detail: format!("Sign in to {title} in Settings → Providers to use its models."),
            });
        }

        None
    }

    /// Topic: api provider models
    /// Returns a disabled reason when an API route/model lacks a key, requires a paid key, or is cooling down.
    fn api_route_disabled_reason(
        &self,
        route: &str,
        model_part: &str,
    ) -> Option<ModelDisabledReason> {
        let clean = route.trim().to_ascii_lowercase();
        let is_free_model = model_part.trim().to_ascii_lowercase().ends_with(":free");

        if (clean == "incord" || clean == "manthan")
            && let Some(usd) = self.footer_usage.incord_balance_usd
                && usd <= MIN_API_BALANCE_USD
            {
                return Some(ModelDisabledReason {
                    badge: "Out of credits",
                    detail: format!("Incord API balance is ${usd:.2}."),
                });
            }

        // Check passive API credits & errors from inmem
        if let Some(credit) = self.footer_usage.api_credits.iter().find(|c| {
            c.route.eq_ignore_ascii_case(&clean)
                || c.title.to_ascii_lowercase().starts_with(&clean)
        }) {
            if let Some(err) = credit.error.as_deref() {
                let low = err.to_ascii_lowercase();
                if low.contains("401")
                    || low.contains("403")
                    || low.contains("unauthorized")
                    || low.contains("invalid api key")
                {
                    return Some(ModelDisabledReason {
                        badge: "Key invalid",
                        detail: format!("{}: {err}", credit.title),
                    });
                }
                if low.contains("429") || low.contains("rate limit") || low.contains("too many") {
                    return Some(ModelDisabledReason {
                        badge: "429 limit",
                        detail: format!("{}: {err}", credit.title),
                    });
                }
                if low.contains("402")
                    || low.contains("credit")
                    || low.contains("balance")
                    || low.contains("quota")
                {
                    return Some(ModelDisabledReason {
                        badge: "Out of credits",
                        detail: format!("{}: {err}", credit.title),
                    });
                }
            }
            if credit.limited
                && credit.left_usd.is_some_and(|v| v <= MIN_API_BALANCE_USD)
                && !is_free_model
            {
                return Some(ModelDisabledReason {
                    badge: "Out of credits",
                    detail: format!(
                        "{} has ${:.2} remaining.",
                        credit.title,
                        credit.left_usd.unwrap_or(0.0).max(0.0)
                    ),
                });
            }
        }

        // Check live Global API Key Pool (`inmem /v1/memory/agents/api-pool`)
        if let Some(pool) = self.providers.snapshot.api_pool.as_ref()
            && let Some(prov) = pool.providers.iter().find(|p| p.id == clean)
        {
            let model_clean = model_part.trim();
            let model_entry = (!model_clean.is_empty())
                .then(|| {
                    prov.models
                        .iter()
                        .find(|m| m.id.eq_ignore_ascii_case(model_clean))
                })
                .flatten();
            // Kilo Gateway officially serves free models anonymously with no API key required.
            let is_kilo_zero_key_free = clean == "kilo"
                && (model_entry.is_some_and(|m| m.free_available)
                    || model_clean.ends_with(":free")
                    || model_clean.ends_with("-free")
                    || model_clean.ends_with("/free")
                    || (model_clean.is_empty() && prov.models.iter().any(|m| m.free_available)));
            if is_kilo_zero_key_free && !prov.has_free_key && !prov.has_paid_key {
                return None;
            }
            if !prov.has_free_key && !prov.has_paid_key {
                return Some(ModelDisabledReason {
                    badge: "No key",
                    detail: format!("Add a {} key in Settings → Providers → Keys.", prov.name),
                });
            }
            if prov.has_free_key
                && !prov.has_paid_key
                && let Some(m) = model_entry
                && !m.free_available
            {
                let lbl = if m.label.is_empty() {
                    m.id.as_str()
                } else {
                    m.label.as_str()
                };
                return Some(ModelDisabledReason {
                    badge: "Needs paid key",
                    detail: format!(
                        "{lbl} requires a paid {} API key (your saved key is Free tier).",
                        prov.name
                    ),
                });
            }
            let prov_keys: Vec<_> = pool.keys.iter().filter(|k| k.provider == clean).collect();
            if !prov_keys.is_empty() && prov_keys.iter().all(|k| !k.ready) {
                return Some(ModelDisabledReason {
                    badge: "429 limit",
                    detail: format!("All {} keys are cooling down or at rate limit.", prov.name),
                });
            }
        }

        None
    }
}

fn incode_driven_cli(route: &str) -> Option<&'static str> {
    match route {
        "claude" | "claude-code" => Some("claude"),
        "codex" => Some("codex"),
        "agy" | "antigravity" => Some("antigravity"),
        "copilot" => Some("copilot"),
        "opencode" => Some("opencode"),
        "cursor" => Some("cursor"),
        "grok" => Some("grok"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use watchman_engine::{AgentModelInfo, AgentProviderInfo, ProviderUsageItem, UsageGroup, UsageWindow};

    #[test]
    fn gates_all_providers_unsigned_exhausted_buckets_and_api_credits() {
        let mut state = WatchmanState::default();
        state.engine.agents = vec![
            AgentProviderInfo {
                name: "claude".into(),
                label: "Claude".into(),
                installed: true,
                is_api: false,
                models: vec![AgentModelInfo { value: "opus".into(), label: "Opus".into(), ..Default::default() }],
            },
            AgentProviderInfo {
                name: "codex".into(),
                label: "Codex".into(),
                installed: true,
                is_api: false,
                models: vec![AgentModelInfo { value: "gpt-6.2-sol".into(), label: "GPT-6.2-Sol".into(), ..Default::default() }],
            },
            AgentProviderInfo {
                name: "copilot".into(),
                label: "GitHub Copilot".into(),
                installed: true,
                is_api: false,
                models: vec![AgentModelInfo { value: "auto".into(), label: "Auto".into(), ..Default::default() }],
            },
            AgentProviderInfo {
                name: "agy".into(),
                label: "Antigravity".into(),
                installed: true,
                is_api: false,
                models: vec![
                    AgentModelInfo { value: "gemini-4-neon".into(), label: "Gemini 4 Neon".into(), ..Default::default() },
                    AgentModelInfo { value: "claude-sonnet-5-5".into(), label: "Claude Sonnet".into(), ..Default::default() },
                ],
            },
        ];

        // Unsigned-in Claude AND unsigned-in Copilot are BOTH non-selectable!
        assert_eq!(state.provider_unavailable_reason("claude"), Some("Not signed in"));
        assert_eq!(state.provider_unavailable_reason("copilot"), Some("Not signed in"));
        state.select_model("claude".into(), "opus".into());
        assert_ne!(state.selected_agent, "claude");

        // Codex live usage -> selectable; 100% used -> Limit reached!
        state.footer_usage.providers.push(ProviderUsageItem {
            provider: "codex".into(),
            label: "Codex".into(),
            status: "ok".into(),
            session: Some(UsageWindow { label: "5h".into(), used_percent: 9, resets_at: None }),
            weekly: Some(UsageWindow { label: "7d".into(), used_percent: 22, resets_at: None }),
            monthly: None,
            groups: Vec::new(),
            error: None,
        });
        assert_eq!(state.provider_unavailable_reason("codex"), None);
        state.select_model("codex".into(), "gpt-6.2-sol".into());
        assert_eq!(state.selected_agent, "codex");

        state.footer_usage.providers[0].session.as_mut().unwrap().used_percent = 100;
        assert_eq!(state.provider_unavailable_reason("codex"), Some("Limit reached"));

        // Antigravity per-model bucket: Gemini 100% spent, Claude/GPT 0% spent!
        state.footer_usage.providers.push(ProviderUsageItem {
            provider: "antigravity".into(),
            label: "Antigravity".into(),
            status: "ok".into(),
            session: Some(UsageWindow { label: "5h".into(), used_percent: 100, resets_at: None }),
            weekly: None,
            monthly: None,
            groups: vec![
                UsageGroup {
                    label: "Gemini Models".into(),
                    session: Some(UsageWindow { label: "5h".into(), used_percent: 100, resets_at: None }),
                    weekly: None,
                },
                UsageGroup {
                    label: "Claude and GPT models".into(),
                    session: Some(UsageWindow { label: "5h".into(), used_percent: 0, resets_at: None }),
                    weekly: None,
                },
            ],
            error: None,
        });
        assert_eq!(
            state.model_disabled_reason("agy", Some("gemini-4-neon")).map(|r| r.badge),
            Some("Limit reached")
        );
        assert_eq!(
            state.model_disabled_reason("agy", Some("claude-sonnet-5-5")),
            None
        );

        // API route with $0 credits: paid model disabled, `:free` model stays selectable!
        state.footer_usage.api_credits.push(watchman_engine::ApiCreditItem {
            title: "OpenRouter".into(),
            route: "openrouter".into(),
            left_usd: Some(0.0),
            spent_usd: None,
            limited: true,
            connected: true,
            error: None,
        });
        assert_eq!(
            state.model_disabled_reason("api:openrouter", Some("anthropic/claude-opus")).map(|r| r.badge),
            Some("Out of credits")
        );
        assert_eq!(
            state.model_disabled_reason("api:openrouter", Some("deepseek/r1:free")),
            None
        );
    }

    /// Topic: tests
    /// Verifies paid-only models under a Free API pool key report `Needs paid key` while free models stay selectable.
    #[test]
    fn gates_paid_only_api_pool_model_when_only_free_key_is_saved() {
        let mut state = WatchmanState::default();
        state.providers.snapshot.api_pool = Some(watchman_engine::ApiPoolSnapshot {
            providers: vec![watchman_engine::ApiPoolProvider {
                id: "zai".into(),
                name: "Z.ai API".into(),
                has_free_key: true,
                has_paid_key: false,
                models: vec![
                    watchman_engine::ApiPoolModel {
                        id: "glm-5.3-flash".into(),
                        label: "Glm 5.3 Flash".into(),
                        free_available: true,
                        available_now: true,
                        ..Default::default()
                    },
                    watchman_engine::ApiPoolModel {
                        id: "glm-5.4".into(),
                        label: "Glm 5.4".into(),
                        free_available: false,
                        available_now: false,
                        ..Default::default()
                    },
                ],
                ..Default::default()
            }],
            ..Default::default()
        });
        assert_eq!(
            state.model_disabled_reason("incode", Some("incode:zai::glm-5.3-flash")),
            None
        );
        assert_eq!(
            state
                .model_disabled_reason("incode", Some("incode:zai::glm-5.4"))
                .map(|r| r.badge),
            Some("Needs paid key")
        );
    }
}
