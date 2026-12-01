// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

pub(crate) mod account_id;
pub(crate) mod accounts;
mod env;
mod exec;
pub(crate) mod exec_commands;
pub(crate) mod http;
pub(crate) mod io;
mod launch_cmd;
mod process_tree;
pub(crate) mod resolve;
mod resolve_probes;
pub(crate) mod spawn;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::ChildStdin;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde::Deserialize;

use process_tree::terminate;

pub(crate) use account_id::{
    provider_account_dir, provider_account_path, validate_provider_account,
};
pub(crate) use env::{
    apply_gui_env, gui_search_path, prepare_child, resolve_gui_binary, which_via_login_shell,
};
pub(crate) use exec::{exec_output, exec_output_with_input};
pub use exec_commands::harness_exec;
pub use http::{
    HarnessHttpResponse, HttpLog, harness_http, harness_sse_close, harness_sse_open,
};
pub use io::{harness_kill, harness_write};
pub(crate) use process_tree::{reap_orphaned_harness_processes, spawn_managed, terminate_all};
pub use resolve::{
    harness_free_port, harness_resolve_agy, harness_resolve_antigravity, harness_resolve_claude,
    harness_resolve_codex, harness_resolve_copilot, harness_resolve_cursor, harness_resolve_fx,
    harness_resolve_grok, harness_resolve_hermes, harness_resolve_incode, harness_resolve_omp,
    harness_resolve_opencode, harness_resolve_pi,
};
#[cfg(test)]
pub(crate) use resolve::cli_not_found;
pub(crate) use resolve::{
    desktop_harness_binary, is_resolved_harness_binary, resolve_agy_cli, resolve_antigravity,
    resolve_claude, resolve_codex, resolve_copilot,
};
pub use spawn::{SpawnRequest, harness_spawn};

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HarnessAccount {
    pub(crate) provider: String,
    pub(crate) id: String,
}

/// A command's whole argument object, read as one `T`. `T`'s fields are the
/// keys the page sends (camelCase, as for plain command arguments), so a
/// command with many arguments takes them as one struct and the call from the
/// page is the same as if each were its own argument.
pub struct Arguments<T>(pub T);

impl<'de, T: serde::de::DeserializeOwned, R: tauri::Runtime> tauri::ipc::CommandArg<'de, R>
    for Arguments<T>
{
    fn from_command(
        command: tauri::ipc::CommandItem<'de, R>,
    ) -> Result<Self, tauri::ipc::InvokeError> {
        let tauri::ipc::InvokeBody::Json(value) = command.message.payload() else {
            return Err(format!("command {} takes JSON arguments", command.name).into());
        };
        T::deserialize(value)
            .map(Arguments)
            .map_err(|e| tauri::Error::InvalidArgs(command.name, command.key, e).into())
    }
}

pub(super) struct LiveChild {
    pub(super) cwd: PathBuf,
    pub(super) stdin: Mutex<ChildStdin>,
    pub(super) pid: u32,
    pub(super) account: Option<HarnessAccount>,
}

pub(super) struct LiveSse {
    pub(super) stop: Arc<AtomicBool>,
}

struct HarnessInner {
    children: HashMap<String, Arc<LiveChild>>,
    epochs: HashMap<String, u64>,
}

pub struct HarnessHost {
    inner: Mutex<HarnessInner>,
    sse: Mutex<HashMap<String, Arc<LiveSse>>>,
    pub(super) runtime_binary_paths: Mutex<Option<HashMap<String, String>>>,
    /// Bumped by `kill_all` so a spawn that started before quit cannot reinsert.
    kill_all_gen: AtomicU64,
}

impl HarnessHost {
    pub(crate) fn has_working_dir(&self, path: &Path) -> bool {
        self.lock_inner()
            .children
            .values()
            .any(|child| crate::worktrees::contains_working_dir(path, &child.cwd))
    }

    /// The agent paths the window set at start (`harness_runtime_binary_paths`),
    /// empty before it has. Read by a device (`runtime/desk.rs`), which never
    /// sets them.
    pub(crate) fn active_binary_paths(&self) -> HashMap<String, String> {
        self.runtime_binary_paths
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
            .unwrap_or_default()
    }

    pub fn new() -> Self {
        Self {
            inner: Mutex::new(HarnessInner {
                children: HashMap::new(),
                epochs: HashMap::new(),
            }),
            sse: Mutex::new(HashMap::new()),
            runtime_binary_paths: Mutex::new(None),
            kill_all_gen: AtomicU64::new(0),
        }
    }

    fn lock_inner(&self) -> std::sync::MutexGuard<'_, HarnessInner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(super) fn get(&self, session_id: &str) -> Option<Arc<LiveChild>> {
        self.lock_inner().children.get(session_id).cloned()
    }

    /// Whether an agent is running for `session_id` (`runtime/agents.rs`
    /// lets a device reach an OpenCode server only while it runs).
    pub(crate) fn is_running(&self, session_id: &str) -> bool {
        self.get(session_id).is_some()
    }

    /// Each running agent's session and pid, its process group's leader
    /// (`isolate_child`): whose memory `agent_memory.rs` reads.
    pub(crate) fn running_pids(&self) -> Vec<(String, u32)> {
        self.lock_inner()
            .children
            .iter()
            .map(|(session_id, child)| (session_id.clone(), child.pid))
            .collect()
    }

    /// Agents running now: what a shutdown would stop (`shutdown_guard`).
    #[cfg_attr(not(windows), allow(dead_code))]
    pub(crate) fn running_count(&self) -> usize {
        self.lock_inner().children.len()
    }

    /// Stamp this spawn and drop any child already registered under the id.
    pub(super) fn begin_spawn(&self, session_id: &str) -> (u64, u64, Option<Arc<LiveChild>>) {
        let stamped = {
            let mut inner = self.lock_inner();
            let kill_all = self.kill_all_gen.load(Ordering::SeqCst);
            let epoch = inner.epochs.entry(session_id.to_string()).or_insert(0);
            *epoch += 1;
            let epoch = *epoch;
            let prev = inner.children.remove(session_id);
            (epoch, kill_all, prev)
        };
        if stamped.2.is_some() {
            crate::shutdown_guard::changed();
        }
        stamped
    }

    #[cfg(all(test, unix))]
    fn spawn_stamp_current(&self, session_id: &str, epoch: u64, kill_all: u64) -> bool {
        let inner = self.lock_inner();
        self.kill_all_gen.load(Ordering::SeqCst) == kill_all
            && inner.epochs.get(session_id) == Some(&epoch)
    }

    /// Keep the child only if nothing cancelled this spawn while it was forking.
    pub(super) fn install_spawn(
        &self,
        session_id: String,
        epoch: u64,
        kill_all: u64,
        live: Arc<LiveChild>,
    ) -> Option<Arc<LiveChild>> {
        {
            let mut inner = self.lock_inner();
            if self.kill_all_gen.load(Ordering::SeqCst) != kill_all {
                return Some(live);
            }
            if inner.epochs.get(&session_id) != Some(&epoch) {
                return Some(live);
            }
            if let Some(prev) = inner.children.insert(session_id, live) {
                terminate(prev.pid);
            }
        }
        crate::shutdown_guard::changed();
        None
    }

    pub(super) fn kill_session(&self, session_id: &str) -> Option<Arc<LiveChild>> {
        let removed = {
            let mut inner = self.lock_inner();
            *inner.epochs.entry(session_id.to_string()).or_insert(0) += 1;
            inner.children.remove(session_id)
        };
        if removed.is_some() {
            crate::shutdown_guard::changed();
        }
        removed
    }

    pub(super) fn remove_if_pid(&self, session_id: &str, pid: u32) -> Option<Arc<LiveChild>> {
        let removed = {
            let mut inner = self.lock_inner();
            if inner.children.get(session_id).map(|live| live.pid) != Some(pid) {
                return None;
            }
            inner.children.remove(session_id)
        };
        crate::shutdown_guard::changed();
        removed
    }

    pub(super) fn kill_account(&self, provider: &str, account_id: &str) {
        let children: Vec<(String, Arc<LiveChild>)> = {
            let mut inner = self.lock_inner();
            let session_ids: Vec<String> = inner
                .children
                .iter()
                .filter_map(|(session_id, live)| {
                    let account = live.account.as_ref()?;
                    (account.provider == provider && account.id == account_id)
                        .then(|| session_id.clone())
                })
                .collect();
            session_ids
                .into_iter()
                .filter_map(|session_id| {
                    *inner.epochs.entry(session_id.clone()).or_insert(0) += 1;
                    inner
                        .children
                        .remove(&session_id)
                        .map(|child| (session_id, child))
                })
                .collect()
        };
        for (session_id, _) in &children {
            self.stop_sse(session_id);
        }
        let pids: Vec<u32> = children.iter().map(|(_, child)| child.pid).collect();
        drop(children);
        terminate_all(&pids);
        crate::shutdown_guard::changed();
    }

    pub(crate) fn kill_all(&self) {
        let kids: Vec<Arc<LiveChild>> = {
            let mut inner = self.lock_inner();
            self.kill_all_gen.fetch_add(1, Ordering::SeqCst);
            inner.children.drain().map(|(_, child)| child).collect()
        };
        self.stop_all_sse();
        let pids: Vec<u32> = kids.iter().map(|live| live.pid).collect();
        // Drop stdin before signaling so ACP CLIs that watch the pipe can exit.
        drop(kids);
        terminate_all(&pids);
        crate::shutdown_guard::changed();
    }

    pub(super) fn insert_sse(&self, session_id: String, live: Arc<LiveSse>) -> Option<Arc<LiveSse>> {
        self.sse
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(session_id, live)
    }

    pub(super) fn stop_sse(&self, session_id: &str) {
        if let Some(live) = self
            .sse
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(session_id)
        {
            live.stop.store(true, Ordering::SeqCst);
        }
    }

    fn stop_all_sse(&self) {
        let streams: Vec<Arc<LiveSse>> = {
            let mut map = self.sse.lock().unwrap_or_else(|e| e.into_inner());
            map.drain().map(|(_, live)| live).collect()
        };
        for live in streams {
            live.stop.store(true, Ordering::SeqCst);
        }
    }
}

impl Drop for HarnessHost {
    fn drop(&mut self) {
        self.kill_all();
    }
}

#[cfg(all(unix, test))]
mod tests {
    use super::*;
    use process_tree::tree_alive;
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};
    use std::thread;
    use std::time::{Duration, Instant};

    /// A real child so `install_spawn` can be exercised directly, rather than
    /// through a helper that re-states its condition.
    fn live_child() -> (Arc<LiveChild>, std::process::Child) {
        let mut child = Command::new("sleep")
            .arg("30")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn test process");
        let pid = child.id();
        let stdin = child.stdin.take().expect("test child stdin");
        (
            Arc::new(LiveChild {
                cwd: PathBuf::from("/test"),
                stdin: Mutex::new(stdin),
                pid,
                account: None,
            }),
            child,
        )
    }

    fn reap(mut child: std::process::Child) {
        let _ = child.kill();
        let _ = child.wait();
    }

    #[test]
    fn install_spawn_keeps_a_child_nothing_cancelled() {
        let host = HarnessHost::new();
        let (epoch, kill_all, _) = host.begin_spawn("s1");
        let (live, child) = live_child();
        let pid = live.pid;
        assert!(
            host.install_spawn("s1".into(), epoch, kill_all, live)
                .is_none()
        );
        assert_eq!(host.get("s1").map(|live| live.pid), Some(pid));
        reap(child);
    }

    #[test]
    fn install_spawn_rejects_a_child_killed_mid_spawn() {
        let host = HarnessHost::new();
        let (epoch, kill_all, _) = host.begin_spawn("s1");
        host.kill_session("s1");
        let (live, child) = live_child();
        assert!(
            host.install_spawn("s1".into(), epoch, kill_all, live)
                .is_some()
        );
        assert!(host.get("s1").is_none());
        reap(child);
    }

    #[test]
    fn install_spawn_rejects_a_child_after_kill_all() {
        let host = HarnessHost::new();
        let (epoch, kill_all, _) = host.begin_spawn("s1");
        host.kill_all();
        let (live, child) = live_child();
        assert!(
            host.install_spawn("s1".into(), epoch, kill_all, live)
                .is_some()
        );
        assert!(host.get("s1").is_none());
        reap(child);
    }

    #[test]
    fn kill_during_spawn_invalidates_the_stamp() {
        let host = HarnessHost::new();
        let (epoch, kill_all, prev) = host.begin_spawn("s1");
        assert!(prev.is_none());
        assert!(host.spawn_stamp_current("s1", epoch, kill_all));
        host.kill_session("s1");
        assert!(!host.spawn_stamp_current("s1", epoch, kill_all));
    }

    #[test]
    fn overlapping_spawn_invalidates_the_earlier_one() {
        let host = HarnessHost::new();
        let first = host.begin_spawn("s1");
        let second = host.begin_spawn("s1");
        assert!(!host.spawn_stamp_current("s1", first.0, first.1));
        assert!(host.spawn_stamp_current("s1", second.0, second.1));
    }

    #[test]
    fn kill_all_rejects_an_in_flight_spawn() {
        let host = HarnessHost::new();
        let (epoch, kill_all, _) = host.begin_spawn("s1");
        host.kill_all();
        assert!(!host.spawn_stamp_current("s1", epoch, kill_all));
    }

    #[test]
    fn kill_completes_while_a_stdin_write_is_blocked() {
        use std::io::Write;
        let host = HarnessHost::new();
        // `sleep` never drains stdin: filling the pipe wedges the writer while
        // it holds the stdin mutex — the worst case recovery must survive.
        let (live, mut child) = live_child();
        host.lock_inner()
            .children
            .insert("wedged".to_string(), live.clone());
        let writer = thread::spawn(move || {
            let payload = vec![b'x'; 8 * 1024 * 1024];
            let mut stdin = live.stdin.lock().unwrap_or_else(|e| e.into_inner());
            let _ = stdin.write_all(&payload);
        });
        thread::sleep(Duration::from_millis(200));
        // Kill needs neither the stdin mutex nor the writer's thread.
        let live = host
            .kill_session("wedged")
            .expect("wedged child registered");
        terminate(live.pid);
        let deadline = Instant::now() + Duration::from_secs(15);
        while !writer.is_finished() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(50));
        }
        assert!(writer.is_finished(), "blocked write survived the kill");
        let _ = writer.join();
        let _ = child.wait();
    }

    fn live_group(script: &str) -> (Arc<LiveChild>, std::process::Child) {
        let mut child = Command::new("sh")
            .args(["-c", script])
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn grouped child");
        let pid = child.id();
        let stdin = child.stdin.take().expect("grouped child stdin");
        (
            Arc::new(LiveChild {
                cwd: PathBuf::from("/test"),
                stdin: Mutex::new(stdin),
                pid,
                account: None,
            }),
            child,
        )
    }

    #[test]
    fn kill_all_reaps_term_ignoring_children_before_return() {
        let host = HarnessHost::new();
        let (epoch, kill_all, _) = host.begin_spawn("s1");
        let (live, child) = live_group("trap '' TERM; while true; do sleep 1; done");
        let pid = live.pid;
        // `harness_spawn` always leaves a thread owning the `Child`. Without one
        // the SIGKILLed leader lingers as a zombie that `kill(pid, 0)` still
        // answers, so the test would not be exercising the real shutdown.
        let waiter = thread::spawn(move || {
            let mut child = child;
            let _ = child.wait();
        });
        assert!(
            host.install_spawn("s1".into(), epoch, kill_all, live)
                .is_none()
        );
        host.kill_all();
        let alive = tree_alive(pid);
        let _ = waiter.join();
        assert!(
            !alive,
            "kill_all returned while the harness tree was still alive"
        );
    }
}
