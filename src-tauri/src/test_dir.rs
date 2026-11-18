// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! A fresh folder for one test, removed when it goes out of scope: at the end
//! of the test, and on the way out of a failed assertion too, so test runs
//! leave nothing behind in the system temp folder.

use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

pub(crate) struct TestDir(PathBuf);

impl TestDir {
    /// `watchman-<label>-<pid>-<n>` in the temp folder, empty. The counter
    /// keeps two tests with one label apart; the pid, two test processes.
    pub(crate) fn new(label: &str) -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let path =
            std::env::temp_dir().join(format!("watchman-{label}-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("create a test folder");
        TestDir(path)
    }

    pub(crate) fn path(&self) -> &Path {
        &self.0
    }
}

impl Deref for TestDir {
    type Target = Path;
    fn deref(&self) -> &Path {
        &self.0
    }
}

impl AsRef<Path> for TestDir {
    fn as_ref(&self) -> &Path {
        &self.0
    }
}

impl Drop for TestDir {
    fn drop(&mut self) {
        remove(&self.0);
    }
}

/// Removes a test's folder, retrying for up to two seconds: on Windows a
/// process that was just stopped can still be using the folder (as its
/// working directory, say) until it has finished exiting, and the removal
/// fails until then. On Unix the first attempt succeeds.
pub(crate) fn remove(path: &Path) {
    for _ in 0..40 {
        match std::fs::remove_dir_all(path) {
            Ok(()) => return,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
            Err(_) => std::thread::sleep(std::time::Duration::from_millis(50)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::TestDir;

    #[test]
    fn is_fresh_and_gone_after_scope() {
        // A failed assertion unwinds through the same drop; not panicking
        // here keeps clear of the crash-log tests' process-wide panic hook.
        let kept;
        {
            let dir = TestDir::new("test-dir");
            std::fs::write(dir.join("file"), "x").unwrap();
            kept = dir.to_path_buf();
            assert!(kept.join("file").exists());
        }
        assert!(!kept.exists());

        let (a, b) = (TestDir::new("test-dir"), TestDir::new("test-dir"));
        assert_ne!(a.path(), b.path());
    }
}
