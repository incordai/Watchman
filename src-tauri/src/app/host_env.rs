// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/// Project directory for new sessions — prefer cwd, else home.
#[tauri::command]
pub fn default_cwd() -> String {
    default_cwd_path()
}

/// `default_cwd`, also answered to a device (`runtime/desk.rs`): Watchman's
/// working folder, unless that is its own install folder, as it is when
/// started from the Start menu or a shortcut. That folder is no project, and a
/// new session there (the window's, or a phone's) would run its agent among
/// Watchman's own files; home is used instead.
pub(crate) fn default_cwd_path() -> String {
    if let Ok(cwd) = std::env::current_dir() {
        if !in_watchman_install_dir(&cwd) && !is_filesystem_root(&cwd) {
            return crate::fs::path_to_js(&cwd);
        }
    }
    dirs_home()
        .map(|home| crate::fs::path_to_js(std::path::Path::new(&home)))
        .unwrap_or_else(|| "~".into())
}

/// Whether `path` is the folder this Watchman runs from, or inside it: never
/// a session's folder. Also checked where a phone picks one (`runtime/agents.rs`
/// `agent_folder`), since a session there makes the memory engine register
/// Watchman's own folder as a project.
pub(crate) fn in_watchman_install_dir(path: &std::path::Path) -> bool {
    let install_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(std::path::Path::to_path_buf));
    inside_install_dir(path, install_dir.as_deref())
}

/// Whether `path` is the top of a drive (`/`, `C:\`). macOS starts an app opened from the
/// Dock, Finder or `open` with `/` as its working folder; that is no project, and a new
/// session there would run its agent over the whole disk.
fn is_filesystem_root(path: &std::path::Path) -> bool {
    path.parent().is_none()
}

/// Whether `cwd` is the folder Watchman runs from, or inside it.
fn inside_install_dir(cwd: &std::path::Path, install_dir: Option<&std::path::Path>) -> bool {
    let Some(install_dir) = install_dir else {
        return false;
    };
    match (
        std::fs::canonicalize(cwd),
        std::fs::canonicalize(install_dir),
    ) {
        (Ok(cwd), Ok(install_dir)) => cwd.starts_with(install_dir),
        _ => false,
    }
}

#[tauri::command]
pub fn home_dir() -> String {
    home_dir_path()
}

/// `home_dir`, also answered to a device (`runtime/desk.rs`).
pub(crate) fn home_dir_path() -> String {
    dirs_home()
        .map(|home| crate::fs::path_to_js(std::path::Path::new(&home)))
        .unwrap_or_else(|| "~".into())
}

pub(crate) struct PasswdIdentity {
    pub home: String,
    pub user: String,
    pub shell: String,
}

pub(crate) fn dirs_home() -> Option<String> {
    #[cfg(windows)]
    let keys = ["USERPROFILE", "HOME"];
    #[cfg(not(windows))]
    let keys = ["HOME", "USERPROFILE"];
    for key in keys {
        if let Some(home) = std::env::var_os(key) {
            let home = home.to_string_lossy().into_owned();
            if !home.is_empty() {
                return Some(home);
            }
        }
    }
    match (std::env::var("HOMEDRIVE"), std::env::var("HOMEPATH")) {
        (Ok(drive), Ok(path)) if !drive.is_empty() && !path.is_empty() => {
            Some(format!("{drive}{path}"))
        }
        _ => passwd_identity().map(|id| id.home),
    }
}

/// Hide the console window that Windows allocates for GUI-spawned children.
pub(crate) fn hide_window_console(cmd: &mut std::process::Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(WINDOWS_BACKGROUND_CREATION_FLAGS);
    }
    let _ = cmd;
}

#[cfg(windows)]
const WINDOWS_BACKGROUND_CREATION_FLAGS: u32 = 0x0800_0000; // CREATE_NO_WINDOW

/// Finder-launched .app bundles often omit HOME/USER/SHELL. Fall back to the
/// passwd database so harness CLIs still find `~/.fx` and the login keychain.
pub(crate) fn passwd_identity() -> Option<PasswdIdentity> {
    #[cfg(unix)]
    {
        let uid = unsafe { libc::getuid() };
        let mut buf = vec![0u8; 4096];
        let mut pwd = unsafe { std::mem::zeroed::<libc::passwd>() };
        let mut result = std::ptr::null_mut::<libc::passwd>();
        let rc = unsafe {
            libc::getpwuid_r(
                uid,
                &mut pwd,
                buf.as_mut_ptr() as *mut libc::c_char,
                buf.len(),
                &mut result,
            )
        };
        if rc != 0 || result.is_null() {
            return None;
        }
        unsafe {
            let user = std::ffi::CStr::from_ptr(pwd.pw_name)
                .to_string_lossy()
                .into_owned();
            let home = std::ffi::CStr::from_ptr(pwd.pw_dir)
                .to_string_lossy()
                .into_owned();
            let shell = std::ffi::CStr::from_ptr(pwd.pw_shell)
                .to_string_lossy()
                .into_owned();
            if user.is_empty() || home.is_empty() {
                return None;
            }
            Some(PasswdIdentity { home, user, shell })
        }
    }
    #[cfg(not(unix))]
    {
        None
    }
}

#[cfg(test)]
mod default_cwd_tests {
    use super::{inside_install_dir, is_filesystem_root};

    /// An app opened from the Dock or `open` starts in `/`, which is no project.
    /// FAILS if a drive's top is taken for a project folder, or a real folder is not.
    #[test]
    fn the_top_of_a_drive_is_never_a_sessions_default() {
        assert!(is_filesystem_root(std::path::Path::new("/")));
        let here = std::env::temp_dir();
        assert!(!is_filesystem_root(&here));
        let top = here.ancestors().last().unwrap().to_path_buf();
        assert!(is_filesystem_root(&top), "{top:?}");
    }

    #[test]
    fn the_install_folder_is_never_a_sessions_default() {
        let root = std::env::temp_dir().join(format!("wm-cwd-{}", std::process::id()));
        let install = root.join("Watchman");
        let project = root.join("project");
        std::fs::create_dir_all(install.join("resources")).unwrap();
        std::fs::create_dir_all(&project).unwrap();
        assert!(inside_install_dir(&install, Some(&install)));
        assert!(inside_install_dir(
            &install.join("resources"),
            Some(&install)
        ));
        assert!(!inside_install_dir(&project, Some(&install)));
        assert!(!inside_install_dir(&root, Some(&install)));
        assert!(!inside_install_dir(&install, None));
        std::fs::remove_dir_all(&root).unwrap();
    }
}

#[cfg(all(test, windows))]
mod background_command_tests {
    use super::*;

    #[test]
    fn background_commands_keep_piped_output_and_exit_status() {
        assert_eq!(WINDOWS_BACKGROUND_CREATION_FLAGS, 0x0800_0000);

        let mut cmd = std::process::Command::new("cmd.exe");
        cmd.args(["/D", "/C", "(echo stdout)&(echo stderr 1>&2)&exit /b 7"]);
        hide_window_console(&mut cmd);

        let output = cmd.output().expect("background command should run");
        assert_eq!(output.status.code(), Some(7));
        assert!(String::from_utf8_lossy(&output.stdout).contains("stdout"));
        assert!(String::from_utf8_lossy(&output.stderr).contains("stderr"));
    }
}
