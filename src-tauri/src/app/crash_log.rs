// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Watchman's own crashes, kept so the next launch can say what happened.
//!
//! A panic hook writes each panic to `crash-log.json` in app data: when, which
//! version, which thread, the message, where, and a backtrace. Only the last
//! few are kept. The next window to start reads the ones not yet shown
//! (`crash_log_unseen`) and says so in a notification card; the file itself
//! stays, with the backtraces, for whoever looks into it. Nothing leaves the
//! machine.

use std::backtrace::Backtrace;
use std::panic::PanicHookInfo;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const FILE: &str = "crash-log.json";
/// Crashes kept; older ones are dropped as new ones arrive.
const KEEP: usize = 5;
const MAX_MESSAGE: usize = 2_000;
const MAX_BACKTRACE: usize = 16 * 1024;

static LOCK: Mutex<()> = Mutex::new(());

/// Held while the log is read and rewritten. The mutex orders this process's
/// threads; the file lock orders two Watchman processes sharing app data
/// (nothing makes Watchman single-instance), so neither loses the other's
/// crash or shows it a second time. Dropping it releases both.
struct Held {
    _file: Option<std::fs::File>,
    _guard: MutexGuard<'static, ()>,
}

fn hold(file: &Path) -> Held {
    let guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = file.with_extension("lock");
    let locked = (|| {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let handle = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(&path)?;
        handle.lock()?;
        Ok::<_, std::io::Error>(handle)
    })();
    let file = match locked {
        Ok(handle) => Some(handle),
        // Still ordered within this process; only a second Watchman racing
        // this exact moment could interleave.
        Err(e) => {
            say(&format!("couldn't lock {}: {e}", path.display()));
            None
        }
    };
    Held {
        _file: file,
        _guard: guard,
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CrashRecord {
    pub at_ms: u64,
    pub version: String,
    pub thread: String,
    pub message: String,
    pub location: Option<String>,
    #[serde(default)]
    pub backtrace: String,
    /// Already said in a card; never said twice.
    #[serde(default)]
    pub seen: bool,
}

/// Record every panic from now on, then let the previous hook (the default
/// one prints to stderr) run as before.
pub(crate) fn install(dir: PathBuf) {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let file = dir.join(FILE);
        let crash = record(info);
        // In watchman.log too, so a panic that ends the app is not silent there (2026-11-13: the
        // app exited with its last log line a browser tab opening, and the reason only in
        // crash-log.json). The message first, as the backtrace takes a while to resolve.
        crate::app_log::line("panic", &panic_line(&crash));
        // Kept before the backtrace is worked out: resolving its symbols can
        // take many seconds, and a process ending meanwhile must not lose it.
        match append(&file, crash.clone()) {
            Ok(()) => {
                let backtrace = clip(&Backtrace::force_capture().to_string(), MAX_BACKTRACE);
                crate::app_log::line("panic.backtrace", &backtrace_line(&backtrace));
                if let Err(e) = add_backtrace(&file, &crash, backtrace) {
                    say(&format!("couldn't add this panic's backtrace: {e}"));
                }
            }
            Err(e) => say(&format!("couldn't record this panic: {e}")),
        }
        previous(info);
    }));
}

/// The panic's line in watchman.log: which thread, where, and what it said.
fn panic_line(crash: &CrashRecord) -> String {
    format!(
        "thread={} at={} message={}",
        crash.thread,
        crash.location.as_deref().unwrap_or("unknown"),
        crash.message
    )
}

/// The backtrace as one line of frames, `|` apart, without the frames that are only the panic
/// machinery (the hook itself, `std::panicking`), so the first one is where it happened.
fn backtrace_line(backtrace: &str) -> String {
    const MACHINERY: [&str; 6] = [
        "Backtrace>::create",
        "crash_log::install",
        "std::panicking",
        "core::panicking",
        "rust_begin_unwind",
        "__rust_end_short_backtrace",
    ];
    backtrace
        .lines()
        .map(str::trim)
        .filter(|frame| !frame.is_empty() && !MACHINERY.iter().any(|skip| frame.contains(skip)))
        .collect::<Vec<_>>()
        .join(" | ")
}

/// `eprintln!` panics when stderr is gone (a closed terminal), and a panic
/// inside the panic hook aborts the process.
fn say(text: &str) {
    use std::io::Write;
    let _ = writeln!(std::io::stderr(), "[crash-log] {text}");
}

fn record(info: &PanicHookInfo<'_>) -> CrashRecord {
    let payload = info.payload();
    let message = payload
        .downcast_ref::<&str>()
        .map(|s| s.to_string())
        .or_else(|| payload.downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "a panic with no message".to_string());
    CrashRecord {
        at_ms: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0),
        version: env!("CARGO_PKG_VERSION").to_string(),
        thread: std::thread::current()
            .name()
            .unwrap_or("unnamed")
            .to_string(),
        message: clip(&message, MAX_MESSAGE),
        location: info
            .location()
            .map(|l| format!("{}:{}", l.file(), l.line())),
        backtrace: String::new(),
        seen: false,
    }
}

fn clip(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_string();
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &text[..end])
}

/// A missing or unreadable log is an empty one: a crash must still be kept
/// when the last write was cut short.
fn read(file: &Path) -> Vec<CrashRecord> {
    std::fs::read(file)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn write(file: &Path, records: &[CrashRecord]) -> Result<(), String> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let bytes = serde_json::to_vec_pretty(records).map_err(|e| e.to_string())?;
    // Written beside the file and renamed over it, so a crash mid-write leaves
    // the previous log rather than half of the new one.
    let temp = file.with_extension("json.tmp");
    std::fs::write(&temp, bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&temp, file).map_err(|e| {
        let _ = std::fs::remove_file(&temp);
        e.to_string()
    })
}

fn append(file: &Path, crash: CrashRecord) -> Result<(), String> {
    let _held = hold(file);
    let mut records = read(file);
    records.push(crash);
    let drop = records.len().saturating_sub(KEEP);
    records.drain(..drop);
    write(file, &records)
}

/// Fills in the backtrace of `crash`, already in the log without one.
fn add_backtrace(file: &Path, crash: &CrashRecord, backtrace: String) -> Result<(), String> {
    let _held = hold(file);
    let mut records = read(file);
    let Some(kept) = records.iter_mut().rev().find(|r| {
        r.backtrace.is_empty()
            && r.at_ms == crash.at_ms
            && r.thread == crash.thread
            && r.message == crash.message
            && r.location == crash.location
    }) else {
        return Ok(());
    };
    kept.backtrace = backtrace;
    write(file, &records)
}

/// The crashes not yet shown, oldest first; they are marked shown.
fn take_unseen(file: &Path) -> Result<Vec<CrashRecord>, String> {
    let _held = hold(file);
    let mut records = read(file);
    let unseen: Vec<CrashRecord> = records.iter().filter(|r| !r.seen).cloned().collect();
    if unseen.is_empty() {
        return Ok(unseen);
    }
    for record in &mut records {
        record.seen = true;
    }
    write(file, &records)?;
    Ok(unseen)
}

/// Crashes since the last time a window asked, without their backtraces.
#[tauri::command(async)]
pub fn crash_log_unseen(app: AppHandle) -> Result<Vec<CrashRecord>, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let mut unseen = take_unseen(&dir.join(FILE))
        .map_err(|e| format!("Couldn't read Watchman's crash log: {e}"))?;
    for record in &mut unseen {
        record.backtrace.clear();
    }
    Ok(unseen)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_dir::TestDir;

    /// The log file in a fresh folder, which lives as long as the guard.
    fn scratch(name: &str) -> (TestDir, PathBuf) {
        let dir = TestDir::new(&format!("crash-log-{name}"));
        let file = dir.join(FILE);
        (dir, file)
    }

    fn crash(message: &str) -> CrashRecord {
        CrashRecord {
            at_ms: 1,
            version: "0.0.0".into(),
            thread: "main".into(),
            message: message.into(),
            location: Some("src/x.rs:1".into()),
            backtrace: "bt".into(),
            seen: false,
        }
    }

    #[test]
    fn keeps_only_the_newest_few() {
        let (_dir, file) = scratch("keep");
        for i in 0..KEEP + 2 {
            append(&file, crash(&format!("crash {i}"))).unwrap();
        }
        let kept: Vec<String> = read(&file).into_iter().map(|r| r.message).collect();
        assert_eq!(kept.len(), KEEP);
        assert_eq!(kept.first().unwrap(), "crash 2");
        assert_eq!(kept.last().unwrap(), &format!("crash {}", KEEP + 1));
    }

    #[test]
    fn says_each_crash_once() {
        let (_dir, file) = scratch("once");
        append(&file, crash("first")).unwrap();
        let shown = take_unseen(&file).unwrap();
        assert_eq!(
            shown.iter().map(|r| r.message.as_str()).collect::<Vec<_>>(),
            ["first"]
        );
        assert!(take_unseen(&file).unwrap().is_empty());
        append(&file, crash("second")).unwrap();
        let shown = take_unseen(&file).unwrap();
        assert_eq!(
            shown.iter().map(|r| r.message.as_str()).collect::<Vec<_>>(),
            ["second"]
        );
        // Shown crashes stay in the file for whoever looks into them.
        assert_eq!(read(&file).len(), 2);
    }

    #[test]
    fn the_backtrace_lands_on_its_own_crash() {
        let (_dir, file) = scratch("backtrace");
        let mut first = crash("same");
        first.backtrace.clear();
        let mut other = first.clone();
        other.thread = "worker".into();
        append(&file, first.clone()).unwrap();
        append(&file, other).unwrap();
        add_backtrace(&file, &first, "frames".into()).unwrap();
        let kept = read(&file);
        assert_eq!(kept[0].backtrace, "frames");
        assert_eq!(
            kept[1].backtrace, "",
            "a crash on another thread keeps its own"
        );
    }

    /// Run by `a_second_watchman_waits_for_the_first`, as another process.
    #[test]
    #[ignore = "a helper the cross-process test runs in a child process"]
    fn child_process_appends() {
        if let Ok(file) = std::env::var("WATCHMAN_CRASH_LOG_TEST_FILE") {
            append(Path::new(&file), crash("from the other process")).unwrap();
        }
    }

    #[test]
    fn a_second_watchman_waits_for_the_first() {
        let (_dir, file) = scratch("two-processes");
        append(&file, crash("first")).unwrap();
        let held = hold(&file);
        let mut other = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "crash_log::tests::child_process_appends",
                "--exact",
                "--ignored",
                "--test-threads=1",
            ])
            .env("WATCHMAN_CRASH_LOG_TEST_FILE", &file)
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        // While this process holds the log, the other one cannot write it.
        std::thread::sleep(std::time::Duration::from_millis(1500));
        assert!(
            other.try_wait().unwrap().is_none(),
            "the other process waits"
        );
        assert_eq!(read(&file).len(), 1);
        // Read-modify-write under the lock, as take_unseen does: the other
        // process's crash must land after it, not be overwritten by it.
        let mut records = read(&file);
        records[0].seen = true;
        write(&file, &records).unwrap();
        drop(held);
        assert!(other.wait().unwrap().success());
        let kept = read(&file);
        assert_eq!(
            kept.iter()
                .map(|r| (r.message.as_str(), r.seen))
                .collect::<Vec<_>>(),
            [("first", true), ("from the other process", false)]
        );
    }

    #[test]
    fn a_damaged_log_does_not_lose_the_next_crash() {
        let (_dir, file) = scratch("damaged");
        std::fs::write(&file, b"{ half a recor").unwrap();
        assert!(take_unseen(&file).unwrap().is_empty());
        append(&file, crash("after")).unwrap();
        assert_eq!(read(&file).len(), 1);
    }

    #[test]
    fn clips_long_text_on_a_character_boundary() {
        let text = "é".repeat(10);
        let clipped = clip(&text, 5);
        assert_eq!(clipped, "éé…");
        assert_eq!(clip("short", 5), "short");
    }

    #[test]
    fn the_panic_in_watchman_log_names_its_thread_place_and_words_and_starts_its_frames_where_it_happened(
    ) {
        let mut crash = crash("called `Option::unwrap()` on a `None` value");
        crash.location = Some("wry/src/wkwebview/mod.rs:1349".into());
        assert_eq!(
            panic_line(&crash),
            "thread=main at=wry/src/wkwebview/mod.rs:1349 message=called `Option::unwrap()` on a `None` value"
        );
        crash.location = None;
        assert!(panic_line(&crash).contains("at=unknown"));
        let backtrace = "   0: <std::backtrace::Backtrace>::create\n   1: watchman_lib::crash_log::install::{closure#0}\n   2: std::panicking::panic_with_hook\n   3: core::panicking::panic\n   4: core::option::unwrap_failed\n   5: wry::wkwebview::url_from_webview\n   6: tauri_runtime_wry::handle_user_message\n";
        assert_eq!(
            backtrace_line(backtrace),
            "4: core::option::unwrap_failed | 5: wry::wkwebview::url_from_webview | 6: tauri_runtime_wry::handle_user_message"
        );
    }

    #[test]
    fn the_hook_records_a_panic_on_any_thread() {
        // The hook is process-wide and would outlive this test, writing every
        // later test's panic into a folder that is gone: taken out at the end
        // (not while unwinding, when changing the hook aborts).
        struct Uninstall;
        impl Drop for Uninstall {
            fn drop(&mut self) {
                if !std::thread::panicking() {
                    let _ = std::panic::take_hook();
                }
            }
        }
        let (dir, file) = scratch("hook");
        install(dir.to_path_buf());
        let _uninstall = Uninstall;
        // The panicking thread's own watchman.log (the app log is per thread in tests).
        let log = dir.join("watchman.log");
        let thread_log = log.clone();
        let joined = std::thread::Builder::new()
            .name("crash-log-test".into())
            .spawn(move || {
                crate::app_log::TEST_PATH.with(|path| *path.borrow_mut() = Some(thread_log));
                panic!("crash-log hook test")
            })
            .unwrap()
            .join();
        assert!(joined.is_err());
        // It is in watchman.log too: the message and where, then the backtrace, so a panic that ends
        // the app is not silent there.
        let said = std::fs::read_to_string(&log).expect("the panic was written to watchman.log");
        let panic = said
            .lines()
            .find(|line| line.contains(" panic "))
            .expect("a panic line");
        assert!(panic.contains("thread=crash-log-test"), "{panic}");
        assert!(panic.contains("crash_log.rs"), "{panic}");
        assert!(panic.ends_with("message=crash-log hook test"), "{panic}");
        let frames = said
            .lines()
            .find(|line| line.contains(" panic.backtrace "))
            .expect("a backtrace line");
        assert!(frames.contains("crash_log"), "{frames}");
        // The hook is process-wide: other tests' panics may land here too.
        let mine = read(&file)
            .into_iter()
            .find(|r| r.message == "crash-log hook test")
            .expect("the panic was recorded");
        assert_eq!(mine.thread, "crash-log-test");
        assert!(mine.location.unwrap().contains("crash_log.rs"));
        assert_eq!(mine.version, env!("CARGO_PKG_VERSION"));
        assert!(
            !mine.backtrace.is_empty(),
            "the backtrace is filled in after"
        );
        assert!(!mine.seen);
    }
}
