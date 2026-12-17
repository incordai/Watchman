// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Topic: Watchman headless Linux/CLI binary entrypoint
//!
//! Single unified Watchman CLI for Linux, macOS, and Windows:
//!   - `watchman status [--json]`      — check Watchman + all connectors (`inmem`, `insi`, `incode`, `inagent`, `inbrowse`, harnesses)
//!   - `watchman connectors [--json]`  — alias of `status`
//!   - `watchman run ...`              — run Watchman's unified worker + `insi` + auditor + heartbeat pipeline
//!   - `watchman config ...`           — forward configuration management to `inmem config`

mod auth_pair;
mod banner;
mod connectors;
mod heartbeat;
mod orch;
mod prompts;
mod runner;

use auth_pair::{cmd_devices, cmd_login, cmd_pair, fetch_owner_link_status};
use connectors::{
    default_inmem_url, discover_inventory, ensure_or_update_all, resolve_binary,
    wait_for_models_settled_then_check_apis,
};
use orch::cmd_orch;
use runner::{run_task, RunOptions};
use std::env;
use std::fs;
use std::path::PathBuf;
use std::process::{Command, ExitCode};

fn print_help() {
    println!(
        "watchman {} — Unified Headless Watchman CLI (Linux / macOS / Windows)\n\n\
         USAGE:\n  \
           watchman login [--cloud <URL>]      Sign in to incord.ai (free account enables Owner Mobile App relay)\n  \
           watchman pair [--wait] [--json]     Show QR code & link to pair your Owner Mobile App\n  \
           watchman devices [revoke <ID>]      List or revoke paired Owner Mobile App devices\n  \
           watchman status [--json]            Show health & paths of all Watchman connectors, tools, host CLIs & mobile link\n  \
           watchman install-connectors [OPTS]  Install or update (--update) all connectors, scanners, mailpit, gh, docker, colima\n  \
           watchman update [OPTS]              Update Watchman CLI, connectors, tools, host CLIs, and model packs (--check / --json)\n  \
           watchman setup [ARGS...]            Ensure binaries, install model packs, and wire hooks, MCP, guards, rules & skills\n  \
           watchman uninstall [OPTS]           Disconnect coding agents & git hooks, stop background services (--restore-originals / --remove-data / --dry-run / --json)\n  \
           watchman run [OPTIONS]              Run a task with Watchman (inmem + insi + auditor + heartbeat)\n  \
           watchman orch <SUBCMD>              Drive multi-worker Orchestrator runs (/v1/orch/*)\n  \
           watchman serve [ARGS...]            Start the Watchman memory engine (inmem serve)\n  \
           watchman guard <ARGS...>            Control guards (status, owner-approval on|off, repeat-limit [N], revise-rounds [N], once)\n  \
           watchman handoff [ARGS...]          Read or write session handoff\n  \
           watchman recall <QUERY...>          Query Watchman memory from the shell\n  \
           watchman doctor [ARGS...]           Run Watchman / inmem health diagnostics\n  \
           watchman memory <ARGS...>           Run inmem CLI commands (recall, context, config, ...)\n  \
           watchman code <ARGS...>             Run incode CLI commands (index, search, config, ...)\n  \
           watchman inspect <ARGS...>          Run insi CLI commands (check, audit, config, ...)\n  \
           watchman veda <ARGS...>             Run inveda live data/docs/market research CLI\n  \
           watchman agent <ARGS...>            Run inagent CLI commands (status, config, ...)\n  \
           watchman browse <ARGS...>           Run inbrowse headless browser/research CLI\n  \
           watchman config [MODULE] <ARGS...>  Configure Watchman (default: inmem; or incode|insi|inagent)\n\n\
         RUN OPTIONS:\n  \
           --prompt <TEXT> | -p <TEXT>  Task prompt (or pass --prompt-file <PATH>)\n  \
           --workdir <DIR>              Workspace directory (default: current directory)\n  \
           --log-dir <DIR>              Directory for phase streams & watchman-run.json\n  \
           --harness <NAME>             Harness CLI: agy | claude | codex (default: agy)\n  \
           --model <MODEL>              Primary coding model (default: google/gemini-4-hydrogen)\n  \
           --auditor-model <MODEL>      Independent auditor model (default: same as --model)\n  \
           --fallback-model <MODEL>     Fallback model on heartbeat stall\n  \
           --fallback-harness <NAME>    Cross-harness failover CLI on exhaustion/filter (e.g. codex)\n  \
           --fallback-harness-model <M> Model slug for --fallback-harness (e.g. gpt-6.3-astra)\n  \
           --effort <LEVEL>             Reasoning effort: low | medium | high | max\n  \
           --idle-timeout <SECS>        Activity heartbeat idle timeout in seconds (default: 300)\n  \
           --retries <N>                Heartbeat stall retries (default: 1)\n  \
           --print-timeout <SECS>       Harness max print timeout in seconds (default: 3600)\n  \
           --no-auditor                 Skip Phase 2 independent auditor & Phase 3 remediation\n  \
           --ephemeral-inmem            Start isolated per-run inmem serve & clean up on exit\n  \
           --keep-owner-popups          Do not write OWNER_APPROVAL_OFF in ephemeral inmem\n  \
           --no-pair-check              Skip Owner Mobile App login/QR pre-flight check\n  \
           --json                       Print full JSON RunReport to stdout",
        env!("CARGO_PKG_VERSION")
    );
}

fn cmd_status(args: &[String]) -> ExitCode {
    let as_json = args.iter().any(|a| a == "--json");
    let inv = discover_inventory(None);
    let link = fetch_owner_link_status(inv.inmem_url.as_deref().unwrap_or(&default_inmem_url()));
    if as_json {
        let mut val = serde_json::to_value(&inv).unwrap_or_else(|_| serde_json::json!({}));
        if let Some(obj) = val.as_object_mut() {
            obj.insert(
                "owner_link".to_string(),
                serde_json::to_value(&link).unwrap_or(serde_json::Value::Null),
            );
        }
        println!(
            "{}",
            serde_json::to_string_pretty(&val).unwrap_or_else(|_| "{}".to_string())
        );
        return ExitCode::SUCCESS;
    }

    println!("Watchman v{} (headless)", inv.watchman_version);
    println!(
        "  inmem health: {} ({}, models={})",
        if inv.inmem_healthy { "UP" } else { "DOWN" },
        inv.inmem_url.as_deref().unwrap_or("-"),
        if inv.models_settled {
            "ready"
        } else {
            "warming/pending"
        }
    );
    println!(
        "  owner mobile: {} (relay={}, paired_devices={})",
        if link.linked {
            "LINKED"
        } else {
            "NOT LINKED — run `watchman login` then `watchman pair`"
        },
        if link.connected { "connected" } else { "idle" },
        link.paired_devices
    );
    println!("Connectors:");
    for c in inv.connectors.values() {
        println!(
            "  - {:<10} {} {}",
            c.name,
            if c.available { "[OK]" } else { "[--]" },
            c.path.as_deref().unwrap_or("not installed")
        );
    }
    println!("Tools (security & mail):");
    for t in inv.tools.values() {
        println!(
            "  - {:<10} {} {}",
            t.name,
            if t.available { "[OK]" } else { "[--]" },
            t.path.as_deref().unwrap_or("not installed")
        );
    }
    println!("Host CLIs (auto-provisioned):");
    for h in inv.host_tools.values() {
        println!(
            "  - {:<10} {} {}",
            h.name,
            if h.available { "[OK]" } else { "[--]" },
            h.path.as_deref().unwrap_or("not installed")
        );
    }
    println!("Harnesses:");
    for h in inv.harnesses.values() {
        println!(
            "  - {:<10} {} {}",
            h.name,
            if h.available { "[OK]" } else { "[--]" },
            h.path.as_deref().unwrap_or("not installed")
        );
    }
    ExitCode::SUCCESS
}

fn exec_connector(name: &str, prefix_args: &[&str], args: &[String]) -> ExitCode {
    let Some(bin) = resolve_binary(name) else {
        eprintln!("[watchman] error: connector '{name}' not found in Watchman bin dir, ~/.local/bin, or PATH");
        return ExitCode::from(1);
    };
    let status = Command::new(&bin).args(prefix_args).args(args).status();
    match status {
        Ok(s) => ExitCode::from(s.code().unwrap_or(1) as u8),
        Err(e) => {
            eprintln!(
                "[watchman] error: failed to run {} ({}): {e}",
                name,
                bin.display()
            );
            ExitCode::from(1)
        }
    }
}

fn cmd_config(args: &[String]) -> ExitCode {
    if let Some(first) = args.first().map(String::as_str) {
        if matches!(first, "inmem" | "incode" | "insi" | "inagent") {
            return exec_connector(first, &["config"], &args[1..]);
        }
    }
    exec_connector("inmem", &["config"], args)
}

fn cmd_run(args: &[String]) -> ExitCode {
    let mut prompt: Option<String> = None;
    let mut prompt_file: Option<PathBuf> = None;
    let mut workdir = env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let mut log_dir: Option<PathBuf> = None;
    let mut harness = "agy".to_string();
    let mut model = "google/gemini-4-hydrogen".to_string();
    let mut auditor_model: Option<String> = None;
    let mut fallback_model: Option<String> = None;
    let mut fallback_harness: Option<String> = None;
    let mut fallback_harness_model: Option<String> = None;
    let mut effort: Option<String> = None;
    let mut idle_timeout_secs: u64 = 300;
    let mut retries: u32 = 1;
    let mut print_timeout_secs: u64 = 3600;
    let mut enable_auditor = true;
    let mut ephemeral_inmem = false;
    let mut disable_owner_popups = true;
    let mut skip_pair_check = false;
    let mut output_json = false;

    let mut i = 0;
    while i < args.len() {
        let flag = args[i].as_str();
        let next = |idx: &mut usize, name: &str| -> Result<String, String> {
            *idx += 1;
            args.get(*idx)
                .cloned()
                .ok_or_else(|| format!("missing value for {name}"))
        };
        let parsed: Result<(), String> = match flag {
            "--prompt" | "-p" => next(&mut i, flag).map(|v| prompt = Some(v)),
            "--prompt-file" => next(&mut i, flag).map(|v| prompt_file = Some(PathBuf::from(v))),
            "--workdir" | "-w" => next(&mut i, flag).map(|v| workdir = PathBuf::from(v)),
            "--log-dir" => next(&mut i, flag).map(|v| log_dir = Some(PathBuf::from(v))),
            "--harness" => next(&mut i, flag).map(|v| harness = v),
            "--model" | "-m" => next(&mut i, flag).map(|v| model = v),
            "--auditor-model" => next(&mut i, flag).map(|v| auditor_model = Some(v)),
            "--fallback-model" => next(&mut i, flag).map(|v| fallback_model = Some(v)),
            "--fallback-harness" => next(&mut i, flag).map(|v| fallback_harness = Some(v)),
            "--fallback-harness-model" => {
                next(&mut i, flag).map(|v| fallback_harness_model = Some(v))
            }
            "--effort" => next(&mut i, flag).map(|v| effort = Some(v)),
            "--idle-timeout" => next(&mut i, flag).and_then(|v| {
                v.parse::<u64>()
                    .map(|n| idle_timeout_secs = n)
                    .map_err(|_| format!("invalid --idle-timeout: {v}"))
            }),
            "--retries" => next(&mut i, flag).and_then(|v| {
                v.parse::<u32>()
                    .map(|n| retries = n)
                    .map_err(|_| format!("invalid --retries: {v}"))
            }),
            "--print-timeout" => next(&mut i, flag).and_then(|v| {
                v.parse::<u64>()
                    .map(|n| print_timeout_secs = n)
                    .map_err(|_| format!("invalid --print-timeout: {v}"))
            }),
            "--no-auditor" => {
                enable_auditor = false;
                Ok(())
            }
            "--ephemeral-inmem" => {
                ephemeral_inmem = true;
                Ok(())
            }
            "--keep-owner-popups" => {
                disable_owner_popups = false;
                Ok(())
            }
            "--no-pair-check" => {
                skip_pair_check = true;
                Ok(())
            }
            "--json" => {
                output_json = true;
                Ok(())
            }
            "--help" | "-h" => {
                print_help();
                return ExitCode::SUCCESS;
            }
            other => Err(format!("unknown option: {other}")),
        };
        if let Err(err) = parsed {
            eprintln!("[watchman] error: {err}");
            return ExitCode::from(2);
        }
        i += 1;
    }

    let prompt_text = match (prompt, prompt_file) {
        (Some(p), _) => p,
        (None, Some(path)) => match fs::read_to_string(&path) {
            Ok(s) => s,
            Err(e) => {
                eprintln!("[watchman] error: read prompt file {}: {e}", path.display());
                return ExitCode::from(2);
            }
        },
        (None, None) => {
            eprintln!("[watchman] error: --prompt or --prompt-file is required");
            return ExitCode::from(2);
        }
    };

    let resolved_log_dir = log_dir.unwrap_or_else(|| {
        let container_logs = PathBuf::from("/logs/agent");
        if container_logs.parent().is_some_and(|p| p.is_dir()) {
            container_logs
        } else {
            workdir.join(".watchman-logs")
        }
    });

    let opts = RunOptions {
        prompt: prompt_text,
        workdir,
        log_dir: resolved_log_dir,
        harness,
        model,
        auditor_model,
        fallback_model,
        fallback_harness,
        fallback_harness_model,
        effort,
        idle_timeout_secs,
        retries,
        print_timeout_secs,
        enable_auditor,
        ephemeral_inmem,
        disable_owner_popups,
        skip_pair_check,
    };

    match run_task(&opts) {
        Ok(report) => {
            if output_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&report).unwrap_or_else(|_| "{}".to_string())
                );
            } else {
                println!(
                    "[watchman] finished in {}ms (phases={}, exit={})",
                    report.elapsed_ms,
                    report.phases.len(),
                    report.exit_code
                );
            }
            ExitCode::from(if report.exit_code == 0 {
                0
            } else {
                (report.exit_code & 0xff) as u8
            })
        }
        Err(err) => {
            eprintln!("[watchman] fatal: {err}");
            ExitCode::from(1)
        }
    }
}

fn cmd_uninstall(args: &[String]) -> ExitCode {
    let mut restore_originals = false;
    let mut remove_data = false;
    let mut dry_run = false;
    let mut as_json = false;
    for arg in args {
        match arg.as_str() {
            "--restore-originals" => restore_originals = true,
            "--remove-data" => remove_data = true,
            "--dry-run" => dry_run = true,
            "--json" => as_json = true,
            other => {
                eprintln!(
                    "[watchman] unknown option {other:?}; usage: watchman uninstall [--restore-originals] [--remove-data] [--dry-run] [--json]"
                );
                return ExitCode::from(2);
            }
        }
    }

    let mut steps: Vec<serde_json::Value> = Vec::new();
    let mut ok = true;

    // 1. Stop inagent sidecar if active
    if !dry_run {
        #[cfg(windows)]
        let _ = Command::new("taskkill")
            .args(["/F", "/IM", "inagent.exe"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
        #[cfg(not(windows))]
        let _ = Command::new("pkill")
            .args(["-x", "inagent"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
    steps.push(serde_json::json!({
        "id": "stop_inagent",
        "status": if dry_run { "dry_run" } else { "ok" },
        "detail": if dry_run { "Would stop running inagent process" } else { "Stopped inagent (or not running)" }
    }));

    // 2. Run inmem unsetup --force-stop [--restore-originals] [--dry-run] [--json]
    if let Some(inmem) = resolve_binary("inmem") {
        let mut unsetup_args = vec!["unsetup".to_string(), "--force-stop".to_string()];
        if restore_originals {
            unsetup_args.push("--restore-originals".to_string());
        }
        if dry_run {
            unsetup_args.push("--dry-run".to_string());
        }
        if as_json {
            unsetup_args.push("--json".to_string());
        }
        match Command::new(&inmem).args(&unsetup_args).output() {
            Ok(out) if out.status.success() => {
                steps.push(serde_json::json!({
                    "id": "inmem_unsetup",
                    "status": if dry_run { "dry_run" } else { "ok" },
                    "detail": String::from_utf8_lossy(&out.stdout).trim()
                }));
            }
            Ok(out) => {
                ok = false;
                let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                steps.push(serde_json::json!({
                    "id": "inmem_unsetup",
                    "status": "error",
                    "detail": if err.is_empty() { format!("inmem unsetup exited {}", out.status) } else { err }
                }));
            }
            Err(e) => {
                ok = false;
                steps.push(serde_json::json!({
                    "id": "inmem_unsetup",
                    "status": "error",
                    "detail": format!("failed to run inmem: {e}")
                }));
            }
        }
    } else {
        steps.push(serde_json::json!({
            "id": "inmem_unsetup",
            "status": if dry_run { "dry_run" } else { "skipped" },
            "detail": "inmem binary not found"
        }));
    }

    // 3. Optionally remove ~/.incord/data
    let incord_home = env::var_os("INCORD_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| connectors::home_dir().map(|h| h.join(".incord")));
    if let Some(ih) = incord_home {
        let data_dir = ih.join("data");
        if !remove_data {
            steps.push(serde_json::json!({
                "id": "memory_data",
                "status": "skipped",
                "detail": format!("Kept local memory data at {}", data_dir.display())
            }));
        } else if dry_run {
            steps.push(serde_json::json!({
                "id": "memory_data",
                "status": "dry_run",
                "detail": format!("Would delete {}", data_dir.display())
            }));
        } else if data_dir.exists() {
            match fs::remove_dir_all(&data_dir) {
                Ok(()) => steps.push(serde_json::json!({
                    "id": "memory_data",
                    "status": "ok",
                    "detail": format!("Deleted {}", data_dir.display())
                })),
                Err(e) => {
                    ok = false;
                    steps.push(serde_json::json!({
                        "id": "memory_data",
                        "status": "error",
                        "detail": format!("Could not delete {}: {e}", data_dir.display())
                    }));
                }
            }
        } else {
            steps.push(serde_json::json!({
                "id": "memory_data",
                "status": "ok",
                "detail": format!("No data directory at {}", data_dir.display())
            }));
        }
    }

    let report = serde_json::json!({
        "ok": ok,
        "dry_run": dry_run,
        "restore_originals": restore_originals,
        "remove_data": remove_data,
        "steps": steps,
    });
    if as_json {
        println!(
            "{}",
            serde_json::to_string_pretty(&report).unwrap_or_else(|_| "{}".to_string())
        );
    } else {
        for s in report["steps"].as_array().into_iter().flatten() {
            println!(
                "  [{:<7}] {}: {}",
                s["status"].as_str().unwrap_or(""),
                s["id"].as_str().unwrap_or(""),
                s["detail"].as_str().unwrap_or("")
            );
        }
    }
    if ok {
        ExitCode::SUCCESS
    } else {
        ExitCode::from(1)
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    banner::maybe_print(&args);
    if args.is_empty() {
        print_help();
        return ExitCode::SUCCESS;
    }
    match args[0].as_str() {
        "login" | "auth" => cmd_login(&args[1..]),
        "pair" | "qr" => cmd_pair(&args[1..]),
        "devices" => cmd_devices(&args[1..]),
        "status" | "connectors" => cmd_status(&args[1..]),
        "install-connectors" => {
            let from_dir = args[1..]
                .windows(2)
                .find(|w| w[0] == "--from-dir")
                .map(|w| PathBuf::from(&w[1]));
            let base_url = args[1..]
                .windows(2)
                .find(|w| w[0] == "--base-url")
                .map(|w| w[1].clone());
            let update_mode = args[1..].iter().any(|a| a == "--update");
            let check_only = args[1..].iter().any(|a| a == "--check");
            let rep = ensure_or_update_all(
                from_dir.as_deref(),
                base_url.as_deref(),
                update_mode,
                check_only,
            );
            println!(
                "{}",
                serde_json::to_string_pretty(&rep).unwrap_or_else(|_| "{}".to_string())
            );
            let all_ok = rep
                .iter()
                .filter(|(k, _)| connectors::CONNECTOR_NAMES.contains(&k.as_str()))
                .all(|(_, v)| !v.starts_with("missing"));
            if all_ok {
                ExitCode::SUCCESS
            } else {
                ExitCode::from(1)
            }
        }
        "update" | "upgrade" => {
            let from_dir = args[1..]
                .windows(2)
                .find(|w| w[0] == "--from-dir")
                .map(|w| PathBuf::from(&w[1]));
            let base_url = args[1..]
                .windows(2)
                .find(|w| w[0] == "--base-url")
                .map(|w| w[1].clone());
            let check_only = args[1..].iter().any(|a| a == "--check");
            let as_json = args[1..].iter().any(|a| a == "--json");
            let rep =
                ensure_or_update_all(from_dir.as_deref(), base_url.as_deref(), true, check_only);
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&rep).unwrap_or_else(|_| "{}".to_string())
                );
            } else {
                for (name, status) in &rep {
                    println!("  {name:<12} {status}");
                }
            }
            let all_ok = rep
                .iter()
                .filter(|(k, _)| connectors::CONNECTOR_NAMES.contains(&k.as_str()))
                .all(|(_, v)| !v.starts_with("missing"));
            if all_ok {
                ExitCode::SUCCESS
            } else {
                ExitCode::from(1)
            }
        }
        "setup" => {
            let update_mode = args[1..].iter().any(|a| a == "--update");
            if env::var("WATCHMAN_SKIP_AUTO_INSTALL").ok().as_deref() != Some("1") {
                let _ = ensure_or_update_all(None, None, update_mode, false);
            }
            if let Some(inmem) = resolve_binary("inmem") {
                let _ = Command::new(&inmem)
                    .arg("install")
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .status();
            }
            let forwarded: Vec<String> = args[1..]
                .iter()
                .filter(|a| *a != "--update")
                .cloned()
                .collect();
            let code = exec_connector("inmem", &["setup"], &forwarded);
            let url = default_inmem_url();
            let tok = env::var("MEMORY_ADMIN_TOKEN").ok();
            if connectors::check_inmem_health(&url) {
                let _ = wait_for_models_settled_then_check_apis(&url, tok.as_deref(), 5);
            }
            code
        }
        "uninstall" | "unsetup" => cmd_uninstall(&args[1..]),
        "orch" => cmd_orch(&args[1..]),
        "guard" => exec_connector("inmem", &["guard"], &args[1..]),
        "handoff" => exec_connector("inmem", &["handoff"], &args[1..]),
        "recall" => exec_connector("inmem", &["recall"], &args[1..]),
        "doctor" => exec_connector("inmem", &["doctor"], &args[1..]),
        "run" => cmd_run(&args[1..]),
        "serve" => exec_connector("inmem", &["serve"], &args[1..]),
        "memory" | "inmem" => exec_connector("inmem", &[], &args[1..]),
        "code" | "incode" => exec_connector("incode", &[], &args[1..]),
        "veda" | "inveda" => exec_connector("inveda", &[], &args[1..]),
        "inspect" | "check" | "insi" => {
            if args[0] == "check" {
                exec_connector("insi", &["check"], &args[1..])
            } else {
                exec_connector("insi", &[], &args[1..])
            }
        }
        "agent" | "inagent" => exec_connector("inagent", &[], &args[1..]),
        "browse" | "inbrowse" => exec_connector("inbrowse", &[], &args[1..]),
        "config" => cmd_config(&args[1..]),
        "--version" | "-V" | "version" => {
            println!("watchman {}", env!("CARGO_PKG_VERSION"));
            ExitCode::SUCCESS
        }
        "--help" | "-h" | "help" => {
            print_help();
            ExitCode::SUCCESS
        }
        other => {
            eprintln!("[watchman] unknown subcommand: {other}");
            print_help();
            ExitCode::from(2)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::connectors::parse_insi_json;
    use super::heartbeat::{run_with_heartbeat, run_with_heartbeat_harness, HeartbeatSpec};
    use super::prompts::{extract_audit_verdict, extract_text_from_stream};
    use super::runner::strip_provider_prefix;
    use std::collections::BTreeMap;
    use std::path::PathBuf;

    #[test]
    fn parses_insi_json_findings() {
        let raw = r#"{"passed":false,"findings":[{"code":"SOURCEMAP_LOCAL_PATH_LEAK","file":"dist/app.js.map","message":"leaked /app/src"}]}"#;
        let (passed, findings) = parse_insi_json(raw, 1);
        assert!(!passed);
        assert_eq!(findings.len(), 1);
        assert!(findings[0].contains("SOURCEMAP_LOCAL_PATH_LEAK"));
        assert!(findings[0].contains("dist/app.js.map"));
    }

    #[test]
    fn extracts_last_auditor_verdict_from_stream_json() {
        let stream = concat!(
            "{\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"Checking files...\"}]}}\n",
            "{\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"Found leak.\\n{\\\"verdict\\\":\\\"FAIL\\\",\\\"issues\\\":[\\\"sourcemap leaks /app\\\"]}\"}]}}\n"
        );
        let text = extract_text_from_stream(stream);
        let verdict = extract_audit_verdict(&text);
        assert!(verdict.parsed_cleanly);
        assert_eq!(verdict.verdict, "FAIL");
        assert_eq!(verdict.issues, vec!["sourcemap leaks /app"]);

        // Also verify Antigravity (`agy >= 1.5`) `result.response` stream-json format
        let agy_stream = "{\"event\":\"result\",\"result\":{\"response\":\"Verified all checks.\\n{\\\"verdict\\\":\\\"FAIL\\\",\\\"issues\\\":[\\\"missing manifest field\\\"]}\"}}\n";
        let agy_verdict = extract_audit_verdict(&extract_text_from_stream(agy_stream));
        assert!(agy_verdict.parsed_cleanly);
        assert_eq!(agy_verdict.verdict, "FAIL");
        assert_eq!(agy_verdict.issues, vec!["missing manifest field"]);
    }

    #[test]
    fn prompts_stay_strictly_general_purpose() {
        let combined = format!(
            "{}\n{}\n{}",
            super::prompts::build_worker_prompt(
                "Task X",
                &["inmem".into(), "insi".into(), "inbrowse".into()],
                None
            ),
            super::prompts::build_auditor_prompt(
                "Task X",
                "",
                &["inmem".into(), "insi".into(), "inbrowse".into()],
                Some("status:\n M src/app.py"),
            ),
            super::prompts::build_remediation_prompt("Task X", &["test failed".into()]),
        )
        .to_lowercase();
        assert!(combined.contains("inbrowse"));
        assert!(combined.contains("git_diff_summary"));
        for forbidden in [
            "sourcemap",
            "sourcemappingurl",
            "vigenere",
            "pretrain-shard",
        ] {
            assert!(
                !combined.contains(forbidden),
                "unexpected benchmark hint: {forbidden}"
            );
        }
    }

    #[test]
    fn strips_provider_prefix_cleanly() {
        assert_eq!(
            strip_provider_prefix("google/gemini-4-hydrogen"),
            "gemini-4-hydrogen"
        );
        assert_eq!(strip_provider_prefix("gemini-4-carbon"), "gemini-4-carbon");
    }

    #[test]
    fn headless_models_gate_matches_desktop_after_warm_rule() {
        use super::connectors::{eval_models_settled, latest_docker_archive};
        let busy = serde_json::json!({
            "models": [
                { "id": "speech", "choice": "fast", "download": { "state": "ready" }, "warm": { "state": "warm" } },
                { "id": "voice", "download": { "state": "ready" }, "warm": { "state": "warming" } }
            ]
        });
        assert!(!eval_models_settled(&busy));

        let ready = serde_json::json!({
            "models": [
                { "id": "text", "download": { "state": "ready" }, "warm": { "state": "exempt" } },
                { "id": "speech", "choice": "fast", "download": { "state": "ready" }, "warm": { "state": "warm" } },
                { "id": "speech-small", "choice": "fast", "download": { "state": "none" } },
                { "id": "voice", "download": { "state": "ready" }, "warm": { "state": "warm" } }
            ]
        });
        assert!(eval_models_settled(&ready));
        assert_eq!(
            latest_docker_archive("<a href=\"docker-29.10.2.tgz\"></a>", ".tgz").as_deref(),
            Some("docker-29.10.2.tgz")
        );
    }

    #[test]
    fn heartbeat_runs_and_records_telemetry() {
        let tmp = tempfile::tempdir().expect("tempdir");
        #[cfg(windows)]
        let (prog, arg_list) = (
            PathBuf::from("cmd"),
            vec!["/C".to_string(), "echo hello-watchman".to_string()],
        );
        #[cfg(not(windows))]
        let (prog, arg_list) = (
            PathBuf::from("sh"),
            vec!["-c".to_string(), "echo hello-watchman".to_string()],
        );

        let spec = HeartbeatSpec {
            program: prog,
            workdir: tmp.path().to_path_buf(),
            env: BTreeMap::new(),
            primary_model: "gemini-4-hydrogen".to_string(),
            fallback_model: Some("gemini-4-carbon".to_string()),
            fallback_program: None,
            fallback_harness: None,
            fallback_harness_model: None,
            idle_timeout_secs: 10,
            max_retries: 1,
            phase_timeout_secs: None,
            stream_log: tmp.path().join("out.jsonl"),
            stderr_log: tmp.path().join("err.log"),
            heartbeat_log: tmp.path().join("hb.json"),
            account_tokens: Vec::new(),
            active_token_dest: None,
        };

        let report = run_with_heartbeat(&spec, |_| arg_list.clone()).expect("heartbeat run");
        assert_eq!(report.exit_code, 0);
        assert_eq!(report.attempts, 1);
        assert_eq!(report.stalls, 0);
        assert!(!report.fallback_triggered);
        assert!(report.bytes_stdout > 0);
        assert!(tmp.path().join("hb.json").is_file());
    }

    #[test]
    fn heartbeat_recovers_from_stall_and_escalates_to_fallback_model() {
        let tmp = tempfile::tempdir().expect("tempdir");
        #[cfg(windows)]
        let prog = PathBuf::from("powershell");
        #[cfg(not(windows))]
        let prog = PathBuf::from("sh");

        let spec = HeartbeatSpec {
            program: prog,
            workdir: tmp.path().to_path_buf(),
            env: BTreeMap::new(),
            primary_model: "primary-model".to_string(),
            fallback_model: Some("fallback-model".to_string()),
            fallback_program: None,
            fallback_harness: None,
            fallback_harness_model: None,
            idle_timeout_secs: 1,
            max_retries: 1,
            phase_timeout_secs: None,
            stream_log: tmp.path().join("stall_out.jsonl"),
            stderr_log: tmp.path().join("stall_err.log"),
            heartbeat_log: tmp.path().join("stall_hb.json"),
            account_tokens: Vec::new(),
            active_token_dest: None,
        };

        let report = run_with_heartbeat(&spec, |model| {
            #[cfg(windows)]
            {
                if model == "primary-model" {
                    vec![
                        "-NoProfile".into(),
                        "-Command".into(),
                        "Start-Sleep -Seconds 6".into(),
                    ]
                } else {
                    vec![
                        "-NoProfile".into(),
                        "-Command".into(),
                        "Write-Output recovered-on-fallback".into(),
                    ]
                }
            }
            #[cfg(not(windows))]
            {
                if model == "primary-model" {
                    vec!["-c".into(), "sleep 5".into()]
                } else {
                    vec!["-c".into(), "echo recovered-on-fallback".into()]
                }
            }
        })
        .expect("heartbeat fallback");

        assert_eq!(report.exit_code, 0);
        assert_eq!(report.attempts, 2);
        assert_eq!(report.stalls, 1);
        assert!(report.fallback_triggered);
        assert_eq!(report.model_used, "fallback-model");
        assert!(!report.timed_out);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn heartbeat_keeps_quiet_cpu_busy_child_alive() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let spec = HeartbeatSpec {
            program: PathBuf::from("sh"),
            workdir: tmp.path().to_path_buf(),
            env: BTreeMap::new(),
            primary_model: "primary-model".to_string(),
            fallback_model: Some("fallback-model".to_string()),
            fallback_program: None,
            fallback_harness: None,
            fallback_harness_model: None,
            idle_timeout_secs: 2,
            max_retries: 0,
            phase_timeout_secs: None,
            stream_log: tmp.path().join("cpu_out.jsonl"),
            stderr_log: tmp.path().join("cpu_err.log"),
            heartbeat_log: tmp.path().join("cpu_hb.json"),
            account_tokens: Vec::new(),
            active_token_dest: None,
        };

        // Quiet 3.2-second pure-CPU child (zero stdout until exit) must NOT be killed at idle_timeout_secs=2.
        let report = run_with_heartbeat(&spec, |_| {
            vec![
                "-c".into(),
                "end=$(($(date +%s) + 3)); i=0; while [ $(date +%s) -lt $end ]; do i=$((i + 1)); done; echo cpu-done-$i".into(),
            ]
        })
        .expect("cpu-active heartbeat");

        assert_eq!(report.exit_code, 0);
        assert_eq!(report.attempts, 1);
        assert_eq!(report.stalls, 0);
        assert!(!report.timed_out);
        assert!(report.bytes_stdout > 0);
    }

    #[cfg(not(windows))]
    #[test]
    fn heartbeat_fails_over_across_accounts_on_quota_or_model_error() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let acc0_dir = tmp.path().join("00_shinee");
        let acc1_dir = tmp.path().join("01_backup");
        std::fs::create_dir_all(&acc0_dir).unwrap();
        std::fs::create_dir_all(&acc1_dir).unwrap();
        let tok0 = acc0_dir.join("antigravity-oauth-token");
        let tok1 = acc1_dir.join("antigravity-oauth-token");
        let active = tmp.path().join("active-token");
        std::fs::write(&tok0, "ACC_SHINEE").unwrap();
        std::fs::write(&tok1, "ACC_BACKUP").unwrap();

        let spec = HeartbeatSpec {
            program: PathBuf::from("sh"),
            workdir: tmp.path().to_path_buf(),
            env: BTreeMap::new(),
            primary_model: "gemini-4-carbon".to_string(),
            fallback_model: Some("gemini-4-hydrogen".to_string()),
            fallback_program: None,
            fallback_harness: None,
            fallback_harness_model: None,
            idle_timeout_secs: 5,
            max_retries: 1,
            phase_timeout_secs: None,
            stream_log: tmp.path().join("acc_out.jsonl"),
            stderr_log: tmp.path().join("acc_err.log"),
            heartbeat_log: tmp.path().join("acc_hb.json"),
            account_tokens: vec![tok0, tok1],
            active_token_dest: Some(active.clone()),
        };

        let active_str = active.display().to_string();
        let report = run_with_heartbeat(&spec, |model| {
            vec![
                "-c".into(),
                format!(
                    "tok=$(cat {active_str}); if [ \"$tok\" = \"ACC_SHINEE\" ]; then echo 'error: invalid model selection (--model \"{model}\"): not available' >&2; exit 1; else echo \"ok-$tok-{model}\"; fi"
                ),
            ]
        })
        .expect("account failover");

        assert_eq!(report.exit_code, 0);
        assert_eq!(report.attempts, 2);
        assert_eq!(report.account_switches, 1);
        assert_eq!(report.account_used.as_deref(), Some("01_backup"));
        assert_eq!(report.model_used, "gemini-4-carbon");
        assert!(!report.fallback_triggered);
    }

    #[cfg(not(windows))]
    #[test]
    fn heartbeat_falls_back_to_fallback_model_on_nonzero_model_error() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let spec = HeartbeatSpec {
            program: PathBuf::from("sh"),
            workdir: tmp.path().to_path_buf(),
            env: BTreeMap::new(),
            primary_model: "gemini-4-carbon".to_string(),
            fallback_model: Some("gemini-4-hydrogen".to_string()),
            fallback_program: None,
            fallback_harness: None,
            fallback_harness_model: None,
            idle_timeout_secs: 5,
            max_retries: 1,
            phase_timeout_secs: None,
            stream_log: tmp.path().join("mod_out.jsonl"),
            stderr_log: tmp.path().join("mod_err.log"),
            heartbeat_log: tmp.path().join("mod_hb.json"),
            account_tokens: Vec::new(),
            active_token_dest: None,
        };

        let report = run_with_heartbeat(&spec, |model| {
            vec![
                "-c".into(),
                if model == "gemini-4-carbon" {
                    "echo 'error: --effort is not supported for model \"gemini-4-carbon\"' >&2; exit 1".into()
                } else {
                    format!("echo ok-fallback-{model}")
                },
            ]
        })
        .expect("model error fallback");

        assert_eq!(report.exit_code, 0);
        assert_eq!(report.attempts, 2);
        assert!(report.fallback_triggered);
        assert_eq!(report.model_used, "gemini-4-hydrogen");
    }

    #[test]
    fn heartbeat_strictly_caps_total_attempts_even_with_five_accounts() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let mut tokens = Vec::new();
        for idx in 0..5 {
            let dir = tmp.path().join(format!("0{idx}_acct"));
            std::fs::create_dir_all(&dir).unwrap();
            let tok = dir.join("antigravity-oauth-token");
            std::fs::write(&tok, format!("TOK_{idx}")).unwrap();
            tokens.push(tok);
        }
        let active = tmp.path().join("active-token");
        #[cfg(windows)]
        let (prog, arg_list) = (
            PathBuf::from("cmd"),
            vec![
                "/C".to_string(),
                "echo error: RESOURCE_EXHAUSTED 429 quota exceeded 1>&2 & exit /b 1".to_string(),
            ],
        );
        #[cfg(not(windows))]
        let (prog, arg_list) = (
            PathBuf::from("sh"),
            vec![
                "-c".to_string(),
                "echo 'error: RESOURCE_EXHAUSTED 429 quota exceeded' >&2; exit 1".to_string(),
            ],
        );

        let stderr_path = tmp.path().join("cap_err.log");
        let spec = HeartbeatSpec {
            program: prog,
            workdir: tmp.path().to_path_buf(),
            env: BTreeMap::new(),
            primary_model: "gemini-4-carbon".to_string(),
            fallback_model: Some("gemini-4-hydrogen".to_string()),
            fallback_program: None,
            fallback_harness: None,
            fallback_harness_model: None,
            idle_timeout_secs: 10,
            max_retries: 1,
            phase_timeout_secs: Some(30),
            stream_log: tmp.path().join("cap_out.jsonl"),
            stderr_log: stderr_path.clone(),
            heartbeat_log: tmp.path().join("cap_hb.json"),
            account_tokens: tokens,
            active_token_dest: Some(active),
        };

        let report = run_with_heartbeat(&spec, |_| arg_list.clone()).expect("capped attempts");
        assert_eq!(report.exit_code, 1);
        assert_eq!(report.attempts, 2, "max_retries=1 must strictly cap total attempts at 2");
        assert_eq!(report.account_switches, 1);
        let err_log = std::fs::read_to_string(&stderr_path).unwrap_or_default();
        assert!(
            err_log.contains("watchman attempt 2/2"),
            "stderr log must preserve both attempts instead of truncating attempt 1"
        );
    }

    #[test]
    fn heartbeat_enforces_shared_phase_timeout_across_attempts() {
        let tmp = tempfile::tempdir().expect("tempdir");
        #[cfg(windows)]
        let (prog, arg_list) = (
            PathBuf::from("powershell"),
            vec![
                "-NoProfile".to_string(),
                "-Command".to_string(),
                "Start-Sleep -Seconds 10".to_string(),
            ],
        );
        #[cfg(not(windows))]
        let (prog, arg_list) = (
            PathBuf::from("sh"),
            vec!["-c".to_string(), "sleep 10".to_string()],
        );

        let spec = HeartbeatSpec {
            program: prog,
            workdir: tmp.path().to_path_buf(),
            env: BTreeMap::new(),
            primary_model: "gemini-4-carbon".to_string(),
            fallback_model: Some("gemini-4-hydrogen".to_string()),
            fallback_program: None,
            fallback_harness: None,
            fallback_harness_model: None,
            idle_timeout_secs: 15,
            max_retries: 3,
            phase_timeout_secs: Some(2),
            stream_log: tmp.path().join("pt_out.jsonl"),
            stderr_log: tmp.path().join("pt_err.log"),
            heartbeat_log: tmp.path().join("pt_hb.json"),
            account_tokens: Vec::new(),
            active_token_dest: None,
        };

        let report = run_with_heartbeat(&spec, |_| arg_list.clone()).expect("phase timeout");
        assert!(report.timed_out);
        assert_eq!(report.attempts, 1, "phase timeout must stop immediately without retrying");
        assert!(
            report.elapsed_ms < 5000,
            "phase timeout took too long: {}ms",
            report.elapsed_ms
        );
    }

    #[test]
    fn heartbeat_does_not_false_trigger_retry_on_stream_word_internal() {
        let tmp = tempfile::tempdir().expect("tempdir");
        #[cfg(windows)]
        let (prog, arg_list) = (
            PathBuf::from("cmd"),
            vec![
                "/C".to_string(),
                "echo {\"step\":\"checked internal module and 429 rows\"} & exit /b 1".to_string(),
            ],
        );
        #[cfg(not(windows))]
        let (prog, arg_list) = (
            PathBuf::from("sh"),
            vec![
                "-c".to_string(),
                "echo '{\"step\":\"checked internal module and 429 rows\"}'; exit 1".to_string(),
            ],
        );

        let spec = HeartbeatSpec {
            program: prog,
            workdir: tmp.path().to_path_buf(),
            env: BTreeMap::new(),
            primary_model: "gemini-4-carbon".to_string(),
            fallback_model: Some("gemini-4-hydrogen".to_string()),
            fallback_program: None,
            fallback_harness: None,
            fallback_harness_model: None,
            idle_timeout_secs: 10,
            max_retries: 1,
            phase_timeout_secs: Some(30),
            stream_log: tmp.path().join("fp_out.jsonl"),
            stderr_log: tmp.path().join("fp_err.log"),
            heartbeat_log: tmp.path().join("fp_hb.json"),
            account_tokens: Vec::new(),
            active_token_dest: None,
        };

        let report = run_with_heartbeat(&spec, |_| arg_list.clone()).expect("no false retry");
        assert_eq!(report.exit_code, 1);
        assert_eq!(
            report.attempts, 1,
            "normal agent stdout containing 'internal' or '429' must not trigger false retries"
        );
        assert!(!report.fallback_triggered);
    }

    #[test]
    fn heartbeat_escalates_timeout_to_fallback_instead_of_account_rotation() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let mut tokens = Vec::new();
        for idx in 0..3 {
            let dir = tmp.path().join(format!("0{idx}_acct"));
            std::fs::create_dir_all(&dir).unwrap();
            let tok = dir.join("antigravity-oauth-token");
            std::fs::write(&tok, format!("TOK_{idx}")).unwrap();
            tokens.push(tok);
        }
        let active = tmp.path().join("active-token");
        #[cfg(windows)]
        let prog = PathBuf::from("cmd");
        #[cfg(not(windows))]
        let prog = PathBuf::from("sh");

        let spec = HeartbeatSpec {
            program: prog,
            workdir: tmp.path().to_path_buf(),
            env: BTreeMap::new(),
            primary_model: "gemini-4-carbon".to_string(),
            fallback_model: Some("gemini-4-hydrogen".to_string()),
            fallback_program: None,
            fallback_harness: None,
            fallback_harness_model: None,
            idle_timeout_secs: 10,
            max_retries: 1,
            phase_timeout_secs: Some(30),
            stream_log: tmp.path().join("to_out.jsonl"),
            stderr_log: tmp.path().join("to_err.log"),
            heartbeat_log: tmp.path().join("to_hb.json"),
            account_tokens: tokens,
            active_token_dest: Some(active),
        };

        let report = run_with_heartbeat(&spec, |model| {
            #[cfg(windows)]
            {
                if model == "gemini-4-carbon" {
                    vec![
                        "/C".into(),
                        "echo error: DEADLINE_EXCEEDED print timeout 1>&2 & exit /b 1".into(),
                    ]
                } else {
                    vec!["/C".into(), "echo ok-fallback".into()]
                }
            }
            #[cfg(not(windows))]
            {
                if model == "gemini-4-carbon" {
                    vec![
                        "-c".into(),
                        "echo 'error: DEADLINE_EXCEEDED print timeout' >&2; exit 1".into(),
                    ]
                } else {
                    vec!["-c".into(), "echo ok-fallback".into()]
                }
            }
        })
        .expect("timeout escalates to fallback");

        assert_eq!(report.exit_code, 0);
        assert_eq!(report.attempts, 2);
        assert_eq!(
            report.account_switches, 0,
            "deadline_exceeded must escalate to fallback model, not rotate OAuth accounts"
        );
        assert!(report.fallback_triggered);
        assert_eq!(report.model_used, "gemini-4-hydrogen");
    }

    #[test]
    fn heartbeat_escalates_content_safety_filter_to_fallback_instead_of_account_rotation() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let mut tokens = Vec::new();
        for idx in 0..3 {
            let dir = tmp.path().join(format!("0{idx}_acct"));
            std::fs::create_dir_all(&dir).unwrap();
            let tok = dir.join("antigravity-oauth-token");
            std::fs::write(&tok, format!("TOK_{idx}")).unwrap();
            tokens.push(tok);
        }
        let active = tmp.path().join("active-token");
        #[cfg(windows)]
        let prog = PathBuf::from("cmd");
        #[cfg(not(windows))]
        let prog = PathBuf::from("sh");

        let spec = HeartbeatSpec {
            program: prog,
            workdir: tmp.path().to_path_buf(),
            env: BTreeMap::new(),
            primary_model: "claude-opus-5-5-high".to_string(),
            fallback_model: Some("gemini-4-hydrogen".to_string()),
            fallback_program: None,
            fallback_harness: None,
            fallback_harness_model: None,
            idle_timeout_secs: 10,
            max_retries: 1,
            phase_timeout_secs: Some(30),
            stream_log: tmp.path().join("cf_out.jsonl"),
            stderr_log: tmp.path().join("cf_err.log"),
            heartbeat_log: tmp.path().join("cf_hb.json"),
            account_tokens: tokens,
            active_token_dest: Some(active),
        };

        let report = run_with_heartbeat(&spec, |model| {
            #[cfg(windows)]
            {
                if model == "claude-opus-5-5-high" {
                    vec![
                        "/C".into(),
                        "echo error: A response attempt was blocked by content safety filters 1>&2 & exit /b 3".into(),
                    ]
                } else {
                    vec!["/C".into(), "echo ok-cross-vendor-fallback".into()]
                }
            }
            #[cfg(not(windows))]
            {
                if model == "claude-opus-5-5-high" {
                    vec![
                        "-c".into(),
                        "echo '{\"event\":\"result\",\"result\":{\"status\":\"ERROR\",\"error\":\"agent executor error: A response attempt was blocked by content safety filters\"}}'; exit 3".into(),
                    ]
                } else {
                    vec!["-c".into(), "echo ok-cross-vendor-fallback".into()]
                }
            }
        })
        .expect("content filter escalates to fallback");

        assert_eq!(report.exit_code, 0);
        assert_eq!(report.attempts, 2);
        assert_eq!(
            report.account_switches, 0,
            "content safety filter must escalate to cross-vendor fallback model, not rotate OAuth accounts"
        );
        assert!(report.fallback_triggered);
        assert_eq!(report.model_used, "gemini-4-hydrogen");
    }

    #[test]
    fn heartbeat_fails_over_to_fallback_harness_codex_on_exhaustion() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let mut tokens = Vec::new();
        for idx in 0..2 {
            let dir = tmp.path().join(format!("0{idx}_acct"));
            std::fs::create_dir_all(&dir).unwrap();
            let tok = dir.join("antigravity-oauth-token");
            std::fs::write(&tok, format!("TOK_{idx}")).unwrap();
            tokens.push(tok);
        }
        let active = tmp.path().join("active-token");
        #[cfg(windows)]
        let prog = PathBuf::from("cmd");
        #[cfg(not(windows))]
        let prog = PathBuf::from("sh");

        let spec = HeartbeatSpec {
            program: prog.clone(),
            workdir: tmp.path().to_path_buf(),
            env: BTreeMap::new(),
            primary_model: "claude-sonnet-5-5-high".to_string(),
            fallback_model: Some("gemini-4-hydrogen".to_string()),
            fallback_program: Some(prog),
            fallback_harness: Some("codex".to_string()),
            fallback_harness_model: Some("gpt-6.3-astra".to_string()),
            idle_timeout_secs: 10,
            max_retries: 1,
            phase_timeout_secs: Some(30),
            stream_log: tmp.path().join("xh_out.jsonl"),
            stderr_log: tmp.path().join("xh_err.log"),
            heartbeat_log: tmp.path().join("xh_hb.json"),
            account_tokens: tokens,
            active_token_dest: Some(active),
        };

        let report = run_with_heartbeat_harness(&spec, "agy", |harness, model| {
            #[cfg(windows)]
            {
                if harness == "codex" {
                    vec!["/C".into(), format!("echo ok-from-{harness}-{model}")]
                } else {
                    vec![
                        "/C".into(),
                        "echo error: RESOURCE_EXHAUSTED 429 quota exceeded 1>&2 & exit /b 1".into(),
                    ]
                }
            }
            #[cfg(not(windows))]
            {
                if harness == "codex" {
                    vec!["-c".into(), format!("echo ok-from-{harness}-{model}")]
                } else {
                    vec![
                        "-c".into(),
                        "echo 'error: RESOURCE_EXHAUSTED 429 quota exceeded' >&2; exit 1".into(),
                    ]
                }
            }
        })
        .expect("cross-harness failover");

        assert_eq!(report.exit_code, 0);
        assert_eq!(report.attempts, 3);
        assert_eq!(report.account_switches, 1);
        assert!(report.fallback_triggered);
        assert_eq!(report.harness_used.as_deref(), Some("codex"));
        assert_eq!(report.model_used, "gpt-6.3-astra");
        assert_eq!(report.account_used.as_deref(), Some("harness:codex"));
    }
}
