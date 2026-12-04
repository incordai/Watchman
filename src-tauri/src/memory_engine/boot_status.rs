// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Which step of starting the engine is in, for the loading screen.
//!
//! The engine claims its port first and serves last, and in between it opens its
//! stores and loads its models, which can take a minute; nothing can ask it anything
//! then. So it writes a small file at each step (engine `boot_progress.rs`:
//! `engine-boot.json` beside its log, `{ stage, step, of, label, pid, at_ms }`), and
//! this reads it. The loading screen (`src/app/engineGate.ts`) counts the engine's
//! steps from `of`, not from a number of its own.
//!
//! Asked by the page through `memory_engine_boot` (registered in `lib.rs`); the file is
//! written only by the engine. An engine from before this file has none: the answer is
//! then nothing, and the screen waits on its health check alone.

use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

/// The file's name beside the engine's log; the engine writes the same name
/// (`Inmem/src/app/boot_progress.rs` `FILE_NAME`).
const BOOT_FILE: &str = "engine-boot.json";

/// A step written longer ago than this belongs to an engine that is not starting now
/// (a crash left it, or the machine was off): it says nothing about this start.
const FRESH_SECS: u64 = 15 * 60;

/// The file's contents when it is whole, has a time, and that time is recent; nothing otherwise.
pub(crate) fn read_boot(path: &Path, now: SystemTime) -> Option<serde_json::Value> {
    let text = std::fs::read_to_string(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    let at_ms = value.get("at_ms")?.as_u64()?;
    let now_ms = u64::try_from(now.duration_since(UNIX_EPOCH).ok()?.as_millis()).ok()?;
    (now_ms.saturating_sub(at_ms) <= FRESH_SECS * 1000).then_some(value)
}

/// The engine's step of starting, as it wrote it; `None` when it has written none
/// recently (`src/app/engineGate.ts` askEngineBoot).
#[tauri::command]
pub fn memory_engine_boot() -> Option<serde_json::Value> {
    read_boot(
        &crate::memory_engine::settings()
            .log_file
            .with_file_name(BOOT_FILE),
        SystemTime::now(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    /// The boot file holding `text`, in a folder of its own that is removed when the returned
    /// `TestDir` is dropped (the owner's rule: a test run leaves nothing in the temp folder).
    fn file(name: &str, text: &str) -> (crate::test_dir::TestDir, std::path::PathBuf) {
        let dir = crate::test_dir::TestDir::new(&format!("boot-status-{name}"));
        let path = dir.path().join(BOOT_FILE);
        std::fs::write(&path, text).unwrap();
        (dir, path)
    }

    fn at(ms: u64) -> SystemTime {
        UNIX_EPOCH + Duration::from_millis(ms)
    }

    #[test]
    fn a_recent_step_is_read_as_the_engine_wrote_it() {
        let (_dir, path) = file(
            "recent",
            r#"{"stage":"opening","step":3,"of":7,"label":"Loading the search model","at_ms":1000000}"#,
        );
        let value = read_boot(&path, at(1_005_000)).expect("a recent step");
        assert_eq!(value["step"], 3);
        assert_eq!(value["of"], 7);
        assert_eq!(value["label"], "Loading the search model");
    }

    #[test]
    fn a_step_from_a_start_long_ago_says_nothing_about_this_one() {
        let (_dir, path) = file(
            "stale",
            r#"{"stage":"opening","step":3,"of":7,"at_ms":1000000}"#,
        );
        assert!(read_boot(&path, at(1_000_000 + FRESH_SECS * 1000 + 1)).is_none());
        assert!(read_boot(&path, at(1_000_000 + FRESH_SECS * 1000)).is_some());
    }

    #[test]
    fn no_file_and_a_damaged_file_say_nothing() {
        let missing = std::env::temp_dir()
            .join("watchman-boot-status-none")
            .join(BOOT_FILE);
        assert!(read_boot(&missing, at(1)).is_none());
        let (_broken, broken) = file("broken", "{not json");
        assert!(read_boot(&broken, at(1)).is_none());
        let (_no_time, no_time) = file("no-time", r#"{"stage":"opening","step":1,"of":7}"#);
        assert!(read_boot(&no_time, at(1)).is_none());
    }
}
