// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Which `claude` Watchman uses when several are installed.

use super::{parse_claude_version, pick_newest_claude};
use std::path::PathBuf;

/// The version is read from the CLI's own words.
/// FAILS if a version cannot be read from `2.1.318 (Claude Code)`.
#[test]
fn a_version_is_read_from_the_clis_words() {
    assert_eq!(
        parse_claude_version("2.1.318 (Claude Code)\n"),
        Some([2, 1, 318])
    );
    assert_eq!(
        parse_claude_version("2.1.88 (Claude Code)"),
        Some([2, 1, 88])
    );
    assert_eq!(parse_claude_version("claude 3.0 build"), Some([3, 0, 0]));
    assert_eq!(parse_claude_version("not a version"), None);
}

/// An old install must not shadow a newer one: the npm `claude` 2.1.88 in `/usr/local/bin`
/// beat the native 2.1.318 in `~/.local/bin` because it came first, and 2.1.88 has no
/// `plugin configure`. The highest version wins, whatever the order; equals keep the
/// earlier; an install whose version could not be read only wins when none could be.
/// FAILS if the first listed wins, or the highest does not.
#[test]
fn the_highest_version_wins_whatever_the_order() {
    let old = PathBuf::from("/usr/local/bin/claude");
    let new = PathBuf::from("/Users/x/.local/bin/claude");
    let other = PathBuf::from("/opt/homebrew/bin/claude");
    assert_eq!(
        pick_newest_claude(&[
            (old.clone(), Some([2, 1, 88])),
            (new.clone(), Some([2, 1, 318]))
        ]),
        Some(new.clone())
    );
    assert_eq!(
        pick_newest_claude(&[
            (new.clone(), Some([2, 1, 318])),
            (old.clone(), Some([2, 1, 88]))
        ]),
        Some(new.clone())
    );
    assert_eq!(
        pick_newest_claude(&[
            (old.clone(), Some([2, 1, 100])),
            (new.clone(), Some([2, 2, 0]))
        ]),
        Some(new.clone()),
        "minor beats patch"
    );
    assert_eq!(
        pick_newest_claude(&[
            (old.clone(), Some([2, 1, 88])),
            (other.clone(), Some([2, 1, 88]))
        ]),
        Some(old.clone()),
        "equals keep the earlier"
    );
    assert_eq!(
        pick_newest_claude(&[(old.clone(), None), (new.clone(), Some([2, 1, 318]))]),
        Some(new.clone()),
        "a readable version beats an unreadable one"
    );
    assert_eq!(
        pick_newest_claude(&[(old.clone(), None), (new.clone(), None)]),
        Some(old.clone()),
        "none readable: the first"
    );
    assert_eq!(pick_newest_claude(&[]), None);
}
