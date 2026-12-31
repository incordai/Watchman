//! Composer auxiliary popovers extracted from `pickers.rs` (`ComposerPlusMenu` and `AccessPicker`).
//! Topic: workspace composer menus

#![forbid(unsafe_code)]

use rune::{El, col};
use rune_kit::{Kit, Placement};
use watchman_icons as ic;
use watchman_kit::{dropdown_trigger, glass_popover, icon_button, menu_header, menu_item};
use watchman_theme::WatchmanTheme;

use super::composer::mode_icon;
use crate::state::{MessageMode, ProxyLevel, SessionPopover, WatchmanState};

/// Topic: workspace composer menus
/// Renders the composer `+` popover for toggling Plan, Operator, Orchestrator, Draft, Research, and Whiteboard modes.
pub(super) fn plus_menu_popover(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let mut body = col()
        .w_full()
        .padding(5.0)
        .gap(1.0)
        .child(menu_header(t, "ADD TO MESSAGE"));

    let stage_rows = s.is_orchestration_active();
    for mode in MessageMode::ALL {
        let active = if mode == MessageMode::Orchestrator {
            stage_rows && s.orchestration_stage.is_none()
        } else {
            s.has_mode(mode)
        };
        let subtitle: &str = if stage_rows {
            match mode {
                MessageMode::Plan => watchman_engine::OrchStageJob::Planning.description(),
                MessageMode::Draft => watchman_engine::OrchStageJob::Drafting.description(),
                MessageMode::Research => watchman_engine::OrchStageJob::Research.description(),
                _ => mode.subtitle(),
            }
        } else {
            mode.subtitle()
        };
        body = body.child(menu_item(
            t,
            format!("plus-mode-{:?}", mode),
            mode.label(),
            Some(subtitle),
            Some(mode_icon(mode)),
            active,
            active,
            None,
            move |s: &mut WatchmanState| {
                s.toggle_mode(mode);
                s.close_popovers();
            },
        ));
    }

    glass_popover(
        "comp-plus-pop",
        t,
        kit,
        overlays,
        s.active_popover == Some(SessionPopover::Plus),
        Placement::TopStart,
        290.0,
        icon_button(
            t,
            "comp-plus",
            &ic::PLUS,
            "Add mode to message (Plan, Operator, Orchestrator, Draft, Research, Whiteboard)",
            26.0,
            s.active_popover == Some(SessionPopover::Plus) || !s.active_modes.is_empty(),
            false,
            |s: &mut WatchmanState| s.toggle_popover(SessionPopover::Plus),
        ),
        body,
        |s: &mut WatchmanState| s.close_popovers(),
    )
}

/// Topic: workspace composer menus
/// Exact Watchman `AccessPicker.tsx` / `proxy.ts` unified 0..=3 Proxy Authority popover,
/// synced LIVE with `inmem /v1/owner/proxy/authority`!
pub(super) fn proxy_picker_popover_compact(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    icon_only: bool,
) -> El {
    let tip = format!(
        "Proxy: {} — Proxy authority level (synced live with inmem)",
        s.proxy_level.short_label()
    );
    let trigger = dropdown_trigger(
        t,
        "comp-proxy",
        if icon_only { "" } else { s.proxy_level.short_label() },
        Some(&ic::SHIELD),
        s.proxy_level != ProxyLevel::AskMe,
        s.active_popover == Some(SessionPopover::Proxy),
        Some(tip.as_str()),
        |s: &mut WatchmanState| s.toggle_popover(SessionPopover::Proxy),
    );

    let mut body = col()
        .w_full()
        .padding(5.0)
        .gap(1.0)
        .child(menu_header(t, "PROXY AUTHORITY"));

    for level in ProxyLevel::ALL {
        let active = s.proxy_level == level;
        body = body.child(menu_item(
            t,
            format!("proxy-lv-{}", level.as_u8()),
            level.title(),
            Some(level.subtitle()),
            Some(&ic::SHIELD),
            active,
            level != ProxyLevel::AskMe && active,
            Some(match level.as_u8() {
                0 => "L0",
                1 => "L1",
                2 => "L2",
                _ => "L3",
            }),
            move |s: &mut WatchmanState| s.set_proxy_level(level),
        ));
    }

    glass_popover(
        "comp-proxy-pop",
        t,
        kit,
        overlays,
        s.active_popover == Some(SessionPopover::Proxy),
        Placement::TopEnd,
        320.0,
        trigger,
        body,
        |s: &mut WatchmanState| s.close_popovers(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Topic: tests
    /// Verifies extracted composer `+` mode and proxy authority popovers render cleanly when open.
    #[test]
    fn renders_extracted_plus_and_proxy_popovers() {
        let mut s = WatchmanState::default();
        let t = WatchmanTheme::resolve(watchman_theme::AppearanceParams::default());
        let kit = Kit::neutral(true);
        let mut overlays = Vec::new();
        s.active_popover = Some(SessionPopover::Plus);
        let _plus = plus_menu_popover(&s, &t, &kit, &mut overlays);
        s.active_popover = Some(SessionPopover::Proxy);
        let _proxy = proxy_picker_popover_compact(&s, &t, &kit, &mut overlays, false);
        assert_eq!(overlays.len(), 2);
    }
}
