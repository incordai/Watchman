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
}

/// Watch the process group `pgid`: a child spawned as its own group leader
/// (`process_group(0)` or `setsid`), whose pid is the group's id.
pub(crate) fn watch(pgid: u32) -> Watched {
    #[cfg(unix)]
    {
        // 0 is the caller's own group and 1 is init: never a child's group.
        if pgid > 1 {
            unix::change(true, pgid);
        }
        Watched { pgid }
    }
    #[cfg(not(unix))]
    {
        let _ = pgid;
        Watched {}
    }
}

impl Drop for Watched {
    fn drop(&mut self) {
        #[cfg(unix)]
        if self.pgid > 1 {
            unix::change(false, self.pgid);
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
}

#[cfg_attr(not(unix), allow(dead_code))]
impl<W: std::io::Write> Registry<W> {
    const fn new() -> Self {
        Self {
            pipe: None,
            live: std::collections::BTreeMap::new(),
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
        if let Some(pipe) = self.pipe.as_mut() {
            let line = format!("{}{pgid}\n", if add { '+' } else { '-' });
            if pipe.write_all(line.as_bytes()).is_ok() {
                return Ok(());
            }
            self.pipe = None;
        }
        // No reaper yet, or it just died: a new one, told every live group
        // (this change included, since `live` already has it). Started even
        // with none listed: it also stops marked agent processes whose group
        // has already ended.
        let mut pipe = start().map_err(|e| format!("couldn't start: {e}"))?;
        let mut all = String::new();
        for (group, count) in &self.live {
            for _ in 0..*count {
                all.push_str(&format!("+{group}\n"));
            }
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
    /// `$1` is Watchman's pid. HUP and INT are ignored: a closed terminal or
    /// a Ctrl-C meant for Watchman must not stop the one process that cleans
    /// up after it.
    pub(super) const SCRIPT: &str = r#"trap '' HUP INT
owner=$1
case $owner in ''|*[!0-9]*) owner= ;; esac
groups=' '
while IFS= read -r line; do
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
stop() {
  for g in $groups; do kill -s "$1" -- "-$g" 2>/dev/null; done
  for p in $(marked); do [ "$p" = "$$" ] || kill -s "$1" "$p" 2>/dev/null; done
}
[ "$groups" = ' ' ] && [ -z "$(marked)" ] && exit 0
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
    /// that called `setsid` would be, carrying `marker` if given.
    fn loose(marker: Option<&str>) -> Child {
        let mut cmd = Command::new("sleep");
        cmd.arg("30").process_group(0);
        if let Some(owner) = marker {
            cmd.env("WATCHMAN_HARNESS_PARENT", owner);
        }
        cmd.spawn().unwrap()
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
