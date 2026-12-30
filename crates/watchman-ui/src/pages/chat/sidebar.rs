//! UMA Chat Left Sidebar (`ChatSidebar.tsx` + `ChatWorkspaces.tsx`):
//! Workspace switcher popover (`Personal` + custom memory spaces), `+ New chat`,
//! live search, day-grouped history (`Today` / `Earlier`) with Today's Daily UMA thread pinned,
//! inline rename & delete, styled in global neumorphic glass (`neu_raised` / `neu_outset`).

#![forbid(unsafe_code)]

use rune::{El, Key, ScrollSpec, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_icons as ic;
use watchman_kit::{
    badge, glass_divider, glass_icon, glass_input, glass_popover, icon_button, menu_divider,
    menu_header, neu_outset, neu_raised, with_glass_pressed_edge,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::{ChatSidePane, ChatThread, UmaPopover, WatchmanState};

/// Renders the UMA Chat sidebar with workspace switcher, search, and calendar-grouped daily/custom threads.
/// Topic: chat day tabs
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let q = s.studio.chat_search.text.trim().to_ascii_lowercase();
    let active_ws = s
        .uma
        .workspaces
        .iter()
        .find(|w| w.id == s.uma.active_workspace_id)
        .or_else(|| s.uma.workspaces.first());
    let ws_name = active_ws.map(|w| w.name.as_str()).unwrap_or("Personal");

    // ── Workspace switcher popover (`ChatWorkspaces.tsx`) ──
    let mut ws_menu = col()
        .w_full()
        .padding(6.0)
        .gap(2.0)
        .child(menu_header(t, "CHAT WORKSPACES"));
    for ws in &s.uma.workspaces {
        let wid = ws.id.clone();
        let wid_rm = ws.id.clone();
        let active = ws.id == s.uma.active_workspace_id;
        let can_rm = ws.id != "personal";
        ws_menu = ws_menu.child(
            row()
                .key(format!("uma-ws-{}", ws.id))
                .w_full()
                .center_y()
                .gap(4.0)
                .child(
                    row()
                        .key(format!("uma-ws-pick-{}", ws.id))
                        .role("button")
                        .label(ws.name.clone())
                        .grow(1.0)
                        .min_w(0.0)
                        .h(28.0)
                        .px(8.0)
                        .gap(6.0)
                        .center_y()
                        .radius(6.0)
                        .hover(t.selection_subtle)
                        .on_press(move |st: &mut WatchmanState| {
                            st.uma.active_workspace_id = wid.clone();
                            st.uma.active_popover = None;
                        })
                        .child(glass_icon(
                            t,
                            if active { &ic::CHECK } else { &ic::FOLDER },
                            12.0,
                            if active { t.accent } else { t.content_faint },
                        ))
                        .child(
                            text(ws.name.clone())
                                .font(typo::small())
                                .color(if active { t.content } else { t.content_secondary })
                                .truncate(),
                        ),
                )
                .children(can_rm.then(|| {
                    icon_button(
                        t,
                        format!("uma-ws-rm-{}", ws.id),
                        &ic::TRASH2,
                        "Remove workspace",
                        22.0,
                        false,
                        false,
                        move |st: &mut WatchmanState| st.uma_remove_workspace(&wid_rm),
                    )
                })),
        );
    }
    ws_menu = ws_menu.child(menu_divider(t));
    if s.uma.adding_workspace {
        ws_menu = ws_menu.child(
            row()
                .w_full()
                .gap(4.0)
                .center_y()
                .child(el().grow(1.0).child(glass_input(
                    t,
                    kit,
                    "uma-ws-new-in",
                    &s.uma.new_workspace_input,
                    "Workspace name…",
                    None,
                    |st: &mut WatchmanState| &mut st.uma.new_workspace_input,
                )))
                .child(icon_button(
                    t,
                    "uma-ws-new-ok",
                    &ic::CHECK,
                    "Create workspace",
                    24.0,
                    true,
                    false,
                    |st: &mut WatchmanState| st.uma_add_workspace(),
                )),
        );
    } else {
        ws_menu = ws_menu.child(
            row()
                .key("uma-ws-add-btn")
                .role("button")
                .label("New workspace")
                .w_full()
                .h(28.0)
                .px(8.0)
                .gap(6.0)
                .center_y()
                .radius(6.0)
                .hover(t.selection_subtle)
                .on_press(|st: &mut WatchmanState| st.uma.adding_workspace = true)
                .child(glass_icon(t, &ic::PLUS, 12.5, t.content_secondary))
                .child(text("New workspace").font(typo::small()).color(t.content_secondary)),
        );
    }

    let ws_open = s.uma.active_popover == Some(UmaPopover::Workspace);
    let trigger_base = row()
        .key("uma-ws-trigger")
        .role("button")
        .label("Switch Chat workspace")
        .help("Switch Chat workspace (separate memory space)")
        .w(122.0)
        .max_w(122.0)
        .h(26.0)
        .px(5.0)
        .gap(4.0)
        .center_y()
        .clip_x()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .hover(t.selection_subtle)
        .on_press(|st: &mut WatchmanState| st.uma.toggle_popover(UmaPopover::Workspace))
        .child(glass_icon(t, &ic::SPARKLES, 12.5, t.accent))
        .child(
            el().grow(1.0).min_w(0.0).clip_x().child(
                text(ws_name.to_string())
                    .font(typo::label())
                    .color(t.content)
                    .truncate(),
            ),
        )
        .child(glass_icon(t, &ic::CHEVRONS_UP_DOWN, 11.5, t.content_faint));

    let trigger = if ws_open {
        with_glass_pressed_edge(trigger_base, t, dim::RADIUS_CHIP)
    } else {
        trigger_base
    };

    let ws_picker = glass_popover(
        "uma-ws-pop",
        t,
        kit,
        overlays,
        ws_open,
        Placement::BottomStart,
        228.0,
        trigger,
        ws_menu,
        |st: &mut WatchmanState| {
            st.uma.active_popover = None;
            st.uma.adding_workspace = false;
        },
    );

    // Exact WorkspaceSidebar 40px header parity:
    // - Rail open -> [Notes] [Browser] [Terminal] [Refresh] [+ New chat] sit right here in the sidebar header!
    // - Rail folded -> Back / Forward / Expand Rail visit bar sits here (actions move to TitleBar right).
    let header_right = if s.rail_open {
        row()
            .key("chat-title-actions")
            .center_y()
            .gap(1.0)
            .children(s.notes_enabled.then(|| {
                icon_button(
                    t,
                    "chat-act-notes",
                    &ic::FILE_TEXT,
                    "Open Notes tab",
                    22.0,
                    s.uma.side_pane == ChatSidePane::Notes,
                    false,
                    |st: &mut WatchmanState| st.open_chat_notes_pane(),
                )
            }))
            .child(icon_button(
                t,
                "chat-act-browser",
                &ic::APP_WINDOW,
                "New Watchman Browser tab (screenshots attach to Chat)",
                22.0,
                matches!(s.uma.side_pane, ChatSidePane::Browser(_)),
                false,
                |st: &mut WatchmanState| st.open_chat_browser_pane(None),
            ))
            .child(icon_button(
                t,
                "chat-act-term",
                &ic::TERMINAL,
                "Open Watchman Terminal tab",
                22.0,
                matches!(s.uma.side_pane, ChatSidePane::Terminal(_)),
                false,
                |st: &mut WatchmanState| st.open_chat_terminal_pane(None),
            ))
            .child(icon_button(
                t,
                "chat-refresh-btn",
                &ic::REFRESH,
                "Sync UMA feed & briefings",
                22.0,
                s.uma.feed_loading,
                false,
                |st: &mut WatchmanState| st.refresh_uma_chat(),
            ))
            .child(icon_button(
                t,
                "chat-new-btn",
                &ic::PLUS,
                "New chat",
                22.0,
                false,
                false,
                |st: &mut WatchmanState| {
                    st.uma.side_pane = ChatSidePane::None;
                    st.new_chat();
                },
            ))
    } else {
        row()
            .key("chat-visit-nav")
            .center_y()
            .gap(2.0)
            .child(icon_button(
                t,
                "chat-nav-back",
                &ic::CHEVRON_LEFT,
                "Back",
                22.0,
                false,
                false,
                |st: &mut WatchmanState| st.go_back(),
            ))
            .child(icon_button(
                t,
                "chat-nav-fwd",
                &ic::CHEVRON_RIGHT,
                "Forward",
                22.0,
                false,
                false,
                |st: &mut WatchmanState| st.go_forward(),
            ))
            .child(icon_button(
                t,
                "chat-nav-expand-rail",
                &ic::PANEL_LEFT,
                "Toggle Projects Sidebar (Ctrl+B)",
                22.0,
                false,
                false,
                |st: &mut WatchmanState| st.rail_open = true,
            ))
    };

    let header = row()
        .key("chat-rail-header")
        .w_full()
        .h(dim::TITLEBAR_H)
        .px(8.0)
        .gap(4.0)
        .center_y()
        .justify_between()
        .window_drag()
        .child(el().w(122.0).max_w(122.0).clip_x().child(ws_picker))
        .child(header_right);

    let search_wrap = col().w_full().px(8.0).py(8.0).child(glass_input(
        t,
        kit,
        "chat-search-in",
        &s.studio.chat_search,
        "Search conversations…",
        Some(&ic::SEARCH),
        |st: &mut WatchmanState| &mut st.studio.chat_search,
    ));

    let today_key = s.uma.feed_date.as_str();
    let matching: Vec<(usize, &ChatThread)> = s
        .chat_threads
        .iter()
        .enumerate()
        .filter(|(_, th)| th.workspace_id == s.uma.active_workspace_id || th.workspace_id.is_empty())
        .filter(|(_, th)| {
            q.is_empty()
                || th.title.to_ascii_lowercase().contains(&q)
                || th.subtitle.to_ascii_lowercase().contains(&q)
                || th
                    .messages
                    .iter()
                    .any(|m| m.markdown.to_ascii_lowercase().contains(&q))
        })
        .collect();

    // Group saved conversations accurately by calendar day (`chatDays.ts`: Today, Yesterday,
    // Previous 7 days, Previous 30 days, Earlier) so old daily streams never pile into TODAY.
    const BUCKETS: [&str; 5] = [
        "TODAY",
        "YESTERDAY",
        "PREVIOUS 7 DAYS",
        "PREVIOUS 30 DAYS",
        "EARLIER",
    ];
    let mut grouped: [Vec<(usize, &ChatThread)>; 5] = Default::default();
    for (idx, th) in &matching {
        let bucket = crate::state::chat_days::chat_day_bucket(&th.day_key, today_key);
        let slot = BUCKETS.iter().position(|&b| b == bucket).unwrap_or(4);
        grouped[slot].push((*idx, *th));
    }

    let mut list = col()
        .key("chat-thread-list")
        .grow(1.0)
        .min_h(0.0)
        .scroll(ScrollSpec::default())
        .padding(10.0)
        .gap(8.0);

    if matching.is_empty() {
        list = list.child(
            col().padding(12.0).gap(4.0).child(
                text("No matching conversations")
                    .font(typo::small())
                    .color(t.content_faint),
            ),
        );
    } else {
        let mut first_section = true;
        for (bi, items) in grouped.into_iter().enumerate() {
            if items.is_empty() {
                continue;
            }
            let hdr = el().px(4.0).child(
                text(BUCKETS[bi])
                    .font(typo::section_title())
                    .color(t.content_faint),
            );
            list = list.child(if first_section { hdr } else { hdr.pt(6.0) });
            first_section = false;
            for (idx, th) in items {
                list = list.child(thread_card(s, t, kit, idx, th));
            }
        }
    }

    col()
        .key("chat-sidebar")
        .w(dim::WORKSPACE_SIDEBAR_W)
        .min_w(dim::WORKSPACE_SIDEBAR_W)
        .max_w(dim::WORKSPACE_SIDEBAR_W)
        .h_full()
        .clip_x()
        .fill(t.sidebar_bg)
        .child(header)
        .child(glass_divider(t))
        .child(search_wrap)
        .child(glass_divider(t))
        .child(list)
}

/// Renders a single chat thread row in the sidebar with open-tab click, rename, and delete/clear actions.
/// Topic: chat day tabs
fn thread_card(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    idx: usize,
    thread: &ChatThread,
) -> El {
    let active = idx == s.active_chat && s.uma.side_pane == ChatSidePane::None;
    let is_renaming = s.uma.renaming_thread_id.as_deref() == Some(thread.id.as_str());
    let tid_rename = thread.id.clone();
    let title_for_rename = thread.title.clone();
    let tid_del = thread.id.clone();

    let inner = if is_renaming {
        row()
            .w_full()
            .padding(8.0)
            .gap(4.0)
            .center_y()
            .child(
                el().grow(1.0)
                    .on_key(|st: &mut WatchmanState, ev, _| {
                        if ev.key == Key::Enter {
                            st.uma_commit_rename_thread();
                            return true;
                        }
                        if ev.key == Key::Escape {
                            st.uma.renaming_thread_id = None;
                            return true;
                        }
                        false
                    })
                    .child(glass_input(
                        t,
                        kit,
                        "chat-rename-in",
                        &s.uma.rename_thread_input,
                        "Chat title…",
                        None,
                        |st: &mut WatchmanState| &mut st.uma.rename_thread_input,
                    )),
            )
            .child(icon_button(
                t,
                "chat-rename-ok",
                &ic::CHECK,
                "Save title",
                22.0,
                true,
                false,
                |st: &mut WatchmanState| st.uma_commit_rename_thread(),
            ))
    } else {
        let msg_count = thread.messages.len();
        let sub = if thread.is_daily {
            let cards = s.uma.visible_cards_for_day(&thread.day_key).len();
            format!("{cards} cards · {msg_count} msgs")
        } else if msg_count > 0 {
            format!("{msg_count} messages")
        } else {
            thread.subtitle.clone()
        };

        row()
            .key(format!("chat-thread-{idx}"))
            .role("button")
            .label(thread.title.clone())
            .w_full()
            .padding(10.0)
            .gap(6.0)
            .center_y()
            .hover(t.selection_subtle)
            // Clicking any day or chat in the sidebar opens/focuses its top-bar tab immediately.
            .on_press(move |st: &mut WatchmanState| {
                st.open_chat_thread_tab(idx);
            })
            .child(
                col()
                    .grow(1.0)
                    .min_w(0.0)
                    .gap(3.0)
                    .child(
                        row()
                            .w_full()
                            .gap(5.0)
                            .center_y()
                            .children(thread.is_daily.then(|| badge(t, "UMA", t.accent)))
                            .child(
                                text(thread.title.clone())
                                    .font(typo::label())
                                    .color(if active { t.content } else { t.content_secondary })
                                    .truncate(),
                            ),
                    )
                    .child(
                        text(sub)
                            .font(typo::small())
                            .color(t.content_faint)
                            .truncate(),
                    ),
            )
            .children(active.then(|| {
                row()
                    .shrink_by(0.0)
                    .gap(2.0)
                    .child(icon_button(
                        t,
                        format!("chat-ren-{idx}"),
                        &ic::PEN_LINE,
                        "Rename conversation",
                        20.0,
                        false,
                        false,
                        move |st: &mut WatchmanState| {
                            st.uma.renaming_thread_id = Some(tid_rename.clone());
                            st.uma.rename_thread_input = rune::TextEdit::new(&title_for_rename);
                        },
                    ))
                    .child(icon_button(
                        t,
                        format!("chat-del-{idx}"),
                        &ic::TRASH2,
                        if thread.is_daily {
                            "Clear today's messages"
                        } else {
                            "Delete conversation"
                        },
                        20.0,
                        false,
                        false,
                        move |st: &mut WatchmanState| st.uma_delete_thread(&tid_del),
                    ))
            }))
    };

    if active {
        neu_raised(inner, t, 10.0)
    } else {
        neu_outset(inner, t, 10.0)
    }
}

#[cfg(test)]
mod tests {
    use crate::state::{ChatThread, Page, WatchmanState};
    use rune::{Env, Runtime};

    /// Verifies Chat sidebar renders both Today and Yesterday threads without dropping old days.
    /// Topic: tests
    #[test]
    fn chat_sidebar_renders_today_and_yesterday_day_threads() {
        let (today, _) = watchman_engine::current_date_and_slot();
        // Initialize Chat sidebar state with Today and Yesterday threads via struct-update syntax.
        let ws_id = "personal".to_string();
        let st = WatchmanState {
            page: Page::Chat,
            rail_open: true,
            chat_threads: vec![
                ChatThread {
                    id: format!("daily-{today}"),
                    title: format!("Today · {today}"),
                    subtitle: "UMA".into(),
                    workspace_id: ws_id.clone(),
                    day_key: today,
                    is_daily: true,
                    updated_at_unix: 200,
                    messages: Vec::new(),
                },
                ChatThread {
                    id: "daily-2026-12-29".into(),
                    title: "Yesterday · 2026-12-29".into(),
                    subtitle: "UMA".into(),
                    workspace_id: ws_id,
                    day_key: "2026-12-29".into(),
                    is_daily: true,
                    updated_at_unix: 100,
                    messages: Vec::new(),
                },
            ],
            ..WatchmanState::default()
        };
        let mut rt = Runtime::new(st, crate::shell::view, (1280.0, 800.0), Env::new(true, 1.0));
        rt.frame(0.0);
        // Verify both Today and Yesterday cards render and clicking Yesterday opens its top-bar tab.
        assert!(rt.find("chat-thread-0").is_some(), "Today thread card must render");
        assert!(rt.find("chat-thread-1").is_some(), "Yesterday thread card must render");
        rt.click("chat-thread-1");
        rt.frame(0.016);
        assert_eq!(rt.state.active_chat, 1);
        assert!(rt.state.uma.open_chat_tabs.iter().any(|id| id == "daily-2026-12-29"));
    }
}
