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

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    row()
        .key("page-design")
        .grow(1.0)
        .min_w(0.0)
        .min_h(0.0)
        .clip_x()
        .w_full()
        .child(studio::sidebar_view(s, t, kit))
        .child(glass_vdivider(t))
        .child(studio::main_view(s, t, kit, overlays))
}
