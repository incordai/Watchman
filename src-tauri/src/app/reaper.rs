// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Stops what Watchman started when Watchman itself dies, on Linux and macOS.
//!
//! Windows has the job object for this (`windows.rs`). On Unix a child simply
//! outlives a crashed parent, and every agent and terminal runs in a process
//! group of its own, so nothing sent to Watchman's group reaches them either.
//! The next launch reaps marked agents (`reap_orphaned_harness_processes`),
//! but a terminal's shell carries no marker, and an agent left running until
//! then keeps editing files with no one watching.
//!
//! So a small `sh`, started on first use in a group of its own, holds a pipe
//! from Watchman and is told each group as it starts (`+<pgid>`) and ends
//! (`-<pgid>`). The pipe closes however Watchman exits, a crash or a SIGKILL
//! included; the shell then stops every group still listed, TERM and then KILL.
//! A clean quit has already stopped them all (`confirm_quit`), so it finds
//! none or only what ignored the first signal.

/// One process group the reaper stops if Watchman dies first. Hold it until
/// the group's leader has been waited on; dropping it removes the group.
pub(crate) struct Watched {
    #[cfg(unix)]
    pgid: u32,
    /// An agent's group: on macOS its descendants are followed too.
    #[cfg(target_os = "macos")]
    agent: bool,
}

/// Watch the process group `pgid`: a child spawned as its own group leader
/// (`process_group(0)` or `setsid`), whose pid is the group's id.
pub(crate) fn watch(pgid: u32) -> Watched {
    watch_as(pgid, false)
}

/// As `watch`, for an agent. The marker an agent carries finds whatever it
/// leaves running, but macOS shows no environment for its own binaries
/// (`/bin/sh`, `/usr/bin/python3`), so there an agent's descendants are
/// followed by pid as well (`follow`).
pub(crate) fn watch_agent(pgid: u32) -> Watched {
    watch_as(pgid, true)
}

fn watch_as(pgid: u32, agent: bool) -> Watched {
    #[cfg(unix)]
    {
        // 0 is the caller's own group and 1 is init: never a child's group.
        if pgid > 1 {
            unix::change(true, pgid);
            #[cfg(target_os = "macos")]
            if agent {
                follow::root(true, pgid);
            }
        }
        #[cfg(not(target_os = "macos"))]
        let _ = agent;
        Watched {
            pgid,
            #[cfg(target_os = "macos")]
            agent,
        }
    }
    #[cfg(not(unix))]
    {
        let _ = (pgid, agent);
        Watched {}
    }
}

impl Drop for Watched {
    fn drop(&mut self) {
        #[cfg(unix)]
        if self.pgid > 1 {
            unix::change(false, self.pgid);
            #[cfg(target_os = "macos")]
            if self.agent {
                follow::root(false, self.pgid);
            }
        }
    }
}

/// The groups being watched, and the pipe to the reaper told about them.
/// A reaper that dies (an OOM kill, a stray `killall sh`) is replaced on the
/// next change and told every group still live, so protection lasts the run.
#[cfg_attr(not(unix), allow(dead_code))]
struct Registry<W> {
    pipe: Option<W>,
    /// A count per group: a pid reused before its old guard drops is listed twice.
    live: std::collections::BTreeMap<u32, usize>,
    /// Single processes followed by pid (`follow`), each with its start time
    /// so the reaper can tell it from a later process given the same pid.
    procs: std::collections::BTreeMap<u32, String>,
}

#[cfg_attr(not(unix), allow(dead_code))]
impl<W: std::io::Write> Registry<W> {
    const fn new() -> Self {
        Self {
            pipe: None,
            live: std::collections::BTreeMap::new(),
            procs: std::collections::BTreeMap::new(),
        }
    }

    /// Records the change, then tells the reaper, starting one if there is none.
    fn change(
        &mut self,
        add: bool,
        pgid: u32,
        start: impl FnOnce() -> std::io::Result<W>,
    ) -> Result<(), String> {
        if add {
            *self.live.entry(pgid).or_insert(0) += 1;
        } else {
            match self.live.get_mut(&pgid) {
                Some(count) if *count > 1 => *count -= 1,
                Some(_) => {
                    self.live.remove(&pgid);
                }
                None => {}
            }
        }
        self.send(&format!("{}{pgid}\n", if add { '+' } else { '-' }), start)
    }

    /// Asks the reaper to stop process `pid` too, if it is still the one that
    /// started at `started` (`ps -o lstart`, spaces removed), or to forget it.
    /// Only macOS follows processes (`follow`).
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    fn follow(
        &mut self,
        add: bool,
        pid: u32,
        started: &str,
        start: impl FnOnce() -> std::io::Result<W>,
    ) -> Result<(), String> {
        let line = if add {
            self.procs.insert(pid, started.to_string());
            format!("*{pid} {started}\n")
        } else {
            self.procs.remove(&pid);
            format!("/{pid}\n")
        };
        self.send(&line, start)
    }

    fn send(
        &mut self,
        line: &str,
        start: impl FnOnce() -> std::io::Result<W>,
    ) -> Result<(), String> {
        if let Some(pipe) = self.pipe.as_mut() {
            if pipe.write_all(line.as_bytes()).is_ok() {
                return Ok(());
            }
            self.pipe = None;
        }
        // No reaper yet, or it just died: a new one, told every live group
        // and followed process (this change included, already recorded).
        // Started even with none listed: it also stops marked agent processes
        // whose group has already ended.
        let mut pipe = start().map_err(|e| format!("couldn't start: {e}"))?;
        let mut all = String::new();
        for (group, count) in &self.live {
            for _ in 0..*count {
                all.push_str(&format!("+{group}\n"));
            }
        }
        for (pid, started) in &self.procs {
            all.push_str(&format!("*{pid} {started}\n"));
        }
        pipe.write_all(all.as_bytes())
            .map_err(|e| format!("couldn't reach the new reaper: {e}"))?;
        self.pipe = Some(pipe);
        Ok(())
    }
}

#[cfg(unix)]
mod unix {
    use super::Registry;
    use std::io::{self, Write};
    use std::os::unix::process::CommandExt;
    use std::process::{ChildStdin, Command, Stdio};
    use std::sync::Mutex;
    use std::thread;

    /// Reads `+N` / `-N` lines until the pipe closes, then stops every group
    /// still listed. `N` is digits only and above 1, so nothing on a line can
    /// become a signal to the wrong group, and every list entry is ` N `.
    ///
    /// It also stops every process carrying the marker Watchman gives each
    /// agent (`WATCHMAN_HARNESS_PARENT=<Watchman's pid>`, `isolate_child`),
    /// which its children inherit: an agent's tool that left the group
    /// (`setsid`, a detached server), or one still running after the agent
    /// itself exited and its group was taken off the list. Terminals carry
    /// no marker, so as in any terminal app only their own group is stopped.
    ///
    /// `*N T` / `/N` follow and forget a single process (`follow`, macOS):
    /// stopped only while `ps` still gives it start time `T`, so a later
    /// process that was handed the same pid is never signalled.
    ///
    /// `$1` is Watchman's pid. HUP and INT are ignored: a closed terminal or
    /// a Ctrl-C meant for Watchman must not stop the one process that cleans
    /// up after it.
    pub(super) const SCRIPT: &str = r#"trap '' HUP INT
owner=$1
case $owner in ''|*[!0-9]*) owner= ;; esac
groups=' '
procs=' '
while IFS= read -r line; do
  case $line in
    '*'*' '*)
      p=${line#?}; t=${p#* }; p=${p%% *}
      case $p in ''|*[!0-9]*) continue ;; esac
      case $t in ''|*[!A-Za-z0-9:]*) continue ;; esac
      [ "$p" -gt 1 ] && procs="$procs$p:$t "
      continue ;;
    /*)
      p=${line#?}
      case $p in ''|*[!0-9]*) continue ;; esac
      kept=' '
      for e in $procs; do [ "${e%%:*}" = "$p" ] || kept="$kept$e "; done
      procs=$kept
      continue ;;
  esac
  n=${line#?}
  case $n in ''|*[!0-9]*) continue ;; esac
  [ "$n" -gt 1 ] || continue
  case $line in
    +*) groups="$groups$n " ;;
    -*) case $groups in *" $n "*) groups="${groups%% $n *} ${groups#* $n }" ;; esac ;;
  esac
done
marked() {
  [ -n "$owner" ] || return 0
  if [ -r /proc/self/environ ]; then
    for d in /proc/[0-9]*; do
      tr '\0' '\n' < "$d/environ" 2>/dev/null | grep -qx "WATCHMAN_HARNESS_PARENT=$owner" && echo "${d#/proc/}"
    done
  else
    if [ "$(uname)" = Darwin ]; then env_flag=-E; else env_flag=-e; fi
    ps "$env_flag"ww -ax -o pid= -o command= 2>/dev/null |
      awk -v m="WATCHMAN_HARNESS_PARENT=$owner" '{ for (i = 2; i <= NF; i++) if ($i == m) { print $1; next } }'
  fi
}
same() {
  [ "$(LC_ALL=C ps -o lstart= -p "$1" 2>/dev/null | tr -d ' \t')" = "$2" ]
}
stop() {
  for g in $groups; do kill -s "$1" -- "-$g" 2>/dev/null; done
  for e in $procs; do
    p=${e%%:*}
    if [ "$p" != "$$" ] && same "$p" "${e#*:}"; then kill -s "$1" "$p" 2>/dev/null; fi
  done
  for p in $(marked); do [ "$p" = "$$" ] || kill -s "$1" "$p" 2>/dev/null; done
}
[ "$groups" = ' ' ] && [ "$procs" = ' ' ] && [ -z "$(marked)" ] && exit 0
stop TERM
sleep 1
stop KILL
exit 0
"#;

    static REGISTRY: Mutex<Registry<ChildStdin>> = Mutex::new(Registry::new());

    pub(super) fn change(add: bool, pgid: u32) {
        let mut registry = REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
        if let Err(e) = registry.change(add, pgid, start) {
            // Not `eprintln!`, which panics when stderr is gone.
            let _ = writeln!(
                io::stderr(),
                "[reaper] {e}; agents and terminals would outlive a crash until it starts"
            );
        }
    }

    /// Asks the reaper to follow, or forget, one process (`follow`).
    #[cfg(target_os = "macos")]
    pub(super) fn follow(add: bool, pid: u32, started: &str) {
        let mut registry = REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
        if let Err(e) = registry.follow(add, pid, started, start) {
            let _ = writeln!(
                io::stderr(),
                "[reaper] {e}; what an agent left running could outlive a crash"
            );
        }
    }

    /// The processes the reaper is following now (tests).
    #[cfg(all(test, target_os = "macos"))]
    pub(super) fn followed() -> Vec<u32> {
        let registry = REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
        registry.procs.keys().copied().collect()
    }

    pub(super) fn start() -> io::Result<ChildStdin> {
        let mut cmd = Command::new("/bin/sh");
        let owner = std::process::id().to_string();
        cmd.args(["-c", SCRIPT, "watchman-reaper", &owner])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            // Its own group, so a signal to Watchman's group doesn't stop it.
            .process_group(0);
        let mut child = cmd.spawn()?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| io::Error::other("reaper has no stdin"))?;
        // Normally it outlives Watchman; if it ends first, don't leave a zombie.
        thread::spawn(move || {
            let _ = child.wait();
        });
        Ok(stdin)
    }
}

/// macOS: follows every process descended from an agent, by pid.
///
/// The reaper's marker sweep can't see Apple's own binaries there (`ps -E`
/// shows no environment for `/bin/sh`, `/usr/bin/python3` and the like), so
/// a tool an agent detached through one of them would outlive a crash. While
/// agents run, the process table is read every `EVERY`, pid, parent and start
/// time only (no command lines, no environments), and each descendant of an
/// agent is handed to the reaper with its start time. It stays followed, even
/// once reparented to launchd, until it exits. Something started and detached
/// within one interval, its parent gone too, is missed.
#[cfg(any(target_os = "macos", test))]
mod follow {
    use std::collections::{BTreeMap, BTreeSet, HashMap};

    /// How often the process table is read while an agent runs.
    #[cfg(target_os = "macos")]
    const EVERY: std::time::Duration = std::time::Duration::from_secs(2);
    /// At most this many followed at once; the reaper checks each one's start
    /// time before stopping it, so the list stays short.
    pub(super) const MAX: usize = 256;

    #[derive(Debug, Clone, PartialEq)]
    pub(super) struct Row {
        pub pid: u32,
        pub ppid: u32,
        /// `ps -o lstart` with its spaces removed, as the reaper compares it.
        pub started: String,
    }

    /// One `ps -o pid= -o ppid= -o lstart=` line.
    pub(super) fn parse(line: &str) -> Option<Row> {
        let mut parts = line.split_whitespace();
        let pid = parts.next()?.parse().ok()?;
        let ppid = parts.next()?.parse().ok()?;
        let started: String = parts.collect();
        let well_formed = !started.is_empty()
            && started.len() <= 64
            && started
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b':');
        well_formed.then_some(Row { pid, ppid, started })
    }

    /// What to follow next: everything already followed that still runs as
    /// the same process, plus every live descendant of a root (an agent).
    pub(super) fn plan(
        rows: &[Row],
        roots: &BTreeSet<u32>,
        followed: &BTreeMap<u32, String>,
    ) -> BTreeMap<u32, String> {
        let by_pid: HashMap<u32, &Row> = rows.iter().map(|row| (row.pid, row)).collect();
        let mut next: BTreeMap<u32, String> = followed
            .iter()
            .filter(|(pid, started)| by_pid.get(pid).is_some_and(|row| &row.started == *started))
            .map(|(pid, started)| (*pid, started.clone()))
            .collect();
        let mut children: HashMap<u32, Vec<&Row>> = HashMap::new();
        for row in rows {
            children.entry(row.ppid).or_default().push(row);
        }
        let mut seen = BTreeSet::new();
        let mut stack: Vec<u32> = roots.iter().copied().collect();
        while let Some(parent) = stack.pop() {
            for child in children.get(&parent).into_iter().flatten() {
                if child.pid <= 1 || !seen.insert(child.pid) {
                    continue;
                }
                if next.len() < MAX || next.contains_key(&child.pid) {
                    next.insert(child.pid, child.started.clone());
                }
                stack.push(child.pid);
            }
        }
        next
    }

    /// The process table, or `None` if `ps` couldn't be run.
    #[cfg(any(target_os = "macos", all(test, unix)))]
    pub(super) fn snapshot() -> Option<Vec<Row>> {
        let output = std::process::Command::new("ps")
            .args(["-ax", "-o", "pid=", "-o", "ppid=", "-o", "lstart="])
            .env("LC_ALL", "C")
            .stdin(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .output()
            .ok()?;
        output.status.success().then(|| {
            String::from_utf8_lossy(&output.stdout)
                .lines()
                .filter_map(parse)
                .collect()
        })
    }

    #[cfg(target_os = "macos")]
    static ROOTS: std::sync::Mutex<BTreeSet<u32>> = std::sync::Mutex::new(BTreeSet::new());

    /// Starts or stops following agent `pid`'s descendants. What was already
    /// followed stays followed until it exits.
    #[cfg(target_os = "macos")]
    pub(super) fn root(add: bool, pid: u32) {
        static STARTED: std::sync::Once = std::sync::Once::new();
        {
            let mut roots = ROOTS.lock().unwrap_or_else(|e| e.into_inner());
            if add {
                roots.insert(pid);
            } else {
                roots.remove(&pid);
            }
        }
        STARTED.call_once(|| {
            let _ = std::thread::Builder::new()
                .name("reaper-follow".into())
                .spawn(run);
        });
    }

    #[cfg(target_os = "macos")]
    fn run() {
        let mut followed: BTreeMap<u32, String> = BTreeMap::new();
        loop {
            let roots = ROOTS.lock().unwrap_or_else(|e| e.into_inner()).clone();
            if !roots.is_empty() || !followed.is_empty() {
                if let Some(rows) = snapshot() {
                    let next = plan(&rows, &roots, &followed);
                    for (pid, started) in &next {
                        if followed.get(pid) != Some(started) {
                            super::unix::follow(true, *pid, started);
                        }
                    }
                    for pid in followed.keys().filter(|pid| !next.contains_key(pid)) {
                        super::unix::follow(false, *pid, "");
                    }
                    followed = next;
                }
            }
            std::thread::sleep(EVERY);
        }
    }
}

#[cfg(test)]
mod follow_tests {
    use super::follow::{parse, plan, Row, MAX};
    use std::collections::{BTreeMap, BTreeSet};

    fn row(pid: u32, ppid: u32, started: &str) -> Row {
        Row {
            pid,
            ppid,
            started: started.into(),
        }
    }

    #[test]
    fn reads_pid_parent_and_start_time() {
        assert_eq!(
            parse("  4242   17 Wed Oct  1 10:43:05 2026"),
            Some(row(4242, 17, "WedOct110:43:052026"))
        );
        for bad in [
            "",
            "4242",
            "4242 17",
            "x 17 Wed",
            "4242 17 Wed;rm",
            "4242 17 Wed$(x)",
        ] {
            assert_eq!(parse(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn follows_an_agents_whole_tree_and_nothing_else() {
        let rows = [
            row(100, 1, "a"),   // the agent
            row(101, 100, "b"), // its shell
            row(102, 101, "c"), // a server the shell started
            row(200, 1, "d"),   // something unrelated
            row(201, 200, "e"),
        ];
        let next = plan(&rows, &BTreeSet::from([100]), &BTreeMap::new());
        assert_eq!(next.keys().copied().collect::<Vec<_>>(), [101, 102]);
        assert_eq!(next[&102], "c");
    }

    #[test]
    fn keeps_a_detached_process_until_it_exits_or_its_pid_is_reused() {
        let followed = BTreeMap::from([(102, "c".to_string()), (103, "f".to_string())]);
        // The agent and its shell are gone; 102 was reparented to launchd,
        // and 103's pid now belongs to a new, unrelated process.
        let rows = [row(102, 1, "c"), row(103, 1, "g")];
        let next = plan(&rows, &BTreeSet::new(), &followed);
        assert_eq!(next, BTreeMap::from([(102, "c".to_string())]));
        assert!(
            plan(&[], &BTreeSet::new(), &followed).is_empty(),
            "all exited"
        );
    }

    #[test]
    fn follows_at_most_max() {
        let mut rows = vec![row(100, 1, "a")];
        rows.extend((0..MAX as u32 + 10).map(|n| row(1000 + n, 100, "s")));
        assert_eq!(
            plan(&rows, &BTreeSet::from([100]), &BTreeMap::new()).len(),
            MAX
        );
    }
}

#[cfg(test)]
mod registry_tests {
    use super::Registry;
    use std::cell::RefCell;
    use std::io::{self, Write};
    use std::rc::Rc;

    /// A pipe that records what it was told, and can be made to break.
    #[derive(Clone, Default)]
    struct Pipe {
        said: Rc<RefCell<String>>,
        broken: Rc<RefCell<bool>>,
    }

    impl Write for Pipe {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            if *self.broken.borrow() {
                return Err(io::Error::new(io::ErrorKind::BrokenPipe, "reaper gone"));
            }
            self.said
                .borrow_mut()
                .push_str(std::str::from_utf8(bytes).unwrap());
            Ok(bytes.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn starts_a_reaper_on_first_use_and_then_tells_it_each_change() {
        let pipe = Pipe::default();
        let mut registry = Registry::new();
        registry.change(true, 10, || Ok(pipe.clone())).unwrap();
        registry
            .change(true, 11, || panic!("one reaper is enough"))
            .unwrap();
        registry
            .change(false, 10, || panic!("one reaper is enough"))
            .unwrap();
        assert_eq!(*pipe.said.borrow(), "+10\n+11\n-10\n");
    }

    #[test]
    fn replaces_a_dead_reaper_and_tells_it_every_live_group() {
        let old = Pipe::default();
        let mut registry = Registry::new();
        registry.change(true, 10, || Ok(old.clone())).unwrap();
        registry.change(true, 11, || unreachable!()).unwrap();
        registry.change(true, 11, || unreachable!()).unwrap();
        registry.change(true, 12, || unreachable!()).unwrap();
        *old.broken.borrow_mut() = true;
        let new = Pipe::default();
        // 12 ends just as the old reaper is found gone.
        registry.change(false, 12, || Ok(new.clone())).unwrap();
        assert_eq!(*new.said.borrow(), "+10\n+11\n+11\n");
    }

    #[test]
    fn tells_the_reaper_each_followed_process_and_replays_them_to_a_new_one() {
        let old = Pipe::default();
        let mut registry = Registry::new();
        registry.change(true, 10, || Ok(old.clone())).unwrap();
        registry
            .follow(true, 20, "WedOct110:43:052026", || unreachable!())
            .unwrap();
        registry.follow(true, 21, "x", || unreachable!()).unwrap();
        registry.follow(false, 21, "", || unreachable!()).unwrap();
        assert_eq!(
            *old.said.borrow(),
            "+10\n*20 WedOct110:43:052026\n*21 x\n/21\n"
        );
        *old.broken.borrow_mut() = true;
        let new = Pipe::default();
        registry.follow(true, 22, "y", || Ok(new.clone())).unwrap();
        assert_eq!(*new.said.borrow(), "+10\n*20 WedOct110:43:052026\n*22 y\n");
    }

    #[test]
    fn keeps_trying_after_a_failed_start() {
        let mut registry: Registry<Pipe> = Registry::new();
        assert!(registry
            .change(true, 10, || Err(io::Error::other("too many processes")))
            .is_err());
        let pipe = Pipe::default();
        registry.change(true, 11, || Ok(pipe.clone())).unwrap();
        assert_eq!(*pipe.said.borrow(), "+10\n+11\n");
    }

    #[test]
    fn replaces_a_dead_reaper_even_when_no_group_is_left() {
        // Marked agent processes can outlive every listed group, so a
        // reaper is kept running with an empty list too.
        let old = Pipe::default();
        let mut registry = Registry::new();
        registry.change(true, 10, || Ok(old.clone())).unwrap();
        *old.broken.borrow_mut() = true;
        let new = Pipe::default();
        let mut started = false;
        registry
            .change(false, 10, || {
                started = true;
                Ok(new.clone())
            })
            .unwrap();
        assert!(started);
        assert_eq!(*new.said.borrow(), "");
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::unix::SCRIPT;
    use std::io::Write;
    use std::os::unix::process::CommandExt;
    use std::process::{Child, Command, Stdio};
    use std::thread;
    use std::time::{Duration, Instant};

    /// A group leader with a second process under it, as an agent that started
    /// a dev server would be.
    fn group() -> Child {
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "sleep 30 & sleep 30; wait"])
            .process_group(0);
        cmd.spawn().unwrap()
    }

    fn reaper() -> Child {
        Command::new("/bin/sh")
            .args(["-c", SCRIPT])
            .stdin(Stdio::piped())
            .process_group(0)
            .spawn()
            .unwrap()
    }

    /// A reaper for a Watchman whose pid is `owner`.
    fn reaper_for(owner: &str) -> Child {
        Command::new("/bin/sh")
            .args(["-c", SCRIPT, "watchman-reaper", owner])
            .stdin(Stdio::piped())
            .process_group(0)
            .spawn()
            .unwrap()
    }

    /// A process in a group of its own that no one listed, as an agent's tool
    /// that called `setsid` would be, carrying `marker` if given. It is this
    /// test binary, sleeping: `ps` shows the environment of a binary like an
    /// agent's, but on macOS not of Apple's own (`/bin/sleep`), which
    /// `follow` covers instead (`follows_a_process_by_its_start_time`).
    fn loose(marker: Option<&str>) -> Child {
        let mut cmd = Command::new(std::env::current_exe().unwrap());
        cmd.args([
            "reaper::tests::sleeper",
            "--exact",
            "--ignored",
            "--test-threads=1",
        ])
        .env(SLEEPER_ENV, "1")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0);
        if let Some(owner) = marker {
            cmd.env("WATCHMAN_HARNESS_PARENT", owner);
        }
        cmd.spawn().unwrap()
    }

    const SLEEPER_ENV: &str = "WATCHMAN_REAPER_TEST_SLEEPER";

    #[test]
    #[ignore = "a helper `loose` runs in a child process"]
    fn sleeper() {
        if std::env::var_os(SLEEPER_ENV).is_some() {
            thread::sleep(Duration::from_secs(30));
        }
    }

    /// `pid`'s start time as `follow` reads it, or `None` if it isn't running.
    fn started(pid: u32) -> Option<String> {
        super::follow::snapshot()
            .unwrap()
            .into_iter()
            .find(|row| row.pid == pid)
            .map(|row| row.started)
    }

    #[test]
    fn follows_a_process_by_its_start_time() {
        // `/bin/sleep`: on macOS an Apple binary, whose marker `ps` hides.
        let spawn = || Command::new("/bin/sleep").arg("30").spawn().unwrap();
        let (mut followed, mut reused, mut forgotten, mut bystander) =
            (spawn(), spawn(), spawn(), spawn());
        let token = started(followed.id()).expect("in the process table");
        let mut r = reaper_for(&owner(4));
        let mut pipe = r.stdin.take().unwrap();
        let (f, u, g, b) = (followed.id(), reused.id(), forgotten.id(), bystander.id());
        write!(
            pipe,
            // A pid whose start time no longer matches is someone else's now.
            "*{f} {token}\n*{u} MonJan100:00:001990\n*{g} {}\n/{g}\n\
             *{b}\n*{b} bad;token\n*{b} $(x)\n*0 {token}\n*1 {token}\n",
            started(g).unwrap()
        )
        .unwrap();
        drop(pipe);
        wait_exit(&mut r);
        assert!(
            !still_running(&mut followed),
            "a followed process is stopped"
        );
        for (what, child) in [
            ("a reused pid", &mut reused),
            ("a forgotten process", &mut forgotten),
            ("malformed lines", &mut bystander),
        ] {
            assert!(
                child.try_wait().unwrap().is_none(),
                "{what} is left running"
            );
            child.kill().unwrap();
            child.wait().unwrap();
        }
    }

    #[test]
    fn the_snapshot_shows_a_childs_parent_and_start_time() {
        let mut child = Command::new("/bin/sleep").arg("30").spawn().unwrap();
        let rows = super::follow::snapshot().unwrap();
        let row = rows.iter().find(|row| row.pid == child.id()).unwrap();
        assert_eq!(row.ppid, std::process::id());
        assert!(!row.started.is_empty());
        child.kill().unwrap();
        child.wait().unwrap();
    }

    /// The real thing: an agent whose shell leaves `/bin/sleep` running is
    /// followed within one interval, and the follow survives the agent.
    #[cfg(target_os = "macos")]
    #[test]
    fn an_agents_detached_apple_tool_is_followed() {
        use std::io::{BufRead, BufReader};
        let mut agent = Command::new("/bin/sh")
            .args(["-c", "/bin/sleep 30 & echo $!; exec /bin/sleep 30"])
            .stdout(Stdio::piped())
            .process_group(0)
            .spawn()
            .unwrap();
        let mut line = String::new();
        BufReader::new(agent.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        let tool: u32 = line.trim().parse().unwrap();
        let watched = super::watch_agent(agent.id());
        let deadline = Instant::now() + Duration::from_secs(8);
        while !super::unix::followed().contains(&tool) {
            assert!(Instant::now() < deadline, "the tool was never followed");
            thread::sleep(Duration::from_millis(100));
        }
        // The agent alone exits; its tool, reparented to launchd, runs on.
        drop(watched);
        unsafe { libc::kill(agent.id() as i32, libc::SIGKILL) };
        let _ = agent.wait();
        thread::sleep(Duration::from_millis(2500));
        assert!(
            super::unix::followed().contains(&tool),
            "still followed once the agent is gone"
        );
        unsafe { libc::kill(tool as i32, libc::SIGKILL) };
        let deadline = Instant::now() + Duration::from_secs(8);
        while super::unix::followed().contains(&tool) {
            assert!(Instant::now() < deadline, "an exited tool is let go");
            thread::sleep(Duration::from_millis(100));
        }
    }

    /// Whether `child` is still running, waiting up to a few seconds for it to go.
    fn still_running(child: &mut Child) -> bool {
        let deadline = Instant::now() + Duration::from_secs(4);
        while Instant::now() < deadline {
            if child.try_wait().unwrap().is_some() {
                return false;
            }
            thread::sleep(Duration::from_millis(20));
        }
        true
    }

    /// An owner pid no real Watchman in this test run has.
    fn owner(tag: u32) -> String {
        (4_000_000 + std::process::id() % 100_000 * 10 + tag).to_string()
    }

    #[test]
    fn stops_marked_agent_processes_no_group_list_reaches() {
        let me = owner(1);
        // One left its group; the other's group was taken off the list when
        // its leader exited.
        let mut escaped = loose(Some(&me));
        let mut survivor = loose(Some(&me));
        let mut r = reaper_for(&me);
        let mut pipe = r.stdin.take().unwrap();
        writeln!(pipe, "+{}\n-{}", survivor.id(), survivor.id()).unwrap();
        drop(pipe);
        wait_exit(&mut r);
        assert!(
            !still_running(&mut escaped),
            "an agent's escaped process is stopped"
        );
        assert!(
            !still_running(&mut survivor),
            "an agent's leftover process is stopped"
        );
    }

    #[test]
    fn leaves_processes_that_are_not_this_watchmans_agents() {
        let me = owner(2);
        let mut terminal_job = loose(None);
        let mut other_watchman = loose(Some(&owner(3)));
        let mut prefix = loose(Some(&format!("{me}0")));
        let mut r = reaper_for(&me);
        drop(r.stdin.take());
        wait_exit(&mut r);
        for (what, child) in [
            ("an unmarked process", &mut terminal_job),
            ("another Watchman's agent", &mut other_watchman),
            ("a marker that only starts with this pid", &mut prefix),
        ] {
            assert!(
                child.try_wait().unwrap().is_none(),
                "{what} is left running"
            );
            child.kill().unwrap();
            child.wait().unwrap();
        }
    }

    fn group_alive(pgid: u32) -> bool {
        unsafe { libc::kill(-(pgid as i32), 0) == 0 }
    }

    fn wait_exit(child: &mut Child) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while child.try_wait().unwrap().is_none() {
            assert!(Instant::now() < deadline, "reaper did not finish");
            thread::sleep(Duration::from_millis(20));
        }
    }

    fn settle(leader: &mut Child) {
        let _ = leader.wait();
        let deadline = Instant::now() + Duration::from_secs(5);
        while group_alive(leader.id()) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn stops_every_listed_group_when_the_pipe_closes() {
        let mut a = group();
        let mut b = group();
        let mut r = reaper();
        let mut pipe = r.stdin.take().unwrap();
        writeln!(pipe, "+{}\n+{}", a.id(), b.id()).unwrap();
        drop(pipe);
        wait_exit(&mut r);
        settle(&mut a);
        settle(&mut b);
        assert!(!group_alive(a.id()), "the leader's whole group is stopped");
        assert!(!group_alive(b.id()));
    }

    #[test]
    fn leaves_a_group_that_was_removed_or_never_well_formed() {
        let mut kept = group();
        let mut gone = group();
        let mut r = reaper();
        let mut pipe = r.stdin.take().unwrap();
        let k = kept.id();
        // Removed again; then lines that must never become a kill.
        write!(
            pipe,
            "+{k}\n-{k}\n+{k}x\n+-{k}\n+0\n+1\n+ {k}\n+{}\n",
            gone.id()
        )
        .unwrap();
        drop(pipe);
        wait_exit(&mut r);
        settle(&mut gone);
        assert!(!group_alive(gone.id()));
        assert!(group_alive(k), "a removed group is left running");
        unsafe { libc::kill(-(k as i32), libc::SIGKILL) };
        settle(&mut kept);
    }

    #[test]
    fn removing_one_group_keeps_its_neighbours() {
        let mut a = group();
        let mut b = group();
        let mut c = group();
        let mut r = reaper();
        let mut pipe = r.stdin.take().unwrap();
        writeln!(pipe, "+{}\n+{}\n+{}\n-{}", a.id(), b.id(), c.id(), b.id()).unwrap();
        drop(pipe);
        wait_exit(&mut r);
        settle(&mut a);
        settle(&mut c);
        assert!(!group_alive(a.id()));
        assert!(!group_alive(c.id()));
        assert!(group_alive(b.id()));
        unsafe { libc::kill(-(b.id() as i32), libc::SIGKILL) };
        settle(&mut b);
    }

    #[test]
    fn survives_the_hangup_and_interrupt_meant_for_watchman() {
        let mut a = group();
        let mut r = reaper();
        let mut pipe = r.stdin.take().unwrap();
        writeln!(pipe, "+{}", a.id()).unwrap();
        pipe.flush().unwrap();
        thread::sleep(Duration::from_millis(200));
        unsafe {
            libc::kill(r.id() as i32, libc::SIGHUP);
            libc::kill(r.id() as i32, libc::SIGINT);
        }
        thread::sleep(Duration::from_millis(200));
        assert!(
            r.try_wait().unwrap().is_none(),
            "the reaper is still listening"
        );
        drop(pipe);
        wait_exit(&mut r);
        settle(&mut a);
        assert!(!group_alive(a.id()));
    }

    #[test]
    fn exits_quietly_with_nothing_listed() {
        let mut r = reaper();
        drop(r.stdin.take());
        let started = Instant::now();
        wait_exit(&mut r);
        assert!(
            started.elapsed() < Duration::from_millis(900),
            "no grace sleep when nothing is listed"
        );
    }
}
