// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The folder chat runs its AI CLIs in.
//!
//! Chat asks Claude, Codex or agy for a plain reply, but each of them is a
//! coding agent that works on the folder it is started in, and agy edits files
//! when asked even in plan mode. So chat never starts one in a project or in
//! the home folder: it gets its own empty folder under Watchman's app data,
//! apart from anything the user codes in.

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

const DIR_NAME: &str = "chat-workspace";

/// `<base>/chat-workspace`, created if missing. A link or a file in its place
/// is refused rather than followed: a link could send chat into real code.
/// Also asked for a phone's chat (`runtime/agents.rs` `chat.workspaceDir`),
/// with the runtime's data folder, which is the same app data folder.
pub(crate) fn prepare(base: &Path) -> Result<PathBuf, String> {
    let dir = base.join(DIR_NAME);
    match std::fs::symlink_metadata(&dir) {
        Ok(meta) if meta.file_type().is_symlink() => {
            return Err(format!(
                "{} is a link, so chat won't run in it. Remove it and try again.",
                dir.display()
            ));
        }
        Ok(meta) if !meta.is_dir() => {
            return Err(format!(
                "{} is a file, so chat has no folder of its own. Remove it and try again.",
                dir.display()
            ));
        }
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            std::fs::create_dir_all(&dir)
                .map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
        }
        Err(e) => return Err(format!("Couldn't check {}: {e}", dir.display())),
    }
    ensure_copilot_hooks_disabled(&dir);
    Ok(dir)
}

/// Keeps global coding-session Copilot hooks (`~/.copilot/hooks`) from firing inside Watchman's
/// isolated chat workspace — otherwise `sessionStart` / `userPromptSubmitted` hooks slow replies
/// down and instruct Copilot to invoke `bash` mid-answer, which triggers a second duplicate turn.
fn ensure_copilot_hooks_disabled(chat_dir: &Path) {
    let settings_dir = chat_dir.join(".github").join("copilot");
    if std::fs::create_dir_all(&settings_dir).is_err() {
        return;
    }
    let settings_path = settings_dir.join("settings.json");
    if !settings_path.exists() {
        let _ = std::fs::write(&settings_path, "{\n  \"disableAllHooks\": true\n}\n");
    }
    // If this folder was ever git-initialized, ignore `.github/` so Copilot's hook config
    // never triggers false "uncommitted .github" warnings in Chat.
    let gitignore = chat_dir.join(".gitignore");
    if gitignore.is_file() {
        if let Ok(existing) = std::fs::read_to_string(&gitignore) {
            if !existing
                .lines()
                .any(|line| line.trim() == ".github/" || line.trim() == ".github")
            {
                let sep = if existing.ends_with('\n') { "" } else { "\n" };
                let _ = std::fs::write(&gitignore, format!("{existing}{sep}.github/\n"));
            }
        }
    }
}

#[tauri::command(async)]
pub fn chat_workspace_dir(app: AppHandle) -> Result<String, String> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    prepare(&base).map(|dir| dir.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("watchman-chat-ws-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn creates_the_folder_once_and_reuses_it() {
        let base = scratch("create");
        let first = prepare(&base).unwrap();
        assert!(first.is_dir());
        assert_eq!(first, base.join(DIR_NAME));
        assert_eq!(prepare(&base).unwrap(), first);
        let copilot_settings = first.join(".github").join("copilot").join("settings.json");
        let raw = std::fs::read_to_string(&copilot_settings).unwrap();
        assert!(raw.contains("\"disableAllHooks\": true"));
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn a_file_in_its_place_is_refused() {
        let base = scratch("file");
        std::fs::write(base.join(DIR_NAME), "").unwrap();
        assert!(prepare(&base).unwrap_err().contains("is a file"));
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_link_in_its_place_is_refused() {
        let base = scratch("link");
        let target = base.join("code");
        std::fs::create_dir_all(&target).unwrap();
        std::os::unix::fs::symlink(&target, base.join(DIR_NAME)).unwrap();
        assert!(prepare(&base).unwrap_err().contains("is a link"));
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn a_junction_in_its_place_is_refused() {
        // Junctions need no admin rights, unlike directory symlinks.
        let base = scratch("link");
        let target = base.join("code");
        std::fs::create_dir_all(&target).unwrap();
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(base.join(DIR_NAME))
            .arg(&target)
            .output()
            .unwrap();
        assert!(
            made.status.success(),
            "{}",
            String::from_utf8_lossy(&made.stderr)
        );
        assert!(prepare(&base).unwrap_err().contains("is a link"));
        std::fs::remove_dir(base.join(DIR_NAME)).unwrap();
        std::fs::remove_dir_all(&base).unwrap();
    }
}
