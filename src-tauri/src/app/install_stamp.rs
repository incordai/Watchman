// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Ties the window's saved state to the app data it belongs to.
//!
//! The window keeps its own state (recent projects, the project rail, tab
//! groups, per-project themes) in the webview's storage, which lives OUTSIDE the
//! app data folder: in `~/Library/WebKit/ai.incord.watchman` on macOS and in the
//! WebView2 folder on Windows. Removing the app data and reinstalling therefore
//! left the old recents behind, pointing at projects and chats the new install
//! had never seen, and the window opened with a wrong title.
//!
//! The app data folder holds one stamp, made on the first launch that finds none.
//! The window asks for it at start (`src/app/model/installStamp.ts`) and keeps a
//! copy in its own storage: when the two differ, the stored project and session
//! state belongs to an install whose data is gone, and is dropped. An update or a
//! repair leaves the app data alone, so the stamp is the same and nothing is
//! dropped; this file is the only thing that writes or removes the stamp.
//!
//! A stamp that cannot be READ is an error, never a reason to make another: a
//! made-over stamp would read as a mismatch and drop state that is still good.
//! Only a stamp file that is not there at all is made.

use std::io::ErrorKind;
use std::path::Path;

const FILE: &str = "install-stamp";

/// A stamp is a UUID as `Uuid::new_v4` writes it; anything else is not ours.
fn is_stamp(text: &str) -> bool {
    text.len() == 36
        && text.chars().enumerate().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => c == '-',
            _ => c.is_ascii_hexdigit(),
        })
}

/// The folder's stamp. Made now only when there is no stamp file; a file that
/// cannot be read, or holds something else (empty, half written, another
/// program's), is an error and is left as it is.
pub(crate) fn read_or_create(dir: &Path) -> Result<String, String> {
    let path = dir.join(FILE);
    match std::fs::read_to_string(&path) {
        Ok(text) => {
            let stamp = text.trim();
            return if is_stamp(stamp) {
                Ok(stamp.to_string())
            } else {
                Err(format!("{} does not hold a stamp", path.display()))
            };
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => return Err(format!("cannot read {}: {e}", path.display())),
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("cannot make {}: {e}", dir.display()))?;
    let stamp = uuid::Uuid::new_v4().to_string();
    // Written whole beside it and moved into place, so a read never sees half a stamp.
    let partial = dir.join(format!("{FILE}.partial"));
    std::fs::write(&partial, &stamp)
        .map_err(|e| format!("cannot write {}: {e}", partial.display()))?;
    std::fs::rename(&partial, &path)
        .map_err(|e| format!("cannot write {}: {e}", path.display()))?;
    Ok(stamp)
}

/// The window's start-up question: which install's data is this?
#[tauri::command]
pub fn install_stamp(app: tauri::AppHandle) -> Result<String, String> {
    use tauri::Manager;
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    read_or_create(&dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_dir::TestDir;

    #[test]
    fn the_first_launch_makes_a_stamp_and_every_later_one_reads_it() {
        let dir = TestDir::new("stamp-made");
        let first = read_or_create(&dir).unwrap();
        assert!(is_stamp(&first), "{first}");
        assert_eq!(read_or_create(&dir).unwrap(), first);
        assert!(!dir.path().join(format!("{FILE}.partial")).exists());
    }

    // An update or a repair runs over the same app data: the stamp it finds is kept
    // byte for byte, whoever wrote it, and the file is not touched.
    #[test]
    fn an_existing_stamp_is_kept_exactly_and_never_rewritten() {
        let dir = TestDir::new("stamp-kept");
        let existing = "0b9e3c1a-5d2f-4e7a-9c11-3a8f6d2e4b70";
        std::fs::write(dir.path().join(FILE), format!("{existing}\n")).unwrap();
        assert_eq!(read_or_create(&dir).unwrap(), existing);
        assert_eq!(read_or_create(&dir).unwrap(), existing);
        assert_eq!(
            std::fs::read_to_string(dir.path().join(FILE)).unwrap(),
            format!("{existing}\n")
        );
    }

    #[test]
    fn app_data_removed_and_remade_has_a_different_stamp() {
        let dir = TestDir::new("stamp-renewed");
        let first = read_or_create(&dir).unwrap();
        std::fs::remove_file(dir.path().join(FILE)).unwrap();
        assert_ne!(read_or_create(&dir).unwrap(), first);
    }

    // An empty, half-written or foreign file must NOT be replaced: a new stamp would
    // read as another install and drop state that is still good.
    #[test]
    fn a_stamp_that_cannot_be_read_is_an_error_and_is_left_as_it_is() {
        for content in ["", "  \n", "not a stamp", "0b9e3c1a-5d2f"] {
            let dir = TestDir::new("stamp-unreadable");
            std::fs::write(dir.path().join(FILE), content).unwrap();
            assert!(read_or_create(&dir).is_err(), "{content:?}");
            assert_eq!(
                std::fs::read_to_string(dir.path().join(FILE)).unwrap(),
                content
            );
        }
    }

    // Reading fails for a reason other than "not there" (here: a folder where the file
    // should be): an error, and nothing made.
    #[test]
    fn a_read_failure_other_than_not_found_makes_nothing() {
        let dir = TestDir::new("stamp-read-fails");
        std::fs::create_dir(dir.path().join(FILE)).unwrap();
        assert!(read_or_create(&dir).is_err());
        assert!(dir.path().join(FILE).is_dir());
        assert!(!dir.path().join(format!("{FILE}.partial")).exists());
    }

    #[test]
    fn a_missing_folder_is_made() {
        let dir = TestDir::new("stamp-folder");
        let nested = dir.path().join("a").join("b");
        assert!(read_or_create(&nested).is_ok());
        assert!(nested.join(FILE).is_file());
    }
}
