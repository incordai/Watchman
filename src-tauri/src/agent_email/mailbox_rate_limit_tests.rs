// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use super::*;

#[test]
fn reads_the_services_policy_header() {
    assert_eq!(
        parse_rate_limit_policy("10; w=60"),
        Some(RateLimitPolicy {
            quota: 10,
            window_ms: 60_000
        })
    );
    assert_eq!(
        parse_rate_limit_policy("1; w=60"),
        Some(RateLimitPolicy {
            quota: 1,
            window_ms: 60_000
        })
    );
    assert_eq!(
        parse_rate_limit_policy("100;w=1"),
        Some(RateLimitPolicy {
            quota: 100,
            window_ms: 1_000
        })
    );
}

#[test]
fn ignores_a_policy_header_it_cannot_read() {
    for bad in [
        "",
        "ten; w=60",
        "10",
        "10; w=0",
        "0; w=60",
        "10; x=60",
        "10; w=soon",
    ] {
        assert_eq!(parse_rate_limit_policy(bad), None, "{bad:?}");
    }
}

#[test]
fn lets_the_first_call_go_at_once() {
    assert_eq!(MailboxRateLimit::default().wait_for(0), 0);
}

#[test]
fn keeps_a_gap_between_two_calls_so_there_is_no_burst() {
    let mut limit = MailboxRateLimit::default();
    limit.called(1_000);
    assert_eq!(limit.wait_for(1_000), MIN_GAP_MS);
    assert_eq!(limit.wait_for(1_000 + MIN_GAP_MS - 200), 200);
    assert_eq!(limit.wait_for(1_000 + MIN_GAP_MS), 0);
}

#[test]
fn waits_for_the_window_to_have_room_once_its_allowance_is_spent() {
    let mut limit = MailboxRateLimit::default();
    // DEFAULT_QUOTA calls, each a gap apart, all inside one window.
    for n in 0..u64::from(DEFAULT_QUOTA) {
        limit.called(n * MIN_GAP_MS);
    }
    let last = (u64::from(DEFAULT_QUOTA) - 1) * MIN_GAP_MS;
    let now = last + MIN_GAP_MS;
    // The oldest call (at 0) leaves the window at DEFAULT_WINDOW_MS.
    assert_eq!(limit.wait_for(now), DEFAULT_WINDOW_MS - now);
    assert_eq!(limit.wait_for(DEFAULT_WINDOW_MS), 0);
}

#[test]
fn never_sends_more_than_the_allowance_in_any_window_when_it_obeys_its_own_waits() {
    let mut limit = MailboxRateLimit::default();
    let mut now = 0;
    let mut times = Vec::new();
    for _ in 0..40 {
        now += limit.wait_for(now);
        limit.called(now);
        times.push(now);
    }
    for (i, start) in times.iter().enumerate() {
        let in_window = times[i..]
            .iter()
            .filter(|t| **t - start < DEFAULT_WINDOW_MS)
            .count();
        assert!(
            in_window <= DEFAULT_QUOTA as usize,
            "{in_window} calls within a window from {start}"
        );
    }
}

#[test]
fn adopts_the_quota_the_service_states_less_one_spare() {
    let mut limit = MailboxRateLimit::default();
    limit.learned(RateLimitPolicy {
        quota: 30,
        window_ms: 60_000,
    });
    for n in 0..29u64 {
        limit.called(n * MIN_GAP_MS);
    }
    assert!(
        limit.wait_for(29 * MIN_GAP_MS) > MIN_GAP_MS,
        "29 calls spend a quota of 30 less the spare"
    );
}

/// The real service sent `1; w=60` on answered calls (2026-11-22, `/domains` and `/accounts`) while answering about ten a minute:
/// believing it paced creating an inbox at 60 s a call. The header may raise the allowance, never lower it.
#[test]
fn a_policy_header_never_lowers_the_allowance_it_started_with() {
    for stated in [
        RateLimitPolicy {
            quota: 1,
            window_ms: 60_000,
        },
        RateLimitPolicy {
            quota: 10,
            window_ms: 60_000,
        },
        RateLimitPolicy {
            quota: 100,
            window_ms: 1_000,
        },
    ] {
        let mut limit = MailboxRateLimit::default();
        limit.learned(stated);
        let mut now = 0;
        for _ in 0..DEFAULT_QUOTA {
            now += limit.wait_for(now);
            limit.called(now);
        }
        assert_eq!(
            now,
            u64::from(DEFAULT_QUOTA - 1) * MIN_GAP_MS,
            "{stated:?}: only the gap held back the first {DEFAULT_QUOTA} calls"
        );
    }
}

#[test]
fn waits_longer_after_each_refusal_in_a_row_up_to_a_cap_then_gives_up() {
    let mut limit = MailboxRateLimit::default();
    assert_eq!(limit.refused(0), Some(REFUSAL_WAIT_FIRST_MS));
    assert_eq!(limit.refused(10_000), Some(REFUSAL_WAIT_FIRST_MS * 2));
    assert_eq!(
        limit.refused(30_000),
        Some((REFUSAL_WAIT_FIRST_MS * 4).min(REFUSAL_WAIT_MAX_MS))
    );
    assert_eq!(
        limit.refused(70_000),
        None,
        "{REFUSALS_MAX} in a row ends the call"
    );
}

#[test]
fn holds_every_call_until_the_refusal_wait_has_passed() {
    let mut limit = MailboxRateLimit::default();
    let wait = limit.refused(5_000).expect("a first refusal is waited out");
    assert_eq!(limit.wait_for(5_000), wait);
    assert_eq!(limit.wait_for(5_000 + wait), 0);
}

#[test]
fn an_answered_call_ends_the_run_of_refusals() {
    let mut limit = MailboxRateLimit::default();
    limit.refused(0);
    limit.refused(7_000);
    limit.answered();
    assert_eq!(limit.refused(20_000), Some(REFUSAL_WAIT_FIRST_MS));
}

#[test]
fn looks_at_a_mailbox_no_more_often_than_every_few_seconds_and_less_often_as_it_waits() {
    assert_eq!(poll_pause(0), POLL_FIRST_MS);
    assert!(poll_pause(1) > poll_pause(0));
    assert_eq!(poll_pause(50), POLL_MAX_MS);
    const { assert!(POLL_FIRST_MS >= 3_000, "no tight polling") };
}
