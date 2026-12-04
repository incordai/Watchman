// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Raises how many files Watchman may hold open, on macOS and Linux.
//!
//! macOS starts an app with a soft limit of 256 (launchd's default), and many
//! Linux sessions with 1024. Terminals, agents and their pipes, the SQLite
//! stores and up to 32 WebSocket connections share that, and running out
//! fails whatever opens next (`os error 24`). Only the soft limit is raised,
//! never past the hard limit, so this needs no privilege.

#[cfg(unix)]
use libc::rlim_t;

/// Room for all of the above with margin; also macOS's `OPEN_MAX`, the most
/// `setrlimit` accepts there.
#[cfg(unix)]
const WANT: rlim_t = 10_240;

/// The soft limit to ask for, given the current soft and hard limits.
#[cfg(unix)]
fn target(soft: rlim_t, hard: rlim_t) -> rlim_t {
    if soft >= WANT {
        soft
    } else {
        WANT.min(hard).max(soft)
    }
}

/// Raises the soft limit if it is below `WANT`. Returns it before and after.
#[cfg(unix)]
pub fn raise() -> Result<(rlim_t, rlim_t), String> {
    let mut limit = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    // SAFETY: getrlimit writes one rlimit, which `limit` is.
    if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) } != 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    let before = limit.rlim_cur;
    let after = target(before, limit.rlim_max);
    if after == before {
        return Ok((before, before));
    }
    limit.rlim_cur = after;
    // SAFETY: setrlimit reads one rlimit, which `limit` is.
    if unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &limit) } != 0 {
        return Err(format!(
            "couldn't raise it from {before} to {after}: {}",
            std::io::Error::last_os_error()
        ));
    }
    Ok((before, after))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn asks_for_enough_and_never_past_the_hard_limit_or_lower() {
        assert_eq!(target(256, rlim_t::MAX), WANT, "macOS: hard is unlimited");
        assert_eq!(target(1024, 524_288), WANT);
        assert_eq!(target(256, 4096), 4096, "capped by the hard limit");
        assert_eq!(target(65_536, 1_048_576), 65_536, "already enough");
        assert_eq!(target(300, 200), 300, "never lowered");
    }

    #[test]
    fn raises_this_process_to_what_it_asked_for() {
        let (_, after) = raise().unwrap();
        let mut limit = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        assert_eq!(
            unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) },
            0
        );
        assert_eq!(limit.rlim_cur, after);
        assert!(after >= WANT.min(limit.rlim_max));
    }
}
