//! 1:1 pure-Rust port of `D:\Projects\watchman\src-tauri\src\projects\project_places.rs`
//! and `D:\Projects\watchman\src\features\projects\model\newProject.ts`:
//! - Refuses drive tops, home folder, and personal folders (`Desktop`, `Downloads`, `Documents`, etc.)
//! - `default_projects_place()`: returns `~/Projects` (never Desktop, never Watchman's install dir)
//! - `valid_project_name()`: cross-platform valid folder name (Windows reserved names rejected)
//! - `create_project_folder(place, name)`: creates `<place>/<name>` safely + runs `git init`
//! - `resolve_project_subfolder(start, folder)`: verifies an existing subfolder inside `start`
//! - `new_project_session_instructions(place)`: prompt guidance for a project-less New Project session
//! - `extract_project_create_proposal(reply)`: extracts `[CREATE_PROJECT: name | summary]` if proposed

#![deny(unsafe_code)]

use std::path::{Component, Path, PathBuf};
use std::process::Command;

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

const HOMES_PARENT: [&str; 2] = ["users", "home"];

const CODE_FOLDERS: &[&str] = &[
    "src", "app", "apps", "lib", "libs", "crates", "packages", "cmd", "internal", "pkg",
    "backend", "frontend", "server", "client", "api", "web", "services", "tests", "components",
    "pages",
];

const CODE_KINDS: &[&str] = &[
    "rs", "ts", "tsx", "js", "jsx", "mjs", "cjs", "go", "java", "c", "h", "cpp", "hpp", "cc",
    "cxx", "hh", "swift", "kt", "kts", "cs", "dart", "php", "phtml", "scala", "sc", "groovy",
    "gradle", "m", "mm", "zig", "sol", "fs", "fsx", "py", "pyi", "sh", "bash", "zsh", "fish",
    "ps1", "psm1", "rb", "rake", "pl", "pm", "lua", "hs", "elm", "ex", "exs", "r", "jl", "nim",
    "cr", "erl", "clj", "cljs", "vb", "ml", "vue", "svelte", "astro", "html", "css", "scss",
    "less", "xaml", "qml",
];

const NAME_MAX: usize = 60;
const RESERVED: [&str; 22] = [
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
    "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RefusedPlace {
    DriveTop,
    HomesFolder,
    Home,
    Personal(&'static str),
    Synced(String),
}

impl RefusedPlace {
    pub fn describe(&self) -> String {
        match self {
            RefusedPlace::DriveTop => "the top of a drive".into(),
            RefusedPlace::HomesFolder => "the folder that holds the home folders".into(),
            RefusedPlace::Home => "your home folder".into(),
            RefusedPlace::Personal(name) => format!("your {name} folder"),
            RefusedPlace::Synced(name) => format!("your {name} folder"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProjectFolderKind {
    Refused { why: String },
    New,
    Existing,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectCreateProposal {
    pub name: String,
    pub summary: String,
}

fn system_home() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

fn expand_home(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~"
        && let Some(h) = system_home()
    {
        return h;
    }
    if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\"))
        && let Some(h) = system_home()
    {
        return h.join(rest);
    }
    PathBuf::from(trimmed)
}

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

/// Lexically cleans `.` and `..` components while preserving unresolved leading `..`
/// on relative paths so parent-directory targets are never collapsed into the working directory.
/// Topic: projects
fn clean(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => match out.components().next_back() {
                Some(Component::Normal(_)) => {
                    out.pop();
                }
                Some(Component::RootDir | Component::Prefix(_)) => {}
                None | Some(Component::ParentDir | Component::CurDir) => {
                    out.push(Component::ParentDir.as_os_str());
                }
            },
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn written(path: &Path) -> PathBuf {
    let expanded = match path.to_str() {
        Some(text) => expand_home(text),
        None => path.to_path_buf(),
    };
    clean(&strip_verbatim(expanded))
}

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

fn parts(path: &Path) -> Vec<String> {
    path.components()
        .map(|component| match component {
            Component::RootDir => "/".to_string(),
            other => other.as_os_str().to_string_lossy().to_lowercase(),
        })
        .collect()
}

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

fn synced(name: &str) -> bool {
    name.to_lowercase().starts_with("onedrive")
}

fn within_home(rest: &[String], original: &[String]) -> Option<RefusedPlace> {
    match rest {
        [] => Some(RefusedPlace::Home),
        [name] => personal(name)
            .map(RefusedPlace::Personal)
            .or_else(|| synced(name).then(|| RefusedPlace::Synced(original[0].clone()))),
        [sync, name] if synced(sync) => {
            personal(name).map(|_| RefusedPlace::Synced(format!("{} {}", original[0], original[1])))
        }
        _ => None,
    }
}

fn classify(resolved: &Path, home: Option<&Path>) -> Option<RefusedPlace> {
    let key = parts(resolved);
    let original: Vec<String> = resolved
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect();
    if key.is_empty() || is_top(&key) {
        return Some(RefusedPlace::DriveTop);
    }
    let skip = if key[0] == "/" {
        1
    } else if key.len() > 1 && key[1] == "/" {
        2
    } else {
        1
    };
    let below = &key[skip.min(key.len())..];
    if let [first] | [first, _] = below
        && key[0] == "/"
        && (first == "volumes" || first == "mnt")
    {
        return Some(RefusedPlace::DriveTop);
    }
    if let [first] = below
        && HOMES_PARENT.contains(&first.as_str())
    {
        return Some(RefusedPlace::HomesFolder);
    }
    if let [first, _, rest @ ..] = below
        && HOMES_PARENT.contains(&first.as_str())
    {
        let at = skip + 2;
        if let Some(place) = within_home(rest, &original[at.min(original.len())..]) {
            return Some(place);
        }
    }
    if let Some(home) = home {
        for h in [written(home), resolve(home)] {
            let home_key = parts(&h);
            if key.len() >= home_key.len() && key[..home_key.len()] == home_key[..] {
                let at = home_key.len();
                if let Some(place) = within_home(&key[at..], &original[at..]) {
                    return Some(place);
                }
            }
            for name in PERSONAL {
                let folder = h.join(name);
                if let Ok(real) = std::fs::canonicalize(&folder)
                    && parts(&strip_verbatim(real)) == key
                {
                    return Some(RefusedPlace::Personal(name));
                }
            }
        }
    }
    None
}

fn refused_in(path: &Path, home: Option<&Path>) -> Option<RefusedPlace> {
    let as_written = written(path);
    classify(&as_written, home).or_else(|| {
        let real = resolve(path);
        (real != as_written)
            .then(|| classify(&real, home))
            .flatten()
    })
}

pub fn refused_project_place(path: &str) -> Option<String> {
    refused_in(Path::new(path), system_home().as_deref()).map(|p| p.describe())
}

fn in_watchman_install_dir(target: &Path) -> bool {
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    let Some(dir) = exe.parent() else {
        return false;
    };
    let dir_real = resolve(dir);
    let tgt_real = resolve(target);
    tgt_real == dir_real || tgt_real.starts_with(&dir_real)
}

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
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        git.creation_flags(0x0800_0000);
    }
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

pub fn project_folder_kind(path: &str) -> ProjectFolderKind {
    let p = Path::new(path);
    if let Some(place) = refused_in(p, system_home().as_deref()) {
        return ProjectFolderKind::Refused {
            why: place.describe(),
        };
    }
    if is_blank(&resolve(p)) {
        ProjectFolderKind::New
    } else {
        ProjectFolderKind::Existing
    }
}

/// The folder new projects go in until the owner picks another: `~/Projects`, never Desktop.
pub fn default_projects_place() -> Result<String, String> {
    let home = system_home().ok_or("Could not find your home folder")?;
    Ok(home.join("Projects").to_string_lossy().into_owned())
}

/// Ensures `default_projects_place()` exists on disk so a project-less New Project agent turn
/// has a clean, neutral working directory instead of ever touching an unrelated existing project.
pub fn ensure_default_projects_place() -> String {
    if let Ok(place) = default_projects_place() {
        let p = Path::new(&place);
        if !p.exists() {
            let _ = std::fs::create_dir_all(p);
        }
        if p.is_dir() {
            return place;
        }
    }
    system_home()
        .map(|h| h.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Validates a new project's folder name (`project_places.rs` + `newProject.ts` 1:1).
pub fn valid_project_name(name: &str) -> Result<String, String> {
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
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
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

/// Creates `<place>/<name>` safely, runs `git init`, and returns its canonical path.
pub fn create_project_folder(place: &str, name: &str) -> Result<String, String> {
    let name = valid_project_name(name)?;
    if let Some(refused) = refused_project_place(place) {
        return Err(format!(
            "New projects can't go in {refused}. Pick another folder for them."
        ));
    }
    let expanded = resolve(Path::new(place));
    if in_watchman_install_dir(&expanded) {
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
            let _ = std::fs::remove_dir(&target);
        }
        return Err(error);
    }
    Ok(target.to_string_lossy().into_owned())
}

/// Parsed remote Git/GitHub URL ready for cloning into a project folder.
/// Topic: add project dialog
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedGitCloneUrl {
    /// Canonical clone URL passed to `git clone -- <clone_url> <target>`.
    pub clone_url: String,
    /// Clean folder name derived from the repository name.
    pub suggested_folder_name: String,
}

/// Parses GitHub `owner/repo` shorthand (with optional `.git`) into a canonical HTTPS clone URL.
/// Topic: add project dialog
fn parse_github_shorthand(input: &str) -> Result<ParsedGitCloneUrl, String> {
    let trimmed = input.trim_matches('/');
    let parts: Vec<&str> = trimmed.split('/').collect();
    let valid_segments = parts.len() == 2
        && parts.iter().all(|seg| {
            !seg.is_empty()
                && !matches!(*seg, "." | "..")
                && seg
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        });
    if !valid_segments {
        return Err(
            "Enter a GitHub link like https://github.com/owner/repo, git@github.com:owner/repo.git, or owner/repo."
                .into(),
        );
    }
    let owner = parts[0];
    let repo_raw = parts[1].strip_suffix(".git").unwrap_or(parts[1]);
    let folder = valid_project_name(repo_raw)?;
    Ok(ParsedGitCloneUrl {
        clone_url: format!("https://github.com/{owner}/{repo_raw}.git"),
        suggested_folder_name: folder,
    })
}

/// Parses an SCP-style SSH Git URL (`git@host:owner/repo.git`) and derives its folder name.
/// Topic: add project dialog
fn parse_scp_ssh_clone_url(input: &str) -> Result<ParsedGitCloneUrl, String> {
    let Some((user_host, path_part)) = input.split_once(':') else {
        return Err("Invalid SSH Git URL (expected git@host:owner/repo.git).".into());
    };
    if user_host.is_empty() || path_part.trim_matches('/').is_empty() {
        return Err("Invalid SSH Git URL (expected git@host:owner/repo.git).".into());
    }
    let repo_seg = path_part
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .unwrap_or("");
    let repo_name = repo_seg.strip_suffix(".git").unwrap_or(repo_seg);
    let folder = valid_project_name(repo_name)?;
    Ok(ParsedGitCloneUrl {
        clone_url: input.to_string(),
        suggested_folder_name: folder,
    })
}

/// Parses a standard `https://`, `http://`, or `ssh://` Git URL and normalizes GitHub web links.
/// Topic: add project dialog
fn parse_standard_clone_url(input: &str) -> Result<ParsedGitCloneUrl, String> {
    let (scheme, after_scheme) = input
        .split_once("://")
        .ok_or_else(|| "Enter a valid https://, ssh://, or git@ repository URL.".to_string())?;
    let scheme_lc = scheme.to_ascii_lowercase();
    if !matches!(scheme_lc.as_str(), "https" | "http" | "ssh") {
        return Err(format!(
            "Unsupported URL scheme '{scheme}'. Use https://, ssh://, or git@."
        ));
    }
    let clean_after = after_scheme
        .split(['?', '#'])
        .next()
        .unwrap_or(after_scheme)
        .trim_end_matches('/');
    let Some((host, path_part)) = clean_after.split_once('/') else {
        return Err("Repository URL is missing the owner and repository name.".into());
    };
    if host.is_empty() || path_part.is_empty() {
        return Err("Repository URL is missing the owner and repository name.".into());
    }

    let host_lc = host.to_ascii_lowercase();
    let segments: Vec<&str> = path_part.split('/').filter(|s| !s.is_empty()).collect();
    if segments.is_empty() {
        return Err("Repository URL is missing the repository name.".into());
    }

    // Normalize GitHub web URLs (including `/tree/...`, `/blob/...`, `/issues`, `/pull/...`).
    if (host_lc == "github.com" || host_lc == "www.github.com") && segments.len() >= 2 {
        let owner = segments[0];
        let repo_raw = segments[1].strip_suffix(".git").unwrap_or(segments[1]);
        let folder = valid_project_name(repo_raw)?;
        return Ok(ParsedGitCloneUrl {
            clone_url: format!("https://github.com/{owner}/{repo_raw}.git"),
            suggested_folder_name: folder,
        });
    }

    let last = segments.last().copied().unwrap_or("");
    let repo_name = last.strip_suffix(".git").unwrap_or(last);
    let folder = valid_project_name(repo_name)?;
    Ok(ParsedGitCloneUrl {
        clone_url: format!("{scheme_lc}://{host}/{path_part}"),
        suggested_folder_name: folder,
    })
}

/// Validates and normalizes a GitHub or Git repository URL (or `owner/repo` shorthand)
/// into a safe clone URL and suggested folder name, rejecting option injection and local paths.
/// Topic: add project dialog
pub fn parse_github_clone_url(raw: &str) -> Result<ParsedGitCloneUrl, String> {
    let input = raw.trim();
    if input.is_empty() {
        return Err("Paste a GitHub or Git repository link.".into());
    }
    if input.starts_with('-') {
        return Err("Repository URL cannot start with '-'.".into());
    }
    if input.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Repository URL cannot contain spaces or line breaks.".into());
    }
    let lower = input.to_ascii_lowercase();
    if lower.starts_with("file:") || lower.starts_with("ext::") {
        return Err("Only remote GitHub / HTTPS / SSH Git URLs are allowed.".into());
    }
    if !input.contains("://") && !input.contains('@') && !input.contains(':') && !input.contains('\\')
    {
        return parse_github_shorthand(input);
    }
    if !input.contains("://") && input.contains('@') {
        return parse_scp_ssh_clone_url(input);
    }
    parse_standard_clone_url(input)
}

/// Runs `git clone -- <clone_url> <target>` non-interactively, optionally authenticating HTTPS GitHub clones via `gh`.
/// Topic: add project dialog
fn run_git_clone(clone_url: &str, target: &Path, use_gh_credential: bool) -> Result<(), String> {
    let mut command = Command::new("git");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    if use_gh_credential {
        command
            .arg("-c")
            .arg("credential.helper=")
            .arg("-c")
            .arg("credential.helper=!gh auth git-credential");
    }
    let output = command
        .arg("clone")
        .arg("--")
        .arg(clone_url)
        .arg(target)
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .map_err(|error| format!("Could not run git to clone the repository: {error}"))?;
    if output.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        Err(if detail.is_empty() {
            "git clone failed.".into()
        } else {
            format!("git clone failed: {detail}")
        })
    }
}

/// Clones a remote GitHub / Git repository into `<place>/<folder_name>` safely,
/// enforcing the same folder rules as [`create_project_folder`], and returns the cloned path.
/// Topic: add project dialog
pub fn clone_project_from_git(
    raw_url: &str,
    place: &str,
    folder_name_override: Option<&str>,
) -> Result<String, String> {
    let parsed = parse_github_clone_url(raw_url)?;
    let chosen_name = folder_name_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&parsed.suggested_folder_name);
    let name = valid_project_name(chosen_name)?;
    if let Some(refused) = refused_project_place(place) {
        return Err(format!(
            "Projects can't go in {refused}. Pick another folder for them."
        ));
    }
    let expanded = resolve(Path::new(place));
    if in_watchman_install_dir(&expanded) {
        return Err("Projects can't go in Watchman's own install folder.".into());
    }
    std::fs::create_dir_all(&expanded)
        .map_err(|error| format!("Could not make the folder {}: {error}", expanded.display()))?;
    let target = resolve(&expanded).join(&name);
    if target.exists() {
        let empty = target.is_dir()
            && std::fs::read_dir(&target)
                .map(|mut entries| entries.next().is_none())
                .unwrap_or(false);
        if !empty {
            return Err(format!(
                "A folder named {name} already holds files in {}. Pick another folder name.",
                expanded.display()
            ));
        }
    }

    if let Err(first_err) = run_git_clone(&parsed.clone_url, &target, false) {
        let is_https_github = parsed.clone_url.starts_with("https://github.com/");
        let cloned_via_gh =
            is_https_github && run_git_clone(&parsed.clone_url, &target, true).is_ok();
        if !cloned_via_gh {
            if target.is_dir()
                && std::fs::read_dir(&target)
                    .map(|mut e| e.next().is_none())
                    .unwrap_or(false)
            {
                let _ = std::fs::remove_dir(&target);
            }
            return Err(first_err);
        }
    }

    Ok(target.to_string_lossy().into_owned())
}

/// Verifies that `folder` is an existing subfolder inside `start` and not a refused place.
pub fn resolve_project_subfolder(start: &str, folder: &str) -> Result<String, String> {
    let start_p = resolve(Path::new(start));
    let raw = Path::new(folder);
    let target = if raw.is_absolute() {
        resolve(raw)
    } else {
        resolve(&start_p.join(raw))
    };
    if !target.is_dir() {
        return Err(format!("{} is not a folder", target.display()));
    }
    if target == start_p || !target.starts_with(&start_p) {
        return Err(format!(
            "{} is not a folder inside {}, where this session started",
            target.display(),
            start_p.display()
        ));
    }
    if let Some(refused) = refused_project_place(&target.to_string_lossy()) {
        return Err(format!("{} is {refused}, never a project", target.display()));
    }
    if in_watchman_install_dir(&target) {
        return Err("Watchman's own install folder can't be a project.".into());
    }
    Ok(target.to_string_lossy().into_owned())
}

/// Derives a clean default folder slug from the owner's first message in a New Project session.
pub fn suggest_project_folder_name(prompt: &str) -> String {
    let stop: &[&str] = &[
        "i", "want", "to", "create", "crat", "build", "make", "a", "an", "the", "new", "project",
        "for", "me", "please", "with", "in", "using", "app", "let", "lets", "start",
    ];
    let words: Vec<String> = prompt
        .split(|c: char| !c.is_ascii_alphanumeric())
        .map(|w| w.to_ascii_lowercase())
        .filter(|w| w.len() >= 2 && !stop.contains(&w.as_str()))
        .take(4)
        .collect();
    if words.is_empty() {
        "new-project".into()
    } else {
        let joined = words.join("-");
        joined.chars().take(40).collect()
    }
}

/// Instructions prepended ONLY on project-less "New project" sessions (`newProject.ts` 1:1).
/// Proposes the dedicated folder FIRST before any product questions so nothing is lost across
/// moving into the new folder and `inmem`'s Document Gate runs inside the real project folder.
pub fn new_project_session_instructions(projects_place: &str) -> String {
    format!(
        "<new_project_session>\n\
This session was started as a BRAND-NEW PROJECT with NO existing repository attached.\n\
- NEVER inspect, edit, or create files inside `{projects_place}` or any other open project folder.\n\
- Confirm where the new project will live FIRST, BEFORE asking product questions or writing any code, so nothing agreed is lost when Watchman moves this session into the new project folder.\n\
- Output a single directive line on its own line in this exact format (Watchman hides this tag from the user and opens the New Project dialog automatically):\n\
  [CREATE_PROJECT: <folder-name> | <one-line summary of the project>]\n\
- Follow it with 1 short friendly sentence confirming the proposed project name and folder (`{projects_place}\\<folder-name>`) and letting the user know Watchman will create it with git initialized once they confirm.\n\
</new_project_session>"
    )
}

/// Strips internal `[CREATE_PROJECT: ...]` directive tags so they NEVER render raw in the UI.
pub fn strip_project_create_directives(text: &str) -> String {
    if !text.contains("[CREATE_PROJECT:") {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("[CREATE_PROJECT:") {
        out.push_str(&rest[..start]);
        let after = &rest[start + "[CREATE_PROJECT:".len()..];
        if let Some(end) = after.find(']') {
            rest = &after[end + 1..];
            if let Some(r) = rest.strip_prefix("\r\n") {
                rest = r;
            } else if let Some(r) = rest.strip_prefix('\n') {
                rest = r;
            }
        } else {
            // Incomplete streaming tag at end of buffer — hide while streaming.
            rest = "";
            break;
        }
    }
    out.push_str(rest);
    out.trim_start_matches(['\r', '\n']).to_string()
}

/// Extracts `[CREATE_PROJECT: name | summary]` from an assistant reply when present.
pub fn extract_project_create_proposal(text: &str) -> Option<ProjectCreateProposal> {
    let start = text.find("[CREATE_PROJECT:")?;
    let rest = &text[start + "[CREATE_PROJECT:".len()..];
    let end = rest.find(']')?;
    let inner = rest[..end].trim();
    if inner.is_empty() {
        return None;
    }
    let (raw_name, raw_summary) = inner
        .split_once('|')
        .map(|(n, s)| (n.trim(), s.trim()))
        .unwrap_or((inner, ""));
    let valid_name = valid_project_name(raw_name).ok()?;
    Some(ProjectCreateProposal {
        name: valid_name,
        summary: raw_summary.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_home_desktop_and_drive_tops() {
        let tmp = std::env::temp_dir().join("watchman-places-test-home");
        let home = tmp.join("people").join("ravi");
        let _ = std::fs::create_dir_all(&home);
        assert_eq!(refused_in(&home, Some(&home)), Some(RefusedPlace::Home));
        assert_eq!(
            refused_in(&home.join("Desktop"), Some(&home)),
            Some(RefusedPlace::Personal("Desktop"))
        );
        assert_eq!(
            refused_in(Path::new("/"), Some(&home)),
            Some(RefusedPlace::DriveTop)
        );
        assert_eq!(
            refused_in(&home.join("Projects").join("pool-game"), Some(&home)),
            None
        );
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn creates_project_folder_with_git_init_and_extracts_proposal() {
        assert!(valid_project_name("pool-game").is_ok());
        assert!(valid_project_name("CON").is_err());
        assert!(valid_project_name("..bad").is_err());
        let prop = extract_project_create_proposal(
            "Great idea!\n[CREATE_PROJECT: pool-game-2p | 2-player & CPU HTML5 billiards game]\nWhich mode?",
        )
        .expect("proposal parsed");
        assert_eq!(prop.name, "pool-game-2p");
        assert!(prop.summary.contains("billiards"));

        let base = std::env::temp_dir().join(format!(
            "wm-create-proj-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        ));
        let created = create_project_folder(&base.to_string_lossy(), "pool-game").expect("created");
        assert!(Path::new(&created).join(".git").exists());
        let _ = std::fs::remove_dir_all(&base);
    }

    /// Verifies GitHub HTTPS, web subpath, SSH, and shorthand URL parsing plus safety rejections.
    /// Topic: tests
    #[test]
    fn parses_github_urls_and_rejects_option_injection() {
        let https = parse_github_clone_url("https://github.com/incordai/Watchman").expect("https");
        assert_eq!(https.clone_url, "https://github.com/incordai/Watchman.git");
        assert_eq!(https.suggested_folder_name, "Watchman");

        let tree = parse_github_clone_url("https://github.com/incordai/Watchman/tree/main")
            .expect("tree url");
        assert_eq!(tree.clone_url, "https://github.com/incordai/Watchman.git");
        assert_eq!(tree.suggested_folder_name, "Watchman");

        let ssh = parse_github_clone_url("git@github.com:incordai/Watchman.git").expect("ssh");
        assert_eq!(ssh.clone_url, "git@github.com:incordai/Watchman.git");
        assert_eq!(ssh.suggested_folder_name, "Watchman");

        let short = parse_github_clone_url("incordai/Watchman").expect("shorthand");
        assert_eq!(short.clone_url, "https://github.com/incordai/Watchman.git");
        assert_eq!(short.suggested_folder_name, "Watchman");

        assert!(parse_github_clone_url("").is_err());
        assert!(parse_github_clone_url("--upload-pack=evil").is_err());
        assert!(parse_github_clone_url("file:///C:/secret").is_err());
        assert!(parse_github_clone_url("https://github.com/incordai/Watchman bad").is_err());
    }

    /// Verifies `clean` preserves unresolved leading `..` components on relative paths.
    /// Topic: tests
    #[test]
    fn clean_preserves_leading_parent_dirs_on_relative_paths() {
        assert_eq!(clean(Path::new("../projects")), PathBuf::from("../projects"));
        assert_eq!(
            clean(Path::new("../../a/b/../c")),
            PathBuf::from("../../a/c")
        );
        assert_eq!(clean(Path::new("a/b/../c")), PathBuf::from("a/c"));
    }
}
