//! Devices allowed to reach this Watchman: a phone, a browser, another
//! machine. Each has its own token, shown once when it is added and stored
//! only as a SHA-256 hash, so `devices.json` can't be used to log in.
//! Revoking a device refuses its next request and closes its open WebSocket
//! connections.
//!
//! The local owner token (`runtime.json`) can manage devices; a device token
//! reaches every other method.

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::rpc::same_token;

pub const FILE: &str = "devices.json";
/// Devices one Watchman keeps at most.
pub const MAX_DEVICES: usize = 32;
const MAX_NAME_CHARS: usize = 64;
/// Marks a device token apart from the owner token in logs and support.
const TOKEN_PREFIX: &str = "wmd_";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Stored {
    id: String,
    name: String,
    token_sha256: String,
    created_at: u64,
}

/// What a device looks like from outside: never its token or hash.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    pub id: String,
    pub name: String,
    pub created_at: u64,
}

pub struct DeviceStore {
    /// `None` keeps the devices in memory only (tests).
    path: Option<PathBuf>,
    devices: Mutex<Vec<Stored>>,
}

fn hash(token: &str) -> String {
    Sha256::digest(token.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

impl DeviceStore {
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

    fn lock(&self) -> std::sync::MutexGuard<'_, Vec<Stored>> {
        self.devices.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn save(&self, devices: &[Stored]) -> Result<(), String> {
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

    /// Adds a device and returns it with its token: the only time the token
    /// exists outside the device itself.
    pub fn add(&self, name: &str) -> Result<(DeviceInfo, String), String> {
        let name = name.trim();
        if name.is_empty()
            || name.chars().count() > MAX_NAME_CHARS
            || name.chars().any(char::is_control)
        {
            return Err(format!(
                "a device name is 1 to {MAX_NAME_CHARS} printable characters"
            ));
        }
        let mut devices = self.lock();
        if devices.len() >= MAX_DEVICES {
            return Err(format!("at most {MAX_DEVICES} devices; revoke one first"));
        }
        let token = format!(
            "{TOKEN_PREFIX}{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let stored = Stored {
            id: uuid::Uuid::new_v4().to_string(),
            name: name.to_string(),
            token_sha256: hash(&token),
            created_at: now_millis(),
        };
        let mut next = devices.clone();
        next.push(stored.clone());
        // Saved before it counts, so a device that works was also kept.
        self.save(&next)?;
        *devices = next;
        let info = DeviceInfo {
            id: stored.id,
            name: stored.name,
            created_at: stored.created_at,
        };
        Ok((info, token))
    }

    pub fn list(&self) -> Vec<DeviceInfo> {
        self.lock()
            .iter()
            .map(|d| DeviceInfo {
                id: d.id.clone(),
                name: d.name.clone(),
                created_at: d.created_at,
            })
            .collect()
    }

    /// `false` when there was no such device.
    pub fn revoke(&self, id: &str) -> Result<bool, String> {
        let mut devices = self.lock();
        let next: Vec<Stored> = devices.iter().filter(|d| d.id != id).cloned().collect();
        if next.len() == devices.len() {
            return Ok(false);
        }
        self.save(&next)?;
        *devices = next;
        Ok(true)
    }

    /// The device this token belongs to.
    pub fn identify(&self, token: &str) -> Option<String> {
        if !token.starts_with(TOKEN_PREFIX) {
            return None;
        }
        let given = hash(token);
        self.lock()
            .iter()
            .find(|d| same_token(&given, &d.token_sha256))
            .map(|d| d.id.clone())
    }

    pub fn exists(&self, id: &str) -> bool {
        self.lock().iter().any(|d| d.id == id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_dir::TestDir;

    /// The devices file in a fresh folder, which lives as long as the guard.
    fn scratch(name: &str) -> (TestDir, PathBuf) {
        let dir = TestDir::new(&format!("devices-{name}"));
        let path = dir.join(FILE);
        (dir, path)
    }

    #[test]
    fn a_device_token_identifies_its_device_until_revoked() {
        let store = DeviceStore::in_memory();
        let (phone, token) = store.add("  Field phone ").unwrap();
        assert_eq!(phone.name, "Field phone");
        assert!(token.starts_with(TOKEN_PREFIX));
        assert_eq!(store.identify(&token), Some(phone.id.clone()));
        assert_eq!(store.identify("wmd_guess"), None);
        assert_eq!(store.identify(&token[..token.len() - 1]), None);
        assert!(store.revoke(&phone.id).unwrap());
        assert_eq!(store.identify(&token), None);
        assert!(!store.exists(&phone.id));
        assert!(!store.revoke(&phone.id).unwrap());
    }

    #[test]
    fn keeps_only_a_hash_on_disk_and_reads_it_back() {
        let (_dir, path) = scratch("disk");
        let store = DeviceStore::open(path.clone()).unwrap();
        let (laptop, token) = store.add("laptop").unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(!text.contains(&token), "the token itself is never written");
        assert!(text.contains(&hash(&token)));
        let reopened = DeviceStore::open(path.clone()).unwrap();
        assert_eq!(reopened.identify(&token), Some(laptop.id));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }

    #[test]
    fn a_damaged_file_is_an_error_not_an_empty_list() {
        let (_dir, path) = scratch("damaged");
        std::fs::write(&path, b"[{ half").unwrap();
        assert!(DeviceStore::open(path.clone())
            .err()
            .unwrap()
            .contains("damaged"));
        assert_eq!(std::fs::read(&path).unwrap(), b"[{ half", "left as it was");
    }

    #[test]
    fn refuses_bad_names_and_too_many_devices() {
        let store = DeviceStore::in_memory();
        for bad in ["", "   ", "line\nbreak", &"x".repeat(MAX_NAME_CHARS + 1)] {
            assert!(store.add(bad).is_err(), "{bad:?}");
        }
        for n in 0..MAX_DEVICES {
            store.add(&format!("d{n}")).unwrap();
        }
        assert!(store.add("one more").unwrap_err().contains("revoke one"));
        assert!(store.list().iter().all(|d| !d.id.is_empty()));
    }

    #[test]
    fn the_listing_never_carries_a_token_or_hash() {
        let store = DeviceStore::in_memory();
        let (_, token) = store.add("tablet").unwrap();
        let listed = serde_json::to_string(&store.list()).unwrap();
        assert!(!listed.contains(&token));
        assert!(!listed.contains(&hash(&token)));
        assert!(!listed.contains("sha256"));
    }
}
