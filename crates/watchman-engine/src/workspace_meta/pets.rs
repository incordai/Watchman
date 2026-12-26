//! Optional pets from the GitHub Pet Gallery (`src-tauri/src/workspace/pets.rs` 1:1 port).
//!
//! Fetches `catalog.json` from `https://raw.githubusercontent.com/incordai/watchman-pets/main`,
//! strictly validates every pet id, path (`pets/<id>/spritesheet.webp`), byte size, and SHA-256
//! digest, and stores downloaded sheets in local app data (`pets/<id>/spritesheet.webp` + `pet.json`).
//! Watchman ships built-in **Ravi**; all other pets come on-demand from the GitHub gallery.

#![deny(unsafe_code)]

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::providers::sha256_hex;

pub const PET_GALLERY_BASE: &str = "https://raw.githubusercontent.com/incordai/watchman-pets/main";
pub const PET_GALLERY_CATALOG: &str = "catalog.json";
pub const PET_GALLERY_REPO_URL: &str = "https://github.com/incordai/watchman-pets";
const PET_GALLERY_USER_AGENT: &str = "Watchman";
const PET_GALLERY_TIMEOUT_SECS: u64 = 60;

/// Exact spritesheet layout shared by built-in Ravi and every GitHub gallery pet (`spritePet.ts`).
pub const PET_ATLAS_COLS: usize = 8;
pub const PET_ATLAS_ROWS: usize = 9;
pub const PET_FRAME_W: f32 = 192.0;
pub const PET_FRAME_H: f32 = 208.0;

/// Exact base height at scale 1 shared by ComposerRunner and floating BarPet (`composerRunner.ts`).
pub const PET_BASE_PX: f32 = 43.0;
/// Floating MiniBar pet jump peak as a fraction of its display height (`BarPet.tsx::JUMP_SHARE`).
pub const PET_BAR_JUMP_SHARE: f32 = 0.45;
/// Room reserved above a MiniBar pet for a status/attention speech bubble (`BarPet.tsx::BUBBLE_PX`).
pub const PET_BAR_BUBBLE_PX: f32 = 18.0;

#[derive(Clone, Copy, Debug)]
pub struct PetSizeSpec {
    pub id: &'static str,
    pub label: &'static str,
    pub scale: f32,
}

/// Exact `PET_SIZES` from `src/features/terminal/arcade/pets.ts` (Extra large is default).
pub const PET_SIZES: [PetSizeSpec; 3] = [
    PetSizeSpec { id: "normal", label: "Normal", scale: 1.56 },
    PetSizeSpec { id: "large", label: "Large", scale: 1.98 },
    PetSizeSpec { id: "extra-large", label: "Extra large", scale: 2.4 },
];

/// Returns the scale multiplier for `size_id`, defaulting to Extra large (`2.4`) just like `pets.ts::loadPetSize`.
pub fn pet_size_scale(size_id: &str) -> f32 {
    PET_SIZES
        .iter()
        .find(|s| s.id == size_id)
        .map(|s| s.scale)
        .unwrap_or(PET_SIZES[2].scale)
}

/// Exact `petPx(base)` from `pets.ts`: `Math.round(base * scale)`.
/// At `PET_BASE_PX = 43.0`: Normal = 67 px, Large = 85 px, Extra large = 103 px.
pub fn pet_px(base: f32, size_id: &str) -> f32 {
    (base * pet_size_scale(size_id)).round()
}

/// Exact `kaiWidth(height)` from `spritePet.ts`: display width preserving the 192 × 208 frame aspect ratio.
pub fn pet_width(height: f32) -> f32 {
    ((height * PET_FRAME_W) / PET_FRAME_H).round()
}

/// Exact `RUNNER_FOOT` / `BarPet.foot`: feet sit 10 of the 208 px frame above the bottom edge.
pub fn pet_foot_px(height: f32) -> f32 {
    ((10.0 * height) / PET_FRAME_H).round()
}

pub const BUILTIN_PET_ID: &str = "ravi";
pub const BUILTIN_PET_NAME: &str = "Ravi";
pub const BUILTIN_PET_DESC: &str =
    "Watchman's martial-arts hero and developer at Incord AI Ravikash.";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryPet {
    pub id: String,
    pub display_name: String,
    pub description: String,
    pub sheet: String,
    pub sha256: String,
    pub bytes: u64,
}

#[derive(Debug, Deserialize)]
struct GalleryCatalog {
    pets: Vec<GalleryPet>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledPet {
    pub id: String,
    pub display_name: String,
    pub description: String,
    #[serde(default)]
    pub sheet_path: String,
    #[serde(default)]
    pub sha256: String,
}

pub fn valid_pet_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn is_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn filter_offered(catalog: GalleryCatalog) -> Vec<GalleryPet> {
    catalog
        .pets
        .into_iter()
        .filter(|pet| {
            valid_pet_id(&pet.id)
                && pet.sheet == format!("pets/{}/spritesheet.webp", pet.id)
                && is_sha256_hex(&pet.sha256)
                && pet.bytes > 0
        })
        .collect()
}

fn verify_sheet(sheet: &[u8], pet: &GalleryPet) -> Result<(), String> {
    if sheet.len() as u64 != pet.bytes {
        return Err(format!(
            "{} from the gallery was {} bytes, expected {} bytes.",
            pet.display_name,
            sheet.len(),
            pet.bytes
        ));
    }
    let got = sha256_hex(sheet);
    if !got.eq_ignore_ascii_case(&pet.sha256) {
        return Err(format!(
            "{} from the gallery failed SHA-256 hash verification.",
            pet.display_name
        ));
    }
    Ok(())
}

fn pets_data_dir() -> Result<PathBuf, String> {
    let base = std::env::var_os("LOCALAPPDATA")
        .or_else(|| std::env::var_os("APPDATA"))
        .or_else(|| std::env::var_os("XDG_DATA_HOME"))
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME")
                .or_else(|| std::env::var_os("USERPROFILE"))
                .map(|h| PathBuf::from(h).join(".local").join("share"))
        })
        .ok_or_else(|| "Could not resolve Watchman local app data directory.".to_string())?;
    Ok(base.join("Watchman").join("pets"))
}

fn gallery_agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(PET_GALLERY_TIMEOUT_SECS)))
        .http_status_as_error(false)
        .build()
        .into()
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("part");
    fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    if path.exists() {
        let _ = fs::remove_file(path);
    }
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })
}

fn installed_in_dir(dir: &Path) -> Vec<InstalledPet> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut pets: Vec<InstalledPet> = entries
        .flatten()
        .filter_map(|entry| {
            let id = entry.file_name().to_string_lossy().into_owned();
            if !valid_pet_id(&id) {
                return None;
            }
            let sheet = entry.path().join("spritesheet.webp");
            let meta_bytes = fs::read(entry.path().join("pet.json")).ok()?;
            let meta: InstalledPet = serde_json::from_slice(&meta_bytes).ok()?;
            (meta.id == id && sheet.is_file()).then(|| InstalledPet {
                sheet_path: sheet.to_string_lossy().into_owned(),
                ..meta
            })
        })
        .collect();
    pets.sort_by_key(|a| a.display_name.to_lowercase());
    pets
}

fn write_installed_in(dir: &Path, pet: &GalleryPet, sheet: &[u8]) -> Result<InstalledPet, String> {
    let pet_dir = dir.join(&pet.id);
    fs::create_dir_all(&pet_dir).map_err(|e| e.to_string())?;
    let sheet_path = pet_dir.join("spritesheet.webp");
    write_atomic(&sheet_path, sheet)?;
    let installed = InstalledPet {
        id: pet.id.clone(),
        display_name: pet.display_name.clone(),
        description: pet.description.clone(),
        sheet_path: String::new(),
        sha256: pet.sha256.clone(),
    };
    let meta = serde_json::to_vec_pretty(&installed).map_err(|e| e.to_string())?;
    write_atomic(&pet_dir.join("pet.json"), &meta)?;
    Ok(InstalledPet {
        sheet_path: sheet_path.to_string_lossy().into_owned(),
        ..installed
    })
}

/// Live HTTPS fetch of the GitHub Pet Gallery `catalog.json`.
pub fn fetch_pet_gallery() -> Result<Vec<GalleryPet>, String> {
    let url = format!("{PET_GALLERY_BASE}/{PET_GALLERY_CATALOG}");
    let agent = gallery_agent();
    let mut resp = agent
        .get(&url)
        .header("User-Agent", PET_GALLERY_USER_AGENT)
        .call()
        .map_err(|e| format!("Could not reach the GitHub pet gallery: {e}"))?;
    let status = resp.status().as_u16();
    if status >= 400 {
        return Err(format!("GitHub pet gallery answered HTTP {status}."));
    }
    let catalog: GalleryCatalog = resp
        .body_mut()
        .read_json()
        .map_err(|e| format!("Invalid pet gallery catalog JSON: {e}"))?;
    Ok(filter_offered(catalog))
}

fn fetch_gallery_sheet(pet: &GalleryPet) -> Result<Vec<u8>, String> {
    let url = format!("{PET_GALLERY_BASE}/{}", pet.sheet);
    let agent = gallery_agent();
    let mut resp = agent
        .get(&url)
        .header("User-Agent", PET_GALLERY_USER_AGENT)
        .call()
        .map_err(|e| format!("Could not download {}: {e}", pet.display_name))?;
    let status = resp.status().as_u16();
    if status >= 400 {
        return Err(format!("Download for {} answered HTTP {status}.", pet.display_name));
    }
    let bytes = resp
        .body_mut()
        .with_config()
        .limit(pet.bytes.saturating_add(1024).max(32 * 1024 * 1024))
        .read_to_vec()
        .map_err(|e| format!("Failed reading {} spritesheet: {e}", pet.display_name))?;
    verify_sheet(&bytes, pet)?;
    Ok(bytes)
}

/// Lists all GitHub gallery pets installed on this machine.
pub fn list_installed_pets() -> Vec<InstalledPet> {
    pets_data_dir()
        .map(|d| installed_in_dir(&d))
        .unwrap_or_default()
}

/// Downloads a pet from the GitHub Pet Gallery, verifies its byte length & SHA-256, and installs it.
pub fn install_gallery_pet(id: &str) -> Result<InstalledPet, String> {
    if !valid_pet_id(id) {
        return Err("Invalid pet id.".into());
    }
    let pet = fetch_pet_gallery()?
        .into_iter()
        .find(|p| p.id == id)
        .ok_or_else(|| "The GitHub pet gallery no longer offers that pet.".to_string())?;
    let sheet = fetch_gallery_sheet(&pet)?;
    let dir = pets_data_dir()?;
    write_installed_in(&dir, &pet, &sheet)
}

/// Checks installed GitHub pets against `catalog.json` and updates any whose SHA-256 changed.
pub fn update_installed_pets() -> Result<Vec<String>, String> {
    let dir = pets_data_dir()?;
    let installed = installed_in_dir(&dir);
    if installed.is_empty() {
        return Ok(Vec::new());
    }
    let catalog = fetch_pet_gallery()?;
    let mut updated = Vec::new();
    for have in &installed {
        let Some(offered) = catalog.iter().find(|p| p.id == have.id) else {
            continue;
        };
        let had = if have.sha256.is_empty() {
            fs::read(&have.sheet_path)
                .map(|b| sha256_hex(&b))
                .unwrap_or_default()
        } else {
            have.sha256.clone()
        };
        if !had.eq_ignore_ascii_case(&offered.sha256)
            && let Ok(sheet) = fetch_gallery_sheet(offered)
            && write_installed_in(&dir, offered, &sheet).is_ok()
        {
            updated.push(offered.display_name.clone());
        }
    }
    Ok(updated)
}

/// Removes an installed GitHub gallery pet from this machine.
pub fn remove_installed_pet(id: &str) -> Result<(), String> {
    if !valid_pet_id(id) {
        return Err("Invalid pet id.".into());
    }
    let dir = pets_data_dir()?.join(id);
    if dir.is_dir() {
        fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk(id: &str, data: &[u8]) -> GalleryPet {
        GalleryPet {
            id: id.into(),
            display_name: id.to_uppercase(),
            description: "test pet".into(),
            sheet: format!("pets/{id}/spritesheet.webp"),
            sha256: sha256_hex(data),
            bytes: data.len() as u64,
        }
    }

    #[test]
    fn filters_unsafe_gallery_entries_and_verifies_sha256_and_bytes() {
        let good = mk("usagi", b"webp-data");
        let mut bad_path = mk("away", b"webp-data");
        bad_path.sheet = "../../secrets/sheet.webp".into();
        let mut bad_id = mk("x", b"webp-data");
        bad_id.id = "../x".into();
        let mut bad_hash = mk("nohash", b"webp-data");
        bad_hash.sha256 = "zz".into();

        let offered = filter_offered(GalleryCatalog {
            pets: vec![good.clone(), bad_path, bad_id, bad_hash],
        });
        assert_eq!(offered, vec![good.clone()]);
        assert!(verify_sheet(b"webp-data", &good).is_ok());
        assert!(verify_sheet(b"webp-data!", &good).is_err());
        assert!(verify_sheet(b"WEBP-DATA", &good).is_err());
    }

    #[test]
    fn pet_size_matches_old_watchman_pets_test_ts() {
        // Exact assertions from `src/features/terminal/arcade/pets.test.ts`:
        // expect(petPx(43)).toBe(103) / 67 / 85
        assert_eq!(pet_px(PET_BASE_PX, "normal"), 67.0);
        assert_eq!(pet_px(PET_BASE_PX, "large"), 85.0);
        assert_eq!(pet_px(PET_BASE_PX, "extra-large"), 103.0);
        assert_eq!(pet_px(PET_BASE_PX, ""), 103.0);
        assert_eq!(pet_width(103.0), 95.0);
        assert_eq!(pet_foot_px(103.0), 5.0);
    }
}
