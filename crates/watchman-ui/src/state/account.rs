//! Settings › Account state & 100% real async API handlers:
//! - Browser-aware Incord Cloud OAuth 2.1 + PKCE sign-in/cancel/out (`watchman_engine::sign_in_cloud_oauth`)
//! - Server-verified Plan & Cloud Server (`GET/POST /me/overview`, `GET/POST /me/cloud-box`)
//! - Local ↔ Cloud Sync `%` (`inmem` `/memory/sync-status`, `/memory/link-account`, `/memory/unlink-account`)
//! - Manthan API Keys list/create/revoke (`cloud_api_url("keys")`)
//! - Local Memory Engine health/start & Embedding Model (`Local` vs `Manthan API`) + backfill pace.

#![forbid(unsafe_code)]

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use rune::TextEdit;
use watchman_engine::{AccountSnapshot, CreatedCloudKey, MAX_EMBED_PACE, MemoryServerConfig};
use watchman_kit::NoticeKind;

use super::WatchmanState;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum AccountTab {
    #[default]
    Account,
    Apps,
    Engine,
}

impl AccountTab {
    pub const ALL: [Self; 3] = [Self::Account, Self::Apps, Self::Engine];

    pub fn label(self) -> &'static str {
        match self {
            Self::Account => "Account",
            Self::Apps => "Apps",
            Self::Engine => "Engine",
        }
    }

    pub fn description(self) -> &'static str {
        match self {
            Self::Account => {
                "Sign in to verify your Incord plan, activate Incord Cloud sync for desktop ↔ mobile continuity, and monitor 100% sync readiness."
            }
            Self::Apps => "API keys and OAuth MCP connection for external AI apps on this computer.",
            Self::Engine => {
                "The Incord engine on this computer that Watchman reads and writes, plus embedding configuration."
            }
        }
    }
}

pub struct AccountPageState {
    pub tab: AccountTab,
    pub snapshot: AccountSnapshot,
    pub loaded: bool,
    pub loading: bool,
    pub busy: Option<String>,
    /// Active cancellation flag for an in-flight browser OAuth sign-in.
    pub signin_cancel: Option<Arc<AtomicBool>>,
    // Manthan API keys
    pub new_key_name: TextEdit,
    pub created_key: Option<CreatedCloudKey>,
    pub confirm_revoke_key: Option<(String, String)>,
    // Cloud sync confirm & unsynced desktop close gate
    pub confirm_stop_sync: bool,
    pub confirm_close_unsynced: bool,
    // Memory server choice (`memoryServer.ts` 1:1)
    pub server_kind_draft: String,
    pub server_gateway_input: TextEdit,
    pub server_web_input: TextEdit,
    pub server_problem: Option<String>,
    pub server_saved: bool,
    // Embedding pace draft
    pub embed_pace_input: TextEdit,
}

impl Default for AccountPageState {
    fn default() -> Self {
        let server = watchman_engine::load_memory_server();
        let kind_draft = server.kind.clone();
        let gw_draft = if server.kind == "own" {
            server.gateway.clone()
        } else {
            String::new()
        };
        let web_draft = if server.kind == "own" {
            server.web.clone()
        } else {
            String::new()
        };
        Self {
            tab: AccountTab::Account,
            snapshot: AccountSnapshot {
                server,
                ..AccountSnapshot::default()
            },
            loaded: false,
            loading: false,
            busy: None,
            signin_cancel: None,
            new_key_name: TextEdit::default(),
            created_key: None,
            confirm_revoke_key: None,
            confirm_stop_sync: false,
            confirm_close_unsynced: false,
            server_kind_draft: kind_draft,
            server_gateway_input: TextEdit::new(gw_draft),
            server_web_input: TextEdit::new(web_draft),
            server_problem: None,
            server_saved: false,
            embed_pace_input: TextEdit::default(),
        }
    }
}

impl WatchmanState {
    pub fn refresh_account(&mut self) {
        if self.account.loading {
            return;
        }
        self.account.loading = true;
        let Some(handle) = self.app_handle.clone() else {
            self.account.snapshot.server = MemoryServerConfig::default();
            self.account.loaded = true;
            self.account.loading = false;
            return;
        };
        let _ = rune::task::spawn("watchman-account-poll", move || {
            let snap = watchman_engine::poll_account_snapshot();
            handle.update_if(move |s, _| {
                if let Some(pace) = snap.embed_settings.as_ref().and_then(|e| e.pace)
                    && s.account.embed_pace_input.text.trim().is_empty()
                {
                    s.account.embed_pace_input = TextEdit::new(pace.to_string());
                }
                s.account.snapshot = snap;
                s.account.loaded = true;
                s.account.loading = false;
                true
            });
        });
    }

    pub fn account_sign_in_cloud(&mut self) {
        if self.account.busy.is_some() {
            return;
        }
        let gateway = self.account.snapshot.server.gateway.clone();
        let web = self.account.snapshot.server.web.clone();
        let cancel = Arc::new(AtomicBool::new(false));
        self.account.signin_cancel = Some(cancel.clone());
        self.account.busy = Some("signin".into());

        let Some(handle) = self.app_handle.clone() else {
            // Headless unit test mode keeps waiting state so Cancel can be exercised.
            return;
        };
        let _ = rune::task::spawn("watchman-cloud-signin", move || {
            let gw_for_embed = gateway.clone();
            let res = watchman_engine::sign_in_cloud_oauth(&gateway, &web, cancel);
            if res.is_ok() {
                let _ = watchman_engine::provision_free_manthan_embed_key(&gw_for_embed);
            }
            handle.update_if(move |s, _| {
                if s.account.busy.as_deref() == Some("signin") {
                    s.account.busy = None;
                }
                s.account.signin_cancel = None;
                match res {
                    Ok(_) => {
                        s.push_notice(
                            NoticeKind::Success,
                            "Signed in to Incord account",
                            Some("Checking your active plan and cloud sync status…".into()),
                            Some("account"),
                        );
                        s.refresh_account();
                    }
                    Err(err) if err == "cancelled" => {
                        // Browser closed or user clicked Cancel -> quietly return to Sign in button.
                    }
                    Err(err) => {
                        s.push_notice(
                            NoticeKind::Error,
                            "Couldn't sign in to Incord",
                            Some(err),
                            Some("account"),
                        );
                    }
                }
                true
            });
        });
    }

    pub fn account_cancel_sign_in(&mut self) {
        if let Some(flag) = self.account.signin_cancel.take() {
            flag.store(true, Ordering::Relaxed);
        }
        if self.account.busy.as_deref() == Some("signin") {
            self.account.busy = None;
        }
    }

    pub fn account_sign_out_cloud(&mut self) {
        self.account_cancel_sign_in();
        match watchman_engine::sign_out_cloud() {
            Ok(()) => {
                self.account.snapshot.cloud_signed_in = false;
                self.account.snapshot.cloud_overview = None;
                self.account.snapshot.cloud_box = None;
                self.account.snapshot.cloud_keys = None;
                self.account.created_key = None;
                self.push_notice(
                    NoticeKind::Success,
                    "Signed out of Incord account",
                    None,
                    Some("account"),
                );
            }
            Err(err) => {
                self.push_notice(
                    NoticeKind::Error,
                    "Couldn't sign out of Incord",
                    Some(err),
                    Some("account"),
                );
            }
        }
    }

    pub fn account_provision_cloud_box(&mut self) {
        if self.account.busy.is_some() {
            return;
        }
        let gateway = self.account.snapshot.server.gateway.clone();
        self.account.busy = Some("cloud-box".into());
        let Some(handle) = self.app_handle.clone() else {
            self.account.busy = None;
            return;
        };
        let _ = rune::task::spawn("watchman-cloud-box-create", move || {
            let res = watchman_engine::provision_cloud_box(&gateway);
            handle.update_if(move |s, _| {
                s.account.busy = None;
                match res {
                    Ok(box_st) => {
                        s.account.snapshot.cloud_box = Some(box_st);
                        s.push_notice(
                            NoticeKind::Success,
                            "Incord Cloud Server provisioning started",
                            None,
                            Some("account"),
                        );
                    }
                    Err(err) => {
                        s.push_notice(
                            NoticeKind::Error,
                            "Couldn't activate Incord Cloud Server",
                            Some(err),
                            Some("account"),
                        );
                    }
                }
                true
            });
        });
    }

    pub fn account_start_cloud_sync(&mut self) {
        if self.account.busy.is_some() {
            return;
        }
        let gateway = self.account.snapshot.server.gateway.clone();
        self.account.busy = Some("sync-start".into());
        let Some(handle) = self.app_handle.clone() else {
            self.account.busy = None;
            return;
        };
        let _ = rune::task::spawn("watchman-sync-start", move || {
            let res = watchman_engine::start_cloud_sync(&gateway);
            handle.update_if(move |s, _| {
                s.account.busy = None;
                match res {
                    Ok(r) if r.linked => {
                        s.push_notice(
                            NoticeKind::Success,
                            "Cloud sync enabled",
                            if r.note.is_empty() { None } else { Some(r.note) },
                            Some("account"),
                        );
                        s.refresh_account();
                    }
                    Ok(r) => {
                        s.push_notice(
                            NoticeKind::Error,
                            "Couldn't turn on cloud sync",
                            Some(r.error),
                            Some("account"),
                        );
                    }
                    Err(err) => {
                        s.push_notice(
                            NoticeKind::Error,
                            "Couldn't turn on cloud sync",
                            Some(err),
                            Some("account"),
                        );
                    }
                }
                true
            });
        });
    }

    pub fn account_stop_cloud_sync(&mut self) {
        self.account.confirm_stop_sync = false;
        if self.account.busy.is_some() {
            return;
        }
        self.account.busy = Some("sync-stop".into());
        let Some(handle) = self.app_handle.clone() else {
            self.account.busy = None;
            return;
        };
        let _ = rune::task::spawn("watchman-sync-stop", move || {
            let res = watchman_engine::stop_cloud_sync();
            handle.update_if(move |s, _| {
                s.account.busy = None;
                match res {
                    Ok(r) if r.stopped => {
                        let mut detail = Vec::new();
                        if !r.recovery_copy.is_empty() {
                            detail.push(format!("Team keys copied to {}", r.recovery_copy));
                        }
                        match r.tokens_revoked {
                            None => {
                                detail.push(
                                    "Access tokens could NOT be revoked — stop sync again once the engine is reachable.".into(),
                                );
                                s.push_notice(
                                    NoticeKind::Warning,
                                    "Cloud sync stopped (tokens not revoked)",
                                    Some(detail.join(" · ")),
                                    Some("account"),
                                );
                            }
                            Some(n) => {
                                if n > 0 {
                                    detail.push(format!("{n} access token(s) revoked"));
                                }
                                s.push_notice(
                                    NoticeKind::Success,
                                    "Cloud sync stopped",
                                    (!detail.is_empty()).then(|| detail.join(" · ")),
                                    Some("account"),
                                );
                            }
                        }
                        s.refresh_account();
                    }
                    Ok(r) => {
                        s.push_notice(
                            NoticeKind::Error,
                            "Couldn't stop cloud sync",
                            Some(r.error),
                            Some("account"),
                        );
                    }
                    Err(err) => {
                        s.push_notice(
                            NoticeKind::Error,
                            "Couldn't stop cloud sync",
                            Some(err),
                            Some("account"),
                        );
                    }
                }
                true
            });
        });
    }

    pub fn account_create_cloud_key(&mut self) {
        let name = self.account.new_key_name.text.trim().to_string();
        if name.is_empty() {
            self.push_notice(
                NoticeKind::Warning,
                "Enter a key name first",
                None,
                Some("account"),
            );
            return;
        }
        if name.chars().count() > watchman_engine::MAX_CLOUD_KEY_NAME {
            self.push_notice(
                NoticeKind::Warning,
                format!("Key name is at most {} characters", watchman_engine::MAX_CLOUD_KEY_NAME),
                None,
                Some("account"),
            );
            return;
        }
        let gateway = self.account.snapshot.server.gateway.clone();
        self.account.busy = Some("key-create".into());
        let Some(handle) = self.app_handle.clone() else {
            self.account.busy = None;
            return;
        };
        let _ = rune::task::spawn("watchman-cloud-key-create", move || {
            let res = watchman_engine::create_cloud_api_key(&gateway, &name);
            handle.update_if(move |s, _| {
                s.account.busy = None;
                match res {
                    Ok(created) => {
                        s.account.new_key_name = TextEdit::default();
                        s.account.created_key = Some(created);
                        s.push_notice(
                            NoticeKind::Success,
                            "Manthan API key created",
                            Some("Copy the secret now — it is only shown once.".into()),
                            Some("account"),
                        );
                        s.refresh_account();
                    }
                    Err(err) => {
                        s.push_notice(
                            NoticeKind::Error,
                            "Couldn't create Manthan API key",
                            Some(err),
                            Some("account"),
                        );
                    }
                }
                true
            });
        });
    }

    pub fn account_revoke_cloud_key(&mut self, id: String) {
        self.account.confirm_revoke_key = None;
        let gateway = self.account.snapshot.server.gateway.clone();
        self.account.busy = Some(format!("key-revoke:{id}"));
        let Some(handle) = self.app_handle.clone() else {
            self.account.busy = None;
            return;
        };
        let _ = rune::task::spawn("watchman-cloud-key-revoke", move || {
            let res = watchman_engine::revoke_cloud_api_key(&gateway, &id);
            handle.update_if(move |s, _| {
                s.account.busy = None;
                match res {
                    Ok(()) => {
                        s.push_notice(
                            NoticeKind::Success,
                            "Manthan API key revoked",
                            None,
                            Some("account"),
                        );
                        s.refresh_account();
                    }
                    Err(err) => {
                        s.push_notice(
                            NoticeKind::Error,
                            "Couldn't revoke API key",
                            Some(err),
                            Some("account"),
                        );
                    }
                }
                true
            });
        });
    }

    pub fn account_set_embed_mode(&mut self, mode: &'static str) {
        if self
            .account
            .snapshot
            .embed_settings
            .as_ref()
            .is_some_and(|e| e.mode_locked || e.mode == mode)
        {
            return;
        }
        self.account.busy = Some("embed-mode".into());
        let Some(handle) = self.app_handle.clone() else {
            if let Some(e) = self.account.snapshot.embed_settings.as_mut() {
                e.mode = mode.to_string();
            }
            self.account.busy = None;
            return;
        };
        let _ = rune::task::spawn("watchman-embed-mode", move || {
            let res = watchman_engine::save_embed_mode(mode);
            handle.update_if(move |s, _| {
                s.account.busy = None;
                match res {
                    Ok(updated) => {
                        s.account.snapshot.embed_settings = Some(updated);
                        s.push_notice(
                            NoticeKind::Success,
                            if mode == "local" {
                                "Embedding switched to Local model"
                            } else {
                                "Embedding switched to Manthan API"
                            },
                            None,
                            Some("account"),
                        );
                    }
                    Err(err) => {
                        s.push_notice(
                            NoticeKind::Error,
                            "Couldn't save embedding mode",
                            Some(err),
                            Some("account"),
                        );
                    }
                }
                true
            });
        });
    }

    pub fn account_save_embed_pace(&mut self) {
        let raw = self.account.embed_pace_input.text.trim();
        let Ok(pace) = raw.parse::<u64>() else {
            self.push_notice(
                NoticeKind::Warning,
                format!("Pace must be a whole number from 0 to {MAX_EMBED_PACE}"),
                None,
                Some("account"),
            );
            return;
        };
        if pace > MAX_EMBED_PACE {
            self.push_notice(
                NoticeKind::Warning,
                format!("Pace must be at most {MAX_EMBED_PACE} rows/minute"),
                None,
                Some("account"),
            );
            return;
        }
        self.account.busy = Some("embed-pace".into());
        let Some(handle) = self.app_handle.clone() else {
            if let Some(e) = self.account.snapshot.embed_settings.as_mut() {
                e.pace = Some(pace);
            }
            self.account.busy = None;
            return;
        };
        let _ = rune::task::spawn("watchman-embed-pace", move || {
            let res = watchman_engine::save_embed_pace(pace);
            handle.update_if(move |s, _| {
                s.account.busy = None;
                match res {
                    Ok(updated) => {
                        s.account.snapshot.embed_settings = Some(updated);
                        s.push_notice(
                            NoticeKind::Success,
                            if pace == 0 {
                                "Embedding pace set to unlimited".into()
                            } else {
                                format!("Background embedding paced to {pace} rows/min")
                            },
                            None,
                            Some("account"),
                        );
                    }
                    Err(err) => {
                        s.push_notice(
                            NoticeKind::Error,
                            "Couldn't save embedding pace",
                            Some(err),
                            Some("account"),
                        );
                    }
                }
                true
            });
        });
    }

    pub fn account_copy_text(&mut self, value: String, label: &'static str) {
        match watchman_engine::copy_to_clipboard(&value) {
            Ok(()) => self.push_notice(
                NoticeKind::Success,
                format!("Copied {label}"),
                None,
                Some("account"),
            ),
            Err(err) => self.push_notice(
                NoticeKind::Error,
                format!("Could not copy {label}"),
                Some(err),
                Some("account"),
            ),
        }
    }

    pub fn account_open_url(&mut self, url: String) {
        if let Err(err) = watchman_engine::open_external_url(&url) {
            self.push_notice(
                NoticeKind::Error,
                "Could not open browser",
                Some(err),
                Some("account"),
            );
        }
    }

    pub fn account_choose_memory_server(&mut self, kind: &'static str) {
        let linked = self
            .account
            .snapshot
            .sync_status
            .as_ref()
            .is_some_and(|st| st.linked);
        if linked {
            self.account.server_problem =
                Some("Stop cloud sync before changing the memory server.".into());
            return;
        }
        self.account.server_kind_draft = kind.to_string();
        if kind == "incord" {
            let cfg = MemoryServerConfig::default();
            match watchman_engine::save_memory_server(&cfg) {
                Ok(saved) => {
                    self.account.snapshot.server = saved;
                    self.account.server_problem = None;
                    self.account.server_saved = true;
                    self.refresh_account();
                }
                Err(e) => {
                    self.account.server_problem = Some(e);
                    self.account.server_saved = false;
                }
            }
        } else {
            self.account.server_problem = None;
            self.account.server_saved = false;
        }
    }

    pub fn account_save_own_memory_server(&mut self) {
        let cfg = MemoryServerConfig {
            kind: "own".into(),
            gateway: self.account.server_gateway_input.text.trim().to_string(),
            web: self.account.server_web_input.text.trim().to_string(),
        };
        match watchman_engine::save_memory_server(&cfg) {
            Ok(saved) => {
                self.account.snapshot.server = saved;
                self.account.server_kind_draft = "own".into();
                self.account.server_problem = None;
                self.account.server_saved = true;
                self.refresh_account();
            }
            Err(e) => {
                self.account.server_problem = Some(e);
                self.account.server_saved = false;
            }
        }
    }

    pub fn account_repair_engine(&mut self) {
        if self.account.busy.is_some() {
            return;
        }
        self.account.busy = Some("engine-repair".into());
        let Some(handle) = self.app_handle.clone() else {
            self.account.busy = None;
            return;
        };
        let _ = rune::task::spawn("watchman-account-engine-repair", move || {
            let res = watchman_engine::restart_inmem_engine();
            handle.update_if(move |s, _| {
                s.account.busy = None;
                match res {
                    Ok(()) => {
                        s.push_notice(
                            NoticeKind::Success,
                            "Memory engine repaired",
                            Some("Local inmem service restarted and verified healthy.".into()),
                            Some("account"),
                        );
                        s.refresh_account();
                        s.refresh_engines();
                    }
                    Err(e) => {
                        s.push_notice(
                            NoticeKind::Error,
                            "Couldn't repair memory engine",
                            Some(e),
                            Some("account"),
                        );
                    }
                }
                true
            });
        });
    }
}
