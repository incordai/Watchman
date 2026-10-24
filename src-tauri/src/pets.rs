//! Optional pets from the pet gallery: a repository apart from Watchman, of
//! third-party pets each owner chooses to download (`pet-gallery.json` holds
//! where it is). Watchman ships only its own pet, Kai; a downloaded pet lives
//! in this machine's app data, `pets/<id>/`, and nowhere else.
//!
//! Only the gallery's own catalog decides what is fetched: the window names a
//! pet by id, and its sheet's address, size and SHA-256 come from the catalog,
//! so nothing the window sends can make Watchman fetch another address. A
//! sheet that does not match its size and hash is thrown away.
//!
//! Called from the window: `pet_gallery`, `pet_install`, `pets_installed` and
//! `pet_remove` (`src/features/terminal/arcade/petGallery.ts`, shown by
//! `src/features/settings/ui/PetPicker.tsx`). The sheets are read back through
//! the asset protocol (`$APPDATA/pets/*/spritesheet.webp` in tauri.conf.json:
//! the sheet alone, not `pet.json` or a `.part` file; 2026-10-24).

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

const SETTINGS: &str = include_str!("../pet-gallery.json");

#[derive(Debug, Deserialize)]
struct Settings {
    base: String,
    catalog: String,
    user_agent: String,
    timeout_secs: u64,
}

fn settings() -> &'static Settings {
    static LOADED: OnceLock<Settings> = OnceLock::new();
    LOADED.get_or_init(|| serde_json::from_str(SETTINGS).expect("pet-gallery.json is valid"))
}

/// One pet the gallery offers, as its `catalog.json` lists it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryPet {
    pub id: String,
    pub display_name: String,
    pub description: String,
    /// The sheet's path in the gallery, `pets/<id>/spritesheet.webp`.
    pub sheet: String,
    pub sha256: String,
    pub bytes: u64,
}

#[derive(Debug, Deserialize)]
struct Catalog {
    pets: Vec<GalleryPet>,
}

/// A pet downloaded to this machine.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledPet {
    pub id: String,
    pub display_name: String,
    pub description: String,
    /// The sheet on disk, for the window's asset URL.
    #[serde(default)]
    pub sheet_path: String,
}

/// An id is lowercase letters, digits and dashes: it names a folder, so it
/// can never climb out of `pets/`.
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// The catalog's entries Watchman will offer: a valid id, its sheet where the
/// gallery's layout puts it, and a hash that is one.
fn offered(catalog: Catalog) -> Vec<GalleryPet> {
    catalog
        .pets
        .into_iter()
        .filter(|pet| {
            valid_id(&pet.id)
                && pet.sheet == format!("pets/{}/spritesheet.webp", pet.id)
                && pet.sha256.len() == 64
                && pet.sha256.bytes().all(|b| b.is_ascii_hexdigit())
                && pet.bytes > 0
        })
        .collect()
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new().timeout(Duration::from_secs(settings().timeout_secs)).build()
}

fn url(path: &str) -> String {
    format!("{}/{}", settings().base.trim_end_matches('/'), path.trim_start_matches('/'))
}

fn fetch_catalog() -> Result<Vec<GalleryPet>, String> {
    let text = agent()
        .get(&url(&settings().catalog))
        .set("User-Agent", &settings().user_agent)
        .call()
        .map_err(|error| format!("the pet gallery could not be reached: {error}"))?
        .into_string()
        .map_err(|error| format!("the pet gallery's list was unreadable: {error}"))?;
    let catalog: Catalog =
        serde_json::from_str(&text).map_err(|error| format!("the pet gallery's list is not valid: {error}"))?;
    Ok(offered(catalog))
}

/// `bytes` is the sheet's size and `sha256` its hash, as the catalog says.
fn verified(sheet: &[u8], pet: &GalleryPet) -> Result<(), String> {
    if sheet.len() as u64 != pet.bytes {
        return Err(format!("{}'s download was {} bytes, not the {} the gallery lists", pet.display_name, sheet.len(), pet.bytes));
    }
    let hash = format!("{:x}", Sha256::digest(sheet));
    if !hash.eq_ignore_ascii_case(&pet.sha256) {
        return Err(format!("{}'s download does not match the gallery's hash", pet.display_name));
    }
    Ok(())
}

fn pets_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|error| error.to_string())?.join("pets"))
}

/// Writes `bytes` to `path` through a temporary file, so a half-written file
/// is never read as installed.
fn write_whole(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let partial = path.with_extension("part");
    std::fs::write(&partial, bytes).map_err(|error| error.to_string())?;
    std::fs::rename(&partial, path).map_err(|error| error.to_string())
}

fn installed_in(dir: &Path) -> Vec<InstalledPet> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut pets: Vec<InstalledPet> = entries
        .flatten()
        .filter_map(|entry| {
            let id = entry.file_name().to_string_lossy().into_owned();
            if !valid_id(&id) {
                return None;
            }
            let sheet = entry.path().join("spritesheet.webp");
            let meta: InstalledPet = serde_json::from_slice(&std::fs::read(entry.path().join("pet.json")).ok()?).ok()?;
            (meta.id == id && sheet.is_file()).then(|| InstalledPet { sheet_path: sheet.to_string_lossy().into_owned(), ..meta })
        })
        .collect();
    pets.sort_by(|a, b| a.display_name.to_lowercase().cmp(&b.display_name.to_lowercase()));
    pets
}

/// The pets the gallery offers.
#[tauri::command(async)]
pub fn pet_gallery() -> Result<Vec<GalleryPet>, String> {
    fetch_catalog()
}

/// Downloads the gallery's pet `id` to this machine, checked against the catalog.
#[tauri::command(async)]
pub fn pet_install(app: AppHandle, id: String) -> Result<InstalledPet, String> {
    if !valid_id(&id) {
        return Err("there is no such pet".into());
    }
    let pet = fetch_catalog()?
        .into_iter()
        .find(|pet| pet.id == id)
        .ok_or_else(|| "the pet gallery no longer offers that pet".to_string())?;
    let mut sheet = Vec::new();
    agent()
        .get(&url(&pet.sheet))
        .set("User-Agent", &settings().user_agent)
        .call()
        .map_err(|error| format!("{} could not be downloaded: {error}", pet.display_name))?
        .into_reader()
        // One byte more than listed, so an oversized file is caught, not truncated.
        .take(pet.bytes + 1)
        .read_to_end(&mut sheet)
        .map_err(|error| format!("{} could not be downloaded: {error}", pet.display_name))?;
    verified(&sheet, &pet)?;

    let dir = pets_dir(&app)?.join(&pet.id);
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let sheet_path = dir.join("spritesheet.webp");
    write_whole(&sheet_path, &sheet)?;
    let installed = InstalledPet {
        id: pet.id.clone(),
        display_name: pet.display_name.clone(),
        description: pet.description.clone(),
        sheet_path: String::new(),
    };
    let meta = serde_json::to_vec_pretty(&installed).map_err(|error| error.to_string())?;
    write_whole(&dir.join("pet.json"), &meta)?;
    Ok(InstalledPet { sheet_path: sheet_path.to_string_lossy().into_owned(), ..installed })
}

/// The pets downloaded to this machine.
#[tauri::command(async)]
pub fn pets_installed(app: AppHandle) -> Result<Vec<InstalledPet>, String> {
    Ok(installed_in(&pets_dir(&app)?))
}

/// Deletes a downloaded pet from this machine.
#[tauri::command(async)]
pub fn pet_remove(app: AppHandle, id: String) -> Result<(), String> {
    if !valid_id(&id) {
        return Err("there is no such pet".into());
    }
    let dir = pets_dir(&app)?.join(&id);
    if dir.is_dir() {
        std::fs::remove_dir_all(&dir).map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_dir::TestDir;

    fn pet(id: &str, sheet: &[u8]) -> GalleryPet {
        GalleryPet {
            id: id.into(),
            display_name: id.to_uppercase(),
            description: "a pet".into(),
            sheet: format!("pets/{id}/spritesheet.webp"),
            sha256: format!("{:x}", Sha256::digest(sheet)),
            bytes: sheet.len() as u64,
        }
    }

    #[test]
    fn only_well_formed_gallery_entries_are_offered() {
        let good = pet("usagi", b"sheet");
        let mut elsewhere = pet("away", b"sheet");
        elsewhere.sheet = "../../secrets/sheet.webp".into();
        let mut climbing = pet("x", b"sheet");
        climbing.id = "../x".into();
        climbing.sheet = "pets/../x/spritesheet.webp".into();
        let mut no_hash = pet("nohash", b"sheet");
        no_hash.sha256 = "zz".into();
        let offered = offered(Catalog { pets: vec![good.clone(), elsewhere, climbing, no_hash] });
        assert_eq!(offered, vec![good]);
    }

    #[test]
    fn a_download_must_match_the_catalog_exactly() {
        let listed = pet("trump", b"the sheet");
        assert!(verified(b"the sheet", &listed).is_ok());
        assert!(verified(b"the sheet!", &listed).unwrap_err().contains("bytes"), "a longer file");
        assert!(verified(b"THE SHEET", &listed).unwrap_err().contains("hash"), "same size, other bytes");
    }

    #[test]
    fn installed_pets_are_read_back_and_a_broken_one_is_skipped() {
        let dir = TestDir::new("pets");
        let write = |id: &str, meta: &str, sheet: bool| {
            let folder = dir.join(id);
            std::fs::create_dir_all(&folder).unwrap();
            std::fs::write(folder.join("pet.json"), meta).unwrap();
            if sheet {
                std::fs::write(folder.join("spritesheet.webp"), b"webp").unwrap();
            }
        };
        write("usagi", r#"{"id":"usagi","displayName":"Usagi","description":"a bunny"}"#, true);
        write("doro", r#"{"id":"doro","displayName":"Doro","description":"a chibi"}"#, true);
        write("nosheet", r#"{"id":"nosheet","displayName":"No sheet","description":""}"#, false);
        write("renamed", r#"{"id":"other","displayName":"Other","description":""}"#, true);
        write("Bad Id", r#"{"id":"Bad Id","displayName":"Bad","description":""}"#, true);
        let pets = installed_in(&dir);
        let ids: Vec<&str> = pets.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, ["doro", "usagi"]);
        assert!(pets[1].sheet_path.ends_with("spritesheet.webp"));
    }

    /// Against the published gallery (network, so run on purpose:
    /// `cargo test --lib pets:: -- --ignored`): its catalog offers pets, and
    /// the smallest downloads and matches its size and hash.
    #[test]
    #[ignore]
    fn the_live_gallery_serves_verified_pets() {
        let pets = fetch_catalog().expect("the gallery answers");
        assert!(!pets.is_empty(), "the gallery offers pets");
        let pet = pets.iter().min_by_key(|pet| pet.bytes).unwrap();
        let mut sheet = Vec::new();
        agent()
            .get(&url(&pet.sheet))
            .call()
            .unwrap()
            .into_reader()
            .take(pet.bytes + 1)
            .read_to_end(&mut sheet)
            .unwrap();
        verified(&sheet, pet).expect("the download matches the catalog");
    }

    #[test]
    fn the_gallery_settings_are_valid() {
        let s = settings();
        assert!(s.base.starts_with("https://"));
        assert!(s.timeout_secs > 0);
    }
}
