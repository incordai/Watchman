//! Exact 40px Watchman TitleBar (`TitleBar.tsx` + `TitleTabItem.tsx` + `TitleBarControls.tsx`)
//! and `SettingsHeaderBar` (`SettingsView.tsx`):
//! - On Workspace: renders ONLY real open Workspace Tabs (`TitleTabStrip` — session tabs and
//!   detached file/diff tabs, each with icon, title, optional split subtitle, and `×` close button).
//! - Dragging a file tab up from the side-by-side Editor Pane onto the Top Bar promotes it into
//!   its own standalone Top-Bar tab; dragging Top-Bar tabs reorders them or docks files side-by-side.
//! - `WorkspaceTitleActions` (`Notes`, `Browser`, `Terminal`, `Go to File`, `+ New session`) live
//!   inside the Workspace Sidebar's 40px header while the sidebar is open, and ONLY appear on the
//!   right side of `TitleBar` when the rail is collapsed (`!s.rail_open`) — exact `TitleBar.tsx` rule!

#![forbid(unsafe_code)]

use rune::{Color, El, Icon, PayloadHoverPhase, SurfaceFit, col, el, row, text};
use rune_kit::Kit;
use watchman_icons as ic;
use watchman_kit::{
    file_type_icon, glass_divider, glass_icon, glass_input, info_tooltip, with_glass_button_edge,
    with_glass_pressed_edge,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::{
    ChatSidePane, FileTabDrag, Page, SettingsSection, TAB_GROUP_PALETTE, TabCloseScope,
    TitleTabDrag, WatchmanState, WorkspaceTabContextMenu, WorkspaceTabEntry, tab_group_rgb,
};

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, maximized: bool) -> El {
    view_for_window(s, t, kit, maximized, None)
}

/// Renders the main or secondary window titlebar including workspace tabs and non-destructive closeable UMA chat day tabs.
/// Topic: chat day tabs
pub fn view_for_window(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    maximized: bool,
    secondary_window_key: Option<&str>,
) -> El {
    if s.settings_open {
        return settings_header_bar(s, t, kit, maximized, secondary_window_key);
    }

    // On Workspace & Chat when rail is collapsed, Back/Forward/Expand live in the full-height
    // sidebar's `SidebarVisitBar`. Only show leading nav here on other pages when rail is collapsed.
    let show_leading_nav = !s.rail_open && !matches!(s.page, Page::Workspace | Page::Chat);
    let leading = show_leading_nav.then(|| {
        row()
            .key("tb-left")
            .shrink_by(0.0)
            .center_y()
            .gap(3.0)
            .child(icon_btn(
                t,
                "tb-rail",
                "Toggle Sidebar (Ctrl+B)",
                &ic::PANEL_LEFT,
                false,
                |s, _| {
                    s.rail_open = true;
                },
            ))
            .child(icon_btn_enabled(
                t,
                "tb-back",
                "Back",
                &ic::CHEVRON_LEFT,
                s.can_go_back(),
                |s, _| {
                    s.go_back();
                },
            ))
            .child(icon_btn_enabled(
                t,
                "tb-fwd",
                "Forward",
                &ic::CHEVRON_RIGHT,
                s.can_go_forward(),
                |s, _| {
                    s.go_forward();
                },
            ))
    });

    let center = if s.page == Page::Workspace {
        workspace_tab_strip(s, t)
    } else if s.page == Page::Chat {
        // Exact 1:1 `ChatTabs.tsx` + `ChatView.tsx` + `TitleTabItem.tsx`:
        // Flat neutral session-style tabs (`w <= 224px`, `bg-selection` active, ZERO orange full-width bar!)
        // showing open Chat conversation tabs followed by any open Browser / Notes / Terminal tabs.
        let browsing_other = s.uma.side_pane != ChatSidePane::None;
        let mut tab_strip = row()
            .key("tb-chat-tab-strip")
            .grow(1.0)
            .min_w(0.0)
            .h_full()
            .gap(2.0)
            .center_y()
            .scroll_x()
            .scroll_x_wheel(true);

        if s.chat_threads.is_empty() {
            let active = !browsing_other;
            tab_strip = tab_strip.child(
                row()
                    .key("tb-chat-root-tab")
                    .role("button")
                    .shrink_by(0.0)
                    .w(180.0)
                    .h(28.0)
                    .px(8.0)
                    .gap(6.0)
                    .center_y()
                    .radius(dim::RADIUS_CHIP)
                    .clip_rounded(dim::RADIUS_CHIP)
                    .fill(if active { t.selection } else { Color::TRANSPARENT })
                    .hover(t.selection_subtle)
                    .on_press(|st: &mut WatchmanState| st.select_chat_top_tab(ChatSidePane::None))
                    .child(glass_icon(
                        t,
                        &ic::MESSAGE_SQUARE,
                        13.0,
                        if active { t.content } else { t.content_muted },
                    ))
                    .child(
                        text("New chat")
                            .font(typo::small())
                            .color(if active { t.content } else { t.content_muted })
                            .grow(1.0)
                            .min_w(0.0)
                            .truncate(),
                    ),
            );
        } else {
            let chat_tab_w = if watchman_theme::is_narrow_viewport() {
                138.0
            } else {
                196.0
            };
            // Render ONLY open chat tabs (`uma.open_chat_tabs`, 1:1 `ChatTabs.tsx`), falling back
            // to the active thread if empty. Every open chat tab gets a real `×` close button that
            // closes the tab WITHOUT deleting the conversation or old day from sidebar history!
            let open_indices: Vec<usize> = if s.uma.open_chat_tabs.is_empty() {
                let fallback = s.active_chat.min(s.chat_threads.len().saturating_sub(1));
                vec![fallback]
            } else {
                s.uma
                    .open_chat_tabs
                    .iter()
                    .filter_map(|tid| s.chat_threads.iter().position(|t| &t.id == tid))
                    .collect()
            };
            let total_open_tabs = open_indices.len() + s.uma.chat_top_tabs.len();
            for ci in open_indices {
                let Some(th) = s.chat_threads.get(ci) else {
                    continue;
                };
                let active = !browsing_other && ci == s.active_chat;
                let title = if th.title.trim().is_empty() {
                    "Chat".to_string()
                } else {
                    th.title.clone()
                };
                let tid_close = th.id.clone();
                let can_close = total_open_tabs > 1 || th.day_key != s.uma.feed_date;
                tab_strip = tab_strip.child(
                    row()
                        .key(format!("tb-chat-thread-{ci}"))
                        .role("button")
                        .shrink_by(0.0)
                        .w(chat_tab_w)
                        .h(28.0)
                        .px(8.0)
                        .gap(6.0)
                        .center_y()
                        .radius(dim::RADIUS_CHIP)
                        .clip_rounded(dim::RADIUS_CHIP)
                        .fill(if active { t.selection } else { Color::TRANSPARENT })
                        .hover(t.selection_subtle)
                        .on_press(move |st: &mut WatchmanState| {
                            st.open_chat_thread_tab(ci);
                        })
                        .child(glass_icon(
                            t,
                            if th.is_daily { &ic::SPARKLES } else { &ic::MESSAGE_SQUARE },
                            13.0,
                            if active { t.content } else { t.content_muted },
                        ))
                        .child(
                            text(title)
                                .font(typo::small())
                                .color(if active { t.content } else { t.content_muted })
                                .grow(1.0)
                                .min_w(0.0)
                                .truncate(),
                        )
                        .children(can_close.then(|| {
                            el().key(format!("tb-chat-thread-close-{ci}"))
                                .role("button")
                                .size(16.0, 16.0)
                                .shrink_by(0.0)
                                .center()
                                .radius(4.0)
                                .hover(t.content.alpha(0.14))
                                .help("Close tab (keeps history in sidebar)")
                                .on_press(move |st: &mut WatchmanState| {
                                    st.close_chat_thread_tab(&tid_close);
                                })
                                .child(glass_icon(t, &ic::CLOSE, 10.0, t.content_muted))
                        })),
                );
            }
        }

        for (ti, pane) in s.uma.chat_top_tabs.iter().enumerate() {
            let active = &s.uma.side_pane == pane;
            let fg = if active { t.content } else { t.content_muted };
            let (lead, lbl) = match pane {
                ChatSidePane::Browser(bid) => {
                    let btab = s.browser.find(bid);
                    let title = btab
                        .map(|b| b.display_title())
                        .unwrap_or_else(|| "Browser".into());
                    let ic_el = if let Some(bt) = btab
                        && bt.mode == crate::state::BrowserTabMode::WebPage
                        && let Some(ref cdp) = bt.cdp
                        && cdp.snapshot().has_favicon
                    {
                        el().key(format!("tb-chat-fav-{ti}"))
                            .size(13.0, 13.0)
                            .shrink_by(0.0)
                            .radius(3.0)
                            .clip_rounded(3.0)
                            .pixels_fit(&cdp.favicon, SurfaceFit::Fill)
                    } else {
                        glass_icon(t, &ic::GLOBE, 13.0, fg)
                    };
                    (ic_el, title)
                }
                ChatSidePane::Notes => (glass_icon(t, &ic::FILE_TEXT, 13.0, fg), "Notes".into()),
                ChatSidePane::Terminal(tid) => {
                    let title = s
                        .term
                        .find(tid)
                        .map(|tr| tr.title.clone())
                        .unwrap_or_else(|| "Terminal".into());
                    (glass_icon(t, &ic::TERMINAL, 13.0, fg), title)
                }
                ChatSidePane::None => continue,
            };
            let pane_sel = pane.clone();
            let pane_close = pane.clone();
            let side_tab_w = if watchman_theme::is_narrow_viewport() {
                134.0
            } else {
                188.0
            };
            tab_strip = tab_strip.child(
                row()
                    .key(format!("tb-chat-tab-{ti}"))
                    .role("button")
                    .shrink_by(0.0)
                    .w(side_tab_w)
                    .h(28.0)
                    .px(8.0)
                    .gap(5.0)
                    .center_y()
                    .radius(dim::RADIUS_CHIP)
                    .clip_rounded(dim::RADIUS_CHIP)
                    .fill(if active { t.selection } else { Color::TRANSPARENT })
                    .hover(t.selection_subtle)
                    .on_press(move |st: &mut WatchmanState| st.select_chat_top_tab(pane_sel.clone()))
                    .child(lead)
                    .child(
                        text(lbl)
                            .font(typo::small())
                            .color(fg)
                            .grow(1.0)
                            .min_w(0.0)
                            .truncate(),
                    )
                    .child(
                        el().key(format!("tb-chat-tab-close-{ti}"))
                            .role("button")
                            .size(16.0, 16.0)
                            .shrink_by(0.0)
                            .center()
                            .radius(4.0)
                            .hover(t.content.alpha(0.14))
                            .help("Close tab")
                            .on_press(move |st: &mut WatchmanState| {
                                st.close_chat_top_tab(&pane_close);
                            })
                            .child(glass_icon(t, &ic::CLOSE, 10.0, t.content_muted)),
                    ),
            );
        }

        // Exact Workspace parity: TitleBar over the Chat main pane holds ONLY the clean tab strip
        // (Chat conversation tabs + Browser / Notes / Terminal tabs). The Notes / Browser / Terminal /
        // Refresh / + buttons live inside ChatSidebar's 40px header while the rail is open, and move
        // into `folded_actions` below only when the rail is collapsed!
        tab_strip
    } else {
        // Non-workspace page: canonical page title + hover (i) tooltip live in Top Bar (no duplicate in page body!)
        row()
            .key("tb-page-title")
            .grow(1.0)
            .min_w(0.0)
            .h_full()
            .px(8.0)
            .center_y()
            .gap(6.0)
            .child(
                text(page_title(s.page))
                    .font(typo::body_medium())
                    .color(t.content)
                    .truncate(),
            )
            .child(info_tooltip(t, page_description(s.page)))
    };

    // Exact `TitleBar.tsx` `TitleBarTrailing`: sidebar header actions ONLY appear here when the
    // left rail is folded (`!s.rail_open`); while open, they live in the full-height sidebar header!
    let has_folded_actions = !s.rail_open && matches!(s.page, Page::Workspace | Page::Chat);
    let folded_actions = if !s.rail_open && s.page == Page::Workspace {
        Some(
            row()
                .key("tb-workspace-actions")
                .center_y()
                .gap(2.0)
                .children(s.notes_enabled.then(|| {
                    icon_btn(t, "tb-notes", "Notes", &ic::FILE_TEXT, s.page == Page::Notes, |s, _| {
                        s.open_notes_page();
                    })
                }))
                .child(icon_btn(
                    t,
                    "tb-browser",
                    "New Browser Tab",
                    &ic::APP_WINDOW,
                    false,
                    |s, _| s.open_browser_in_top_bar(None),
                ))
                .child(icon_btn(
                    t,
                    "tb-term",
                    "New Terminal Tab",
                    &ic::TERMINAL,
                    false,
                    |s, _| {
                        s.open_terminal_in_top_bar();
                    },
                ))
                .child(icon_btn(
                    t,
                    "tb-search",
                    "Go to File (Ctrl+P)",
                    &ic::SEARCH,
                    s.ws.quick_open_modal,
                    |s, _| s.open_quick_file_search(),
                ))
                .child(icon_btn(
                    t,
                    "tb-new",
                    "New session (Ctrl+T)",
                    &ic::PLUS,
                    false,
                    |s, _| s.new_workspace_session_tab(),
                )),
        )
    } else if !s.rail_open && s.page == Page::Chat {
        Some(
            row()
                .key("tb-chat-actions")
                .center_y()
                .gap(2.0)
                .children(s.notes_enabled.then(|| {
                    icon_btn(
                        t,
                        "tb-chat-notes",
                        "Open Notes tab",
                        &ic::FILE_TEXT,
                        s.uma.side_pane == ChatSidePane::Notes,
                        |st, _| st.open_chat_notes_pane(),
                    )
                }))
                .child(icon_btn(
                    t,
                    "tb-chat-browser",
                    "New Watchman Browser tab (screenshots attach to Chat)",
                    &ic::APP_WINDOW,
                    matches!(s.uma.side_pane, ChatSidePane::Browser(_)),
                    |st, _| st.open_chat_browser_pane(None),
                ))
                .child(icon_btn(
                    t,
                    "tb-chat-term",
                    "Open Watchman Terminal tab",
                    &ic::TERMINAL,
                    matches!(s.uma.side_pane, ChatSidePane::Terminal(_)),
                    |st, _| st.open_chat_terminal_pane(None),
                ))
                .child(icon_btn(
                    t,
                    "tb-chat-refresh",
                    "Sync UMA feed & briefings",
                    &ic::REFRESH,
                    s.uma.feed_loading,
                    |st, _| st.refresh_uma_chat(),
                ))
                .child(icon_btn(
                    t,
                    "tb-chat-new",
                    "New chat",
                    &ic::PLUS,
                    false,
                    |st, _| {
                        st.uma.side_pane = ChatSidePane::None;
                        st.new_chat();
                    },
                )),
        )
    } else {
        None
    };

    col()
        .key("titlebar-wrap")
        .w_full()
        .child(
            row()
                .key("titlebar")
                .w_full()
                .h(dim::TITLEBAR_H)
                .pl(6.0)
                .pr(6.0)
                .gap(4.0)
                .center_y()
                .window_drag()
                .children(leading)
                .child(center)
                .child(
                    row()
                        .key("tb-right")
                        .shrink_by(0.0)
                        .center_y()
                        .gap(6.0)
                        .children(folded_actions)
                        .children(has_folded_actions.then(|| {
                            el().w(t.hair).h(14.0).fill(t.stroke)
                        }))
                        .child(win_controls(t, maximized, secondary_window_key)),
                ),
        )
        .child(el().w_full().h(t.hair).fill(t.stroke))
}

fn page_title(page: Page) -> &'static str {
    match page {
        Page::Workspace => "Workspace",
        Page::Chat => "Chat",
        Page::Inbox => "Inbox",
        Page::Memory => "Memory",
        Page::Notes => "Notes",
        Page::Automations => "Automations",
        Page::Network => "Network",
        Page::Design => "Design Studio & Whiteboard",
        Page::Agents => "Agents & Orchestration",
        Page::Company => "Company & Spaces",
    }
}

fn page_description(page: Page) -> &'static str {
    match page {
        Page::Workspace => "Project sessions, file explorer, worktrees, Git changes, and integrated terminal.",
        Page::Chat => "Multi-thread assistant conversations, live research, Computer Use safety gate, and link previews.",
        Page::Inbox => "Unified email, PR checks repair, issue trackers, outreach leads, and live SSE alerts.",
        Page::Memory => "Local redb memory, Topics, Knowledge Graph, Network Globe, rules, guards, and telemetry.",
        Page::Notes => "Persistent Markdown workspace notes stored in notes.json with project tags and pinning.",
        Page::Automations => "Scheduled background jobs, calendar & reminders, code auditor, Insi reports, and GitHub connect.",
        Page::Network => "Team machines on a 3D globe, flat map, and reachability topology.",
        Page::Design => "Live image/video/voice generation via inmem studio APIs and a pure-Rust GPU Whiteboard.",
        Page::Agents => "Live agents, Orchestrator runs & proposals, isolated worktree sandboxes, skills, and benchmarks.",
        Page::Company => "Organization spaces, teams, P2P shared folders, paired devices, and connectors.",
    }
}

/// Exact `TitleTabStrip` from `TitleBar.tsx` + `TitleTabItem.tsx`:
/// Horizontally scrollable strip of real open Workspace Tabs with `×` close, drag-to-reorder,
/// and drag-drop target accepting file tabs dragged up from the side-by-side Editor Pane!
fn workspace_tab_strip(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let mut strip = row()
        .key("tb-tabs")
        .grow(1.0)
        .min_w(0.0)
        .h_full()
        .px(2.0)
        .gap(3.0)
        .center_y()
        .scroll_x()
        .scroll_x_wheel(true)
        .accepts_payload(|_: &WatchmanState, p| {
            p.is::<FileTabDrag>() || p.is::<TitleTabDrag>()
        })
        .on_payload_hover(|s: &mut WatchmanState, hover, _| {
            if hover.payload().is::<FileTabDrag>() {
                s.ws_tabs.top_drop_hover = !matches!(hover.phase(), PayloadHoverPhase::Leave);
            }
        })
        .on_payload_drop_as(|s: &mut WatchmanState, drag: &FileTabDrag, _, _| {
            s.detach_file_to_top_bar(&drag.from_tab_id, &drag.file_id, None);
        });

    if s.ws_tabs.top_drop_hover {
        strip = strip
            .radius(6.0)
            .fill(t.accent.alpha(0.08))
            .border(1.0, t.accent.alpha(0.55));
    }

    let visible_indices: Vec<usize> = s
        .ws_tabs
        .tabs
        .iter()
        .enumerate()
        .filter(|(_, tab)| s.tab_belongs_to_active_workspace(tab))
        .map(|(idx, _)| idx)
        .collect();
    let mut vi = 0usize;
    while vi < visible_indices.len() {
        let i = visible_indices[vi];
        let maybe_group = s.ws_tabs.tabs[i]
            .group_id
            .as_deref()
            .and_then(|gid| s.find_tab_group(gid));
        if let Some(group) = maybe_group {
            let gid = group.id.clone();
            let mut vj = vi + 1;
            while vj < visible_indices.len()
                && s.ws_tabs.tabs[visible_indices[vj]].group_id.as_deref() == Some(gid.as_str())
            {
                vj += 1;
            }
            let rgb = tab_group_rgb(group.color_idx);
            let gcol = Color::srgb_u8(rgb[0], rgb[1], rgb[2]);
            let run_len = vj - vi;
            strip = strip.child(workspace_tab_group_chip(t, group, gcol, run_len, i));
            for &abs_idx in &visible_indices[vi..vj] {
                let tab = &s.ws_tabs.tabs[abs_idx];
                let active = tab.id == s.ws_tabs.active_tab_id;
                if group.collapsed && !active {
                    continue;
                }
                let closable = s.workspace_tab_closable(tab);
                strip = strip.child(workspace_tab_item(
                    s,
                    t,
                    abs_idx,
                    tab,
                    active,
                    closable,
                    Some(gcol),
                ));
            }
            vi = vj;
        } else {
            let tab = &s.ws_tabs.tabs[i];
            let active = tab.id == s.ws_tabs.active_tab_id;
            let closable = s.workspace_tab_closable(tab);
            strip = strip.child(workspace_tab_item(s, t, i, tab, active, closable, None));
            vi += 1;
        }
    }

    // Drop hint pill when dragging a file up from side-by-side split into the top bar
    if s.ws_tabs.top_drop_hover {
        strip = strip.child(
            row()
                .key("tb-drop-hint")
                .h(26.0)
                .px(8.0)
                .gap(4.0)
                .center_y()
                .radius(dim::RADIUS_CHIP)
                .fill(t.accent.alpha(0.16))
                .border(1.0, t.accent.alpha(0.6))
                .child(glass_icon(t, &ic::PLUS, 11.0, t.accent))
                .child(text("Drop as tab").font(typo::badge()).color(t.accent)),
        );
    }

    strip
}

fn workspace_tab_group_chip(
    t: &WatchmanTheme,
    group: &crate::state::WorkspaceTabGroup,
    gcol: Color,
    member_count: usize,
    run_start: usize,
) -> El {
    let gid_toggle = group.id.clone();
    let gid_menu = group.id.clone();
    let label = group.label.clone();
    row()
        .key(format!("ws-tab-group-{}-{run_start}", group.id))
        .role("button")
        .label(format!("Tab group {label}"))
        .help("Click to collapse or expand group · Right-click for group actions")
        .shrink_by(0.0)
        .h(26.0)
        .px(7.0)
        .gap(5.0)
        .center_y()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(gcol.alpha(if group.collapsed { 0.22 } else { 0.14 }))
        .border(1.0, gcol.alpha(0.45))
        .hover(gcol.alpha(0.28))
        .on_press(move |s: &mut WatchmanState| s.toggle_tab_group_collapsed(&gid_toggle))
        .on_secondary_press(move |s: &mut WatchmanState, press, _| {
            s.open_tab_group_menu(&gid_menu, press.x, press.y);
        })
        .child(el().size(7.0, 7.0).radius(3.5).fill(gcol))
        .child(text(label).font(typo::badge()).color(t.content))
        .children(group.collapsed.then(|| {
            text(format!("{member_count}"))
                .font(typo::badge())
                .color(t.content_muted)
        }))
}

fn workspace_tab_item(
    s: &WatchmanState,
    t: &WatchmanTheme,
    idx: usize,
    tab: &WorkspaceTabEntry,
    active: bool,
    closable: bool,
    group_color: Option<Color>,
) -> El {
    let (headline, meta) = s.workspace_tab_copy(tab);
    let fg = if active { t.content } else { t.content_muted };

    let lead_icon = if tab.is_browser_only() {
        let btab = tab
            .browser_tab_id
            .as_deref()
            .and_then(|bid| s.browser.find(bid));
        if let Some(bt) = btab
            && bt.mode == crate::state::BrowserTabMode::WebPage
            && let Some(ref cdp) = bt.cdp
            && cdp.snapshot().has_favicon
        {
            el().key(format!("tb-fav-{}", tab.id))
                .size(14.0, 14.0)
                .shrink_by(0.0)
                .radius(3.0)
                .clip_rounded(3.0)
                .pixels_fit(&cdp.favicon, SurfaceFit::Fill)
        } else if btab.is_some_and(|bt| bt.mode == crate::state::BrowserTabMode::Home) {
            glass_icon(t, &ic::INCORD_MARK, 13.0, if active { t.accent } else { fg })
        } else {
            glass_icon(t, &ic::GLOBE, 13.0, if active { t.accent } else { fg })
        }
    } else if tab.is_terminal_only() {
        let agent_icon = tab
            .terminal_id
            .as_deref()
            .and_then(|tid| s.term.find(tid))
            .and_then(|t| t.agent_id.as_deref())
            .map(watchman_icons::resolve_provider)
            .unwrap_or(&ic::TERMINAL);
        glass_icon(t, agent_icon, 13.0, fg)
    } else if let Some(file) = tab.is_file_only().then(|| tab.active_editor_file()).flatten() {
        if file.is_diff {
            glass_icon(t, &ic::GIT_COMPARE, 13.0, fg)
        } else {
            file_type_icon(t, &file.icon_name, false, false, false, 13.5)
        }
    } else if s.is_blank_new_project_tab(tab) {
        glass_icon(t, &ic::SPARKLES, 13.0, if active { t.accent } else { fg })
    } else {
        glass_icon(t, s.active_model_icon(), 13.0, fg)
    };

    let tab_id_sel = tab.id.clone();
    let tab_id_ctx = tab.id.clone();
    let tab_id_close = tab.id.clone();
    let tab_id_drop = tab.id.clone();
    let tab_id_reorder = tab.id.clone();
    let drag_payload = TitleTabDrag {
        tab_id: tab.id.clone(),
    };

    let is_dirty = tab.editor_files.iter().any(|f| f.dirty);
    let mut text_col = col().grow(1.0).min_w(0.0).gap(0.5).child(
        row()
            .w_full()
            .center_y()
            .gap(4.0)
            .child(
                text(headline.clone())
                    .font(if meta.is_some() {
                        typo::small()
                    } else {
                        typo::label()
                    })
                    .color(fg)
                    .truncate(),
            )
            .children(is_dirty.then(|| {
                el().size(6.0, 6.0)
                    .radius(3.0)
                    .fill(t.accent)
                    .help("Unsaved changes")
            })),
    );
    if let Some(m) = meta {
        text_col = text_col.child(
            text(m)
                .font(typo::badge())
                .color(t.content_faint)
                .truncate(),
        );
    }

    let tab_w = if watchman_theme::is_narrow_viewport() {
        132.0
    } else {
        176.0
    };
    let mut item = row()
        .key(format!("ws-top-tab-{idx}"))
        .role("tab")
        .label(headline.clone())
        .help(if tab.is_file_only() {
            format!("{headline} · Drag onto session pane to split side-by-side")
        } else {
            format!("{headline} · Drag to reorder")
        })
        .checked(active)
        .shrink_by(0.0)
        .w(tab_w)
        .min_w(104.0)
        .max_w(210.0)
        .h(32.0)
        .pl(8.0)
        .pr(if closable { 4.0 } else { 8.0 })
        .gap(6.0)
        .center_y()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(if active {
            t.selection
        } else {
            Color::TRANSPARENT
        })
        .hover(if active {
            t.selection
        } else {
            t.selection_subtle
        })
        .on_press(move |s: &mut WatchmanState| {
            s.ws_tabs.tab_context_menu = None;
            s.ws_tabs.group_menu = None;
            s.select_workspace_tab(&tab_id_sel);
        })
        .on_secondary_press(move |s: &mut WatchmanState, press, _| {
            s.term.context_menu = None;
            s.ws_tabs.group_menu = None;
            s.ws_tabs.tab_context_menu = Some(WorkspaceTabContextMenu {
                tab_id: tab_id_ctx.clone(),
                x: press.x,
                y: press.y,
            });
        })
        .drag_payload(drag_payload)
        .drag_preview_label(headline.clone())
        .accepts_payload(|_: &WatchmanState, p| {
            p.is::<FileTabDrag>() || p.is::<TitleTabDrag>()
        })
        .on_payload_drop_as(move |s: &mut WatchmanState, drag: &FileTabDrag, _, _| {
            s.detach_file_to_top_bar(&drag.from_tab_id, &drag.file_id, Some(&tab_id_drop));
        })
        .on_payload_drop_as(move |s: &mut WatchmanState, drag: &TitleTabDrag, _, _| {
            s.reorder_workspace_tab(&drag.tab_id, &tab_id_reorder);
        })
        .children(group_color.map(|gc| {
            el().w(2.5).h(16.0).radius(1.5).shrink_by(0.0).fill(gc)
        }))
        .child(lead_icon)
        .child(text_col);

    if closable {
        item = item.child(
            el().key(format!("ws-top-tab-close-{idx}"))
                .role("button")
                .label(format!("Close {headline}"))
                .help("Close tab (Ctrl+W)")
                .size(18.0, 18.0)
                .center()
                .radius(4.0)
                .clip_rounded(4.0)
                .hover(t.content.alpha(0.12))
                .on_press(move |s: &mut WatchmanState| s.close_workspace_tab(&tab_id_close))
                .child(glass_icon(t, &ic::CLOSE, 10.5, t.content_muted)),
        );
    }

    if active {
        with_glass_pressed_edge(item, t, dim::RADIUS_CHIP)
    } else {
        item
    }
}

/// Exact `SettingsHeaderBar` from `D:\Projects\watchman\src\features\settings\ui\SettingsView.tsx`.
fn settings_header_bar(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    maximized: bool,
    secondary_window_key: Option<&str>,
) -> El {
    let meta = s.settings_section.meta();

    let narrow = watchman_theme::is_narrow_viewport();
    let search = el()
        .w(if narrow { 132.0 } else { 210.0 })
        .shrink_by(0.0)
        .child(glass_input(
            t,
            kit,
            "set-search-input",
            &s.settings_search,
            "Search settings...",
            Some(&ic::SEARCH),
            |s: &mut WatchmanState| &mut s.settings_search,
        ));

    let mask_fg = if s.mask_emails {
        t.content_muted
    } else {
        t.skill
    };
    let mask_tip = if s.mask_emails {
        "Private details hidden — click to show"
    } else {
        "Private details visible — click to hide"
    };
    let mask_btn = el()
        .key("set-mask")
        .role("button")
        .label(mask_tip)
        .help(mask_tip)
        .size(26.0, 26.0)
        .center()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(if s.mask_emails {
            Color::TRANSPARENT
        } else {
            t.skill.alpha(0.14)
        })
        .hover(if s.mask_emails {
            t.selection_subtle
        } else {
            t.skill.alpha(0.22)
        })
        .press(t.selection)
        .on_press(|s: &mut WatchmanState| s.toggle_privacy_mask())
        .child(glass_icon(
            t,
            if s.mask_emails { &ic::EYE_OFF } else { &ic::EYE },
            14.0,
            mask_fg,
        ));

    let restore_btn = (s.settings_section == SettingsSection::Appearance).then(|| {
        let mut inner = row()
            .key("set-restore-defaults")
            .role("button")
            .label("Restore defaults")
            .help("Reset appearance, tint, and translucency to Watchman defaults")
            .h(26.0)
            .px(if narrow { 7.0 } else { 9.0 })
            .gap(if narrow { 0.0 } else { 5.0 })
            .center_y()
            .fill(t.content.alpha(0.065))
            .hover(t.selection)
            .on_press(|s: &mut WatchmanState, tx: &mut rune::Tx| {
                s.restore_appearance_defaults(tx)
            })
            .child(glass_icon(t, &ic::ROTATE_CCW, 12.5, t.content_secondary));
        if !narrow {
            inner = inner.child(
                text("Restore defaults")
                    .font(typo::small())
                    .color(t.content_secondary),
            );
        }
        with_glass_button_edge(inner, t, 7.0, false, false)
    });

    col()
        .key("settings-header-wrap")
        .w_full()
        .child(
            row()
                .key("settings-header")
                .w_full()
                .min_w(0.0)
                .h(dim::TITLEBAR_H)
                .px(12.0)
                .gap(8.0)
                .center_y()
                .justify_between()
                .window_drag()
                .child(
                    row()
                        .grow(1.0)
                        .min_w(0.0)
                        .center_y()
                        .gap(6.0)
                        .child(text("Settings").font(typo::body()).color(t.content_muted))
                        .child(text("/").font(typo::body()).color(t.content_faint))
                        .child(
                            text(meta.label)
                                .font(typo::body_medium())
                                .color(t.content)
                                .min_w(0.0)
                                .truncate(),
                        )
                        .child(el().shrink_by(0.0).child(info_tooltip(t, meta.description))),
                )
                .child(
                    row()
                        .shrink_by(0.0)
                        .center_y()
                        .gap(6.0)
                        .children(restore_btn)
                        .child(mask_btn)
                        .child(search)
                        .child(el().w(t.hair).h(14.0).fill(t.stroke))
                        .child(win_controls(t, maximized, secondary_window_key)),
                ),
        )
        .child(el().w_full().h(t.hair).fill(t.stroke))
}

fn win_controls(
    t: &WatchmanTheme,
    maximized: bool,
    secondary_window_key: Option<&str>,
) -> El {
    let sec_min = secondary_window_key.is_some();
    let sec_close_key = secondary_window_key.map(str::to_string);
    row()
        .key("tb-win-controls")
        .center_y()
        .gap(2.0)
        .child(win_btn(t, "win-min", "Minimize", &ic::MINIMIZE, false, move |s, tx| {
            if !sec_min && s.minimize_to_bar {
                s.minimize_to_floating_bar();
            } else {
                tx.minimize();
            }
        }))
        .child(win_btn(
            t,
            "win-max",
            if maximized { "Restore" } else { "Maximize" },
            &ic::MAXIMIZE,
            false,
            |_, tx| tx.toggle_maximized(),
        ))
        .child(win_btn(t, "win-close", "Close", &ic::CLOSE, true, move |s, tx| {
            use std::sync::atomic::{AtomicU64, Ordering};
            static LAST_BUSY_CLOSE_WARN_MS: AtomicU64 = AtomicU64::new(0);

            if let Some(ref wkey) = sec_close_key {
                s.close_extra_workspace_window(wkey);
                return;
            }
            if s.close_to_tray {
                s.persist_all_terminal_histories();
                s.save_terminal_layout();
                if let Some(app) = &s.app_handle {
                    app.hide();
                } else {
                    tx.minimize();
                }
                return;
            }
            if s.cloud_sync_blocking_work().is_some() {
                s.account.confirm_close_unsynced = true;
                s.refresh_account();
                return;
            }
            let busy_sessions = s.sessions.iter().filter(|sess| sess.busy).count();
            let work = watchman_engine::RunningWork {
                agents: s.host.live_agents.len() + busy_sessions,
                terminals: s.term.tabs.len(),
                unsynced_cloud: false,
            };
            if let Some(reason) = watchman_engine::shutdown_block_reason(work) {
                let now_ms = watchman_engine::current_unix_ms().max(0) as u64;
                let prev = LAST_BUSY_CLOSE_WARN_MS.load(Ordering::Relaxed);
                if prev == 0 || now_ms.saturating_sub(prev) > 10_000 {
                    LAST_BUSY_CLOSE_WARN_MS.store(now_ms, Ordering::Relaxed);
                    s.push_notice(
                        watchman_kit::NoticeKind::Warning,
                        "Active work still running",
                        Some(format!("{reason} Click Close again within 10s to quit anyway.")),
                        Some("window"),
                    );
                    return;
                }
                LAST_BUSY_CLOSE_WARN_MS.store(0, Ordering::Relaxed);
            }
            for (_, handle) in s.ws_tabs.extra_windows.drain(..) {
                handle.close();
            }
            s.persist_all_terminal_histories();
            s.save_terminal_layout();
            let _ = watchman_engine::perform_clean_shutdown(work, true);
            tx.quit();
        }))
}

fn icon_btn(
    t: &WatchmanTheme,
    key: &'static str,
    tip: &'static str,
    glyph: &'static Icon,
    active: bool,
    on_press: impl Fn(&mut WatchmanState, &mut rune::Tx) + 'static,
) -> El {
    icon_btn_enabled(t, key, tip, glyph, true, move |s, tx| {
        let _ = active;
        on_press(s, tx);
    })
}

fn icon_btn_enabled(
    t: &WatchmanTheme,
    key: &'static str,
    tip: &'static str,
    glyph: &'static Icon,
    enabled: bool,
    on_press: impl Fn(&mut WatchmanState, &mut rune::Tx) + 'static,
) -> El {
    let mut b = el()
        .key(key)
        .role("button")
        .label(tip)
        .help(tip)
        .size(26.0, 26.0)
        .center()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .child(glass_icon(
            t,
            glyph,
            14.0,
            if enabled {
                t.content_muted
            } else {
                t.content_faint
            },
        ));
    if enabled {
        b = b.hover(t.selection_subtle).on_press(on_press);
    }
    b
}

fn win_btn(
    t: &WatchmanTheme,
    key: &'static str,
    tip: &'static str,
    glyph: &'static Icon,
    danger: bool,
    on_press: impl Fn(&mut WatchmanState, &mut rune::Tx) + 'static,
) -> El {
    el().key(key)
        .role("button")
        .label(tip)
        .help(tip)
        .size(30.0, 26.0)
        .center()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .hover(if danger {
            t.danger.alpha(0.24)
        } else {
            t.selection_subtle
        })
        .on_press(on_press)
        .child(glass_icon(
            t,
            glyph,
            12.0,
            if danger {
                t.content_secondary
            } else {
                t.content_muted
            },
        ))
}

/// Exact 1:1 `TitleBar.tsx` `TitleTabMenu` right-click context menu for Top-Bar workspace tabs.
pub fn tab_context_menu_overlay(s: &WatchmanState, t: &WatchmanTheme) -> Option<El> {
    if s.settings_open || s.page != Page::Workspace {
        return None;
    }
    let menu = s.ws_tabs.tab_context_menu.clone()?;
    let tab = s.ws_tabs.tabs.iter().find(|tb| tb.id == menu.tab_id)?;
    let closable = s.workspace_tab_closable(tab);
    let others = s.workspace_tab_context_close_ids(&tab.id, TabCloseScope::Others);
    let right = s.workspace_tab_context_close_ids(&tab.id, TabCloseScope::Right);
    let left = s.workspace_tab_context_close_ids(&tab.id, TabCloseScope::Left);
    let can_close_all = s.workspace_tabs_can_close_all();
    let has_session = tab.session_id.is_some();

    let tid_close = tab.id.clone();
    let tid_grp = tab.id.clone();
    let tid_new_win = tab.id.clone();
    let tid_others_fb = tab.id.clone();
    let tid_right_fb = tab.id.clone();
    let tid_left_fb = tab.id.clone();
    let tid_arch = tab.id.clone();
    let tid_del = tab.id.clone();
    let in_group = tab.group_id.is_some();
    let existing_groups: Vec<(String, String)> = if in_group {
        Vec::new()
    } else {
        s.ws_tabs
            .groups
            .iter()
            .take(4)
            .map(|g| (g.id.clone(), g.label.clone()))
            .collect()
    };

    let mut body = col()
        .w_full()
        .gap(2.0)
        .child(tab_menu_row(
            t,
            "ws-tab-ctx-close",
            &ic::CLOSE,
            "Close Tab",
            Some("Ctrl+W"),
            closable,
            false,
            move |st, _| {
                st.ws_tabs.tab_context_menu = None;
                st.close_workspace_tab(&tid_close);
            },
        ))
        .child(el().w_full().py(3.0).child(glass_divider(t)));

    if in_group {
        body = body.child(tab_menu_row(
            t,
            "ws-tab-ctx-ungroup",
            &ic::UNGROUP,
            "Remove from Group",
            None,
            true,
            false,
            move |st, _| {
                st.assign_tab_to_group(&tid_grp, None);
            },
        ));
    } else {
        body = body.child(tab_menu_row(
            t,
            "ws-tab-ctx-new-group",
            &ic::FOLDER_PLUS,
            "Add Tab to New Group",
            None,
            true,
            false,
            move |st, _| {
                st.add_tab_to_new_group(&tid_grp);
            },
        ));
        for (gi, (gid, glabel)) in existing_groups.into_iter().enumerate() {
            let tid_join = tab.id.clone();
            let label = format!("Add to {glabel}");
            body = body.child(tab_menu_row_dyn(
                t,
                format!("ws-tab-ctx-join-grp-{gi}"),
                &ic::FOLDER,
                label,
                None,
                true,
                false,
                move |st, _| {
                    st.assign_tab_to_group(&tid_join, Some(&gid));
                },
            ));
        }
    }

    body = body
        .child(tab_menu_row(
            t,
            "ws-tab-ctx-new-win",
            &ic::APP_WINDOW,
            "Open in New Window",
            Some("Ctrl+Shift+N"),
            true,
            false,
            move |st, _| {
                st.open_new_workspace_window(Some(&tid_new_win));
            },
        ))
        .child(el().w_full().py(3.0).child(glass_divider(t)))
        .child(tab_menu_row(
            t,
            "ws-tab-ctx-others",
            &ic::CLOSE,
            "Close Other Tabs",
            None,
            !others.is_empty(),
            false,
            move |st, _| {
                st.close_workspace_tabs_many(others.clone(), Some(&tid_others_fb));
            },
        ))
        .child(tab_menu_row(
            t,
            "ws-tab-ctx-right",
            &ic::CHEVRON_RIGHT,
            "Close Tabs to the Right",
            None,
            !right.is_empty(),
            false,
            move |st, _| {
                st.close_workspace_tabs_many(right.clone(), Some(&tid_right_fb));
            },
        ))
        .child(tab_menu_row(
            t,
            "ws-tab-ctx-left",
            &ic::CHEVRON_LEFT,
            "Close Tabs to the Left",
            None,
            !left.is_empty(),
            false,
            move |st, _| {
                st.close_workspace_tabs_many(left.clone(), Some(&tid_left_fb));
            },
        ))
        .child(tab_menu_row(
            t,
            "ws-tab-ctx-all",
            &ic::CLOSE,
            "Close All Tabs",
            Some("Ctrl+Shift+W"),
            can_close_all,
            false,
            |st, _| {
                st.close_all_workspace_tabs();
            },
        ));

    if has_session {
        body = body
            .child(el().w_full().py(3.0).child(glass_divider(t)))
            .child(tab_menu_row(
                t,
                "ws-tab-ctx-archive",
                &ic::ARCHIVE,
                "Archive",
                None,
                true,
                false,
                move |st, _| {
                    st.archive_workspace_tab_session(&tid_arch);
                },
            ))
            .child(tab_menu_row(
                t,
                "ws-tab-ctx-delete",
                &ic::TRASH2,
                "Delete",
                None,
                true,
                true,
                move |st, _| {
                    st.request_delete_workspace_tab_session(&tid_del);
                },
            ));
    }

    // Render the top-bar tab context menu on a solid opaque popup surface (matching notifications)
    // and fix Rune's pin(left, top, right, bottom) argument order with dynamic viewport clamping.
    let menu_w = 232.0_f32;
    let est_h = if has_session { 310.0_f32 } else { 246.0_f32 };
    let vw = watchman_theme::viewport_width().max(320.0);
    let vh = watchman_theme::viewport_height().max(240.0);
    let card = watchman_kit::context_menu_surface(t, "ws-tab-ctx-menu", menu_w, 6.0, body);

    let clamped_x = menu.x.clamp(8.0, (vw - menu_w - 8.0).max(8.0));
    let clamped_y = menu.y.max(40.0).clamp(40.0, (vh - est_h - 8.0).max(40.0));

    Some(
        el().key("ws-tab-ctx-backdrop")
            .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
            .on_press(|st: &mut WatchmanState| st.ws_tabs.tab_context_menu = None)
            .child(
                el().pin(Some(clamped_x), Some(clamped_y), None, None)
                    .child(card),
            ),
    )
}

#[allow(clippy::too_many_arguments)]
fn tab_menu_row(
    t: &WatchmanTheme,
    key: &'static str,
    glyph: &'static Icon,
    label: &'static str,
    shortcut: Option<&'static str>,
    enabled: bool,
    danger: bool,
    on_press: impl Fn(&mut WatchmanState, &mut rune::Tx) + 'static,
) -> El {
    let icon_col = if !enabled {
        t.content_faint
    } else if danger {
        t.danger
    } else {
        t.content_muted
    };
    let text_col = if !enabled {
        t.content_faint
    } else if danger {
        t.danger
    } else {
        t.content
    };
    let mut r = row()
        .key(key)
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
                .gap(8.0)
                .min_w(0.0)
                .child(glass_icon(t, glyph, 13.0, icon_col))
                .child(text(label).font(typo::small()).color(text_col).truncate()),
        )
        .children(shortcut.map(|sc| {
            text(sc)
                .font(typo::badge())
                .color(t.content_faint)
        }));
    if enabled {
        r = r
            .hover(if danger {
                t.danger.alpha(0.14)
            } else {
                t.selection_subtle
            })
            .on_press(on_press);
    }
    r
}

#[allow(clippy::too_many_arguments)]
fn tab_menu_row_dyn(
    t: &WatchmanTheme,
    key: String,
    glyph: &'static Icon,
    label: String,
    shortcut: Option<&'static str>,
    enabled: bool,
    danger: bool,
    on_press: impl Fn(&mut WatchmanState, &mut rune::Tx) + 'static,
) -> El {
    let icon_col = if !enabled {
        t.content_faint
    } else if danger {
        t.danger
    } else {
        t.content_muted
    };
    let text_col = if !enabled {
        t.content_faint
    } else if danger {
        t.danger
    } else {
        t.content
    };
    let mut r = row()
        .key(key)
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
                .gap(8.0)
                .min_w(0.0)
                .child(glass_icon(t, glyph, 13.0, icon_col))
                .child(text(label).font(typo::small()).color(text_col).truncate()),
        )
        .children(shortcut.map(|sc| text(sc).font(typo::badge()).color(t.content_faint)));
    if enabled {
        r = r
            .hover(if danger {
                t.danger.alpha(0.14)
            } else {
                t.selection_subtle
            })
            .on_press(on_press);
    }
    r
}

/// Exact 1:1 `TabGroupMenu.tsx` anchored popover for Top-Bar Workspace Tab Groups.
pub fn tab_group_menu_overlay(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> Option<El> {
    if s.settings_open || s.page != Page::Workspace {
        return None;
    }
    let menu = s.ws_tabs.group_menu.clone()?;
    let group = s.find_tab_group(&menu.group_id)?.clone();

    let gid_new_tab = group.id.clone();
    let gid_new_win = group.id.clone();
    let gid_close = group.id.clone();
    let gid_ungroup = group.id.clone();
    let gid_delete = group.id.clone();

    let mut swatches = row()
        .key("ws-tgrp-swatches")
        .w_full()
        .py(4.0)
        .px(2.0)
        .justify_between()
        .center_y();
    for (ci, rgb) in TAB_GROUP_PALETTE.iter().enumerate() {
        let gid_c = group.id.clone();
        let selected = group.color_idx == ci;
        let col_swatch = Color::srgb_u8(rgb[0], rgb[1], rgb[2]);
        let mut dot = el()
            .key(format!("ws-tgrp-color-{ci}"))
            .role("button")
            .label(format!("Group color {ci}"))
            .size(18.0, 18.0)
            .radius(9.0)
            .clip_rounded(9.0)
            .fill(col_swatch)
            .on_press(move |st: &mut WatchmanState| st.set_tab_group_color(&gid_c, ci));
        if selected {
            dot = dot.border(2.0, t.content);
        } else {
            dot = dot.border(1.0, t.stroke);
        }
        swatches = swatches.child(dot);
    }

    let rename_row = row()
        .w_full()
        .gap(4.0)
        .center_y()
        .child(
            el().grow(1.0).min_w(0.0).child(glass_input(
                t,
                kit,
                "ws-tgrp-rename-input",
                &s.ws_tabs.group_rename_input,
                "Group name",
                None,
                |st: &mut WatchmanState| &mut st.ws_tabs.group_rename_input,
            )),
        )
        .child(
            el().key("ws-tgrp-rename-apply")
                .role("button")
                .label("Save group name")
                .help("Apply group name (Enter)")
                .size(28.0, 28.0)
                .center()
                .radius(dim::RADIUS_CHIP)
                .fill(t.content.alpha(0.08))
                .hover(t.selection)
                .on_press(|st: &mut WatchmanState| {
                    st.commit_tab_group_rename();
                })
                .child(glass_icon(t, &ic::CHECK, 13.0, t.content)),
        );

    let body = col()
        .w_full()
        .gap(2.0)
        .child(rename_row)
        .child(swatches)
        .child(el().w_full().py(3.0).child(glass_divider(t)))
        .child(tab_menu_row(
            t,
            "ws-tgrp-new-tab",
            &ic::SQUARE_PLUS,
            "New tab in group",
            Some("Ctrl+T"),
            true,
            false,
            move |st, _| {
                st.commit_tab_group_rename();
                st.new_tab_in_group(&gid_new_tab);
            },
        ))
        .child(tab_menu_row(
            t,
            "ws-tgrp-new-win",
            &ic::APP_WINDOW,
            "Move group to new window",
            None,
            true,
            false,
            move |st, _| {
                st.commit_tab_group_rename();
                st.move_tab_group_to_new_window(&gid_new_win);
            },
        ))
        .child(el().w_full().py(3.0).child(glass_divider(t)))
        .child(tab_menu_row(
            t,
            "ws-tgrp-close",
            &ic::CLOSE,
            "Close group",
            Some("Ctrl+W"),
            true,
            false,
            move |st, _| {
                st.close_tab_group(&gid_close);
            },
        ))
        .child(tab_menu_row(
            t,
            "ws-tgrp-ungroup",
            &ic::UNGROUP,
            "Ungroup",
            None,
            true,
            false,
            move |st, _| {
                st.ungroup_tab_group(&gid_ungroup);
            },
        ))
        .child(el().w_full().py(3.0).child(glass_divider(t)))
        .child(tab_menu_row(
            t,
            "ws-tgrp-delete",
            &ic::TRASH2,
            "Delete group",
            None,
            true,
            true,
            move |st, _| {
                st.close_tab_group(&gid_delete);
            },
        ));

    // Render the tab-group popover on a solid opaque surface with exact pin(left, top, None, None)
    // and viewport clamping so it never clips off the top or edges of the window.
    let menu_w = 252.0_f32;
    let est_h = 280.0_f32;
    let vw = watchman_theme::viewport_width().max(320.0);
    let vh = watchman_theme::viewport_height().max(240.0);
    let card = watchman_kit::context_menu_surface(t, "ws-tab-group-menu", menu_w, 8.0, body);

    let clamped_x = menu.x.clamp(8.0, (vw - menu_w - 8.0).max(8.0));
    let clamped_y = menu.y.max(40.0).clamp(40.0, (vh - est_h - 8.0).max(40.0));

    Some(
        el().key("ws-tab-group-backdrop")
            .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
            .on_press(|st: &mut WatchmanState| {
                st.commit_tab_group_rename();
                st.ws_tabs.group_menu = None;
            })
            .child(
                el().pin(Some(clamped_x), Some(clamped_y), None, None)
                    .child(card),
            ),
    )
}

#[cfg(test)]
mod tests {
    use crate::state::{ChatThread, Page, WatchmanState};
    use rune::{Env, Runtime};

    /// Verifies closing a Chat day tab via the titlebar X closes the tab without deleting history.
    /// Topic: tests
    #[test]
    fn titlebar_chat_tab_close_button_closes_tab_and_preserves_history() {
        // Initialize Chat titlebar state with two open day tabs via struct-update syntax.
        let mut st = WatchmanState {
            page: Page::Chat,
            active_chat: 1,
            chat_threads: vec![
                ChatThread {
                    id: "daily-2026-12-30".into(),
                    title: "Today · 2026-12-30".into(),
                    subtitle: "UMA".into(),
                    workspace_id: "personal".into(),
                    day_key: "2026-12-30".into(),
                    is_daily: true,
                    updated_at_unix: 200,
                    messages: Vec::new(),
                },
                ChatThread {
                    id: "daily-2026-12-29".into(),
                    title: "Yesterday · 2026-12-29".into(),
                    subtitle: "UMA".into(),
                    workspace_id: "personal".into(),
                    day_key: "2026-12-29".into(),
                    is_daily: true,
                    updated_at_unix: 100,
                    messages: Vec::new(),
                },
            ],
            ..WatchmanState::default()
        };
        st.uma.open_chat_tabs = vec!["daily-2026-12-30".into(), "daily-2026-12-29".into()];

        let mut rt = Runtime::new(st, crate::shell::view, (1280.0, 800.0), Env::new(true, 1.0));
        rt.frame(0.0);
        assert!(rt.find("tb-chat-thread-close-1").is_some(), "close button must render on day tab");
        rt.click("tb-chat-thread-close-1");
        rt.frame(0.016);
        assert_eq!(rt.state.uma.open_chat_tabs, vec!["daily-2026-12-30"]);
        assert_eq!(rt.state.chat_threads.len(), 2, "thread history must remain intact");
    }
}
