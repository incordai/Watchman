// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Phones allowed to reach this Watchman over the phone link, and what each
//! may do. A phone on the link has no Watchman token: the relay knows it by
//! the device id it was given when it paired (`server/src/link/` in the
//! gateway), and the memory engine passes that id on with each request
//! (`link_local.rs`). Here that id is given an `Access`, chosen by the owner
//! when the phone is paired (Settings › Phones & devices); a phone not listed
//! is refused. Forgetting a phone here only stops it reaching this computer;
//! revoking it at the relay (`DELETE /v1/link/devices/{id}` on the engine)
//! unpairs it everywhere.
//!
//! Sibling: `devices.rs`, the devices that reach Watchman's own WebSocket on
//! the local network with a token.

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use super::devices::Access;

pub const FILE: &str = "link-devices.json";
/// More than the relay lets one account pair (10), so its own limit decides.
pub const MAX_LINK_DEVICES: usize = 32;
const MAX_ID_CHARS: usize = 128;
const MAX_NAME_CHARS: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LinkDevice {
    /// The relay's device id.
    pub id: String,
    pub name: String,
    pub access: Access,
    pub added_at: u64,
}

pub struct LinkDeviceStore {
    /// `None` keeps the list in memory only (tests).
    path: Option<PathBuf>,
    devices: Mutex<Vec<LinkDevice>>,
}

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn printable(text: &str, max: usize) -> bool {
    !text.is_empty() && text.chars().count() <= max && !text.chars().any(char::is_control)
}

impl LinkDeviceStore {
    /// Reads `path` if it exists. A file that can't be read or parsed is an
    /// error, never an empty list that the next save would overwrite.
    pub fn open(path: PathBuf) -> Result<Self, String> {
        let devices = match std::fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map_err(|e| format!("{} is damaged: {e}", path.display()))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Err(e) => return Err(format!("Couldn't read {}: {e}", path.display())),
        };
        Ok(Self {
            path: Some(path),
            devices: Mutex::new(devices),
        })
    }

    pub fn in_memory() -> Self {
        Self {
            path: None,
            devices: Mutex::new(Vec::new()),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Vec<LinkDevice>> {
        self.devices.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn save(&self, devices: &[LinkDevice]) -> Result<(), String> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let bytes = serde_json::to_vec_pretty(devices).map_err(|e| e.to_string())?;
        let temp = path.with_extension("json.tmp");
        super::discovery::write_private(&temp, &bytes)
            .map_err(|e| format!("Couldn't write {}: {e}", temp.display()))?;
        std::fs::rename(&temp, path).map_err(|e| {
            let _ = std::fs::remove_file(&temp);
            format!("Couldn't save {}: {e}", path.display())
        })
    }

    pub fn list(&self) -> Vec<LinkDevice> {
        self.lock().clone()
    }

    /// Lets the phone `id` in with `access`, or changes what it may do.
    pub fn allow(&self, id: &str, name: &str, access: Access) -> Result<LinkDevice, String> {
        let (id, name) = (id.trim(), name.trim());
        if !printable(id, MAX_ID_CHARS) {
            return Err(format!(
                "a device id is 1 to {MAX_ID_CHARS} printable characters"
            ));
        }
        if !printable(name, MAX_NAME_CHARS) {
            return Err(format!(
                "a device name is 1 to {MAX_NAME_CHARS} printable characters"
            ));
        }
        let mut devices = self.lock();
        let mut next = devices.clone();
        let device = match next.iter_mut().find(|d| d.id == id) {
            Some(known) => {
                known.name = name.to_string();
                known.access = access;
                known.clone()
            }
            None => {
                if next.len() >= MAX_LINK_DEVICES {
                    return Err(format!(
                        "at most {MAX_LINK_DEVICES} phones; forget one first"
                    ));
                }
                let device = LinkDevice {
                    id: id.to_string(),
                    name: name.to_string(),
                    access,
                    added_at: now_millis(),
                };
                next.push(device.clone());
                device
            }
        };
        // Saved before it counts, so access that works was also kept.
        self.save(&next)?;
        *devices = next;
        Ok(device)
    }

    /// `false` when the phone wasn't listed.
    pub fn forget(&self, id: &str) -> Result<bool, String> {
        let mut devices = self.lock();
        let next: Vec<LinkDevice> = devices.iter().filter(|d| d.id != id).cloned().collect();
        if next.len() == devices.len() {
            return Ok(false);
        }
        self.save(&next)?;
        *devices = next;
        Ok(true)
    }

    /// What the phone `id` may do, or `None` when it isn't let in.
    pub fn access_of(&self, id: &str) -> Option<Access> {
        self.lock().iter().find(|d| d.id == id).map(|d| d.access)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_dir::TestDir;

    #[test]
    fn keeps_what_each_phone_may_do_across_a_restart() {
        let dir = TestDir::new("link-devices-keep");
        let store = LinkDeviceStore::open(dir.join(FILE)).unwrap();
        store.allow("dev_1", "Ravi's phone", Access::Read).unwrap();
        store.allow("dev_2", "Tablet", Access::Full).unwrap();
        // Changing a phone's access keeps one entry for it.
        store.allow("dev_1", "Ravi's phone", Access::Full).unwrap();

        let again = LinkDeviceStore::open(dir.join(FILE)).unwrap();
        assert_eq!(again.list().len(), 2);
        assert_eq!(again.access_of("dev_1"), Some(Access::Full));
        assert_eq!(again.access_of("dev_2"), Some(Access::Full));
        assert_eq!(again.access_of("dev_3"), None);
    }

    #[test]
    fn a_forgotten_phone_is_let_in_no_more() {
        let store = LinkDeviceStore::in_memory();
        store.allow("dev_1", "Phone", Access::Full).unwrap();
        assert!(store.forget("dev_1").unwrap());
        assert_eq!(store.access_of("dev_1"), None);
        assert!(!store.forget("dev_1").unwrap());
    }

    #[test]
    fn refuses_an_empty_or_unprintable_id_or_name() {
        let store = LinkDeviceStore::in_memory();
        assert!(store.allow("", "Phone", Access::Read).is_err());
        assert!(store.allow("dev_1", "", Access::Read).is_err());
        assert!(store.allow("dev\n1", "Phone", Access::Read).is_err());
        assert!(store.list().is_empty());
    }

    #[test]
    fn a_damaged_file_is_an_error_not_an_empty_list() {
        let dir = TestDir::new("link-devices-damaged");
        std::fs::write(dir.join(FILE), b"{not json").unwrap();
        assert!(LinkDeviceStore::open(dir.join(FILE)).is_err());
    }
}
