//! Local Mailpit server starter (`agent_email/local_server.rs`) & SMTP/IMAP server config validator.

#![deny(unsafe_code)]

use std::process::{Command, Stdio};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use super::local::mailpit_health;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MailServerConfig {
    pub smtp_host: String,
    pub smtp_port: u16,
    pub imap_host: String,
    pub imap_port: u16,
    pub username: String,
    pub use_tls: bool,
}

pub fn validate_mail_server_config(cfg: &MailServerConfig) -> Result<(), String> {
    if cfg.smtp_host.trim().is_empty() || cfg.imap_host.trim().is_empty() {
        return Err("SMTP and IMAP hosts are required.".into());
    }
    if cfg.smtp_port == 0 || cfg.imap_port == 0 {
        return Err("SMTP and IMAP ports must be non-zero.".into());
    }
    if cfg.username.trim().is_empty() {
        return Err("Mailbox username is required.".into());
    }
    Ok(())
}

/// Starts local `mailpit` on `127.0.0.1:8025` (HTTP) / `127.0.0.1:1025` (SMTP) as a managed child of Watchman.
pub fn ensure_mailpit_running() -> Result<(), String> {
    const IMAGES: &[&str] = &["mailpit.exe", "mailpit-x86_64-pc-windows-msvc.exe"];
    let bin = crate::memory_engine::host::find_local_binary("mailpit");
    if mailpit_health() {
        if crate::app::reaper::has_managed_child_named(IMAGES) || bin.is_none() {
            return Ok(());
        }
        let _ = crate::app::reaper::terminate_orphaned_subapps(IMAGES);
        std::thread::sleep(Duration::from_millis(200));
    }
    let bin = bin
        .ok_or_else(|| "mailpit binary not found beside Watchman or in PATH".to_string())?;
    let http_addr = crate::mailpit_bind_addr();
    let smtp_addr = crate::mailpit_smtp_addr();
    let mut cmd = Command::new(bin);
    cmd.args([
        "--listen",
        &http_addr,
        "--smtp",
        &smtp_addr,
        "--disable-version-check",
    ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start local mailpit: {e}"))?;
    let pid = child.id();
    crate::app::reaper::enroll_managed_child(&child);
    crate::app::attach_child_log_pipes("mailpit", &mut child);
    crate::app::app_log_line("svc.mailpit.spawned", &format!("pid={pid}"));
    for _ in 0..10 {
        std::thread::sleep(Duration::from_millis(200));
        if mailpit_health() {
            return Ok(());
        }
    }
    Err("mailpit started but did not answer health check in time.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_mail_server_config_fields() {
        let ok = MailServerConfig {
            smtp_host: "smtp.example.com".into(),
            smtp_port: 587,
            imap_host: "imap.example.com".into(),
            imap_port: 993,
            username: "bot@example.com".into(),
            use_tls: true,
        };
        assert!(validate_mail_server_config(&ok).is_ok());
        assert!(validate_mail_server_config(&MailServerConfig { smtp_port: 0, ..ok }).is_err());
    }
}
