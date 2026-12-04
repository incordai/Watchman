// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Making sure the memory engine Watchman ships is the one running.
//!
//! `ensure` runs once per launch on its own thread (`memory_engine::init`,
//! from `lib.rs` setup), and again when the owner asks for a repair
//! (`memory_engine_repair`). In order:
//!
//! 1. The OS service is (re)written for the bundled engine, so an upgraded
//!    Watchman always re-declares how its engine runs (`supervisor.rs`).
//! 2. Is an engine answering, and is it the one Watchman ships? The engine
//!    reports no build of its own (`/v1/memory/health` carries only the crate
//!    version), so Watchman keeps a stamp of the engine it last started: its
//!    path and checksum (`stamp_file`). An engine answering with no stamp, or
//!    another stamp, is someone else's (the Incord Memory app's, or an older
//!    Watchman's): it is asked to stop (it closes its stores; never killed, a
//!    killed engine walks its whole store on the next start) and replaced.
//!    If it refuses, it is left running and that is reported.
//! 3. With nothing answering: `install` (models and the admin token, both
//!    skipped when present; the engine decides, not Watchman), then the OS
//!    service is started, or, if it could not be registered, the engine is
//!    started directly. Only an answering health check counts as started:
//!    a second engine exits 0 too.
//! 4. `setup --json`: the engine wires the agents on this machine (hooks, MCP,
//!    rules). Its steps are shown; a failed step does not change its exit
//!    code, so each line is read.
//!
//! Every action goes through [`Ops`]; `SystemOps` (`memory_engine/mod.rs`) is
//! the real one, the tests drive a fake.

use serde::{Deserialize, Serialize};

use super::config::EngineConfig;

/// The stamp of an engine: where it is and what it is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Stamp {
    pub engine: String,
    pub sha256: String,
}

/// One line of `setup --json`, as the engine wrote it
/// (`Inmem` `cli/setup.rs`: step, label, status, detail).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SetupStep {
    pub step: String,
    #[serde(default)]
    pub label: String,
    pub status: String,
    #[serde(default)]
    pub detail: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Stage {
    /// Not started yet.
    Idle,
    Checking,
    /// This Watchman ships no engine (a development build); it uses whatever
    /// answers at the configured address.
    External,
    /// Someone else's engine is being stopped so Watchman's can run.
    Replacing,
    /// `install`: models (downloaded once) and the admin token.
    Preparing,
    Starting,
    /// `setup`: the agents on this machine are being wired.
    Provisioning,
    Ready,
    Error,
}

/// What the window shows (`memory_engine_status`, and the
/// `memory-engine-status` event on every change).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    pub stage: Stage,
    pub message: String,
    /// `http://host:port`.
    pub origin: String,
    /// The bundled engine, when this Watchman ships one.
    pub engine: Option<String>,
    /// The engine's log file.
    pub log_file: String,
    /// Whether the OS keeps the engine running (`supervisor.rs`).
    pub supervised: bool,
    /// What went wrong along the way, even when the engine ended up running.
    pub problems: Vec<String>,
    /// The latest output of `install`, newest last.
    pub output: Vec<String>,
    pub steps: Vec<SetupStep>,
}

impl EngineStatus {
    pub fn new(cfg: &EngineConfig, engine: Option<String>) -> Self {
        EngineStatus {
            stage: Stage::Idle,
            message: String::new(),
            origin: cfg.origin(),
            engine,
            log_file: cfg.log_file.display().to_string(),
            supervised: false,
            problems: Vec::new(),
            output: Vec::new(),
            steps: Vec::new(),
        }
    }
}

/// The most `install` output lines kept for the window.
pub const OUTPUT_LINES: usize = 40;

/// How long `ensure` waits for a running engine to say which binary it is: it
/// reads its own file in the background after it starts (`self_identity.rs`).
const IDENTITY_WAIT_SECS: u64 = 10;

/// The actions `ensure` takes. Each blocks until done.
pub trait Ops {
    /// Whether an engine answers its health check now.
    fn engine_up(&self) -> bool;
    /// Wait, bounded, for the engine to answer.
    fn wait_up(&self, secs: u64) -> bool;
    fn register(&self) -> Result<(), String>;
    fn start_supervised(&self) -> Result<(), String>;
    fn start_direct(&self) -> Result<(), String>;
    /// Ask the running engine to stop and wait until its stores are closed.
    fn stop(&self) -> Result<(), String>;
    fn install(&self, line: &mut dyn FnMut(String)) -> Result<(), String>;
    fn setup(
        &self,
        step: &mut dyn FnMut(SetupStep),
        line: &mut dyn FnMut(String),
    ) -> Result<(), String>;
    fn read_stamp(&self) -> Option<Stamp>;
    fn write_stamp(&self, stamp: &Stamp) -> Result<(), String>;
    /// The running engine's own SHA-256, as its health check reports it
    /// (`exe_sha256`), waiting up to `wait_secs` for it to be read after its
    /// start. `None`: it does not say (an engine from before it did).
    fn running_sha256(&self, _wait_secs: u64) -> Option<String> {
        None
    }
}

/// Bring Watchman's engine up and wire the agents. `bundled` is the stamp of
/// the engine Watchman ships; `None` when it ships none. `report` is called
/// with the status after every change.
pub fn ensure(
    ops: &dyn Ops,
    cfg: &EngineConfig,
    bundled: Option<Stamp>,
    status: &mut EngineStatus,
    report: &mut dyn FnMut(&EngineStatus),
) {
    let set = |status: &mut EngineStatus,
               report: &mut dyn FnMut(&EngineStatus),
               stage: Stage,
               message: String| {
        // The first install runs for minutes: every step it takes and every failure is in
        // `watchman.log`, not only in the window (live 2026-11-12: 21 min of install left
        // only `app.start`).
        crate::app_log::line(
            if stage == Stage::Error {
                "engine.error"
            } else {
                "engine.stage"
            },
            &message,
        );
        status.stage = stage;
        status.message = message;
        report(status);
    };
    status.problems.clear();
    status.output.clear();
    status.steps.clear();
    set(
        status,
        report,
        Stage::Checking,
        "Checking the memory engine…".into(),
    );

    let Some(bundled) = bundled else {
        let up = ops.engine_up();
        let message = if up {
            format!(
                "This Watchman ships no engine; it uses the one answering at {}.",
                cfg.origin()
            )
        } else {
            format!(
                "This Watchman ships no engine, and none answers at {}.",
                cfg.origin()
            )
        };
        set(
            status,
            report,
            if up { Stage::External } else { Stage::Error },
            message,
        );
        return;
    };

    // THE OS SERVICE IS REGISTERED AFTER `install` WHEN NO ENGINE RUNS. Registering
    // starts it on macOS (launchd's `RunAtLoad` starts a service the moment it is
    // bootstrapped), and the engine then exits with "MEMORY_ADMIN_TOKEN required"
    // because `install` has not yet written its config, and launchd starts it again
    // every 10 s until `install` ends. A machine whose engine already runs has its
    // config, so it is registered at once as before.
    let mut up = ops.engine_up();
    let mut registered = false;
    if up {
        register_service(ops, status);
        registered = true;
        up = ops.engine_up();
    }
    // THE INSTALLER ALREADY STARTED THIS VERY ENGINE. An update replaces the
    // engine and restarts it without this stamp, which only a start below
    // writes; taking it for "another engine" stopped it while it was still
    // opening its stores and started it again (measured 2026-10-23: two stores
    // left to repair, the window ~20 s without an engine). The engine says
    // which binary it is (`exe_sha256`): the one shipped is kept, and stamped.
    if up
        && ops.read_stamp().as_ref() != Some(&bundled)
        && ops.running_sha256(IDENTITY_WAIT_SECS).as_deref() == Some(bundled.sha256.as_str())
    {
        if let Err(e) = ops.write_stamp(&bundled) {
            status.problems.push(format!(
                "Watchman could not record which engine is running: {e}"
            ));
        }
    }
    if up && ops.read_stamp().as_ref() != Some(&bundled) {
        set(
            status,
            report,
            Stage::Replacing,
            "Another memory engine is running; asking it to stop so Watchman's can run…".into(),
        );
        match ops.stop() {
            Ok(()) => up = ops.engine_up(),
            Err(e) => {
                status.problems.push(format!(
                    "The running engine did not stop, so it was left running: {e}"
                ));
            }
        }
    }

    if !up {
        set(
            status,
            report,
            Stage::Preparing,
            "Preparing the memory engine (the first run downloads its search model)…".into(),
        );
        let installed = ops.install(&mut |line| {
            push_output(status, line);
            report(status);
        });
        if let Err(e) = installed {
            set(
                status,
                report,
                Stage::Error,
                format!("The memory engine could not be prepared: {e}"),
            );
            return;
        }
        if !registered {
            // The config is written now, so a service that starts at once finds it.
            register_service(ops, status);
        }
        set(
            status,
            report,
            Stage::Starting,
            "Starting the memory engine…".into(),
        );
        let started = if status.supervised {
            ops.start_supervised().or_else(|e| {
                status
                    .problems
                    .push(format!("The OS service did not start the engine: {e}"));
                ops.start_direct()
            })
        } else {
            ops.start_direct()
        };
        if let Err(e) = started {
            set(
                status,
                report,
                Stage::Error,
                format!("The memory engine could not be started: {e}"),
            );
            return;
        }
        if !ops.wait_up(cfg.timeouts.start_secs) {
            set(
                status,
                report,
                Stage::Error,
                format!(
                    "The memory engine did not answer within {} s. Its log is {}.",
                    cfg.timeouts.start_secs,
                    cfg.log_file.display()
                ),
            );
            return;
        }
        if let Err(e) = ops.write_stamp(&bundled) {
            status.problems.push(format!(
                "Watchman could not record which engine it started: {e}"
            ));
        }
    }

    set(
        status,
        report,
        Stage::Provisioning,
        "Connecting your coding agents to memory…".into(),
    );
    // Both callbacks report as they arrive; they share the status through a
    // cell because `setup` holds both at once.
    let shared = std::cell::RefCell::new((status, report));
    let provisioned = ops.setup(
        &mut |step| {
            let (status, report) = &mut *shared.borrow_mut();
            status.steps.push(step);
            report(status);
        },
        &mut |line| {
            let (status, report) = &mut *shared.borrow_mut();
            push_output(status, line);
            report(status);
        },
    );
    let (status, report) = shared.into_inner();
    if let Err(e) = provisioned {
        status
            .problems
            .push(format!("Connecting the agents failed: {e}"));
    }
    let failed: Vec<String> = status
        .steps
        .iter()
        .filter(|s| s.status == "failed")
        .map(|s| {
            format!(
                "{}: {}",
                if s.label.is_empty() {
                    &s.step
                } else {
                    &s.label
                },
                s.detail
            )
        })
        .collect();
    // Each failed step in `watchman.log` too: the window's card is gone at the next launch, and
    // the first-launch card of 2026-11-15 left no record of which step it was.
    for line in &failed {
        crate::app_log::line("engine.setup_failed", line);
    }
    status.problems.extend(failed);
    set(
        status,
        report,
        Stage::Ready,
        format!("The memory engine is running at {}.", cfg.origin()),
    );
}

/// Register the OS service; whether it could be is `status.supervised`, and why
/// not is a problem shown to the owner.
fn register_service(ops: &dyn Ops, status: &mut EngineStatus) {
    match ops.register() {
        Ok(()) => status.supervised = true,
        Err(e) => {
            status.supervised = false;
            status.problems.push(format!("The OS service could not be set up, so nothing restarts the engine if it stops: {e}"));
        }
    }
}

/// Keep `line`, and only the newest [`OUTPUT_LINES`].
fn push_output(status: &mut EngineStatus, line: String) {
    // Every line of `install` and `setup` goes to `watchman.log` as it comes; the window keeps only the newest.
    crate::app_log::line("engine.output", &line);
    status.output.push(line);
    let extra = status.output.len().saturating_sub(OUTPUT_LINES);
    status.output.drain(..extra);
}

#[cfg(test)]
#[path = "host_tests.rs"]
mod tests;
