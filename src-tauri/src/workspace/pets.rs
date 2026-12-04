// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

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
//!
//! Fetched and checked through `downloads.rs`, as voice mode's characters
//! are (`voice_characters.rs`).

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::downloads::{self, write_whole, GallerySettings};

const SETTINGS: &str = include_str!("../../pet-gallery.json");

fn settings() -> &'static GallerySettings {
    static LOADED: OnceLock<GallerySettings> = OnceLock::new();
    LOADED.get_or_init(|| GallerySettings::parse(SETTINGS, "pet-gallery.json"))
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
    /// The sheet's hash as downloaded: a gallery whose sheet's hash is now another has a new
    /// picture for it (`pets_update`). Empty in a `pet.json` from before 2026-11-11: the sheet
    /// on disk is hashed instead.
    #[serde(default)]
    pub sha256: String,
}

/// An id is lowercase letters, digits and dashes: it names a folder, so it
/// can never climb out of `pets/`.
fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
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
                && downloads::is_sha256(&pet.sha256)
                && pet.bytes > 0
        })
        .collect()
}

fn fetch_catalog() -> Result<Vec<GalleryPet>, String> {
    Ok(offered(
        settings().fetch_catalog::<Catalog>("the pet gallery")?,
    ))
}

/// `bytes` is the sheet's size and `sha256` its hash, as the catalog says.
fn verified(sheet: &[u8], pet: &GalleryPet) -> Result<(), String> {
    downloads::check(
        sheet,
        pet.bytes,
        &pet.sha256,
        &pet.display_name,
        "the gallery",
    )
}

fn pets_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("pets"))
}

fn installed_in(dir: &Path) -> Vec<InstalledPet> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut pets: Vec<InstalledPet> = entries
        .flatten()
        .filter_map(|entry| {
            let id = entry.file_name().to_string_lossy().into_owned();
            if !valid_id(&id) {
                return None;
            }
            let sheet = entry.path().join("spritesheet.webp");
            let meta: InstalledPet =
                serde_json::from_slice(&std::fs::read(entry.path().join("pet.json")).ok()?).ok()?;
            (meta.id == id && sheet.is_file()).then(|| InstalledPet {
                sheet_path: sheet.to_string_lossy().into_owned(),
                ..meta
            })
        })
        .collect();
    pets.sort_by_key(|a| a.display_name.to_lowercase());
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
    install(&pets_dir(&app)?, &pet)
}

/// Fetches `pet`'s sheet, checks it against the catalog, and writes it with its `pet.json`
/// into `pets/<id>/`. Called by `pet_install` and `pets_update`.
fn install(pets: &Path, pet: &GalleryPet) -> Result<InstalledPet, String> {
    let sheet = settings().fetch_file(&pet.sheet, pet.bytes, &pet.display_name)?;
    verified(&sheet, pet)?;
    write_installed(pets, pet, &sheet)
}

/// Writes a checked sheet and its `pet.json` (with the sheet's hash) into `pets/<id>/`.
fn write_installed(pets: &Path, pet: &GalleryPet, sheet: &[u8]) -> Result<InstalledPet, String> {
    let dir = pets.join(&pet.id);
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let sheet_path = dir.join("spritesheet.webp");
    write_whole(&sheet_path, sheet)?;
    let installed = InstalledPet {
        id: pet.id.clone(),
        display_name: pet.display_name.clone(),
        description: pet.description.clone(),
        sheet_path: String::new(),
        sha256: pet.sha256.clone(),
    };
    let meta = serde_json::to_vec_pretty(&installed).map_err(|error| error.to_string())?;
    write_whole(&dir.join("pet.json"), &meta)?;
    Ok(InstalledPet {
        sheet_path: sheet_path.to_string_lossy().into_owned(),
        ..installed
    })
}

/// The downloaded pets whose picture the gallery has changed since (the owner, 2026-11-11:
/// "I changed the pets Dario, Sundar and Mark on GitHub, update those too"): the catalog's
/// hash for the pet is not the one it was downloaded with (or, for a `pet.json` from before
/// the hash was kept, not the sheet's on disk).
fn outdated(installed: &[InstalledPet], catalog: &[GalleryPet]) -> Vec<GalleryPet> {
    installed
        .iter()
        .filter_map(|have| {
            let offered = catalog.iter().find(|pet| pet.id == have.id)?;
            let had = if have.sha256.is_empty() {
                downloads::sha256_hex(&std::fs::read(&have.sheet_path).ok()?)
            } else {
                have.sha256.clone()
            };
            (!had.eq_ignore_ascii_case(&offered.sha256)).then(|| offered.clone())
        })
        .collect()
}

/// Brings every downloaded pet whose picture the gallery has changed up to date, each checked
/// against the catalog as a first download is; answers the names of the pets updated. A pet
/// that fails keeps its old picture and the next start tries again. Called once a run by the
/// window (`petGallery.ts` `updateDownloadedPets`, from `usePet.ts`).
#[tauri::command(async)]
pub fn pets_update(app: AppHandle) -> Result<Vec<String>, String> {
    let dir = pets_dir(&app)?;
    let installed = installed_in(&dir);
    if installed.is_empty() {
        return Ok(Vec::new());
    }
    let mut updated = Vec::new();
    for pet in outdated(&installed, &fetch_catalog()?) {
        match install(&dir, &pet) {
            Ok(_) => updated.push(pet.display_name),
            Err(error) => eprintln!("[pets] {} kept its old picture: {error}", pet.display_name),
        }
    }
    Ok(updated)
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
            sha256: downloads::sha256_hex(sheet),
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
        let offered = offered(Catalog {
            pets: vec![good.clone(), elsewhere, climbing, no_hash],
        });
        assert_eq!(offered, vec![good]);
    }

    #[test]
    fn a_download_must_match_the_catalog_exactly() {
        let listed = pet("trump", b"the sheet");
        assert!(verified(b"the sheet", &listed).is_ok());
        assert!(
            verified(b"the sheet!", &listed)
                .unwrap_err()
                .contains("bytes"),
            "a longer file"
        );
        assert!(
            verified(b"THE SHEET", &listed)
                .unwrap_err()
                .contains("hash"),
            "same size, other bytes"
        );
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
        write(
            "usagi",
            r#"{"id":"usagi","displayName":"Usagi","description":"a bunny"}"#,
            true,
        );
        write(
            "doro",
            r#"{"id":"doro","displayName":"Doro","description":"a chibi"}"#,
            true,
        );
        write(
            "nosheet",
            r#"{"id":"nosheet","displayName":"No sheet","description":""}"#,
            false,
        );
        write(
            "renamed",
            r#"{"id":"other","displayName":"Other","description":""}"#,
            true,
        );
        write(
            "Bad Id",
            r#"{"id":"Bad Id","displayName":"Bad","description":""}"#,
            true,
        );
        let pets = installed_in(&dir);
        let ids: Vec<&str> = pets.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, ["doro", "usagi"]);
        assert!(pets[1].sheet_path.ends_with("spritesheet.webp"));
    }

    /// A PICTURE CHANGED IN THE GALLERY IS FOUND: by the hash kept at download, or, in a
    /// `pet.json` from before the hash was kept, by hashing the sheet on disk; an unchanged pet,
    /// and one the gallery no longer offers, are left alone.
    #[test]
    fn a_downloaded_pet_whose_gallery_picture_changed_is_outdated() {
        let dir = TestDir::new("pets-outdated");
        let old = pet("dario", b"old sheet");
        let new = pet("dario", b"new sheet");
        let same = pet("doro", b"doro sheet");
        write_installed(&dir, &old, b"old sheet").unwrap();
        write_installed(&dir, &same, b"doro sheet").unwrap();
        let installed = installed_in(&dir);
        assert_eq!(
            outdated(&installed, &[new.clone(), same.clone()]),
            vec![new.clone()]
        );
        assert!(
            outdated(&installed, std::slice::from_ref(&same)).is_empty(),
            "no longer offered: left alone"
        );
        // A pet.json with no hash (downloaded before it was kept): the sheet on disk decides.
        std::fs::write(
            dir.join("dario").join("pet.json"),
            r#"{"id":"dario","displayName":"Dario","description":""}"#,
        )
        .unwrap();
        let installed = installed_in(&dir);
        assert!(installed
            .iter()
            .any(|p| p.id == "dario" && p.sha256.is_empty()));
        assert_eq!(outdated(&installed, std::slice::from_ref(&new)), vec![new]);
        assert!(
            outdated(&installed, &[old]).is_empty(),
            "the sheet on disk is the catalog's"
        );
    }

    /// Against the published gallery (network, so run on purpose:
    /// `cargo test --lib pets:: -- --ignored`): its catalog offers pets, and
    /// the smallest downloads and matches its size and hash.
    #[test]
    #[ignore = "live: downloads from the published gallery"]
    fn the_live_gallery_serves_verified_pets() {
        let pets = fetch_catalog().expect("the gallery answers");
        assert!(!pets.is_empty(), "the gallery offers pets");
        let pet = pets.iter().min_by_key(|pet| pet.bytes).unwrap();
        let sheet = settings()
            .fetch_file(&pet.sheet, pet.bytes, &pet.display_name)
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
