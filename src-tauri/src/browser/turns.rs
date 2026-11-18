// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! One thing at a time on a browser tab's page. A picture lays the page out at
//! a device size and puts it back; a view change closes the page and builds
//! another. Two at once saved the wrong layout under a view's name, or orphaned
//! a page above the app (review, 2026-11-04).
//!
//! Callers, all off the main thread (the wait blocks): `snapshot::take`,
//! `agent::browser_agent_act`, `tabs::browser_tab_open`, `tabs::browser_tab_view`.
//! `tabs::browser_tab_close` takes no turn: it runs on the main thread, which a
//! page's commands need, so it must never wait for them. It removes the tab's
//! record instead, and whoever holds the turn finds the tab gone.

use std::collections::BTreeSet;
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

/// The tabs in use now. An id is here only during its turn, so this never grows.
pub(super) struct TabTurns {
    busy: Mutex<BTreeSet<String>>,
    freed: Condvar,
}

/// Tab `id` is yours until this is dropped.
pub(super) struct TabTurn<'a> {
    turns: &'a TabTurns,
    id: String,
}

impl TabTurns {
    pub(super) const fn new() -> Self {
        Self {
            busy: Mutex::new(BTreeSet::new()),
            freed: Condvar::new(),
        }
    }

    /// Waits up to `wait` for tab `id`; `None` when it is still in use by then.
    pub(super) fn enter(&self, id: &str, wait: Duration) -> Option<TabTurn<'_>> {
        let until = Instant::now() + wait;
        let mut busy = self.busy.lock().unwrap_or_else(|e| e.into_inner());
        while busy.contains(id) {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return None;
            }
            busy = self
                .freed
                .wait_timeout(busy, left)
                .unwrap_or_else(|e| e.into_inner())
                .0;
        }
        busy.insert(id.to_string());
        Some(TabTurn {
            turns: self,
            id: id.to_string(),
        })
    }
}

impl Drop for TabTurn<'_> {
    fn drop(&mut self) {
        self.turns
            .busy
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.id);
        self.turns.freed.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tab_has_one_turn_and_other_tabs_are_not_held_up() {
        let turns = TabTurns::new();
        let first = turns.enter("a", Duration::ZERO).expect("free");
        assert!(turns.enter("a", Duration::from_millis(20)).is_none());
        assert!(turns.enter("b", Duration::ZERO).is_some());
        drop(first);
        assert!(turns.enter("a", Duration::ZERO).is_some());
    }

    #[test]
    fn a_waiter_gets_the_turn_when_it_is_given_back() {
        let turns = TabTurns::new();
        let first = turns.enter("a", Duration::ZERO).expect("free");
        std::thread::scope(|scope| {
            let waiter = scope.spawn(|| turns.enter("a", Duration::from_secs(5)).is_some());
            std::thread::sleep(Duration::from_millis(30));
            drop(first);
            assert!(waiter.join().expect("the waiter ran"));
        });
    }
}
