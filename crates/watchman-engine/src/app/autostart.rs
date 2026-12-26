//! Cross-platform login autostart (macOS LaunchAgent + Windows Run key + Linux XDG autostart).
//! Pure Rust, zero `unsafe`.

#![deny(unsafe_code)]

use std::path::PathBuf;
#[cfg(windows)]
use std::process::{Command, Stdio};

#[cfg(windows)]
const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
#[cfg(windows)]
const VALUE_NAME: &str = "Watchman";

#[cfg(target_os = "macos")]
const MAC_PLIST_NAME: &str = "ai.incord.watchman.plist";
#[cfg(target_os = "linux")]
const LINUX_DESKTOP_NAME: &str = "watchman.desktop";

pub fn autostart_entry_path() -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from)?;
    #[cfg(target_os = "macos")]
    {
        return Some(home.join("Library/LaunchAgents").join(MAC_PLIST_NAME));
    }
    #[cfg(target_os = "linux")]
    {
        let xdg = std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".config"));
        return Some(xdg.join("autostart").join(LINUX_DESKTOP_NAME));
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = home;
        None
    }
}

/// Renders the macOS LaunchAgent XML plist for `exe_path`.
pub fn render_macos_launch_agent_plist(exe_path: &str) -> String {
    let esc = exe_path
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>ai.incord.watchman</string>
  <key>ProgramArguments</key><array><string>{esc}</string></array>
  <key>RunAtLoad</key><true/>
</dict></plist>
"#
    )
}

/// Renders the Linux XDG `.desktop` autostart file for `exe_path`.
pub fn render_linux_autostart_desktop(exe_path: &str) -> String {
    let quoted = exe_path.replace('"', "\\\"");
    format!(
        "[Desktop Entry]\nType=Application\nName=Watchman\nExec=\"{quoted}\"\nX-GNOME-Autostart-enabled=true\n"
    )
}

pub fn is_autostart_enabled() -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        Command::new("reg")
            .args(["query", RUN_KEY, "/v", VALUE_NAME])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .status()
            .is_ok_and(|s| s.success())
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        autostart_entry_path().is_some_and(|p| p.is_file())
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        false
    }
}

/// If login autostart is enabled on Windows and still points to an obsolete or missing binary
/// (e.g. an older `watchman-desktop.exe` or `target\debug\` build while a packaged `watchman.exe`
/// is now running), rewrite the Run key to the current executable path so stale builds never
/// auto-launch on login.
pub fn sync_autostart_if_stale() {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let Ok(cur_exe) = std::env::current_exe() else {
            return;
        };
        let cur_lower = cur_exe.to_string_lossy().to_ascii_lowercase();
        // Never overwrite a real release/dist autostart entry with a `target\debug\` or test binary.
        if cur_lower.contains(r"\target\debug\") || cur_lower.contains(r"\deps\") {
            return;
        }
        let Ok(out) = Command::new("reg")
            .args(["query", RUN_KEY, "/v", VALUE_NAME])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .output()
        else {
            return;
        };
        if !out.status.success() {
            return;
        }
        let stdout = String::from_utf8_lossy(&out.stdout);
        let reg_val = stdout
            .lines()
            .find_map(|line| {
                let idx = line.find("REG_SZ")?;
                Some(line[idx + "REG_SZ".len()..].trim().trim_matches('"').to_string())
            })
            .unwrap_or_default();
        if reg_val.is_empty() {
            return;
        }
        let reg_lower = reg_val.to_ascii_lowercase();
        let points_to_old_name = reg_lower.ends_with("watchman-desktop.exe");
        let points_to_debug = reg_lower.contains(r"\target\debug\");
        let missing_on_disk = !std::path::Path::new(&reg_val).is_file();
        if (points_to_old_name || points_to_debug || missing_on_disk) && reg_lower != cur_lower
            && set_autostart_enabled(true).is_ok() {
                crate::app_log_line(
                    "autostart.heal",
                    &format!("old={reg_val} new={}", cur_exe.display()),
                );
            }
    }
}

pub fn set_autostart_enabled(enable: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = Command::new("reg");
        if enable {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let quoted = format!("\"{}\"", exe.display());
            cmd.args(["add", RUN_KEY, "/v", VALUE_NAME, "/t", "REG_SZ", "/d", &quoted, "/f"]);
        } else {
            cmd.args(["delete", RUN_KEY, "/v", VALUE_NAME, "/f"]);
        }
        let st = cmd
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .status()
            .map_err(|e| e.to_string())?;
        if enable && !st.success() {
            return Err("Could not register Windows autostart entry.".into());
        }
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        let p = autostart_entry_path().ok_or("HOME directory unavailable")?;
        if enable {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            if let Some(parent) = p.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            std::fs::write(&p, render_macos_launch_agent_plist(&exe.to_string_lossy()))
                .map_err(|e| e.to_string())?;
        } else if p.exists() {
            std::fs::remove_file(&p).map_err(|e| e.to_string())?;
        }
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        let p = autostart_entry_path().ok_or("HOME directory unavailable")?;
        if enable {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            if let Some(parent) = p.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            std::fs::write(&p, render_linux_autostart_desktop(&exe.to_string_lossy()))
                .map_err(|e| e.to_string())?;
        } else if p.exists() {
            std::fs::remove_file(&p).map_err(|e| e.to_string())?;
        }
        Ok(())
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = enable;
        Err("Autostart is not supported on this operating system.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_valid_macos_and_linux_autostart_entries() {
        let plist = render_macos_launch_agent_plist("/Applications/Watchman & Co.app/Watchman");
        assert!(plist.contains("ai.incord.watchman"));
        assert!(plist.contains("Watchman &amp; Co.app"));
        assert!(plist.contains("<key>RunAtLoad</key><true/>"));

        let desk = render_linux_autostart_desktop("/usr/local/bin/watchman");
        assert!(desk.contains("[Desktop Entry]"));
        assert!(desk.contains("Exec=\"/usr/local/bin/watchman\""));
    }
}
