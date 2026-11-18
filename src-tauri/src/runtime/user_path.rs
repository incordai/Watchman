// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Putting `watchman-cli` on the user's PATH, and taking it off again.
//!
//! The Windows installer runs `watchman-cli path add` after it installs and
//! `watchman-cli path remove` before it uninstalls (`windows/hooks.nsh`), so a
//! new terminal finds `watchman-cli` by name. It is the user's own PATH
//! (`HKCU\Environment`), matching the per-user install, so no administrator
//! rights are needed.
//!
//! Written with the registry API on purpose: `setx` cuts PATH off at 1024
//! characters, and .NET's `SetEnvironmentVariable` can rewrite an expandable
//! value as a plain one, so `%USERPROFILE%\…` entries stop expanding. Here the
//! value keeps its type, only Watchman's own entry is added or removed, and
//! running windows are told the environment changed.
//!
//! On macOS and Linux this edits nothing (shell profiles are the user's own);
//! the command says where the binary is instead.

use std::path::Path;

/// `dir` added to the `;`-separated `path`, or `None` when it is already there.
pub fn path_with(path: &str, dir: &str) -> Option<String> {
    if entries(path).any(|entry| same_dir(entry, dir)) {
        return None;
    }
    let trimmed = path.trim_end_matches(';');
    Some(if trimmed.is_empty() {
        dir.to_string()
    } else {
        format!("{trimmed};{dir}")
    })
}

/// `path` without `dir`, or `None` when it was not there. Every other entry,
/// empty ones included, is kept exactly as it was.
pub fn path_without(path: &str, dir: &str) -> Option<String> {
    if !entries(path).any(|entry| same_dir(entry, dir)) {
        return None;
    }
    let kept: Vec<&str> = path
        .split(';')
        .filter(|entry| !same_dir(entry, dir))
        .collect();
    Some(kept.join(";"))
}

fn entries(path: &str) -> impl Iterator<Item = &str> {
    path.split(';').filter(|entry| !entry.trim().is_empty())
}

/// Windows compares folder names without case, with or without a trailing
/// separator, and with either slash.
fn same_dir(entry: &str, dir: &str) -> bool {
    let norm = |s: &str| {
        s.trim()
            .trim_end_matches(['\\', '/'])
            .replace('/', "\\")
            .to_lowercase()
    };
    !entry.trim().is_empty() && norm(entry) == norm(dir)
}

/// Whether the folder holding `watchman-cli` is on the user's PATH; adds or
/// removes it. Each returns a sentence for the CLI to print.
pub enum Change {
    Add,
    Remove,
    Status,
}

#[cfg(windows)]
pub fn apply(change: Change, dir: &Path) -> Result<String, String> {
    let dir = dir.to_string_lossy().to_string();
    let current = windows::read()?;
    let (value, kind) = current.unwrap_or_else(|| (String::new(), windows::DEFAULT_KIND));
    match change {
        Change::Status => Ok(if entries(&value).any(|entry| same_dir(entry, &dir)) {
            format!("{dir} is on your PATH")
        } else {
            format!("{dir} is not on your PATH")
        }),
        Change::Add => match path_with(&value, &dir) {
            None => Ok(format!("{dir} is already on your PATH")),
            Some(next) => {
                windows::write(&next, kind)?;
                Ok(format!(
                    "Added {dir} to your PATH; new terminals will find watchman-cli"
                ))
            }
        },
        Change::Remove => match path_without(&value, &dir) {
            None => Ok(format!("{dir} was not on your PATH")),
            Some(next) => {
                windows::write(&next, kind)?;
                Ok(format!("Removed {dir} from your PATH"))
            }
        },
    }
}

#[cfg(not(windows))]
pub fn apply(_change: Change, dir: &Path) -> Result<String, String> {
    Err(format!(
        "Only the Windows installer puts watchman-cli on PATH. Here, run it from {} or link it into a folder on your PATH.",
        dir.display()
    ))
}

#[cfg(windows)]
mod windows {
    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegGetValueW, RegOpenKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
        KEY_READ, KEY_SET_VALUE, REG_EXPAND_SZ, REG_VALUE_TYPE, RRF_NOEXPAND, RRF_RT_REG_EXPAND_SZ,
        RRF_RT_REG_SZ,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
    };

    /// A PATH Windows itself creates is expandable; one that does not exist yet is made so.
    pub const DEFAULT_KIND: REG_VALUE_TYPE = REG_EXPAND_SZ;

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
        let subkey = wide("Environment");
        let status = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                subkey.as_ptr(),
                0,
                KEY_READ | KEY_SET_VALUE,
                &mut key,
            )
        };
        if status != ERROR_SUCCESS {
            return Err(format!(
                "Couldn't open your environment settings (error {status})"
            ));
        }
        Ok(Key(key))
    }

    /// The user's PATH as stored, never expanded, with its type; `None` when there is none.
    pub fn read() -> Result<Option<(String, REG_VALUE_TYPE)>, String> {
        let key = open()?;
        let name = wide("Path");
        let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND;
        // Ask the size first, then read; grow once if it changed in between.
        for _ in 0..2 {
            let mut bytes: u32 = 0;
            let mut kind: REG_VALUE_TYPE = 0;
            let status = unsafe {
                RegGetValueW(
                    key.0,
                    std::ptr::null(),
                    name.as_ptr(),
                    flags,
                    &mut kind,
                    std::ptr::null_mut(),
                    &mut bytes,
                )
            };
            if status == ERROR_FILE_NOT_FOUND {
                return Ok(None);
            }
            if status != ERROR_SUCCESS {
                return Err(format!("Couldn't read your PATH (error {status})"));
            }
            let mut buf = vec![0u16; (bytes as usize).div_ceil(2) + 1];
            let mut size = (buf.len() * 2) as u32;
            let status = unsafe {
                RegGetValueW(
                    key.0,
                    std::ptr::null(),
                    name.as_ptr(),
                    flags,
                    &mut kind,
                    buf.as_mut_ptr().cast(),
                    &mut size,
                )
            };
            if status == ERROR_SUCCESS {
                let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
                return Ok(Some((String::from_utf16_lossy(&buf[..len]), kind)));
            }
            if status != windows_sys::Win32::Foundation::ERROR_MORE_DATA {
                return Err(format!("Couldn't read your PATH (error {status})"));
            }
        }
        Err("Your PATH kept changing while it was read; try again".into())
    }

    /// Writes the user's PATH with the type it had, then tells running
    /// windows (Explorer, so the terminals it starts) the environment changed.
    pub fn write(value: &str, kind: REG_VALUE_TYPE) -> Result<(), String> {
        let key = open()?;
        let name = wide("Path");
        let data = wide(value);
        let status = unsafe {
            RegSetValueExW(
                key.0,
                name.as_ptr(),
                0,
                kind,
                data.as_ptr().cast(),
                (data.len() * 2) as u32,
            )
        };
        if status != ERROR_SUCCESS {
            return Err(format!("Couldn't save your PATH (error {status})"));
        }
        let area = wide("Environment");
        let mut result = 0usize;
        // A window that does not answer within 5 s is skipped; the PATH is saved either way.
        unsafe {
            SendMessageTimeoutW(
                HWND_BROADCAST,
                WM_SETTINGCHANGE,
                0,
                area.as_ptr() as isize,
                SMTO_ABORTIFHUNG,
                5000,
                &mut result,
            )
        };
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adds_the_folder_once_and_keeps_everything_else() {
        assert_eq!(
            path_with(r"%USERPROFILE%\bin;C:\Tools", r"C:\Apps\Watchman").as_deref(),
            Some(r"%USERPROFILE%\bin;C:\Tools;C:\Apps\Watchman")
        );
        assert_eq!(
            path_with("C:\\Tools;", "C:\\W").as_deref(),
            Some("C:\\Tools;C:\\W")
        );
        assert_eq!(path_with("", "C:\\W").as_deref(), Some("C:\\W"));
        // Already there, however it is spelled.
        assert_eq!(
            path_with(r"C:\Tools;c:\apps\watchman\", r"C:\Apps\Watchman"),
            None
        );
        assert_eq!(
            path_with("C:/Apps/Watchman;C:\\Tools", r"C:\Apps\Watchman"),
            None
        );
    }

    #[test]
    fn removes_only_the_folder_and_leaves_the_rest_as_it_was() {
        assert_eq!(
            path_without(
                r"%USERPROFILE%\bin;C:\Apps\Watchman;;C:\Tools",
                r"c:\apps\watchman\"
            )
            .as_deref(),
            Some(r"%USERPROFILE%\bin;;C:\Tools")
        );
        assert_eq!(
            path_without(r"C:\Apps\Watchman", r"C:\Apps\Watchman").as_deref(),
            Some("")
        );
        assert_eq!(path_without(r"C:\Tools", r"C:\Apps\Watchman"), None);
        // A folder whose name only starts the same is someone else's.
        assert_eq!(
            path_without(r"C:\Apps\Watchman2", r"C:\Apps\Watchman"),
            None
        );
    }
}
