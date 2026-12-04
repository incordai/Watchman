// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! THE MAIL SERVER ON THIS MACHINE, STARTED WHEN AN AGENT FIRST NEEDS IT: the pinned Mailpit shipped beside Watchman
//! (`scripts/stage-mailpit.mjs`, bundled by `tauri.engine.windows.conf.json` and `tauri.engine.macos.conf.json`), run with its web API
//! and its SMTP door both bound to 127.0.0.1 so nothing leaves the machine, and its version check off (it would call out to the
//! internet). If something already answers at the API address (the owner's own Mailpit) it is used as it is and never stopped.
//!
//! The program is `WATCHMAN_MAILPIT` (a file; only that one when set), else the `watchman.mailpit.binary` beside Watchman's own
//! executable. Addresses are `watchman.mailpit` in `src-tauri/memory-engine.json`.
//!
//! Called by `agent_email/local.rs` (`Local::open`) before each local inbox, and `agent_email/mod.rs` (`AgentEmail::end_all`) stops
//! what it started at the app's exit. Calls `http.rs` (to ask whether the server answers) and `std::process`.

use super::http::{Clock, Http, Request};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};

/// The variable naming a Mailpit program to run instead of the one beside Watchman.
pub(crate) const PATH_ENV: &str = "WATCHMAN_MAILPIT";
/// How long a started server has to answer, in milliseconds, and how often it is asked.
const START_WAIT_MS: u64 = 15_000;
const START_POLL_MS: u64 = 250;

/// Where the server listens: `http_address` is the API's base (`http://127.0.0.1:8025`), `smtp_address` the SMTP door (`127.0.0.1:1025`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Doors {
    pub(crate) http_address: String,
    pub(crate) smtp_address: String,
}

impl Doors {
    /// The `host:port` of the API, for the program's `--listen`; refused unless it is this machine, so a setting can never open the
    /// server to the network.
    pub(crate) fn listen(&self) -> Result<String, String> {
        let host_port = self
            .http_address
            .strip_prefix("http://")
            .unwrap_or(&self.http_address)
            .trim_end_matches('/');
        loopback(host_port)?;
        Ok(host_port.to_string())
    }

    /// The `host:port` of the SMTP door, for the program's `--smtp`; refused unless it is this machine.
    pub(crate) fn smtp(&self) -> Result<String, String> {
        loopback(&self.smtp_address)?;
        Ok(self.smtp_address.clone())
    }
}

/// `host:port` with a host that is this machine and a port.
fn loopback(host_port: &str) -> Result<(), String> {
    let (host, port) = host_port
        .rsplit_once(':')
        .ok_or_else(|| format!("{host_port:?} is not host:port"))?;
    if port.parse::<u16>().is_err()
        || !(host == "127.0.0.1" || host == "localhost" || host == "[::1]")
    {
        return Err(format!(
            "the local mail server must listen on this machine only, not {host_port:?}"
        ));
    }
    Ok(())
}

/// The program's arguments: both doors on this machine, no call to the internet.
pub(crate) fn arguments(doors: &Doors) -> Result<Vec<String>, String> {
    Ok(vec![
        "--listen".into(),
        doors.listen()?,
        "--smtp".into(),
        doors.smtp()?,
        "--disable-version-check".into(),
    ])
}

/// The program to run: the one named, else `binary` beside the install (with the OS's suffix).
pub(crate) fn locate(
    named: Option<PathBuf>,
    install_dir: Option<&Path>,
    binary: &str,
) -> Option<PathBuf> {
    if let Some(path) = named {
        return path.is_file().then_some(path);
    }
    let file = format!("{binary}{}", std::env::consts::EXE_SUFFIX);
    install_dir
        .map(|dir| dir.join(file))
        .filter(|path| path.is_file())
}

/// The server this app started, if it had to.
#[derive(Default)]
pub(crate) struct LocalServer {
    child: Mutex<Option<Child>>,
}

impl LocalServer {
    /// Makes sure a Mailpit answers at `doors`: one already there is used; otherwise the program is started and waited for.
    pub(crate) fn ensure(
        &self,
        http: &Arc<dyn Http>,
        clock: &dyn Clock,
        doors: &Doors,
        binary: &str,
    ) -> Result<(), String> {
        let up = || {
            http.send(&Request {
                method: "GET",
                url: format!("{}/api/v1/info", doors.http_address.trim_end_matches('/')),
                bearer: None,
                json: None,
            })
            .is_ok_and(|reply| reply.status == 200)
        };
        if up() {
            return Ok(());
        }
        let mut held = self
            .child
            .lock()
            .map_err(|_| "The local mail server is unavailable".to_string())?;
        if let Some(child) = held.as_mut() {
            if child.try_wait().map_err(|e| e.to_string())?.is_none() {
                return Self::wait_until(&up, clock);
            }
            *held = None;
        }
        let arguments = arguments(doors)?;
        let install_dir = std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(Path::to_path_buf));
        let program = locate(std::env::var_os(PATH_ENV).map(PathBuf::from), install_dir.as_deref(), binary)
            .ok_or_else(|| format!("The local mail server (Mailpit) is not installed beside Watchman, and {PATH_ENV} names none: use via \"internet\", or install it"))?;
        let mut command = Command::new(&program);
        command
            .args(arguments)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        crate::hide_window_console(&mut command);
        let child = command
            .spawn()
            .map_err(|e| format!("The local mail server could not be started: {}", e.kind()))?;
        *held = Some(child);
        Self::wait_until(&up, clock).inspect_err(|_| {
            if let Some(mut child) = held.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        })
    }

    fn wait_until(up: &dyn Fn() -> bool, clock: &dyn Clock) -> Result<(), String> {
        let deadline = clock.now_ms() + START_WAIT_MS;
        loop {
            if up() {
                return Ok(());
            }
            if clock.now_ms() >= deadline {
                return Err("The local mail server was started but did not answer in time".into());
            }
            clock.sleep_ms(START_POLL_MS);
        }
    }

    /// Stops the server this app started (not one it found running).
    pub(crate) fn stop(&self) {
        if let Ok(mut held) = self.child.lock() {
            if let Some(mut child) = held.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

#[cfg(test)]
#[path = "local_server_tests.rs"]
mod tests;
