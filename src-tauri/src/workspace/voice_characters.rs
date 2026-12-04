// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The VRoid characters Settings › Voice offers as one-click downloads, beside
//! the one Watchman ships (Kira, `resources/voice/`): a gallery repository apart
//! from Watchman, as the pets are (`pets.rs`), whose `catalog.json` lists
//! each character's name, author, licence URL, credit, and its file's size and
//! SHA-256. Where it is lives in `character-gallery.json`; the catalog and its
//! README are built by `scripts/voice-characters.mjs`, which admits only
//! characters whose own licence allows corporate commercial use and
//! redistribution. The window names a character by id, so nothing it sends
//! can make Watchman fetch another address or keep another file.
//!
//! A download is saved in this machine's app data, `voice-characters/`, first
//! as a `.part`, and checked before it is used: a file whose size or hash does
//! not match the catalog is deleted and the error says so. Beside it goes its
//! catalog entry (`<id>.json`), so listing the downloaded characters checks
//! each file again, offline too: a file changed on disk is deleted and
//! reported, never shown. Fetched and checked through `downloads.rs`, with
//! the pets' gallery code.
//!
//! Called from the window: `voice_characters`, `voice_character_install` and
//! `voice_character_remove` (`src/features/voice/model/characterDownloads.ts`,
//! shown by `src/features/voice/ui/VoiceCharacterDownloads.tsx`). A downloaded
//! character is then read like any other .vrm, by `read_binary_file` (fs.rs).

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::downloads::{self, write_whole, GallerySettings};

const SETTINGS: &str = include_str!("../../character-gallery.json");
/// What the errors call the gallery.
const GALLERY: &str = "the character gallery";
/// Never offered, whatever a catalog lists (the owner, 2026-10-31): sora-yellow's
/// licence forbids redistribution, and sana's asks for credit with no author.
const NEVER: [&str; 2] = ["sora-yellow", "sana"];

fn settings() -> &'static GallerySettings {
    static LOADED: OnceLock<GallerySettings> = OnceLock::new();
    LOADED.get_or_init(|| GallerySettings::parse(SETTINGS, "character-gallery.json"))
}

/// One character the gallery offers, as its `catalog.json` lists it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Character {
    pub id: String,
    /// What Settings › Voice calls it.
    pub label: String,
    /// The character's own name, from its VRM meta.
    pub name: String,
    /// Its file in the gallery and in `voice-characters/`: `<id>.vrm`.
    pub file: String,
    pub author: String,
    /// The licence, in a sentence.
    pub licence: String,
    pub licence_url: String,
    /// The credit its licence asks to be shown, or none.
    pub credit: Option<String>,
    pub sha256: String,
    pub bytes: u64,
    /// Its picture in the gallery when not `<id>.png` (`voice_character_pictures`); none in a
    /// catalog from before pictures.
    #[serde(default)]
    pub picture: Option<String>,
}

#[derive(Debug, Deserialize)]
struct Catalog {
    characters: Vec<Character>,
}

/// A character offered or downloaded, and where it is on this machine once downloaded.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfferedCharacter {
    #[serde(flatten)]
    pub character: Character,
    /// The downloaded, checked file; none until downloaded.
    pub path: Option<String>,
}

/// The characters offered and downloaded; the downloaded files thrown away
/// because they no longer matched their entry; and why the gallery could not
/// be read, when it could not (the downloaded ones are listed still).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceCharacters {
    pub characters: Vec<OfferedCharacter>,
    pub problems: Vec<String>,
    pub gallery_error: Option<String>,
}

/// An id is lowercase letters, digits and dashes: it names a file, so it can
/// never climb out of `voice-characters/`.
fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// Whether Watchman offers `c`: a valid id, its file named for it, a size and
/// hash that are ones, a licence it can link to, and never one of `NEVER`.
fn well_formed(c: &Character) -> bool {
    valid_id(&c.id)
        && !NEVER.contains(&c.id.as_str())
        && c.file == format!("{}.vrm", c.id)
        && downloads::is_sha256(&c.sha256)
        && c.bytes > 0
        && c.licence_url.starts_with("https://")
}

fn offered(catalog: Catalog) -> Vec<Character> {
    catalog.characters.into_iter().filter(well_formed).collect()
}

/// The largest picture fetched: a gallery picture is a ~50 KB thumbnail.
const PICTURE_MAX_BYTES: u64 = 512 * 1024;
/// The built-in character's id and picture in the gallery (Watchman ships Kira itself; Rin, the one before her,
/// is a gallery download since 2026-11-19).
const BUILT_IN: (&str, &str) = ("kira", "kira.png");

/// The picture of `c` in the gallery: the catalog's `picture` when it names one, else `<id>.png`.
/// A name that is not a plain `.png` file name is refused, so it can never climb out of the gallery.
fn picture_of(c: &Character) -> Option<String> {
    let name = c.picture.clone().unwrap_or_else(|| format!("{}.png", c.id));
    let stem = name.strip_suffix(".png")?;
    valid_id(stem).then_some(name)
}

/// Whether `bytes` are a PNG (its eight-byte signature).
fn is_png(bytes: &[u8]) -> bool {
    bytes.starts_with(b"\x89PNG\r\n\x1a\n")
}

/// The picture of each character the gallery offers, and of the built-in one, as `data:` URLs
/// (the window's image rules allow those, not the gallery's address), by character id (the
/// owner, 2026-11-11: "I added the characters' png on GitHub, show them in the settings, not only
/// the name"). Each is fetched from the gallery, checked to be a PNG of at most
/// `PICTURE_MAX_BYTES`, and kept in `voice-character-pictures/`, which answers when the gallery
/// cannot: offline, or a picture taken down. A character with no picture is left out.
/// Called by the window (`characterDownloads.ts` `characterPictures`).
#[tauri::command(async)]
pub fn voice_character_pictures(
    app: AppHandle,
) -> Result<std::collections::HashMap<String, String>, String> {
    use base64::Engine as _;
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("voice-character-pictures");
    let gallery = settings();
    let mut wanted: Vec<(String, String)> = vec![(BUILT_IN.0.to_string(), BUILT_IN.1.to_string())];
    // The gallery answered: fetch fresh pictures. It did not: read the kept ones only, never a
    // fetch per picture that would each wait out the timeout (the review, 2026-11-11).
    let reachable = match gallery.fetch_catalog::<Catalog>(GALLERY) {
        Ok(catalog) => {
            wanted.extend(
                offered(catalog)
                    .iter()
                    .filter_map(|c| Some((c.id.clone(), picture_of(c)?))),
            );
            true
        }
        Err(_) => false,
    };
    if !reachable {
        // Offline: the pictures kept before.
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if let Some(id) = name
                    .strip_suffix(".png")
                    .filter(|id| valid_id(id) && *id != BUILT_IN.0)
                {
                    wanted.push((id.to_string(), name.clone()));
                }
            }
        }
    }
    let mut pictures = std::collections::HashMap::new();
    for (id, name) in wanted {
        let kept = dir.join(format!("{id}.png"));
        let fresh = reachable
            .then(|| gallery.fetch_file(&name, PICTURE_MAX_BYTES, &name).ok())
            .flatten()
            .filter(|bytes| is_png(bytes) && (bytes.len() as u64) <= PICTURE_MAX_BYTES);
        let bytes = match fresh {
            Some(bytes) => {
                if std::fs::create_dir_all(&dir).is_ok() {
                    let _ = write_whole(&kept, &bytes);
                }
                bytes
            }
            None => match std::fs::read(&kept) {
                Ok(bytes) if is_png(&bytes) => bytes,
                _ => continue,
            },
        };
        pictures.insert(
            id,
            format!(
                "data:image/png;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(&bytes)
            ),
        );
    }
    Ok(pictures)
}

fn characters_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("voice-characters"))
}

/// Saves `body` as `character` in `dir`, checked before it is used: it is
/// written as a `.part`, and only a file of the listed size and hash becomes
/// the character, with its entry beside it; any other is deleted, and the
/// error says why.
fn save_checked(dir: &Path, character: &Character, body: &[u8]) -> Result<PathBuf, String> {
    std::fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    let path = dir.join(&character.file);
    let partial = path.with_extension("part");
    std::fs::write(&partial, body).map_err(|error| error.to_string())?;
    if let Err(problem) = downloads::check(
        body,
        character.bytes,
        &character.sha256,
        &character.label,
        "the gallery",
    ) {
        let _ = std::fs::remove_file(&partial);
        return Err(format!("{problem}; the file was deleted"));
    }
    std::fs::rename(&partial, &path).map_err(|error| error.to_string())?;
    write_entry(dir, character, &path)?;
    Ok(path)
}

/// A downloaded character's entry (`<id>.json` beside its file): its catalog
/// entry, and the size and modified time its file had when its hash was last
/// checked, so listing re-hashes it only when either has changed.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    #[serde(flatten)]
    character: Character,
    #[serde(default)]
    checked: Option<Stamp>,
}

/// A file's size and modified time (ms since the epoch).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
struct Stamp {
    size: u64,
    modified_ms: u128,
}

fn stamp(path: &Path) -> Option<Stamp> {
    let meta = std::fs::metadata(path).ok()?;
    let modified = meta
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?;
    Some(Stamp {
        size: meta.len(),
        modified_ms: modified.as_millis(),
    })
}

/// Writes `character`'s entry, stamped with `file` as it is now (just checked).
fn write_entry(dir: &Path, character: &Character, file: &Path) -> Result<(), String> {
    let entry = Entry {
        character: character.clone(),
        checked: stamp(file),
    };
    let json = serde_json::to_vec_pretty(&entry).map_err(|error| error.to_string())?;
    write_whole(&dir.join(format!("{}.json", character.id)), &json)
}

/// Downloads the gallery's character `id` into `dir`, checked (`save_checked`).
fn install_into(dir: &Path, gallery: &GallerySettings, id: &str) -> Result<PathBuf, String> {
    if !valid_id(id) {
        return Err("there is no such character".into());
    }
    let character = offered(gallery.fetch_catalog::<Catalog>(GALLERY)?)
        .into_iter()
        .find(|c| c.id == id)
        .ok_or_else(|| "the character gallery no longer offers that character".to_string())?;
    let body = gallery.fetch_file(&character.file, character.bytes, &character.label)?;
    save_checked(dir, &character, &body)
}

/// The characters downloaded to `dir`, each checked again against the entry
/// saved beside it; a file that no longer matches is deleted, and reported.
/// A file whose size and modified time are those of its last check is not
/// read again (up to ~120 MB for seven characters, each time Settings opens).
fn installed_in(dir: &Path) -> (Vec<OfferedCharacter>, Vec<String>) {
    let mut problems = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return (Vec::new(), problems);
    };
    let mut found: Vec<OfferedCharacter> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let id = name.strip_suffix(".json")?.to_string();
            let Entry { character, checked } =
                serde_json::from_slice(&std::fs::read(entry.path()).ok()?).ok()?;
            if character.id != id || !well_formed(&character) {
                return None;
            }
            let file = dir.join(&character.file);
            let now = stamp(&file)?;
            if checked == Some(now) && now.size == character.bytes {
                return Some(OfferedCharacter {
                    path: Some(file.to_string_lossy().into_owned()),
                    character,
                });
            }
            let body = std::fs::read(&file).ok()?;
            match downloads::check(
                &body,
                character.bytes,
                &character.sha256,
                &character.label,
                "the gallery",
            ) {
                Ok(()) => {
                    let _ = write_entry(dir, &character, &file);
                    Some(OfferedCharacter {
                        path: Some(file.to_string_lossy().into_owned()),
                        character,
                    })
                }
                Err(problem) => {
                    let _ = std::fs::remove_file(&file);
                    let _ = std::fs::remove_file(entry.path());
                    problems.push(format!("{problem}; the file was deleted"));
                    None
                }
            }
        })
        .collect();
    found.sort_by(|a, b| a.character.id.cmp(&b.character.id));
    (found, problems)
}

/// The gallery's characters (or, when it can't be read, why), with the
/// downloaded ones: each offered one marked with its file when downloaded,
/// then any downloaded one the gallery no longer lists.
fn listed(dir: &Path, gallery: Result<Vec<Character>, String>) -> VoiceCharacters {
    let (mut installed, problems) = installed_in(dir);
    let (offered, gallery_error) = match gallery {
        Ok(offered) => (offered, None),
        Err(error) => (Vec::new(), Some(error)),
    };
    let mut characters: Vec<OfferedCharacter> = offered
        .into_iter()
        .map(|character| {
            let at = installed
                .iter()
                .position(|i| i.character.id == character.id);
            let path = at.and_then(|at| installed.remove(at).path);
            OfferedCharacter { character, path }
        })
        .collect();
    characters.append(&mut installed);
    VoiceCharacters {
        characters,
        problems,
        gallery_error,
    }
}

/// The characters offered, and which are downloaded to this machine.
#[tauri::command(async)]
pub fn voice_characters(app: AppHandle) -> Result<VoiceCharacters, String> {
    let gallery = settings().fetch_catalog::<Catalog>(GALLERY).map(offered);
    Ok(listed(&characters_dir(&app)?, gallery))
}

/// Downloads the gallery's character `id` to this machine, checked against
/// its catalog entry; its path on success.
#[tauri::command(async)]
pub fn voice_character_install(app: AppHandle, id: String) -> Result<String, String> {
    let path = install_into(&characters_dir(&app)?, settings(), &id)?;
    Ok(path.to_string_lossy().into_owned())
}

/// Deletes a downloaded character, and its entry, from this machine.
#[tauri::command(async)]
pub fn voice_character_remove(app: AppHandle, id: String) -> Result<(), String> {
    if !valid_id(&id) {
        return Err("there is no such character".into());
    }
    let dir = characters_dir(&app)?;
    for file in [format!("{id}.vrm"), format!("{id}.json")] {
        let path = dir.join(file);
        if path.is_file() {
            std::fs::remove_file(&path).map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_dir::TestDir;

    fn character(id: &str, body: &[u8]) -> Character {
        Character {
            id: id.into(),
            label: id.to_uppercase(),
            name: id.into(),
            file: format!("{id}.vrm"),
            author: "someone".into(),
            licence: "allowed".into(),
            licence_url: "https://hub.vroid.com/license?x=1".into(),
            credit: None,
            sha256: downloads::sha256_hex(body),
            bytes: body.len() as u64,
            picture: None,
        }
    }

    /// A CHARACTER'S PICTURE (the owner, 2026-11-11): `<id>.png` unless the catalog names
    /// another; a name that is not a plain .png file name is never fetched.
    #[test]
    fn a_picture_is_the_catalogs_or_named_for_the_id_and_never_climbs() {
        let mut c = character("mei", b"x");
        assert_eq!(picture_of(&c).as_deref(), Some("mei.png"));
        c.picture = Some("mie.png".into());
        assert_eq!(picture_of(&c).as_deref(), Some("mie.png"));
        for bad in [
            "../secret.png",
            "pics/mie.png",
            "mie.jpg",
            "Mie.png",
            ".png",
        ] {
            c.picture = Some(bad.into());
            assert_eq!(picture_of(&c), None, "{bad}");
        }
        assert!(is_png(b"\x89PNG\r\n\x1a\nrest"));
        assert!(!is_png(b"<html>not found</html>"));
        // A catalog from before pictures still reads.
        let old: Character = serde_json::from_str(
            r#"{"id":"aoi","label":"Aoi","name":"A","file":"aoi.vrm","author":"x","licence":"y","licenceUrl":"https://z","credit":null,"sha256":"00","bytes":1}"#,
        )
        .unwrap();
        assert_eq!(old.picture, None);
    }

    #[test]
    fn the_gallery_is_the_characters_repository_on_github() {
        let s = settings();
        assert_eq!(
            s.base,
            "https://raw.githubusercontent.com/incordai/watchman-characters/main"
        );
        assert_eq!(s.catalog, "catalog.json");
        assert_eq!(
            s.repository,
            "https://github.com/incordai/watchman-characters"
        );
        assert!(s.timeout_secs > 0);
    }

    #[test]
    fn only_well_formed_entries_are_offered_and_never_sora_yellow_or_sana() {
        let good = character("mei", b"vrm");
        let mut climbing = character("x", b"vrm");
        climbing.id = "../x".into();
        climbing.file = "../x.vrm".into();
        let mut elsewhere = character("away", b"vrm");
        elsewhere.file = "other.vrm".into();
        let mut no_hash = character("nohash", b"vrm");
        no_hash.sha256 = "zz".into();
        let mut no_licence = character("nolicence", b"vrm");
        no_licence.licence_url = String::new();
        let catalog = Catalog {
            characters: vec![
                good.clone(),
                climbing,
                elsewhere,
                no_hash,
                no_licence,
                character("sora-yellow", b"v"),
                character("sana", b"v"),
            ],
        };
        assert_eq!(offered(catalog), vec![good]);
    }

    #[test]
    fn a_download_that_does_not_match_is_refused_and_deleted() {
        let dir = TestDir::new("voice-characters");
        let listed = character("aoi", b"the character");

        let err = save_checked(&dir, &listed, b"THE CHARACTER").unwrap_err();
        assert!(err.contains("hash") && err.contains("deleted"), "{err}");
        let err = save_checked(&dir, &listed, b"the character!").unwrap_err();
        assert!(err.contains("bytes") && err.contains("deleted"), "{err}");
        assert!(
            std::fs::read_dir(&*dir).unwrap().next().is_none(),
            "nothing is left behind"
        );

        let path = save_checked(&dir, &listed, b"the character").unwrap();
        assert_eq!(path, dir.join("aoi.vrm"));
        assert_eq!(std::fs::read(&path).unwrap(), b"the character");
        assert!(
            dir.join("aoi.json").is_file(),
            "its entry is kept beside it"
        );
    }

    #[test]
    fn a_downloaded_file_changed_on_disk_is_deleted_and_reported() {
        let dir = TestDir::new("voice-characters-listed");
        save_checked(&dir, &character("mei", b"mei's file"), b"mei's file").unwrap();
        save_checked(&dir, &character("yui", b"yui's file"), b"yui's file").unwrap();
        std::fs::write(dir.join("yui.vrm"), b"yui's FILE").unwrap();
        // Changed later than its check, as any edit is (a write in the same millisecond is not one).
        touch(&dir.join("yui.vrm"), 5);

        // Offline: the gallery can't be read, the downloaded ones are still listed, checked.
        let offline = listed(
            &dir,
            Err("the character gallery could not be reached".into()),
        );
        let ids: Vec<&str> = offline
            .characters
            .iter()
            .map(|c| c.character.id.as_str())
            .collect();
        assert_eq!(ids, ["mei"]);
        assert!(offline.characters[0]
            .path
            .as_deref()
            .unwrap()
            .ends_with("mei.vrm"));
        assert_eq!(offline.problems.len(), 1);
        assert!(offline.problems[0].contains("YUI") && offline.problems[0].contains("deleted"));
        assert!(!dir.join("yui.vrm").exists() && !dir.join("yui.json").exists());
        assert!(offline.gallery_error.is_some());

        // Online: the gallery's characters, the downloaded one marked.
        let online = listed(
            &dir,
            Ok(vec![
                character("aoi", b"x"),
                character("mei", b"mei's file"),
            ]),
        );
        let paths: Vec<(&str, bool)> = online
            .characters
            .iter()
            .map(|c| (c.character.id.as_str(), c.path.is_some()))
            .collect();
        assert_eq!(paths, [("aoi", false), ("mei", true)]);
        assert!(online.problems.is_empty() && online.gallery_error.is_none());
    }

    /// Sets `path`'s modified time `secs` seconds later than it is.
    fn touch(path: &Path, secs: u64) {
        let file = std::fs::OpenOptions::new().write(true).open(path).unwrap();
        let was = file.metadata().unwrap().modified().unwrap();
        file.set_modified(was + std::time::Duration::from_secs(secs))
            .unwrap();
    }

    #[test]
    fn a_checked_file_is_not_hashed_again_until_its_size_or_time_changes() {
        let dir = TestDir::new("voice-characters-stamp");
        let mei = character("mei", b"mei's file");
        save_checked(&dir, &mei, b"mei's file").unwrap();
        let file = dir.join("mei.vrm");
        let checked = std::fs::metadata(&file).unwrap().modified().unwrap();

        // Same size, same time, other bytes: trusted from its stamp, so it was not read.
        std::fs::write(&file, b"MEI's file").unwrap();
        std::fs::OpenOptions::new()
            .write(true)
            .open(&file)
            .unwrap()
            .set_modified(checked)
            .unwrap();
        let (found, problems) = installed_in(&dir);
        assert_eq!(
            found.len(),
            1,
            "not re-hashed while its size and time are those it was checked at"
        );
        assert!(problems.is_empty());

        // Its time moves on: hashed again, refused and deleted.
        touch(&file, 5);
        let (found, problems) = installed_in(&dir);
        assert!(found.is_empty());
        assert_eq!(problems.len(), 1);
        assert!(!file.exists());
    }

    /// The real download, against a gallery you serve (network, so run on
    /// purpose): `WATCHMAN_CHARACTERS_TEST_BASE=http://127.0.0.1:8765 cargo
    /// test --lib voice_characters:: -- --ignored`. Its catalog.json lists
    /// `aoi` as built, and `anubis`, whose file there is deliberately corrupted.
    #[test]
    #[ignore = "live: needs a gallery you serve: set WATCHMAN_CHARACTERS_TEST_BASE"]
    fn downloads_from_a_gallery_and_refuses_a_corrupted_file() {
        let base =
            std::env::var("WATCHMAN_CHARACTERS_TEST_BASE").expect("WATCHMAN_CHARACTERS_TEST_BASE");
        let gallery = GallerySettings {
            base,
            ..settings().clone()
        };
        let dir = TestDir::new("voice-characters-live");
        let path =
            install_into(&dir, &gallery, "aoi").expect("aoi downloads and matches the catalog");
        println!("downloaded and checked: {}", path.display());

        let err = install_into(&dir, &gallery, "anubis").unwrap_err();
        println!("refused: {err}");
        assert!(err.contains("deleted"), "{err}");
        assert!(!dir.join("anubis.vrm").exists() && !dir.join("anubis.part").exists());
        let (installed, problems) = installed_in(&dir);
        assert_eq!(installed.len(), 1);
        assert!(problems.is_empty());
    }
}
