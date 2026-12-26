//! Generic per-key sliding-window rate limiter (`integrations/rate_limits.rs` port).

#![deny(unsafe_code)]

use std::collections::{BTreeMap, VecDeque};

#[derive(Clone, Debug, Default)]
pub struct RateLimitStore {
    buckets: BTreeMap<String, VecDeque<i64>>,
}

impl RateLimitStore {
    pub fn allow(&mut self, key: &str, max_hits: usize, window_ms: i64, now_ms: i64) -> bool {
        let q = self.buckets.entry(key.to_string()).or_default();
        let cutoff = now_ms - window_ms.max(1);
        while q.front().is_some_and(|&t| t <= cutoff) {
            q.pop_front();
        }
        if q.len() >= max_hits.max(1) {
            return false;
        }
        q.push_back(now_ms);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_sliding_window_limits() {
        let mut rl = RateLimitStore::default();
        assert!(rl.allow("github", 2, 1000, 100));
        assert!(rl.allow("github", 2, 1000, 200));
        assert!(!rl.allow("github", 2, 1000, 300));
        assert!(rl.allow("github", 2, 1000, 1200));
    }
}
