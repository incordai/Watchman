//! `ensure` against a fake machine: which actions it takes, in which order,
//! and what it tells the window.

use std::cell::RefCell;

use super::*;
use crate::memory_engine::config::Machine;

/// A machine whose engine answers or not, and whose actions succeed or fail
/// as told. Every action is recorded in order.
#[derive(Default)]
struct Fake {
    up: RefCell<bool>,
    stamp: RefCell<Option<Stamp>>,
    calls: RefCell<Vec<&'static str>>,
    register_fails: bool,
    stop_fails: bool,
    install_fails: bool,
    supervised_start_fails: bool,
    /// Starting brings the engine up (a failed start, or one that never
    /// answers, leaves it down).
    start_brings_up: bool,
    failed_setup_step: bool,
    /// What the running engine says it is (`exe_sha256`); `None`: an engine that does not say.
    running_sha: Option<String>,
}

impl Fake {
    fn calls(&self) -> Vec<&'static str> {
        self.calls.borrow().clone()
    }
    fn call(&self, name: &'static str) {
        self.calls.borrow_mut().push(name);
    }
}

impl Ops for Fake {
    fn engine_up(&self) -> bool {
        *self.up.borrow()
    }
    fn wait_up(&self, _secs: u64) -> bool {
        self.call("wait_up");
        *self.up.borrow()
    }
    fn register(&self) -> Result<(), String> {
        self.call("register");
        if self.register_fails {
            Err("schtasks refused".into())
        } else {
            Ok(())
        }
    }
    fn start_supervised(&self) -> Result<(), String> {
        self.call("start_supervised");
        if self.supervised_start_fails {
            return Err("task would not run".into());
        }
        *self.up.borrow_mut() = self.start_brings_up;
        Ok(())
    }
    fn start_direct(&self) -> Result<(), String> {
        self.call("start_direct");
        *self.up.borrow_mut() = self.start_brings_up;
        Ok(())
    }
    fn stop(&self) -> Result<(), String> {
        self.call("stop");
        if self.stop_fails {
            return Err("the engine is still closing its stores".into());
        }
        *self.up.borrow_mut() = false;
        Ok(())
    }
    fn install(&self, line: &mut dyn FnMut(String)) -> Result<(), String> {
        self.call("install");
        line("model already present, skipping".into());
        if self.install_fails {
            Err("checksum mismatch".into())
        } else {
            Ok(())
        }
    }
    fn setup(
        &self,
        step: &mut dyn FnMut(SetupStep),
        _line: &mut dyn FnMut(String),
    ) -> Result<(), String> {
        self.call("setup");
        step(SetupStep {
            step: "hooks:claude".into(),
            label: "Claude Code hooks".into(),
            status: "ok".into(),
            detail: String::new(),
        });
        if self.failed_setup_step {
            step(SetupStep {
                step: "rules".into(),
                label: String::new(),
                status: "failed".into(),
                detail: "engine not answering".into(),
            });
        }
        Ok(())
    }
    fn read_stamp(&self) -> Option<Stamp> {
        self.stamp.borrow().clone()
    }
    fn write_stamp(&self, stamp: &Stamp) -> Result<(), String> {
        self.call("write_stamp");
        *self.stamp.borrow_mut() = Some(stamp.clone());
        Ok(())
    }
    fn running_sha256(&self, _wait_secs: u64) -> Option<String> {
        self.running_sha.clone()
    }
}

fn cfg() -> EngineConfig {
    let machine = Machine {
        home: "/home/ada".into(),
        user: "ada".into(),
        incord_home: None,
        agent_config_dir: None,
    };
    EngineConfig::load(None, &machine).unwrap()
}

fn ours() -> Stamp {
    Stamp {
        engine: "/opt/watchman/incord-memory-service".into(),
        sha256: "a".repeat(64),
    }
}

/// Run `ensure`; the final status and every stage it reported, in order.
fn run(fake: &Fake, bundled: Option<Stamp>) -> (EngineStatus, Vec<Stage>) {
    let cfg = cfg();
    let mut status = EngineStatus::new(&cfg, None);
    let mut stages = Vec::new();
    ensure(fake, &cfg, bundled, &mut status, &mut |s| {
        if stages.last() != Some(&s.stage) {
            stages.push(s.stage);
        }
    });
    (status, stages)
}

#[test]
fn a_machine_with_no_engine_gets_it_installed_started_and_stamped() {
    let fake = Fake {
        start_brings_up: true,
        ..Fake::default()
    };
    let (status, stages) = run(&fake, Some(ours()));
    assert_eq!(
        fake.calls(),
        [
            "install",
            "register",
            "start_supervised",
            "wait_up",
            "write_stamp",
            "setup"
        ]
    );
    assert_eq!(*fake.stamp.borrow(), Some(ours()));
    assert_eq!(status.stage, Stage::Ready);
    assert!(status.supervised);
    assert!(status.problems.is_empty(), "{:?}", status.problems);
    assert_eq!(status.output, ["model already present, skipping"]);
    assert_eq!(
        stages,
        [
            Stage::Checking,
            Stage::Preparing,
            Stage::Starting,
            Stage::Provisioning,
            Stage::Ready
        ]
    );
}

#[test]
fn watchmans_own_running_engine_is_left_alone() {
    let fake = Fake {
        up: RefCell::new(true),
        stamp: RefCell::new(Some(ours())),
        ..Fake::default()
    };
    let (status, _) = run(&fake, Some(ours()));
    assert_eq!(fake.calls(), ["register", "setup"]);
    assert_eq!(status.stage, Stage::Ready);
}

#[test]
fn another_apps_running_engine_is_stopped_cleanly_and_replaced() {
    // An engine answers, but Watchman never started it (no stamp): the
    // Incord Memory app's, say.
    let fake = Fake {
        up: RefCell::new(true),
        start_brings_up: true,
        ..Fake::default()
    };
    let (status, stages) = run(&fake, Some(ours()));
    assert_eq!(
        fake.calls(),
        [
            "register",
            "stop",
            "install",
            "start_supervised",
            "wait_up",
            "write_stamp",
            "setup"
        ]
    );
    assert_eq!(*fake.stamp.borrow(), Some(ours()));
    assert_eq!(stages[1], Stage::Replacing);
    assert_eq!(status.stage, Stage::Ready);
}

#[test]
fn an_older_watchman_engine_is_replaced_after_an_upgrade() {
    let older = Stamp {
        sha256: "b".repeat(64),
        ..ours()
    };
    let fake = Fake {
        up: RefCell::new(true),
        stamp: RefCell::new(Some(older)),
        start_brings_up: true,
        ..Fake::default()
    };
    run(&fake, Some(ours()));
    assert!(
        fake.calls().starts_with(&["register", "stop", "install"]),
        "{:?}",
        fake.calls()
    );
    assert_eq!(*fake.stamp.borrow(), Some(ours()));
}

/// AN UPDATE IS NOT ANOTHER ENGINE (measured 2026-10-23): the installer
/// replaced the engine and restarted it without the stamp; Watchman stopped its
/// own new engine while it opened its stores, left two to repair and the window
/// ~20 s without an engine. The engine says which binary it is: the one shipped
/// is kept running and stamped, never stopped.
#[test]
fn the_engine_an_update_already_started_is_kept_and_stamped_not_restarted() {
    let older = Stamp { engine: ours().engine, sha256: "b".repeat(64) };
    let fake = Fake {
        up: RefCell::new(true),
        stamp: RefCell::new(Some(older.clone())),
        running_sha: Some(ours().sha256),
        start_brings_up: true,
        ..Fake::default()
    };
    run(&fake, Some(ours()));
    assert!(!fake.calls().contains(&"stop"), "the running engine is ours: {:?}", fake.calls());
    assert!(!fake.calls().contains(&"install"), "{:?}", fake.calls());
    assert_eq!(*fake.stamp.borrow(), Some(ours()));

    // An engine that says it is another binary is still replaced.
    let other = Fake {
        up: RefCell::new(true),
        stamp: RefCell::new(Some(older)),
        running_sha: Some("c".repeat(64)),
        start_brings_up: true,
        ..Fake::default()
    };
    run(&other, Some(ours()));
    assert!(other.calls().starts_with(&["register", "stop", "install"]), "{:?}", other.calls());
}

#[test]
fn an_engine_that_will_not_stop_is_left_running_never_killed_and_said() {
    let fake = Fake {
        up: RefCell::new(true),
        stop_fails: true,
        ..Fake::default()
    };
    let (status, _) = run(&fake, Some(ours()));
    // Nothing is started over it, and it is not recorded as Watchman's.
    assert_eq!(fake.calls(), ["register", "stop", "setup"]);
    assert_eq!(*fake.stamp.borrow(), None);
    assert_eq!(status.stage, Stage::Ready);
    assert!(
        status
            .problems
            .iter()
            .any(|p| p.contains("did not stop") && p.contains("still closing")),
        "{:?}",
        status.problems
    );
}

#[test]
fn without_the_os_service_the_engine_is_started_directly_and_that_is_said() {
    let fake = Fake {
        register_fails: true,
        start_brings_up: true,
        ..Fake::default()
    };
    let (status, _) = run(&fake, Some(ours()));
    assert_eq!(
        fake.calls(),
        [
            "install",
            "register",
            "start_direct",
            "wait_up",
            "write_stamp",
            "setup"
        ]
    );
    assert!(!status.supervised);
    assert!(status
        .problems
        .iter()
        .any(|p| p.contains("nothing restarts the engine") && p.contains("schtasks refused")));
}

#[test]
fn a_service_that_will_not_start_falls_back_to_a_direct_start() {
    let fake = Fake {
        supervised_start_fails: true,
        start_brings_up: true,
        ..Fake::default()
    };
    let (status, _) = run(&fake, Some(ours()));
    assert_eq!(
        fake.calls(),
        [
            "install",
            "register",
            "start_supervised",
            "start_direct",
            "wait_up",
            "write_stamp",
            "setup"
        ]
    );
    assert_eq!(status.stage, Stage::Ready);
    assert!(status
        .problems
        .iter()
        .any(|p| p.contains("task would not run")));
}

#[test]
fn an_engine_that_never_answers_is_an_error_naming_its_log_and_not_stamped() {
    let fake = Fake {
        start_brings_up: false,
        ..Fake::default()
    };
    let (status, _) = run(&fake, Some(ours()));
    assert_eq!(
        fake.calls(),
        ["install", "register", "start_supervised", "wait_up"]
    );
    assert_eq!(status.stage, Stage::Error);
    // It names the log the engine itself writes, the one with the reason.
    assert!(
        status
            .message
            .contains(&cfg().log_file.display().to_string()),
        "{}",
        status.message
    );
    assert_eq!(*fake.stamp.borrow(), None);
}

#[test]
fn a_failed_install_stops_before_starting_anything() {
    let fake = Fake {
        install_fails: true,
        start_brings_up: true,
        ..Fake::default()
    };
    let (status, _) = run(&fake, Some(ours()));
    assert_eq!(fake.calls(), ["install"], "no service is registered for an engine that cannot be prepared");
    assert_eq!(status.stage, Stage::Error);
    assert!(status.message.contains("checksum mismatch"));
}

/// A service that starts the moment it is registered (launchd's `RunAtLoad`) must find
/// the config `install` writes, or the engine exits with "MEMORY_ADMIN_TOKEN required"
/// and restarts every 10 s until the install ends. With no engine running the service is
/// registered only after `install` has finished; with one running it is registered at
/// once, as before.
/// FAILS if `register` runs before `install` on a machine with no engine.
#[test]
fn the_service_is_registered_only_after_install_has_written_the_config() {
    let fresh = Fake { start_brings_up: true, ..Fake::default() };
    run(&fresh, Some(ours()));
    let calls = fresh.calls();
    let at = |name: &str| calls.iter().position(|c| *c == name).unwrap_or_else(|| panic!("{name} not called: {calls:?}"));
    assert!(at("install") < at("register"), "{calls:?}");
    assert!(at("register") < at("start_supervised"), "{calls:?}");

    let running = Fake { up: RefCell::new(true), stamp: RefCell::new(Some(ours())), ..Fake::default() };
    run(&running, Some(ours()));
    assert_eq!(running.calls().first(), Some(&"register"), "a running engine keeps its service registered first");
}

#[test]
fn a_failed_setup_step_is_shown_even_though_setup_exits_zero() {
    let fake = Fake {
        up: RefCell::new(true),
        stamp: RefCell::new(Some(ours())),
        failed_setup_step: true,
        ..Fake::default()
    };
    let (status, _) = run(&fake, Some(ours()));
    assert_eq!(status.steps.len(), 2);
    assert!(
        status
            .problems
            .iter()
            .any(|p| p == "rules: engine not answering"),
        "{:?}",
        status.problems
    );
}

#[test]
fn a_watchman_shipping_no_engine_only_reports_the_one_it_finds() {
    let up = Fake {
        up: RefCell::new(true),
        ..Fake::default()
    };
    let (status, _) = run(&up, None);
    assert!(up.calls().is_empty(), "{:?}", up.calls());
    assert_eq!(status.stage, Stage::External);

    let down = Fake::default();
    let (status, _) = run(&down, None);
    assert!(down.calls().is_empty());
    assert_eq!(status.stage, Stage::Error);
    assert!(status.message.contains("127.0.0.1:9180"));
}

#[test]
fn install_output_is_kept_to_the_newest_lines() {
    let cfg = cfg();
    let mut status = EngineStatus::new(&cfg, None);
    for i in 0..(OUTPUT_LINES + 5) {
        push_output(&mut status, format!("line {i}"));
    }
    assert_eq!(status.output.len(), OUTPUT_LINES);
    assert_eq!(status.output.first().unwrap(), "line 5");
}
