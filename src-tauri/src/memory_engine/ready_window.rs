//! Watchman opens only once its memory answers (the owner, 2026-10-23, and
//! 2026-11-04: "it should not open until all APIs are 200 from memory; until then
//! just a loading screen").
//!
//! The engine answering its health check is not enough: it answers as soon as it
//! listens, while its stores are still opening, and the app then rendered and sent
//! errors. So the window comes up at once showing only the loading screen
//! (`index.html` #boot-splash, driven by `src/app/engineGate.ts`), and the app
//! renders once every API in `memory-engine.json` `ready_paths` has answered 200.
//! An API that has answered is not asked again; one that has not is asked again
//! every `timeouts.poll_ms`, never giving up. Past `timeouts.ready_overdue_secs`
//! the screen names what is not answering and offers to open anyway, so a broken
//! engine cannot lock anyone out of the app that repairs it. A build with no
//! engine has nothing to wait for.
//!
//! Started by `memory_engine::init`; read by the `memory_engine_ready` command.

use std::sync::Mutex;
use std::time::{Duration, Instant};

/// What the loading screen shows (`src/app/engineGate.ts` EngineReady).
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadyStatus {
    pub ready: bool,
    /// The APIs that have not answered 200 yet.
    pub waiting: Vec<String>,
    pub total: usize,
    /// Waited long enough to say so and offer to open anyway.
    pub overdue: bool,
}

pub(crate) struct Readiness {
    waiting: Mutex<Vec<String>>,
    total: usize,
    started: Instant,
    overdue_after: Duration,
}

impl Readiness {
    pub(crate) fn new(paths: Vec<String>, overdue_after: Duration) -> Self {
        Self { total: paths.len(), waiting: Mutex::new(paths), started: Instant::now(), overdue_after }
    }

    pub(crate) fn status(&self) -> ReadyStatus {
        let waiting = self.waiting.lock().unwrap_or_else(|p| p.into_inner()).clone();
        ReadyStatus {
            ready: waiting.is_empty(),
            overdue: !waiting.is_empty() && self.started.elapsed() >= self.overdue_after,
            waiting,
            total: self.total,
        }
    }

    /// Ask every API still waiting, all at once so a slow one holds up no other,
    /// and keep those that did not answer. Whether none is left.
    fn ask(&self, answers: &(impl Fn(&str) -> bool + Sync)) -> bool {
        let asking = self.waiting.lock().unwrap_or_else(|p| p.into_inner()).clone();
        let still: Vec<String> = std::thread::scope(|s| {
            let asked: Vec<_> = asking
                .into_iter()
                .map(|path| {
                    s.spawn(move || {
                        let answered = answers(&path);
                        (path, answered)
                    })
                })
                .collect();
            asked
                .into_iter()
                .filter_map(|run| match run.join() {
                    Ok((_, true)) => None,
                    Ok((path, false)) => Some(path),
                    Err(_) => None,
                })
                .collect()
        });
        let done = still.is_empty();
        *self.waiting.lock().unwrap_or_else(|p| p.into_inner()) = still;
        done
    }

    /// Ask until every API has answered 200, with `sleep(every)` between rounds.
    /// Run on its own thread by `memory_engine::init`.
    pub(crate) fn watch(&self, answers: impl Fn(&str) -> bool + Sync, every: Duration, sleep: impl Fn(Duration)) {
        while !self.ask(&answers) {
            sleep(every);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn paths(list: &[&str]) -> Vec<String> {
        list.iter().map(|p| p.to_string()).collect()
    }

    const LONG: Duration = Duration::from_secs(3600);

    #[test]
    fn an_engine_already_up_is_ready_after_one_round_with_no_wait() {
        let r = Readiness::new(paths(&["/a", "/b"]), LONG);
        assert!(!r.status().ready, "control: not ready before anyone asked");
        let slept = AtomicUsize::new(0);
        r.watch(|_| true, Duration::from_millis(500), |_| {
            slept.fetch_add(1, Ordering::Relaxed);
        });
        let status = r.status();
        assert!(status.ready);
        assert_eq!(status.total, 2);
        assert_eq!(slept.load(Ordering::Relaxed), 0, "no wait when memory already answers");
    }

    /// NOT READY UNTIL THE LAST API ANSWERS: the health check answering is what
    /// used to open the app, and the slow one is what then failed in it.
    #[test]
    fn it_is_not_ready_until_every_api_has_answered_200() {
        let r = Readiness::new(paths(&["/health", "/slow"]), LONG);
        let answers = |p: &str| p == "/health";
        assert!(!r.ask(&answers), "one API answering is not enough");
        let status = r.status();
        assert!(!status.ready);
        assert_eq!(status.waiting, ["/slow"]);
        assert!(r.ask(&|_: &str| true));
        assert!(r.status().ready);
        assert!(r.status().waiting.is_empty());
    }

    #[test]
    fn an_api_that_answered_is_not_asked_again_and_one_that_did_not_is() {
        let r = Readiness::new(paths(&["/up", "/late"]), LONG);
        let asks: Mutex<HashMap<String, usize>> = Mutex::default();
        let round = AtomicUsize::new(0);
        r.watch(
            |p: &str| {
                *asks.lock().unwrap().entry(p.to_string()).or_default() += 1;
                p == "/up" || round.load(Ordering::SeqCst) >= 3
            },
            Duration::ZERO,
            |_| {
                round.fetch_add(1, Ordering::SeqCst);
            },
        );
        let asks = asks.into_inner().unwrap();
        assert_eq!(asks["/up"], 1, "answered once: left alone");
        assert_eq!(asks["/late"], 4, "asked each round until it answered");
    }

    /// A SLOW API HOLDS UP NO OTHER: they are asked at the same time, so one taking
    /// a minute does not make the rest wait for their turn.
    #[test]
    fn apis_are_asked_at_the_same_time() {
        let r = Readiness::new(paths(&["/a", "/b", "/c"]), LONG);
        let meet = std::sync::Barrier::new(3);
        assert!(r.ask(&|_: &str| {
            meet.wait();
            true
        }), "all three were in flight together, or this barrier would never open");
    }

    /// NEVER OPENS BY ITSELF, AND NEVER TRAPS: past the limit it only says so, the
    /// app still waits, and the wait still ends when the engine comes up.
    #[test]
    fn overdue_is_only_said_and_the_wait_still_ends_when_the_engine_answers() {
        let r = Readiness::new(paths(&["/a"]), Duration::ZERO);
        assert!(!r.ask(&|_: &str| false));
        let status = r.status();
        assert!(status.overdue && !status.ready, "overdue, and still not ready: {status:?}");
        assert!(r.ask(&|_: &str| true));
        let status = r.status();
        assert!(status.ready && !status.overdue, "ready ends it: {status:?}");
    }

    #[test]
    fn a_build_with_no_engine_has_nothing_to_wait_for() {
        let r = Readiness::new(Vec::new(), LONG);
        assert!(r.status().ready);
        assert!(!r.status().overdue);
    }
}
