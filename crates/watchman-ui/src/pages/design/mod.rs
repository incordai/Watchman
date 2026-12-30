//! Watchman Design Studio (`DesignView.tsx` + `DesignSidebar.tsx` + `DesignStage.tsx`
//! + `DesignComingSoon.tsx` + `DesignComposerBar.tsx`) + Pure-Rust GPU Whiteboard.
//!
//! Matches old Watchman's 2-pane studio architecture (`Image / Video / Other` sidebar tabs +
//! 10 studio modes + live Whiteboard + centered stage + unified bottom studio composer)
//! with the animated falling-words "Coming Soon" preview displayed whenever an action button is clicked.

#![forbid(unsafe_code)]

mod studio;
mod whiteboard;

use rune::{El, row};
use rune_kit::Kit;
use watchman_kit::glass_vdivider;
use watchman_theme::WatchmanTheme;

use crate::state::WatchmanState;

/// Renders the Design Studio split page with a horizontally clipped right workspace slot.
/// Topic: layout containment
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    // Wrap the right studio pane in a zero-basis `clip_x` slot so wide canvas/cards stay bounded.
    row()
        .key("page-design")
        .grow(1.0)
        .min_w(0.0)
        .min_h(0.0)
        .clip_x()
        .w_full()
        .child(studio::sidebar_view(s, t, kit))
        .child(glass_vdivider(t))
        .child(
            rune::el()
                .w(0.0)
                .grow(1.0)
                .min_w(0.0)
                .min_h(0.0)
                .clip_x()
                .h_full()
                .child(studio::main_view(s, t, kit, overlays)),
        )
}

#[cfg(test)]
mod tests {
    /// Verifies the Design split page stays bounded inside an 820px viewport.
    /// Topic: tests
    #[test]
    fn design_page_stays_within_narrow_viewport() {
        let s = crate::state::WatchmanState { page: crate::state::Page::Design, ..Default::default() };
        let mut rt = rune::Runtime::new(s, crate::shell::view, (820.0, 600.0), rune::Env::new(true, 1.0));
        rt.frame(0.0);
        let (x, _) = rt.find("page-design").expect("design page laid out");
        assert!(x > 0.0 && x < 820.0, "design pane overflowed right: {x}");
    }
}
