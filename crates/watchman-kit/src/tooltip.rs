//! Single canonical Watchman tooltip primitive (`info_tooltip` & `help_tooltip`).
//! Uses bare `glass_icon` glyphs (zero surrounding button box) with native `.help(...)`.

#![forbid(unsafe_code)]

use rune::{El, el};
use watchman_icons as ic;
use watchman_theme::{WatchmanTheme, dim};

use crate::button::glass_icon;

/// Exact Watchman `InfoTooltip`: compact `(i)` glyph that reveals explanation text on hover.
pub fn info_tooltip(t: &WatchmanTheme, tip: impl Into<String>) -> El {
    let text = tip.into();
    el().size(18.0, 18.0)
        .center()
        .radius(dim::RADIUS_CHIP)
        .continuous_corners()
        .hover(t.selection_subtle)
        .help(text)
        .child(glass_icon(t, &ic::INFO, 12.5, t.content_faint))
}

/// Question-mark help tooltip icon (used for shortcuts, voice help, and mode guidance).
pub fn help_tooltip(t: &WatchmanTheme, tip: impl Into<String>) -> El {
    let text = tip.into();
    el().size(20.0, 20.0)
        .center()
        .radius(dim::RADIUS_CHIP)
        .continuous_corners()
        .hover(t.selection_subtle)
        .help(text)
        .child(glass_icon(t, &ic::HELP_CIRCLE, 13.5, t.content_muted))
}
