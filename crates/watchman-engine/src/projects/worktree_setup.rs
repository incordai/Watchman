//! Safe `.worktreeinclude` copy helper (`projects/worktree_include.rs` & `worktree_setup.rs` port).
//! Copies listed relative files from main checkout to new worktree; refuses path traversal.

#![deny(unsafe_code)]

use std::fs;
use std::path::{Component, Path};

fn is_safe_rel(rel: &str) -> bool {
    let p = Path::new(rel);
    !rel.is_empty()
        && !p.is_absolute()
        && p.components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
}

/// Reads `.worktreeinclude` (or `.incord/worktreeinclude`) patterns from `main_root`.
pub fn read_worktree_include_list(main_root: &Path) -> Vec<String> {
    for rel in [".incord/worktreeinclude", ".worktreeinclude"] {
        let p = main_root.join(rel);
        if let Ok(raw) = fs::read_to_string(p) {
            return raw
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty() && !l.starts_with('#') && is_safe_rel(l))
                .map(String::from)
                .collect();
        }
    }
    Vec::new()
}

/// Copies listed files from `main_root` into `worktree_root`, returning copied file count.
pub fn copy_worktree_includes(main_root: &Path, worktree_root: &Path) -> usize {
    let mut copied = 0usize;
    for rel in read_worktree_include_list(main_root) {
        let src = main_root.join(&rel);
        let dst = worktree_root.join(&rel);
        if !src.is_file() || dst.exists() {
            continue;
        }
        if let Some(parent) = dst.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if fs::copy(&src, &dst).is_ok() {
            copied += 1;
        }
    }
    copied
}

/// Links heavy dependency caches (`node_modules`, `.venv`, `venv`) from `main_root` into
/// `worktree_root` without copying gigabytes (Windows NTFS junction / Unix symlink, `GAP-P1-11`).
pub fn link_worktree_dependencies(main_root: &Path, worktree_root: &Path) -> usize {
    let mut linked = 0usize;
    for dir_name in ["node_modules", ".venv", "venv"] {
        let src = main_root.join(dir_name);
        let dst = worktree_root.join(dir_name);
        if !src.is_dir() || dst.exists() {
            continue;
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // Pass paths exclusively via env vars so `&`, `%VAR%`, and quotes cannot inject shell commands.
            let status = std::process::Command::new("powershell.exe")
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    "New-Item -ItemType Junction -Path $env:WM_JUNC_DST -Target $env:WM_JUNC_SRC | Out-Null",
                ])
                .env("WM_JUNC_DST", &dst)
                .env("WM_JUNC_SRC", &src)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .creation_flags(0x0800_0000)
                .status();
            if status.is_ok_and(|s| s.success()) {
                linked += 1;
            }
        }
        #[cfg(unix)]
        {
            if std::os::unix::fs::symlink(&src, &dst).is_ok() {
                linked += 1;
            }
        }
    }
    linked
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_safe_worktree_includes_and_ignores_traversal() {
        let base = std::env::temp_dir().join(format!("watchman-wtinc-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let main = base.join("main");
        let wt = base.join("wt");
        fs::create_dir_all(&main).unwrap();
        fs::create_dir_all(&wt).unwrap();
        fs::write(main.join(".env.local"), "A=1").unwrap();
        fs::write(main.join(".worktreeinclude"), "# comment\n.env.local\n../escape\n").unwrap();
        let n = copy_worktree_includes(&main, &wt);
        assert_eq!(n, 1);
        assert_eq!(fs::read_to_string(wt.join(".env.local")).unwrap(), "A=1");

        fs::create_dir_all(main.join("node_modules/pkg")).unwrap();
        fs::write(main.join("node_modules/pkg/index.js"), "module.exports = 1;").unwrap();
        let linked = link_worktree_dependencies(&main, &wt);
        assert_eq!(linked, 1);
        assert!(wt.join("node_modules/pkg/index.js").is_file());
        let _ = fs::remove_dir_all(&base);
    }
}
