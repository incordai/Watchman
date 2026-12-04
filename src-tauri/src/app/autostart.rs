// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Starting Watchman with the computer (Settings › General › Start with your
//! computer, and turned on once at the first launch by `src/app/systemSetup.ts`).
//!
//! Each system's own per-user mechanism, nothing that needs an administrator:
//! - Windows: a `Run` value under HKCU (removed by the uninstaller,
//!   `windows/hooks.nsh` NSIS_HOOK_PREUNINSTALL).
//! - macOS: a launch agent in `~/Library/LaunchAgents`.
//! - Linux: an XDG autostart entry in `~/.config/autostart`.
//!
//! The entry launches this executable with `AUTOSTART_ARG`, which lib.rs's
//! setup reads (`launched_at_login`) to open quietly: hidden to the tray on
//! Windows, minimized elsewhere. A debug build never registers itself: it
//! would start the developer's build at every login.

use std::path::{Path, PathBuf};

/// The argument the login entry launches Watchman with.
pub const AUTOSTART_ARG: &str = "--autostart";
/// The entry's name: the Run value, and the launch agent's and desktop entry's file stem.
#[cfg(windows)]
const RUN_VALUE: &str = "Watchman";
#[cfg(not(windows))]
const ENTRY_ID: &str = "ai.incord.watchman";

/// This launch came from the login entry.
pub fn launched_at_login() -> bool {
    std::env::args().any(|arg| arg == AUTOSTART_ARG)
}

/// The program the entry starts: the AppImage itself when running from one (its
/// mounted path changes every run), else this executable.
fn program() -> Result<PathBuf, String> {
    if let Some(image) = std::env::var_os("APPIMAGE").filter(|v| !v.is_empty()) {
        return Ok(PathBuf::from(image));
    }
    std::env::current_exe().map_err(|e| format!("Couldn't find Watchman's own program: {e}"))
}

#[tauri::command]
pub fn autostart_enabled() -> Result<bool, String> {
    platform::enabled()
}

#[tauri::command]
pub fn autostart_set(on: bool) -> Result<(), String> {
    if on && cfg!(debug_assertions) {
        return Err("Only an installed Watchman can start with your computer.".into());
    }
    if on {
        platform::enable(&program()?)
    } else {
        platform::disable()
    }
}

/// The `Run` value's command line: the program quoted, then the argument.
#[cfg_attr(not(windows), allow(dead_code))]
fn run_command(program: &Path) -> String {
    format!("\"{}\" {AUTOSTART_ARG}", program.display())
}

/// The launch agent: run the program with the argument at login.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn launch_agent_plist(label: &str, program: &Path) -> String {
    let escape = |s: &str| {
        s.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
    };
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>{}</string>
	<key>ProgramArguments</key>
	<array>
		<string>{}</string>
		<string>{AUTOSTART_ARG}</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
</dict>
</plist>
"#,
        escape(label),
        escape(&program.display().to_string()),
    )
}

/// The XDG autostart entry; `Exec` quotes the program as the desktop entry spec asks.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn desktop_entry(program: &Path) -> String {
    let mut quoted = String::new();
    for c in program.display().to_string().chars() {
        if matches!(c, '"' | '`' | '$' | '\\') {
            quoted.push('\\');
        }
        quoted.push(c);
    }
    format!(
        "[Desktop Entry]\nType=Application\nName=Watchman\nExec=\"{quoted}\" {AUTOSTART_ARG}\nX-GNOME-Autostart-enabled=true\n"
    )
}

#[cfg(not(windows))]
fn entry_file() -> Result<PathBuf, String> {
    let home = crate::dirs_home().ok_or("Couldn't find your home folder")?;
    #[cfg(target_os = "macos")]
    let dir = Path::new(&home).join("Library/LaunchAgents");
    #[cfg(not(target_os = "macos"))]
    let dir = std::env::var_os("XDG_CONFIG_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| Path::new(&home).join(".config"))
        .join("autostart");
    #[cfg(target_os = "macos")]
    let name = format!("{ENTRY_ID}.plist");
    #[cfg(not(target_os = "macos"))]
    let name = format!("{ENTRY_ID}.desktop");
    Ok(dir.join(name))
}

#[cfg(not(windows))]
mod platform {
    use super::*;

    pub fn enabled() -> Result<bool, String> {
        Ok(entry_file()?.is_file())
    }

    pub fn enable(program: &Path) -> Result<(), String> {
        let file = entry_file()?;
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir)
                .map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
        }
        #[cfg(target_os = "macos")]
        let body = launch_agent_plist(ENTRY_ID, program);
        #[cfg(not(target_os = "macos"))]
        let body = desktop_entry(program);
        std::fs::write(&file, body).map_err(|e| format!("Couldn't write {}: {e}", file.display()))
    }

    pub fn disable() -> Result<(), String> {
        let file = entry_file()?;
        match std::fs::remove_file(&file) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                Err(format!("Couldn't remove {}: {e}", file.display()))
            }
            _ => Ok(()),
        }
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegGetValueW, HKEY, HKEY_CURRENT_USER,
        KEY_READ, KEY_SET_VALUE, REG_OPTION_NON_VOLATILE, REG_SZ, RRF_RT_REG_SZ,
    };

    const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    struct Key(HKEY);
    impl Drop for Key {
        fn drop(&mut self) {
            unsafe { RegCloseKey(self.0) };
        }
    }

    fn open() -> Result<Key, String> {
        let mut key: HKEY = std::ptr::null_mut();
        let subkey = wide(RUN_KEY);
        let status = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                subkey.as_ptr(),
                0,
                std::ptr::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_READ | KEY_SET_VALUE,
                std::ptr::null(),
                &mut key,
                std::ptr::null_mut(),
            )
        };
        if status != ERROR_SUCCESS {
            return Err(format!(
                "Couldn't open your startup programs (error {status})"
            ));
        }
        Ok(Key(key))
    }

    pub fn enabled() -> Result<bool, String> {
        let key = open()?;
        let name = wide(RUN_VALUE);
        let mut bytes: u32 = 0;
        let status = unsafe {
            RegGetValueW(
                key.0,
                std::ptr::null(),
                name.as_ptr(),
                RRF_RT_REG_SZ,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut bytes,
            )
        };
        match status {
            ERROR_SUCCESS => Ok(true),
            ERROR_FILE_NOT_FOUND => Ok(false),
            _ => Err(format!(
                "Couldn't read your startup programs (error {status})"
            )),
        }
    }

    pub fn enable(program: &Path) -> Result<(), String> {
        let key = open()?;
        let name = wide(RUN_VALUE);
        let data = wide(&run_command(program));
        let status = unsafe {
            windows_sys::Win32::System::Registry::RegSetValueExW(
                key.0,
                name.as_ptr(),
                0,
                REG_SZ,
                data.as_ptr().cast(),
                (data.len() * 2) as u32,
            )
        };
        if status != ERROR_SUCCESS {
            return Err(format!(
                "Couldn't add Watchman to your startup programs (error {status})"
            ));
        }
        Ok(())
    }

    pub fn disable() -> Result<(), String> {
        let key = open()?;
        let name = wide(RUN_VALUE);
        let status = unsafe { RegDeleteValueW(key.0, name.as_ptr()) };
        if status != ERROR_SUCCESS && status != ERROR_FILE_NOT_FOUND {
            return Err(format!(
                "Couldn't remove Watchman from your startup programs (error {status})"
            ));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_run_value_quotes_a_program_path_with_spaces() {
        let program = Path::new(r"C:\Users\Some One\AppData\Local\Watchman\watchman.exe");
        assert_eq!(
            run_command(program),
            r#""C:\Users\Some One\AppData\Local\Watchman\watchman.exe" --autostart"#
        );
    }

    #[test]
    fn the_launch_agent_runs_the_program_at_login_with_its_path_escaped() {
        let plist = launch_agent_plist(
            "ai.incord.watchman",
            Path::new("/Applications/R&D <x>.app/Contents/MacOS/watchman"),
        );
        assert!(plist.contains(
            "<string>/Applications/R&amp;D &lt;x&gt;.app/Contents/MacOS/watchman</string>"
        ));
        assert!(plist.contains("<string>--autostart</string>"));
        assert!(plist.contains("<key>RunAtLoad</key>\n\t<true/>"));
    }

    #[test]
    fn the_desktop_entry_quotes_the_program_as_the_spec_asks() {
        let entry = desktop_entry(Path::new("/opt/my $apps/Watch\"man.AppImage"));
        assert!(entry.contains("Exec=\"/opt/my \\$apps/Watch\\\"man.AppImage\" --autostart\n"));
        assert!(entry.starts_with("[Desktop Entry]\nType=Application\n"));
    }

    #[cfg(debug_assertions)]
    #[test]
    fn a_debug_build_never_registers_itself() {
        assert!(autostart_set(true).is_err());
    }
}
