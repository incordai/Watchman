// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The OS service definitions, as written and (on Windows) as the OS keeps
//! them.

use super::*;
use crate::memory_engine::config::{EngineConfig, Machine};
use crate::test_dir::TestDir;

fn cfg_in(home: &Path, overrides: Option<&str>) -> EngineConfig {
    let machine = Machine {
        home: home.display().to_string(),
        user: "ada".into(),
        incord_home: Some(home.join("incord").display().to_string()),
        agent_config_dir: None,
    };
    match overrides {
        Some(json) => {
            let dir = home.join("config");
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join(crate::memory_engine::config::OVERRIDE_FILE), json).unwrap();
            EngineConfig::load(Some(&dir), &machine).unwrap()
        }
        None => EngineConfig::load(None, &machine).unwrap(),
    }
}

/// Whether the task's trigger repeats every `interval` (the `<Repetition>`
/// block's own interval: the restart-on-failure setting carries one too).
fn repeats(xml: &str, interval: &str) -> bool {
    let Some(start) = xml.find("<Repetition>") else {
        return false;
    };
    let Some(end) = xml[start..].find("</Repetition>") else {
        return false;
    };
    xml[start..start + end].contains(&format!("<Interval>{interval}</Interval>"))
}

#[test]
fn the_launcher_sets_every_engine_setting_and_guards_a_running_engine() {
    let home = TestDir::new("supervisor");
    let cfg = cfg_in(&home, None);
    let engine = home.join("app").join(cfg.file_name());
    let script = windows_launcher(&cfg, &engine).unwrap();
    for (k, v) in &cfg.env {
        assert!(
            script.contains(&format!("set \"{k}={v}\"\r\n")),
            "missing {k}"
        );
    }
    // The guard looks for the engine's own image serving, not any process of it.
    assert!(
        script.contains(&format!("Name=''{}''", cfg.file_name())),
        "{script}"
    );
    assert!(script.contains("\\sserve(\\s|$)"), "{script}");
    // It runs `serve` with what it prints appended to the console log, after
    // the guard; the engine's own log is the one MEMORY_LOG_PATH names.
    let start = script.find("start \"\" /b").expect("a start line");
    assert!(script.find("Get-CimInstance").unwrap() < start);
    assert!(script[start..].contains(&format!(
        "\"{}\" serve >> \"{}\"",
        engine.display(),
        cfg.console_log.display()
    )));
    assert!(script.contains(&format!(
        "set \"MEMORY_LOG_PATH={}\"",
        cfg.log_file.display()
    )));
    assert_ne!(cfg.log_file, cfg.console_log, "two writers on one file");
    assert!(script.contains(&format!("GTR {}", cfg.log_roll_bytes)));
}

#[test]
fn a_percent_sign_reaches_the_engine_as_itself_and_a_quote_is_refused() {
    let home = TestDir::new("supervisor");
    let cfg = cfg_in(
        &home,
        Some(r#"{ "env": { "MEMORY_LOCAL_USER": "50%off" } }"#),
    );
    let script = windows_launcher(&cfg, Path::new("C:\\e.exe")).unwrap();
    assert!(
        script.contains("set \"MEMORY_LOCAL_USER=50%%off\""),
        "{script}"
    );

    let cfg = cfg_in(
        &home,
        Some(r#"{ "env": { "MEMORY_LOCAL_USER": "a\" & calc" } }"#),
    );
    let err = windows_launcher(&cfg, Path::new("C:\\e.exe")).unwrap_err();
    assert!(err.contains("quote"), "{err}");
}

#[test]
fn the_task_restarts_the_engine_while_the_user_is_logged_on() {
    let home = TestDir::new("supervisor");
    let cfg = cfg_in(&home, None);
    let xml = windows_task_xml(&cfg, "HOST\\ada");
    assert!(xml.contains("<LogonTrigger>"));
    assert!(repeats(&xml, &cfg.supervisor.windows_repeat), "{xml}");
    assert!(xml.contains("<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>"));
    assert!(xml.contains("<UserId>HOST\\ada</UserId>"));
    assert!(xml.contains("<RunLevel>LeastPrivilege</RunLevel>"));
    assert!(xml.contains(&format!(
        "<Count>{}</Count>",
        cfg.supervisor.windows_restart_count
    )));
    assert!(xml.contains(&cfg.supervisor.windows_hidden_launcher.display().to_string()));
}

/// A log-on trigger's repeat runs only after a log-on, so a task created
/// mid-session or disabled and enabled by an install had no next run and a
/// crashed engine stayed down (2026-10-13). The clock trigger repeats from a
/// fixed start whatever the log-on history.
#[test]
fn the_task_also_repeats_on_the_clock_so_a_crash_is_restarted_without_a_log_on() {
    let home = TestDir::new("supervisor");
    let cfg = cfg_in(&home, None);
    let xml = windows_task_xml(&cfg, "HOST\\ada");
    let clock = xml
        .split("<TimeTrigger>")
        .nth(1)
        .and_then(|rest| rest.split("</TimeTrigger>").next())
        .unwrap_or_else(|| panic!("no clock trigger in the task: {xml}"));
    assert!(
        clock.contains(&format!(
            "<StartBoundary>{}</StartBoundary>",
            cfg.supervisor.windows_repeat_from
        )),
        "{clock}"
    );
    assert!(
        clock.contains(&format!(
            "<Interval>{}</Interval>",
            cfg.supervisor.windows_repeat
        )),
        "{clock}"
    );
    assert!(clock.contains("<Enabled>true</Enabled>"), "{clock}");
}

#[test]
fn names_in_the_task_are_escaped() {
    let home = TestDir::new("supervisor");
    let cfg = cfg_in(
        &home,
        Some(r#"{ "supervisor": { "windows_task": "A & <B>" } }"#),
    );
    let xml = windows_task_xml(&cfg, "HOST\\o'brien");
    assert!(xml.contains("A &amp; &lt;B&gt;"), "{xml}");
    assert!(xml.contains("HOST\\o&apos;brien"), "{xml}");
}

#[test]
fn the_task_file_is_utf16_with_its_mark() {
    let bytes = utf16le_with_bom("<a>é</a>");
    assert_eq!(&bytes[..2], &[0xFF, 0xFE]);
    assert_eq!(&bytes[2..4], &[b'<', 0]);
    let units: Vec<u16> = bytes[2..]
        .chunks(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    assert_eq!(String::from_utf16(&units).unwrap(), "<a>é</a>");
}

#[test]
fn the_launch_agent_and_the_unit_carry_the_same_environment() {
    let home = TestDir::new("supervisor");
    let cfg = cfg_in(&home, None);
    let engine = Path::new("/Applications/Watchman.app/Contents/MacOS/inmem");
    let plist = macos_plist(&cfg, engine);
    let unit = linux_unit(&cfg, engine);
    for (k, v) in &cfg.env {
        assert!(
            plist.contains(&format!("<key>{k}</key><string>{v}</string>")),
            "plist misses {k}"
        );
        let line = format!("Environment=\"{k}={}\"", v.replace('\\', "\\\\"));
        assert!(unit.contains(&line), "unit misses {k}: {unit}");
    }
    assert!(plist.contains("<key>KeepAlive</key><true/>"));
    assert!(plist.contains("<key>PATH</key><string>"));
    assert!(plist.contains("/.cargo/bin:"));
    assert!(plist.contains("/opt/homebrew/bin:"));
    assert!(plist.contains(&format!("<string>{}</string>", cfg.supervisor.macos_label)));
    assert!(unit.contains("Environment=\"PATH="));
    assert!(unit.contains("Restart=always"));
    assert!(unit.contains(&format!("RestartSec={}", cfg.supervisor.linux_restart_secs)));
    assert!(unit.contains(&format!("ExecStart=\"{}\" \"serve\"", engine.display())));
}

/// A launch agent already loaded with this very definition is not bootstrapped again
/// (bootout stops the engine): a login starts the engine, Watchman registers moments
/// later, and the engine was killed mid-start and its stores repaired (2026-11-05).
/// FAILS if a changed or missing definition is taken for a current one, or an identical
/// one is not.
#[test]
fn a_service_with_the_same_definition_is_not_registered_again() {
    let home = TestDir::new("supervisor");
    let cfg = cfg_in(&home, None);
    let engine = Path::new("/Applications/Watchman.app/Contents/MacOS/inmem");
    let plist = macos_plist(&cfg, engine);
    assert!(service_is_current(Some(&plist), &plist));
    assert!(!service_is_current(None, &plist), "no file yet");
    let moved = macos_plist(
        &cfg,
        Path::new("/Users/x/Watchman.app/Contents/MacOS/inmem"),
    );
    assert!(
        !service_is_current(Some(&moved), &plist),
        "the engine moved: register it again"
    );
}

/// THE NEW SERVICE HAS ITS OWN NAMES, AND THE OLD SERVICE IS NAMED FOR REMOVAL. A machine installed
/// under the old name has a task, a LaunchAgent or a unit by the old names; installing the new service
/// stops and removes that one, so the engine the new one starts is the only one on the port, and never
/// touches the new one's own names (a removal that named the new service would stop the engine it just
/// registered).
#[test]
fn the_old_service_is_removed_by_its_own_names_and_never_the_new_ones() {
    let home = TestDir::new("supervisor");
    let cfg = cfg_in(&home, None);
    let s = &cfg.supervisor;
    assert_eq!(
        [
            s.windows_task.as_str(),
            s.macos_label.as_str(),
            s.linux_unit.as_str()
        ],
        ["Inmem", "ai.incord.inmem", "inmem.service"],
        "the new service is named for the program"
    );

    let windows = windows_removal(&cfg);
    assert_eq!(
        windows.commands,
        vec![
            vec!["schtasks", "/end", "/tn", "Incord Memory"],
            vec!["schtasks", "/delete", "/f", "/tn", "Incord Memory"],
        ]
    );
    assert_eq!(
        windows.files,
        vec![
            cfg.old.windows_launcher.clone(),
            cfg.old.windows_hidden_launcher.clone(),
            cfg.old.windows_task_xml.clone()
        ]
    );
    assert!(windows.files.iter().all(|f| f != &s.windows_launcher
        && f != &s.windows_hidden_launcher
        && f != &s.windows_task_xml));

    let macos = macos_removal(&cfg, "gui/501");
    assert_eq!(
        macos.commands,
        vec![vec!["launchctl", "bootout", "gui/501/ai.incord.memory"]]
    );
    assert_eq!(macos.files, vec![cfg.old.macos_plist.clone()]);
    assert_ne!(macos.files[0], s.macos_plist);

    let linux = linux_removal(&cfg);
    assert_eq!(
        linux.commands,
        vec![vec![
            "systemctl",
            "--user",
            "disable",
            "--now",
            "incord-memory.service"
        ]]
    );
    assert_eq!(linux.files, vec![cfg.old.linux_unit_file.clone()]);
    assert_ne!(linux.files[0], s.linux_unit_file);

    let text = format!("{windows:?} {macos:?} {linux:?}");
    assert!(
        !text.contains("Inmem\"")
            && !text.contains("ai.incord.inmem")
            && !text.contains("\"inmem.service"),
        "{text}"
    );
}

/// A machine that never had the old service, or settings that name none, has nothing to remove.
#[test]
fn with_no_old_names_nothing_is_removed() {
    let home = TestDir::new("supervisor");
    let cfg = cfg_in(
        &home,
        Some(r#"{ "old_names": { "windows_task": "", "macos_label": "", "linux_unit": "" } }"#),
    );
    assert_eq!(windows_removal(&cfg), Removal::default());
    assert_eq!(macos_removal(&cfg, "gui/501"), Removal::default());
    assert_eq!(linux_removal(&cfg), Removal::default());
}

/// The files of a removal go, a missing one is no error, and the commands all run.
#[test]
fn applying_a_removal_deletes_its_files_and_tolerates_missing_ones() {
    let home = TestDir::new("supervisor");
    let present = home.join("start-memory.cmd");
    std::fs::write(&present, "old launcher").unwrap();
    apply(&Removal {
        commands: vec![],
        files: vec![present.clone(), home.join("not-there.vbs")],
    });
    assert!(!present.exists());
}

/// Registers a real task under a test name, reads back what Windows kept, and
/// removes it. Nothing runs: the task fires only at log-on, and is never run.
#[cfg(windows)]
#[test]
fn windows_keeps_the_task_as_written() {
    let home = TestDir::new("supervisor-task");
    let name = format!("Watchman engine test {}", std::process::id());
    let cfg = cfg_in(
        &home,
        Some(&format!(
            // The old task's name is emptied: registering must not remove a real old task from
            // the machine that runs this test.
            r#"{{ "supervisor": {{ "windows_task": "{name}" }}, "old_names": {{ "windows_task": "" }} }}"#
        )),
    );
    let engine = home.join(cfg.file_name());
    let registered = register(&cfg, &engine);
    let query = std::process::Command::new("schtasks")
        .args(["/query", "/tn", &name, "/xml"])
        .output();
    let _ = std::process::Command::new("schtasks")
        .args(["/delete", "/tn", &name, "/f"])
        .output();
    registered.unwrap();
    let out = query.unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    // schtasks answers in UTF-16 or the console's code page; read both.
    let text = if out.stdout.starts_with(&[0xFF, 0xFE]) {
        let units: Vec<u16> = out.stdout[2..]
            .chunks(2)
            .map(|c| u16::from_le_bytes([c[0], *c.get(1).unwrap_or(&0)]))
            .collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(&out.stdout).into_owned()
    };
    assert!(text.contains("<LogonTrigger>"), "{text}");
    assert!(repeats(&text, &cfg.supervisor.windows_repeat), "{text}");
    assert!(
        text.contains("<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>"),
        "{text}"
    );
    assert!(
        text.contains(&cfg.supervisor.windows_hidden_launcher.display().to_string()),
        "{text}"
    );
    // The files the task runs were written beside it.
    let launcher = std::fs::read_to_string(&cfg.supervisor.windows_launcher).unwrap();
    assert!(launcher.contains(&format!("\"{}\" serve", engine.display())));
    let vbs = std::fs::read_to_string(&cfg.supervisor.windows_hidden_launcher).unwrap();
    assert!(vbs.contains(&cfg.supervisor.windows_launcher.display().to_string()));
}
