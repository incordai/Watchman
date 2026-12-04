// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! ACCEPTANCE, BY HAND, ON A MAC: a first start on a machine with nothing, through the
//! code Watchman runs at launch (`host::ensure` with the real `SystemOps`), and an agent
//! installed after that start. Not run by `cargo test`: it starts a real launchd job.
//!
//! ```text
//! FRESH_ENGINE=<built engine> FRESH_HOME=<new empty folder> FRESH_PORT=<free port> \
//!   cargo test --lib fresh_start -- --ignored --nocapture --test-threads=1
//! ```
//!
//! NOTHING REAL CAN BE TOUCHED: the test refuses to start unless every path the engine
//! config names is inside `FRESH_HOME`, the launchd label is not the real one, and the
//! port is not the real engine's. The job runs with `HOME` set to `FRESH_HOME` in its
//! plist (launchd would otherwise give it the real home), a bare launchd `PATH` as on a
//! real login (the engine widens it itself, `tool_path.rs`), and no peer-to-peer.
//! Cocoa's `NSHomeDirectory` ignores `HOME`, so no app with a window is run this way.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use super::config::{EngineConfig, Machine};
use super::host::{self, EngineStatus, Stage};
use super::{stamp_of, SystemOps};

const LABEL: &str = "ai.incord.fresh-test";

fn var(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is not set"))
}

fn read(path: &Path) -> String {
    std::fs::read_to_string(path).unwrap_or_default()
}

fn count(text: &str, needle: &str) -> usize {
    text.matches(needle).count()
}

fn wait_for(what: &str, secs: u64, mut ok: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(secs);
    while !ok() {
        assert!(Instant::now() < deadline, "after {secs} s: {what}");
        std::thread::sleep(Duration::from_millis(500));
    }
}

#[test]
#[ignore = "starts a real launchd job under its own label; see the module notes"]
fn a_fresh_home_gets_one_engine_start_and_every_agent_wired_then_a_later_agent_too() {
    let engine = PathBuf::from(var("FRESH_ENGINE"));
    let home = PathBuf::from(var("FRESH_HOME"));
    let port = var("FRESH_PORT");
    assert!(port != "9180", "the real engine's port");
    assert!(
        home.is_absolute() && home.is_dir(),
        "FRESH_HOME must be an existing folder"
    );

    // Agents already installed when Watchman first starts: a Claude profile, Cursor, Codex.
    for dir in [".claude", ".cursor", ".codex"] {
        std::fs::create_dir_all(home.join(dir)).unwrap();
    }
    let config_dir = home.join("watchman-config");
    std::fs::create_dir_all(&config_dir).unwrap();
    let home_s = home.display().to_string();
    let overrides = serde_json::json!({
        "address": format!("127.0.0.1:{port}"),
        "env": {
            "MEMORY_SERVICE_BIND": format!("127.0.0.1:{port}"),
            "MEMORY_P2P_ENABLED": "0",
            "MEMORY_JOBS_INTERVAL_SECS": "20",
            "HOME": home_s,
        },
        "supervisor": {
            "macos_label": LABEL,
            "macos_plist": format!("{home_s}/Library/LaunchAgents/{LABEL}.plist"),
        },
    });
    std::fs::write(
        config_dir.join(super::config::OVERRIDE_FILE),
        overrides.to_string(),
    )
    .unwrap();
    let machine = Machine {
        home: home_s.clone(),
        user: "fresh".into(),
        incord_home: Some(format!("{home_s}/.incord")),
        agent_config_dir: None,
    };
    let cfg = EngineConfig::load(Some(&config_dir), &machine).unwrap();

    // PROOF BEFORE STARTING: nothing the engine or the service would write is outside the fresh home.
    assert_eq!(cfg.supervisor.macos_label, LABEL);
    for (what, path) in [
        ("log", cfg.log_file.clone()),
        ("console log", cfg.console_log.clone()),
        ("stamp", cfg.stamp_file.clone()),
        ("plist", cfg.supervisor.macos_plist.clone()),
    ] {
        assert!(
            path.starts_with(&home),
            "{what} {} is outside {}",
            path.display(),
            home.display()
        );
    }
    for (k, v) in &cfg.env {
        if v.starts_with('/') {
            assert!(v.starts_with(&home_s), "env {k}={v} is outside {home_s}");
        }
    }
    let job_home = cfg
        .env
        .iter()
        .find(|(k, _)| k == "HOME")
        .map(|(_, v)| v.as_str());
    assert_eq!(
        job_home,
        Some(home_s.as_str()),
        "the job's HOME is the fresh home, not launchd's"
    );
    assert!(cfg.origin().ends_with(&port), "{}", cfg.origin());

    let ops = SystemOps {
        cfg: &cfg,
        engine: engine.clone(),
    };
    let bundled = stamp_of(&engine).unwrap();
    let mut status = EngineStatus::new(&cfg, Some(engine.display().to_string()));
    host::ensure(&ops, &cfg, Some(bundled), &mut status, &mut |_| {});
    eprintln!("stage={:?} message={}", status.stage, status.message);
    eprintln!("problems={:?}", status.problems);
    for s in &status.steps {
        eprintln!("setup step {} [{}] {}", s.step, s.status, s.detail);
    }

    let console = read(&cfg.console_log);
    let log = read(&cfg.log_file);
    let starts = count(&log, "logging to file");
    eprintln!(
        "engine starts in the log: {starts}; MEMORY_ADMIN_TOKEN errors in the console log: {}",
        count(&console, "MEMORY_ADMIN_TOKEN")
    );
    assert_eq!(status.stage, Stage::Ready, "{status:?}");
    assert_eq!(
        count(&console, "MEMORY_ADMIN_TOKEN"),
        0,
        "the service started before install wrote the config"
    );
    assert_eq!(
        starts, 1,
        "the engine started more than once on a first start"
    );

    // Every installed agent got its entries, by the setup run and the engine's own upkeep.
    let memory_url = "/v1/memory/mcp";
    for file in [
        home.join(".claude.json"),
        home.join(".cursor/mcp.json"),
        home.join(".codex/config.toml"),
    ] {
        let text = read(&file);
        assert!(
            text.contains(memory_url),
            "{} has no memory server:\n{text}",
            file.display()
        );
    }

    // An agent installed after the first start is wired by the engine's next pass.
    std::fs::create_dir_all(home.join(".continue")).unwrap();
    let uid = String::from_utf8(
        std::process::Command::new("id")
            .arg("-u")
            .output()
            .unwrap()
            .stdout,
    )
    .unwrap();
    let target = format!("gui/{}/{LABEL}", uid.trim());
    let kicked = std::process::Command::new("launchctl")
        .args(["kickstart", "-k", &target])
        .status()
        .unwrap();
    assert!(kicked.success(), "could not restart the fresh job");
    wait_for("Continue's config got the memory server", 120, || {
        read(&home.join(".continue/config.json")).contains(memory_url)
    });
    eprintln!(
        "agent installed later: wired. engine starts now: {}",
        count(&read(&cfg.log_file), "logging to file")
    );

    let _ = std::process::Command::new("launchctl")
        .args(["bootout", &target])
        .status();
}
