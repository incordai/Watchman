// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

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
    /// When the current wait window started; `None` while paused during install/models download+warmup.
    started: Mutex<Option<Instant>>,
    overdue_after: Duration,
    /// The health check: while it does not answer, the engine is not serving, so the
    /// other APIs are not asked this round (each would only wait out its timeout).
    gate: Option<String>,
}

impl Readiness {
    pub(crate) fn new(paths: Vec<String>, overdue_after: Duration) -> Self {
        Self {
            total: paths.len(),
            waiting: Mutex::new(paths),
            started: Mutex::new(Some(Instant::now())),
            overdue_after,
            gate: None,
        }
    }

    /// Ask `path` (the health check) first each round, and the rest only once it answers.
    pub(crate) fn gated_by(mut self, path: &str) -> Self {
        self.gate = Some(path.to_string());
        self
    }

    /// Hold off starting the overdue clock until [`arm_overdue`] is called (once setup + model warm complete).
    pub(crate) fn deferred(self) -> Self {
        self.defer_overdue();
        self
    }

    /// Pause/clear the overdue clock while engine install or model download+warmup is running.
    pub(crate) fn defer_overdue(&self) {
        *self.started.lock().unwrap_or_else(|p| p.into_inner()) = None;
    }

    /// Start the overdue clock once (no-op if already ticking), when post-model API checks begin.
    pub(crate) fn arm_overdue(&self) {
        let mut started = self.started.lock().unwrap_or_else(|p| p.into_inner());
        if started.is_none() {
            *started = Some(Instant::now());
        }
    }

    pub(crate) fn status(&self) -> ReadyStatus {
        let waiting = self
            .waiting
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone();
        let overdue = !waiting.is_empty()
            && self
                .started
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .is_some_and(|started| started.elapsed() >= self.overdue_after);
        ReadyStatus {
            ready: waiting.is_empty(),
            overdue,
            waiting,
            total: self.total,
        }
    }

    /// Ask the APIs still waiting ONE AT A TIME, in their order (the owner,
    /// 2026-11-05: so each answer is its own step on the loading screen), and take
    /// each off the waiting list the moment it answers, so the window sees it. The
    /// ones that do not answer stay. If the health check (the gate) does not answer,
    /// or `allow_after_gate()` returns false (models still downloading/warming), the
    /// remaining APIs wait for the next round. Returns whether none is left.
    pub(crate) fn ask_with(
        &self,
        answers: &(impl Fn(&str) -> bool + Sync),
        allow_after_gate: impl Fn() -> bool,
    ) -> bool {
        let asking = self
            .waiting
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone();
        for path in &asking {
            let is_gate = self.gate.as_deref() == Some(path.as_str());
            if !is_gate && !allow_after_gate() {
                break;
            }
            if answers(path.as_str()) {
                self.waiting
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .retain(|waiting| waiting != path);
                if is_gate && !allow_after_gate() {
                    break;
                }
            } else if is_gate {
                break;
            }
        }
        self.waiting
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .is_empty()
    }

    /// Ask until every API has answered 200, with `sleep(every)` between rounds,
    /// pausing post-health APIs until `allow_after_gate()` returns true.
    /// Run on its own thread by `memory_engine::init`.
    pub(crate) fn watch_with(
        &self,
        answers: impl Fn(&str) -> bool + Sync,
        allow_after_gate: impl Fn() -> bool,
        every: Duration,
        sleep: impl Fn(Duration),
    ) {
        while !self.ask_with(&answers, &allow_after_gate) {
            sleep(every);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    impl Readiness {
        fn ask(&self, answers: &(impl Fn(&str) -> bool + Sync)) -> bool {
            self.ask_with(answers, || true)
        }

        fn watch(
            &self,
            answers: impl Fn(&str) -> bool + Sync,
            every: Duration,
            sleep: impl Fn(Duration),
        ) {
            self.watch_with(answers, || true, every, sleep);
        }
    }

    fn paths(list: &[&str]) -> Vec<String> {
        list.iter().map(|p| p.to_string()).collect()
    }

    const LONG: Duration = Duration::from_secs(3600);

    #[test]
    fn an_engine_already_up_is_ready_after_one_round_with_no_wait() {
        let r = Readiness::new(paths(&["/a", "/b"]), LONG);
        assert!(!r.status().ready, "control: not ready before anyone asked");
        let slept = AtomicUsize::new(0);
        r.watch(
            |_| true,
            Duration::from_millis(500),
            |_| {
                slept.fetch_add(1, Ordering::Relaxed);
            },
        );
        let status = r.status();
        assert!(status.ready);
        assert_eq!(status.total, 2);
        assert_eq!(
            slept.load(Ordering::Relaxed),
            0,
            "no wait when memory already answers"
        );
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

    /// ONE AT A TIME, IN ORDER, each shown as it answers (the owner, 2026-11-05: each
    /// API is a step of the loading screen, so they are not asked in one round).
    #[test]
    fn apis_are_asked_one_at_a_time_in_order_and_each_answer_shows_at_once() {
        let r = Readiness::new(paths(&["/a", "/b", "/c"]), LONG);
        let order: Mutex<Vec<String>> = Mutex::default();
        let seen_while_asking: Mutex<Vec<usize>> = Mutex::default();
        assert!(r.ask(&|p: &str| {
            order.lock().unwrap().push(p.to_string());
            // What the window would read between two asks: only the earlier answers are gone.
            seen_while_asking
                .lock()
                .unwrap()
                .push(r.status().waiting.len());
            true
        }));
        assert_eq!(*order.lock().unwrap(), ["/a", "/b", "/c"]);
        assert_eq!(
            *seen_while_asking.lock().unwrap(),
            [3, 2, 1],
            "each answer left the waiting list before the next was asked"
        );
    }

    /// THE HEALTH CHECK GOES FIRST: with the engine not serving, the others would each
    /// wait out their own timeout, so they are not asked until it answers.
    #[test]
    fn the_others_are_not_asked_while_the_health_check_does_not_answer() {
        let r = Readiness::new(paths(&["/health", "/a", "/b"]), LONG).gated_by("/health");
        let asked: Mutex<Vec<String>> = Mutex::default();
        assert!(!r.ask(&|p: &str| {
            asked.lock().unwrap().push(p.to_string());
            false
        }));
        assert_eq!(
            *asked.lock().unwrap(),
            ["/health"],
            "nothing else is asked behind a health check that fails"
        );
        assert_eq!(r.status().waiting, ["/health", "/a", "/b"]);
        assert!(r.ask(&|_: &str| true));
        assert!(r.status().ready);
    }

    /// A FAILING API HOLDS UP NO LATER ONE once the engine is serving: each is asked in turn.
    #[test]
    fn an_api_that_fails_does_not_stop_the_ones_after_it() {
        let r = Readiness::new(paths(&["/health", "/a", "/b"]), LONG).gated_by("/health");
        assert!(!r.ask(&|p: &str| p != "/a"));
        assert_eq!(r.status().waiting, ["/a"]);
    }

    /// NEVER OPENS BY ITSELF, AND NEVER TRAPS: past the limit it only says so, the
    /// app still waits, and the wait still ends when the engine comes up.
    #[test]
    fn overdue_is_only_said_and_the_wait_still_ends_when_the_engine_answers() {
        let r = Readiness::new(paths(&["/a"]), Duration::ZERO);
        assert!(!r.ask(&|_: &str| false));
        let status = r.status();
        assert!(
            status.overdue && !status.ready,
            "overdue, and still not ready: {status:?}"
        );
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

    #[test]
    fn post_health_apis_wait_and_overdue_stays_paused_until_models_finish() {
        let r = Readiness::new(paths(&["/health", "/skills", "/rules"]), Duration::ZERO)
            .gated_by("/health")
            .deferred();
        let asked: Mutex<Vec<String>> = Mutex::default();
        let ready_for_apis = AtomicBool::new(false);

        // Round 1: /health answers 200, but models are still downloading/warming.
        assert!(!r.ask_with(
            &|p: &str| {
                asked.lock().unwrap().push(p.to_string());
                p == "/health"
            },
            || ready_for_apis.load(Ordering::SeqCst),
        ));
        assert_eq!(*asked.lock().unwrap(), ["/health"]);
        assert_eq!(r.status().waiting, ["/skills", "/rules"]);
        assert!(
            !r.status().overdue,
            "overdue stays paused while waiting on models"
        );

        // Round 2: even with /health removed, /skills is not asked yet while models run.
        asked.lock().unwrap().clear();
        assert!(!r.ask_with(
            &|p: &str| {
                asked.lock().unwrap().push(p.to_string());
                true
            },
            || ready_for_apis.load(Ordering::SeqCst),
        ));
        assert!(
            asked.lock().unwrap().is_empty(),
            "no post-health API probed yet"
        );
        assert!(!r.status().overdue);

        // Models finish & arm overdue countdown: now remaining APIs are asked.
        ready_for_apis.store(true, Ordering::SeqCst);
        r.arm_overdue();
        assert!(
            r.status().overdue,
            "once armed, 0ms overdue applies when still waiting"
        );
        assert!(r.ask_with(
            &|p: &str| {
                asked.lock().unwrap().push(p.to_string());
                true
            },
            || ready_for_apis.load(Ordering::SeqCst),
        ));
        assert_eq!(*asked.lock().unwrap(), ["/skills", "/rules"]);
        assert!(r.status().ready);
    }
}
