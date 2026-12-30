//! Companion overlays for `terminal.rs`: Find-in-terminal search bar and right-click context menu.

#![forbid(unsafe_code)]

use rune::{El, Key, col, el, row, text};
use rune_kit::Kit;
use watchman_icons as ic;
use watchman_kit::{glass_divider, glass_icon, glass_input, icon_button, with_glass_surface_edge};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::{TerminalContextMenu, WatchmanState};

/// Compact anchored find-in-terminal bar pinned top-right of the focused terminal pane.
pub fn search_bar(s: &WatchmanState, term_id: &str, t: &WatchmanTheme, kit: &Kit) -> El {
    let total = s.term.search_matches.len();
    let count_label = if s.term.search_query.text.trim().is_empty() {
        String::new()
    } else if total == 0 {
        "No matches".into()
    } else {
        format!("{} / {total}", s.term.search_index + 1)
    };
    let tid_input = term_id.to_string();

    let bar = row()
        .key(format!("term-search-bar-{term_id}"))
        .h(32.0)
        .px(6.0)
        .gap(4.0)
        .center_y()
        .child(
            el().w(180.0).child(
                glass_input(
                    t,
                    kit,
                    "term-search-input",
                    &s.term.search_query,
                    "Find in terminal…",
                    Some(&ic::SEARCH),
                    |s: &mut WatchmanState| &mut s.term.search_query,
                )
                .on_key_preview(move |s: &mut WatchmanState, ev, _| match &ev.key {
                    Key::Enter => {
                        let _ = &tid_input;
                        if ev.mods.shift {
                            s.terminal_search_prev();
                        } else {
                            s.terminal_search_next();
                        }
                        true
                    }
                    Key::Escape => {
                        s.close_terminal_search();
                        true
                    }
                    _ => false,
                }),
            ),
        )
        .children((!count_label.is_empty()).then(|| {
            text(count_label)
                .font(typo::badge())
                .color(if total == 0 { t.danger } else { t.content_muted })
        }))
        .child(icon_button(
            t,
            "term-search-prev",
            &ic::CHEVRON_UP,
            "Previous match (Shift+Enter)",
            22.0,
            false,
            false,
            |s: &mut WatchmanState| s.terminal_search_prev(),
        ))
        .child(icon_button(
            t,
            "term-search-next",
            &ic::CHEVRON_DOWN,
            "Next match (Enter)",
            22.0,
            false,
            false,
            |s: &mut WatchmanState| s.terminal_search_next(),
        ))
        .child(icon_button(
            t,
            "term-search-close",
            &ic::CLOSE,
            "Close search (Esc)",
            22.0,
            false,
            false,
            |s: &mut WatchmanState| s.close_terminal_search(),
        ));

    el().pin(Some(8.0), Some(10.0), None, None)
        .child(with_glass_surface_edge(bar, t, 8.0, true))
}

/// Right-click glass context menu for dock terminal tabs and the terminal canvas.
pub fn context_menu_overlay(s: &WatchmanState, t: &WatchmanTheme) -> Option<El> {
    let menu = s.term.context_menu.clone()?;
    let (x, y, items) = match menu {
        TerminalContextMenu::Tab { term_id, x, y } => {
            let tid_beside = term_id.clone();
            let tid_top = term_id.clone();
            let tid_close = term_id.clone();
            let tid_others = term_id;
            let body = col()
                .w_full()
                .gap(2.0)
                .child(menu_row(
                    t,
                    "term-ctx-beside",
                    &ic::PANEL_RIGHT,
                    "Open Beside Session",
                    true,
                    move |s, _| {
                        s.term.context_menu = None;
                        s.open_terminal_beside_session(&tid_beside);
                    },
                ))
                .child(menu_row(
                    t,
                    "term-ctx-topbar",
                    &ic::APP_WINDOW,
                    "Open in Top Bar Tab",
                    true,
                    move |s, _| {
                        s.term.context_menu = None;
                        s.promote_terminal_to_top_bar(&tid_top);
                    },
                ))
                .child(el().w_full().py(3.0).child(glass_divider(t)))
                .child(menu_row(
                    t,
                    "term-ctx-close",
                    &ic::CLOSE,
                    "Close",
                    true,
                    move |s, _| {
                        s.term.context_menu = None;
                        s.close_terminal_tab(&tid_close);
                    },
                ))
                .child(menu_row(
                    t,
                    "term-ctx-close-others",
                    &ic::CLOSE,
                    "Close Others",
                    s.term.docked_count() > 1,
                    move |s, _| {
                        s.term.context_menu = None;
                        s.close_other_dock_terminals(&tid_others);
                    },
                ));
            (x, y, body)
        }
        TerminalContextMenu::Surface {
            term_id,
            x,
            y,
            has_selection,
        } => {
            let tid_copy = term_id.clone();
            let tid_copy_all = term_id.clone();
            let tid_paste = term_id.clone();
            let tid_all = term_id.clone();
            let tid_find = term_id.clone();
            let tid_clear = term_id;
            let body = col()
                .w_full()
                .gap(2.0)
                .child(menu_row(
                    t,
                    "term-ctx-copy",
                    &ic::hugeicons::COPY,
                    "Copy",
                    has_selection,
                    move |s, tx| {
                        s.term.context_menu = None;
                        if let Some(txt) = s
                            .term
                            .find(&tid_copy)
                            .and_then(|e| e.session.as_ref())
                            .and_then(|arc| arc.lock().ok())
                            .and_then(|g| g.selection_text())
                            && !txt.is_empty()
                        {
                            let _ = watchman_engine::copy_to_clipboard(&txt);
                            let len = txt.chars().count();
                            tx.copy(txt);
                            s.push_notice(
                                watchman_kit::NoticeKind::Success,
                                "Copied terminal selection",
                                Some(format!("{len} chars copied to clipboard.")),
                                Some("terminal"),
                            );
                        }
                    },
                ))
                .child(menu_row(
                    t,
                    "term-ctx-copy-visible",
                    &ic::hugeicons::COPY,
                    "Copy Visible Output",
                    true,
                    move |s, tx| {
                        s.term.context_menu = None;
                        if let Some(txt) = s
                            .term
                            .find(&tid_copy_all)
                            .and_then(|e| e.session.as_ref())
                            .and_then(|arc| arc.lock().ok())
                            .map(|g| g.visible_text())
                            && !txt.is_empty()
                        {
                            let _ = watchman_engine::copy_to_clipboard(&txt);
                            let len = txt.chars().count();
                            tx.copy(txt);
                            s.push_notice(
                                watchman_kit::NoticeKind::Success,
                                "Copied terminal output",
                                Some(format!("{len} chars copied to clipboard.")),
                                Some("terminal"),
                            );
                        }
                    },
                ))
                .child(menu_row(
                    t,
                    "term-ctx-paste",
                    &ic::FILE_TEXT,
                    "Paste",
                    true,
                    move |s, tx| {
                        s.term.context_menu = None;
                        let sess = s.term.find(&tid_paste).and_then(|e| e.session.clone());
                        if let Some(arc) = sess {
                            tx.read_clipboard(move |_: &mut WatchmanState, content, _| {
                                let txt = content.text();
                                let final_txt = if txt.is_empty() {
                                    watchman_engine::read_clipboard_text().unwrap_or_default()
                                } else {
                                    txt.to_string()
                                };
                                if !final_txt.is_empty()
                                    && let Ok(g) = arc.lock()
                                {
                                    g.write_paste(&final_txt);
                                }
                            });
                        }
                    },
                ))
                .child(menu_row(
                    t,
                    "term-ctx-select-all",
                    &ic::CHECK,
                    "Select All",
                    true,
                    move |s, _| {
                        s.term.context_menu = None;
                        if let Some(arc) = s.term.find(&tid_all).and_then(|e| e.session.as_ref())
                            && let Ok(g) = arc.lock()
                        {
                            g.select_all();
                        }
                    },
                ))
                .child(el().w_full().py(3.0).child(glass_divider(t)))
                .child(menu_row(
                    t,
                    "term-ctx-find",
                    &ic::SEARCH,
                    "Find…",
                    true,
                    move |s, _| {
                        s.term.context_menu = None;
                        s.open_terminal_search(&tid_find);
                    },
                ))
                .child(menu_row(
                    t,
                    "term-ctx-clear",
                    &ic::hugeicons::TRASH2,
                    "Clear",
                    true,
                    move |s, _| {
                        s.term.context_menu = None;
                        s.clear_terminal(&tid_clear);
                    },
                ));
            (x, y, body)
        }
    };

    // Render terminal context menu on a solid opaque popup surface with correct pin(left, top)
    // and viewport clamping so it never clips off window edges or becomes transparent.
    let menu_w = 196.0_f32;
    let est_h = 220.0_f32;
    let vw = watchman_theme::viewport_width().max(320.0);
    let vh = watchman_theme::viewport_height().max(240.0);
    let card = watchman_kit::context_menu_surface(t, "term-ctx-menu", menu_w, 6.0, items);

    let clamped_x = x.clamp(8.0, (vw - menu_w - 8.0).max(8.0));
    let clamped_y = y.clamp(40.0, (vh - est_h - 8.0).max(40.0));

    Some(
        el().key("term-ctx-backdrop")
            .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
            .on_press(|s: &mut WatchmanState| s.term.context_menu = None)
            .child(
                el().pin(Some(clamped_x), Some(clamped_y), None, None)
                    .child(card),
            ),
    )
}

fn menu_row(
    t: &WatchmanTheme,
    key: &'static str,
    glyph: &'static rune::Icon,
    label: &'static str,
    enabled: bool,
    on_press: impl Fn(&mut WatchmanState, &mut rune::Tx) + 'static,
) -> El {
    let mut r = row()
        .key(key)
        .role("menuitem")
        .w_full()
        .h(28.0)
        .px(8.0)
        .gap(8.0)
        .center_y()
        .radius(dim::RADIUS_CHIP)
        .child(glass_icon(
            t,
            glyph,
            13.0,
            if enabled { t.content_muted } else { t.content_faint },
        ))
        .child(
            text(label)
                .font(typo::small())
                .color(if enabled { t.content } else { t.content_faint }),
        );
    if enabled {
        r = r.hover(t.selection_subtle).on_press(on_press);
    }
    r
}
