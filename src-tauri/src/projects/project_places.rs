// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Places that are never ADDED as a project (the owner, 2026-11-12): the top
//! of a drive (`C:\`, `D:\`, `/`), the home folder, and the folders in it that
//! hold the owner's own files (Desktop, Downloads, Documents and the like). A
//! project there made the memory engine register the whole Desktop as one
//! project (live, 2026-11-12: a game built in the Desktop). A session MAY start
//! in them: it starts as a new project's start, and the agent confirms where
//! it will work (`project_inside`: an existing project in a subfolder, or a
//! new folder made for the work) before that folder is added.
//!
//! What a folder is for the owner who adds it or starts in it (`FolderKind`):
//! refused, a new project (no code of its own, as the engine judges it), or an
//! existing one.
//!
//! Also the start of a new project (`create_project_folder`): a folder in the
//! owner's projects place, with `git init`, made only after the owner said
//! yes (`src/features/agent-app/model/agentTools.ts` project.create).
//!
//! The same rule is in TypeScript (`src/features/projects/model/projectPlaces.ts`)
//! for the places a window decides at once from the text of a path. This side
//! resolves symlinks and compares without regard to case, so a link to the
//! Desktop is the Desktop.

use std::path::{Component, Path, PathBuf};
use std::process::Command;

/// Folders inside a home folder that hold the owner's own files, on Windows,
/// macOS and Linux. Compared without regard to case.
const PERSONAL: [&str; 11] = [
    "Desktop",
    "Downloads",
    "Documents",
    "Pictures",
    "Music",
    "Movies",
    "Videos",
    "Public",
    "Library",
    "Applications",
    "AppData",
];

/// The folders that hold home folders: `/Users`, `/home`, `C:\Users`.
const HOMES_PARENT: [&str; 2] = ["users", "home"];

/// Why a folder is refused, in words the owner reads.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Place {
    DriveTop,
    HomesFolder,
    Home,
    Personal(&'static str),
    /// A place named by the synced-folder service (`OneDrive`), or a personal folder inside one.
    Synced(String),
}

impl Place {
    pub(crate) fn describe(&self) -> String {
        match self {
            Place::DriveTop => "the top of a drive".into(),
            Place::HomesFolder => "the folder that holds the home folders".into(),
            Place::Home => "your home folder".into(),
            Place::Personal(name) => format!("your {name} folder"),
            Place::Synced(name) => format!("your {name} folder"),
        }
    }
}

/// `\\?\C:\x` as `C:\x` and `\\?\UNC\h\s` as `\\h\s`: what a canonical path
/// looks like on Windows, in the form the rest of the app writes it.
fn strip_verbatim(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    path
}

/// `.` and `..` taken out of the text, without touching the disk.
fn clean(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if !matches!(
                    out.components().next_back(),
                    None | Some(Component::RootDir | Component::Prefix(_))
                ) {
                    out.pop();
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// `path` as written: `~` expanded, `.` and `..` taken out, no disk asked.
fn written(path: &Path) -> PathBuf {
    let expanded = match path.to_str() {
        Some(text) => crate::fs::expand_home(text),
        None => path.to_path_buf(),
    };
    clean(&strip_verbatim(expanded))
}

/// `path` as the disk has it: `~` expanded, symlinks followed in the part that
/// exists, the rest taken as written.
fn resolve(path: &Path) -> PathBuf {
    let cleaned = written(path);
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    let mut head = cleaned.as_path();
    loop {
        if let Ok(real) = std::fs::canonicalize(head) {
            let mut out = strip_verbatim(real);
            for part in tail.iter().rev() {
                out.push(part);
            }
            return out;
        }
        match (head.parent(), head.file_name()) {
            (Some(parent), Some(name)) => {
                tail.push(name.to_os_string());
                head = parent;
            }
            _ => return cleaned,
        }
    }
}

/// A path as lowercase parts, its drive or root first as one part (`c:`, `/`,
/// `//server/share`); empty for a path with nothing.
fn parts(path: &Path) -> Vec<String> {
    path.components()
        .map(|component| match component {
            Component::RootDir => "/".to_string(),
            other => other.as_os_str().to_string_lossy().to_lowercase(),
        })
        .collect()
}

/// A drive's top or share's top, as `parts` shows it: the parts a root alone makes.
fn is_top(parts: &[String]) -> bool {
    match parts {
        [] => false,
        [only] => only == "/" || only.ends_with(':') || only.starts_with(r"\\"),
        [first, second] => (first.ends_with(':') || first.starts_with(r"\\")) && second == "/",
        _ => false,
    }
}

fn personal(name: &str) -> Option<&'static str> {
    PERSONAL
        .iter()
        .copied()
        .find(|p| p.eq_ignore_ascii_case(name))
}

/// The name of a synced-folder service's folder inside a home (`OneDrive`,
/// `OneDrive - Company`), which holds the Desktop and Documents of a machine
/// that has them moved there.
fn synced(name: &str) -> bool {
    name.to_lowercase().starts_with("onedrive")
}

/// What `rest` (the parts under a home folder, original case lost) is.
fn within_home(rest: &[String], original: &[String]) -> Option<Place> {
    match rest {
        [] => Some(Place::Home),
        [name] => personal(name)
            .map(Place::Personal)
            .or_else(|| synced(name).then(|| Place::Synced(original[0].clone()))),
        [sync, name] if synced(sync) => {
            personal(name).map(|_| Place::Synced(format!("{} {}", original[0], original[1])))
        }
        _ => None,
    }
}

/// The refused place `path` is, or none, read as written and read as the disk
/// has it: a link to the Desktop is the Desktop, and `/Users/x/Desktop` is the
/// Desktop even where the system keeps `/Users` behind a link. `home` is the
/// home folder as the system has it; a home folder by its shape (`/Users/x`,
/// `/home/x`, `C:\Users\x`) counts as well, whoever's it is.
fn refused_in(path: &Path, home: Option<&Path>) -> Option<Place> {
    let as_written = written(path);
    classify(&as_written, home).or_else(|| {
        let real = resolve(path);
        (real != as_written)
            .then(|| classify(&real, home))
            .flatten()
    })
}

/// `refused_in` for one spelling of the path.
fn classify(resolved: &Path, home: Option<&Path>) -> Option<Place> {
    let key = parts(resolved);
    let original: Vec<String> = resolved
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect();
    if key.is_empty() || is_top(&key) {
        return Some(Place::DriveTop);
    }
    // After the drive or root.
    let skip = if key[0] == "/" {
        1
    } else if key.len() > 1 && key[1] == "/" {
        2
    } else {
        1
    };
    let below = &key[skip.min(key.len())..];
    // `/Volumes/Disk`, `/mnt/c`: a drive mounted as a folder.
    if let [first] | [first, _] = below {
        if key[0] == "/" && (first == "volumes" || first == "mnt") {
            return Some(Place::DriveTop);
        }
    }
    if let [first] = below {
        if HOMES_PARENT.contains(&first.as_str()) {
            return Some(Place::HomesFolder);
        }
    }
    // A home folder by its shape.
    if let [first, _, rest @ ..] = below {
        if HOMES_PARENT.contains(&first.as_str()) {
            let at = skip + 2;
            if let Some(place) = within_home(rest, &original[at.min(original.len())..]) {
                return Some(place);
            }
        }
    }
    // The home folder the system names, wherever it is, and its folders as the
    // disk resolves them (a Desktop that is a link to another disk is still the Desktop).
    if let Some(home) = home {
        // The home as written and as the disk has it: the path may be spelled either way.
        for home in [written(home), resolve(home)] {
            let home_key = parts(&home);
            if key.len() >= home_key.len() && key[..home_key.len()] == home_key[..] {
                let at = home_key.len();
                if let Some(place) = within_home(&key[at..], &original[at..]) {
                    return Some(place);
                }
            }
            for name in PERSONAL {
                let folder = home.join(name);
                if let Ok(real) = std::fs::canonicalize(&folder) {
                    if parts(&strip_verbatim(real)) == key {
                        return Some(Place::Personal(name));
                    }
                }
            }
        }
    }
    None
}

fn system_home() -> Option<PathBuf> {
    crate::dirs_home().map(PathBuf::from)
}

/// The place a folder is that no project can be, or none (`C:\`, home, Desktop...).
pub(crate) fn refused_place(path: &Path) -> Option<Place> {
    refused_in(path, system_home().as_deref())
}

/// Whether `path` is no project folder: the words for the owner, or none. Asked
/// by the window for a folder the owner picked, before it is added.
#[tauri::command]
pub fn refused_project_place(path: String) -> Option<String> {
    refused_place(Path::new(&path)).map(|place| place.describe())
}

/// Folder names that are a code structure: a folder holding one is a project with
/// code in it, whatever its own files are. The same list as the memory engine's
/// (`new_project.rs` CODE_FOLDERS), so the window and the engine call a folder new
/// or existing alike.
const CODE_FOLDERS: &[&str] = &[
    "src",
    "app",
    "apps",
    "lib",
    "libs",
    "crates",
    "packages",
    "cmd",
    "internal",
    "pkg",
    "backend",
    "frontend",
    "server",
    "client",
    "api",
    "web",
    "services",
    "tests",
    "components",
    "pages",
];

/// The kinds of file that are code or a screen, as the engine counts them
/// (`PROGRAM_KINDS` and `UI_KINDS` there).
const CODE_KINDS: &[&str] = &[
    "rs", "ts", "tsx", "js", "jsx", "mjs", "cjs", "go", "java", "c", "h", "cpp", "hpp", "cc",
    "cxx", "hh", "swift", "kt", "kts", "cs", "dart", "php", "phtml", "scala", "sc", "groovy",
    "gradle", "m", "mm", "zig", "sol", "fs", "fsx", "py", "pyi", "sh", "bash", "zsh", "fish",
    "ps1", "psm1", "rb", "rake", "pl", "pm", "lua", "hs", "elm", "ex", "exs", "r", "jl", "nim",
    "cr", "erl", "clj", "cljs", "vb", "ml", "vue", "svelte", "astro", "html", "css", "scss",
    "less", "xaml", "qml",
];

/// Whether the folder holds no code of its own, as the engine judges it: no
/// source or screen file, no code folder (`src`, `crates`...), no git history.
/// Folders inside that hold nothing of that kind, even many of them, do not
/// make it old, so a folder of other folders is a new project's start. A folder
/// that can't be read counts as blank, as there.
fn is_blank(root: &Path) -> bool {
    let Ok(list) = std::fs::read_dir(root) else {
        return true;
    };
    for entry in list.flatten() {
        let name = entry.file_name().to_string_lossy().to_lowercase();
        if entry.path().is_dir() {
            if CODE_FOLDERS.contains(&name.as_str()) {
                return false;
            }
        } else if name
            .rsplit_once('.')
            .is_some_and(|(_, kind)| CODE_KINDS.contains(&kind))
        {
            return false;
        }
    }
    let mut git = Command::new("git");
    crate::hide_window_console(&mut git);
    let history = git
        .arg("-C")
        .arg(root)
        .args(["rev-parse", "--verify", "-q", "HEAD"])
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .map(|out| out.status.success())
        .unwrap_or(false);
    !history
}

/// What a folder is for the owner who adds it or starts a session in it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum FolderKind {
    /// Never a project (a drive's top, home, Desktop...): `why` in words.
    Refused { why: String },
    /// A folder with no code of its own: a new project's start.
    New,
    /// A folder that already holds code.
    Existing,
}

pub(crate) fn folder_kind_in(path: &Path, home: Option<&Path>) -> FolderKind {
    if let Some(place) = refused_in(path, home) {
        return FolderKind::Refused {
            why: place.describe(),
        };
    }
    if is_blank(&resolve(path)) {
        FolderKind::New
    } else {
        FolderKind::Existing
    }
}

/// Refused, new or existing, for a folder the owner picks or starts in
/// (`startNotice.ts`): the window tells them which, in plain words.
#[tauri::command]
pub fn project_folder_kind(path: String) -> FolderKind {
    folder_kind_in(Path::new(&path), system_home().as_deref())
}

/// The folder an agent named inside the folder its session started in, as the
/// disk has it, if it can be the project: a folder (not the start folder
/// itself, not one outside it, links followed) that is no refused place.
pub(crate) fn project_inside(start: &Path, folder: &Path) -> Result<PathBuf, String> {
    let start = resolve(start);
    let target = if folder.is_absolute() {
        resolve(folder)
    } else {
        resolve(&start.join(folder))
    };
    if !target.is_dir() {
        return Err(format!("{} is not a folder", target.display()));
    }
    if target == start || !target.starts_with(&start) {
        return Err(format!(
            "{} is not a folder inside {}, where this session started",
            target.display(),
            start.display()
        ));
    }
    if let Some(place) = refused_place(&target) {
        return Err(format!(
            "{} is {}, never a project",
            target.display(),
            place.describe()
        ));
    }
    if crate::in_watchman_install_dir(&target) {
        return Err("Watchman's own install folder can't be a project.".into());
    }
    Ok(target)
}

/// `folder` as the project an agent says it works in, checked against the folder
/// its session started in (`agentTools.ts` project.open).
#[tauri::command]
pub fn resolve_project_subfolder(start: String, folder: String) -> Result<String, String> {
    project_inside(Path::new(&start), Path::new(&folder)).map(|path| crate::fs::path_to_js(&path))
}

/// The folder new projects go in until the owner picks another: `Projects`
/// in the home folder, never the Desktop. Not created here.
#[tauri::command]
pub fn default_projects_place() -> Result<String, String> {
    let home = system_home().ok_or("Could not find your home folder")?;
    Ok(crate::fs::path_to_js(&home.join("Projects")))
}

const NAME_MAX: usize = 60;
const RESERVED: [&str; 22] = [
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
    "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

/// A project's folder name as it will be made, or why it can't be: one plain
/// folder name that is valid on Windows, macOS and Linux alike.
pub(crate) fn valid_project_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("The project needs a name.".into());
    }
    if name.chars().count() > NAME_MAX {
        return Err(format!(
            "The project's name must be at most {NAME_MAX} characters."
        ));
    }
    if let Some(bad) = name
        .chars()
        .find(|&c| !(c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.')))
    {
        return Err(format!(
            "The project's name can hold letters, numbers, spaces, - _ and . only; {bad:?} is not allowed."
        ));
    }
    if name.starts_with(['.', '-']) || name.ends_with(['.', ' ']) {
        return Err("The project's name can't start with . or - or end with . or a space.".into());
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or(name)
        .trim_end()
        .to_lowercase();
    if RESERVED.contains(&stem.as_str()) {
        return Err(format!(
            "{name} is a name Windows keeps for itself; pick another."
        ));
    }
    Ok(name.to_string())
}

fn git_init(folder: &Path) -> Result<(), String> {
    let mut command = Command::new("git");
    crate::hide_window_console(&mut command);
    let output = command
        .arg("-C")
        .arg(folder)
        .arg("init")
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .map_err(|error| format!("Could not run git to start the project: {error}"))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!(
            "git init failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ))
    }
}

/// Makes the folder `name` in `place`, and runs `git init` in it. The place is
/// made if it is not there yet; it may not be a refused place (a project
/// folder in the Desktop itself would be no better than the Desktop). A folder
/// of that name that already holds anything is never touched.
pub(crate) fn make_project_folder(place: &Path, name: &str) -> Result<PathBuf, String> {
    let name = valid_project_name(name)?;
    if let Some(refused) = refused_place(place) {
        return Err(format!(
            "New projects can't go in {}. Pick another folder for them.",
            refused.describe()
        ));
    }
    let expanded = resolve(place);
    if crate::in_watchman_install_dir(&expanded) {
        return Err("New projects can't go in Watchman's own install folder.".into());
    }
    std::fs::create_dir_all(&expanded)
        .map_err(|error| format!("Could not make the folder {}: {error}", expanded.display()))?;
    let target = resolve(&expanded).join(&name);
    let made = match std::fs::create_dir(&target) {
        Ok(()) => true,
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            let empty = target.is_dir()
                && std::fs::read_dir(&target)
                    .map(|mut entries| entries.next().is_none())
                    .unwrap_or(false);
            if !empty {
                return Err(format!(
                    "A folder named {name} already holds files in {}. Pick another name.",
                    expanded.display()
                ));
            }
            false
        }
        Err(error) => {
            return Err(format!(
                "Could not make the folder {}: {error}",
                target.display()
            ));
        }
    };
    if let Err(error) = git_init(&target) {
        if made {
            // Only the empty folder just made; nothing of the owner's.
            let _ = std::fs::remove_dir(&target);
        }
        return Err(error);
    }
    Ok(target)
}

/// The owner said yes to a new project (`agentTools.ts` project.create): its
/// folder in `place`, git started in it. Answers the folder's path.
#[tauri::command]
pub fn create_project_folder(place: String, name: String) -> Result<String, String> {
    make_project_folder(Path::new(&place), &name).map(|path| crate::fs::path_to_js(&path))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_dir::TestDir;

    fn home_in(dir: &TestDir) -> PathBuf {
        let home = dir.path().join("people").join("ravi");
        std::fs::create_dir_all(&home).unwrap();
        home
    }

    fn refused(path: &Path, home: &Path) -> Option<Place> {
        refused_in(path, Some(home))
    }

    /// FAILS if a place the owner named as never a project (the home folder,
    /// Desktop, Downloads, Documents and the like) is accepted, in any case.
    #[test]
    fn the_homes_own_folders_are_refused() {
        let dir = TestDir::new("places-home");
        let home = home_in(&dir);
        assert_eq!(refused(&home, &home), Some(Place::Home));
        for name in PERSONAL {
            assert_eq!(
                refused(&home.join(name), &home),
                Some(Place::Personal(name)),
                "{name}"
            );
            let shouted = name.to_uppercase();
            assert!(refused(&home.join(&shouted), &home).is_some(), "{shouted}");
        }
        assert!(refused(&home.join("Desktop").join("."), &home).is_some());
    }

    /// FAILS if a normal project folder, or a folder inside the Desktop that
    /// is itself a project, is refused.
    #[test]
    fn a_normal_project_folder_is_accepted() {
        let dir = TestDir::new("places-normal");
        let home = home_in(&dir);
        for path in [
            home.join("Projects").join("shop"),
            home.join("Projects"),
            home.join("code"),
            home.join("Desktop").join("my-game"),
            home.join("OneDrive").join("work"),
            dir.path().join("elsewhere"),
        ] {
            assert_eq!(refused(&path, &home), None, "{path:?}");
        }
    }

    /// FAILS if a drive's top is taken for a project, or the folder holding the home folders.
    #[test]
    fn the_top_of_a_drive_is_refused() {
        let dir = TestDir::new("places-top");
        let home = home_in(&dir);
        let top = dir.path().ancestors().last().unwrap().to_path_buf();
        assert_eq!(refused(&top, &home), Some(Place::DriveTop), "{top:?}");
        assert_eq!(refused(Path::new("/"), &home), Some(Place::DriveTop));
        assert_eq!(
            refused(Path::new("/Users"), &home),
            Some(Place::HomesFolder)
        );
        assert_eq!(refused(Path::new("/home"), &home), Some(Place::HomesFolder));
        assert_eq!(
            refused(Path::new("/Volumes/Backup"), &home),
            Some(Place::DriveTop)
        );
    }

    /// FAILS if any home folder by its macOS or Linux shape, not only the one
    /// the system names, is accepted: another account's Desktop is as bad.
    #[test]
    fn a_home_by_its_unix_shape_is_refused_whoever_it_is() {
        let dir = TestDir::new("places-shape");
        let home = home_in(&dir);
        assert_eq!(
            refused(Path::new("/Users/someone"), &home),
            Some(Place::Home)
        );
        assert_eq!(
            refused(Path::new("/Users/someone/Desktop"), &home),
            Some(Place::Personal("Desktop"))
        );
        assert_eq!(
            refused(Path::new("/home/someone/downloads"), &home),
            Some(Place::Personal("Downloads"))
        );
        assert_eq!(
            refused(Path::new("/Users/someone/Library"), &home),
            Some(Place::Personal("Library"))
        );
        assert_eq!(
            refused(Path::new("/Users/someone/Projects/shop"), &home),
            None
        );
        assert!(refused(Path::new("/home/someone/OneDrive/Desktop"), &home).is_some());
    }

    /// The same on Windows paths: only a Windows path parses as one there.
    #[cfg(windows)]
    #[test]
    fn windows_paths_are_refused_by_their_shape() {
        let dir = TestDir::new("places-win");
        let home = home_in(&dir);
        for path in [
            r"C:\",
            r"D:\",
            r"C:/",
            r"C:\Users",
            r"C:\Users\ravik",
            r"C:\Users\ravik\Desktop",
            r"c:\users\RAVIK\desktop",
            r"C:\Users\ravik\Documents\",
            r"C:\Users\ravik\OneDrive\Desktop",
            r"\\?\C:\Users\ravik\Desktop",
            r"\\server\share",
        ] {
            assert!(refused(Path::new(path), &home).is_some(), "{path}");
        }
        for path in [
            r"C:\Users\ravik\Projects\shop",
            r"D:\Projects\watchman",
            r"C:\work",
        ] {
            assert_eq!(refused(Path::new(path), &home), None, "{path}");
        }
    }

    /// FAILS if a link to the Desktop passes for another folder, or the Desktop
    /// that is itself a link to a folder elsewhere is accepted at its target.
    #[cfg(unix)]
    #[test]
    fn symlinks_are_followed() {
        let dir = TestDir::new("places-link");
        let home = home_in(&dir);
        let real_desktop = dir.path().join("disk").join("Desk");
        std::fs::create_dir_all(&real_desktop).unwrap();
        std::os::unix::fs::symlink(&real_desktop, home.join("Desktop")).unwrap();
        // The folder the Desktop link points to is the Desktop.
        assert_eq!(
            refused(&real_desktop, &home),
            Some(Place::Personal("Desktop"))
        );
        // A link to the Desktop is the Desktop.
        let alias = dir.path().join("alias");
        std::os::unix::fs::symlink(home.join("Desktop"), &alias).unwrap();
        assert!(refused(&alias, &home).is_some());
        // A link to the home folder is the home folder.
        let to_home = dir.path().join("to-home");
        std::os::unix::fs::symlink(&home, &to_home).unwrap();
        assert_eq!(refused(&to_home, &home), Some(Place::Home));
        assert_eq!(
            refused(&to_home.join("Downloads"), &home),
            Some(Place::Personal("Downloads"))
        );
        // A link to an ordinary folder is accepted.
        let project = dir.path().join("projects").join("shop");
        std::fs::create_dir_all(&project).unwrap();
        let shortcut = dir.path().join("shortcut");
        std::os::unix::fs::symlink(&project, &shortcut).unwrap();
        assert_eq!(refused(&shortcut, &home), None);
    }

    fn folder_in(dir: &TestDir, name: &str, files: &[&str], folders: &[&str]) -> PathBuf {
        let root = dir.path().join(name);
        std::fs::create_dir_all(&root).unwrap();
        for folder in folders {
            std::fs::create_dir_all(root.join(folder)).unwrap();
        }
        for file in files {
            std::fs::write(root.join(file), "x").unwrap();
        }
        root
    }

    fn git(root: &Path, args: &[&str]) {
        let status = Command::new("git")
            .arg("-C")
            .arg(root)
            .args([
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "-c",
                "commit.gpgsign=false",
            ])
            .args(args)
            .output()
            .unwrap()
            .status;
        assert!(status.success(), "git {args:?}");
    }

    /// The owner, 2026-11-12: a folder with no code files and no code structure
    /// is a new project's start, even if it holds subfolders. FAILS if an empty
    /// folder, a folder of other folders, one with only documents or a fresh
    /// `git init`, is called existing.
    #[test]
    fn a_folder_with_no_code_is_a_new_projects_start() {
        let dir = TestDir::new("places-new");
        let home = home_in(&dir);
        let kind = |root: &Path| folder_kind_in(root, Some(&home));
        assert_eq!(kind(&folder_in(&dir, "empty", &[], &[])), FolderKind::New);
        assert_eq!(
            kind(&folder_in(
                &dir,
                "folders",
                &[],
                &["notes", "a/b/c", "docs", "design"]
            )),
            FolderKind::New
        );
        assert_eq!(
            kind(&folder_in(
                &dir,
                "docs",
                &["README.md", "idea.txt", "package.json"],
                &["docs"]
            )),
            FolderKind::New
        );
        let fresh = folder_in(&dir, "fresh", &[], &[]);
        git(&fresh, &["init"]);
        assert_eq!(kind(&fresh), FolderKind::New);
        // Code deeper down is another folder's business: the folder holds none of its own.
        assert_eq!(
            kind(&folder_in(&dir, "holder", &[], &["shop"])),
            FolderKind::New
        );
        std::fs::write(dir.path().join("holder").join("shop").join("main.py"), "x").unwrap();
        assert_eq!(kind(&dir.path().join("holder")), FolderKind::New);
        // One that can't be read is new, as for the engine.
        assert_eq!(kind(&dir.path().join("not-there")), FolderKind::New);
    }

    /// FAILS if a folder with a source file, a screen file, a code folder or git
    /// history is called new.
    #[test]
    fn a_folder_with_code_is_an_existing_project() {
        let dir = TestDir::new("places-existing");
        let home = home_in(&dir);
        let kind = |root: &Path| folder_kind_in(root, Some(&home));
        for (name, files, folders) in [
            ("py", vec!["main.py"], vec![]),
            ("rust", vec!["lib.rs"], vec![]),
            ("web", vec!["index.html"], vec![]),
            ("loud", vec!["APP.TSX"], vec![]),
            ("src", vec![], vec!["src"]),
            ("crates", vec![], vec!["Crates"]),
            ("mixed", vec!["README.md"], vec!["docs", "components"]),
        ] {
            assert_eq!(
                kind(&folder_in(&dir, name, &files, &folders)),
                FolderKind::Existing,
                "{name}"
            );
        }
        let history = folder_in(&dir, "history", &["notes.md"], &[]);
        git(&history, &["init"]);
        git(&history, &["commit", "--allow-empty", "-m", "first"]);
        assert_eq!(kind(&history), FolderKind::Existing);
    }

    /// FAILS if Desktop, home or a drive's top is called new or existing, or
    /// the words for the owner are lost.
    #[test]
    fn a_refused_place_is_said_to_be_refused() {
        let dir = TestDir::new("places-kind");
        let home = home_in(&dir);
        for place in [home.clone(), home.join("Desktop"), home.join("Downloads")] {
            assert!(
                matches!(
                    folder_kind_in(&place, Some(&home)),
                    FolderKind::Refused { .. }
                ),
                "{place:?}"
            );
        }
        let FolderKind::Refused { why } = folder_kind_in(&home.join("Desktop"), Some(&home)) else {
            panic!("the Desktop is refused");
        };
        assert_eq!(why, "your Desktop folder");
        let json = serde_json::to_string(&FolderKind::New).unwrap();
        assert_eq!(json, r#"{"kind":"new"}"#);
        let json = serde_json::to_string(&FolderKind::Refused { why: "x".into() }).unwrap();
        assert_eq!(json, r#"{"kind":"refused","why":"x"}"#);
    }

    /// FAILS if an agent can name a folder outside where its session started, the
    /// start folder itself, a file, or a refused place, as its project.
    #[test]
    fn a_subfolder_is_a_project_only_inside_the_start_folder() {
        let dir = TestDir::new("places-inside");
        let start = folder_in(&dir, "start", &["a.txt"], &["shop", "shop/sub", "docs"]);
        let outside = folder_in(&dir, "outside", &[], &[]);
        let inside = project_inside(&start, Path::new("shop")).unwrap();
        assert!(inside.ends_with("shop"));
        assert!(project_inside(&start, &start.join("shop").join("sub")).is_ok());
        assert!(project_inside(&start, &start).is_err());
        assert!(project_inside(&start, &outside).is_err());
        assert!(project_inside(&start, Path::new("../outside")).is_err());
        assert!(project_inside(&start, Path::new("shop/../../outside")).is_err());
        assert!(project_inside(&start, Path::new("a.txt")).is_err());
        assert!(project_inside(&start, Path::new("missing")).is_err());
    }

    /// FAILS if a link out of the start folder stands in for a folder inside it.
    #[cfg(unix)]
    #[test]
    fn a_link_out_of_the_start_folder_is_not_inside_it() {
        let dir = TestDir::new("places-inside-link");
        let start = folder_in(&dir, "start", &[], &[]);
        let outside = folder_in(&dir, "outside", &[], &[]);
        std::os::unix::fs::symlink(&outside, start.join("door")).unwrap();
        assert!(project_inside(&start, Path::new("door")).is_err());
    }

    /// FAILS if a name could leave the projects place, or is a name a system refuses.
    #[test]
    fn a_project_name_is_one_plain_folder_name() {
        assert_eq!(valid_project_name("  recipe-box ").unwrap(), "recipe-box");
        assert_eq!(valid_project_name("My shop 2").unwrap(), "My shop 2");
        assert_eq!(valid_project_name("v1.0").unwrap(), "v1.0");
        for bad in [
            "", "   ", "..", ".hidden", "-x", "a/b", "a\\b", "../x", "C:x", "a<b", "name.", "con",
            "CON.txt", "lpt1", "a\nb", "a\u{0}b",
        ] {
            assert!(valid_project_name(bad).is_err(), "{bad:?}");
        }
        assert!(valid_project_name(&"x".repeat(61)).is_err());
        assert!(valid_project_name(&"x".repeat(60)).is_ok());
    }

    /// FAILS if the new project's folder is not made in the place, not a git
    /// repository, or if a folder that already holds files is touched.
    #[test]
    fn a_project_folder_is_made_with_git() {
        let dir = TestDir::new("places-make");
        let place = dir.path().join("Projects");
        let made = make_project_folder(&place, "shop").unwrap();
        assert!(made.ends_with("shop"));
        assert!(made.is_dir());
        assert!(made.join(".git").exists(), "git init did not run");
        let again = make_project_folder(&place, "shop2").unwrap();
        assert!(again.join(".git").exists());
        std::fs::write(again.join("keep.txt"), "mine").unwrap();
        let error = make_project_folder(&place, "shop2").unwrap_err();
        assert!(error.contains("already holds files"), "{error}");
        assert_eq!(
            std::fs::read_to_string(again.join("keep.txt")).unwrap(),
            "mine"
        );
    }

    /// FAILS if a new project can go in the Desktop itself or the top of a drive.
    #[test]
    fn a_project_is_never_made_in_a_refused_place() {
        let top = std::env::temp_dir()
            .ancestors()
            .last()
            .unwrap()
            .to_path_buf();
        let error = make_project_folder(&top, "shop").unwrap_err();
        assert!(error.contains("can't go in"), "{error}");
        assert!(!top.join("shop").exists());
        if let Some(home) = system_home() {
            let error = make_project_folder(&home.join("Desktop"), "shop-never").unwrap_err();
            assert!(error.contains("can't go in"), "{error}");
            assert!(!home.join("Desktop").join("shop-never").exists());
        }
    }
}
