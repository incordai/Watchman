//! Native GPU Terminal view (`rune::grid()`) and dockable `ProjectTerminalDock`
//! (1:1 port of `D:\Projects\watchman\src\features\terminal\ui\ProjectTerminalDock.tsx`).
//!
//! - Transparent background so Windows 11 Acrylic liquid glass shows right behind the shell.
//! - Real dirty-row cached `GridRow`s, caret, selection, copy/paste, wheel scrollback,
//!   SGR mouse forwarding, resize sash, dock sides (`Bottom`/`Top`/`Left`/`Right`),
//!   multi-tab strip (`+`, agent CLI launcher, `×`), promote to Top Bar, and open beside session.

#![forbid(unsafe_code)]

use rune::{Color, El, ImePurpose, Phase, ScrollSpec, col, el, grid, row, text};
use rune_kit::{Kit, Placement};
use watchman_icons as ic;
use watchman_kit::{
    badge, branched_tree_section, glass_divider, glass_icon, glass_popover, glass_vdivider,
    icon_button, single_line_label, with_glass_pressed_edge,
};
use watchman_term::{
    TermMode, TerminalPalette, encode_mouse_sgr, is_paste_shortcut, is_select_all_shortcut,
    is_smart_copy_shortcut,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::{
    DockTermTabDrag, TerminalContextMenu, TerminalDockSide, TerminalTabEntry, WatchmanState,
};

use super::terminal_overlay;

pub fn palette_for(t: &WatchmanTheme) -> TerminalPalette {
    let sel_bg = t.accent.alpha(if t.dark { 0.34 } else { 0.24 });
    if t.dark {
        TerminalPalette::dark(t.content, t.accent, sel_bg)
    } else {
        TerminalPalette::light(t.content, t.accent, sel_bg)
    }
}

/// Reusable GPU terminal canvas for the dock, a standalone Top-Bar tab, or a split pane.
pub fn terminal_view(
    s: &WatchmanState,
    term_id: &str,
    t: &WatchmanTheme,
    kit: &Kit,
    show_header: bool,
) -> El {
    let Some(entry) = s.term.find(term_id) else {
        return el()
            .key(format!("term-missing-{term_id}"))
            .grow(1.0)
            .min_h(0.0)
            .center()
            .child(
                text("Terminal session closed.")
                    .font(typo::small())
                    .color(t.content_faint),
            );
    };

    let header = show_header.then(|| {
        let tid_copy = term_id.to_string();
        let tid_search = term_id.to_string();
        let tid_dock = term_id.to_string();
        let tid_close = term_id.to_string();
        col()
            .w_full()
            .child(
                row()
                    .key(format!("term-hdr-{term_id}"))
                    .w_full()
                    .h(32.0)
                    .px(8.0)
                    .center_y()
                    .justify_between()
                    .fill(t.sidebar_bg)
                    .child(
                        row()
                            .center_y()
                            .gap(6.0)
                            .child(glass_icon(t, &ic::TERMINAL, 13.0, t.content_muted))
                            .child(
                                text(entry.title.clone())
                                    .font(typo::small())
                                    .color(t.content)
                                    .truncate(),
                            )
                            .children((!entry.running).then(|| {
                                text(match entry.exit_code {
                                    Some(code) => format!("exited ({code})"),
                                    None => "stopped".into(),
                                })
                                .font(typo::badge())
                                .color(t.content_faint)
                            })),
                    )
                    .child(
                        row()
                            .center_y()
                            .gap(2.0)
                            .child(icon_button(
                                t,
                                format!("term-copy-btn-{term_id}"),
                                &ic::hugeicons::COPY,
                                "Copy Selection (or Visible Output) · Ctrl+C",
                                22.0,
                                false,
                                false,
                                move |s: &mut WatchmanState| {
                                    s.copy_terminal_text(&tid_copy);
                                },
                            ))
                            .child(icon_button(
                                t,
                                format!("term-search-btn-{term_id}"),
                                &ic::SEARCH,
                                "Find in Terminal (Ctrl+Shift+F)",
                                22.0,
                                s.term.search_open && s.term.search_term_id.as_deref() == Some(term_id),
                                false,
                                move |s: &mut WatchmanState| s.open_terminal_search(&tid_search),
                            ))
                            .child(icon_button(
                                t,
                                format!("term-redock-{term_id}"),
                                &ic::PANEL_BOTTOM,
                                "Move back to Terminal Dock",
                                22.0,
                                false,
                                false,
                                move |s: &mut WatchmanState| s.redock_terminal(&tid_dock),
                            ))
                            .child(icon_button(
                                t,
                                format!("term-pane-close-{term_id}"),
                                &ic::CLOSE,
                                "Close Terminal",
                                22.0,
                                false,
                                false,
                                move |s: &mut WatchmanState| s.close_terminal_tab(&tid_close),
                            )),
                    ),
            )
            .child(glass_divider(t))
    });

    let body = terminal_grid_body(s, entry, t, kit);

    col()
        .key(format!("term-pane-{term_id}"))
        .grow(1.0)
        .min_w(0.0)
        .min_h(0.0)
        .w_full()
        .h_full()
        .children(header)
        .child(body)
}

fn terminal_grid_body(
    s: &WatchmanState,
    entry: &TerminalTabEntry,
    t: &WatchmanTheme,
    kit: &Kit,
) -> El {
    if let Some(ref err) = entry.error {
        return col()
            .key(format!("term-err-{}", entry.id))
            .grow(1.0)
            .min_h(0.0)
            .w_full()
            .padding(16.0)
            .gap(6.0)
            .child(
                text("Could not start terminal")
                    .font(typo::body_medium())
                    .color(t.danger),
            )
            .child(
                text(err.clone())
                    .font(typo::mono())
                    .color(t.content_muted)
                    .wrap(),
            );
    }

    let Some(ref sess_arc) = entry.session else {
        return col()
            .key(format!("term-idle-{}", entry.id))
            .grow(1.0)
            .min_h(0.0)
            .w_full()
            .padding(14.0)
            .child(
                text(format!("{} (no PTY attached)", entry.title))
                    .font(typo::mono())
                    .color(t.content_faint),
            );
    };

    let pal = palette_for(t);
    let cell_w = s.term.cell_w;
    let cell_h = s.term.cell_h;
    let font_size = s.term.font_size;
    let is_focused = s.term.focused && s.term.focus_id.as_deref() == Some(entry.id.as_str());

    let is_search_active = s.term.search_open && s.term.search_term_id.as_deref() == Some(entry.id.as_str());
    let rendered = {
        let guard = sess_arc.lock().unwrap_or_else(|e| e.into_inner());
        let hl = if is_search_active {
            guard.visible_highlights(&s.term.search_matches, s.term.search_index)
        } else {
            Vec::new()
        };
        guard.render_rows_with_highlights(font_size, cell_h, &pal, &hl)
    };

    let mut g = grid(rendered.cols, cell_w, cell_h, rendered.rows);
    if is_focused
        && let Some((cc, cr)) = rendered.caret
    {
        g = g.grid_caret(cc, cr).grid_caret_color(rendered.caret_color);
    }

    let tid_focus = entry.id.clone();
    let tid_layout = entry.id.clone();
    let tid_press = entry.id.clone();
    let tid_drag_focus = entry.id.clone();
    let tid_link = entry.id.clone();
    let tid_ctx = entry.id.clone();
    let tid_find_key = entry.id.clone();
    let sess_key = sess_arc.clone();
    let sess_paste = sess_arc.clone();
    let sess_wheel = sess_arc.clone();
    let sess_drag = sess_arc.clone();
    let sess_ctx = sess_arc.clone();
    let focus_key = format!("term-surface-{}", entry.id);
    let focus_key_press = focus_key.clone();
    let focus_key_drag = focus_key.clone();

    let mut surface = el()
        .key(focus_key)
        .role("group")
        .label(format!("Terminal {}", entry.title))
        .grow(1.0)
        .min_w(0.0)
        .min_h(0.0)
        .w_full()
        .px(8.0)
        .py(5.0)
        .clip_rounded(0.0)
        .focusable(true)
        .on_layout(move |s: &mut WatchmanState, rect| {
            s.resize_terminal_to_rect(&tid_layout, rect[2], rect[3]);
        })
        .on_press(move |s: &mut WatchmanState, tx: &mut rune::Tx| {
            s.term.focused = true;
            s.term.focus_id = Some(tid_press.clone());
            s.term.context_menu = None;
            tx.focus(focus_key_press.clone(), false);
            if let Some(copy) = s.term.pending_clipboard_copy.take() {
                tx.copy(copy);
            }
        })
        .on_secondary_press(move |s: &mut WatchmanState, press, _| {
            let has_selection = sess_ctx
                .lock()
                .ok()
                .and_then(|g| g.selection_text())
                .is_some_and(|t| !t.is_empty());
            s.term.close_popovers();
            s.term.context_menu = Some(TerminalContextMenu::Surface {
                term_id: tid_ctx.clone(),
                x: press.x,
                y: press.y,
                has_selection,
            });
        })
        .on_key(move |s: &mut WatchmanState, ev, tx| {
            s.term.focused = true;
            s.term.focus_id = Some(tid_focus.clone());

            let is_find = match &ev.key {
                rune::Key::Command('f') => {
                    ev.mods.shift
                        || !sess_key
                            .lock()
                            .ok()
                            .is_some_and(|g| g.term_mode().contains(TermMode::ALT_SCREEN))
                }
                rune::Key::Text(t) if t.eq_ignore_ascii_case("f") && ev.mods.ctrl && ev.mods.shift => {
                    true
                }
                _ => false,
            };
            if is_find {
                s.open_terminal_search(&tid_find_key);
                return true;
            }

            let has_sel = sess_key
                .lock()
                .ok()
                .is_some_and(|g| g.has_selection());
            if is_smart_copy_shortcut(ev, has_sel) {
                let text = sess_key.lock().ok().and_then(|g| g.selection_text());
                if let Some(txt) = text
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
                return true;
            }
            if is_select_all_shortcut(ev) {
                if let Ok(g) = sess_key.lock() {
                    g.select_all();
                }
                return true;
            }
            if is_paste_shortcut(ev) {
                let sess_for_cb = sess_key.clone();
                tx.read_clipboard(move |_: &mut WatchmanState, content, _| {
                    let txt = content.text();
                    let final_txt = if txt.is_empty() {
                        watchman_engine::read_clipboard_text().unwrap_or_default()
                    } else {
                        txt.to_string()
                    };
                    if !final_txt.is_empty()
                        && let Ok(g) = sess_for_cb.lock()
                    {
                        g.write_paste(&final_txt);
                    }
                });
                return true;
            }
            let handled = sess_key.lock().ok().is_some_and(|g| g.send_key(ev));
            if let Some(copy) = s.term.pending_clipboard_copy.take() {
                let _ = watchman_engine::copy_to_clipboard(&copy);
                tx.copy(copy);
            }
            handled
        })
        .on_paste(move |_: &mut WatchmanState, pasted, _| {
            if let Ok(g) = sess_paste.lock() {
                g.write_paste(pasted);
            }
        })
        .on_wheel(move |_: &mut WatchmanState, ev, _| {
            let lines = if ev.dy.abs() < 0.01 {
                0
            } else if ev.precise {
                (ev.dy / cell_h).round() as i32
            } else {
                ev.dy.signum() as i32 * 3
            };
            if lines != 0
                && let Ok(g) = sess_wheel.lock()
            {
                let mode = g.term_mode();
                if mode.contains(TermMode::MOUSE_MODE) && !ev.mods.shift {
                    let btn = if lines > 0 { 64 } else { 65 };
                    let col = ((ev.x - 8.0).max(0.0) / cell_w) as u16;
                    let row = ((ev.y - 5.0).max(0.0) / cell_h) as u16;
                    g.write_bytes(encode_mouse_sgr(btn, col, row, true, ev.mods));
                } else {
                    g.scroll_lines(lines);
                }
                true
            } else {
                false
            }
        })
        .on_drag(move |s: &mut WatchmanState, drag, tx| {
            let rel_x = (drag.x - 8.0).max(0.0);
            let rel_y = (drag.y - 5.0).max(0.0);
            let col = (rel_x / cell_w) as u16;
            let row = (rel_y / cell_h) as u16;
            let side_right = (rel_x % cell_w) >= (cell_w * 0.5);
            if drag.phase == Phase::Down {
                // Always focus the terminal on pointer-down (even when user drags >4pt, where
                // Rune suppresses on_press), so Ctrl+C immediately routes to this terminal!
                s.term.focused = true;
                s.term.focus_id = Some(tid_drag_focus.clone());
                s.term.context_menu = None;
                tx.focus(focus_key_drag.clone(), false);
            }
            if drag.phase == Phase::Down && (drag.press_mods.ctrl || drag.press_mods.cmd) {
                let maybe_link = sess_drag.lock().ok().and_then(|g| g.link_at(col, row));
                if let Some(link) = maybe_link {
                    s.open_terminal_link(&tid_link, link, tx);
                    return;
                }
            }
            if let Ok(g) = sess_drag.lock() {
                let mode = g.term_mode();
                let forward_mouse =
                    mode.contains(TermMode::MOUSE_MODE) && !drag.press_mods.shift;
                if forward_mouse {
                    match drag.phase {
                        Phase::Down => {
                            g.write_bytes(encode_mouse_sgr(0, col, row, true, drag.press_mods));
                        }
                        Phase::Move
                            if mode.contains(TermMode::MOUSE_DRAG)
                                || mode.contains(TermMode::MOUSE_MOTION) =>
                        {
                            g.write_bytes(encode_mouse_sgr(32, col, row, true, drag.press_mods));
                        }
                        Phase::Up => {
                            g.write_bytes(encode_mouse_sgr(0, col, row, false, drag.press_mods));
                        }
                        _ => {}
                    }
                    return;
                }
                match drag.phase {
                    Phase::Down => {
                        if drag.clicks >= 2 {
                            drag.data = 1.0;
                            g.start_selection_at(col, row, drag.clicks, side_right);
                        } else {
                            drag.data = 0.0;
                            g.clear_selection();
                            g.start_selection_at(col, row, 1, side_right);
                        }
                    }
                    Phase::Move => {
                        drag.data = 1.0;
                        g.update_selection_at(col, row, side_right);
                    }
                    Phase::Up => {
                        if drag.data < 0.5 && drag.clicks <= 1 {
                            // Plain single click with no drag travel: clear selection so cursor focus feels clean.
                            g.clear_selection();
                        } else {
                            g.update_selection_at(col, row, side_right);
                        }
                    }
                }
            }
        })
        .child(g);

    if is_focused {
        surface = surface.ime_cursor().ime_purpose(ImePurpose::Terminal);
    }

    if is_search_active {
        el().key(format!("term-wrap-{}", entry.id))
            .grow(1.0)
            .min_w(0.0)
            .min_h(0.0)
            .w_full()
            .child(surface)
            .child(terminal_overlay::search_bar(s, &entry.id, t, kit))
    } else {
        surface
    }
}

fn side_icon(side: TerminalDockSide) -> &'static rune::Icon {
    match side {
        TerminalDockSide::Top => &ic::PANEL_TOP,
        TerminalDockSide::Left => &ic::PANEL_LEFT,
        TerminalDockSide::Right => &ic::PANEL_RIGHT,
        TerminalDockSide::Bottom => &ic::PANEL_BOTTOM,
    }
}

fn hide_icon(side: TerminalDockSide) -> &'static rune::Icon {
    match side {
        TerminalDockSide::Top => &ic::CHEVRON_UP,
        TerminalDockSide::Left => &ic::CHEVRON_LEFT,
        TerminalDockSide::Right => &ic::CHEVRON_RIGHT,
        TerminalDockSide::Bottom => &ic::CHEVRON_DOWN,
    }
}

/// Full dockable `ProjectTerminalDock` matching Watchman's TS component.
pub fn project_terminal_dock(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let side = s.term.side;
    let vertical = side.is_vertical();
    let active_tab = s.term.active_dock_tab();
    let active_id = active_tab.map(|tab| tab.id.clone());
    let menu_placement = match side {
        TerminalDockSide::Bottom => Placement::TopEnd,
        _ => Placement::BottomEnd,
    };

    let sash_base = if vertical {
        el().w_full().h(5.0)
    } else {
        el().w(5.0).h_full()
    };
    let sash = sash_base
        .key("term-dock-sash")
        .role("separator")
        .label("Resize terminal")
        .hover(t.accent.alpha(0.24))
        .on_drag(move |s: &mut WatchmanState, drag, _| match drag.phase {
            Phase::Down => {
                drag.data = s.term.size;
            }
            Phase::Move => {
                let delta = if vertical { drag.dy } else { drag.dx };
                let signed = match s.term.side {
                    TerminalDockSide::Bottom | TerminalDockSide::Right => -delta,
                    TerminalDockSide::Top | TerminalDockSide::Left => delta,
                };
                s.term.size = s.term.side.clamp_size(drag.data + signed, 1360.0, 860.0);
            }
            _ => {}
        })
        .child(if vertical {
            glass_divider(t)
        } else {
            glass_vdivider(t)
        });

    let tab_strip_scroll = row()
        .key("term-dock-tabs")
        .grow(1.0)
        .min_w(0.0)
        .h_full()
        .center_y()
        .scroll_x()
        .scroll_x_wheel(true);

    // Inner non-scroll row prevents Rune's `scroll_x()` viewport from stretching a single tab chip
    // to 100% of the dock header width.
    let mut tab_strip = row()
        .key("term-dock-tabs-inner")
        .h_full()
        .gap(4.0)
        .center_y();

    for (idx, tab) in s.term.docked_tabs().enumerate() {
        let is_active = active_id.as_deref() == Some(tab.id.as_str());
        let id_sel = tab.id.clone();
        let id_close = tab.id.clone();
        let id_ctx = tab.id.clone();
        let id_drag_drop = tab.id.clone();
        let drag_payload = DockTermTabDrag {
            term_id: tab.id.clone(),
        };
        let fg = if is_active { t.content } else { t.content_muted };
        let item = row()
            .key(format!("term-tab-{idx}"))
            .role("tab")
            .label(tab.title.clone())
            .help("Drag to reorder · Right-click for actions")
            .checked(is_active)
            .h(24.0)
            .max_w(190.0)
            .pl(7.0)
            .pr(3.0)
            .gap(5.0)
            .center_y()
            .radius(dim::RADIUS_CHIP)
            .clip_rounded(dim::RADIUS_CHIP)
            .fill(if is_active {
                t.selection
            } else {
                Color::TRANSPARENT
            })
            .hover(if is_active {
                t.selection
            } else {
                t.selection_subtle
            })
            .on_press(move |s: &mut WatchmanState| s.select_terminal_tab(&id_sel))
            .on_secondary_press(move |s: &mut WatchmanState, press, _| {
                s.term.close_popovers();
                s.term.context_menu = Some(TerminalContextMenu::Tab {
                    term_id: id_ctx.clone(),
                    x: press.x,
                    y: press.y,
                });
            })
            .drag_payload(drag_payload)
            .drag_preview_label(tab.title.clone())
            .accepts_payload(|_: &WatchmanState, p| p.is::<DockTermTabDrag>())
            .on_payload_drop_as(move |s: &mut WatchmanState, drag: &DockTermTabDrag, _, _| {
                s.reorder_dock_terminal(&drag.term_id, &id_drag_drop);
            })
            .child(glass_icon(t, &ic::TERMINAL, 12.0, fg))
            .child(
                text(tab.title.clone())
                    .font(typo::small())
                    .color(fg)
                    .truncate(),
            )
            .child(
                el().key(format!("term-tab-close-{idx}"))
                    .role("button")
                    .label(format!("Close {}", tab.title))
                    .help("Close terminal")
                    .size(16.0, 16.0)
                    .center()
                    .radius(4.0)
                    .clip_rounded(4.0)
                    .hover(t.content.alpha(0.14))
                    .on_press(move |s: &mut WatchmanState| s.close_terminal_tab(&id_close))
                    .child(glass_icon(t, &ic::CLOSE, 10.0, t.content_muted)),
            );

        tab_strip = tab_strip.child(if is_active {
            with_glass_pressed_edge(item, t, dim::RADIUS_CHIP)
        } else {
            item
        });
    }
    let tab_strip = tab_strip_scroll.child(tab_strip);

    // Agent CLI launcher popover body
    let mut agent_list = col().w_full().gap(2.0);
    for info in &s.term.agents_catalog {
        let id = info.id;
        let installed = info.installed;
        let mut item = row()
            .key(format!("term-agent-{id}"))
            .role("menuitem")
            .w_full()
            .h(28.0)
            .px(8.0)
            .gap(8.0)
            .center_y()
            .justify_between()
            .radius(dim::RADIUS_CHIP)
            .child(
                row()
                    .center_y()
                    .gap(7.0)
                    .child(glass_icon(t, &ic::TERMINAL, 12.5, t.content_muted))
                    .child(
                        text(info.label)
                            .font(typo::small())
                            .color(if installed { t.content } else { t.content_faint }),
                    ),
            )
            .child(
                text(if installed {
                    info.command.clone()
                } else {
                    "not installed".into()
                })
                .font(typo::badge())
                .color(if installed { t.sage } else { t.content_faint }),
            );
        if installed {
            item = item
                .hover(t.selection_subtle)
                .on_press(move |s: &mut WatchmanState| s.spawn_terminal_agent(id));
        }
        agent_list = agent_list.child(item);
    }

    let agent_trigger = glass_popover(
        "term-agent-menu",
        t,
        kit,
        overlays,
        s.term.agent_menu_open,
        menu_placement,
        248.0,
        icon_button(
            t,
            "term-dock-agents",
            &ic::CHEVRON_DOWN,
            "Launch Agent CLI in Terminal",
            22.0,
            s.term.agent_menu_open,
            false,
            |s: &mut WatchmanState| s.toggle_terminal_agent_menu(),
        ),
        agent_list.max_h(320.0).scroll(ScrollSpec::default()),
        |s: &mut WatchmanState| s.term.agent_menu_open = false,
    );

    // Dock side & placement popover body
    let mut side_menu = col().w_full().gap(2.0);
    for candidate in [
        TerminalDockSide::Bottom,
        TerminalDockSide::Top,
        TerminalDockSide::Left,
        TerminalDockSide::Right,
    ] {
        let active = candidate == side;
        let key = match candidate {
            TerminalDockSide::Bottom => "term-side-bottom",
            TerminalDockSide::Top => "term-side-top",
            TerminalDockSide::Left => "term-side-left",
            TerminalDockSide::Right => "term-side-right",
        };
        side_menu = side_menu.child(
            row()
                .key(key)
                .role("menuitem")
                .w_full()
                .h(28.0)
                .px(8.0)
                .gap(8.0)
                .center_y()
                .justify_between()
                .radius(dim::RADIUS_CHIP)
                .hover(t.selection_subtle)
                .on_press(move |s: &mut WatchmanState| s.set_terminal_dock_side(candidate))
                .child(
                    row()
                        .center_y()
                        .gap(7.0)
                        .child(glass_icon(t, side_icon(candidate), 13.0, t.content_muted))
                        .child(text(candidate.label()).font(typo::small()).color(t.content)),
                )
                .children(active.then(|| glass_icon(t, &ic::CHECK, 12.0, t.accent))),
        );
    }
    if let Some(aid) = active_id.clone() {
        let aid_beside = aid.clone();
        let aid_top = aid;
        side_menu = side_menu
            .child(el().w_full().py(3.0).child(glass_divider(t)))
            .child(
                row()
                    .key("term-open-beside")
                    .role("menuitem")
                    .w_full()
                    .h(28.0)
                    .px(8.0)
                    .gap(7.0)
                    .center_y()
                    .radius(dim::RADIUS_CHIP)
                    .hover(t.selection_subtle)
                    .on_press(move |s: &mut WatchmanState| {
                        s.open_terminal_beside_session(&aid_beside);
                    })
                    .child(glass_icon(t, &ic::PANEL_RIGHT, 13.0, t.content_muted))
                    .child(text("Open Beside Session").font(typo::small()).color(t.content)),
            )
            .child(
                row()
                    .key("term-open-topbar")
                    .role("menuitem")
                    .w_full()
                    .h(28.0)
                    .px(8.0)
                    .gap(7.0)
                    .center_y()
                    .radius(dim::RADIUS_CHIP)
                    .hover(t.selection_subtle)
                    .on_press(move |s: &mut WatchmanState| {
                        s.promote_terminal_to_top_bar(&aid_top);
                    })
                    .child(glass_icon(t, &ic::APP_WINDOW, 13.0, t.content_muted))
                    .child(text("Open in Top Bar Tab").font(typo::small()).color(t.content)),
            );
    }

    let move_trigger = glass_popover(
        "term-side-menu",
        t,
        kit,
        overlays,
        s.term.side_menu_open,
        menu_placement,
        204.0,
        icon_button(
            t,
            "term-dock-move",
            side_icon(side),
            "Move Terminal Dock",
            22.0,
            s.term.side_menu_open,
            false,
            |s: &mut WatchmanState| {
                s.term.agent_menu_open = false;
                s.term.side_menu_open = !s.term.side_menu_open;
            },
        ),
        side_menu,
        |s: &mut WatchmanState| s.term.side_menu_open = false,
    );

    let copy_id = active_id.clone();
    let promote_id = active_id.clone();
    let search_id = active_id;
    let header_actions = row()
        .center_y()
        .gap(2.0)
        .children(copy_id.map(|cid| {
            icon_button(
                t,
                "term-dock-copy",
                &ic::hugeicons::COPY,
                "Copy Selection (or Visible Output) · Ctrl+C",
                22.0,
                false,
                false,
                move |s: &mut WatchmanState| {
                    s.copy_terminal_text(&cid);
                },
            )
        }))
        .children(search_id.map(|sid| {
            icon_button(
                t,
                "term-dock-search",
                &ic::SEARCH,
                "Find in Terminal (Ctrl+Shift+F)",
                22.0,
                s.term.search_open,
                false,
                move |s: &mut WatchmanState| s.open_terminal_search(&sid),
            )
        }))
        .child(icon_button(
            t,
            "term-dock-new",
            &ic::PLUS,
            "New Terminal",
            22.0,
            false,
            false,
            |s: &mut WatchmanState| s.spawn_terminal_shell(),
        ))
        .child(icon_button(
            t,
            "term-dock-split",
            &ic::SPLIT,
            if s.term.dock_split_id.is_some() {
                "Close Split Terminal Pane"
            } else {
                "Split Terminal Right"
            },
            22.0,
            s.term.dock_split_id.is_some(),
            false,
            |s: &mut WatchmanState| {
                if s.term.dock_split_id.is_some() {
                    s.close_terminal_dock_split();
                } else {
                    s.split_terminal_dock_pane();
                }
            },
        ))
        .child(agent_trigger)
        .children(promote_id.map(|pid| {
            icon_button(
                t,
                "term-dock-top-bar",
                &ic::APP_WINDOW,
                "Open in Top Bar Tab",
                22.0,
                false,
                false,
                move |s: &mut WatchmanState| s.promote_terminal_to_top_bar(&pid),
            )
        }))
        .child(move_trigger)
        .child(icon_button(
            t,
            "term-dock-hide",
            hide_icon(side),
            "Hide Terminal (Ctrl+`)",
            22.0,
            false,
            false,
            |s: &mut WatchmanState| s.hide_terminal_dock(),
        ));

    let dock_header = col()
        .w_full()
        .child(
            row()
                .key("term-dock-header")
                .w_full()
                .h(32.0)
                .pl(8.0)
                .pr(6.0)
                .gap(6.0)
                .center_y()
                .justify_between()
                .fill(t.sidebar_bg)
                .child(tab_strip)
                .child(header_actions),
        )
        .child(glass_divider(t))
        .children(terminal_subagents_strip(s, t));

    let split_tab = s.term.dock_split_id.as_deref().and_then(|sid| {
        if active_tab.is_some_and(|a| a.id == sid) {
            None
        } else {
            s.term.tabs.iter().find(|t| t.docked && t.id == sid)
        }
    });
    let body = match (active_tab, split_tab) {
        (Some(left_tab), Some(right_tab)) => {
            let ratio = s.term.dock_split_ratio.clamp(0.25, 0.75);
            let split_sash = el()
                .key("term-dock-split-sash")
                .role("separator")
                .label("Resize terminal split")
                .w(5.0)
                .h_full()
                .center()
                .hover(t.accent.alpha(0.24))
                .on_drag(|st: &mut WatchmanState, drag, _| match drag.phase {
                    Phase::Down => drag.data = st.term.dock_split_ratio,
                    Phase::Move => {
                        st.term.dock_split_ratio = (drag.data + drag.dx / 900.0).clamp(0.25, 0.75);
                    }
                    _ => {}
                })
                .child(glass_vdivider(t));
            let right_pane = col()
                .key(format!("term-split-right-{}", right_tab.id))
                .grow(1.0 - ratio)
                .min_w(80.0)
                .h_full()
                .child(terminal_grid_body(s, right_tab, t, kit));
            row()
                .key("term-dock-split-row")
                .grow(1.0)
                .min_h(0.0)
                .w_full()
                .child(
                    col()
                        .key(format!("term-split-left-{}", left_tab.id))
                        .grow(ratio)
                        .min_w(80.0)
                        .h_full()
                        .child(terminal_grid_body(s, left_tab, t, kit)),
                )
                .child(split_sash)
                .child(right_pane)
        }
        (Some(tab), None) => terminal_grid_body(s, tab, t, kit),
        (None, _) => col()
            .grow(1.0)
            .min_h(0.0)
            .center()
            .child(
                text("No terminal open — press + to start a shell.")
                    .font(typo::small())
                    .color(t.content_faint),
            ),
    };

    let dock_inner = col()
        .key("project-terminal-dock")
        .role("region")
        .label("Terminal Dock")
        .grow(1.0)
        .min_w(0.0)
        .min_h(0.0)
        .w_full()
        .h_full()
        .fill(Color::TRANSPARENT)
        .child(dock_header)
        .child(body);

    if vertical {
        let mut c = col().w_full().h(s.term.size);
        match side {
            TerminalDockSide::Top => {
                c = c.child(dock_inner).child(sash);
            }
            _ => {
                c = c.child(sash).child(dock_inner);
            }
        }
        c
    } else {
        let mut r = row().h_full().w(s.term.size);
        match side {
            TerminalDockSide::Left => {
                r = r.child(dock_inner).child(sash);
            }
            _ => {
                r = r.child(sash).child(dock_inner);
            }
        }
        r
    }
}

/// Renders a compact branched-tree strip of active orchestration workers and subagents right
/// inside `ProjectTerminalDock` so every running subagent is visible alongside terminal tabs.
/// Topic: branched tree ui
fn terminal_subagents_strip(s: &WatchmanState, t: &WatchmanTheme) -> Option<El> {
    let sess_idx = s.active_session;
    let sess = s.sessions.get(sess_idx)?;
    let mut tree_rows: Vec<(String, bool, Option<Color>, El)> = Vec::new();
    let mut any_active = false;

    if let Some(ref run) = sess.orch_run {
        for task in &run.tasks {
            let st_low = task.status.to_ascii_lowercase();
            let is_active = matches!(st_low.as_str(), "running" | "starting" | "in_progress");
            let is_failed = matches!(st_low.as_str(), "failed" | "error" | "blocked");
            let is_done = matches!(st_low.as_str(), "completed" | "done" | "accepted" | "merged");
            let accent = if is_failed {
                t.danger
            } else if is_active {
                t.accent
            } else if is_done {
                t.sage
            } else {
                t.content_muted
            };
            if is_active || is_failed {
                any_active = true;
            }
            let title = single_line_label(&task.title, &task.task_id);
            let runner_lbl = if task.model.is_empty() {
                task.harness.clone()
            } else {
                format!("{} · {}", task.harness, task.model)
            };
            let (_, mascot_rest, _) = ic::resolve_project_mascot_pair(&title, None);
            let mascot = if is_active {
                crate::shell::project_menu::animated_mascot_icon(s, &title, None, accent, 12.0, true)
            } else {
                rune::icon(mascot_rest, 12.0).color(accent)
            };
            let tid = task.task_id.clone();
            let content = row()
                .key(format!("term-worker-row-{}", task.task_id))
                .role("button")
                .w_full()
                .min_w(0.0)
                .h_full()
                .px(6.0)
                .gap(6.0)
                .center_y()
                .justify_between()
                .radius(4.0)
                .hover(t.selection_subtle)
                .on_press(move |st: &mut WatchmanState| {
                    st.ws.active_viewer = None;
                    st.orch_run_toggle_worker_detail(sess_idx, tid.clone());
                })
                .child(
                    row()
                        .grow(1.0)
                        .min_w(0.0)
                        .center_y()
                        .gap(6.0)
                        .child(mascot)
                        .child(
                            text(title)
                                .font(typo::small())
                                .color(if is_active { t.content } else { t.content_secondary })
                                .truncate()
                                .grow(1.0)
                                .min_w(0.0),
                        )
                        .child(
                            text(runner_lbl)
                                .font(typo::badge())
                                .color(t.content_faint)
                                .truncate(),
                        ),
                )
                .child(badge(t, task.status.clone(), accent));
            tree_rows.push((
                format!("term-worker-tree-{}", task.task_id),
                is_active || is_failed,
                Some(accent),
                content,
            ));
        }
    }

    // Include standalone subagents not already represented as an orchestration worker task.
    let existing_ids: std::collections::HashSet<&str> = sess
        .orch_run
        .as_ref()
        .map(|r| r.tasks.iter().map(|tk| tk.task_id.as_str()).collect())
        .unwrap_or_default();
    for sub in &sess.subagents {
        if existing_ids.contains(sub.id.as_str()) {
            continue;
        }
        let accent = if sub.failed {
            t.danger
        } else if sub.active {
            t.accent
        } else {
            t.sage
        };
        if sub.active || sub.failed {
            any_active = true;
        }
        let title = single_line_label(&sub.name, "Subagent");
        let (_, mascot_rest, _) = ic::resolve_project_mascot_pair(&title, None);
        let mascot = if sub.active {
            crate::shell::project_menu::animated_mascot_icon(s, &title, None, accent, 12.0, true)
        } else {
            rune::icon(mascot_rest, 12.0).color(accent)
        };
        let status_lbl = if sub.failed {
            "failed"
        } else if sub.active {
            "running"
        } else {
            "done"
        };
        let sid = sub.id.clone();
        let content = row()
            .key(format!("term-sub-row-{}", sub.id))
            .role("button")
            .w_full()
            .min_w(0.0)
            .h_full()
            .px(6.0)
            .gap(6.0)
            .center_y()
            .justify_between()
            .radius(4.0)
            .hover(t.selection_subtle)
            .on_press(move |st: &mut WatchmanState| {
                st.ws.active_viewer = None;
                st.orch_run_toggle_worker_detail(sess_idx, sid.clone());
            })
            .child(
                row()
                    .grow(1.0)
                    .min_w(0.0)
                    .center_y()
                    .gap(6.0)
                    .child(mascot)
                    .child(
                        text(title)
                            .font(typo::small())
                            .color(if sub.active { t.content } else { t.content_secondary })
                            .truncate()
                            .grow(1.0)
                            .min_w(0.0),
                    ),
            )
            .child(badge(t, status_lbl, accent));
        tree_rows.push((
            format!("term-sub-tree-{}", sub.id),
            sub.active || sub.failed,
            Some(accent),
            content,
        ));
    }

    if tree_rows.is_empty() {
        return None;
    }

    let hdr = format!(
        "SUBAGENTS ({})",
        tree_rows.len()
    );
    Some(
        col()
            .key("term-dock-subagents")
            .w_full()
            .min_w(0.0)
            .max_h(132.0)
            .px(6.0)
            .py(4.0)
            .fill(t.sidebar_bg.alpha(0.75))
            .scroll(ScrollSpec::default())
            .child(branched_tree_section(
                t,
                "term-subagents-tree",
                Some(hdr),
                any_active,
                tree_rows,
            ))
            .child(glass_divider(t)),
    )
}
