//! Sliding-window per-mailbox rate limiter (`agent_email/mailbox_rate_limit.rs` port).

#![deny(unsafe_code)]

use std::collections::{BTreeMap, VecDeque};

#[derive(Clone, Debug)]
pub struct MailboxRateLimiter {
    max_per_window: usize,
    window_ms: i64,
    hits: BTreeMap<String, VecDeque<i64>>,
}

impl MailboxRateLimiter {
    pub fn new(max_per_window: usize, window_ms: i64) -> Self {
        Self {
            max_per_window: max_per_window.max(1),
            window_ms: window_ms.max(1_000),
            hits: BTreeMap::new(),
        }
    }

    /// Returns `Ok(())` and records the send, or `Err(wait_ms)` when rate-limited.
    pub fn check_and_record(&mut self, mailbox: &str, now_ms: i64) -> Result<(), i64> {
        let key = mailbox.trim().to_ascii_lowercase();
        let queue = self.hits.entry(key).or_default();
        let cutoff = now_ms - self.window_ms;
        while queue.front().is_some_and(|&t| t <= cutoff) {
            queue.pop_front();
        }
        if queue.len() >= self.max_per_window {
            let earliest = queue.front().copied().unwrap_or(now_ms);
            return Err((earliest + self.window_ms - now_ms).max(1));
        }
        queue.push_back(now_ms);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_per_mailbox_sliding_window() {
        let mut lim = MailboxRateLimiter::new(2, 60_000);
        assert!(lim.check_and_record("a@example.com", 1_000).is_ok());
        assert!(lim.check_and_record("A@example.com", 2_000).is_ok());
        assert!(lim.check_and_record("a@example.com", 3_000).is_err());
        assert!(lim.check_and_record("b@example.com", 3_000).is_ok());
        assert!(lim.check_and_record("a@example.com", 62_000).is_ok());
    }
}
