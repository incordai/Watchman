//! State & live API actions for `Settings › Connectors` (`ConnectorsPage.tsx` +
//! `CloudOAuthAndWhatsAppCard.tsx` + `AgentMailCard.tsx` + `ConnectorDialog.tsx` +
//! `ConnectorAssistantPermissions.tsx` + `social_login.rs`):
//! - Deduplicated connector list (`connectors.json`)
//! - One-Click OAuth (`gmail`, `calendar`, `github` via `inagent /personal/oauth/*`)
//! - Native WhatsApp Multi-Device (`inagent /personal/whatsapp/*` with QR + 8-digit phone pair)
//! - Cookie / Login-Window connection using Watchman Browser or any installed system browser
//!   (Chrome, Brave, Edge, Chromium) with automatic encrypted cookie capture into Vault
//! - Dual-mode 2-option picker (Cookie vs API Key for X & Reddit; Mail Server vs Resend for Agent Mail)
//! - Full Database (SQLite/Postgres/MySQL), Email IMAP, GitHub PAT, and Discord forms
//! - Built-in Agent Mail (`mail.tm` & local Mailpit) & Assistant Permissions
//! - Centered **Pass / Fail Popup Modal** for every Test Connection action (no scrolling up!).

#![forbid(unsafe_code)]

use rune::TextEdit;
use watchman_engine::{
    ConnectorPermissionRow, ConnectorTestResult, LoginBrowserOption, NativeWhatsAppStatus,
    OAuthProviderStatus, SocialLoginLaunch,
};
use watchman_kit::NoticeKind;

use super::WatchmanState;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum ConnectorsTab {
    #[default]
    Connectors,
    Mail,
    Permissions,
}

impl ConnectorsTab {
    pub fn id(self) -> &'static str {
        match self {
            Self::Connectors => "connectors",
            Self::Mail => "mail",
            Self::Permissions => "perms",
        }
    }

    pub fn from_id(id: &str) -> Self {
        match id {
            "mail" => Self::Mail,
            "perms" => Self::Permissions,
            _ => Self::Connectors,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ConnectorTestPopup {
    Testing {
        target_id: String,
        title: String,
    },
    Done(ConnectorTestResult),
}

pub struct ConnectorsPageState {
    pub tab: ConnectorsTab,
    pub loaded: bool,
    pub loading: bool,
    pub oauth_statuses: Vec<OAuthProviderStatus>,
    pub oauth_busy_provider: Option<String>,
    pub whatsapp: Option<NativeWhatsAppStatus>,
    pub wa_phone_in: TextEdit,
    pub wa_pair_code: Option<String>,
    pub wa_busy: bool,
    pub wa_last_poll_secs: f64,
    pub wa_poll_in_flight: bool,
    pub permissions: Vec<ConnectorPermissionRow>,
    pub chosen_mail_service: String,

    // Detected system browsers + Watchman Browser for cookie-based login
    pub login_browsers: Vec<LoginBrowserOption>,
    pub login_browser_pref: String, // "auto" | "builtin" | "chrome" | "brave" | "edge" | "chromium"
    pub login_browser_dd_open: bool,

    // Add Connector 2-step dialog (full 1:1 ConnectorDialog.tsx fields)
    pub add_open: bool,
    pub add_kind: Option<String>,
    pub add_label_in: TextEdit,
    pub add_secret_in: TextEdit,
    pub add_secret2_in: TextEdit,
    pub add_host_in: TextEdit,
    pub add_port_in: TextEdit,
    pub add_user_in: TextEdit,
    pub add_db_name_in: TextEdit,
    pub add_extra1_in: TextEdit,
    pub add_extra2_in: TextEdit,
    pub add_extra3_in: TextEdit,
    pub add_extra4_in: TextEdit,
    pub add_voice_replies: bool,
    /// `"cookie"` (My account / login-window) vs `"api"` (Official API key) for X & Reddit.
    pub social_way: String,
    pub social_profile: String,
    pub social_signed_in: bool,
    pub social_checking: bool,
    pub social_notice: Option<String>,
    /// Database kind (`"sqlite"` | `"postgres"` | `"mysql"`).
    pub db_type: String,
    /// Email IMAP provider (`"gmail"` | `"icloud"` | `"yahoo"` | `"other"`).
    pub email_provider: String,
    /// Agent Mail mode (`"server"` | `"resend"`).
    pub agent_mail_way: String,
    /// SMTP/IMAP TLS mode (`"tls"` | `"starttls"`).
    pub mail_security: String,

    // Confirm Remove dialog
    pub confirm_remove: Option<(String, String)>,
    // Centered Pass / Fail Test Connection popup modal
    pub test_popup: Option<ConnectorTestPopup>,
}

impl Default for ConnectorsPageState {
    fn default() -> Self {
        Self {
            tab: ConnectorsTab::Connectors,
            loaded: false,
            loading: false,
            oauth_statuses: vec![
                OAuthProviderStatus {
                    provider: "gmail".into(),
                    ..Default::default()
                },
                OAuthProviderStatus {
                    provider: "calendar".into(),
                    ..Default::default()
                },
                OAuthProviderStatus {
                    provider: "github".into(),
                    ..Default::default()
                },
            ],
            whatsapp: None,
            oauth_busy_provider: None,
            wa_phone_in: TextEdit::default(),
            wa_pair_code: None,
            wa_busy: false,
            wa_last_poll_secs: 0.0,
            wa_poll_in_flight: false,
            permissions: Vec::new(),
            chosen_mail_service: String::new(),
            login_browsers: Vec::new(),
            login_browser_pref: "auto".into(),
            login_browser_dd_open: false,
            add_open: false,
            add_kind: None,
            add_label_in: TextEdit::default(),
            add_secret_in: TextEdit::default(),
            add_secret2_in: TextEdit::default(),
            add_host_in: TextEdit::default(),
            add_port_in: TextEdit::default(),
            add_user_in: TextEdit::default(),
            add_db_name_in: TextEdit::default(),
            add_extra1_in: TextEdit::default(),
            add_extra2_in: TextEdit::default(),
            add_extra3_in: TextEdit::default(),
            add_extra4_in: TextEdit::default(),
            add_voice_replies: true,
            social_way: "cookie".into(),
            social_profile: String::new(),
            social_signed_in: false,
            social_checking: false,
            social_notice: None,
            db_type: "sqlite".into(),
            email_provider: "icloud".into(),
            agent_mail_way: "resend".into(),
            mail_security: "tls".into(),
            confirm_remove: None,
            test_popup: None,
        }
    }
}

impl WatchmanState {
    pub fn refresh_connectors_page(&mut self) {
        self.host.connectors =
            watchman_engine::dedupe_connectors(watchman_engine::load_connectors().connectors);
        if self.conn.loading {
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            self.conn.login_browsers = watchman_engine::detect_login_browsers();
            if self.conn.permissions.is_empty() {
                self.conn.permissions = watchman_engine::fetch_connector_permissions();
            }
            self.conn.loaded = true;
            return;
        };
        self.conn.loading = true;
        let _ = rune::task::spawn("watchman-connectors-refresh", move || {
            let browsers = watchman_engine::detect_login_browsers();
            let oauth = watchman_engine::sync_all_cloud_oauth_tokens_to_inagent();
            let wa = watchman_engine::fetch_native_whatsapp_status();
            let perms = watchman_engine::fetch_connector_permissions();
            handle.update_if(move |s, _| {
                s.conn.loading = false;
                s.conn.loaded = true;
                s.conn.login_browsers = browsers;
                s.conn.oauth_statuses = oauth;
                s.conn.whatsapp = wa;
                s.conn.permissions = perms;
                true
            });
        });
    }

    // -----------------------------------------------------------------------
    // Centered Pass / Fail Popup Modal Test Connection Actions
    // -----------------------------------------------------------------------
    pub fn test_connector_by_id_action(&mut self, id: String) {
        let Some(rec) = self.host.connectors.iter().find(|c| c.id == id).cloned() else {
            return;
        };
        self.conn.test_popup = Some(ConnectorTestPopup::Testing {
            target_id: rec.id.clone(),
            title: rec.label.clone(),
        });
        let Some(handle) = self.app_handle.clone() else {
            let res = watchman_engine::test_connector_live(&rec);
            self.conn.test_popup = Some(ConnectorTestPopup::Done(res));
            return;
        };
        let _ = rune::task::spawn("watchman-conn-test", move || {
            let res = watchman_engine::test_connector_live(&rec);
            handle.update_if(move |s, _| {
                s.conn.test_popup = Some(ConnectorTestPopup::Done(res));
                true
            });
        });
    }

    pub fn test_builtin_mail_action(&mut self, service_id: &'static str) {
        let title = if service_id == "mailtm" {
            "mail.tm (Built-in Agent Mail)"
        } else {
            "This machine (Local Mailpit)"
        };
        self.conn.test_popup = Some(ConnectorTestPopup::Testing {
            target_id: format!("builtin:{service_id}"),
            title: title.into(),
        });
        let Some(handle) = self.app_handle.clone() else {
            let res = watchman_engine::test_builtin_mail_live(service_id);
            self.conn.test_popup = Some(ConnectorTestPopup::Done(res));
            return;
        };
        let _ = rune::task::spawn("watchman-mail-test", move || {
            let res = watchman_engine::test_builtin_mail_live(service_id);
            handle.update_if(move |s, _| {
                s.conn.test_popup = Some(ConnectorTestPopup::Done(res));
                true
            });
        });
    }

    pub fn test_oauth_provider_action(&mut self, provider: &'static str) {
        let title = match provider {
            "gmail" => "Gmail (OAuth 2.0)",
            "calendar" => "Google Calendar (OAuth 2.0)",
            "github" => "GitHub (OAuth 2.0)",
            other => other,
        };
        self.conn.test_popup = Some(ConnectorTestPopup::Testing {
            target_id: format!("oauth:{provider}"),
            title: title.into(),
        });
        let Some(handle) = self.app_handle.clone() else {
            let res = watchman_engine::test_oauth_provider_live(provider);
            self.conn.test_popup = Some(ConnectorTestPopup::Done(res));
            return;
        };
        let _ = rune::task::spawn("watchman-oauth-test", move || {
            let res = watchman_engine::test_oauth_provider_live(provider);
            handle.update_if(move |s, _| {
                s.conn.test_popup = Some(ConnectorTestPopup::Done(res));
                true
            });
        });
    }

    pub fn test_whatsapp_action(&mut self) {
        self.conn.test_popup = Some(ConnectorTestPopup::Testing {
            target_id: "native:whatsapp".into(),
            title: "WhatsApp Multi-Device".into(),
        });
        let Some(handle) = self.app_handle.clone() else {
            let res = watchman_engine::test_whatsapp_live();
            self.conn.test_popup = Some(ConnectorTestPopup::Done(res));
            return;
        };
        let _ = rune::task::spawn("watchman-wa-test", move || {
            let res = watchman_engine::test_whatsapp_live();
            handle.update_if(move |s, _| {
                s.conn.test_popup = Some(ConnectorTestPopup::Done(res));
                true
            });
        });
    }

    pub fn retry_connector_test_popup(&mut self) {
        let Some(target_id) = self.conn.test_popup.as_ref().map(|p| match p {
            ConnectorTestPopup::Testing { target_id, .. } => target_id.clone(),
            ConnectorTestPopup::Done(r) => r.target_id.clone(),
        }) else {
            return;
        };
        if target_id == "native:whatsapp" {
            self.test_whatsapp_action();
        } else if target_id == "builtin:mailtm" {
            self.test_builtin_mail_action("mailtm");
        } else if target_id == "builtin:local" {
            self.test_builtin_mail_action("local");
        } else if let Some(prov) = target_id.strip_prefix("oauth:") {
            let p = match prov {
                "gmail" => "gmail",
                "calendar" => "calendar",
                _ => "github",
            };
            self.test_oauth_provider_action(p);
        } else {
            self.test_connector_by_id_action(target_id);
        }
    }

    // -----------------------------------------------------------------------
    // Cookie / Login-Window Browser Launch & Auto Cookie Capture
    // -----------------------------------------------------------------------
    pub fn open_social_cookie_login_action(&mut self, site: String, profile: String) {
        let pref = self.conn.login_browser_pref.clone();
        match watchman_engine::open_social_login_browser(&site, &profile, &pref) {
            Ok(SocialLoginLaunch::ExternalBrowser {
                browser_label,
                ..
            }) => {
                let msg = format!(
                    "Opened in {browser_label} — sign in there, then click \"I've logged in\" to auto-save cookies to Vault."
                );
                self.conn.social_notice = Some(msg.clone());
                self.push_notice(
                    NoticeKind::Info,
                    format!("Opened {browser_label} log-in"),
                    Some(msg),
                    Some("connectors"),
                );
            }
            Ok(SocialLoginLaunch::WatchmanBrowser { url }) => {
                let msg = "Opened in Watchman Browser — sign in there, then return to Settings › Connectors and click \"I've logged in\" to auto-save cookies.".to_string();
                self.conn.social_notice = Some(msg.clone());
                self.settings_open = false;
                self.open_browser_in_top_bar(Some(url));
                self.push_notice(
                    NoticeKind::Info,
                    "Opened in Watchman Browser",
                    Some(msg),
                    Some("connectors"),
                );
            }
            Err(e) => {
                self.conn.social_notice = Some(e.clone());
                self.push_notice(
                    NoticeKind::Error,
                    "Couldn't open login browser",
                    Some(e),
                    Some("connectors"),
                );
            }
        }
    }

    pub fn verify_social_cookie_login_action(&mut self) {
        let Some(site) = self.conn.add_kind.clone() else {
            return;
        };
        let profile = self.conn.social_profile.clone();
        if self.conn.social_checking {
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            match watchman_engine::capture_and_save_social_cookies(&site, &profile) {
                Ok(n) => {
                    self.conn.social_signed_in = true;
                    self.conn.social_notice =
                        Some(format!("Logged in — {n} session cookie(s) saved in Vault."));
                }
                Err(e) => self.conn.social_notice = Some(e),
            }
            return;
        };
        self.conn.social_checking = true;
        let _ = rune::task::spawn("watchman-social-cookie-check", move || {
            let res = watchman_engine::capture_and_save_social_cookies(&site, &profile);
            handle.update_if(move |s, _| {
                s.conn.social_checking = false;
                match res {
                    Ok(n) => {
                        s.conn.social_signed_in = true;
                        let msg =
                            format!("Logged in — {n} session cookie(s) saved in encrypted Vault.");
                        s.conn.social_notice = Some(msg.clone());
                        s.push_notice(
                            NoticeKind::Success,
                            "Session cookies saved",
                            Some(msg),
                            Some("connectors"),
                        );
                    }
                    Err(e) => {
                        s.conn.social_notice = Some(e.clone());
                        s.push_notice(
                            NoticeKind::Warning,
                            "Not signed in yet",
                            Some(e),
                            Some("connectors"),
                        );
                    }
                }
                true
            });
        });
    }

    // -----------------------------------------------------------------------
    // Native WhatsApp & One-Click OAuth actions
    // -----------------------------------------------------------------------
    pub fn start_whatsapp_qr_action(&mut self) {
        if self.conn.wa_busy {
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.conn.wa_busy = true;
        let _ = rune::task::spawn("watchman-wa-connect", move || {
            let res = watchman_engine::connect_native_whatsapp();
            handle.update_if(move |s, _| {
                s.conn.wa_busy = false;
                match res {
                    Ok(st) => {
                        s.conn.whatsapp = Some(st);
                        s.push_notice(
                            NoticeKind::Success,
                            "WhatsApp client ready",
                            Some("Scan the QR code or use an 8-digit phone pairing code.".into()),
                            Some("connectors"),
                        );
                    }
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "WhatsApp start failed",
                        Some(e),
                        Some("connectors"),
                    ),
                }
                true
            });
        });
    }

    pub fn request_whatsapp_pair_code_action(&mut self) {
        let phone = self.conn.wa_phone_in.text.trim().to_string();
        if phone.is_empty() {
            self.push_notice(
                NoticeKind::Warning,
                "Phone number required",
                Some("Enter country code + phone number (e.g. 919876543210).".into()),
                Some("connectors"),
            );
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.conn.wa_busy = true;
        let _ = rune::task::spawn("watchman-wa-pair", move || {
            let res = watchman_engine::request_whatsapp_pair_code(&phone);
            handle.update_if(move |s, _| {
                s.conn.wa_busy = false;
                match res {
                    Ok((code, st)) => {
                        if let Some(status) = st {
                            s.conn.whatsapp = Some(status);
                        }
                        s.conn.wa_pair_code = Some(code.clone());
                        s.push_notice(
                            NoticeKind::Success,
                            "WhatsApp pairing code ready",
                            Some(code),
                            Some("connectors"),
                        );
                    }
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "WhatsApp pairing failed",
                        Some(e),
                        Some("connectors"),
                    ),
                }
                true
            });
        });
    }

    pub fn disconnect_whatsapp_action(&mut self, unlink: bool) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.conn.wa_busy = true;
        let _ = rune::task::spawn("watchman-wa-disconnect", move || {
            let res = watchman_engine::disconnect_native_whatsapp(unlink);
            handle.update_if(move |s, _| {
                s.conn.wa_busy = false;
                match res {
                    Ok(st) => {
                        s.conn.whatsapp = st;
                        s.conn.wa_pair_code = None;
                        s.push_notice(
                            NoticeKind::Info,
                            if unlink { "WhatsApp unlinked" } else { "WhatsApp disconnected" },
                            None,
                            Some("connectors"),
                        );
                    }
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "WhatsApp disconnect failed",
                        Some(e),
                        Some("connectors"),
                    ),
                }
                true
            });
        });
    }

    pub fn disconnect_oauth_action(&mut self, provider: &'static str) {
        let Some(handle) = self.app_handle.clone() else {
            if let Some(st) = self
                .conn
                .oauth_statuses
                .iter_mut()
                .find(|s| s.provider == provider)
            {
                st.connected = false;
                st.account_label = None;
            }
            return;
        };
        let _ = rune::task::spawn("watchman-oauth-disconnect", move || {
            let _ = watchman_engine::disconnect_oauth_provider(provider);
            let next = watchman_engine::fetch_oauth_statuses();
            handle.update_if(move |s, _| {
                s.conn.oauth_statuses = next;
                s.push_notice(
                    NoticeKind::Info,
                    format!("Disconnected {provider}"),
                    None,
                    Some("connectors"),
                );
                true
            });
        });
    }

    /// Polls `inagent /v1/personal/whatsapp/status` every 2.5s while awaiting QR scan or
    /// 8-digit phone pairing completion (`CloudOAuthAndWhatsAppCard.tsx:93-102` 1:1 port).
    pub fn poll_whatsapp_qr_if_needed(&mut self, now_secs: f64) {
        if !self.settings_open || self.settings_section != super::SettingsSection::Connectors {
            return;
        }
        let awaiting = self
            .conn
            .whatsapp
            .as_ref()
            .is_some_and(|w| w.running && !w.connected);
        if !awaiting || self.conn.wa_poll_in_flight || now_secs - self.conn.wa_last_poll_secs < 2.5 {
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.conn.wa_last_poll_secs = now_secs;
        self.conn.wa_poll_in_flight = true;
        let _ = rune::task::spawn("watchman-wa-poll", move || {
            let next = watchman_engine::fetch_native_whatsapp_status();
            handle.update_if(move |s, _| {
                s.conn.wa_poll_in_flight = false;
                if let Some(st) = next {
                    let just_connected = st.connected
                        && !s.conn.whatsapp.as_ref().is_some_and(|prev| prev.connected);
                    s.conn.whatsapp = Some(st);
                    if just_connected {
                        s.conn.wa_pair_code = None;
                        s.push_notice(
                            NoticeKind::Success,
                            "WhatsApp connected",
                            Some("Native WhatsApp Multi-Device session is now linked.".into()),
                            Some("connectors"),
                        );
                    }
                }
                true
            });
        });
    }

    pub fn open_oauth_connect_action(&mut self, provider: &'static str) {
        if self.conn.oauth_busy_provider.is_some() {
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.conn.oauth_busy_provider = Some(provider.to_string());
        self.push_notice(
            NoticeKind::Info,
            format!("Starting {provider} OAuth…"),
            Some("Complete sign-in in your browser; Watchman catches /callback automatically.".into()),
            Some("connectors"),
        );
        let _ = rune::task::spawn("watchman-cloud-oauth-connect", move || {
            let res = watchman_engine::connect_cloud_oauth_provider(provider);
            let next = watchman_engine::fetch_oauth_statuses();
            handle.update_if(move |s, _| {
                s.conn.oauth_busy_provider = None;
                s.conn.oauth_statuses = next;
                match res {
                    Ok(acct) => {
                        let detail = match acct {
                            Some(lbl) => format!("Connected as {lbl} via OAuth 2.0 + local /callback."),
                            None => format!("Connected {provider} via OAuth 2.0 + local /callback."),
                        };
                        s.push_notice(
                            NoticeKind::Success,
                            format!("{provider} connected"),
                            Some(detail),
                            Some("connectors"),
                        );
                    }
                    Err(e) => {
                        s.push_notice(
                            NoticeKind::Error,
                            format!("{provider} OAuth failed"),
                            Some(e),
                            Some("connectors"),
                        );
                    }
                }
                true
            });
        });
    }

    // -----------------------------------------------------------------------
    // Add Connector 2-step Dialog & Remove Confirmation
    // -----------------------------------------------------------------------
    pub fn open_add_connector_dialog(&mut self) {
        self.conn.login_browsers = watchman_engine::detect_login_browsers();
        self.conn.add_open = true;
        self.conn.add_kind = None;
        self.conn.login_browser_dd_open = false;
        self.reset_add_connector_fields();
    }

    fn reset_add_connector_fields(&mut self) {
        self.conn.add_label_in = TextEdit::default();
        self.conn.add_secret_in = TextEdit::default();
        self.conn.add_secret2_in = TextEdit::default();
        self.conn.add_host_in = TextEdit::default();
        self.conn.add_port_in = TextEdit::default();
        self.conn.add_user_in = TextEdit::default();
        self.conn.add_db_name_in = TextEdit::default();
        self.conn.add_extra1_in = TextEdit::default();
        self.conn.add_extra2_in = TextEdit::default();
        self.conn.add_extra3_in = TextEdit::default();
        self.conn.add_extra4_in = TextEdit::default();
        self.conn.add_voice_replies = true;
        self.conn.social_way = "cookie".into();
        self.conn.social_signed_in = false;
        self.conn.social_checking = false;
        self.conn.social_notice = None;
        self.conn.login_browser_dd_open = false;
    }

    pub fn pick_add_connector_kind(&mut self, kind_id: String) {
        let default_lbl = watchman_engine::connector_kind_spec(&kind_id)
            .map(|s| s.label.to_string())
            .unwrap_or_else(|| kind_id.clone());
        self.reset_add_connector_fields();
        self.conn.add_kind = Some(kind_id.clone());
        self.conn.add_label_in = TextEdit::new(&default_lbl);
        self.conn.social_profile = format!("conn-{}-{}", kind_id, watchman_engine::current_unix_ms() % 1_000_000);
        if kind_id == "discord" {
            self.conn.add_extra4_in = TextEdit::new("af_heart");
        } else if kind_id == "email" {
            self.conn.add_port_in = TextEdit::new("993");
        } else if kind_id == "agent_mail" {
            self.conn.add_port_in = TextEdit::new("465");
        }
    }

    pub fn save_add_connector_dialog(&mut self) {
        let Some(kind) = self.conn.add_kind.clone() else {
            return;
        };
        let spec = watchman_engine::connector_kind_spec(&kind);
        let base_label = {
            let t = self.conn.add_label_in.text.trim().to_string();
            if t.is_empty() {
                spec.map(|s| s.label.to_string()).unwrap_or_else(|| kind.clone())
            } else {
                t
            }
        };

        #[allow(clippy::type_complexity)]
        let (auth, label, settings, secrets): (
            String,
            String,
            Vec<(String, String)>,
            Vec<(String, String)>,
        ) = match kind.as_str() {
            "database" => {
                let db_t = self.conn.db_type.clone();
                let conn_str = if db_t == "sqlite" {
                    self.conn.add_host_in.text.trim().to_string()
                } else {
                    let host = self.conn.add_host_in.text.trim();
                    let def_port = if db_t == "mysql" { "3306" } else { "5432" };
                    let port = {
                        let p = self.conn.add_port_in.text.trim();
                        if p.is_empty() { def_port } else { p }
                    };
                    let user = self.conn.add_user_in.text.trim();
                    let pass = self.conn.add_secret_in.text.trim();
                    let dbn = self.conn.add_db_name_in.text.trim();
                    if user.is_empty() {
                        format!("{db_t}://{host}:{port}/{dbn}")
                    } else if pass.is_empty() {
                        format!("{db_t}://{user}@{host}:{port}/{dbn}")
                    } else {
                        format!("{db_t}://{user}:{pass}@{host}:{port}/{dbn}")
                    }
                };
                if conn_str.trim().is_empty() {
                    self.push_notice(
                        NoticeKind::Warning,
                        "Database target required",
                        Some("Enter a SQLite file path or database host.".into()),
                        Some("connectors"),
                    );
                    return;
                }
                (
                    "credentials".into(),
                    base_label,
                    vec![
                        ("db_type".into(), db_t),
                        ("table".into(), self.conn.add_extra1_in.text.clone()),
                        ("query".into(), self.conn.add_extra2_in.text.clone()),
                    ],
                    vec![("DATABASE_URL".into(), conn_str)],
                )
            }
            "email" => {
                let host = match self.conn.email_provider.as_str() {
                    "gmail" => "imap.gmail.com".to_string(),
                    "icloud" => "imap.mail.me.com".to_string(),
                    "yahoo" => "imap.mail.yahoo.com".to_string(),
                    _ => self.conn.add_host_in.text.trim().to_string(),
                };
                let addr = self.conn.add_user_in.text.trim().to_string();
                let pass = self.conn.add_secret_in.text.trim().to_string();
                if addr.is_empty() || pass.is_empty() {
                    self.push_notice(
                        NoticeKind::Warning,
                        "Email address and app password required",
                        None,
                        Some("connectors"),
                    );
                    return;
                }
                let lbl = if base_label == "Email (IMAP)" { addr.clone() } else { base_label };
                (
                    "credentials".into(),
                    lbl,
                    vec![
                        ("provider".into(), self.conn.email_provider.clone()),
                        ("address".into(), addr),
                        ("host".into(), host),
                        ("port".into(), self.conn.add_port_in.text.clone()),
                        ("folder".into(), self.conn.add_extra1_in.text.clone()),
                    ],
                    vec![("EMAIL_APP_PASSWORD".into(), pass)],
                )
            }
            "agent_mail" => {
                if self.conn.agent_mail_way == "resend" {
                    let key = self.conn.add_secret_in.text.trim().to_string();
                    if key.is_empty() {
                        self.push_notice(
                            NoticeKind::Warning,
                            "Resend API key required",
                            None,
                            Some("connectors"),
                        );
                        return;
                    }
                    (
                        "resend".into(),
                        base_label,
                        vec![
                            ("domain".into(), self.conn.add_host_in.text.clone()),
                            ("account_email".into(), self.conn.add_user_in.text.clone()),
                        ],
                        vec![("RESEND_API_KEY".into(), key)],
                    )
                } else {
                    let smtp_host = self.conn.add_host_in.text.trim().to_string();
                    let smtp_pass = self.conn.add_secret_in.text.trim().to_string();
                    let imap_pass = self.conn.add_secret2_in.text.trim().to_string();
                    if smtp_host.is_empty() || smtp_pass.is_empty() {
                        self.push_notice(
                            NoticeKind::Warning,
                            "SMTP server and password required",
                            None,
                            Some("connectors"),
                        );
                        return;
                    }
                    (
                        "server".into(),
                        base_label,
                        vec![
                            ("address".into(), self.conn.add_db_name_in.text.clone()),
                            ("smtp_host".into(), smtp_host),
                            ("smtp_port".into(), self.conn.add_port_in.text.clone()),
                            ("smtp_user".into(), self.conn.add_user_in.text.clone()),
                            ("smtp_security".into(), self.conn.mail_security.clone()),
                            ("imap_host".into(), self.conn.add_extra1_in.text.clone()),
                            ("imap_port".into(), self.conn.add_extra2_in.text.clone()),
                            ("imap_user".into(), self.conn.add_extra3_in.text.clone()),
                            ("folder".into(), self.conn.add_extra4_in.text.clone()),
                        ],
                        vec![
                            ("SMTP_PASSWORD".into(), smtp_pass),
                            (
                                "IMAP_PASSWORD".into(),
                                if imap_pass.is_empty() {
                                    self.conn.add_secret_in.text.trim().to_string()
                                } else {
                                    imap_pass
                                },
                            ),
                        ],
                    )
                }
            }
            "github" => {
                let tok = self.conn.add_secret_in.text.trim().to_string();
                if tok.is_empty() {
                    self.push_notice(
                        NoticeKind::Warning,
                        "GitHub Personal Access Token required",
                        None,
                        Some("connectors"),
                    );
                    return;
                }
                (
                    "token".into(),
                    base_label,
                    vec![("repos".into(), self.conn.add_extra1_in.text.clone())],
                    vec![("GITHUB_TOKEN".into(), tok)],
                )
            }
            "discord" => {
                let tok = self.conn.add_secret_in.text.trim().to_string();
                if tok.is_empty() {
                    self.push_notice(
                        NoticeKind::Warning,
                        "Discord Bot Token required",
                        None,
                        Some("connectors"),
                    );
                    return;
                }
                (
                    "token".into(),
                    base_label,
                    vec![
                        ("guild_id".into(), self.conn.add_host_in.text.clone()),
                        ("watch_channels".into(), self.conn.add_extra1_in.text.clone()),
                        ("releases_channel_id".into(), self.conn.add_extra2_in.text.clone()),
                        ("welcome_channel_id".into(), self.conn.add_extra3_in.text.clone()),
                        ("tts_voice".into(), self.conn.add_extra4_in.text.clone()),
                        ("github_repos".into(), self.conn.add_db_name_in.text.clone()),
                        ("voice_guide_url".into(), self.conn.add_user_in.text.clone()),
                        (
                            "voice_replies".into(),
                            if self.conn.add_voice_replies { "true" } else { "false" }.into(),
                        ),
                    ],
                    vec![("DISCORD_BOT_TOKEN".into(), tok)],
                )
            }
            other if watchman_engine::is_social_cookie_site(other) => {
                let supports_api = matches!(other, "x" | "reddit");
                if supports_api && self.conn.social_way == "api" {
                    let s1 = self.conn.add_secret_in.text.trim().to_string();
                    let s2 = self.conn.add_secret2_in.text.trim().to_string();
                    if s1.is_empty() || (other == "reddit" && s2.is_empty()) {
                        self.push_notice(
                            NoticeKind::Warning,
                            "API credentials required",
                            Some("Enter the required API key/secret or switch to Cookie login.".into()),
                            Some("connectors"),
                        );
                        return;
                    }
                    let sec_pairs = if other == "x" {
                        vec![("X_BEARER_TOKEN".into(), s1)]
                    } else {
                        vec![
                            ("REDDIT_CLIENT_ID".into(), s1),
                            ("REDDIT_CLIENT_SECRET".into(), s2),
                        ]
                    };
                    let handle_txt = self.conn.add_user_in.text.trim();
                    let lbl = if !handle_txt.is_empty() {
                        format!("{base_label} ({handle_txt})")
                    } else {
                        base_label
                    };
                    ("api".into(), lbl, Vec::new(), sec_pairs)
                } else {
                    let handle_txt = self.conn.add_user_in.text.trim();
                    let lbl = if !handle_txt.is_empty() {
                        format!("{base_label} ({handle_txt})")
                    } else {
                        base_label
                    };
                    (
                        "login-window".into(),
                        lbl,
                        vec![
                            ("profile".into(), self.conn.social_profile.clone()),
                            ("browser".into(), self.conn.login_browser_pref.clone()),
                            ("account".into(), handle_txt.to_string()),
                        ],
                        Vec::new(),
                    )
                }
            }
            _ => ("token".into(), base_label, Vec::new(), Vec::new()),
        };

        match watchman_engine::save_connector_full(&kind, &label, &auth, &settings, &secrets) {
            Ok(deduped) => {
                self.host.connectors = deduped;
                self.conn.add_open = false;
                self.conn.add_kind = None;
                self.push_notice(
                    NoticeKind::Success,
                    "Connector saved",
                    Some(format!("{label} ({auth})")),
                    Some("connectors"),
                );
            }
            Err(e) => {
                self.push_notice(
                    NoticeKind::Error,
                    "Couldn't save connector",
                    Some(e),
                    Some("connectors"),
                );
            }
        }
    }

    pub fn confirm_remove_connector_action(&mut self, id: String) {
        if let Some(rec) = self.host.connectors.iter().find(|c| c.id == id).cloned()
            && rec.auth == "login-window"
        {
            let prof = rec
                .settings
                .get("profile")
                .and_then(|v| v.as_str())
                .unwrap_or("default");
            watchman_engine::forget_social_login(&rec.kind, prof);
        }
        self.conn.confirm_remove = None;
        self.remove_connector_item(id);
        self.host.connectors = watchman_engine::dedupe_connectors(self.host.connectors.clone());
    }

    // -----------------------------------------------------------------------
    // Assistant Permissions toggles
    // -----------------------------------------------------------------------
    pub fn toggle_connector_perm_action(&mut self, connector: String, field: &'static str) {
        let Some(row) = self
            .conn
            .permissions
            .iter_mut()
            .find(|r| r.connector == connector)
        else {
            return;
        };
        match field {
            "watch" => row.watch = !row.watch,
            "draft" => row.draft = !row.draft,
            "reply" if !row.reply_locked => row.reply = !row.reply,
            _ => return,
        }
        let (w, d, r) = (row.watch, row.draft, row.reply);
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let _ = rune::task::spawn("watchman-conn-perm", move || {
            let res = watchman_engine::update_connector_permission(&connector, w, d, r);
            if let Err(e) = res {
                handle.update_if(move |s, _| {
                    s.push_notice(
                        NoticeKind::Warning,
                        "Permission saved locally (Inagent offline)",
                        Some(e),
                        Some("connectors"),
                    );
                    true
                });
            }
        });
    }
}
