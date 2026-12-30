//! Watchman Unified UMA Assistant Chat (`ChatView.tsx` + `ChatPage.tsx` + `AssistantModeBar.tsx`
//! + `AssistantActivityCards.tsx` + `RadarChartBox.tsx` + `WeatherBox.tsx` + `NewsBox.tsx`
//! + `DocsBox.tsx` + `GreetingDotArt.tsx` + `ComputerUseConfirmBanner.tsx`).
//!
//! Single unified chronological conversation stream (zero manual mode tabs) with docked daily
//! stream filters right at the composer, Chat-isolated model picker, slide-up Alerts/Controls/Growth
//! drawers, 4-slot daily briefings, market/weather/news/docs cards, actionable drafts/undo receipts,
//! and inline Computer Use execution with safety gate.

#![forbid(unsafe_code)]

mod cards;
mod composer;
pub mod dot_field;
mod drawers;
pub mod profile_card;
pub mod sidebar;
mod thread;
mod visuals;
mod visuals_news;
mod visuals_radar;
mod visuals_weather;

use rune::{El, el};
use rune_kit::Kit;
use watchman_theme::WatchmanTheme;

use crate::state::{ChatSidePane, WatchmanState};

/// Renders the main Chat workspace pane switching cleanly between Chat, Browser, Notes, and Terminal.
/// Topic: layout containment
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    // Full-height Chat sidebar now sits in the exact same shell left-sidebar slot as WorkspaceSidebar
    // (`shell/mod.rs`), so this main pane cleanly switches between Chat, Browser, Notes, and Terminal tabs!
    match &s.uma.side_pane {
        ChatSidePane::Browser(btab_id) => el()
            .key("page-chat-browser-tab")
            .grow(1.0)
            .min_w(0.0)
            .min_h(0.0)
            .clip_x()
            .w_full()
            .h_full()
            .child(crate::pages::browser::browser_tab_view(
                s, btab_id, t, kit, overlays,
            )),
        // Constrain Notes, Terminal, and Chat panes on X so wide content never clips past the right edge.
        ChatSidePane::Notes => el()
            .key("page-chat-notes-tab")
            .grow(1.0)
            .min_w(0.0)
            .min_h(0.0)
            .clip_x()
            .w_full()
            .h_full()
            .child(crate::pages::notes::editor_only_view(s, t, kit)),
        ChatSidePane::Terminal(term_id) => el()
            .key("page-chat-terminal-tab")
            .grow(1.0)
            .min_w(0.0)
            .min_h(0.0)
            .clip_x()
            .w_full()
            .h_full()
            .child(crate::pages::workspace::terminal::terminal_view(
                s, term_id, t, kit, true,
            )),
        ChatSidePane::None => el()
            .key("page-chat")
            .grow(1.0)
            .min_w(0.0)
            .min_h(0.0)
            .clip_x()
            .w_full()
            .h_full()
            .child(thread::view(s, t, kit, overlays)),
    }
}

#[cfg(test)]
mod tests {
    /// Verifies the Chat page stays horizontally bounded inside an 820px viewport.
    /// Topic: tests
    #[test]
    fn chat_page_stays_within_narrow_viewport() {
        let s = crate::state::WatchmanState { page: crate::state::Page::Chat, ..Default::default() };
        let mut rt = rune::Runtime::new(s, crate::shell::view, (820.0, 600.0), rune::Env::new(true, 1.0));
        rt.frame(0.0);
        let (x, _) = rt.find("page-chat").expect("chat pane laid out");
        assert!(x > 0.0 && x < 820.0, "chat pane overflowed right: {x}");
    }
}
