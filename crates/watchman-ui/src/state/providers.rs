//! Settings › Providers state handlers (Accounts real OAuth/API-key sign-in,
//! Antigravity 3s login watcher, CLIs, Global API Key Pool, Legacy Keys, Fallback, Hooks).

#![forbid(unsafe_code)]

use rune::TextEdit;
use watchman_engine::{AddApiPoolKeyRequest, CustomApiService, ProviderAccountRecord};
use watchman_kit::NoticeKind;

use super::{AccountEditTarget, WatchmanState};

impl WatchmanState {
    pub fn refresh_providers(&mut self, force_refresh_models: bool) {
        if self.providers.loading {
            return;
        }
        self.providers.loading = true;
        if force_refresh_models {
            self.providers.refreshing_models = true;
        }
        let Some(handle) = self.app_handle.clone() else {
            // Headless test fallback: load local disk state synchronously without blocking HTTP
            self.providers.snapshot.accounts = watchman_engine::load_provider_accounts();
            self.providers.snapshot.prefs = watchman_engine::load_providers_prefs();
            self.providers.snapshot.legacy_keys = watchman_engine::load_legacy_cli_keys();
            self.providers.snapshot.api_fallback = watchman_engine::load_incode_api_fallback();
            self.providers.loaded = true;
            self.providers.loading = false;
            self.providers.refreshing_models = false;
            return;
        };
        let _ = rune::task::spawn("watchman-providers-poll", move || {
            let snap = watchman_engine::poll_providers_snapshot(force_refresh_models);
            handle.update_if(move |s, _| {
                s.providers.snapshot = snap;
                s.providers.loaded = true;
                s.providers.loading = false;
                s.providers.refreshing_models = false;
                // Auto-pick on cold-start race (`selected_agent.is_empty()`) OR re-validate when
                // the previously selected agent turns out to be signed out / unavailable.
                if s.selected_agent.is_empty()
                    || s.provider_unavailable_reason(&s.selected_agent).is_some()
                {
                    let active_h = s.engine.active_cli.clone().unwrap_or_default();
                    let pref_h = s.providers_effective_default_harness();
                    let chosen = [active_h, pref_h]
                        .into_iter()
                        .filter(|h| !h.trim().is_empty())
                        .find_map(|h| {
                            let hn = WatchmanState::normalize_provider_id(&h);
                            s.engine
                                .agents
                                .iter()
                                .find(|a| {
                                    a.installed
                                        && WatchmanState::normalize_provider_id(&a.name) == hn
                                        && s.provider_unavailable_reason(&a.name).is_none()
                                })
                                .cloned()
                        })
                        .or_else(|| {
                            s.engine
                                .agents
                                .iter()
                                .find(|a| {
                                    a.installed && s.provider_unavailable_reason(&a.name).is_none()
                                })
                                .cloned()
                        });
                    if let Some(first) = chosen {
                        let norm = WatchmanState::normalize_provider_id(&first.name);
                        let pref_model = s
                            .providers
                            .snapshot
                            .prefs
                            .default_models
                            .get(&norm)
                            .or_else(|| {
                                s.providers
                                    .snapshot
                                    .prefs
                                    .default_models
                                    .get(&first.name)
                            })
                            .cloned()
                            .filter(|m| !m.trim().is_empty());
                        let active_model = (!s.engine.active_cli_model.is_empty()
                            && s.engine.active_cli.as_deref().is_some_and(|ac| {
                                WatchmanState::normalize_provider_id(ac) == norm
                            }))
                        .then(|| s.engine.active_cli_model.clone());
                        let live_models = s.models_for_agent(&first.name);
                        let picked_model = pref_model
                            .or(active_model)
                            .or_else(|| live_models.first().map(|m| m.value.clone()))
                            .or_else(|| first.models.first().map(|m| m.value.clone()))
                            .unwrap_or_default();
                        s.selected_agent = first.name.clone();
                        s.selected_model = picked_model.clone();
                        if let Some(eff_raw) = s
                            .providers
                            .snapshot
                            .prefs
                            .default_efforts
                            .get(&norm)
                            .or_else(|| s.providers.snapshot.prefs.default_efforts.get(&first.name))
                        {
                            s.reasoning_effort = match eff_raw.trim().to_ascii_lowercase().as_str()
                            {
                                "low" => super::ReasoningEffort::Low,
                                "medium" | "med" => super::ReasoningEffort::Medium,
                                "xhigh" => super::ReasoningEffort::XHigh,
                                "max" => super::ReasoningEffort::Max,
                                _ => super::ReasoningEffort::High,
                            };
                        }
                        s.clamp_effort_to(
                            &first.name,
                            (!picked_model.is_empty()).then_some(picked_model.as_str()),
                        );
                        if s.is_orchestration_active() {
                            let ag = first.name.clone();
                            s.apply_orch_planner_default_for_agent(&ag);
                        }
                    }
                }
                s.sync_default_agent_tabs();
                if s.engine.agents.is_empty() && !s.engine_polling {
                    s.refresh_engines();
                }
                true
            });
        });
    }

    // ── Providers Tab 1: Accounts actions ────────────────────────────────────

    pub fn providers_start_add_account(&mut self, provider: &str) {
        self.providers.close_dropdowns();
        self.providers.account_label_input = TextEdit::default();
        self.providers.account_api_key_input = TextEdit::default();
        self.providers.editing_account = Some(AccountEditTarget {
            provider: provider.to_string(),
            account_id: None,
            auth: "subscription".into(),
        });
    }

    pub fn providers_start_rename_account(&mut self, rec: &ProviderAccountRecord) {
        self.providers.close_dropdowns();
        let mut edit = TextEdit::default();
        edit.text = rec.label.clone();
        self.providers.account_label_input = edit;
        self.providers.account_api_key_input = TextEdit::default();
        self.providers.editing_account = Some(AccountEditTarget {
            provider: rec.provider.clone(),
            account_id: Some(rec.id.clone()),
            auth: rec.auth.clone().unwrap_or_else(|| "subscription".into()),
        });
    }

    /// Renames an existing account, or adds a new account ONLY after real CLI OAuth / API-key sign-in succeeds!
    pub fn providers_save_account_editor(&mut self) {
        if self.providers.busy.is_some() {
            return;
        }
        let Some(target) = self.providers.editing_account.clone() else {
            return;
        };
        let label = self.providers.account_label_input.text.trim().to_string();
        if label.is_empty() {
            self.push_notice(
                NoticeKind::Warning,
                "Account name required",
                Some("Enter a name for this provider account profile.".into()),
                Some("providers"),
            );
            return;
        }

        // Rename existing account immediately
        if let Some(id) = target.account_id {
            let list = self
                .providers
                .snapshot
                .accounts
                .accounts
                .entry(target.provider.clone())
                .or_default();
            if let Some(existing) = list.iter_mut().find(|a| a.id == id) {
                existing.label = label;
            } else {
                list.push(ProviderAccountRecord {
                    id,
                    provider: target.provider.clone(),
                    label,
                    auth: if target.auth == "apiKey" {
                        Some("apiKey".into())
                    } else {
                        None
                    },
                });
            }
            self.providers.editing_account = None;
            self.providers.account_label_input = TextEdit::default();
            if let Err(err) =
                watchman_engine::save_provider_accounts(&self.providers.snapshot.accounts)
            {
                self.push_notice(
                    NoticeKind::Error,
                    "Couldn't rename account",
                    Some(err),
                    Some("providers"),
                );
            }
            return;
        }

        // Adding a NEW account -> MUST run real provider sign-in first (never fake-add!)
        let with_api_key = target.provider != "antigravity" && target.auth == "apiKey";
        let api_key = self.providers.account_api_key_input.text.trim().to_string();
        if with_api_key && api_key.is_empty() {
            self.push_notice(
                NoticeKind::Warning,
                "API key required",
                Some("Paste your API key to sign this account in.".into()),
                Some("providers"),
            );
            return;
        }

        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(self.next_id as u128);
        let new_id = format!("account-{ts}");
        let provider = target.provider.clone();
        let title = watchman_engine::harness_title(&provider);

        // Antigravity runs `/login` interactively inside Watchman's own Top Bar tab and redirects
        // back to Settings › Providers as soon as credentials land on disk (no external cmd popup!).
        if provider == "antigravity" {
            match self.open_antigravity_login_tab(&new_id, &label, true) {
                Ok((term_id, cancel)) => {
                    self.providers.editing_account = None;
                    self.providers.account_label_input = TextEdit::default();
                    self.providers.account_api_key_input = TextEdit::default();
                    self.watch_antigravity_account_login(new_id, label, true, term_id, cancel);
                    self.push_notice(
                        NoticeKind::Info,
                        "Antigravity sign-in opened in Top Bar",
                        Some("Type /login in the Antigravity tab — Watchman redirects back automatically after sign-in.".into()),
                        Some("providers"),
                    );
                }
                Err(err) => {
                    self.push_notice(
                        NoticeKind::Error,
                        "Antigravity sign-in failed",
                        Some(err),
                        Some("providers"),
                    );
                }
            }
            return;
        }

        self.providers.busy = Some(format!("add:{provider}"));

        let Some(handle) = self.app_handle.clone() else {
            self.providers.busy = None;
            return;
        };

        let _ = rune::task::spawn("watchman-account-signin", move || {
            let login_res = if with_api_key {
                watchman_engine::login_provider_account_api_key(&provider, &new_id, &api_key)
            } else {
                watchman_engine::login_provider_account_subscription(&provider, &new_id)
            };
            if login_res.is_ok() {
                watchman_engine::register_account_folder_with_inmem(&provider, &new_id);
            }
            handle.update_if(move |s, _| {
                s.providers.busy = None;
                match login_res {
                    Ok(()) => {
                        let list = s
                            .providers
                            .snapshot
                            .accounts
                            .accounts
                            .entry(provider.clone())
                            .or_default();
                        list.push(ProviderAccountRecord {
                            id: new_id.clone(),
                            provider: provider.clone(),
                            label: label.clone(),
                            auth: if with_api_key {
                                Some("apiKey".into())
                            } else {
                                None
                            },
                        });
                        if let Err(err) =
                            watchman_engine::save_provider_accounts(&s.providers.snapshot.accounts)
                        {
                            s.push_notice(
                                NoticeKind::Error,
                                "Signed in, but couldn't save account list",
                                Some(err),
                                Some("providers"),
                            );
                        } else {
                            s.providers.editing_account = None;
                            s.providers.account_label_input = TextEdit::default();
                            s.providers.account_api_key_input = TextEdit::default();
                            s.providers.snapshot.identities =
                                watchman_engine::probe_all_account_identities(
                                    &s.providers.snapshot.accounts,
                                );
                            s.refresh_providers(false);
                            s.refresh_usage();
                            s.push_notice(
                                NoticeKind::Success,
                                format!("Signed in {title} ({label})"),
                                None,
                                Some("providers"),
                            );
                        }
                    }
                    Err(err) => {
                        s.push_notice(
                            NoticeKind::Error,
                            format!("{title} sign-in failed"),
                            Some(err),
                            Some("providers"),
                        );
                    }
                }
                true
            });
        });
    }

    /// Runs the real CLI sign-in flow (`codex login`, `claude auth login`, `agy` terminal) for an existing account.
    pub fn providers_sign_in_existing_account(
        &mut self,
        provider: String,
        account_id: String,
        label: String,
    ) {
        if self.providers.busy.is_some() {
            return;
        }
        let title = watchman_engine::harness_title(&provider);
        if provider == "antigravity" {
            match self.open_antigravity_login_tab(&account_id, &label, true) {
                Ok((term_id, cancel)) => {
                    self.watch_antigravity_account_login(account_id, label, false, term_id, cancel);
                    self.push_notice(
                        NoticeKind::Info,
                        "Antigravity sign-in opened in Top Bar",
                        Some("Type /login in the Antigravity tab — Watchman redirects back automatically after sign-in.".into()),
                        Some("providers"),
                    );
                }
                Err(err) => {
                    self.push_notice(
                        NoticeKind::Error,
                        "Antigravity sign-in failed",
                        Some(err),
                        Some("providers"),
                    );
                }
            }
            return;
        }
        self.providers.busy = Some(format!("signin:{provider}:{account_id}"));
        let Some(handle) = self.app_handle.clone() else {
            self.providers.busy = None;
            return;
        };
        let _ = rune::task::spawn("watchman-existing-account-signin", move || {
            let res = watchman_engine::login_provider_account_subscription(&provider, &account_id);
            handle.update_if(move |s, _| {
                s.providers.busy = None;
                match res {
                    Ok(()) => {
                        s.providers.snapshot.identities =
                            watchman_engine::probe_all_account_identities(
                                &s.providers.snapshot.accounts,
                            );
                        s.refresh_providers(false);
                        s.refresh_usage();
                        s.push_notice(
                            NoticeKind::Success,
                            format!("Signed in to {title} ({label})"),
                            None,
                            Some("providers"),
                        );
                    }
                    Err(err) => {
                        s.push_notice(
                            NoticeKind::Error,
                            format!("{title} sign-in failed"),
                            Some(err),
                            Some("providers"),
                        );
                    }
                }
                true
            });
        });
    }

    /// Polls pure local Antigravity identity files every 2s (up to 5m) while the in-app
    /// Top-Bar `/login` tab is open. The instant credentials arrive on disk, saves the account
    /// (if new), registers it with Inmem, refreshes quota, closes the login tab, and redirects back!
    pub fn watch_antigravity_account_login(
        &self,
        account_id: String,
        label: String,
        save_new: bool,
        term_id: String,
        cancel: std::sync::Arc<std::sync::atomic::AtomicBool>,
    ) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let mut accounts = self.providers.snapshot.accounts.clone();
        if save_new {
            let list = accounts.accounts.entry("antigravity".to_string()).or_default();
            if !list.iter().any(|a| a.id == account_id) {
                list.push(ProviderAccountRecord {
                    id: account_id.clone(),
                    provider: "antigravity".to_string(),
                    label: label.clone(),
                    auth: None,
                });
            }
        }
        let key = format!("antigravity:{account_id}");
        let baseline = self
            .providers
            .snapshot
            .identities
            .get(&key)
            .and_then(|i| i.email.clone())
            .map(|e| e.trim().to_ascii_lowercase());

        let had_baseline = self.providers.snapshot.identities.contains_key(&key);

        let _ = rune::task::spawn("watchman-agy-login-watch", move || {
            for _ in 0..150 {
                if cancel.load(std::sync::atomic::Ordering::Acquire) {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_secs(2));
                if cancel.load(std::sync::atomic::Ordering::Acquire) {
                    return;
                }
                let cur_ids = watchman_engine::probe_all_account_identities(&accounts);
                if let Some(cur) = cur_ids.get(&key) {
                    let cur_email = cur.email.as_deref().map(|e| e.trim().to_ascii_lowercase());
                    let arrived = if save_new {
                        cur.signed_in
                    } else {
                        cur.signed_in
                            && (!had_baseline
                                || (cur_email.is_some() && cur_email != baseline))
                    };
                    if arrived {
                        if save_new {
                            watchman_engine::register_account_folder_with_inmem(
                                "antigravity",
                                &account_id,
                            );
                        }
                        let usage = watchman_engine::fetch_account_usage("antigravity", &account_id);
                        let models = watchman_engine::fetch_account_models("antigravity", &account_id);
                        let email_disp = cur.email.clone().unwrap_or_else(|| label.clone());
                        handle.update_if(move |s, _| {
                            if save_new {
                                let list = s
                                    .providers
                                    .snapshot
                                    .accounts
                                    .accounts
                                    .entry("antigravity".to_string())
                                    .or_default();
                                if !list.iter().any(|a| a.id == account_id) {
                                    list.push(ProviderAccountRecord {
                                        id: account_id.clone(),
                                        provider: "antigravity".to_string(),
                                        label: label.clone(),
                                        auth: None,
                                    });
                                }
                                let _ = watchman_engine::save_provider_accounts(
                                    &s.providers.snapshot.accounts,
                                );
                                s.select_provider_account("antigravity", &account_id);
                            }
                            s.providers.snapshot.identities = cur_ids;
                            if let Some(u) = usage {
                                s.providers.snapshot.account_usage.insert(key.clone(), u);
                            }
                            if let Some(m) = models {
                                s.providers.snapshot.account_models.insert(key, m);
                            }
                            s.complete_antigravity_login_redirect(&term_id);
                            s.refresh_providers(false);
                            s.refresh_usage();
                            s.push_notice(
                                NoticeKind::Success,
                                format!("Signed in to Antigravity ({email_disp})"),
                                None,
                                Some("providers"),
                            );
                            true
                        });
                        return;
                    }
                }
            }
        });
    }

    pub fn providers_set_default_account(&mut self, provider: &str, id: &str) {
        self.providers
            .snapshot
            .accounts
            .defaults
            .insert(provider.to_string(), id.to_string());
        if let Err(err) = watchman_engine::save_provider_accounts(&self.providers.snapshot.accounts)
        {
            self.push_notice(NoticeKind::Error, "Couldn't set default account", Some(err), Some("providers"));
        }
    }

    pub fn providers_remove_account(&mut self, provider: &str, id: &str) {
        if id == "default" {
            return;
        }
        if let Err(err) = watchman_engine::remove_provider_account_credentials(provider, id) {
            self.push_notice(
                NoticeKind::Error,
                "Couldn't remove account profile",
                Some(err),
                Some("providers"),
            );
            return;
        }
        if let Some(list) = self.providers.snapshot.accounts.accounts.get_mut(provider) {
            list.retain(|a| a.id != id);
        }
        if self.providers.snapshot.accounts.defaults.get(provider).map(String::as_str) == Some(id) {
            self.providers
                .snapshot
                .accounts
                .defaults
                .insert(provider.to_string(), "default".into());
        }
        if let Err(err) = watchman_engine::save_provider_accounts(&self.providers.snapshot.accounts)
        {
            self.push_notice(NoticeKind::Error, "Couldn't remove account", Some(err), Some("providers"));
        }
    }

    pub fn providers_toggle_show_remaining(&mut self) {
        self.providers.snapshot.prefs.show_remaining_usage =
            !self.providers.snapshot.prefs.show_remaining_usage;
        let _ = watchman_engine::save_providers_prefs(&self.providers.snapshot.prefs);
    }

    // ── Providers Tab 2: CLIs actions ────────────────────────────────────────

    pub fn providers_effective_default_harness(&self) -> String {
        if self.providers.cli_scope != "global"
            && let Some(ov) = self
                .providers
                .snapshot
                .prefs
                .project_overrides
                .get(&self.providers.cli_scope)
            && let Some(h) = ov.default_harness.as_ref()
        {
            return h.clone();
        }
        self.providers.snapshot.prefs.default_harness.clone()
    }

    pub fn providers_set_default_cli(&mut self, harness: &str) {
        if self.providers.cli_scope == "global" {
            self.providers.snapshot.prefs.default_harness = harness.to_string();
        } else {
            let entry = self
                .providers
                .snapshot
                .prefs
                .project_overrides
                .entry(self.providers.cli_scope.clone())
                .or_default();
            entry.default_harness = Some(harness.to_string());
        }
        let _ = watchman_engine::save_providers_prefs(&self.providers.snapshot.prefs);
        self.selected_agent = harness.to_string();
        let picked_model = self
            .providers
            .snapshot
            .prefs
            .default_models
            .get(harness)
            .cloned()
            .filter(|m| !m.trim().is_empty())
            .or_else(|| {
                self.models_for_agent(harness)
                    .first()
                    .map(|m| m.value.clone())
            });
        if let Some(ref m) = picked_model {
            self.selected_model = m.clone();
        }
        self.clamp_effort_to(harness, picked_model.as_deref());
        self.apply_orch_planner_default_for_agent(harness);
        let cli = harness.to_string();
        let _ = rune::task::spawn("watchman-set-default-cli", move || {
            let _ = watchman_engine::memory_engine::snapshot::set_active_cli_with_model(
                &cli,
                picked_model.as_deref(),
            );
        });
    }

    pub fn providers_set_cli_model(&mut self, harness: &str, model: String) {
        if self.providers.cli_scope == "global" {
            self.providers
                .snapshot
                .prefs
                .default_models
                .insert(harness.to_string(), model.clone());
        } else {
            let entry = self
                .providers
                .snapshot
                .prefs
                .project_overrides
                .entry(self.providers.cli_scope.clone())
                .or_default();
            entry.default_models.insert(harness.to_string(), model.clone());
        }
        self.providers.open_cli_model_dd = None;
        let _ = watchman_engine::save_providers_prefs(&self.providers.snapshot.prefs);
        if Self::normalize_provider_id(&self.selected_agent)
            == Self::normalize_provider_id(harness)
        {
            self.selected_model = model.clone();
            self.clamp_effort_to(harness, (!model.is_empty()).then_some(model.as_str()));
            let cli = harness.to_string();
            let _ = rune::task::spawn("watchman-sync-cli-model", move || {
                let _ = watchman_engine::memory_engine::snapshot::set_active_cli_with_model(
                    &cli,
                    (!model.is_empty()).then_some(model.as_str()),
                );
            });
        }
    }

    pub fn providers_set_cli_effort(&mut self, harness: &str, effort: String) {
        if effort.is_empty() || effort == "last-used" {
            self.providers.snapshot.prefs.default_efforts.remove(harness);
        } else {
            self.providers
                .snapshot
                .prefs
                .default_efforts
                .insert(harness.to_string(), effort);
        }
        self.providers.open_cli_effort_dd = None;
        let _ = watchman_engine::save_providers_prefs(&self.providers.snapshot.prefs);
    }

    pub fn providers_toggle_cli_picker(&mut self, harness: &str) {
        if self.providers.cli_scope == "global" {
            let hidden = &mut self.providers.snapshot.prefs.hidden_in_picker;
            if let Some(pos) = hidden.iter().position(|h| h == harness) {
                hidden.remove(pos);
            } else {
                hidden.push(harness.to_string());
            }
        } else {
            let entry = self
                .providers
                .snapshot
                .prefs
                .project_overrides
                .entry(self.providers.cli_scope.clone())
                .or_default();
            if let Some(pos) = entry.hidden_in_picker.iter().position(|h| h == harness) {
                entry.hidden_in_picker.remove(pos);
            } else {
                entry.hidden_in_picker.push(harness.to_string());
            }
        }
        let _ = watchman_engine::save_providers_prefs(&self.providers.snapshot.prefs);
    }

    pub fn providers_save_cli_binary_path(&mut self, harness: &str, custom: Option<String>) {
        let trimmed = custom
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);
        let status = watchman_engine::inspect_cli_binary(harness, trimmed.as_deref());
        if let Some(err) = status.error.clone() {
            self.push_notice(
                NoticeKind::Error,
                format!("{} CLI path invalid", watchman_engine::harness_title(harness)),
                Some(err),
                Some("providers"),
            );
            return;
        }
        match trimmed {
            Some(path) => {
                self.providers
                    .snapshot
                    .prefs
                    .binary_paths
                    .insert(harness.to_string(), path);
            }
            None => {
                self.providers.snapshot.prefs.binary_paths.remove(harness);
            }
        }
        let _ = watchman_engine::save_providers_prefs(&self.providers.snapshot.prefs);
        if let Some(slot) = self
            .providers
            .snapshot
            .clis
            .iter_mut()
            .find(|c| c.harness == harness)
        {
            *slot = status;
        } else {
            self.providers.snapshot.clis.push(status);
        }
        self.providers.editing_cli_binary = false;
        self.providers.open_cli_binary_pop = None;
    }

    // ── Providers Tab 3: Keys actions ────────────────────────────────────────

    pub fn providers_toggle_pool_config(
        &mut self,
        serial_fallback: Option<bool>,
        prefer_free_first: Option<bool>,
        prefer_gemini_tts: Option<bool>,
    ) {
        if let Some(pool) = self.providers.snapshot.api_pool.as_mut() {
            if let Some(v) = serial_fallback {
                pool.serial_fallback = v;
            }
            if let Some(v) = prefer_free_first {
                pool.prefer_free_first = v;
            }
            if let Some(v) = prefer_gemini_tts {
                pool.prefer_gemini_tts = v;
            }
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let _ = rune::task::spawn("watchman-api-pool-config", move || {
            let res = watchman_engine::update_api_pool_config(
                serial_fallback,
                prefer_free_first,
                prefer_gemini_tts,
            );
            handle.update_if(move |s, _| {
                match res {
                    Ok(snap) => s.providers.snapshot.api_pool = Some(snap),
                    Err(err) => s.push_notice(
                        NoticeKind::Error,
                        "Couldn't update API pool settings",
                        Some(err),
                        Some("api-pool"),
                    ),
                }
                true
            });
        });
    }

    pub fn providers_add_pool_key(&mut self) {
        let key = self.providers.pool_key_input.text.trim().to_string();
        if key.is_empty() {
            return;
        }
        let provider = self.providers.pool_provider.clone();
        let tier = self.providers.pool_tier.clone();
        let scope = self.providers.pool_scope.clone();
        let label = self.providers.pool_label_input.text.trim().to_string();
        let rpm_limit = self
            .providers
            .pool_rpm_input
            .text
            .trim()
            .parse::<u64>()
            .ok()
            .filter(|v| *v > 0);
        let rpd_limit = self
            .providers
            .pool_rpd_input
            .text
            .trim()
            .parse::<u64>()
            .ok()
            .filter(|v| *v > 0);

        let req = AddApiPoolKeyRequest {
            provider: provider.clone(),
            label: (!label.is_empty()).then_some(label),
            tier: tier.clone(),
            scope: scope.clone(),
            key,
            rpm_limit,
            rpd_limit,
        };
        self.providers.busy = Some("add-pool-key".into());
        let Some(handle) = self.app_handle.clone() else {
            self.providers.busy = None;
            return;
        };
        let _ = rune::task::spawn("watchman-add-pool-key", move || {
            let res = watchman_engine::add_api_pool_key(&req);
            handle.update_if(move |s, _| {
                s.providers.busy = None;
                match res {
                    Ok(snap) => {
                        s.providers.snapshot.api_pool = Some(snap);
                        s.providers.pool_key_input = TextEdit::default();
                        s.providers.pool_label_input = TextEdit::default();
                        s.providers.pool_rpm_input = TextEdit::default();
                        s.providers.pool_rpd_input = TextEdit::default();
                        s.push_notice(
                            NoticeKind::Success,
                            format!(
                                "Added {} ({tier} · {scope}) key",
                                watchman_engine::api_pool_provider_label(&provider)
                            ),
                            None,
                            Some("api-pool"),
                        );
                    }
                    Err(err) => s.push_notice(
                        NoticeKind::Error,
                        "Couldn't add API key",
                        Some(err),
                        Some("api-pool"),
                    ),
                }
                true
            });
        });
    }

    pub fn providers_remove_pool_key(&mut self, id: String) {
        self.providers.busy = Some(format!("rm-pool-key:{id}"));
        let Some(handle) = self.app_handle.clone() else {
            self.providers.busy = None;
            return;
        };
        let _ = rune::task::spawn("watchman-rm-pool-key", move || {
            let res = watchman_engine::remove_api_pool_key(&id);
            handle.update_if(move |s, _| {
                s.providers.busy = None;
                match res {
                    Ok(snap) => s.providers.snapshot.api_pool = Some(snap),
                    Err(err) => s.push_notice(
                        NoticeKind::Error,
                        "Couldn't remove API key",
                        Some(err),
                        Some("api-pool"),
                    ),
                }
                true
            });
        });
    }

    pub fn providers_reset_pool_key(&mut self, id: String) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let _ = rune::task::spawn("watchman-reset-pool-key", move || {
            let res = watchman_engine::reset_api_pool_key_cooldown(&id);
            handle.update_if(move |s, _| {
                match res {
                    Ok(snap) => s.providers.snapshot.api_pool = Some(snap),
                    Err(err) => s.push_notice(
                        NoticeKind::Error,
                        "Couldn't reset key cooldown",
                        Some(err),
                        Some("api-pool"),
                    ),
                }
                true
            });
        });
    }

    pub fn providers_save_legacy_key(&mut self) {
        let Some((provider, name)) = self.providers.editing_legacy_key.clone() else {
            return;
        };
        let val = self.providers.legacy_key_input.text.trim().to_string();
        if val.is_empty() {
            return;
        }
        match watchman_engine::save_legacy_cli_key(&provider, &name, &val) {
            Ok(()) => {
                self.providers.editing_legacy_key = None;
                self.providers.legacy_key_input = TextEdit::default();
                self.providers.snapshot.legacy_keys = watchman_engine::load_legacy_cli_keys();
                self.push_notice(
                    NoticeKind::Success,
                    format!("Saved {name}"),
                    None,
                    Some("providers"),
                );
            }
            Err(err) => {
                self.push_notice(
                    NoticeKind::Error,
                    format!("Couldn't save {name}"),
                    Some(err),
                    Some("providers"),
                );
            }
        }
    }

    pub fn providers_remove_legacy_key(&mut self, provider: &str, name: &str) {
        match watchman_engine::remove_legacy_cli_key(provider, name) {
            Ok(()) => {
                self.providers.snapshot.legacy_keys = watchman_engine::load_legacy_cli_keys();
            }
            Err(err) => {
                self.push_notice(
                    NoticeKind::Error,
                    format!("Couldn't remove {name}"),
                    Some(err),
                    Some("providers"),
                );
            }
        }
    }

    pub fn providers_save_fallback(&mut self, next: Vec<String>) {
        self.providers.snapshot.api_fallback = next.clone();
        if let Err(err) = watchman_engine::save_incode_api_fallback(&next) {
            self.push_notice(
                NoticeKind::Error,
                "Couldn't save API fallback order",
                Some(err),
                Some("incode"),
            );
        }
    }

    pub fn providers_add_custom_service(&mut self) {
        let svc = CustomApiService {
            group: self.providers.custom_svc_group.text.trim().to_string(),
            name: self.providers.custom_svc_name.text.trim().to_string(),
            url: self.providers.custom_svc_url.text.trim().to_string(),
            model: self.providers.custom_svc_model.text.trim().to_string(),
            key_env: self.providers.custom_svc_key_env.text.trim().to_string(),
            format: self.providers.custom_svc_format.clone(),
        };
        match watchman_engine::add_incode_api_service(&svc) {
            Ok(()) => {
                let heading = svc.group.clone();
                self.providers.custom_svc_group = TextEdit::default();
                self.providers.custom_svc_name = TextEdit::default();
                self.providers.custom_svc_url = TextEdit::default();
                self.providers.custom_svc_model = TextEdit::default();
                self.providers.custom_svc_key_env = TextEdit::default();
                self.providers.snapshot.legacy_keys = watchman_engine::load_legacy_cli_keys();
                self.push_notice(
                    NoticeKind::Success,
                    format!("Added custom endpoint {heading}"),
                    Some("Save its API key in the Global API Key Pool above.".into()),
                    Some("incode"),
                );
            }
            Err(err) => {
                self.push_notice(
                    NoticeKind::Error,
                    "Couldn't add custom API endpoint",
                    Some(err),
                    Some("incode"),
                );
            }
        }
    }

    // ── Providers Tab 4: Hooks actions ───────────────────────────────────────

    pub fn providers_set_hook(&mut self, id: String, label: String, on: bool) {
        self.providers.confirm_turn_off_hook = None;
        self.providers.busy = Some(format!("hook:{id}"));
        let Some(handle) = self.app_handle.clone() else {
            self.providers.busy = None;
            return;
        };
        let _ = rune::task::spawn("watchman-set-provider-hook", move || {
            let res = watchman_engine::set_provider_hooks(&id, on);
            let refreshed_mod = if id == "claude" {
                watchman_engine::fetch_claude_mod().ok()
            } else {
                None
            };
            handle.update_if(move |s, _| {
                s.providers.busy = None;
                match res {
                    Ok(change) => {
                        if let Some(updated) = change.provider
                            && let Some(list) = s.providers.snapshot.hooks.as_mut()
                            && let Some(slot) = list.iter_mut().find(|p| p.id == updated.id)
                        {
                            *slot = updated;
                        }
                        if let Some(m) = refreshed_mod {
                            s.providers.snapshot.claude_mod = Some(m);
                        }
                        s.providers.last_switch_row = Some(id.clone());
                        s.providers.last_switch_steps = change.steps;
                        if !change.ok {
                            s.push_notice(
                                NoticeKind::Warning,
                                format!("{label} did not fully switch"),
                                Some("Check the steps shown under the agent row.".into()),
                                Some("hooks"),
                            );
                        }
                    }
                    Err(err) => s.push_notice(
                        NoticeKind::Error,
                        format!("Couldn't turn {label} {}", if on { "on" } else { "off" }),
                        Some(err),
                        Some("hooks"),
                    ),
                }
                true
            });
        });
    }

    pub fn providers_set_claude_delivery(&mut self, delivery: String) {
        self.providers.confirm_claude_delivery = None;
        self.providers.busy = Some("claude-delivery".into());
        let Some(handle) = self.app_handle.clone() else {
            self.providers.busy = None;
            return;
        };
        let _ = rune::task::spawn("watchman-claude-delivery", move || {
            let res = watchman_engine::set_claude_delivery(&delivery);
            handle.update_if(move |s, _| {
                s.providers.busy = None;
                match res {
                    Ok(change) => {
                        let next_delivery = change.status.delivery.clone();
                        s.providers.snapshot.claude_mod = Some(change.status);
                        if let Some(list) = s.providers.snapshot.hooks.as_mut()
                            && let Some(claude) = list.iter_mut().find(|p| p.id == "claude")
                        {
                            claude.delivery = Some(next_delivery);
                        }
                        s.providers.last_switch_row = Some("claude-delivery".into());
                        s.providers.last_switch_steps = change.steps;
                    }
                    Err(err) => s.push_notice(
                        NoticeKind::Error,
                        "Couldn't switch Claude Code connection",
                        Some(err),
                        Some("hooks"),
                    ),
                }
                true
            });
        });
    }

    pub fn providers_toggle_claude_hooks(&mut self) {
        self.providers.snapshot.prefs.claude_hooks = !self.providers.snapshot.prefs.claude_hooks;
        let _ = watchman_engine::save_providers_prefs(&self.providers.snapshot.prefs);
    }

    // ── Multi-Account Selection, Usage, Footer Add/Manage & Incode API Catalog ──

    pub fn supports_multi_accounts(provider: &str) -> bool {
        let norm = Self::normalize_provider_id(provider);
        watchman_engine::PROVIDER_ACCOUNT_PROVIDERS.contains(&norm.as_str())
    }

    pub fn active_account_id_for(&self, provider: &str) -> String {
        let norm = Self::normalize_provider_id(provider);
        if let Some(proj) = self.current_project() {
            let pkey = watchman_engine::normalize_project_key(&proj.path);
            if let Some(sel) = self
                .providers
                .snapshot
                .accounts
                .selections
                .get(&pkey)
                .and_then(|m| m.get(&norm))
                .filter(|id| !id.trim().is_empty())
            {
                return sel.clone();
            }
        }
        self.providers.snapshot.accounts.default_id_for(&norm)
    }

    pub fn select_provider_account(&mut self, provider: &str, account_id: &str) {
        let norm = Self::normalize_provider_id(provider);
        self.providers
            .snapshot
            .accounts
            .defaults
            .insert(norm.clone(), account_id.to_string());
        if let Some(proj) = self.current_project() {
            let pkey = watchman_engine::normalize_project_key(&proj.path);
            self.providers
                .snapshot
                .accounts
                .selections
                .entry(pkey)
                .or_default()
                .insert(norm.clone(), account_id.to_string());
        }
        if self.app_handle.is_some()
            && let Err(err) =
                watchman_engine::save_provider_accounts(&self.providers.snapshot.accounts)
        {
            self.push_notice(
                NoticeKind::Error,
                "Couldn't save active account",
                Some(err),
                Some("providers"),
            );
        }
        let key = format!("{norm}:{account_id}");
        let need_usage = !self.providers.snapshot.account_usage.contains_key(&key);
        let need_models = norm == "antigravity"
            && !self.providers.snapshot.account_models.contains_key(&key);
        if (need_usage || need_models)
            && let Some(handle) = self.app_handle.clone()
        {
            let prov_bg = norm.clone();
            let acc_bg = account_id.to_string();
            let _ = rune::task::spawn("watchman-account-switch-refresh", move || {
                let usage = if need_usage {
                    watchman_engine::fetch_account_usage(&prov_bg, &acc_bg)
                } else {
                    None
                };
                let models = if need_models {
                    watchman_engine::fetch_account_models(&prov_bg, &acc_bg)
                } else {
                    None
                };
                handle.update_if(move |s, _| {
                    let mut changed = false;
                    if let Some(u) = usage {
                        s.providers.snapshot.account_usage.insert(key.clone(), u);
                        changed = true;
                    }
                    if let Some(m) = models {
                        s.providers.snapshot.account_models.insert(key, m);
                        changed = true;
                    }
                    changed
                });
            });
        }
    }

    /// Returns the live models for `provider` (for Antigravity, prefers the active account's
    /// own `agy models` list so Claude Sonnet & GPT models on isolated profiles appear accurately).
    pub fn models_for_agent(&self, provider: &str) -> Vec<watchman_engine::AgentModelInfo> {
        let norm = Self::normalize_provider_id(provider);
        if norm == "antigravity" {
            let active_id = self.active_account_id_for("antigravity");
            if let Some(acct_models) = self
                .providers
                .snapshot
                .account_models
                .get(&format!("antigravity:{active_id}"))
                && !acct_models.is_empty()
            {
                return acct_models.clone();
            }
        }
        if let Some(prov) = self
            .engine
            .agents
            .iter()
            .find(|a| a.name == provider || Self::normalize_provider_id(&a.name) == norm)
        {
            return watchman_engine::collapse_effort_model_variants(prov.models.clone());
        }
        Vec::new()
    }

    pub fn identity_for_account(
        &self,
        provider: &str,
        account_id: &str,
    ) -> Option<&watchman_engine::AccountIdentity> {
        let norm = Self::normalize_provider_id(provider);
        self.providers
            .snapshot
            .identities
            .get(&format!("{norm}:{account_id}"))
    }

    pub fn usage_for_account(
        &self,
        provider: &str,
        account_id: &str,
    ) -> Option<&watchman_engine::ProviderUsageItem> {
        let norm = Self::normalize_provider_id(provider);
        self.providers
            .snapshot
            .account_usage
            .get(&format!("{norm}:{account_id}"))
            .or_else(|| {
                if account_id == "default" {
                    self.footer_usage
                        .providers
                        .iter()
                        .find(|p| p.provider == norm)
                } else {
                    None
                }
            })
    }

    /// Picks the healthiest alternate account for `provider` when the active one is low (>=80%) or exhausted (100%).
    pub fn best_alternative_account(
        &self,
        provider: &str,
        active_id: &str,
    ) -> Option<ProviderAccountRecord> {
        let norm = Self::normalize_provider_id(provider);
        let active_pct = self
            .usage_for_account(&norm, active_id)
            .and_then(|u| u.tightest_percent())
            .unwrap_or(0);
        if active_pct < 80 {
            return None;
        }
        let mut best: Option<(u8, ProviderAccountRecord)> = None;
        for acc in self.providers.snapshot.accounts.list_for(&norm) {
            if acc.id == active_id {
                continue;
            }
            if !self.is_account_in_credit(&norm, &acc.id, None) {
                continue;
            }
            let Some(u) = self.usage_for_account(&norm, &acc.id) else {
                continue;
            };
            let pct = u.tightest_percent().unwrap_or(100);
            if pct <= 95 && best.as_ref().is_none_or(|(bp, _)| pct < *bp) {
                best = Some((pct, acc));
            }
        }
        best.map(|(_, acc)| acc)
    }

    pub fn open_manage_provider_accounts(&mut self) {
        self.close_popovers();
        self.providers.tab = super::ProvidersTab::Accounts;
        self.open_settings(super::SettingsSection::Providers);
    }

    pub fn footer_start_add_account(&mut self) {
        self.footer_add_account_name = TextEdit::default();
        self.footer_add_account_auth = "subscription".into();
        self.footer_add_account_key = TextEdit::default();
        self.footer_usage_view = super::FooterUsageView::AddAccount;
    }

    /// Real sign-in + add flow triggered directly from the Footer AI usage popover (`AddProviderAccount`).
    pub fn footer_submit_add_account(&mut self, provider: String) {
        if self.providers.busy.is_some() {
            return;
        }
        let norm = Self::normalize_provider_id(&provider);
        let label = self.footer_add_account_name.text.trim().to_string();
        if label.is_empty() {
            self.push_notice(
                NoticeKind::Warning,
                "Account name required",
                Some("Enter a name for this account (e.g. Work, Personal).".into()),
                Some("providers"),
            );
            return;
        }
        let with_api_key = norm != "antigravity" && self.footer_add_account_auth == "apiKey";
        let api_key = self.footer_add_account_key.text.trim().to_string();
        if with_api_key && api_key.is_empty() {
            self.push_notice(
                NoticeKind::Warning,
                "API key required",
                Some("Paste your API key to sign this account in.".into()),
                Some("providers"),
            );
            return;
        }

        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(self.next_id as u128);
        let new_id = format!("account-{ts}");
        let title = watchman_engine::harness_title(&norm);
        if norm == "antigravity" {
            self.active_popover = None;
            self.footer_usage_view = super::FooterUsageView::Usage;
            match self.open_antigravity_login_tab(&new_id, &label, false) {
                Ok((term_id, cancel)) => {
                    self.footer_add_account_name = TextEdit::default();
                    self.footer_add_account_key = TextEdit::default();
                    self.watch_antigravity_account_login(new_id, label, true, term_id, cancel);
                    self.push_notice(
                        NoticeKind::Info,
                        "Antigravity sign-in opened in Top Bar",
                        Some("Type /login in the Antigravity tab — Watchman redirects back automatically after sign-in.".into()),
                        Some("providers"),
                    );
                }
                Err(err) => {
                    self.push_notice(
                        NoticeKind::Error,
                        "Antigravity sign-in failed",
                        Some(err),
                        Some("providers"),
                    );
                }
            }
            return;
        }
        self.providers.busy = Some(format!("add:{norm}"));

        let Some(handle) = self.app_handle.clone() else {
            self.providers.busy = None;
            return;
        };

        let _ = rune::task::spawn("watchman-footer-add-account", move || {
            let login_res = if with_api_key {
                watchman_engine::login_provider_account_api_key(&norm, &new_id, &api_key)
            } else {
                watchman_engine::login_provider_account_subscription(&norm, &new_id)
            };
            if login_res.is_ok() {
                watchman_engine::register_account_folder_with_inmem(&norm, &new_id);
            }
            handle.update_if(move |s, _| {
                s.providers.busy = None;
                match login_res {
                    Ok(()) => {
                        let list = s
                            .providers
                            .snapshot
                            .accounts
                            .accounts
                            .entry(norm.clone())
                            .or_default();
                        list.push(ProviderAccountRecord {
                            id: new_id.clone(),
                            provider: norm.clone(),
                            label: label.clone(),
                            auth: if with_api_key {
                                Some("apiKey".into())
                            } else {
                                None
                            },
                        });
                        s.select_provider_account(&norm, &new_id);
                        s.footer_add_account_name = TextEdit::default();
                        s.footer_add_account_key = TextEdit::default();
                        s.footer_usage_view = super::FooterUsageView::Usage;
                        s.providers.snapshot.identities =
                            watchman_engine::probe_all_account_identities(
                                &s.providers.snapshot.accounts,
                            );
                        s.refresh_providers(false);
                        s.refresh_usage();
                        s.push_notice(
                            NoticeKind::Success,
                            format!("Signed in {title} ({label})"),
                            None,
                            Some("providers"),
                        );
                    }
                    Err(err) => {
                        s.push_notice(
                            NoticeKind::Error,
                            format!("{title} sign-in failed"),
                            Some(err),
                            Some("providers"),
                        );
                    }
                }
                true
            });
        });
    }

    /// Returns true if a route belongs to a CLI subscription harness (never a bare API provider!).
    pub fn is_cli_subscription_route(route: &str) -> bool {
        matches!(
            route.trim().to_ascii_lowercase().as_str(),
            "claude"
                | "claude-code"
                | "claude_code"
                | "claude-cli"
                | "codex"
                | "codex-cli"
                | "agy"
                | "antigravity"
                | "antigravity-cli"
                | "copilot"
                | "grok"
                | "opencode"
                | "cursor"
                | "pi"
                | "omp"
                | "fx"
                | "hermes"
                | "provider"
                | "cli"
        )
    }

    fn looks_like_cli_subscription_model(model_id: &str, label: &str) -> bool {
        let low_id = model_id.to_ascii_lowercase();
        let low_lbl = label.to_ascii_lowercase();
        low_lbl.contains("claude code cli")
            || low_lbl.contains("codex cli")
            || low_lbl.contains("antigravity cli")
            || low_lbl.contains("copilot cli")
            || low_id.starts_with("claude-code")
            || low_id.starts_with("claude_code")
            || low_id.starts_with("claude-cli")
    }

    /// Clean, short display name for an API provider (strips noisy parentheticals like
    /// `(LLM · Image · Video · Audio)` so text never overflows frames — modalities are shown as icons!).
    pub fn clean_api_company_name(raw_name: &str, route: &str) -> String {
        let r = route.trim().to_ascii_lowercase();
        if r == "anthropic" {
            return "Anthropic".to_string();
        }
        if r == "openai" {
            return "OpenAI".to_string();
        }
        if r == "gemini" || r == "google" {
            return "Gemini".to_string();
        }
        if r == "fal" {
            return "Fal.ai".to_string();
        }
        if r == "runware" {
            return "Runware".to_string();
        }
        if r == "atlascloud" {
            return "Atlas Cloud".to_string();
        }
        if r == "openrouter" {
            return "OpenRouter".to_string();
        }
        if r == "zai" || r == "z-ai" {
            return "Z.ai".to_string();
        }
        // Clean short names for Groq, Cerebras, Kilo Gateway, NVIDIA NIM, Alibaba, and DeepSeek.
        if r == "groq" {
            return "Groq".to_string();
        }
        if r == "cerebras" {
            return "Cerebras".to_string();
        }
        if r == "kilo" || r == "kilo-gateway" {
            return "Kilo".to_string();
        }
        if r == "nvidia" || r == "nvidia-nim" || r == "nim" {
            return "NVIDIA".to_string();
        }
        if r == "alibaba" || r == "dashscope" {
            return "Alibaba".to_string();
        }
        if r == "deepseek" {
            return "DeepSeek".to_string();
        }
        if r == "incord" || r == "manthan" {
            return "Manthan".to_string();
        }
        let no_parens = raw_name
            .split('(')
            .next()
            .unwrap_or(raw_name)
            .trim()
            .trim_end_matches(" API")
            .trim_end_matches(" api")
            .trim_end_matches(" free models")
            .trim();
        if no_parens.is_empty() {
            route.to_string()
        } else {
            no_parens.to_string()
        }
    }

    /// Detects supported modalities (`(has_text, has_image, has_video, has_audio)`) for an API route
    /// so model selectors render clean compact icons instead of long `(LLM · Image · Video · Audio)` strings!
    pub fn api_company_modalities(&self, route: &str) -> (bool, bool, bool, bool) {
        let r = route.trim().to_ascii_lowercase();
        let mut text_ok = false;
        let mut image_ok = false;
        let mut video_ok = false;
        let mut audio_ok = false;
        if let Some(pool) = self.providers.snapshot.api_pool.as_ref()
            && let Some(prov) = pool.providers.iter().find(|p| p.id.eq_ignore_ascii_case(&r))
        {
            let low_name = prov.name.to_ascii_lowercase();
            if low_name.contains("llm") || low_name.contains("text") || low_name.contains("chat") {
                text_ok = true;
            }
            if low_name.contains("image") {
                image_ok = true;
            }
            if low_name.contains("video") {
                video_ok = true;
            }
            if low_name.contains("audio") || low_name.contains("voice") || low_name.contains("tts") {
                audio_ok = true;
            }
            for m in &prov.models {
                match m.modality {
                    watchman_engine::ApiModelModality::Image => image_ok = true,
                    watchman_engine::ApiModelModality::Video => video_ok = true,
                    watchman_engine::ApiModelModality::Voice => audio_ok = true,
                    watchman_engine::ApiModelModality::Llm => text_ok = true,
                }
            }
        }
        if !text_ok && !image_ok && !video_ok && !audio_ok {
            text_ok = true;
        }
        (text_ok, image_ok, video_ok, audio_ok)
    }

    /// Topic: api provider models
    /// Looks up the live API pool provider and model record for a routed `incode:<route>::<model>`
    /// or `api:<route>` selection so pickers can display `Free` badges and rate limits.
    pub fn api_pool_model_for(
        &self,
        agent_name: &str,
        model_value: &str,
    ) -> Option<(
        &watchman_engine::ApiPoolProvider,
        &watchman_engine::ApiPoolModel,
    )> {
        let (route, model_id) = watchman_engine::unwrap_api_chat_target(agent_name, model_value);
        let pool = self.providers.snapshot.api_pool.as_ref()?;
        let prov = pool
            .providers
            .iter()
            .find(|p| p.id.eq_ignore_ascii_case(&route))?;
        let model = prov
            .models
            .iter()
            .find(|m| m.id.eq_ignore_ascii_case(&model_id))?;
        Some((prov, model))
    }

    /// Topic: api provider models
    /// Returns true when the given API pool provider route has at least one saved free or paid key.
    pub fn api_route_has_key(&self, route: &str) -> bool {
        let r = route.trim();
        self.providers
            .snapshot
            .api_pool
            .as_ref()
            .and_then(|pool| {
                pool.providers
                    .iter()
                    .find(|p| p.id.eq_ignore_ascii_case(r))
            })
            .is_some_and(|p| p.has_free_key || p.has_paid_key)
    }

    /// Topic: api provider models
    /// All BARE API models available under the Incode tab (`incode:<route>::<model>`),
    /// strictly excluding CLI subscription wrappers (`claude-code`, `codex`, `antigravity`, etc.)
    /// which already have their own Subscription CLI tabs & icons!
    pub fn incode_api_models(&self) -> Vec<super::IncodeApiModelEntry> {
        let mut out: Vec<super::IncodeApiModelEntry> = Vec::new();
        let mut seen = std::collections::BTreeSet::new();

        // 1. Live Global API Key Pool providers & their real fetched models
        if let Some(pool) = self.providers.snapshot.api_pool.as_ref() {
            for prov in &pool.providers {
                let route = prov.id.trim().to_ascii_lowercase();
                if route.is_empty() || Self::is_cli_subscription_route(&route) {
                    continue;
                }
                let company = Self::clean_api_company_name(&prov.name, &route);
                let has_key = prov.has_free_key || prov.has_paid_key;
                for m in &prov.models {
                    let mid = m.id.trim();
                    if mid.is_empty() || Self::looks_like_cli_subscription_model(mid, &m.label) {
                        continue;
                    }
                    let dedupe_key = format!("{route}::{mid}");
                    if !seen.insert(dedupe_key.clone()) {
                        continue;
                    }
                    let label = if m.label.trim().is_empty() {
                        mid.to_string()
                    } else {
                        m.label.trim().to_string()
                    };
                    out.push(super::IncodeApiModelEntry {
                        route: route.clone(),
                        company_name: company.clone(),
                        model_value: format!("incode:{dedupe_key}"),
                        model_label: label,
                        free_available: m.free_available,
                        free_rpm: m.free_rpm,
                        free_rpd: m.free_rpd,
                        available_now: m.available_now,
                        has_key,
                        pricing_note: m.pricing_note.clone(),
                    });
                }
            }
        }

        // 2. Any bare API routed models listed under `incode` or `api:*` in `engine.agents`
        //    (strictly skipping CLI subscription routes like `claude-code::`, `codex::`, `antigravity::`!)
        for ag in &self.engine.agents {
            let ag_norm = Self::normalize_provider_id(&ag.name);
            let is_incode = ag_norm == "incode";
            let is_api_agent = ag.is_api || ag_norm == "api" || ag_norm.starts_with("api:");
            if !is_incode && !is_api_agent {
                continue;
            }
            let fallback_route = ag_norm
                .strip_prefix("api:")
                .map(String::from)
                .unwrap_or_default();
            for m in &ag.models {
                let raw_val = m
                    .value
                    .trim()
                    .trim_start_matches("incode:")
                    .trim_start_matches("api:");
                let (route, model_part) = if let Some((r, tail)) = raw_val.split_once("::") {
                    (r.trim().to_ascii_lowercase(), tail.trim())
                } else if !fallback_route.is_empty() {
                    (fallback_route.clone(), raw_val)
                } else {
                    continue;
                };
                if route.is_empty()
                    || model_part.is_empty()
                    || Self::is_cli_subscription_route(&route)
                    || Self::looks_like_cli_subscription_model(model_part, &m.label)
                {
                    continue;
                }
                let dedupe_key = format!("{route}::{model_part}");
                if !seen.insert(dedupe_key.clone()) {
                    continue;
                }
                let company = if !fallback_route.is_empty() {
                    Self::clean_api_company_name(&ag.label, &route)
                } else {
                    Self::clean_api_company_name(watchman_engine::harness_title(&route), &route)
                };
                let is_free = model_part.to_ascii_lowercase().ends_with(":free");
                let has_key = self.api_route_has_key(&route);
                out.push(super::IncodeApiModelEntry {
                    route,
                    company_name: company,
                    model_value: format!("incode:{dedupe_key}"),
                    model_label: m.label.clone(),
                    free_available: is_free,
                    free_rpm: None,
                    free_rpd: None,
                    available_now: has_key,
                    has_key,
                    pricing_note: None,
                });
            }
        }

        // Put keyed providers and free/ready models first so saved Free keys (e.g. Z.ai Flash,
        // Gemini) appear immediately at the top instead of buried under paid-only entries.
        out.sort_by(|a, b| {
            b.has_key
                .cmp(&a.has_key)
                .then_with(|| a.route.cmp(&b.route))
                .then_with(|| b.available_now.cmp(&a.available_now))
                .then_with(|| b.free_available.cmp(&a.free_available))
                .then_with(|| a.model_label.to_ascii_lowercase().cmp(&b.model_label.to_ascii_lowercase()))
        });

        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Topic: tests
    /// Verifies `incode_api_models` preserves free/RPM metadata, sorts keyed+free models first,
    /// and formats clean company labels for newly added API providers.
    #[test]
    fn incode_api_models_sorts_keyed_free_first_and_maps_new_providers() {
        let mut s = WatchmanState::default();
        s.providers.snapshot.api_pool = Some(watchman_engine::ApiPoolSnapshot {
            providers: vec![watchman_engine::ApiPoolProvider {
                id: "zai".into(),
                name: "Z.ai API".into(),
                has_free_key: true,
                models: vec![
                    watchman_engine::ApiPoolModel {
                        id: "glm-5.4".into(),
                        label: "GLM 5.4".into(),
                        free_available: false,
                        available_now: false,
                        ..Default::default()
                    },
                    watchman_engine::ApiPoolModel {
                        id: "glm-5.3-flash".into(),
                        label: "GLM 5.3 Flash".into(),
                        free_available: true,
                        free_rpm: Some(10),
                        free_rpd: Some(500),
                        available_now: true,
                        ..Default::default()
                    },
                ],
                ..Default::default()
            }],
            ..Default::default()
        });
        let list = s.incode_api_models();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].model_value, "incode:zai::glm-5.3-flash");
        assert!(list[0].free_available && list[0].available_now && list[0].has_key);
        assert!(s.api_route_has_key("zai"));
        assert!(s.api_pool_model_for("incode", "incode:zai::glm-5.3-flash").is_some());
        assert_eq!(WatchmanState::clean_api_company_name("Groq API", "groq"), "Groq");
        assert_eq!(WatchmanState::clean_api_company_name("Cerebras API", "cerebras"), "Cerebras");
        assert_eq!(WatchmanState::clean_api_company_name("Kilo Gateway API", "kilo"), "Kilo");
        assert_eq!(WatchmanState::clean_api_company_name("NVIDIA NIM API", "nvidia"), "NVIDIA");
        assert_eq!(WatchmanState::clean_api_company_name("Alibaba Model Studio", "alibaba"), "Alibaba");
        assert_eq!(WatchmanState::clean_api_company_name("DeepSeek API", "deepseek"), "DeepSeek");
    }
}
