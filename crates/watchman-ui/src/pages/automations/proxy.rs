//! 1:1 `ProxyEditor.tsx` + `ConsoleChat.tsx` (`ProxyChat`) + `ProjectDocs.tsx`:
//! - Header with `Chat` | `Settings` segmented tabs, On/Off switch, Project picker/name +
//!   Open Folder button, `Remove`, and `Save` / `Create` / `Reset` / `Cancel`
//! - **Chat view**: live `owner/feed` conversation, `Waiting on you` Decision Cards (Approve,
//!   Dismiss, Ask Proxy, Revise with note, PIN), and compact Session-style Composer with
//!   `+` Proxy mode (`Brief & PRD` vs `Decisions`), Engine model picker, Voice dictation mic,
//!   and Hand / Help block!
//! - **Settings view**: Triggers (4-way Authority level + Forward-all tool calls toggle),
//!   Instructions (`PROXY_GUIDELINES`, About, Goals, Standing rules), Model summary,
//!   Documents (`ProjectDocs`: Synopsis, PRD with 24k editor, Roadmap items with statuses),
//!   and Session (`Write a handoff`, `Watch the agent`).

#![forbid(unsafe_code)]

use rune::{Color, El, Key, ScrollSpec, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::{
    PRD_MAX_CHARS, PROXY_GUIDELINES, ROADMAP_STATUSES, authority_from_decision, authority_hint,
    authority_label, project_short_label, same_project_ref,
};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, ai_thinking_card, badge, button, chip_button, dropdown_trigger,
    glass_box, glass_card, glass_divider, glass_icon, glass_input, glass_popover, glass_textarea,
    icon_button, menu_divider, menu_header, menu_item, neu_inset, neu_outset, neu_raised,
    neu_thinking_dots_inline, settings_group, settings_row, status_dot, toggle_switch,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::pages::settings_agents::{MANTHAN_TAB, build_cli_tabs, cli_tab_title};
use crate::pages::workspace::composer::voice_controls;
use crate::state::WatchmanState;

const AUTHORITY_SHORT: [(u8, &str); 4] = [
    (0, "Off"),
    (1, "1 · Supervised"),
    (2, "2 · Auto-edits"),
    (3, "3 · Full access"),
];

/// Renders the per-project Proxy editor panel (header controls, Chat/Settings tabs, and actions).
/// Topic: automations ui
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let d = &s.auto.proxy_draft;
    let is_new = d.is_new;
    let show_chat = !is_new && s.auto.proxy_chat_open;
    let on = d.mode != "off" && !d.paused;
    let proj_lbl = if d.project.is_empty() {
        "Choose project".to_string()
    } else {
        project_short_label(&d.project)
    };

    // ── Header (1:1 `EditorFrame`) ────────────────────────────────────────
    let chat_settings_tabs = (!is_new).then(|| {
        neu_inset(
            row()
                .key("proxy-view-tabs")
                .padding(3.0)
                .gap(3.0)
                .child(view_tab(
                    t,
                    "proxy-tab-chat",
                    "Chat",
                    &ic::MESSAGE_SQUARE,
                    show_chat,
                    |st: &mut WatchmanState| {
                        st.auto.proxy_chat_open = true;
                        let p = st.auto.proxy_draft.project.clone();
                        st.refresh_proxy_chat(&p);
                    },
                ))
                .child(view_tab(
                    t,
                    "proxy-tab-settings",
                    "Settings",
                    &ic::SETTINGS,
                    !show_chat,
                    |st: &mut WatchmanState| st.auto.proxy_chat_open = false,
                )),
            t,
            9.0,
        )
    });

    let save_actions = (!show_chat || d.dirty).then(|| {
        row()
            .center_y()
            .gap(6.0)
            .children(s.auto.save_note.as_ref().map(|m| {
                text(m.clone()).font(typo::small()).color(t.sage)
            }))
            .children(is_new.then(|| {
                button(
                    t,
                    "proxy-cancel-btn",
                    "Cancel",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::CLOSE),
                    None,
                    None,
                    |st: &mut WatchmanState| st.open_builtin_selection(None),
                )
            }))
            .children((!is_new && d.dirty).then(|| {
                let p = d.project.clone();
                button(
                    t,
                    "proxy-reset-btn",
                    "Reset",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::ROTATE_CCW),
                    None,
                    None,
                    move |st: &mut WatchmanState| st.load_proxy_draft(&p),
                )
            }))
            .child(button(
                t,
                "proxy-save-btn",
                if s.auto.saving {
                    "Saving…"
                } else if is_new {
                    "Create"
                } else {
                    "Save"
                },
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(if is_new { &ic::PLUS } else { &ic::CHECK }),
                None,
                None,
                |st: &mut WatchmanState| st.save_proxy_draft_action(),
            ))
    });

    let project_slot = if is_new {
        let trigger = row()
            .key("proxy-proj-pick-btn")
            .role("button")
            .label(proj_lbl.clone())
            .h(26.0)
            .px(8.0)
            .center_y()
            .gap(6.0)
            .radius(dim::RADIUS_CHIP)
            .fill(t.content.alpha(0.05))
            .border(t.hair, t.stroke)
            .hover(t.selection_subtle)
            .on_press(|st: &mut WatchmanState| {
                st.auto.proxy_draft.project_dd_open = !st.auto.proxy_draft.project_dd_open;
            })
            .child(text(proj_lbl.clone()).font(typo::small()).color(t.content))
            .child(glass_icon(t, &ic::CHEVRON_DOWN, 12.0, t.content_muted));

        let candidates = s.automation_project_folders();
        let mut list = col()
            .w_full()
            .max_h(280.0)
            .scroll(ScrollSpec::default())
            .padding(4.0)
            .gap(2.0);
        for (pi, (name, path)) in candidates.iter().enumerate() {
            let p_cl = path.clone();
            let active = !d.project.is_empty() && same_project_ref(&d.project, path);
            let already = s
                .auto
                .proxy_config
                .briefs
                .iter()
                .any(|b| same_project_ref(&b.project, path));
            list = list.child(menu_item(
                t,
                format!("proxy-proj-opt-{pi}"),
                name.clone(),
                Some(path.as_str()),
                Some(&ic::FOLDER),
                active,
                false,
                already.then_some("Added"),
                move |st: &mut WatchmanState| {
                    st.auto.proxy_draft.project = p_cl.clone();
                    st.auto.proxy_draft.project_dd_open = false;
                    st.auto.proxy_draft.dirty = true;
                },
            ));
        }
        list = list.child(menu_divider(t)).child(menu_item(
            t,
            "proxy-proj-browse",
            "Browse folder…",
            Some("Choose any folder on this computer"),
            Some(&ic::PLUS),
            false,
            true,
            None,
            |st: &mut WatchmanState| st.browse_automation_folder(false),
        ));
        glass_popover(
            "proxy-proj-pop",
            t,
            kit,
            overlays,
            d.project_dd_open,
            Placement::BottomStart,
            300.0,
            trigger,
            list,
            |st: &mut WatchmanState| st.auto.proxy_draft.project_dd_open = false,
        )
    } else {
        let open_dir = d.project.clone();
        row()
            .center_y()
            .gap(6.0)
            .child(text(proj_lbl).font(typo::label()).color(t.content))
            .children((!open_dir.is_empty()).then(|| {
                icon_button(
                    t,
                    "proxy-open-folder",
                    &ic::FOLDER,
                    "Open project folder",
                    24.0,
                    false,
                    false,
                    move |_: &mut WatchmanState| {
                        let _ = watchman_engine::open_folder_in_explorer(&open_dir);
                    },
                )
            }))
    };

    let remove_proj = d.project.clone();
    // Wrap Proxy header rows with `min_w(0.0)` so tabs, Save, Project Board, and Remove never clip.
    let header = col()
        .w_full()
        .min_w(0.0)
        .px(24.0)
        .pt(16.0)
        .pb(12.0)
        .gap(10.0)
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .flex_wrap()
                .center_y()
                .justify_between()
                .gap(12.0)
                .child(text("Proxy").font(typo::page_title()).color(t.content))
                .child(
                    row()
                        .min_w(0.0)
                        .flex_wrap()
                        .center_y()
                        .gap(8.0)
                        .children(chat_settings_tabs)
                        .children(save_actions),
                ),
        )
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .flex_wrap()
                .center_y()
                .justify_between()
                .gap(10.0)
                .child(
                    row()
                        .min_w(0.0)
                        .flex_wrap()
                        .center_y()
                        .gap(8.0)
                        .child(toggle_switch(
                            t,
                            "proxy-enabled-sw",
                            "Proxy enabled",
                            on,
                            |st: &mut WatchmanState| {
                                let cur_on = st.auto.proxy_draft.mode != "off"
                                    && !st.auto.proxy_draft.paused;
                                if !st.auto.proxy_draft.is_new {
                                    let proj = st.auto.proxy_draft.project.clone();
                                    st.toggle_proxy_card_action(proj, !cur_on);
                                } else {
                                    st.auto.proxy_draft.paused = cur_on;
                                    if !cur_on && st.auto.proxy_draft.mode == "off" {
                                        st.auto.proxy_draft.mode =
                                            st.auto.proxy_draft.last_active_mode.clone();
                                    }
                                    st.auto.proxy_draft.dirty = true;
                                }
                            },
                        ))
                        .child(
                            text(if on { "On" } else { "Off" })
                                .font(typo::small())
                                .color(if on { t.sage } else { t.content_muted }),
                        )
                        .child(el().w(1.0).h(12.0).fill(t.stroke))
                        .child(project_slot),
                )
                // Allow Project Board and Remove action buttons to wrap cleanly inside narrow panes.
                .children((!is_new).then(|| {
                    let board_proj = d.project.clone();
                    row()
                        .min_w(0.0)
                        .flex_wrap()
                        .center_y()
                        .gap(6.0)
                        .child(button(
                            t,
                            "proxy-open-board-btn",
                            "Project Board",
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            Some(&ic::MESSAGE_SQUARE),
                            None,
                            Some("Open this project's isolated Project Board (shared with Proxy, Auditor, Insi & Subagents)"),
                            move |st: &mut WatchmanState| st.open_project_board_for(&board_proj),
                        ))
                        .child(button(
                            t,
                            "proxy-remove-btn",
                            "Remove",
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            Some(&ic::TRASH2),
                            None,
                            Some("Stop the proxy watching this project"),
                            move |st: &mut WatchmanState| {
                                st.remove_proxy_project_action(remove_proj.clone());
                            },
                        ))
                })),
        );

    let body = if show_chat {
        proxy_chat_view(s, t, kit, overlays)
    } else {
        proxy_settings_view(s, t, kit, overlays)
    };

    // Clip outer Proxy editor column horizontally so content stays inside pane bounds.
    col()
        .key("proxy-editor")
        .grow(1.0)
        .min_w(0.0)
        .h_full()
        .clip_x()
        .child(header)
        .child(glass_divider(t))
        .child(body)
}

/* ── Proxy Chat (`ConsoleChat.tsx` `ProxyChat` 1:1) ─────────────────────── */

fn proxy_chat_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let chat = &s.auto.proxy_chat;

    // 1. Single unified scrolling conversation stream (messages + waiting decision cards together)
    let mut stream = col().w_full().max_w(860.0).gap(10.0);

    if chat.feed.is_empty() && chat.pending_cards.is_empty() {
        stream = stream.child(
            col()
                .w_full()
                .py(28.0)
                .center()
                .gap(6.0)
                .child(glass_icon(t, &ic::LOCK, 22.0, t.content_faint))
                .child(
                    text("No proxy messages yet for this project.")
                        .font(typo::body())
                        .color(t.content_muted),
                )
                .child(
                    text("Share your plan, PRD, or roadmap — or switch to Decisions mode to ask why the proxy acted.")
                        .font(typo::small())
                        .color(t.content_faint)
                        .wrap(),
                ),
        );
    } else {
        for (i, post) in chat.feed.iter().enumerate() {
            let is_owner = post.by == "owner";
            let is_sys = post.kind == "processing" || post.kind == "proxy" || post.kind == "idle";
            let is_question = post.kind == "question" && !is_owner;
            if is_sys {
                let processing = post.kind == "processing";
                stream = stream.child(
                    row()
                        .key(format!("proxy-post-{i}"))
                        .w_full()
                        .px(12.0)
                        .py(6.0)
                        .gap(8.0)
                        .center_y()
                        .radius(6.0)
                        .fill(t.content.alpha(0.03))
                        .children(processing.then(|| {
                            neu_thinking_dots_inline(t, s.thinking_anim_secs, t.content, 8.0)
                        }))
                        .child(
                            text(if post.text.is_empty() {
                                "The proxy is working on it…".to_string()
                            } else {
                                post.text.clone()
                            })
                            .font(typo::small())
                            .color(t.content_muted)
                            .w_full()
                            .wrap(),
                        ),
                );
            } else {
                let msg_box = col()
                    .key(format!("proxy-post-{i}"))
                    .w_full()
                    .padding(12.0)
                    .gap(4.0)
                    .child(
                        text(if is_owner {
                            "You"
                        } else if is_question {
                            "Question from the proxy"
                        } else {
                            "Proxy"
                        })
                        .font(typo::badge())
                        .color(if is_owner || is_question {
                            t.content
                        } else {
                            t.content_faint
                        }),
                    )
                    .child(
                        text(post.text.clone())
                            .font(typo::body())
                            .color(t.content)
                            .w_full()
                            .wrap(),
                    );
                stream = stream.child(if is_owner {
                    neu_raised(msg_box, t, 12.0)
                } else {
                    neu_outset(msg_box, t, 12.0)
                });
            }
        }
    }

    // Live Proxy Thinking Card while sending / processing a reply
    if chat.sending {
        stream = stream.child(ai_thinking_card(
            t,
            "proxy-thinking-card",
            &ic::BOT,
            "Proxy",
            "Thinking and updating project brief…",
            None,
            None,
            s.thinking_anim_secs,
        ));
    }

    // Inline pending decision cards inside the SAME single scroll stream (never pinned to footer)
    if !chat.pending_cards.is_empty() {
        let mut cards_col = col()
            .key("proxy-waiting-cards")
            .w_full()
            .pt(6.0)
            .gap(8.0)
            .child(
                text(format!("WAITING ON YOU · {}", chat.pending_cards.len()))
                    .font(typo::section_title())
                    .color(t.content_faint),
            );
        for (ci, card) in chat.pending_cards.iter().enumerate() {
            let tok_app = card.token.clone();
            let tok_dis = card.token.clone();
            let tok_info = card.token.clone();
            let tok_rev = card.token.clone();
            let tok_send_rev = card.token.clone();
            let revising = chat.revise_token.as_deref() == Some(card.token.as_str());

            cards_col = cards_col.child(glass_card(
                t,
                col()
                    .key(format!("proxy-card-{ci}"))
                    .w_full()
                    .padding(12.0)
                    .gap(6.0)
                    .child(
                        row()
                            .w_full()
                            .center_y()
                            .justify_between()
                            .gap(8.0)
                            .child(
                                text(card.title.clone())
                                    .font(typo::label())
                                    .color(t.content)
                                    .truncate(),
                            )
                            .child(badge(
                                t,
                                format!("sev {}", card.severity),
                                if card.severity >= 4 { t.danger } else { t.accent },
                            )),
                    )
                    .children((!card.detail.is_empty()).then(|| {
                        text(card.detail.clone())
                            .font(typo::small())
                            .color(t.content_secondary)
                            .w_full()
                            .wrap()
                    }))
                    .children((!card.proxy_note.is_empty()).then(|| {
                        text(format!("Proxy note: {}", card.proxy_note))
                            .font(typo::small())
                            .color(t.accent)
                            .w_full()
                            .wrap()
                    }))
                    .children(card.pin_required.then(|| {
                        glass_input(
                            t,
                            kit,
                            format!("proxy-card-pin-{ci}"),
                            &chat.pin_input,
                            "Owner PIN required",
                            Some(&ic::KEY),
                            |st: &mut WatchmanState| &mut st.auto.proxy_chat.pin_input,
                        )
                    }))
                    .children(revising.then(|| {
                        row()
                            .w_full()
                            .gap(6.0)
                            .child(el().grow(1.0).min_w(0.0).child(glass_input(
                                t,
                                kit,
                                format!("proxy-card-rev-in-{ci}"),
                                &chat.revise_note,
                                "Tell the agent what to do differently…",
                                None,
                                |st: &mut WatchmanState| &mut st.auto.proxy_chat.revise_note,
                            )))
                            .child(button(
                                t,
                                format!("proxy-card-rev-send-{ci}"),
                                "Send",
                                ButtonKind::Primary,
                                ButtonSize::Xs,
                                None,
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.decide_proxy_card_action(tok_send_rev.clone(), "change");
                                },
                            ))
                    }))
                    .child(
                        row()
                            .gap(6.0)
                            .child(button(
                                t,
                                format!("proxy-card-approve-{ci}"),
                                "Approve",
                                ButtonKind::Primary,
                                ButtonSize::Xs,
                                Some(&ic::CHECK),
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.decide_proxy_card_action(tok_app.clone(), "approve");
                                },
                            ))
                            .child(button(
                                t,
                                format!("proxy-card-dismiss-{ci}"),
                                "Dismiss",
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                Some(&ic::CLOSE),
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.decide_proxy_card_action(tok_dis.clone(), "dismiss");
                                },
                            ))
                            .child(button(
                                t,
                                format!("proxy-card-revise-{ci}"),
                                "Revise",
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                Some(&ic::PEN_LINE),
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.auto.proxy_chat.revise_token = Some(tok_rev.clone());
                                },
                            ))
                            .child(button(
                                t,
                                format!("proxy-card-info-{ci}"),
                                "What is it?",
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                Some(&ic::HELP_CIRCLE),
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.decide_proxy_card_action(tok_info.clone(), "info");
                                },
                            )),
                    ),
            ));
        }
        stream = stream.child(cards_col);
    }

    let feed_scroll = col()
        .key("proxy-chat-feed")
        .grow(1.0)
        .min_h(0.0)
        .w_full()
        .scroll(ScrollSpec::default())
        .items_center()
        .px(24.0)
        .py(16.0)
        .child(stream);

    // 2. Exact Session-style Composer (`glass_box` 860px dock):
    //    - Top-right corner inside input box: `?` Voice Help Blob (`help_tooltip`, identical to Session Chat)
    //    - Bottom-left: `+` Proxy Mode popover (`Brief & PRD` | `Decisions`) + Session-style `chip_button` with icon
    //    - Bottom-right: Session Unified Model Picker + Session Voice/Hands-Free controls + Send arrow button
    let plus_trigger = icon_button(
        t,
        "proxy-mode-btn",
        &ic::PLUS,
        "Choose proxy mode (Brief & PRD or Decisions)",
        26.0,
        chat.plus_menu_open,
        false,
        |st: &mut WatchmanState| st.auto.proxy_chat.plus_menu_open = !st.auto.proxy_chat.plus_menu_open,
    );
    let plus_body = col()
        .key("proxy-mode-popover")
        .w_full()
        .padding(4.0)
        .gap(2.0)
        .child(menu_header(t, "PROXY MODE"))
        .child(menu_item(
            t,
            "proxy-mode-prd",
            "Brief & PRD",
            Some("Update plan, belief, and product doc"),
            Some(&ic::FILE_CODE),
            chat.mode == "prd",
            true,
            None,
            |st: &mut WatchmanState| {
                st.auto.proxy_chat.mode = "prd";
                st.auto.proxy_chat.plus_menu_open = false;
            },
        ))
        .child(menu_item(
            t,
            "proxy-mode-ask",
            "Decisions",
            Some("Ask why the proxy decided something"),
            Some(&ic::HELP_CIRCLE),
            chat.mode == "ask",
            false,
            None,
            |st: &mut WatchmanState| {
                st.auto.proxy_chat.mode = "ask";
                st.auto.proxy_chat.plus_menu_open = false;
            },
        ));
    let plus_pop = glass_popover(
        "proxy-mode-pop",
        t,
        kit,
        overlays,
        chat.plus_menu_open,
        Placement::TopStart,
        248.0,
        plus_trigger,
        plus_body,
        |st: &mut WatchmanState| st.auto.proxy_chat.plus_menu_open = false,
    );

    let compact = s.page_main_width(280.0) < 580.0;
    let mode_lbl = if chat.mode == "prd" {
        "Brief & PRD"
    } else {
        "Decisions"
    };
    let mode_chip = chip_button(
        t,
        "proxy-mode-chip",
        if compact { "" } else { mode_lbl },
        Some(if chat.mode == "prd" {
            &ic::FILE_CODE
        } else {
            &ic::HELP_CIRCLE
        }),
        true,
        format!("{mode_lbl} — Switch proxy mode (Brief & PRD or Decisions)"),
        |st: &mut WatchmanState| st.auto.proxy_chat.plus_menu_open = !st.auto.proxy_chat.plus_menu_open,
    );

    let model_picker = proxy_chat_model_picker_popover(s, t, kit, overlays, compact);
    let voice_group = voice_controls(s, t, kit, overlays);

    let placeholder = if chat.mode == "prd" {
        "Tell the proxy about the plan, the PRD or the roadmap…"
    } else {
        "Ask the proxy why it decided something…"
    };
    let has_text = !chat.input.text.trim().is_empty();

    let send_btn_base = el()
        .key("proxy-chat-send")
        .role("button")
        .label(if chat.sending { "Sending" } else { "Send" })
        .help("Send message to proxy (Enter)")
        .size(27.0, 27.0)
        .center()
        .hover(t.selection)
        .press(t.selection_strong)
        .on_press(|st: &mut WatchmanState| st.send_proxy_chat_message())
        .child(glass_icon(
            t,
            &ic::ARROW_UP,
            13.5,
            if has_text && !chat.sending {
                t.content
            } else {
                t.content_muted
            },
        ));
    let send_btn = if has_text && !chat.sending {
        neu_raised(send_btn_base, t, 8.0)
    } else {
        neu_outset(send_btn_base, t, 8.0)
    };

    let composer_top_right = row()
        .key("proxy-composer-top")
        .w_full()
        .px(12.0)
        .pt(8.0)
        .pb(0.0)
        .center_y()
        .justify_end()
        .child(crate::shell::voice_help::composer_orb(
            s,
            t,
            kit,
            overlays,
            "automations",
            "proxy-help-btn",
        ));

    let composer_inner = col()
        .key("proxy-composer")
        .w_full()
        .child(composer_top_right)
        .child(el().w_full().px(10.0).py(4.0).child(glass_textarea(
            kit,
            &chat.input,
            placeholder,
            1,
            6,
            |st: &mut WatchmanState| &mut st.auto.proxy_chat.input,
            |st: &mut WatchmanState, ev, _| {
                if ev.key == Key::Enter && !ev.mods.shift {
                    st.send_proxy_chat_message();
                    return true;
                }
                false
            },
        )))
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .px(if compact { 8.0 } else { 10.0 })
                .pb(8.0)
                .pt(2.0)
                .center_y()
                .justify_between()
                .gap(4.0)
                .child(
                    row()
                        .min_w(0.0)
                        .center_y()
                        .gap(4.0)
                        .child(plus_pop)
                        .child(mode_chip),
                )
                .child(
                    row()
                        .shrink_by(0.0)
                        .center_y()
                        .gap(if compact { 3.0 } else { 4.0 })
                        .child(model_picker)
                        .child(voice_group)
                        .child(send_btn),
                ),
        );

    let composer_dock = col()
        .key("proxy-composer-dock")
        .w_full()
        .min_w(0.0)
        .items_center()
        .px(if compact { 10.0 } else { 24.0 })
        .pb(14.0)
        .pt(6.0)
        .child(
            el().w_full()
                .max_w(860.0)
                .child(glass_box(t, 12.0, composer_inner)),
        );

    col()
        .key("proxy-chat-pane")
        .grow(1.0)
        .min_h(0.0)
        .w_full()
        .child(feed_scroll)
        .child(composer_dock)
}

/* ── Proxy Settings (`ProxyEditor.tsx` + `ProjectDocs.tsx` 1:1) ─────────── */

fn proxy_settings_view(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let d = &s.auto.proxy_draft;
    let level = authority_from_decision(&d.mode, d.auto_max_severity, Some(d.paused));

    // 1. Triggers (Authority level 0..=3 + Forward all tool calls)
    let auth_strip = row()
        .padding(2.0)
        .gap(2.0)
        .radius(8.0)
        .fill(t.content.alpha(0.04))
        .border(t.hair, t.stroke)
        .children(AUTHORITY_SHORT.iter().map(|&(step, lbl)| {
            let active = step == level;
            el().key(format!("proxy-auth-{step}"))
                .role("radio")
                .label(lbl)
                .checked(active)
                .h(26.0)
                .px(8.0)
                .center()
                .radius(dim::RADIUS_CHIP)
                .clip_rounded(dim::RADIUS_CHIP)
                .fill(if active {
                    if step == 3 {
                        t.danger.alpha(0.18)
                    } else {
                        t.selection
                    }
                } else {
                    Color::TRANSPARENT
                })
                .hover(t.selection_subtle)
                .on_press(move |st: &mut WatchmanState| st.set_proxy_draft_authority(step))
                .child(
                    text(lbl)
                        .font(typo::badge())
                        .color(if active {
                            if step == 3 { t.danger } else { t.content }
                        } else {
                            t.content_muted
                        }),
                )
        }));

    let triggers_section = settings_group(
        t,
        Some("Triggers"),
        vec![
            col()
                .w_full()
                .padding(14.0)
                .gap(8.0)
                .child(
                    row()
                        .w_full()
                        .min_w(0.0)
                        .flex_wrap()
                        .center_y()
                        .justify_between()
                        .gap(8.0)
                        .child(
                            row()
                                .center_y()
                                .gap(6.0)
                                .child(glass_icon(t, &ic::GAUGE, 14.0, t.content_muted))
                                .child(text("Authority level").font(typo::label()).color(t.content)),
                        )
                        .child(auth_strip),
                )
                .child(
                    text(format!("{}: {}", authority_label(level), authority_hint(level)))
                        .font(typo::small())
                        .color(t.content_muted)
                        .w_full()
                        .wrap(),
                ),
            settings_row(
                t,
                "Every tool call in this project goes to the proxy",
                Some("Instead of the terminal prompt."),
                toggle_switch(
                    t,
                    "proxy-forward-all-sw",
                    "Approve everything in this project",
                    d.approve_everything,
                    |st: &mut WatchmanState| {
                        st.auto.proxy_draft.approve_everything =
                            !st.auto.proxy_draft.approve_everything;
                        st.auto.proxy_draft.dirty = true;
                    },
                ),
            ),
        ],
    );

    // 2. Instructions (`PROXY_GUIDELINES` + About + Goals + Standing rules)
    let mut guidelines_rows: Vec<El> = Vec::new();
    for g in PROXY_GUIDELINES {
        guidelines_rows.push(
            col()
                .w_full()
                .padding(12.0)
                .gap(4.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .justify_between()
                        .gap(8.0)
                        .child(text(g.title).font(typo::label()).color(t.content))
                        .child(text(g.source).font(typo::badge()).color(t.content_faint)),
                )
                .child(text(g.use_when).font(typo::small()).color(t.content_faint).wrap())
                .child(text(g.text).font(typo::small()).color(t.content_secondary).w_full().wrap()),
        );
    }

    let mut rules_col = col().w_full().gap(6.0);
    for (ri, r_edit) in d.rules.iter().enumerate() {
        rules_col = rules_col.child(
            row()
                .w_full()
                .center_y()
                .gap(6.0)
                .child(el().grow(1.0).min_w(0.0).child(glass_input(
                    t,
                    kit,
                    format!("proxy-rule-{ri}"),
                    r_edit,
                    "e.g. Approve deploys only after local tests pass",
                    None,
                    move |st: &mut WatchmanState| {
                        st.auto.proxy_draft.dirty = true;
                        &mut st.auto.proxy_draft.rules[ri]
                    },
                )))
                .child(icon_button(
                    t,
                    format!("proxy-rule-rm-{ri}"),
                    &ic::CLOSE,
                    "Remove standing rule",
                    24.0,
                    false,
                    false,
                    move |st: &mut WatchmanState| st.remove_proxy_standing_rule(ri),
                )),
        );
    }

    let instructions_section = col()
        .w_full()
        .gap(10.0)
        .child(settings_group(t, Some("Instructions"), guidelines_rows))
        .child(glass_card(
            t,
            col()
                .w_full()
                .padding(14.0)
                .gap(10.0)
                .child(
                    col()
                        .gap(4.0)
                        .child(text("About this project").font(typo::small()).color(t.content_muted))
                        .child(glass_textarea(
                            kit,
                            &d.about,
                            "e.g. Hindi news portal, Next.js + Postgres",
                            2,
                            5,
                            |st: &mut WatchmanState| {
                                st.auto.proxy_draft.dirty = true;
                                &mut st.auto.proxy_draft.about
                            },
                            |_, _, _| false,
                        )),
                )
                .child(glass_divider(t))
                .child(
                    col()
                        .gap(4.0)
                        .child(
                            text("Goals: what the proxy protects")
                                .font(typo::small())
                                .color(t.content_muted),
                        )
                        .child(glass_textarea(
                            kit,
                            &d.goals,
                            "e.g. ship fast, never break prod, no new dependencies",
                            2,
                            5,
                            |st: &mut WatchmanState| {
                                st.auto.proxy_draft.dirty = true;
                                &mut st.auto.proxy_draft.goals
                            },
                            |_, _, _| false,
                        )),
                )
                .child(glass_divider(t))
                .child(
                    col()
                        .gap(6.0)
                        .child(
                            text("Standing rules: added to every decision in this project")
                                .font(typo::small())
                                .color(t.content_muted),
                        )
                        .child(rules_col)
                        .child(row().child(button(
                            t,
                            "proxy-add-rule",
                            "Add rule",
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            Some(&ic::PLUS),
                            None,
                            None,
                            |st: &mut WatchmanState| st.add_proxy_standing_rule(),
                        ))),
                ),
        ));

    // 3. Model summary (`JobModelSummary job="proxy"` — shared card with per-provider logos + ActiveCliNote + proxyWebLine)
    let proxy_web_line = s
        .auto
        .proxy_config
        .resolved
        .get(&d.project)
        .and_then(|r| r.research.as_ref())
        .map(|res| match res {
            None => "Web research and fact-checks: no installed agent can run them.".to_string(),
            Some((ag, mdl)) => {
                let badge = super::format_engine_model_badge(
                    s,
                    "proxy",
                    (!ag.trim().is_empty()).then_some(ag.as_str()),
                    (!mdl.trim().is_empty()).then_some(mdl.as_str()),
                    None,
                );
                format!(
                    "Web research and fact-checks run on {} ({}).",
                    badge.provider_label, badge.model_label
                )
            }
        });
    let model_summary = super::job_model_summary_card(
        s,
        t,
        "proxy",
        "Proxy reviewer model",
        proxy_web_line.as_deref(),
    );

    // 4. Documents (`ProjectDocs.tsx`: Synopsis, PRD, Roadmap)
    let prd_summary = if !d.prd.text.is_empty() {
        format!(
            "{} / {} characters · searched when a decision touches it",
            d.prd.text.len(),
            PRD_MAX_CHARS
        )
    } else if !d.docs_read.is_empty() {
        format!(
            "Project's own: {}. The proxy keeps only what it concluded from them.",
            d.docs_read.join(", ")
        )
    } else {
        "None attached. Searched when a decision touches it.".into()
    };

    let mut roadmap_rows = col().w_full().gap(6.0);
    for (idx, (item, edit)) in d.roadmap.iter().enumerate() {
        let cur_status = ROADMAP_STATUSES
            .iter()
            .find(|(v, _)| *v == item.status)
            .map(|(_, l)| *l)
            .unwrap_or("To do");
        let st_trigger = row()
            .key(format!("proxy-rm-st-{idx}"))
            .role("button")
            .label(cur_status)
            .h(26.0)
            .px(8.0)
            .center_y()
            .gap(4.0)
            .radius(dim::RADIUS_CHIP)
            .fill(t.content.alpha(0.05))
            .hover(t.selection_subtle)
            .on_press(move |st: &mut WatchmanState| {
                st.auto.proxy_draft.roadmap_status_dd =
                    if st.auto.proxy_draft.roadmap_status_dd == Some(idx) {
                        None
                    } else {
                        Some(idx)
                    };
            })
            .child(text(cur_status).font(typo::badge()).color(t.content_secondary))
            .child(glass_icon(t, &ic::CHEVRON_DOWN, 11.0, t.content_faint));

        let mut st_menu = col().w_full().padding(4.0).gap(2.0);
        for &(sv, sl) in ROADMAP_STATUSES {
            st_menu = st_menu.child(menu_item(
                t,
                format!("proxy-rm-st-{idx}-{sv}"),
                sl,
                None,
                None,
                item.status == sv,
                false,
                None,
                move |st: &mut WatchmanState| {
                    if let Some((it, _)) = st.auto.proxy_draft.roadmap.get_mut(idx) {
                        it.status = sv.into();
                        st.auto.proxy_draft.dirty = true;
                    }
                    st.auto.proxy_draft.roadmap_status_dd = None;
                },
            ));
        }

        let st_pop = glass_popover(
            format!("proxy-rm-st-pop-{idx}"),
            t,
            kit,
            overlays,
            d.roadmap_status_dd == Some(idx),
            Placement::BottomEnd,
            132.0,
            st_trigger,
            st_menu,
            |st: &mut WatchmanState| st.auto.proxy_draft.roadmap_status_dd = None,
        );

        let mut ms_col = col().w_full().min_w(0.0).gap(4.0).child(
            row()
                .w_full()
                .min_w(0.0)
                .center_y()
                .gap(6.0)
                .child(text(item.id.clone()).font(typo::mono()).color(t.content_faint))
                .child(el().grow(1.0).min_w(0.0).child(glass_input(
                    t,
                    kit,
                    format!("proxy-rm-title-{idx}"),
                    edit,
                    "What ships next",
                    None,
                    move |st: &mut WatchmanState| {
                        st.auto.proxy_draft.dirty = true;
                        &mut st.auto.proxy_draft.roadmap[idx].1
                    },
                )))
                .child(st_pop)
                .child(icon_button(
                    t,
                    format!("proxy-rm-del-{idx}"),
                    &ic::CLOSE,
                    "Remove roadmap item",
                    24.0,
                    false,
                    false,
                    move |st: &mut WatchmanState| st.remove_proxy_roadmap_item(idx),
                )),
        );
        if !item.parts.is_empty() {
            let mut parts_col = col().w_full().min_w(0.0).pl(26.0).gap(3.0);
            for (pi, part) in item.parts.iter().enumerate() {
                let p_done = part.status.eq_ignore_ascii_case("done");
                let p_col = if p_done {
                    t.sage
                } else if part.status.eq_ignore_ascii_case("doing") {
                    t.accent
                } else {
                    t.content_faint
                };
                parts_col = parts_col.child(
                    row()
                        .key(format!("proxy-rm-part-{idx}-{pi}"))
                        .w_full()
                        .min_w(0.0)
                        .center_y()
                        .justify_between()
                        .gap(8.0)
                        .child(
                            row()
                                .grow(1.0)
                                .min_w(0.0)
                                .center_y()
                                .gap(6.0)
                                .child(status_dot(p_col, 5.0, None))
                                .child(
                                    text(part.title.clone())
                                        .font(typo::small())
                                        .color(if p_done {
                                            t.content_muted
                                        } else {
                                            t.content_secondary
                                        })
                                        .min_w(0.0)
                                        .shrink()
                                        .truncate(),
                                ),
                        )
                        .child(badge(t, part.status.clone(), p_col)),
                );
            }
            ms_col = ms_col.child(parts_col);
        }
        roadmap_rows = roadmap_rows.child(ms_col);
    }

    let docs_section = settings_group(
        t,
        Some("Documents"),
        vec![
            col()
                .w_full()
                .padding(14.0)
                .gap(6.0)
                .child(text("Synopsis").font(typo::label()).color(t.content))
                .child(
                    text("The part the proxy reads on every decision.")
                        .font(typo::small())
                        .color(t.content_faint),
                )
                .child(glass_textarea(
                    kit,
                    &d.synopsis,
                    "One paragraph: what this product is, who it's for, what must not break.",
                    3,
                    6,
                    |st: &mut WatchmanState| {
                        st.auto.proxy_draft.dirty = true;
                        &mut st.auto.proxy_draft.synopsis
                    },
                    |_, _, _| false,
                )),
            col()
                .w_full()
                .padding(14.0)
                .gap(8.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .justify_between()
                        .gap(8.0)
                        .child(
                            col()
                                .grow(1.0)
                                .min_w(0.0)
                                .gap(2.0)
                                .child(
                                    text("Product document (PRD)")
                                        .font(typo::label())
                                        .color(t.content),
                                )
                                .child(
                                    text(prd_summary)
                                        .font(typo::small())
                                        .color(t.content_faint)
                                        .wrap(),
                                ),
                        )
                        .child(button(
                            t,
                            "proxy-prd-toggle",
                            if d.prd_open {
                                "Hide"
                            } else if !d.prd.text.is_empty() {
                                "Edit"
                            } else {
                                "Write"
                            },
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            Some(&ic::PEN_LINE),
                            None,
                            None,
                            |st: &mut WatchmanState| {
                                st.auto.proxy_draft.prd_open = !st.auto.proxy_draft.prd_open;
                            },
                        )),
                )
                .children(d.prd_open.then(|| {
                    glass_textarea(
                        kit,
                        &d.prd,
                        "Problem, users, scope, non-goals, requirements, risks, open questions.",
                        8,
                        16,
                        |st: &mut WatchmanState| {
                            st.auto.proxy_draft.dirty = true;
                            &mut st.auto.proxy_draft.prd
                        },
                        |_, _, _| false,
                    )
                })),
            col()
                .w_full()
                .padding(14.0)
                .gap(8.0)
                .child(text("Roadmap").font(typo::label()).color(t.content))
                .child(
                    text("Open items ride along with every decision; finished ones stay for the record.")
                        .font(typo::small())
                        .color(t.content_faint),
                )
                .child(roadmap_rows)
                .child(row().child(button(
                    t,
                    "proxy-add-roadmap",
                    "Add roadmap item",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::PLUS),
                    None,
                    None,
                    |st: &mut WatchmanState| st.add_proxy_roadmap_item(),
                ))),
        ],
    );

    // 5. Session (`Write a handoff`, `Watch the agent`)
    let session_section = settings_group(
        t,
        Some("Session"),
        vec![
            settings_row(
                t,
                "Write a handoff",
                Some(if d.handoff {
                    "A session here that ends without compacting is summarised for the next one."
                } else {
                    "Sessions that never compact hand over nothing; the next one starts cold."
                }),
                toggle_switch(
                    t,
                    "proxy-handoff-sw",
                    "Write a handoff",
                    d.handoff,
                    |st: &mut WatchmanState| {
                        st.auto.proxy_draft.handoff = !st.auto.proxy_draft.handoff;
                        st.auto.proxy_draft.dirty = true;
                    },
                ),
            ),
            settings_row(
                t,
                "Watch the agent",
                Some(if d.watch_agent {
                    "After 5 quiet minutes the proxy leaves the agent a note, fenced as data."
                } else {
                    "The proxy tells you when the agent stalls and says nothing to the agent."
                }),
                toggle_switch(
                    t,
                    "proxy-watch-agent-sw",
                    "Watch the agent",
                    d.watch_agent,
                    |st: &mut WatchmanState| {
                        st.auto.proxy_draft.watch_agent = !st.auto.proxy_draft.watch_agent;
                        st.auto.proxy_draft.dirty = true;
                    },
                ),
            ),
        ],
    );

    col()
        .key("proxy-settings-pane")
        .grow(1.0)
        .min_h(0.0)
        .w_full()
        .scroll(ScrollSpec::default())
        .padding(24.0)
        .gap(18.0)
        .child(triggers_section)
        .child(instructions_section)
        .child(model_summary)
        .child(docs_section)
        .child(session_section)
}

fn view_tab<F>(
    t: &WatchmanTheme,
    key: &'static str,
    label: &'static str,
    glyph: &'static rune::Icon,
    active: bool,
    on_press: F,
) -> El
where
    F: Fn(&mut WatchmanState) + 'static,
{
    let tab_el = row()
        .key(key)
        .role("tab")
        .label(label)
        .checked(active)
        .h(26.0)
        .px(10.0)
        .center_y()
        .gap(6.0)
        .hover(t.selection_subtle)
        .on_press(on_press)
        .child(glass_icon(
            t,
            glyph,
            13.0,
            if active { t.content } else { t.content_muted },
        ))
        .child(
            text(label)
                .font(typo::small())
                .color(if active { t.content } else { t.content_muted }),
        );
    if active {
        neu_outset(tab_el, t, dim::RADIUS_CHIP)
    } else {
        tab_el.radius(dim::RADIUS_CHIP).clip_rounded(dim::RADIUS_CHIP)
    }
}

/// Isolated Proxy Chat model & effort picker popover: mutates ONLY `s.auto.proxy_draft`
/// (`harness`, `model`, `effort`), NEVER mutating global `s.selected_agent`/`s.selected_model`
/// or posting `/settings/active-cli`.
fn proxy_chat_model_picker_popover(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    icon_only: bool,
) -> El {
    let d = &s.auto.proxy_draft;
    let open = s.auto.proxy_chat.model_dd_open;
    let cur_badge = super::format_engine_model_badge(
        s,
        "proxy",
        (!d.harness.is_empty()).then_some(d.harness.as_str()),
        (!d.model.is_empty()).then_some(d.model.as_str()),
        (!d.effort.is_empty()).then_some(d.effort.as_str()),
    );
    let trigger_label = format!("{} · {}", cur_badge.model_label, cur_badge.effort_label);
    let trigger_tip = format!(
        "{trigger_label} — Select Proxy model & effort for this project (isolated from Session CLI)"
    );
    let trigger = dropdown_trigger(
        t,
        "proxy-chat-model-btn",
        if icon_only { String::new() } else { trigger_label },
        Some(ic::resolve_provider(&cur_badge.provider_id)),
        false,
        open,
        Some(trigger_tip.as_str()),
        |st: &mut WatchmanState| {
            st.auto.proxy_chat.model_dd_open = !st.auto.proxy_chat.model_dd_open;
        },
    );

    // Inline effort strip filtered to supported efforts for the active proxy draft harness/model
    let eff_prov = if cur_badge.provider_id.starts_with("api:") {
        "incode"
    } else {
        cur_badge.provider_id.as_str()
    };
    let supported_efforts = s.supported_efforts_for(
        eff_prov,
        (!d.model.is_empty()).then_some(d.model.as_str()),
    );
    let eff_strip = (!supported_efforts.is_empty()).then(|| {
        let mut strip = row()
            .w_full()
            .px(6.0)
            .py(4.0)
            .center_y()
            .gap(4.0)
            .child(text("Effort").font(typo::badge()).color(t.content_faint));
        for ef in &supported_efforts {
            let key = ef.as_key();
            let active = cur_badge.effort_label.eq_ignore_ascii_case(ef.label());
            strip = strip.child(
                el().key(format!("proxy-eff-{key}"))
                    .role("button")
                    .label(ef.label())
                    .h(22.0)
                    .px(7.0)
                    .center()
                    .radius(dim::RADIUS_CHIP)
                    .clip_rounded(dim::RADIUS_CHIP)
                    .fill(if active { t.selection } else { Color::TRANSPARENT })
                    .hover(t.selection_subtle)
                    .on_press(move |st: &mut WatchmanState| {
                        st.auto.proxy_draft.effort = key.into();
                        st.auto.proxy_draft.dirty = true;
                        st.save_proxy_draft_action();
                    })
                    .child(
                        text(ef.short_label())
                            .font(typo::badge())
                            .color(if active { t.content } else { t.content_muted }),
                    ),
            );
        }
        strip
    });

    let mut list = col()
        .w_full()
        .max_h(280.0)
        .scroll(ScrollSpec::default())
        .padding(4.0)
        .gap(2.0)
        .child(menu_header(t, "PROXY MODEL (ISOLATED)"));

    let tabs = build_cli_tabs(s, true);
    let mut added_any = false;
    for tab in tabs.iter().filter(|it| it.available && it.id != MANTHAN_TAB) {
        let prov_id = tab.id.clone();
        let prov_icon = ic::resolve_provider(&prov_id);
        let prov_title = cli_tab_title(s, &prov_id);
        let models = s.models_for_agent(&prov_id);
        if models.is_empty() {
            let def_b = super::format_engine_model_badge(s, "proxy", Some(&prov_id), None, None);
            let active = WatchmanState::normalize_provider_id(&cur_badge.provider_id)
                == WatchmanState::normalize_provider_id(&prov_id);
            let p_cl = prov_id.clone();
            list = list.child(menu_item(
                t,
                format!("proxy-mod-def-{prov_id}"),
                def_b.model_label,
                Some(prov_title.as_str()),
                Some(prov_icon),
                active,
                false,
                None,
                move |st: &mut WatchmanState| {
                    st.auto.proxy_draft.harness = p_cl.clone();
                    st.auto.proxy_draft.model.clear();
                    st.auto.proxy_draft.dirty = true;
                    st.auto.proxy_chat.model_dd_open = false;
                    st.save_proxy_draft_action();
                },
            ));
            added_any = true;
        } else {
            for (mi, m) in models.iter().take(12).enumerate() {
                let active = WatchmanState::normalize_provider_id(&cur_badge.provider_id)
                    == WatchmanState::normalize_provider_id(&prov_id)
                    && (d.model == m.value || cur_badge.model_label == m.label);
                let p_cl = prov_id.clone();
                let m_val = m.value.clone();
                list = list.child(menu_item(
                    t,
                    format!("proxy-mod-{prov_id}-{mi}"),
                    m.label.clone(),
                    Some(prov_title.as_str()),
                    Some(prov_icon),
                    active,
                    false,
                    None,
                    move |st: &mut WatchmanState| {
                        st.auto.proxy_draft.harness = p_cl.clone();
                        st.auto.proxy_draft.model = m_val.clone();
                        st.auto.proxy_draft.dirty = true;
                        st.auto.proxy_chat.model_dd_open = false;
                        st.save_proxy_draft_action();
                    },
                ));
                added_any = true;
            }
        }
    }
    if !added_any {
        list = list.child(
            el().px(10.0).py(8.0).child(
                text("No signed-in CLI or configured API source available.")
                    .font(typo::small())
                    .color(t.content_faint),
            ),
        );
    }

    let body = col()
        .w_full()
        .children(eff_strip)
        .child(glass_divider(t))
        .child(list);

    glass_popover(
        "proxy-chat-model-pop",
        t,
        kit,
        overlays,
        open,
        Placement::TopEnd,
        290.0,
        trigger,
        body,
        |st: &mut WatchmanState| st.auto.proxy_chat.model_dd_open = false,
    )
}
