//! Ties the window's saved state to the app data it belongs to.
//!
//! The window keeps its own state (recent projects, tabs, the last project, the
//! window's settings) in the webview's storage, which lives OUTSIDE the app data
//! folder: in `~/Library/WebKit/ai.incord.watchman` on macOS and in the
//! WebView2 folder on Windows. Removing the app data and reinstalling therefore
//! left the old recents behind, pointing at projects and chats the new install
//! had never seen, and the window opened with a wrong title.
//!
//! The app data folder holds one stamp, made on the first launch that finds none.
//! The window asks for it at start (`src/app/model/installStamp.ts`) and keeps a
//! copy in its own storage: when the two differ, the stored state belongs to an
//! install whose data is gone, and it is dropped. That way a drag to the Trash
//! (macOS has no uninstaller to run) and an uninstall that keeps or removes
//! either folder end in the same place, on every OS.

use std::path::Path;

const FILE: &str = "install-stamp";

/// The folder's stamp, made now when there is none (or it is empty).
pub(crate) fn read_or_create(dir: &Path) -> Result<String, String> {
    let path = dir.join(FILE);
    if let Ok(text) = std::fs::read_to_string(&path) {
        let stamp = text.trim();
        if !stamp.is_empty() {
            return Ok(stamp.to_string());
        }
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("cannot make {}: {e}", dir.display()))?;
    let stamp = uuid::Uuid::new_v4().to_string();
    std::fs::write(&path, &stamp).map_err(|e| format!("cannot write {}: {e}", path.display()))?;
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
        assert!(!first.is_empty());
        assert_eq!(read_or_create(&dir).unwrap(), first);
    }

    #[test]
    fn app_data_removed_and_remade_has_a_different_stamp() {
        let dir = TestDir::new("stamp-renewed");
        let first = read_or_create(&dir).unwrap();
        std::fs::remove_file(dir.path().join(FILE)).unwrap();
        assert_ne!(read_or_create(&dir).unwrap(), first);
    }

    #[test]
    fn an_empty_stamp_file_is_replaced() {
        let dir = TestDir::new("stamp-empty");
        std::fs::write(dir.path().join(FILE), "  \n").unwrap();
        let stamp = read_or_create(&dir).unwrap();
        assert!(!stamp.trim().is_empty());
        assert_eq!(std::fs::read_to_string(dir.path().join(FILE)).unwrap(), stamp);
    }

    #[test]
    fn a_missing_folder_is_made() {
        let dir = TestDir::new("stamp-folder");
        let nested = dir.path().join("a").join("b");
        assert!(read_or_create(&nested).is_ok());
        assert!(nested.join(FILE).is_file());
    }
}
