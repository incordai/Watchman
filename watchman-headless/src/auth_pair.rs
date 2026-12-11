// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Headless `incord.ai` authentication & Owner Mobile App QR pairing.
//!
//! Headless Linux servers have no desktop GUI or OS notification popups, so Guard
//! approvals, Proxy escalations, and Owner cards must reach the Owner Mobile App
//! over the free Incord phone-link relay (`/v1/link/*`).
//!
//! Flow:
//!   1. `watchman login` — signs into a free (or paid) `incord.ai` account via
//!      device-code auth (`inmem login`) and immediately offers mobile app pairing.
//!   2. `watchman pair` — ensures local `inmem` is running and linked, calls
//!      `POST /v1/link/pair/start`, renders a scannable Unicode QR code + direct link
//!      in the terminal, and optionally waits until the mobile app connects.
//!   3. `watchman devices` — lists or revokes paired phones (`/v1/link/devices`).
//!   4. `ensure_headless_owner_ready()` — automatic pre-flight check before normal
//!      interactive `watchman run` so users are guided to authenticate and pair their
//!      mobile app before agents start (skipped in `--ephemeral-inmem`,
//!      `--no-pair-check`, or `INCORD_OWNER_APPROVAL=off`).

use std::env;
use std::io::{self, IsTerminal, Write};
use std::path::Path;
use std::process::{Command, ExitCode};
use std::time::{Duration, Instant};

use qrcode::render::unicode;
use qrcode::QrCode;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::connectors::{
    default_inmem_url, ensure_persistent_inmem, http_json_local, resolve_binary,
};

/// Default Incord cloud gateway URL when neither `--cloud` nor env is specified.
pub const DEFAULT_CLOUD_URL: &str = "https://api.incord.ai";

/// Summary of the headless machine's Incord account & Owner Mobile App link state.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct OwnerLinkStatus {
    pub inmem_up: bool,
    pub linked: bool,
    pub connected: bool,
    pub account: Option<String>,
    pub engine_id: Option<String>,
    pub relay: Option<String>,
    pub paired_devices: usize,
    pub last_error: Option<String>,
}

/// Render `url` as a compact scannable Unicode QR code (`▀ ▄ █`) suitable for SSH terminals.
pub fn render_terminal_qr(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("cannot render QR code for empty pairing URL".to_string());
    }
    let code = QrCode::new(trimmed.as_bytes()).map_err(|e| format!("QR encode failed: {e}"))?;
    let rendered = code
        .render::<unicode::Dense1x2>()
        .dark_color(unicode::Dense1x2::Light)
        .light_color(unicode::Dense1x2::Dark)
        .quiet_zone(true)
        .build();
    Ok(rendered)
}

/// Query local `inmem` for account link status (`/v1/link/status`) and paired phone count (`/v1/link/devices`).
pub fn fetch_owner_link_status(base_url: &str) -> OwnerLinkStatus {
    let mut out = OwnerLinkStatus::default();
    let Ok((code, val)) = http_json_local(base_url, "GET", "/v1/link/status", None, None) else {
        return out;
    };
    if code != 200 {
        return out;
    }
    out.inmem_up = true;
    out.linked = val.get("linked").and_then(Value::as_bool).unwrap_or(false);
    out.connected = val
        .get("connected")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    out.account = val
        .get("account")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(String::from);
    out.engine_id = val
        .get("engine_id")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(String::from);
    out.relay = val
        .get("relay")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(String::from);
    out.last_error = val
        .get("last_error")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(String::from);

    if out.linked {
        if let Ok((200, devs)) = http_json_local(base_url, "GET", "/v1/link/devices", None, None) {
            out.paired_devices = devs
                .get("devices")
                .and_then(Value::as_array)
                .map(|a| a.len())
                .unwrap_or(0);
        }
    }
    out
}

/// Decide whether interactive owner-app pairing pre-flight is skipped (e.g. CI / benchmark / owner-approval off).
pub fn owner_approval_disabled_env() -> bool {
    if let Ok(v) = env::var("INCORD_OWNER_APPROVAL") {
        let lower = v.trim().to_ascii_lowercase();
        if matches!(lower.as_str(), "off" | "0" | "false" | "no") {
            return true;
        }
    }
    if let Some(home) = env::var_os("HOME").or_else(|| env::var_os("USERPROFILE")) {
        let flag = std::path::PathBuf::from(home)
            .join(".incord")
            .join("OWNER_APPROVAL_OFF");
        if flag.exists() {
            return true;
        }
    }
    false
}

/// Run `inmem login [--cloud <URL>]` interactively so the user signs in to `incord.ai`.
pub fn run_inmem_login(cloud: Option<&str>) -> Result<(), String> {
    let Some(inmem_bin) = resolve_binary("inmem") else {
        return Err(
            "connector 'inmem' not found; run `watchman install-connectors` first".to_string(),
        );
    };
    let target_cloud = cloud
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| {
            env::var("INCORD_CLOUD_URL")
                .ok()
                .filter(|s| !s.trim().is_empty())
        })
        .unwrap_or_else(|| DEFAULT_CLOUD_URL.to_string());

    println!("[watchman] Connecting to Incord ({target_cloud}) — a free incord.ai account is enough for Owner Mobile App notifications.");
    let status = Command::new(&inmem_bin)
        .args(["login", "--cloud", &target_cloud])
        .status()
        .map_err(|e| format!("failed to launch `inmem login`: {e}"))?;
    if !status.success() {
        return Err(format!(
            "`inmem login` exited with status {}",
            status.code().unwrap_or(1)
        ));
    }
    Ok(())
}

/// Print the scannable QR code + clickable link returned by `POST /v1/link/pair/start`.
fn print_pair_banner(resp: &Value) {
    let url = resp.get("url").and_then(Value::as_str).unwrap_or("");
    let code = resp.get("code").and_then(Value::as_str).unwrap_or("");
    let account = resp.get("account").and_then(Value::as_str).unwrap_or("");
    let engine_name = resp
        .get("engine_name")
        .and_then(Value::as_str)
        .unwrap_or("");

    println!();
    println!("============================================================");
    println!("  Watchman Owner Mobile App — Pair This Headless Machine");
    println!("============================================================");
    if !engine_name.is_empty() || !account.is_empty() {
        println!("  Machine : {engine_name}   Account: {account}");
    }
    if !code.is_empty() {
        println!("  Code    : {code}");
    }
    println!();
    match render_terminal_qr(url) {
        Ok(qr) => println!("{qr}"),
        Err(err) => eprintln!("  (QR render skipped: {err})"),
    }
    println!();
    println!("  Scan the QR code above with your phone camera / Watchman app,");
    println!("  or open this link directly on your phone:");
    println!("  {url}");
    println!("============================================================");
    println!();
}

/// Poll `GET /v1/link/devices` until a new device appears or timeout expires.
fn wait_for_mobile_pair(base_url: &str, baseline_count: usize, timeout_secs: u64) -> bool {
    println!("[watchman] Waiting for Owner Mobile App to complete pairing (up to {timeout_secs}s, Ctrl-C to skip)...");
    let deadline = Instant::now() + Duration::from_secs(timeout_secs);
    while Instant::now() < deadline {
        std::thread::sleep(Duration::from_secs(2));
        if let Ok((200, devs)) = http_json_local(base_url, "GET", "/v1/link/devices", None, None) {
            let count = devs
                .get("devices")
                .and_then(Value::as_array)
                .map(|a| a.len())
                .unwrap_or(0);
            if count > baseline_count {
                println!("[watchman] ✓ Owner Mobile App paired ({count} device(s) connected). Guard & Proxy notifications will now reach your phone.");
                return true;
            }
        }
    }
    eprintln!("[watchman] Timed out waiting for pairing — you can still open the link above or re-run `watchman pair`.");
    false
}

/// `watchman login [--cloud <URL>] [--no-pair]`
pub fn cmd_login(args: &[String]) -> ExitCode {
    if args.iter().any(|a| a == "--help" || a == "-h") {
        println!(
            "watchman login — Sign this headless machine into incord.ai (free account enables Owner Mobile App relay)\n\n\
             USAGE:\n  watchman login [--cloud <URL>] [--no-pair]"
        );
        return ExitCode::SUCCESS;
    }
    let cloud = args
        .windows(2)
        .find(|w| w[0] == "--cloud")
        .map(|w| w[1].as_str());
    let no_pair = args.iter().any(|a| a == "--no-pair");

    if let Err(err) = run_inmem_login(cloud) {
        eprintln!("[watchman] login error: {err}");
        return ExitCode::from(1);
    }

    if !no_pair {
        println!("[watchman] Starting Owner Mobile App pairing...");
        return cmd_pair(&["--wait".to_string()]);
    }
    ExitCode::SUCCESS
}

/// `watchman pair [--wait] [--json] [--cloud <URL>]`
pub fn cmd_pair(args: &[String]) -> ExitCode {
    if args.iter().any(|a| a == "--help" || a == "-h") {
        println!(
            "watchman pair — Pair your Owner Mobile App with this headless Watchman machine via QR code / link\n\n\
             USAGE:\n  watchman pair [--wait] [--json] [--cloud <URL>]"
        );
        return ExitCode::SUCCESS;
    }
    let as_json = args.iter().any(|a| a == "--json");
    let wait = args.iter().any(|a| a == "--wait");
    let cloud = args
        .windows(2)
        .find(|w| w[0] == "--cloud")
        .map(|w| w[1].as_str());

    let base_url = default_inmem_url();
    let Some(inmem_bin) = resolve_binary("inmem") else {
        eprintln!("[watchman] error: connector 'inmem' not found; run `watchman install-connectors` first");
        return ExitCode::from(1);
    };
    if !ensure_persistent_inmem(&inmem_bin, &base_url) {
        eprintln!("[watchman] error: could not reach local inmem engine at {base_url}");
        return ExitCode::from(1);
    }

    let mut st = fetch_owner_link_status(&base_url);
    if !st.linked {
        if as_json {
            println!(
                "{}",
                serde_json::json!({
                    "ok": false,
                    "needs_login": true,
                    "error": "Engine is not signed in to incord.ai. Run `watchman login` first (free account is enough for mobile relay)."
                })
            );
            return ExitCode::from(1);
        }
        if io::stdin().is_terminal() && io::stdout().is_terminal() {
            println!("[watchman] This headless machine is not yet signed in to incord.ai.");
            println!("[watchman] A free incord.ai account is required to route encrypted notifications over the free relay.");
            if let Err(err) = run_inmem_login(cloud) {
                eprintln!("[watchman] login failed: {err}");
                return ExitCode::from(1);
            }
            // Wait briefly for local engine to pick up the linked credential.
            std::thread::sleep(Duration::from_secs(1));
            st = fetch_owner_link_status(&base_url);
        } else {
            eprintln!("[watchman] Not signed in to incord.ai. Run `watchman login` first, then `watchman pair`.");
            return ExitCode::from(1);
        }
    }

    let baseline_devices = st.paired_devices;
    let (status, resp) = match http_json_local(&base_url, "POST", "/v1/link/pair/start", None, None)
    {
        Ok(pair) => pair,
        Err(err) => {
            eprintln!("[watchman] failed to start mobile pairing: {err}");
            return ExitCode::from(1);
        }
    };
    if status != 200 {
        if as_json {
            println!(
                "{}",
                serde_json::to_string_pretty(&resp).unwrap_or_else(|_| "{}".to_string())
            );
        } else {
            let msg = resp
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("pairing request failed");
            eprintln!("[watchman] pair failed (HTTP {status}): {msg}");
            if status == 409 {
                eprintln!("[watchman] Hint: run `watchman login` and restart `inmem serve` if you just signed in.");
            }
        }
        return ExitCode::from(1);
    }

    if as_json {
        let mut out = resp.clone();
        if let Some(url) = resp.get("url").and_then(Value::as_str) {
            if let Ok(qr) = render_terminal_qr(url) {
                if let Some(obj) = out.as_object_mut() {
                    obj.insert("qr_unicode".to_string(), Value::String(qr));
                }
            }
        }
        println!(
            "{}",
            serde_json::to_string_pretty(&out).unwrap_or_else(|_| "{}".to_string())
        );
        return ExitCode::SUCCESS;
    }

    print_pair_banner(&resp);
    if wait {
        let _ = wait_for_mobile_pair(&base_url, baseline_devices, 180);
    }
    ExitCode::SUCCESS
}

/// `watchman devices [--json | revoke <device_id>]`
pub fn cmd_devices(args: &[String]) -> ExitCode {
    if args.iter().any(|a| a == "--help" || a == "-h") {
        println!(
            "watchman devices — List or revoke paired Owner Mobile App devices\n\n\
             USAGE:\n  watchman devices [--json]\n  watchman devices revoke <DEVICE_ID>"
        );
        return ExitCode::SUCCESS;
    }
    let base_url = default_inmem_url();
    let Some(inmem_bin) = resolve_binary("inmem") else {
        eprintln!("[watchman] error: connector 'inmem' not found");
        return ExitCode::from(1);
    };
    if !ensure_persistent_inmem(&inmem_bin, &base_url) {
        eprintln!("[watchman] error: could not reach local inmem engine at {base_url}");
        return ExitCode::from(1);
    }

    if args.first().map(String::as_str) == Some("revoke") {
        let Some(dev_id) = args.get(1) else {
            eprintln!("[watchman] error: usage: watchman devices revoke <DEVICE_ID>");
            return ExitCode::from(2);
        };
        let path = format!("/v1/link/devices/{dev_id}");
        match http_json_local(&base_url, "DELETE", &path, None, None) {
            Ok((200, val)) => {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&val).unwrap_or_else(|_| "{}".to_string())
                );
                return ExitCode::SUCCESS;
            }
            Ok((code, val)) => {
                eprintln!("[watchman] revoke failed (HTTP {code}): {val}");
                return ExitCode::from(1);
            }
            Err(err) => {
                eprintln!("[watchman] revoke failed: {err}");
                return ExitCode::from(1);
            }
        }
    }

    let as_json = args.iter().any(|a| a == "--json");
    match http_json_local(&base_url, "GET", "/v1/link/devices", None, None) {
        Ok((200, val)) => {
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&val).unwrap_or_else(|_| "{}".to_string())
                );
                return ExitCode::SUCCESS;
            }
            let devs = val
                .get("devices")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if devs.is_empty() {
                println!("No paired mobile devices yet. Run `watchman pair` to scan a QR code.");
            } else {
                println!("Paired Owner Mobile App devices ({}):", devs.len());
                for d in devs {
                    let id = d.get("device_id").and_then(Value::as_str).unwrap_or("-");
                    let name = d
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("Mobile device");
                    println!("  - {name} ({id})");
                }
            }
            ExitCode::SUCCESS
        }
        Ok((code, val)) => {
            eprintln!("[watchman] devices check failed (HTTP {code}): {val}");
            ExitCode::from(1)
        }
        Err(err) => {
            eprintln!("[watchman] devices check failed: {err}");
            ExitCode::from(1)
        }
    }
}

/// Pre-flight check run before normal interactive `watchman run` (skipped for ephemeral/CI/owner-approval-off runs).
/// Guides the user to sign in to `incord.ai` and pair their Owner Mobile App so Guard/Proxy cards can reach them.
pub fn ensure_headless_owner_ready(inmem_url: &str, _inmem_bin: &Path, skip_check: bool) {
    if skip_check || owner_approval_disabled_env() {
        return;
    }
    let st = fetch_owner_link_status(inmem_url);
    if !st.inmem_up || (st.linked && st.paired_devices > 0) {
        return;
    }

    let interactive = io::stdin().is_terminal() && io::stdout().is_terminal();
    if !st.linked {
        eprintln!(
            "[watchman] Headless mode has no desktop popups — connect a free incord.ai account + Owner Mobile App to receive Guard & Proxy notifications."
        );
        if interactive {
            eprint!("[watchman] Sign in to incord.ai and pair your mobile app now? [Y/n]: ");
            let _ = io::stderr().flush();
            let mut line = String::new();
            if io::stdin().read_line(&mut line).is_ok() {
                let ans = line.trim().to_ascii_lowercase();
                if ans.is_empty() || ans == "y" || ans == "yes" {
                    let _ = cmd_login(&[]);
                    return;
                }
            }
        } else {
            eprintln!(
                "[watchman] Run `watchman login` then `watchman pair` (or pass `--no-pair-check` / `watchman guard owner-approval off` for unattended runs)."
            );
        }
        return;
    }

    if st.paired_devices == 0 {
        eprintln!(
            "[watchman] Signed in to incord.ai, but no Owner Mobile App is paired yet — showing pairing QR code so Guard alerts reach your phone:"
        );
        if interactive {
            let _ = cmd_pair(&["--wait".to_string()]);
        } else {
            let _ = cmd_pair(&[]);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_non_empty_unicode_qr_code_for_pair_url() {
        let url = "https://incord.ai/app#v=1&a=user123&c=ABCD-1234&k=abc123&e=eng01";
        let qr = render_terminal_qr(url).expect("qr render succeeds");
        assert!(qr.lines().count() >= 10, "expected multi-line QR matrix");
        assert!(
            qr.contains('▀') || qr.contains('▄') || qr.contains('█'),
            "expected compact Unicode half-block QR glyphs"
        );
    }

    #[test]
    fn rejects_empty_qr_url() {
        assert!(render_terminal_qr("   ").is_err());
    }
}
