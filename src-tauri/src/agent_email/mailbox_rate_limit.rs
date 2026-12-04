// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! THE INTERNET MAILBOX SERVICE'S UNDOCUMENTED RATE LIMIT, AND HOW THIS CLIENT STAYS UNDER IT (the owner, 2026-11-22: measure the
//! real limits and pace the calls, no tight polling, wait in seconds after a refusal and cap the total wait).
//!
//! MEASURED ON 2026-11-22 against the service's `/domains` from this PC (it publishes no limit beyond a header). Every answer
//! carries `ratelimit-policy: <quota>; w=<seconds>`; an answered call said `10; w=60` and a refused one (HTTP 429, empty body, no
//! `Retry-After`) said `1; w=60`. Fourteen calls in 2.5 s were answered 6 times and refused 8; eight calls one second apart were
//! refused 2 times; eight calls 2.5 s apart were refused once, at the eighth, which is the eleventh call in a minute. So the
//! allowance is about ten calls in any 60 s, and a refusal is not announced with a time to wait: [`MailboxRateLimit`] keeps its own
//! count of the window, keeps a gap between calls, and waits a few seconds after a refusal, longer for each one in a row.
//!
//! Pure: every function takes the time it is given, so the tests run it with no waiting. Called by `agent_email/internet.rs` before
//! each call of the service and after each answer; nothing else uses it (the local Mailpit is on this machine and is not limited).

use std::collections::VecDeque;

/// Calls the service is allowed in one window until its own header says another number: the 10 measured, less the one call a
/// second client of this machine might make.
pub(crate) const DEFAULT_QUOTA: u32 = 9;
/// The window of the measured limit, in milliseconds.
pub(crate) const DEFAULT_WINDOW_MS: u64 = 60_000;
/// The least time between two calls, in milliseconds: no burst, whatever the window has left (14 calls in 2.5 s were mostly refused).
pub(crate) const MIN_GAP_MS: u64 = 1_200;
/// The wait after a first refusal, in milliseconds; each refusal in a row doubles it.
pub(crate) const REFUSAL_WAIT_FIRST_MS: u64 = 6_000;
/// The longest single wait after a refusal, in milliseconds.
pub(crate) const REFUSAL_WAIT_MAX_MS: u64 = 30_000;
/// Refusals in a row after which a call is given up, with the reason, instead of waited on again.
pub(crate) const REFUSALS_MAX: u32 = 4;
/// The first pause between looks at a mailbox for a message, in milliseconds, and the longest it grows to (by half again each
/// look): about the 6 s a ten-calls-a-minute allowance gives one mailbox.
pub(crate) const POLL_FIRST_MS: u64 = 4_000;
pub(crate) const POLL_MAX_MS: u64 = 10_000;

/// The service's allowance as its `ratelimit-policy` header states it: `quota` calls in `window_ms`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct RateLimitPolicy {
    pub(crate) quota: u32,
    pub(crate) window_ms: u64,
}

/// `ratelimit-policy: 10; w=60` as a [`RateLimitPolicy`]; `None` for anything else.
pub(crate) fn parse_rate_limit_policy(header: &str) -> Option<RateLimitPolicy> {
    let mut parts = header.split(';').map(str::trim);
    let quota: u32 = parts.next()?.parse().ok()?;
    let window = parts
        .find_map(|p| p.strip_prefix("w="))
        .and_then(|w| w.trim().parse::<u64>().ok())?;
    (quota > 0 && window > 0).then_some(RateLimitPolicy {
        quota,
        window_ms: window * 1_000,
    })
}

/// The client's own count of the service's window (see the measurements above): what it has been asked lately, and how long to
/// wait before the next call.
#[derive(Debug)]
pub(crate) struct MailboxRateLimit {
    /// When each call in the window was made (ms), oldest first.
    calls: VecDeque<u64>,
    policy: RateLimitPolicy,
    /// Refusals in a row.
    refused: u32,
    /// No call before this time (ms), after a refusal.
    hold_until: u64,
}

impl Default for MailboxRateLimit {
    fn default() -> Self {
        Self {
            calls: VecDeque::new(),
            policy: RateLimitPolicy {
                quota: DEFAULT_QUOTA,
                window_ms: DEFAULT_WINDOW_MS,
            },
            refused: 0,
            hold_until: 0,
        }
    }
}

impl MailboxRateLimit {
    /// How long to wait, from `now` (ms), before the next call: past the gap since the last one, past a refusal's hold, and until
    /// the window has room (the oldest call of a full window leaves it). Zero when a call may go now.
    pub(crate) fn wait_for(&mut self, now: u64) -> u64 {
        while self
            .calls
            .front()
            .is_some_and(|at| now.saturating_sub(*at) >= self.policy.window_ms)
        {
            self.calls.pop_front();
        }
        let gap = self
            .calls
            .back()
            .map_or(0, |last| (last + MIN_GAP_MS).saturating_sub(now));
        let room = if self.calls.len() as u32 >= self.policy.quota {
            self.calls.front().map_or(0, |first| {
                (first + self.policy.window_ms).saturating_sub(now)
            })
        } else {
            0
        };
        gap.max(room).max(self.hold_until.saturating_sub(now))
    }

    /// A call was made at `now` (ms).
    pub(crate) fn called(&mut self, now: u64) {
        self.calls.push_back(now);
    }

    /// The service answered a call it let through with `policy` in its header: the allowance is that, less one call kept back (an
    /// answer that refused says `1; w=60`, which is no allowance and is never read here).
    ///
    /// The header can only RAISE the allowance, never lower it. Measured against the real service on 2026-11-22: it sent
    /// `1; w=60` on answered calls too (`GET /domains`, `POST /accounts`) while answering about ten calls a minute, so a `1` is
    /// not a limit; believing it paced creating an inbox at one call a minute (60 s per call, past the creation budget).
    pub(crate) fn learned(&mut self, policy: RateLimitPolicy) {
        let stated = RateLimitPolicy {
            quota: policy.quota.saturating_sub(1),
            window_ms: policy.window_ms,
        };
        if stated.quota > self.policy.quota && stated.window_ms >= self.policy.window_ms {
            self.policy = stated;
        }
    }

    /// A call was let through: the refusals in a row end.
    pub(crate) fn answered(&mut self) {
        self.refused = 0;
    }

    /// A call was refused at `now` (ms): the wait before the next one, doubling for each refusal in a row up to
    /// [`REFUSAL_WAIT_MAX_MS`], or `None` when [`REFUSALS_MAX`] in a row have been made and the call is to be given up.
    pub(crate) fn refused(&mut self, now: u64) -> Option<u64> {
        self.refused += 1;
        if self.refused >= REFUSALS_MAX {
            return None;
        }
        let wait = (REFUSAL_WAIT_FIRST_MS << (self.refused - 1)).min(REFUSAL_WAIT_MAX_MS);
        self.hold_until = now + wait;
        Some(wait)
    }
}

/// The pause before look number `n` (from 0) at a mailbox for a message: [`POLL_FIRST_MS`], half as long again each time, at most
/// [`POLL_MAX_MS`].
pub(crate) fn poll_pause(n: u32) -> u64 {
    let mut pause = POLL_FIRST_MS;
    for _ in 0..n {
        pause = (pause * 3 / 2).min(POLL_MAX_MS);
    }
    pause
}

#[cfg(test)]
#[path = "mailbox_rate_limit_tests.rs"]
mod tests;
