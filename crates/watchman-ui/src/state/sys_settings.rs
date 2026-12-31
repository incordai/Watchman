//! Reactive UI state and real API actions for:
//! - Settings › Keybindings (`keybindings.json`, tabs: All · App · Workspace · Modified)
//! - Settings › Phones & Devices (tabs: Remote [Relay Link + Cloud Box] · Local [LAN Access + Paired Devices])
//! - Settings › Permissions (tabs: All · Required · Optional, native OS privacy settings launcher)

#![forbid(unsafe_code)]

use rune::TextEdit;
use watchman_engine::{
    CloudBoxPhoneRecord, CloudBoxStatus, DEFAULT_PHONE_PORT, DeviceAccess, INCORD_CLOUD_GATEWAY,
    KeybindingSpec, MAX_PHONE_PORT, MIN_PHONE_PORT, PairedDevice, PermissionCheck,
    PhoneAccessPrefs, PhonePairInfo, RelayLinkStatus, RelayPairing, RelayPhoneRecord,
};
use watchman_kit::NoticeKind;

use super::WatchmanState;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum KeybindingsTab {
    #[default]
    All,
    App,
    Workspace,
    Modified,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PhonesTab {
    #[default]
    Remote,
    Local,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PermissionsTab {
    #[default]
    All,
    Required,
    Optional,
}

/// Reactive UI state for Settings › Keybindings, Phones & Devices (remote + LAN), and Permissions.
/// Topic: pwa phone link
pub struct SysSettingsState {
    // ── Keybindings ───────────────────────────────────────────────────────
    pub kb_tab: KeybindingsTab,
    pub kb_search: TextEdit,
    pub keybindings: Vec<KeybindingSpec>,
    pub kb_edit_id: Option<String>,
    pub kb_shortcut_input: TextEdit,

    // ── Phones & Devices ──────────────────────────────────────────────────
    pub phones_tab: PhonesTab,
    pub relay_status: Option<RelayLinkStatus>,
    pub relay_phones: Vec<RelayPhoneRecord>,
    pub relay_pairing: Option<RelayPairing>,
    pub relay_access: DeviceAccess,
    pub relay_busy: bool,
    pub relay_error: Option<String>,
    // Local desktop `link-devices.json` allowlist & `/v1/link/local` bridge status for `watchman.incord.ai`.
    pub link_devices: Vec<watchman_engine::LinkDevice>,
    pub link_bridge_status: watchman_engine::LinkLocalStatus,

    pub cloud_box: Option<CloudBoxStatus>,
    pub cloud_box_phones: Vec<CloudBoxPhoneRecord>,
    pub cloud_box_pairing: Option<RelayPairing>,
    pub cloud_box_busy: bool,
    pub cloud_box_error: Option<String>,

    pub phone_access: PhoneAccessPrefs,
    pub phone_port_input: TextEdit,
    pub phone_pair: PhonePairInfo,
    pub local_devices: Vec<PairedDevice>,
    pub device_name_input: TextEdit,
    pub device_access: DeviceAccess,
    pub last_device_token: Option<(String, String)>,
    pub local_error: Option<String>,

    // ── Permissions ───────────────────────────────────────────────────────
    pub perm_tab: PermissionsTab,
    pub permissions: Vec<PermissionCheck>,
    pub perm_busy: Option<String>,
    pub perm_error: Option<String>,
    pub perm_setup_open: bool,
    pub last_perm_poll_secs: f64,
    pub perm_polling: bool,
}

impl Default for SysSettingsState {
    /// Initializes system settings state from persisted keybindings, phone access, and link prefs.
    /// Topic: pwa phone link
    fn default() -> Self {
        let access = watchman_engine::load_phone_access_prefs();
        let port = if access.port >= MIN_PHONE_PORT {
            access.port
        } else {
            DEFAULT_PHONE_PORT
        };
        Self {
            kb_tab: KeybindingsTab::All,
            kb_search: TextEdit::new(""),
            keybindings: watchman_engine::load_keybindings(),
            kb_edit_id: None,
            kb_shortcut_input: TextEdit::new(""),

            phones_tab: PhonesTab::Remote,
            relay_status: None,
            relay_phones: Vec::new(),
            relay_pairing: None,
            relay_access: DeviceAccess::Full,
            relay_busy: false,
            relay_error: None,
            link_devices: watchman_engine::load_link_devices(),
            link_bridge_status: watchman_engine::link_local_status(),

            cloud_box: None,
            cloud_box_phones: Vec::new(),
            cloud_box_pairing: None,
            cloud_box_busy: false,
            cloud_box_error: None,

            phone_access: access,
            phone_port_input: TextEdit::new(port.to_string()),
            phone_pair: PhonePairInfo {
                lan_url: String::new(),
                ws_url: String::new(),
                host_ip: "127.0.0.1".into(),
                rpc_port: port,
                expires_at_ms: 0,
            },
            local_devices: watchman_engine::load_devices().devices,
            device_name_input: TextEdit::new(""),
            device_access: DeviceAccess::Full,
            last_device_token: None,
            local_error: None,

            perm_tab: PermissionsTab::All,
            permissions: Vec::new(),
            perm_busy: None,
            perm_error: None,
            perm_setup_open: false,
            last_perm_poll_secs: 0.0,
            perm_polling: false,
        }
    }
}

impl WatchmanState {
    // ═══════════════════════════════════════════════════════════════════════
    // KEYBINDINGS ACTIONS
    // ═══════════════════════════════════════════════════════════════════════

    pub fn refresh_keybindings_tab(&mut self) {
        self.sys.keybindings = watchman_engine::load_keybindings();
        self.deep.keybindings = self.sys.keybindings.clone();
    }

    pub fn sys_start_edit_keybinding(&mut self, id: &str) {
        if let Some(kb) = self.sys.keybindings.iter().find(|k| k.id == id) {
            self.sys.kb_edit_id = Some(kb.id.clone());
            self.sys.kb_shortcut_input = TextEdit::new(&kb.shortcut);
        }
    }

    pub fn sys_cancel_edit_keybinding(&mut self) {
        self.sys.kb_edit_id = None;
    }

    pub fn sys_save_edit_keybinding(&mut self) {
        let Some(id) = self.sys.kb_edit_id.clone() else {
            return;
        };
        let shortcut = self.sys.kb_shortcut_input.text.trim().to_string();
        match watchman_engine::save_keybinding_override(&id, &shortcut) {
            Ok(updated) => {
                self.sys.keybindings = updated.clone();
                self.deep.keybindings = updated;
                self.sys.kb_edit_id = None;
                self.push_notice(
                    NoticeKind::Success,
                    format!("Shortcut updated ({shortcut})"),
                    None,
                    Some("keybindings"),
                );
            }
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "Could not save shortcut",
                Some(e),
                Some("keybindings"),
            ),
        }
    }

    pub fn sys_toggle_disable_keybinding(&mut self, id: &str) {
        let currently_disabled = self
            .sys
            .keybindings
            .iter()
            .find(|k| k.id == id)
            .is_some_and(|k| k.disabled);
        match watchman_engine::disable_keybinding(id, !currently_disabled) {
            Ok(updated) => {
                self.sys.keybindings = updated.clone();
                self.deep.keybindings = updated;
                if self.sys.kb_edit_id.as_deref() == Some(id) {
                    self.sys.kb_edit_id = None;
                }
            }
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "Could not update shortcut",
                Some(e),
                Some("keybindings"),
            ),
        }
    }

    pub fn sys_reset_one_keybinding(&mut self, id: &str) {
        match watchman_engine::reset_single_keybinding(id) {
            Ok(updated) => {
                self.sys.keybindings = updated.clone();
                self.deep.keybindings = updated;
                if self.sys.kb_edit_id.as_deref() == Some(id) {
                    self.sys.kb_edit_id = None;
                }
            }
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "Could not reset shortcut",
                Some(e),
                Some("keybindings"),
            ),
        }
    }

    pub fn sys_reset_all_keybindings(&mut self) {
        match watchman_engine::reset_keybindings() {
            Ok(defs) => {
                self.sys.keybindings = defs.clone();
                self.deep.keybindings = defs;
                self.sys.kb_edit_id = None;
                self.push_notice(
                    NoticeKind::Info,
                    "All keybindings reset to defaults",
                    None,
                    Some("keybindings"),
                );
            }
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "Reset failed",
                Some(e),
                Some("keybindings"),
            ),
        }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // PHONES & DEVICES ACTIONS
    // ═══════════════════════════════════════════════════════════════════════

    /// Refreshes LAN phone prefs, local link-devices allowlist, bridge status, and relay/cloud phones.
    /// Topic: pwa phone link
    pub fn refresh_phones_all(&mut self) {
        let prefs = watchman_engine::load_phone_access_prefs();
        let port = if prefs.port >= MIN_PHONE_PORT {
            prefs.port
        } else {
            DEFAULT_PHONE_PORT
        };
        self.sys.phone_access = prefs;
        self.sys.phone_port_input = TextEdit::new(port.to_string());
        self.sys.phone_pair = watchman_engine::build_lan_pairing_info(port);
        self.sys.local_devices = watchman_engine::load_devices().devices;
        // Refresh local desktop bridge connection status and allowed relay phones (`link-devices.json`).
        self.sys.link_devices = watchman_engine::load_link_devices();
        self.sys.link_bridge_status = watchman_engine::link_local_status();

        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let gw = INCORD_CLOUD_GATEWAY.to_string();
        std::thread::spawn(move || {
            let relay_status = watchman_engine::fetch_relay_link_status();
            let relay_phones = watchman_engine::fetch_relay_phones().unwrap_or_default();
            let cloud_box = watchman_engine::fetch_cloud_box(&gw);
            let cloud_box_phones = if matches!(&cloud_box, Ok(b) if b.state == "ready") {
                watchman_engine::fetch_cloud_box_devices(&gw).unwrap_or_default()
            } else {
                Vec::new()
            };
            handle.update(move |s, _| {
                match relay_status {
                    Ok(st) => {
                        s.sys.relay_status = Some(st);
                        s.sys.relay_error = None;
                    }
                    Err(e) => {
                        s.sys.relay_error = Some(e);
                    }
                }
                // Auto-allow a phone that just finished scanning the active pairing QR using the chosen access tier.
                if s.sys.relay_pairing.is_some() {
                    let chosen = s.sys.relay_access;
                    let known_ids: Vec<String> =
                        s.sys.relay_phones.iter().map(|p| p.device_id.clone()).collect();
                    for ph in &relay_phones {
                        let is_new = !known_ids.iter().any(|k| k == &ph.device_id);
                        let not_allowed =
                            !s.sys.link_devices.iter().any(|d| d.id == ph.device_id);
                        if is_new && not_allowed {
                            let _ = watchman_engine::allow_link_device(
                                &ph.device_id,
                                &ph.name,
                                chosen,
                            );
                        }
                    }
                    s.sys.link_devices = watchman_engine::load_link_devices();
                }
                s.sys.relay_phones = relay_phones;
                s.sys.link_bridge_status = watchman_engine::link_local_status();
                match cloud_box {
                    Ok(b) => {
                        s.sys.cloud_box = Some(b);
                        s.sys.cloud_box_error = None;
                    }
                    Err(e) => {
                        s.sys.cloud_box_error = Some(e);
                    }
                }
                s.sys.cloud_box_phones = cloud_box_phones;
            });
        });
    }

    pub fn phones_relay_sign_in(&mut self) {
        if self.sys.relay_busy {
            return;
        }
        self.sys.relay_busy = true;
        self.sys.relay_error = None;
        let Some(handle) = self.app_handle.clone() else {
            self.sys.relay_busy = false;
            return;
        };
        let gw = INCORD_CLOUD_GATEWAY.to_string();
        std::thread::spawn(move || {
            let res = watchman_engine::ensure_fresh_access_token(&gw).and_then(|tok| {
                watchman_engine::phone_link_sign_in(&tok, &gw)?;
                let st = watchman_engine::fetch_relay_link_status()?;
                let phones = watchman_engine::fetch_relay_phones().unwrap_or_default();
                Ok((st, phones))
            });
            handle.update(move |s, _| {
                s.sys.relay_busy = false;
                match res {
                    Ok((st, phones)) => {
                        s.sys.relay_status = Some(st);
                        s.sys.relay_phones = phones;
                        s.sys.relay_error = None;
                        s.push_notice(
                            NoticeKind::Success,
                            "Away from home linked",
                            None,
                            Some("phones"),
                        );
                    }
                    Err(e) => {
                        s.sys.relay_error = Some(e.clone());
                        s.push_notice(
                            NoticeKind::Error,
                            "Phone link sign-in failed",
                            Some(e),
                            Some("phones"),
                        );
                    }
                }
            });
        });
    }

    pub fn phones_relay_sign_out(&mut self) {
        if self.sys.relay_busy {
            return;
        }
        self.sys.relay_busy = true;
        self.sys.relay_error = None;
        let Some(handle) = self.app_handle.clone() else {
            self.sys.relay_busy = false;
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::phone_link_sign_out()
                .and_then(|_| watchman_engine::fetch_relay_link_status());
            handle.update(move |s, _| {
                s.sys.relay_busy = false;
                s.sys.relay_pairing = None;
                match res {
                    Ok(st) => {
                        s.sys.relay_status = Some(st);
                        s.push_notice(
                            NoticeKind::Info,
                            "Signed out of away from home",
                            None,
                            Some("phones"),
                        );
                    }
                    Err(e) => s.sys.relay_error = Some(e),
                }
            });
        });
    }

    pub fn phones_relay_start_pair(&mut self) {
        if self.sys.relay_busy {
            return;
        }
        self.sys.relay_busy = true;
        self.sys.relay_error = None;
        let Some(handle) = self.app_handle.clone() else {
            self.sys.relay_busy = false;
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::start_relay_pairing();
            handle.update(move |s, _| {
                s.sys.relay_busy = false;
                match res {
                    Ok(pair) => {
                        s.sys.relay_pairing = Some(pair);
                    }
                    Err(e) => {
                        s.sys.relay_error = Some(e.clone());
                        s.push_notice(
                            NoticeKind::Error,
                            "Could not create pairing code",
                            Some(e),
                            Some("phones"),
                        );
                    }
                }
            });
        });
    }

    /// Grants a relay-paired phone Read or Full access to this Watchman-RUST desktop (`link-devices.json`).
    /// Topic: pwa phone link
    pub fn phones_relay_allow(&mut self, device_id: String, name: String, access: DeviceAccess) {
        let label = if name.trim().is_empty() {
            device_id.clone()
        } else {
            name
        };
        match watchman_engine::allow_link_device(&device_id, &label, access) {
            Ok(_) => {
                self.sys.link_devices = watchman_engine::load_link_devices();
                self.sys.relay_error = None;
                let tier = if matches!(access, DeviceAccess::Full) {
                    "Full access"
                } else {
                    "Read only"
                };
                self.push_notice(
                    NoticeKind::Success,
                    format!("{label} allowed ({tier})"),
                    None,
                    Some("phones"),
                );
            }
            Err(e) => self.sys.relay_error = Some(e),
        }
    }

    /// Revokes local desktop access in `link-devices.json` and unpairs `device_id` on the relay.
    /// Topic: pwa phone link
    pub fn phones_relay_remove(&mut self, device_id: String) {
        // Immediately revoke local desktop access in `link-devices.json` before unpairing at relay.
        let _ = watchman_engine::forget_link_device(&device_id);
        self.sys.link_devices = watchman_engine::load_link_devices();
        let Some(handle) = self.app_handle.clone() else {
            self.sys.relay_phones.retain(|p| p.device_id != device_id);
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::remove_relay_phone(&device_id)
                .and_then(|_| watchman_engine::fetch_relay_phones());
            handle.update(move |s, _| match res {
                Ok(phones) => {
                    s.sys.relay_phones = phones;
                    s.sys.link_devices = watchman_engine::load_link_devices();
                    s.push_notice(NoticeKind::Info, "Phone unpaired", None, Some("phones"));
                }
                Err(e) => s.sys.relay_error = Some(e),
            });
        });
    }

    pub fn phones_cloud_box_create(&mut self) {
        if self.sys.cloud_box_busy {
            return;
        }
        self.sys.cloud_box_busy = true;
        self.sys.cloud_box_error = None;
        let Some(handle) = self.app_handle.clone() else {
            self.sys.cloud_box_busy = false;
            return;
        };
        let gw = INCORD_CLOUD_GATEWAY.to_string();
        std::thread::spawn(move || {
            let res = watchman_engine::provision_cloud_box(&gw);
            handle.update(move |s, _| {
                s.sys.cloud_box_busy = false;
                match res {
                    Ok(box_st) => {
                        s.sys.cloud_box = Some(box_st);
                        s.push_notice(
                            NoticeKind::Success,
                            "Cloud box provisioning started",
                            None,
                            Some("phones"),
                        );
                    }
                    Err(e) => {
                        s.sys.cloud_box_error = Some(e.clone());
                        s.push_notice(
                            NoticeKind::Error,
                            "Cloud box setup failed",
                            Some(e),
                            Some("phones"),
                        );
                    }
                }
            });
        });
    }

    pub fn phones_cloud_box_pair(&mut self) {
        if self.sys.cloud_box_busy {
            return;
        }
        self.sys.cloud_box_busy = true;
        self.sys.cloud_box_error = None;
        let Some(handle) = self.app_handle.clone() else {
            self.sys.cloud_box_busy = false;
            return;
        };
        let gw = INCORD_CLOUD_GATEWAY.to_string();
        std::thread::spawn(move || {
            let res = watchman_engine::pair_cloud_box(&gw);
            handle.update(move |s, _| {
                s.sys.cloud_box_busy = false;
                match res {
                    Ok(pair) => s.sys.cloud_box_pairing = Some(pair),
                    Err(e) => {
                        s.sys.cloud_box_error = Some(e.clone());
                        s.push_notice(
                            NoticeKind::Error,
                            "Cloud box pairing failed",
                            Some(e),
                            Some("phones"),
                        );
                    }
                }
            });
        });
    }

    pub fn phones_cloud_box_allow(&mut self, device_id: String, access: &'static str) {
        let Some(handle) = self.app_handle.clone() else {
            if let Some(p) = self
                .sys
                .cloud_box_phones
                .iter_mut()
                .find(|p| p.device_id == device_id)
            {
                p.access = Some(access.to_string());
            }
            return;
        };
        let gw = INCORD_CLOUD_GATEWAY.to_string();
        std::thread::spawn(move || {
            let res = watchman_engine::allow_cloud_box_device(&gw, &device_id, access)
                .and_then(|_| watchman_engine::fetch_cloud_box_devices(&gw));
            handle.update(move |s, _| match res {
                Ok(phones) => {
                    s.sys.cloud_box_phones = phones;
                    s.push_notice(
                        NoticeKind::Success,
                        "Cloud box phone access updated",
                        None,
                        Some("phones"),
                    );
                }
                Err(e) => s.sys.cloud_box_error = Some(e),
            });
        });
    }

    pub fn phones_cloud_box_remove(&mut self, device_id: String) {
        let Some(handle) = self.app_handle.clone() else {
            self.sys
                .cloud_box_phones
                .retain(|p| p.device_id != device_id);
            return;
        };
        let gw = INCORD_CLOUD_GATEWAY.to_string();
        std::thread::spawn(move || {
            let res = watchman_engine::remove_cloud_box_device(&gw, &device_id)
                .and_then(|_| watchman_engine::fetch_cloud_box_devices(&gw));
            handle.update(move |s, _| match res {
                Ok(phones) => {
                    s.sys.cloud_box_phones = phones;
                    s.push_notice(
                        NoticeKind::Info,
                        "Removed phone from cloud box",
                        None,
                        Some("phones"),
                    );
                }
                Err(e) => s.sys.cloud_box_error = Some(e),
            });
        });
    }

    pub fn phones_toggle_local_access(&mut self, enabled: bool) {
        let port = self
            .sys
            .phone_port_input
            .text
            .trim()
            .parse::<u16>()
            .ok()
            .filter(|p| *p >= MIN_PHONE_PORT)
            .unwrap_or(self.sys.phone_access.port);
        match watchman_engine::save_phone_access_prefs(enabled, port) {
            Ok(prefs) => {
                self.sys.phone_access = prefs;
                self.sys.phone_pair = watchman_engine::build_lan_pairing_info(port);
                self.sys.local_error = None;
                self.push_notice(
                    NoticeKind::Success,
                    if enabled {
                        format!("Local phone access enabled on port {port}")
                    } else {
                        "Local phone access paused".into()
                    },
                    None,
                    Some("phones"),
                );
            }
            Err(e) => self.sys.local_error = Some(e),
        }
    }

    pub fn phones_apply_local_port(&mut self) {
        let parsed = self.sys.phone_port_input.text.trim().parse::<u16>();
        let Ok(port) = parsed else {
            self.sys.local_error =
                Some(format!("Port must be a number from {MIN_PHONE_PORT} to {MAX_PHONE_PORT}."));
            return;
        };
        if port < MIN_PHONE_PORT {
            self.sys.local_error =
                Some(format!("Port must be between {MIN_PHONE_PORT} and {MAX_PHONE_PORT}."));
            return;
        }
        match watchman_engine::save_phone_access_prefs(self.sys.phone_access.enabled, port) {
            Ok(prefs) => {
                self.sys.phone_access = prefs;
                self.sys.phone_pair = watchman_engine::build_lan_pairing_info(port);
                self.sys.local_error = None;
                self.push_notice(
                    NoticeKind::Success,
                    format!("Phone access port updated to {port}"),
                    None,
                    Some("phones"),
                );
            }
            Err(e) => self.sys.local_error = Some(e),
        }
    }

    pub fn phones_add_local_device(&mut self) {
        let name = self.sys.device_name_input.text.trim().to_string();
        if name.is_empty() {
            self.sys.local_error = Some("Enter a device name first (e.g. My phone).".into());
            return;
        }
        let token = watchman_engine::generate_device_token();
        match watchman_engine::add_paired_device(&name, self.sys.device_access, &token) {
            Ok(dev) => {
                self.sys.last_device_token = Some((dev.name.clone(), token));
                self.sys.device_name_input = TextEdit::new("");
                self.sys.local_devices = watchman_engine::load_devices().devices;
                self.sys.local_error = None;
                self.push_notice(
                    NoticeKind::Success,
                    format!("Added device {}", dev.name),
                    Some("Copy the one-time token shown below.".into()),
                    Some("phones"),
                );
            }
            Err(e) => self.sys.local_error = Some(e),
        }
    }

    pub fn phones_revoke_local_device(&mut self, id: String) {
        match watchman_engine::revoke_paired_device(&id) {
            Ok(_) => {
                self.sys.local_devices = watchman_engine::load_devices().devices;
                self.sys.local_error = None;
                self.push_notice(
                    NoticeKind::Info,
                    "Device token revoked",
                    None,
                    Some("phones"),
                );
            }
            Err(e) => self.sys.local_error = Some(e),
        }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // PERMISSIONS ACTIONS
    // ═══════════════════════════════════════════════════════════════════════

    pub fn sync_startup_permissions(&mut self, sys_perms: Vec<PermissionCheck>) {
        if self.sys.permissions.is_empty() {
            self.sys.permissions = sys_perms;
            if self.proj.persist_to_disk
                && watchman_engine::should_open_permission_setup(
                    &self.sys.permissions,
                    watchman_engine::permission_setup_was_closed(),
                )
            {
                self.sys.perm_setup_open = true;
            }
        }
    }

    /// Probes OS permissions off the UI thread so opening Settings › Permissions renders on frame 0.
    /// Topic: non-blocking ui
    pub fn refresh_permissions_live(&mut self) {
        self.sys.perm_error = None;
        if let Some(handle) = self.app_handle.clone() {
            std::thread::spawn(move || {
                let perms = watchman_engine::probe_permissions();
                handle.update_if(move |s, _| {
                    s.sys.permissions = perms;
                    true
                });
            });
            return;
        }
        self.sys.permissions = watchman_engine::probe_permissions();
    }

    /// Background 1.5s live re-probe while `PermissionSetup` or Settings › Permissions is open
    /// (`usePermissions.ts` 1:1 polling so flipping an OS Privacy switch updates immediately).
    pub fn poll_permissions_live(&mut self, now: f64) -> bool {
        if self.sys.perm_polling || now - self.sys.last_perm_poll_secs < 1.5 {
            return false;
        }
        self.sys.last_perm_poll_secs = now;
        let Some(handle) = self.app_handle.clone() else {
            return false;
        };
        self.sys.perm_polling = true;
        std::thread::spawn(move || {
            let next = watchman_engine::probe_permissions();
            handle.update_if(move |s, _| {
                s.sys.perm_polling = false;
                if s.sys.permissions != next {
                    s.sys.permissions = next;
                    true
                } else {
                    false
                }
            });
        });
        false
    }

    pub fn allow_permission_action(&mut self, kind: String) {
        self.sys.perm_busy = Some(kind.clone());
        self.sys.perm_error = None;
        match watchman_engine::open_permission_settings(&kind) {
            Ok(()) => {
                self.sys.perm_busy = None;
                self.sys.permissions = watchman_engine::probe_permissions();
                self.push_notice(
                    NoticeKind::Info,
                    format!("Opened OS settings for {kind}"),
                    Some("Click Refresh after toggling permission.".into()),
                    Some("permissions"),
                );
            }
            Err(e) => {
                self.sys.perm_busy = None;
                self.sys.perm_error = Some(e);
            }
        }
    }

    pub fn enable_required_permissions_action(&mut self) {
        let plan = watchman_engine::enable_required_permission_plan(&self.sys.permissions);
        if plan.is_empty() {
            self.refresh_permissions_live();
            return;
        }
        for perm_id in plan {
            self.allow_permission_action(perm_id);
        }
    }

    pub fn close_permission_setup_modal(&mut self) {
        if watchman_engine::has_missing_required_permissions(&self.sys.permissions) {
            return;
        }
        self.sys.perm_setup_open = false;
        if self.proj.persist_to_disk {
            watchman_engine::mark_permission_setup_closed();
        }
    }

    pub fn enable_all_permissions_action(&mut self) {
        let pending = watchman_engine::enable_all_permission_plan(&self.sys.permissions);
        if !pending.is_empty() {
            for perm_id in pending {
                self.allow_permission_action(perm_id);
            }
        } else {
            self.refresh_permissions_live();
            self.push_notice(
                NoticeKind::Success,
                "All available permissions are already active",
                None,
                Some("permissions"),
            );
        }
    }
}

#[cfg(test)]
mod sys_settings_tests {
    use crate::state::WatchmanState;

    /// Verifies `refresh_permissions_live` populates permissions without error in headless mode.
    /// Topic: tests
    #[test]
    fn refresh_permissions_live_clears_error_and_populates() {
        let mut st = WatchmanState::default();
        st.sys.perm_error = Some("stale".into());
        st.refresh_permissions_live();
        assert!(st.sys.perm_error.is_none());
    }

    /// Verifies `phones_relay_allow` and `phones_relay_remove` sync `link-devices.json` cleanly.
    /// Topic: tests
    #[test]
    fn phones_relay_allow_and_remove_updates_local_link_devices() {
        let mut st = WatchmanState::default();
        let dev_id = format!("test-pwa-dev-{}", std::process::id());
        st.phones_relay_allow(
            dev_id.clone(),
            "Unit Test Phone".into(),
            watchman_engine::DeviceAccess::Full,
        );
        assert!(st.sys.link_devices.iter().any(|d| d.id == dev_id));
        st.phones_relay_remove(dev_id.clone());
        assert!(!st.sys.link_devices.iter().any(|d| d.id == dev_id));
    }
}
