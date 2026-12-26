//! Exact 1:1 Rust port of Watchman's `cacheGuard.ts` & `compact.ts`:
//! - Fixed 1-hour guard clock (`CACHE_TTL_MS`) for auto-compact / auto-clear actions
//! - Truthful provider lifetime (`DOCUMENTED_CACHE_TTL`: Claude & Codex 5m, reported overrides)
//! - Auto-compact (`/compact`) or handoff-and-clear (`POST /v1/memory/handoff` -> reset context)
//!   `COMPACT_BEFORE_MS` (5 min) before the 1-hour cache expires on large contexts (>= 50k tokens).

#![deny(unsafe_code)]

use crate::providers::normalize_provider_id;

/// Fixed 1-hour cache guard clock (exact `cacheGuard.ts` `CACHE_TTL_MS`).
pub const CACHE_TTL_MS: i64 = 60 * 60 * 1000;
/// Below this token count re-reading is cheap, so auto-compact / auto-clear stays idle.
pub const LARGE_CONTEXT_TOKENS: u64 = 50_000;
/// Run handoff-and-clear or compact 5 minutes before expiry so it stays a cache read.
pub const COMPACT_BEFORE_MS: i64 = 5 * 60 * 1000;
/// Minimum cold-session idle age before a session can be closed/removed from Watchman.
pub const COLD_SESSION_MS: i64 = 60 * 60 * 1000;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum CacheExpirySetting {
    #[default]
    Handoff,
    Compact,
    Off,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExpiryActionKind {
    ClearWithHandoff,
    Compact,
}

/// Truthful documented cache TTL per provider (`cacheGuard.ts` `DOCUMENTED_CACHE_TTL`).
pub fn documented_cache_ttl_ms(provider: &str) -> Option<i64> {
    match normalize_provider_id(provider).as_str() {
        "claude" | "codex" => Some(5 * 60 * 1000),
        _ => None,
    }
}

/// Matches standalone `/compact` command (`compact.ts` `isCompactCommand`).
pub fn is_compact_command(input: &str) -> bool {
    input.trim().eq_ignore_ascii_case("/compact")
}

/// Evaluates whether an idle session needs auto-handoff-and-clear or auto-compact now.
pub fn evaluate_expiry_action(
    last_used_ms: i64,
    now_ms: i64,
    context_tokens: u64,
    busy: bool,
    setting: CacheExpirySetting,
    already_acted_for_spell: bool,
) -> Option<ExpiryActionKind> {
    if setting == CacheExpirySetting::Off
        || busy
        || already_acted_for_spell
        || last_used_ms <= 0
        || context_tokens < LARGE_CONTEXT_TOKENS
    {
        return None;
    }
    let due_at = last_used_ms + CACHE_TTL_MS - COMPACT_BEFORE_MS;
    if now_ms < due_at {
        return None;
    }
    match setting {
        CacheExpirySetting::Handoff => Some(ExpiryActionKind::ClearWithHandoff),
        CacheExpirySetting::Compact => Some(ExpiryActionKind::Compact),
        CacheExpirySetting::Off => None,
    }
}

/// Human-readable cache countdown matching `cacheGuard.ts` `cacheLabel`.
pub fn cache_status_label(provider: &str, last_used_ms: i64, now_ms: i64) -> Option<String> {
    if last_used_ms <= 0 {
        return None;
    }
    let ttl = documented_cache_ttl_ms(provider).unwrap_or(CACHE_TTL_MS);
    let expires_at = last_used_ms + ttl;
    if now_ms >= expires_at {
        return Some("Cache cold".into());
    }
    let mins = ((expires_at - now_ms + 59_999) / 60_000).max(1);
    Some(format!("Cache warm · {mins} min left"))
}

/// Exact `memoryHandoff.ts` handoff prompt sent to the outgoing agent before clearing context.
pub fn memory_handoff_prompt(cwd: &str, occasion: &str) -> String {
    let leaf = cwd
        .trim()
        .trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .find(|s| !s.is_empty())
        .unwrap_or("project");
    format!(
        "This conversation is about to be {occasion}. Write the handoff your next conversation will start from. Do not call tools or edit files.\n\
Start your reply with exactly this line verbatim:\n\
[handoff project={leaf}]\n\n\
Cover: WHERE THE WORK STANDS, DONE AND VERIFIED, NOT VERIFIED, STILL OPEN, FILES TOUCHED, and TOPICS (`Topic: <subject>` lines)."
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn triggers_handoff_or_compact_five_minutes_before_hour_on_large_context() {
        let t0 = 1_000_000;
        assert!(is_compact_command("  /compact "));
        assert!(!is_compact_command("please /compact later"));
        assert_eq!(documented_cache_ttl_ms("claude"), Some(5 * 60_000));
        assert_eq!(documented_cache_ttl_ms("antigravity"), None);

        // Small context stays untouched
        assert_eq!(
            evaluate_expiry_action(t0, t0 + CACHE_TTL_MS, 20_000, false, CacheExpirySetting::Handoff, false),
            None
        );
        // Before 55m mark stays untouched
        assert_eq!(
            evaluate_expiry_action(t0, t0 + 50 * 60_000, 80_000, false, CacheExpirySetting::Handoff, false),
            None
        );
        // At 55m mark triggers handoff+clear or compact once per spell
        assert_eq!(
            evaluate_expiry_action(t0, t0 + 55 * 60_000, 80_000, false, CacheExpirySetting::Handoff, false),
            Some(ExpiryActionKind::ClearWithHandoff)
        );
        assert_eq!(
            evaluate_expiry_action(t0, t0 + 55 * 60_000, 80_000, false, CacheExpirySetting::Compact, false),
            Some(ExpiryActionKind::Compact)
        );
        assert_eq!(
            evaluate_expiry_action(t0, t0 + 55 * 60_000, 80_000, false, CacheExpirySetting::Handoff, true),
            None
        );
        assert!(memory_handoff_prompt("D:/Projects/watchman", "cleared").contains("[handoff project=watchman]"));
    }
}
