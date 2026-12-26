//! Cross-platform system clipboard read/write (macOS `pbpaste`/`pbcopy`, Windows
//! `Get-Clipboard`/`clip`, Linux `wl-paste`/`wl-copy` with `xclip` fallback). Zero `unsafe`.

#![deny(unsafe_code)]

use std::io::Write;
use std::process::{Command, Stdio};

fn hide_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

pub fn read_clipboard_text() -> Result<String, String> {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("powershell");
        cmd.args(["-NoProfile", "-Command", "Get-Clipboard -Raw"])
            .stdin(Stdio::null())
            .stderr(Stdio::null());
        hide_window(&mut cmd);
        let out = cmd.output().map_err(|e| e.to_string())?;
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    }
    #[cfg(target_os = "macos")]
    {
        let out = Command::new("pbpaste")
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .map_err(|e| e.to_string())?;
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    }
    #[cfg(target_os = "linux")]
    {
        let candidates = [
            ("wl-paste", &["--no-newline"][..]),
            ("xclip", &["-o", "-selection", "clipboard"][..]),
        ];
        for (bin, args) in candidates {
            if let Ok(out) = Command::new(bin)
                .args(args)
                .stdin(Stdio::null())
                .stderr(Stdio::null())
                .output()
                && out.status.success()
            {
                return Ok(String::from_utf8_lossy(&out.stdout).into_owned());
            }
        }
        Err("Install wl-clipboard or xclip to read clipboard on Linux.".into())
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        Err("Clipboard read is not supported on this OS.".into())
    }
}

pub fn write_clipboard_text(text: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        pipe_to_cmd("clip", &[], text)
    }
    #[cfg(target_os = "macos")]
    {
        return pipe_to_cmd("pbcopy", &[], text);
    }
    #[cfg(target_os = "linux")]
    {
        if pipe_to_cmd("wl-copy", &[], text).is_ok() {
            return Ok(());
        }
        return pipe_to_cmd("xclip", &["-selection", "clipboard"], text);
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = text;
        Err("Clipboard write is not supported on this OS.".into())
    }
}

fn pipe_to_cmd(bin: &str, args: &[&str], text: &str) -> Result<(), String> {
    let mut cmd = Command::new(bin);
    cmd.args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    hide_window(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(text.as_bytes());
    }
    let st = child.wait().map_err(|e| e.to_string())?;
    if !st.success() {
        return Err(format!("{bin} exited with an error."));
    }
    Ok(())
}

/// Reads a PNG image from the OS clipboard if present (`GAP-P1-11` pasteboard image support).
pub fn read_clipboard_image_png() -> Result<Option<Vec<u8>>, String> {
    #[cfg(windows)]
    {
        let tmp = std::env::temp_dir().join(format!(
            "watchman-clip-{}-{}.png",
            std::process::id(),
            crate::current_unix_ms()
        ));
        let ps_path = tmp.to_string_lossy().replace('\'', "''");
        let script = format!(
            "$ErrorActionPreference = 'Stop'; \
             Add-Type -AssemblyName System.Windows.Forms; \
             if ([System.Windows.Forms.Clipboard]::ContainsImage()) {{ \
               $img = [System.Windows.Forms.Clipboard]::GetImage(); \
               $img.Save('{ps_path}', [System.Drawing.Imaging.ImageFormat]::Png); \
               $img.Dispose(); \
               Write-Output 'OK' \
             }}"
        );
        let mut cmd = Command::new("powershell");
        cmd.args(["-NoProfile", "-STA", "-Command", &script])
            .stdin(Stdio::null())
            .stderr(Stdio::null());
        hide_window(&mut cmd);
        let out = cmd.output().map_err(|e| e.to_string())?;
        let ok = out.status.success() && String::from_utf8_lossy(&out.stdout).trim() == "OK";
        if ok && tmp.is_file() {
            let bytes = std::fs::read(&tmp).map_err(|e| e.to_string())?;
            let _ = std::fs::remove_file(&tmp);
            if !bytes.is_empty() {
                return Ok(Some(bytes));
            }
        }
        let _ = std::fs::remove_file(&tmp);
        Ok(None)
    }
    #[cfg(target_os = "macos")]
    {
        let tmp = std::env::temp_dir().join(format!(
            "watchman-clip-{}-{}.png",
            std::process::id(),
            crate::current_unix_ms()
        ));
        let escaped = tmp
            .to_string_lossy()
            .replace('\\', "\\\\")
            .replace('"', "\\\"");
        let script = format!(
            "try\nset d to the clipboard as «class PNGf»\nset f to open for access POSIX file \"{escaped}\" with write permission\nwrite d to f\nclose access f\nreturn \"OK\"\nend try"
        );
        let out = Command::new("osascript")
            .args(["-e", &script])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .map_err(|e| e.to_string())?;
        if out.status.success()
            && String::from_utf8_lossy(&out.stdout).trim() == "OK"
            && tmp.is_file()
        {
            let bytes = std::fs::read(&tmp).map_err(|e| e.to_string())?;
            let _ = std::fs::remove_file(&tmp);
            if !bytes.is_empty() {
                return Ok(Some(bytes));
            }
        }
        let _ = std::fs::remove_file(&tmp);
        Ok(None)
    }
    #[cfg(target_os = "linux")]
    {
        for (bin, args) in [
            ("wl-paste", &["-t", "image/png"][..]),
            ("xclip", &["-o", "-selection", "clipboard", "-t", "image/png"][..]),
        ] {
            if let Ok(out) = Command::new(bin)
                .args(args)
                .stdin(Stdio::null())
                .stderr(Stdio::null())
                .output()
                && out.status.success()
                && out.stdout.starts_with(b"\x89PNG")
            {
                return Ok(Some(out.stdout));
            }
        }
        Ok(None)
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        Ok(None)
    }
}

/// Reads copied file paths from the OS clipboard (`GAP-P1-11` file drop list).
pub fn read_clipboard_files() -> Result<Vec<String>, String> {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("powershell");
        cmd.args([
            "-NoProfile",
            "-STA",
            "-Command",
            "Get-Clipboard -Format FileDropList | ForEach-Object { $_.FullName }",
        ])
        .stdin(Stdio::null())
        .stderr(Stdio::null());
        hide_window(&mut cmd);
        let out = cmd.output().map_err(|e| e.to_string())?;
        Ok(String::from_utf8_lossy(&out.stdout)
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .collect())
    }
    #[cfg(not(windows))]
    {
        Ok(Vec::new())
    }
}
