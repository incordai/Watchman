//! Unified UMA Composer (`ChatPage.tsx` + `chatPageSlots.tsx` + `AssistantModeBar.tsx` + `ComputerUseConfirmBanner.tsx`):
//! - Slide-up drawers above composer (Proactive Alerts, Assistant Controls, Social Growth)
//! - Inline Computer Use Safety Gate Banner (shown ONLY for irreversible actions)
//! - Queued follow-up messages strip
//! - Docked Quick Stream Filters right above the input box (`All · Briefings · Drafts · Alerts · Tasks · Chat`)
//! - Top-right `?` Voice Help popover + auto-routing focus pill
//! - Multi-row wrapping Attachments strip
//! - `+` Upload / Target / Research / Whiteboard / AI View menu
//! - Controls (`Sliders`), Alerts (`Bell` + count), Growth (`BarChart`), Chat-isolated Model Picker
//! - Uma Live toggle, Hands-Free + Mic + Voice Options, Send / Stop

#![forbid(unsafe_code)]

use rune::{El, Key, SurfaceFit, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, chip_button, dropdown_trigger, glass_box, glass_icon,
    glass_input, glass_popover, glass_textarea, icon_button, menu_divider, menu_header, menu_item,
    neu_outset, neu_raised,
};
use watchman_theme::{WatchmanTheme, typo};

use super::drawers;
use crate::pages::workspace::composer::voice_controls;
use crate::pages::workspace::pickers::chat_model_picker_popover_compact;
use crate::state::{
    UmaChatTarget, UmaDrawer, UmaPopover, UmaStreamFilter, WatchmanState, is_briefing_card,
};

/// Renders the UMA Chat bottom composer bar with attachments, model picker, and voice controls.
/// Topic: chat composer
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let busy = s.uma.busy;
    let has_text = !s.chat_input.text.trim().is_empty() || !s.uma.attachments.is_empty();
    let alert_count = s.uma.visible_alerts().len();
    let chat_w = {
        let est = s.page_main_width(watchman_theme::dim::WORKSPACE_SIDEBAR_W);
        if let Some([_, _, w, _]) = s.composer_voice.chat_composer_rect
            && w > 120.0
        {
            est.min(w + 24.0)
        } else {
            est
        }
    };
    let compact = chat_w < 580.0;
    let dock_px = if compact { 10.0 } else { 24.0 };

    // ── 1. Computer Use Safety Gate Banner (ONLY when pending irreversible or hard-denied action) ──
    let cu_banner = s.uma.pending_cu_confirm.as_ref().map(|pending| {
        let hard_denied = pending.verdict.hard_denied;
        let left = if pending.expires_at_unix > 0 {
            (pending.expires_at_unix - s.uma.now_unix).max(0) as u32
        } else {
            let elapsed = (s.uma.now_unix - pending.created_at_secs).max(0) as u32;
            pending.verdict.timeout_secs.saturating_sub(elapsed)
        };
        let title_str = if hard_denied {
            format!("Blocked {}: {}", pending.verdict.tool, pending.verdict.label)
        } else {
            format!(
                "Confirm {}: {} ({left}s)",
                pending.verdict.tool, pending.verdict.label
            )
        };
        let mut actions = row().shrink_by(0.0).gap(6.0).child(button(
            t,
            "chat-cu-cancel",
            if hard_denied { "Dismiss" } else { "Cancel" },
            ButtonKind::Secondary,
            ButtonSize::Xs,
            Some(&ic::CLOSE),
            None,
            None,
            |st: &mut WatchmanState| st.uma_resolve_cu_confirm(false),
        ));
        if !hard_denied {
            actions = actions.child(button(
                t,
                "chat-cu-run-now",
                "Run Now",
                ButtonKind::Primary,
                ButtonSize::Xs,
                Some(&ic::SHIELD),
                None,
                None,
                |st: &mut WatchmanState| st.uma_resolve_cu_confirm(true),
            ));
        }
        el().key("chat-cu-confirm-banner")
            .w_full()
            .max_w(860.0)
            .pb(6.0)
            .child(neu_raised(
                row()
                    .w_full()
                    .px(12.0)
                    .py(9.0)
                    .gap(10.0)
                    .center_y()
                    .justify_between()
                    .child(
                        row()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(8.0)
                            .center_y()
                            .child(glass_icon(
                                t,
                                &ic::SHIELD,
                                16.0,
                                if hard_denied { t.danger } else { t.accent },
                            ))
                            .child(
                                col()
                                    .grow(1.0)
                                    .min_w(0.0)
                                    .gap(1.0)
                                    .child(
                                        text(title_str)
                                            .font(typo::label())
                                            .color(if hard_denied { t.danger } else { t.content })
                                            .truncate(),
                                    )
                                    .child(
                                        text(pending.verdict.reason.clone())
                                            .font(typo::small())
                                            .color(if hard_denied {
                                                t.danger
                                            } else {
                                                t.content_muted
                                            })
                                            .wrap(),
                                    ),
                            ),
                    )
                    .child(actions),
                t,
                10.0,
            ))
    });

    // ── 1b. Inline Haru Held-Draft Voice Banner (phone call / ambient / side-talk hold) ──
    let haru_hold_banner = s.composer_voice.haru_hold_label.as_ref().map(|hold_label| {
        el().key("chat-haru-hold-banner")
            .w_full()
            .max_w(860.0)
            .pb(6.0)
            .child(neu_outset(
                row()
                    .w_full()
                    .px(12.0)
                    .py(7.0)
                    .gap(10.0)
                    .center_y()
                    .justify_between()
                    .child(
                        row()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(8.0)
                            .center_y()
                            .child(glass_icon(t, &ic::MIC, 14.0, t.accent))
                            .child(
                                col()
                                    .grow(1.0)
                                    .min_w(0.0)
                                    .gap(1.0)
                                    .child(
                                        text(hold_label.clone())
                                            .font(typo::small())
                                            .color(t.content)
                                            .truncate(),
                                    )
                                    .child(
                                        text("Held in composer so nothing is lost — send anyway or clear.")
                                            .font(typo::badge())
                                            .color(t.content_muted)
                                            .truncate(),
                                    ),
                            ),
                    )
                    .child(
                        row()
                            .shrink_by(0.0)
                            .gap(6.0)
                            .child(button(
                                t,
                                "chat-haru-hold-clear",
                                "Clear",
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                Some(&ic::CLOSE),
                                None,
                                Some("Dismiss held voice draft"),
                                |st: &mut WatchmanState| {
                                    st.composer_voice.haru_hold_label = None;
                                    st.chat_input = rune::TextEdit::default();
                                },
                            ))
                            .child(button(
                                t,
                                "chat-haru-hold-send",
                                "Send anyway",
                                ButtonKind::Primary,
                                ButtonSize::Xs,
                                Some(&ic::SEND),
                                None,
                                Some("Send the held voice draft to Uma now"),
                                |st: &mut WatchmanState| {
                                    st.composer_voice.haru_hold_label = None;
                                    st.send_chat();
                                },
                            )),
                    ),
                t,
                10.0,
            ))
    });

    // ── 2. Queued Follow-Up Messages Strip ──
    let queue_strip = (!s.uma.queued_messages.is_empty()).then(|| {
        let mut q_col = col().w_full().max_w(860.0).pb(6.0).gap(4.0);
        for (i, qmsg) in s.uma.queued_messages.iter().enumerate() {
            q_col = q_col.child(neu_outset(
                row()
                    .key(format!("uma-queued-{i}"))
                    .w_full()
                    .px(10.0)
                    .py(5.0)
                    .gap(8.0)
                    .center_y()
                    .justify_between()
                    .child(
                        row()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(6.0)
                            .center_y()
                            .child(badge(t, "Queued", t.accent))
                            .child(
                                text(qmsg.clone())
                                    .font(typo::small())
                                    .color(t.content_secondary)
                                    .truncate(),
                            ),
                    )
                    .child(icon_button(
                        t,
                        format!("uma-queued-rm-{i}"),
                        &ic::CLOSE,
                        "Remove queued message",
                        18.0,
                        false,
                        false,
                        move |st: &mut WatchmanState| {
                            if i < st.uma.queued_messages.len() {
                                st.uma.queued_messages.remove(i);
                            }
                        },
                    )),
                t,
                8.0,
            ));
        }
        q_col
    });

    // ── 3. Top Row INSIDE Composer Box:
    //    Left: Upload/Image button (exact same top-left corner as Session!) + Stream Filter Dropdown
    //    Right: `?` Voice Help popover ──
    let upload_pop = glass_popover(
        "uma-upload-pop",
        t,
        kit,
        overlays,
        s.uma.active_popover == Some(UmaPopover::Upload),
        Placement::TopStart,
        248.0,
        icon_button(
            t,
            "uma-upload-btn",
            &ic::CLOUD_UPLOAD,
            "Upload file, image, video, audio or PDF scan",
            24.0,
            s.uma.active_popover == Some(UmaPopover::Upload) || !s.uma.attachments.is_empty(),
            true,
            |st: &mut WatchmanState| {
                st.close_popovers();
                st.uma.toggle_popover(UmaPopover::Upload);
            },
        ),
        col()
            .w_full()
            .padding(6.0)
            .gap(2.0)
            .child(menu_header(t, "UPLOAD & SCAN"))
            .child(
                row()
                    .w_full()
                    .px(4.0)
                    .pb(4.0)
                    .gap(4.0)
                    .child(el().grow(1.0).child(glass_input(
                        t,
                        kit,
                        "uma-attach-path-in",
                        &s.uma.attach_path_input,
                        "Paste file/image path…",
                        None,
                        |st: &mut WatchmanState| &mut st.uma.attach_path_input,
                    )))
                    .child(icon_button(
                        t,
                        "uma-attach-add",
                        &ic::CLOUD_UPLOAD,
                        "Attach path or pick folder",
                        24.0,
                        false,
                        false,
                        |st: &mut WatchmanState| st.uma_attach_file_dialog("File"),
                    )),
            )
            .child(menu_item(
                t,
                "uma-up-file",
                "Upload file",
                Some("Attach source, docs, or data"),
                Some(&ic::FILE_TEXT),
                false,
                false,
                None,
                |st: &mut WatchmanState| st.uma_attach_file_dialog("File"),
            ))
            .child(menu_item(
                t,
                "uma-up-image",
                "Upload image",
                Some("Screenshots or vision analysis"),
                Some(&ic::IMAGE),
                false,
                false,
                None,
                |st: &mut WatchmanState| st.uma_attach_file_dialog("Image"),
            ))
            .child(menu_item(
                t,
                "uma-up-video",
                "Upload video",
                Some("Screen recordings"),
                Some(&ic::VIDEO),
                false,
                false,
                None,
                |st: &mut WatchmanState| st.uma_attach_file_dialog("Video"),
            ))
            .child(menu_item(
                t,
                "uma-up-audio",
                "Upload audio",
                Some("Voice memos & meetings"),
                Some(&ic::MIC),
                false,
                false,
                None,
                |st: &mut WatchmanState| st.uma_attach_file_dialog("Audio"),
            ))
            .child(menu_item(
                t,
                "uma-up-pdf",
                "PDF scan (OCR)",
                Some("Extract text & tables"),
                Some(&ic::SCAN_TEXT),
                false,
                false,
                None,
                |st: &mut WatchmanState| st.uma_attach_file_dialog("PDF"),
            )),
        |st: &mut WatchmanState| st.uma.close_popovers(),
    );

    let visible_cards = s.uma.visible_cards();
    let c_brief = visible_cards.iter().filter(|c| is_briefing_card(c)).count();
    let c_draft = visible_cards.iter().filter(|c| c.kind == "draft").count();
    let c_tasks = s.uma.cu_runs.len();
    let c_chat = s
        .chat_threads
        .get(s.active_chat)
        .map(|th| th.messages.len())
        .unwrap_or(0);

    let filter_count_for = |f: UmaStreamFilter| match f {
        UmaStreamFilter::All => visible_cards.len() + c_tasks + c_chat,
        UmaStreamFilter::Briefings => c_brief,
        UmaStreamFilter::Drafts => c_draft,
        UmaStreamFilter::Alerts => alert_count,
        UmaStreamFilter::Tasks => c_tasks,
        UmaStreamFilter::Chat => c_chat,
    };
    let cur_f = s.uma.stream_filter;
    let cur_f_count = filter_count_for(cur_f);
    let filter_trigger_label = if cur_f_count > 0 && cur_f != UmaStreamFilter::All {
        format!("{} ({cur_f_count})", cur_f.label())
    } else {
        format!("Filter: {}", cur_f.label())
    };

    let mut filter_menu = col()
        .w_full()
        .padding(5.0)
        .gap(1.0)
        .child(menu_header(t, "DAILY STREAM FILTER"));
    for f in UmaStreamFilter::ALL {
        let count = filter_count_for(f);
        let active = cur_f == f;
        let lbl = if count > 0 {
            format!("{} ({count})", f.label())
        } else {
            f.label().to_string()
        };
        let f_icon: &'static rune::Icon = match f {
            UmaStreamFilter::All => &ic::SPARKLES,
            UmaStreamFilter::Briefings => &ic::SUN,
            UmaStreamFilter::Drafts => &ic::PEN_LINE,
            UmaStreamFilter::Alerts => &ic::BELL,
            UmaStreamFilter::Tasks => &ic::CURSOR_CLICK,
            UmaStreamFilter::Chat => &ic::MESSAGE_SQUARE,
        };
        filter_menu = filter_menu.child(menu_item(
            t,
            format!("uma-filter-{:?}", f).to_ascii_lowercase(),
            lbl,
            None,
            Some(f_icon),
            active,
            active,
            None,
            move |st: &mut WatchmanState| {
                st.uma.stream_filter = f;
                st.uma.active_popover = None;
                if f == UmaStreamFilter::Alerts {
                    st.uma.active_drawer = Some(UmaDrawer::Alerts);
                }
            },
        ));
    }

    let filter_tip = format!(
        "{filter_trigger_label} — Filter today's daily UMA stream (Briefings, Drafts, Alerts, Tasks, Chat)"
    );
    let filter_dd = glass_popover(
        "uma-filter-pop",
        t,
        kit,
        overlays,
        s.uma.active_popover == Some(UmaPopover::Filter),
        Placement::TopStart,
        210.0,
        dropdown_trigger(
            t,
            "uma-filter-dd-trigger",
            if compact { String::new() } else { filter_trigger_label },
            Some(&ic::LIST_BULLET),
            cur_f != UmaStreamFilter::All,
            s.uma.active_popover == Some(UmaPopover::Filter),
            Some(filter_tip.as_str()),
            |st: &mut WatchmanState| {
                st.close_popovers();
                st.uma.toggle_popover(UmaPopover::Filter);
            },
        ),
        filter_menu,
        |st: &mut WatchmanState| st.uma.close_popovers(),
    );

    // ── 4. Top-Right Voice Help Blob (`VoiceHelpBlob.tsx` 1:1) INSIDE Composer Box ──
    let voice_help_pop = crate::shell::voice_help::composer_orb(
        s,
        t,
        kit,
        overlays,
        "chat",
        "uma-voice-help-btn",
    );

    let composer_top = row()
        .w_full()
        .px(12.0)
        .pt(8.0)
        .pb(2.0)
        .center_y()
        .justify_between()
        .gap(6.0)
        .child(
            row()
                .center_y()
                .gap(6.0)
                .child(upload_pop)
                .child(filter_dd),
        )
        .child(
            row()
                .center_y()
                .gap(6.0)
                .children(crate::shell::hands_free_stage::docked_controls_pill(s, t))
                .child(voice_help_pop),
        );

    // ── 5. Multi-row Wrapping Attachments Strip (never overflows horizontally) ──
    let attachments_strip = (!s.uma.attachments.is_empty()).then(|| {
        let mut grid = col()
            .key("uma-attachments-strip")
            .w_full()
            .px(12.0)
            .pt(4.0)
            .pb(2.0)
            .gap(6.0);
        for (r_idx, chunk) in s.uma.attachments.chunks(3).enumerate() {
            let mut line = row().key(format!("uma-att-row-{r_idx}")).w_full().gap(6.0);
            for att in chunk {
                let aid = att.id.clone();
                let att_preview = att.clone();
                let thumb = if let Some(img) = s.proj.media_images.get(&att.path) {
                    el().size(44.0, 32.0)
                        .shrink_by(0.0)
                        .radius(5.0)
                        .clip_rounded(5.0)
                        .border(t.hair, t.stroke)
                        .on_press(move |st: &mut WatchmanState, _: &mut rune::Tx| {
                            st.ensure_media_image(&att_preview.path);
                            st.preview_image = Some(att_preview.clone());
                        })
                        .pixels_fit(img.pixels(), SurfaceFit::Fill)
                } else {
                    el().size(32.0, 32.0)
                        .shrink_by(0.0)
                        .center()
                        .radius(5.0)
                        .fill(t.content.alpha(0.06))
                        .border(t.hair, t.stroke)
                        .child(glass_icon(t, &ic::FILE_TEXT, 14.0, t.accent))
                };
                line = line.child(
                    row()
                        .key(format!("uma-att-{}", att.id))
                        .grow(1.0)
                        .shrink()
                        .min_w(0.0)
                        .max_w(260.0)
                        .padding(4.0)
                        .gap(6.0)
                        .center_y()
                        .radius(8.0)
                        .fill(t.content.alpha(0.05))
                        .border(t.hair, t.stroke)
                        .child(thumb)
                        .child(
                            text(att.label.clone())
                                .font(typo::small())
                                .color(t.content)
                                .truncate(),
                        )
                        .child(icon_button(
                            t,
                            format!("uma-att-rm-{}", att.id),
                            &ic::CLOSE,
                            "Remove attachment",
                            18.0,
                            false,
                            false,
                            move |st: &mut WatchmanState| st.uma_remove_attachment(&aid),
                        )),
                );
            }
            grid = grid.child(line);
        }
        grid
    });

    // ── 6. Plain Transparent TextArea ──
    let editor = el().w_full().px(10.0).pt(2.0).pb(4.0).child(glass_textarea(
        kit,
        &s.chat_input,
        if busy {
            "Uma is replying — type to queue your next message…"
        } else {
            "Ask Uma anything, check markets/weather, draft replies, or run a desktop task…"
        },
        1,
        6,
        |st: &mut WatchmanState| &mut st.chat_input,
        |st: &mut WatchmanState, ev, _| {
            if crate::shell::composer_runner::handle_composer_runner_key(st, ev, false) {
                return true;
            }
            if ev.key == Key::Enter && !ev.mods.shift {
                st.send_chat();
                return true;
            }
            false
        },
    ));

    // ── 7. `+` Mode & Tools Popover (separate from top-left Upload!) ──
    let plus_pop = glass_popover(
        "uma-plus-pop",
        t,
        kit,
        overlays,
        s.uma.active_popover == Some(UmaPopover::Plus),
        Placement::TopStart,
        270.0,
        icon_button(
            t,
            "uma-plus-btn",
            &ic::PLUS,
            "Add mode or tool (Research, Whiteboard, AI View, Memory Target)",
            26.0,
            s.uma.active_popover == Some(UmaPopover::Plus)
                || s.uma.research_on
                || s.uma.whiteboard_on
                || s.uma.show_ai_view
                || s.uma.target != UmaChatTarget::Personal,
            false,
            |st: &mut WatchmanState| {
                st.close_popovers();
                st.uma.toggle_popover(UmaPopover::Plus);
            },
        ),
        col()
            .w_full()
            .padding(6.0)
            .gap(2.0)
            .child(menu_header(t, "MODES & TOOLS"))
            .child(menu_item(
                t,
                "uma-toggle-research",
                "Research (Live Web + Inmem)",
                Some("Gather live web sources before answering"),
                Some(&ic::COMPASS),
                s.uma.research_on,
                s.uma.research_on,
                None,
                |st: &mut WatchmanState| {
                    st.uma.research_on = !st.uma.research_on;
                    st.uma.active_popover = None;
                },
            ))
            .child(menu_item(
                t,
                "uma-toggle-whiteboard",
                "Whiteboard mode",
                Some("Sketch diagrams & visual flows alongside reply"),
                Some(&ic::LAYERS),
                s.uma.whiteboard_on,
                s.uma.whiteboard_on,
                None,
                |st: &mut WatchmanState| {
                    st.uma.whiteboard_on = !st.uma.whiteboard_on;
                    st.uma.active_popover = None;
                },
            ))
            .child(menu_item(
                t,
                "uma-toggle-aiview",
                "Show AI View trace",
                Some("Display auto-router focus & privacy shield per reply"),
                Some(&ic::EYE),
                s.uma.show_ai_view,
                s.uma.show_ai_view,
                None,
                |st: &mut WatchmanState| {
                    st.uma.show_ai_view = !st.uma.show_ai_view;
                    st.uma.active_popover = None;
                },
            ))
            .child(menu_divider(t))
            .child(menu_header(t, "MEMORY TARGET"))
            .children(UmaChatTarget::ALL.into_iter().map(|tgt| {
                let active = s.uma.target == tgt;
                menu_item(
                    t,
                    format!("uma-target-{tgt:?}"),
                    tgt.label(),
                    None,
                    Some(&ic::SPARKLES),
                    active,
                    active,
                    None,
                    move |st: &mut WatchmanState| {
                        st.uma.target = tgt;
                        st.uma.active_popover = None;
                    },
                )
            })),
        |st: &mut WatchmanState| st.uma.close_popovers(),
    );

    // ── 8. Assistant Dock Icons (`useAssistantComposerControls`: Controls, Alerts, Growth) ──
    let controls_btn = icon_button(
        t,
        "uma-dock-controls",
        &ic::SLIDERS,
        if s.uma.settings.kill_all {
            "Assistant Controls (Actions Paused)"
        } else {
            "Assistant Controls, Guards & Persona"
        },
        26.0,
        s.uma.active_drawer == Some(UmaDrawer::Controls) || s.uma.settings.kill_all,
        false,
        |st: &mut WatchmanState| st.uma.toggle_drawer(UmaDrawer::Controls),
    );

    let alerts_btn = icon_button(
        t,
        "uma-dock-alerts",
        &ic::BELL,
        if alert_count > 0 {
            "Proactive Alerts (active alerts)"
        } else {
            "Proactive Alerts"
        },
        26.0,
        s.uma.active_drawer == Some(UmaDrawer::Alerts) || alert_count > 0,
        false,
        |st: &mut WatchmanState| st.uma.toggle_drawer(UmaDrawer::Alerts),
    );

    let growth_btn = icon_button(
        t,
        "uma-dock-growth",
        &ic::CHART_BREAKOUT_SQUARE,
        "Social Growth Copilot & Schedule",
        26.0,
        s.uma.active_drawer == Some(UmaDrawer::Growth),
        false,
        |st: &mut WatchmanState| st.uma_toggle_growth_drawer(),
    );

    // ── 9. Full Unified AI Selector (1:1 with Session: All, Favorites, CLIs, Accounts, Incode APIs, Effort & Fast; Chat-isolated!) ──
    let chat_model_pop =
        chat_model_picker_popover_compact(s, t, kit, overlays, Placement::TopStart, compact);

    // ── 10. Right-side: Uma Live toggle + Hands-Free/Mic/VoiceOptions + Send/Stop ──
    let uma_live_btn = icon_button(
        t,
        "uma-live-btn",
        &ic::VIDEO,
        if s.live.open {
            "Close Watchman Live Stage"
        } else {
            "Open Watchman Live (Camera / Screen / Voice Stage)"
        },
        26.0,
        s.live.open,
        false,
        |st: &mut WatchmanState| {
            if st.live.open {
                st.close_watchman_live();
            } else {
                let (mode, room_id, title) = if st.uma.target == UmaChatTarget::Team {
                    let tid = st
                        .wp_pages
                        .teams
                        .first()
                        .map(|tm| tm.id.clone())
                        .unwrap_or_else(|| "local".into());
                    let tname = st
                        .wp_pages
                        .teams
                        .first()
                        .map(|tm| format!("{} · Live", tm.name))
                        .unwrap_or_else(|| "Team Live".into());
                    (
                        watchman_engine::WatchmanLiveMode::Team,
                        watchman_engine::team_live_room_id(&tid),
                        tname,
                    )
                } else {
                    let chat_id = st
                        .chat_threads
                        .get(st.active_chat)
                        .map(|th| th.id.as_str());
                    (
                        watchman_engine::WatchmanLiveMode::Uma,
                        watchman_engine::uma_live_room_id(chat_id),
                        "Uma Live".into(),
                    )
                };
                st.open_watchman_live(mode, room_id, title);
            }
        },
    );

    let voice_group = voice_controls(s, t, kit, overlays);

    let send_btn = {
        let show_stop = busy && !has_text;
        let base = el()
            .key("chat-send-btn")
            .role("button")
            .label(if show_stop {
                "Stop generating"
            } else if busy {
                "Queue follow-up"
            } else {
                "Send message"
            })
            .help(if show_stop {
                "Stop active Chat reply & speech"
            } else if busy {
                "Send queued follow-up (Enter)"
            } else {
                "Send to Uma (Enter)"
            })
            .size(27.0, 27.0)
            .center()
            .hover(t.selection)
            .press(t.selection_strong)
            .on_press(move |st: &mut WatchmanState| {
                if show_stop {
                    st.stop_chat_turn();
                } else {
                    st.send_chat();
                }
            })
            .child(glass_icon(
                t,
                if show_stop {
                    &ic::STOP_SQUARE
                } else {
                    &ic::ARROW_UP
                },
                13.5,
                if show_stop {
                    t.danger
                } else if has_text {
                    t.content
                } else {
                    t.content_muted
                },
            ));
        if has_text || busy {
            neu_raised(base, t, 8.0)
        } else {
            neu_outset(base, t, 8.0)
        }
    };

    // Active mode & tool chips sit INLINE in the bottom toolbar row right before the Model Picker!
    // Responsive wrapping ensures NO right-side icon (`Live`, `Mic`, `Hands-free`, `Send`) is ever clipped!
    let mut left_toolbar = row()
        .flex_wrap()
        .grow(1.0)
        .min_w(0.0)
        .center_y()
        .gap(4.0)
        .child(plus_pop)
        .child(controls_btn)
        .child(alerts_btn)
        .child(growth_btn);

    if s.uma.target != UmaChatTarget::Personal {
        let target_tip = format!("Target: {} (click to reset to Personal)", s.uma.target.label());
        left_toolbar = left_toolbar.child(chip_button(
            t,
            "uma-target-chip",
            if compact { "" } else { s.uma.target.short_label() },
            Some(&ic::GLOBE),
            true,
            target_tip,
            |st: &mut WatchmanState| st.uma.target = UmaChatTarget::Personal,
        ));
    }
    if s.uma.research_on {
        left_toolbar = left_toolbar.child(chip_button(
            t,
            "uma-chip-research",
            if compact { "" } else { "Research" },
            Some(&ic::COMPASS),
            true,
            "Disable live web research for this turn",
            |st: &mut WatchmanState| st.uma.research_on = false,
        ));
    }
    if s.uma.whiteboard_on {
        left_toolbar = left_toolbar.child(chip_button(
            t,
            "uma-chip-whiteboard",
            if compact { "" } else { "Whiteboard" },
            Some(&ic::LAYERS),
            true,
            "Disable whiteboard mode",
            |st: &mut WatchmanState| st.uma.whiteboard_on = false,
        ));
    }
    if s.uma.show_ai_view {
        left_toolbar = left_toolbar.child(chip_button(
            t,
            "uma-chip-aiview",
            if compact { "" } else { "AI View" },
            Some(&ic::EYE),
            true,
            "Hide routing & privacy trace",
            |st: &mut WatchmanState| st.uma.show_ai_view = false,
        ));
    }
    left_toolbar = left_toolbar.child(
        el().min_w(0.0)
            .max_w(if compact { 32.0 } else { 210.0 })
            .child(chat_model_pop),
    );

    let toolbar = row()
        .flex_wrap()
        .w_full()
        .min_w(0.0)
        .px(if compact { 8.0 } else { 10.0 })
        .pb(8.0)
        .pt(2.0)
        .gap(if compact { 4.0 } else { 6.0 })
        .center_y()
        .justify_between()
        .child(left_toolbar)
        .child(
            row()
                .shrink_by(0.0)
                .center_y()
                .gap(if compact { 3.0 } else { 4.0 })
                .child(uma_live_btn)
                .child(voice_group)
                .child(send_btn),
        );

    let composer_box = el()
        .key("chat-composer")
        .w_full()
        .max_w(860.0)
        .on_layout(|st: &mut WatchmanState, rect| {
            st.composer_voice.chat_composer_rect = Some(rect);
        })
        .child(glass_box(
            t,
            12.0,
            col()
                .w_full()
                .child(composer_top)
                .children(attachments_strip)
                .child(editor)
                .child(toolbar),
        ));

    col()
        .key("chat-composer-wrap")
        .w_full()
        .min_w(0.0)
        .items_center()
        .px(dock_px)
        .pb(14.0)
        .pt(4.0)
        .children(drawers::view(s, t, kit))
        .children(cu_banner)
        .children(haru_hold_banner)
        .children(queue_strip)
        .child(composer_box)
}
