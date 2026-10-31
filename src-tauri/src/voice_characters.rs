//! The VRoid characters Settings › Voice offers as one-click downloads, beside
//! the one Watchman ships (rin, `resources/voice/`). Which they are, who made
//! them, their licences and credits, and each file's size and SHA-256 are in
//! `voice-characters.json`, compiled in; the window names a character by id,
//! so nothing it sends can make Watchman fetch another address or keep
//! another file.
//!
//! A download is saved in this machine's app data, `voice-characters/<file>`,
//! first as a `.part`, and checked before it is used: a file whose size or
//! hash does not match the list is deleted and the error says so. Listing the
//! installed characters checks each again, so a file changed on disk is
//! deleted and reported too, never shown. Fetched and checked through
//! `downloads.rs`, as the pet gallery's sheets are (`pets.rs`).
//!
//! Called from the window: `voice_characters`, `voice_character_install` and
//! `voice_character_remove` (`src/features/voice/model/characterDownloads.ts`,
//! shown by `src/features/voice/ui/VoiceCharacterDownloads.tsx`). A downloaded
//! character is then read like any other .vrm, by `read_binary_file` (fs.rs).

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::downloads;

const LIST: &str = include_str!("../voice-characters.json");

#[derive(Debug, Deserialize)]
struct Settings {
    /// Where the files are, `base` + a character's `file`.
    base: String,
    user_agent: String,
    timeout_secs: u64,
    characters: Vec<Character>,
}

/// One character offered, as `voice-characters.json` lists it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Character {
    pub id: String,
    /// What Settings › Voice calls it.
    pub label: String,
    /// The character's own name, from its VRM meta.
    pub name: String,
    /// Its file under `base`, and in `voice-characters/`: `<id>.vrm`.
    pub file: String,
    pub author: String,
    /// The licence, in a sentence.
    pub licence: String,
    pub licence_url: String,
    /// The credit its licence asks to be shown, or none.
    pub credit: Option<String>,
    pub sha256: String,
    pub bytes: u64,
}

/// A character offered, and where it is on this machine once downloaded.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfferedCharacter {
    #[serde(flatten)]
    pub character: Character,
    /// The downloaded, checked file; none until downloaded.
    pub path: Option<String>,
}

/// The characters offered and which are downloaded, and the files thrown
/// away because they no longer matched the list.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceCharacters {
    pub characters: Vec<OfferedCharacter>,
    pub problems: Vec<String>,
}

fn settings() -> &'static Settings {
    static LOADED: OnceLock<Settings> = OnceLock::new();
    LOADED.get_or_init(|| serde_json::from_str(LIST).expect("voice-characters.json is valid"))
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

/// The listed characters Watchman will offer: a valid id, its file named for
/// it, and a size and hash that are ones.
fn offered(characters: &[Character]) -> Vec<Character> {
    characters
        .iter()
        .filter(|c| {
            valid_id(&c.id)
                && c.file == format!("{}.vrm", c.id)
                && downloads::is_sha256(&c.sha256)
                && c.bytes > 0
        })
        .cloned()
        .collect()
}

fn find(id: &str) -> Result<Character, String> {
    if !valid_id(id) {
        return Err("there is no such character".into());
    }
    offered(&settings().characters)
        .into_iter()
        .find(|c| c.id == id)
        .ok_or_else(|| "Watchman no longer offers that character".to_string())
}

fn characters_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("voice-characters"))
}

fn url(base: &str, file: &str) -> String {
    format!(
        "{}/{}",
        base.trim_end_matches('/'),
        file.trim_start_matches('/')
    )
}

/// Saves `body` as `character` in `dir`, checked before it is used: it is
/// written as a `.part`, and only a file of the listed size and hash becomes
/// the character; any other is deleted, and the error says why.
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
        "Watchman's list",
    ) {
        let _ = std::fs::remove_file(&partial);
        return Err(format!("{problem}; the file was deleted"));
    }
    std::fs::rename(&partial, &path).map_err(|error| error.to_string())?;
    Ok(path)
}

/// Downloads `character` from `base` into `dir`, checked (`save_checked`).
fn install_into(dir: &Path, base: &str, character: &Character) -> Result<PathBuf, String> {
    let s = settings();
    let body = downloads::fetch(
        &downloads::agent(s.timeout_secs),
        &url(base, &character.file),
        &s.user_agent,
        character.bytes,
        &character.label,
    )?;
    save_checked(dir, character, &body)
}

/// Each offered character, with its file in `dir` when it is there and still
/// matches the list; a file that no longer does is deleted, and reported.
fn listed_in(dir: &Path, characters: &[Character]) -> VoiceCharacters {
    let mut problems = Vec::new();
    let characters = offered(characters)
        .into_iter()
        .map(|character| {
            let file = dir.join(&character.file);
            let path = match std::fs::read(&file) {
                Ok(body) => match downloads::check(
                    &body,
                    character.bytes,
                    &character.sha256,
                    &character.label,
                    "Watchman's list",
                ) {
                    Ok(()) => Some(file.to_string_lossy().into_owned()),
                    Err(problem) => {
                        let _ = std::fs::remove_file(&file);
                        problems.push(format!("{problem}; the file was deleted"));
                        None
                    }
                },
                Err(_) => None,
            };
            OfferedCharacter { character, path }
        })
        .collect();
    VoiceCharacters {
        characters,
        problems,
    }
}

/// The characters offered, and which are downloaded to this machine.
#[tauri::command(async)]
pub fn voice_characters(app: AppHandle) -> Result<VoiceCharacters, String> {
    Ok(listed_in(&characters_dir(&app)?, &settings().characters))
}

/// Downloads the listed character `id` to this machine, checked against the
/// list; its path on success.
#[tauri::command(async)]
pub fn voice_character_install(app: AppHandle, id: String) -> Result<String, String> {
    let character = find(&id)?;
    let path = install_into(&characters_dir(&app)?, &settings().base, &character)?;
    Ok(path.to_string_lossy().into_owned())
}

/// Deletes a downloaded character from this machine.
#[tauri::command(async)]
pub fn voice_character_remove(app: AppHandle, id: String) -> Result<(), String> {
    let character = find(&id)?;
    let path = characters_dir(&app)?.join(&character.file);
    if path.is_file() {
        std::fs::remove_file(&path).map_err(|error| error.to_string())?;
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
        }
    }

    #[test]
    fn the_list_offers_exactly_the_seven_licensed_characters() {
        let s = settings();
        assert_eq!(s.base, "https://incord.ai/dl/watchman/characters/");
        assert!(s.timeout_secs > 0);
        let listed = offered(&s.characters);
        assert_eq!(
            listed.len(),
            s.characters.len(),
            "every listed character is well formed"
        );
        let ids: Vec<&str> = listed.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(
            ids,
            ["anubis", "aoi", "hana", "himari", "mei", "sora-red", "yui"]
        );
        for c in &listed {
            assert!(
                c.licence_url.starts_with("https://hub.vroid.com/license?"),
                "{}",
                c.id
            );
            assert!(
                c.licence_url.contains("redistribution=allow"),
                "{} may be redistributed",
                c.id
            );
            assert!(!c.author.trim().is_empty(), "{} names its author", c.id);
            let needs_credit = c.licence_url.contains("credit=necessary");
            assert_eq!(
                c.credit.is_some(),
                needs_credit,
                "{} shows a credit exactly when its licence asks",
                c.id
            );
        }
        let hana = listed.iter().find(|c| c.id == "hana").unwrap();
        assert_eq!(
            hana.credit.as_deref(),
            Some("「知らん女2024」 by 奈落ゆい (VRoid Hub)")
        );
    }

    #[test]
    fn only_well_formed_entries_are_offered() {
        let good = character("mei", b"vrm");
        let mut climbing = character("x", b"vrm");
        climbing.id = "../x".into();
        climbing.file = "../x.vrm".into();
        let mut elsewhere = character("away", b"vrm");
        elsewhere.file = "other.vrm".into();
        let mut no_hash = character("nohash", b"vrm");
        no_hash.sha256 = "zz".into();
        assert_eq!(
            offered(&[good.clone(), climbing, elsewhere, no_hash]),
            vec![good]
        );
        assert!(find("../etc").is_err());
        assert!(
            find("sora-yellow").is_err(),
            "not offered: its licence forbids redistribution"
        );
        assert!(
            find("sana").is_err(),
            "not offered: its author is not known"
        );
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
    }

    #[test]
    fn a_downloaded_file_changed_on_disk_is_deleted_and_reported() {
        let dir = TestDir::new("voice-characters-listed");
        let good = character("mei", b"mei's file");
        let spoilt = character("yui", b"yui's file");
        std::fs::write(dir.join("mei.vrm"), b"mei's file").unwrap();
        std::fs::write(dir.join("yui.vrm"), b"yui's FILE").unwrap();
        let listed = listed_in(
            &dir,
            &[good.clone(), spoilt.clone(), character("aoi", b"x")],
        );
        let paths: Vec<Option<&str>> = listed
            .characters
            .iter()
            .map(|c| c.path.as_deref())
            .collect();
        assert_eq!(
            paths,
            [
                Some(dir.join("mei.vrm").to_string_lossy().as_ref()),
                None,
                None
            ]
        );
        assert_eq!(listed.problems.len(), 1);
        assert!(listed.problems[0].contains("YUI") && listed.problems[0].contains("deleted"));
        assert!(!dir.join("yui.vrm").exists());
    }

    /// The real download, against a server you start (network, so run on
    /// purpose): `WATCHMAN_CHARACTERS_TEST_BASE=http://127.0.0.1:8765/ cargo
    /// test --lib voice_characters:: -- --ignored`. It serves `aoi.vrm` as
    /// listed, and `anubis.vrm` deliberately corrupted.
    #[test]
    #[ignore]
    fn downloads_from_a_server_and_refuses_a_corrupted_file() {
        let base =
            std::env::var("WATCHMAN_CHARACTERS_TEST_BASE").expect("WATCHMAN_CHARACTERS_TEST_BASE");
        let dir = TestDir::new("voice-characters-live");
        let aoi = find("aoi").unwrap();
        let path = install_into(&dir, &base, &aoi).expect("aoi downloads and matches the list");
        assert_eq!(std::fs::metadata(&path).unwrap().len(), aoi.bytes);
        println!("downloaded and checked: {}", path.display());

        let anubis = find("anubis").unwrap();
        let err = install_into(&dir, &base, &anubis).unwrap_err();
        println!("refused: {err}");
        assert!(err.contains("deleted"), "{err}");
        assert!(!dir.join("anubis.vrm").exists() && !dir.join("anubis.part").exists());
    }
}
