//! Glass Session Composer (`ComposerTopBar`, Upload, Project/Branch, Cache/Context meters,
//! transparent `.plain()` TextArea, active mode chips, and 3-part Voice controls).

#![forbid(unsafe_code)]

use rune::{Color, El, Icon, Key, ScrollSpec, SurfaceFit, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, DropdownOption, button, cache_meter, chip_button, context_meter,
    dropdown, glass_box, glass_icon, glass_popover, glass_textarea, icon_button, menu_divider,
    menu_header, menu_item, neu_dome_meter, neu_outset, neu_raised, offline_badge, segment_button,
    segmented_tray, toggle, water_tube_bar,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use super::pickers::{
    model_picker_popover_compact, plus_menu_popover, proxy_picker_popover_compact,
};
use crate::state::{MessageMode, SessionPopover, SessionRecord, WatchmanState};

/// Exact Watchman Glass Composer (`Composer.tsx` + `ComposerTopBar.tsx` +
/// `ComposerPlusMenu.tsx` + `ModelPicker.tsx` + `AccessPicker.tsx` + `VoiceButton.tsx`)
/// built with canonical `watchman-kit` curved glass boxes and anchored glass popovers!
pub(super) fn view(
    s: &WatchmanState,
    sess: Option<&SessionRecord>,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let is_blank_new = sess.is_some_and(|x| x.is_new_project || x.project_path.trim().is_empty());
    let proj_name = if is_blank_new {
        "New project"
    } else {
        s.current_project()
            .map(|p| p.name.as_str())
            .unwrap_or("Workspace")
    };
    let branch = if is_blank_new {
        ""
    } else {
        s.current_project()
            .map(|p| p.branch.as_str())
            .filter(|b| !b.is_empty())
            .unwrap_or("—")
    };
    let cache_warm = sess.map(|x| x.cache_warm).unwrap_or(false);
    let ctx_pct = sess.map(|x| x.context_pct).unwrap_or(0);
    let ctx_used_tokens = sess.map(|x| x.context_tokens).unwrap_or(0);
    let busy = sess.map(|x| x.busy).unwrap_or(false);
    // Strict parity with OLD Watchman (`ComposerTopBar.tsx` / `ContextMeter.tsx`):
    // Reminder, Hot Cache, and Context/Compact controls stay HIDDEN when no session is running yet!
    let has_active_session =
        !is_blank_new && sess.is_some_and(|x| !x.turns.is_empty() || x.busy);
    // Read composer text strictly from the active session's owned draft so another project's
    // unsent text never flashes or leaks when switching projects or opening a new session.
    let empty_input = rune::TextEdit::default();
    let active_input = s.active_session_input_for_view().unwrap_or(&empty_input);
    let has_text = !active_input.text.trim().is_empty() || !s.session_attachments.is_empty();
    // Responsive icon-only mode when split pane is open or window shrinks (< 580px composer width).
    let cw = s.session_composer_width();
    let compact = cw < 580.0;
    let dock_px = if compact { 10.0 } else { 24.0 };

    // ── Row 1: Exact `ComposerTopBar` with Upload, Project, Branch, Cache, Context, VoiceHelp ──
    let upload_pop = glass_popover(
        "comp-upload-pop",
        t,
        kit,
        overlays,
        s.active_popover == Some(SessionPopover::Upload),
        Placement::TopStart,
        220.0,
        icon_button(
            t,
            "comp-upload",
            &ic::CLOUD_UPLOAD,
            "Upload file, image, video, audio or PDF scan",
            24.0,
            s.active_popover == Some(SessionPopover::Upload),
            true,
            |s: &mut WatchmanState| s.toggle_popover(SessionPopover::Upload),
        ),
        col()
            .w_full()
            .padding(5.0)
            .gap(1.0)
            .child(menu_header(t, "UPLOAD & SCAN"))
            .child(menu_item(
                t,
                "up-file",
                "Upload file",
                Some("Attach source, docs, or data"),
                Some(&ic::FILE_TEXT),
                false,
                false,
                None,
                |s: &mut WatchmanState| s.session_pick_and_attach_upload("file"),
            ))
            .child(menu_item(
                t,
                "up-image",
                "Upload image",
                Some("Screenshots or UI mocks"),
                Some(&ic::IMAGE),
                false,
                false,
                None,
                |s: &mut WatchmanState| s.session_pick_and_attach_upload("image"),
            ))
            .child(menu_item(
                t,
                "up-clip-image",
                "Paste clipboard image",
                Some("Attach screenshot from OS clipboard"),
                Some(&ic::IMAGE_PLUS),
                false,
                false,
                None,
                |s: &mut WatchmanState| s.paste_clipboard_image_into_session(),
            ))
            .child(menu_item(
                t,
                "up-video",
                "Upload video",
                Some("Screen recordings"),
                Some(&ic::VIDEO),
                false,
                false,
                None,
                |s: &mut WatchmanState| s.session_pick_and_attach_upload("video"),
            ))
            .child(menu_item(
                t,
                "up-audio",
                "Upload audio",
                Some("Voice memos & meetings"),
                Some(&ic::MIC),
                false,
                false,
                None,
                |s: &mut WatchmanState| s.session_pick_and_attach_upload("audio"),
            ))
            .child(menu_item(
                t,
                "up-pdf",
                "PDF scan (OCR)",
                Some("Extract text & tables"),
                Some(&ic::SCAN_TEXT),
                false,
                false,
                None,
                |s: &mut WatchmanState| s.session_pick_and_attach_upload("pdf"),
            )),
        |s: &mut WatchmanState| s.close_popovers(),
    );

    let project_opts: Vec<DropdownOption> = s
        .engine
        .projects
        .iter()
        .enumerate()
        .map(|(i, p)| DropdownOption::simple(i.to_string(), p.name.clone()).with_subtitle(p.path.clone()))
        .collect();
    let project_tip = format!("Project: {proj_name} — Switch active project workspace");
    let project_dd = dropdown(
        "comp-project-dd",
        t,
        kit,
        overlays,
        s.active_popover == Some(SessionPopover::Project),
        Placement::TopStart,
        290.0,
        Some("PROJECT WORKSPACE"),
        if compact { "" } else { proj_name },
        Some(&ic::FOLDER),
        true,
        Some(project_tip.as_str()),
        &project_opts,
        &s.active_project.to_string(),
        None,
        |s: &mut WatchmanState| s.toggle_popover(SessionPopover::Project),
        |s: &mut WatchmanState| s.close_popovers(),
        |s: &mut WatchmanState, id| {
            if let Ok(idx) = id.parse::<usize>() {
                s.select_project(idx);
            }
        },
    );

    let branch_opts: Vec<DropdownOption> = s
        .current_project()
        .map(|p| {
            p.branches
                .iter()
                .map(|b| DropdownOption::simple(b.clone(), b.clone()))
                .collect()
        })
        .unwrap_or_default();
    let branch_tip = format!("Branch: {branch} — Local Git branches in this project");
    let branch_dd = if is_blank_new {
        button(
            t,
            "comp-create-new-project-btn",
            if compact { "" } else { "Create project folder…" },
            ButtonKind::Secondary,
            ButtonSize::Xs,
            Some(&ic::FOLDER_PLUS),
            None,
            Some("Create a brand-new folder + git repo in your projects folder"),
            |st: &mut WatchmanState| {
                super::question_card::open_new_project_modal_for_session(st);
            },
        )
    } else {
        dropdown(
            "comp-branch-dd",
            t,
            kit,
            overlays,
            s.active_popover == Some(SessionPopover::Branch),
            Placement::TopStart,
            230.0,
            Some("GIT BRANCHES"),
            if compact { "" } else { branch },
            Some(&ic::GIT_BRANCH),
            false,
            Some(branch_tip.as_str()),
            &branch_opts,
            branch,
            None,
            |s: &mut WatchmanState| s.toggle_popover(SessionPopover::Branch),
            |s: &mut WatchmanState| s.close_popovers(),
            |s: &mut WatchmanState, b| s.session_switch_git_branch(b),
        )
    };

    // Compute live prompt cache warmth for BOTH 5-min hot cache & 1-hr extended hot cache windows
    let cache_last_ms = sess.map(|x| x.cache_last_used_ms).unwrap_or(0);
    let now_ms = watchman_engine::current_unix_ms();
    let win_5m_ms: i64 = 5 * 60 * 1000;
    let win_1h_ms: i64 = 60 * 60 * 1000;
    let elapsed_ms = if !cache_warm {
        win_1h_ms
    } else if cache_last_ms <= 0 {
        0
    } else {
        (now_ms - cache_last_ms).max(0)
    };
    let rem_5m_ms = (win_5m_ms - elapsed_ms).max(0);
    let rem_1h_ms = (win_1h_ms - elapsed_ms).max(0);
    let ratio_5m = if cache_warm {
        (rem_5m_ms as f32 / win_5m_ms as f32).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let ratio_1h = if cache_warm {
        (rem_1h_ms as f32 / win_1h_ms as f32).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let label_5m = if rem_5m_ms > 0 {
        let secs = (rem_5m_ms + 999) / 1000;
        format!("{}m {:02}s", secs / 60, secs % 60)
    } else {
        "Cold".to_string()
    };
    let label_1h = if rem_1h_ms > 0 {
        let mins = (rem_1h_ms + 59_999) / 60_000;
        format!("{mins}m")
    } else {
        "Cold".to_string()
    };
    let cache_warmth = if ratio_5m > 0.01 {
        0.55 + ratio_5m * 0.45
    } else {
        ratio_1h * 0.55
    };
    let cache_tip = if rem_5m_ms > 0 {
        format!("5m Hot Cache: {label_5m} · 1h Cache: {label_1h} left")
    } else if rem_1h_ms > 0 {
        format!("5m Hot Cache expired · 1h Extended Cache: {label_1h} left")
    } else {
        "Prompt cache cold · Next turn warms 5m & 1h prefix cache".to_string()
    };
    let hot_col = Color::srgb_u8(248, 113, 113);
    let warm_col = Color::srgb_u8(245, 158, 11);
    let cool_col = Color::srgb_u8(56, 189, 248);
    let col_5m = if ratio_5m > 0.35 {
        hot_col
    } else if ratio_5m > 0.0 {
        warm_col
    } else {
        t.content_faint
    };
    let col_1h = if ratio_1h > 0.25 {
        cool_col
    } else if ratio_1h > 0.0 {
        warm_col
    } else {
        t.content_faint
    };
    let cache_pop = has_active_session.then(|| {
        glass_popover(
            "comp-cache-pop",
            t,
            kit,
            overlays,
            s.active_popover == Some(SessionPopover::Cache),
            Placement::TopEnd,
            268.0,
            cache_meter(
                t,
                "comp-cache-meter",
                cache_warmth,
                s.active_popover == Some(SessionPopover::Cache),
                cache_tip.clone(),
                |s: &mut WatchmanState| {
                    s.toggle_popover(SessionPopover::Cache);
                },
            ),
            col()
                .w_full()
                .padding(12.0)
                .gap(8.0)
                .child(menu_header(t, "HOT PROMPT CACHE"))
                .child(
                    row()
                        .w_full()
                        .justify_around()
                        .center_y()
                        .gap(10.0)
                        .child(neu_dome_meter(t, ratio_5m, col_5m, label_5m, "5m hot", 104.0))
                        .child(neu_dome_meter(t, ratio_1h, col_1h, label_1h, "1h hot", 104.0)),
                )
                .child(
                    text(cache_tip)
                        .font(typo::small())
                        .color(t.content_muted)
                        .wrap(),
                ),
            |s: &mut WatchmanState| s.close_popovers(),
        )
    });

    // Compute exact model context limit & used tokens (`contextUsage.ts` 1:1)
    let active_agent = sess
        .map(|x| x.agent.as_str())
        .filter(|a| !a.trim().is_empty())
        .unwrap_or(s.selected_agent.as_str());
    let active_model = sess
        .and_then(|x| x.turns.last().map(|tr| tr.model.as_str()))
        .filter(|m| !m.trim().is_empty())
        .or_else(|| sess.map(|x| x.model.as_str()).filter(|m| !m.trim().is_empty()))
        .unwrap_or(s.selected_model.as_str());
    let ctx_window = crate::state::session_fallback::context_window_for_model(
        active_agent,
        active_model,
    );
    let effective_used = if ctx_used_tokens > 0 {
        ctx_used_tokens
    } else if ctx_pct > 0 {
        ((ctx_window as f64) * (ctx_pct as f64 / 100.0)).round() as u64
    } else {
        0
    };
    let effective_pct = if ctx_used_tokens > 0 && ctx_window > 0 {
        ((ctx_used_tokens as f64 / ctx_window as f64) * 100.0)
            .round()
            .clamp(0.0, 100.0) as u8
    } else {
        ctx_pct
    };
    let used_fmt = format_compact_tokens(effective_used);
    let win_fmt = format_compact_tokens(ctx_window);
    let ctx_col = if effective_pct >= 90 {
        hot_col
    } else if effective_pct >= 75 {
        warm_col
    } else if effective_pct >= 45 {
        cool_col
    } else {
        Color::srgb_u8(45, 212, 191)
    };
    let ctx_tip = format!("Context: {effective_pct}% ({used_fmt} / {win_fmt} tokens · {active_model})");
    let ctx_pop = has_active_session.then(|| {
        glass_popover(
            "comp-context-pop",
            t,
            kit,
            overlays,
            s.active_popover == Some(SessionPopover::Context),
            Placement::TopEnd,
            264.0,
            context_meter(
                t,
                "comp-context-meter",
                effective_pct,
                ctx_tip.clone(),
                |s: &mut WatchmanState| s.toggle_popover(SessionPopover::Context),
            ),
            col()
                .w_full()
                .padding(12.0)
                .gap(8.0)
                .child(
                    row()
                        .w_full()
                        .min_w(0.0)
                        .center_y()
                        .justify_between()
                        .gap(8.0)
                        .child(
                            text("CONTEXT WINDOW")
                                .font(typo::section_title())
                                .color(t.content_faint),
                        )
                        .child(
                            text(format!("{effective_pct}%"))
                                .key("ctx-pct-label")
                                .font(typo::mono())
                                .color(ctx_col),
                        ),
                )
                .child(
                    el().w_full().center().child(neu_dome_meter(
                        t,
                        (effective_pct as f32) / 100.0,
                        ctx_col,
                        format!("{used_fmt} / {win_fmt}"),
                        format!("{win_fmt} model limit"),
                        148.0,
                    )),
                )
                .child(water_tube_bar(
                    t,
                    (effective_pct as f32) / 100.0,
                    ctx_col,
                    4,
                    6.0,
                ))
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .justify_between()
                        .gap(6.0)
                        .child(
                            text(if active_model.trim().is_empty() {
                                "Active model".to_string()
                            } else {
                                active_model.to_string()
                            })
                            .font(typo::badge())
                            .color(t.content_secondary)
                            .min_w(0.0)
                            .truncate(),
                        )
                        .child(
                            text(format!("{used_fmt} used / {win_fmt}"))
                                .font(typo::badge())
                                .color(t.content_muted),
                        ),
                )
                .child(
                    text("Compact summarizes older turns into Inmem handoff memory.")
                        .font(typo::badge())
                        .color(t.content_faint)
                        .wrap(),
                )
                .child(if busy {
                    button(
                        t,
                        "ctx-compact-btn",
                        "Compact now",
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        Some(&ic::ARCHIVE),
                        None,
                        Some("Wait for the active turn to finish before compacting"),
                        |_s: &mut WatchmanState| {},
                    )
                    .opacity(0.45)
                } else {
                    button(
                        t,
                        "ctx-compact-btn",
                        "Compact now",
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        Some(&ic::ARCHIVE),
                        None,
                        None,
                        |s: &mut WatchmanState| {
                            s.close_popovers();
                            if !s.sessions.is_empty() {
                                let idx = s.active_session.min(s.sessions.len().saturating_sub(1));
                                s.compact_or_clear_session(idx, false);
                            }
                        },
                    )
                }),
            |s: &mut WatchmanState| s.close_popovers(),
        )
    });

    let reminder_pop =
        has_active_session.then(|| super::session_polish::reminder_popover(s, t, kit, overlays));

    let top_bar = row()
        .key("composer-top-bar")
        .w_full()
        .min_w(0.0)
        .px(if compact { 8.0 } else { 12.0 })
        .pt(9.0)
        .pb(2.0)
        .gap(4.0)
        .center_y()
        .justify_between()
        .child(
            row()
                .min_w(0.0)
                .center_y()
                .gap(4.0)
                .child(upload_pop)
                .child(project_dd)
                .child(branch_dd)
                .child(super::session_polish::link_work_item_trigger(s, t)),
        )
        .child(
            row()
                .shrink_by(0.0)
                .center_y()
                .gap(if compact { 4.0 } else { 6.0 })
                .children((!s.engine.inmem.online).then(|| {
                    offline_badge(
                        t,
                        "comp-offline-badge",
                        "inmem :9180 offline — start engine to sync models, proxy & sessions",
                    )
                }))
                .children(crate::shell::hands_free_stage::docked_controls_pill(s, t))
                .children(reminder_pop)
                .children(cache_pop)
                .children(ctx_pop)
                .child(crate::shell::voice_help::composer_orb(
                    s,
                    t,
                    kit,
                    overlays,
                    "composer",
                    "comp-voice-help-btn",
                )),
        );

    // ── Row 2: Pure transparent `.plain()` auto-growing TextArea (keyed per session) ──
    let composer_key = format!(
        "session-composer-{}",
        sess.map(|x| x.id.as_str()).unwrap_or("none")
    );
    let editor = el().key(composer_key).w_full().px(10.0).py(4.0).child(glass_textarea(
        kit,
        active_input,
        "Ask, build, / for commands, @ for references...",
        1,
        6,
        |s: &mut WatchmanState| s.active_session_input_mut(),
        |s: &mut WatchmanState, ev, _| {
            s.sync_active_session_context();
            if crate::shell::composer_runner::handle_composer_runner_key(
                s,
                ev,
                true,
            ) {
                return true;
            }
            if super::composer_pickers::handle_autocomplete_key(s, &ev.key, ev.mods.shift) {
                return true;
            }
            if (ev.mods.ctrl || ev.mods.cmd)
                && ev.mods.shift
                && matches!(&ev.key, Key::Text(c) if c.eq_ignore_ascii_case("v"))
            {
                s.paste_clipboard_image_into_session();
                return true;
            }
            if ev.key == Key::Up && s.session_input.text.trim().is_empty()
                && let Some(last) = s
                    .current_session()
                    .and_then(|sess| sess.turns.last())
                    .map(|tr| tr.user_prompt.clone())
                    .filter(|p| !p.trim().is_empty())
                {
                    s.session_input = rune::TextEdit::new(last);
                    return true;
                }
            if ev.key == Key::Enter && !ev.mods.shift {
                let raw = s.session_input.text.trim().to_string();
                if let Some(rest) = raw
                    .strip_prefix("/btw ")
                    .or_else(|| raw.strip_prefix("/BTW "))
                {
                    let q = rest.trim().to_string();
                    s.session_input = rune::TextEdit::default();
                    s.run_btw_side_question(q);
                    return true;
                }
                s.send_session_turn();
                return true;
            }
            false
        },
    ));

    // ── Row 3: Exact `ComposerActionBar` ──
    // Left: `+` ComposerPlusMenu (`Plan`, `Operator`, `Orchestrator`, `Draft`, `Research`, `Whiteboard`) + active removable mode pills
    let plus_menu = plus_menu_popover(s, t, kit, overlays);
    let mut left_actions = row().min_w(0.0).center_y().gap(4.0).child(plus_menu);
    for &mode in &s.active_modes {
        let chip_label: String = if compact {
            String::new()
        } else if mode == MessageMode::Orchestrator {
            match s.orchestration_stage {
                Some(stage) => format!("Orchestrator · {}", stage.pill_label()),
                None => "Orchestrator".into(),
            }
        } else {
            mode.short_label().into()
        };
        let chip_tip = if mode == MessageMode::Orchestrator {
            match s.orchestration_stage {
                Some(stage) => format!("{} (click to return to Full Orchestrator)", stage.stage_label()),
                None => "Orchestrator default mode (click to switch to direct agent)".into(),
            }
        } else {
            format!("{} (click to remove)", mode.label())
        };
        left_actions = left_actions.child(chip_button(
            t,
            format!("active-mode-{:?}", mode),
            chip_label,
            Some(mode_icon(mode)),
            true,
            chip_tip,
            move |s: &mut WatchmanState| s.toggle_mode(mode),
        ));
    }

    // Right: Unified ModelPicker (includes Effort, Accounts & Incode APIs) + Proxy AccessPicker + VoiceButton + Send / Stop
    let model_picker = model_picker_popover_compact(s, t, kit, overlays, Placement::TopEnd, compact);
    let proxy_picker = proxy_picker_popover_compact(s, t, kit, overlays, compact);
    let voice_group = voice_controls(s, t, kit, overlays);

    // When `busy && has_text`, render BOTH Stop (`comp-stop`) and Send follow-up (`comp-send`)
    // so the user can queue/steer follow-ups without losing the Stop button!
    let stop_alongside = (busy && has_text).then(|| {
        neu_raised(
            el().key("comp-stop")
                .role("button")
                .label("Stop")
                .help("Stop current turn")
                .size(27.0, 27.0)
                .center()
                .hover(t.danger.alpha(0.16))
                .press(t.danger.alpha(0.28))
                .on_press(|s: &mut WatchmanState| s.request_stop_session_turn())
                .child(glass_icon(t, &ic::STOP_SQUARE, 13.5, t.danger)),
            t,
            8.0,
        )
    });

    let send_acts_as_stop = busy && !has_text;
    let send_btn_base = el()
        .key("comp-send")
        .role("button")
        .label(if send_acts_as_stop { "Stop" } else { "Send" })
        .help(if send_acts_as_stop {
            "Stop current turn"
        } else if busy {
            "Send follow-up (Enter)"
        } else {
            "Send message (Enter)"
        })
        .size(27.0, 27.0)
        .center()
        .hover(t.selection)
        .press(t.selection_strong)
        .on_press(move |s: &mut WatchmanState| {
            if send_acts_as_stop {
                s.request_stop_session_turn();
            } else {
                s.send_session_turn();
            }
        })
        .child(glass_icon(
            t,
            if send_acts_as_stop {
                &ic::STOP_SQUARE
            } else {
                &ic::ARROW_UP
            },
            13.5,
            if send_acts_as_stop {
                t.danger
            } else if has_text {
                t.content
            } else {
                t.content_muted
            },
        ));
    let send_btn = if has_text || busy {
        neu_raised(send_btn_base, t, 8.0)
    } else {
        neu_outset(send_btn_base, t, 8.0)
    };

    let action_bar = row()
        .key("composer-action-bar")
        .w_full()
        .min_w(0.0)
        .px(if compact { 8.0 } else { 10.0 })
        .pb(8.0)
        .pt(2.0)
        .gap(4.0)
        .center_y()
        .justify_between()
        .child(left_actions)
        .child(
            row()
                .shrink_by(0.0)
                .center_y()
                .gap(if compact { 3.0 } else { 4.0 })
                .child(model_picker)
                .child(proxy_picker)
                .child(voice_group)
                .children(stop_alongside)
                .child(send_btn),
        );

    let attachments_strip = (!s.session_attachments.is_empty()).then(|| {
        let mut grid = col()
            .key("composer-attachments-strip")
            .w_full()
            .px(12.0)
            .pt(6.0)
            .pb(2.0)
            .gap(6.0);
        for (row_idx, chunk) in s.session_attachments.chunks(3).enumerate() {
            let mut line = row()
                .key(format!("comp-att-row-{row_idx}"))
                .w_full()
                .gap(6.0);
            for att in chunk {
                let aid = att.id.clone();
                let att_preview = att.clone();
                let thumb = if let Some(img) = s.proj.media_images.get(&att.path) {
                    el().size(56.0, 40.0)
                        .shrink_by(0.0)
                        .radius(6.0)
                        .clip_rounded(6.0)
                        .border(t.hair, t.stroke)
                        .help("Click to view full image")
                        .on_press(move |st: &mut WatchmanState, _: &mut rune::Tx| {
                            st.ensure_media_image(&att_preview.path);
                            st.preview_image = Some(att_preview.clone());
                        })
                        .pixels_fit(img.pixels(), SurfaceFit::Fill)
                } else {
                    el().size(56.0, 40.0)
                        .shrink_by(0.0)
                        .center()
                        .radius(6.0)
                        .fill(t.content.alpha(0.06))
                        .border(t.hair, t.stroke)
                        .help("Click to view full image")
                        .on_press(move |st: &mut WatchmanState, _: &mut rune::Tx| {
                            st.ensure_media_image(&att_preview.path);
                            st.preview_image = Some(att_preview.clone());
                        })
                        .child(glass_icon(t, &ic::IMAGE, 16.0, t.accent))
                };
                line = line.child(
                    row()
                        .key(format!("comp-att-{}", att.id))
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
                            col()
                                .grow(1.0)
                                .shrink()
                                .min_w(0.0)
                                .gap(1.0)
                                .child(
                                    text(att.label.clone())
                                        .font(typo::badge())
                                        .color(t.content)
                                        .truncate(),
                                )
                                .child(
                                    text("Click to view")
                                        .font(typo::badge())
                                        .color(t.content_faint)
                                        .truncate(),
                                ),
                        )
                        .child(icon_button(
                            t,
                            format!("comp-att-rm-{}", att.id),
                            &ic::CLOSE,
                            "Remove image",
                            18.0,
                            false,
                            false,
                            move |st: &mut WatchmanState| st.remove_session_attachment(&aid),
                        )),
                );
            }
            grid = grid.child(line);
        }
        grid
    });

    let composer_inner = col()
        .w_full()
        .children(roadmap_progress_strip(s, t, is_blank_new))
        .child(top_bar)
        .children(attachments_strip)
        .child(editor)
        .child(action_bar);
    let box_el = el()
        .key("session-composer-box")
        .w_full()
        .max_w(860.0)
        .on_layout(|st: &mut WatchmanState, rect| {
            st.composer_voice.session_composer_rect = Some(rect);
        })
        .child(glass_box(t, 12.0, composer_inner));

    col()
        .key("session-composer-dock")
        .w_full()
        .min_w(0.0)
        .items_center()
        .px(dock_px)
        .pb(14.0)
        .pt(if busy && s.agent_sec.chat_prefs.composer_mascot {
            1.0
        } else {
            6.0
        })
        .children(haru_held_draft_banner(s, t))
        .children(super::composer_pickers::composer_autocomplete_popup(s, t))
        .child(box_el)
}

/// Compact token formatter (`contextUsage.ts` `formatTokens` 1:1): `980`, `42.5K`, `200K`, `1M`.
fn format_compact_tokens(count: u64) -> String {
    if count < 1_000 {
        count.to_string()
    } else if count < 1_000_000 {
        let k = (count as f64) / 1_000.0;
        if k < 10.0 {
            let s = format!("{k:.1}");
            format!("{}K", s.trim_end_matches(".0"))
        } else {
            format!("{}K", k.round() as u64)
        }
    } else {
        let m = (count as f64) / 1_000_000.0;
        if m < 10.0 {
            let s = format!("{m:.1}");
            format!("{}M", s.trim_end_matches(".0"))
        } else {
            format!("{}M", m.round() as u64)
        }
    }
}

/// Integrated top-of-composer Roadmap liquid water-tube progress header:
/// - Lives INSIDE the top edge of `session-composer-box` (part of the chat input box)
/// - Thin animated 60 FPS WGSL liquid water-tube meter showing milestones & sub-parts
/// - Clicking opens Automations › Proxy Roadmap for the active project
/// - Vanishes completely once every milestone is completed (`summary.finished`)!
fn roadmap_progress_strip(
    s: &WatchmanState,
    t: &WatchmanTheme,
    is_blank_new: bool,
) -> Option<El> {
    if is_blank_new {
        return None;
    }
    let base_summary = s.ws_tabs.roadmap_summary.as_ref()?;
    let cwd = s.active_workspace_cwd();
    let orch_prog = s.active_project_orch_progress(&cwd);
    let summary = match orch_prog {
        Some((done_t, acc_t, total_t, _)) => {
            crate::state::workspace_tabs::enrich_roadmap_summary_with_orch(
                base_summary,
                done_t,
                acc_t,
                total_t,
            )
        }
        None => base_summary.clone(),
    };
    // Vanish completely once all milestones are finished!
    if summary.finished || (summary.total > 0 && summary.done >= summary.total) {
        return None;
    }
    let pct = (summary.progress_permille as f32 / 1000.0).clamp(0.0, 1.0);
    let water_col = if summary.held {
        t.content_muted
    } else {
        Color::srgb_u8(56, 189, 248)
    };
    let count_badge = if summary.parts_total > 0 {
        let unit = if base_summary.parts_total == 0 && orch_prog.is_some() {
            "tasks"
        } else {
            "parts"
        };
        format!(
            "{}/{} · {}/{} {unit}",
            summary.done, summary.total, summary.parts_done, summary.parts_total
        )
    } else {
        format!("{}/{}", summary.done, summary.total)
    };
    Some(
        col()
            .key("roadmap-progress-strip")
            .w_full()
            .role("button")
            .label("Project roadmap progress")
            .help(format!("{}\n\nClick to open Proxy Roadmap", summary.detail))
            .hover(t.selection_subtle)
            .on_press(|st: &mut WatchmanState| {
                let cwd = st.active_workspace_cwd();
                if cwd.is_empty() {
                    return;
                }
                st.project_board.open = false;
                st.navigate(crate::state::Page::Automations);
                st.open_builtin_selection(Some(crate::state::BuiltinSelection::Proxy(Some(cwd))));
                st.auto.proxy_chat_open = false;
                st.refresh_automations();
            })
            .child(
                col()
                    .w_full()
                    .px(12.0)
                    .pt(7.0)
                    .pb(6.0)
                    .gap(5.0)
                    .child(
                        row()
                            .w_full()
                            .min_w(0.0)
                            .center_y()
                            .justify_between()
                            .gap(8.0)
                            .child(
                                text(summary.line.clone())
                                    .font(typo::badge())
                                    .color(t.content_secondary)
                                    .grow(1.0)
                                    .min_w(0.0)
                                    .truncate(),
                            )
                            .child(
                                text(count_badge)
                                    .font(typo::mono())
                                    .color(water_col),
                            ),
                    )
                    .child(water_tube_bar(t, pct, water_col, summary.total.max(1), 5.0)),
            )
            .child(el().w_full().h(t.hair).fill(t.stroke)),
    )
}

/// Inline Haru held-draft banner shown above the composer whenever Haru holds suspected
/// phone-call / side-conversation audio instead of auto-sending it.
pub(crate) fn haru_held_draft_banner(s: &WatchmanState, t: &WatchmanTheme) -> Option<El> {
    let label = s.composer_voice.haru_hold_label.as_ref()?;
    let amber = Color::srgb_u8(245, 158, 11);
    Some(
        el().key("haru-held-draft-banner")
            .w_full()
            .max_w(860.0)
            .pb(6.0)
            .child(neu_raised(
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
                            .child(glass_icon(t, &ic::MIC_OFF, 14.0, amber))
                            .child(
                                col()
                                    .grow(1.0)
                                    .min_w(0.0)
                                    .gap(1.0)
                                    .child(
                                        text(label.clone())
                                            .font(typo::small())
                                            .color(t.content)
                                            .truncate(),
                                    )
                                    .child(
                                        text("Say “send” or “clear”, or choose below.")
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
                                "haru-hold-send",
                                "Send anyway",
                                ButtonKind::Primary,
                                ButtonSize::Xs,
                                Some(&ic::SEND),
                                None,
                                Some("Send held draft now"),
                                |st: &mut WatchmanState| st.send_haru_held_draft(),
                            ))
                            .child(button(
                                t,
                                "haru-hold-clear",
                                "Clear",
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                Some(&ic::CLOSE),
                                None,
                                Some("Discard held draft"),
                                |st: &mut WatchmanState| st.clear_haru_held_draft(),
                            )),
                    ),
                t,
                10.0,
            )),
    )
}

pub(super) fn mode_icon(mode: MessageMode) -> &'static Icon {
    match mode {
        MessageMode::Plan => &ic::LIST_BULLET,
        MessageMode::Operator => &ic::CURSOR_CLICK,
        MessageMode::Orchestrator => &ic::SPARKLES,
        MessageMode::Draft => &ic::PEN_LINE,
        MessageMode::Research => &ic::COMPASS,
        MessageMode::Whiteboard => &ic::LAYERS,
    }
}

// Exact Watchman `ComposerPlusMenu.tsx` ("Add to message").

/// Renders composer dictation, hands-free voice stage, and voice options popover controls.
/// Topic: voice controls
pub(crate) fn voice_controls(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let emerald = Color::srgb_u8(16, 185, 129);
    let red = Color::srgb_u8(239, 68, 68);
    let amber = Color::srgb_u8(245, 158, 11);

    let ai_speaking = watchman_engine::app::is_tts_speaking();
    let queued = s.composer_voice.queued_send;
    let stopped = s.composer_voice.voice_stopped;
    let anim = s.composer_voice.anim_secs as f32;
    let mic_pulse = 0.78 + 0.22 * (anim * 4.5).sin().abs();

    // Exact `SendLightMark.tsx` icon stroke colors (NO heavy box around icons!)
    let mic_icon_color = if !s.voice.dictating {
        t.content_muted
    } else if queued || ai_speaking || stopped {
        red
    } else if s.composer_voice.speaking {
        emerald.alpha(mic_pulse)
    } else {
        amber.alpha(mic_pulse)
    };
    let mic_tip = if !s.voice.dictating {
        "Dictate into composer (silent, no TTS)"
    } else if queued {
        "Stop dictation · Send queued while Uma speaks"
    } else if ai_speaking {
        "Stop dictation · Waiting while Uma speaks"
    } else if stopped {
        "Stopped: listening, nothing written (say 'start')"
    } else {
        "Stop dictation · Listening"
    };
    let mut dictate_btn = el()
        .key("comp-mic")
        .role("button")
        .label(mic_tip)
        .help(mic_tip)
        .size(26.0, 26.0)
        .shrink_by(0.0)
        .center()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(Color::TRANSPARENT)
        .hover(t.selection_subtle)
        .press(t.selection)
        .on_press(|s: &mut WatchmanState| s.toggle_composer_dictation())
        .child(glass_icon(t, &ic::MIC, 15.0, mic_icon_color));
    if s.voice.dictating && queued {
        dictate_btn = dictate_btn.child(send_queued_dot(red));
    }

    let waves_color = if !s.voice.hands_free {
        t.content_muted
    } else if queued || ai_speaking || stopped {
        red
    } else {
        emerald
    };
    let hf_tip = if !s.voice.hands_free {
        "Start Uma hands-free voice mode"
    } else if queued {
        "Stop hands-free · Send queued until Uma finishes"
    } else if ai_speaking {
        "Stop hands-free · Uma is speaking"
    } else if stopped {
        "Stopped: listening, nothing written (say 'start')"
    } else {
        "Stop hands-free · Ready for spoken send"
    };
    let waves_el = voice_waves_icon(
        s.voice.hands_free && !stopped,
        anim,
        s.composer_voice.level,
        waves_color,
    );
    let mut handsfree_btn = el()
        .key("comp-handsfree")
        .role("button")
        .label(hf_tip)
        .help(hf_tip)
        .size(26.0, 26.0)
        .shrink_by(0.0)
        .center()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(Color::TRANSPARENT)
        .hover(t.selection_subtle)
        .press(t.selection)
        .on_press(|s: &mut WatchmanState| s.toggle_composer_hands_free())
        .child(waves_el);
    if s.voice.hands_free && queued {
        handsfree_btn = handsfree_btn.child(send_queued_dot(red));
    }

    let wake_name = if s.agent_sec.voice_prefs.wake_name.trim().is_empty() {
        "Uma"
    } else {
        s.agent_sec.voice_prefs.wake_name.trim()
    };
    let wake_label = format!("Wake word (“Hey {wake_name}”)");

    let pause_row = s.voice.auto_send.then(|| {
        row()
            .w_full()
            .px(4.0)
            .center_y()
            .justify_between()
            .child(
                text("Sends after")
                    .font(typo::small())
                    .color(t.content_secondary),
            )
            .child(segmented_tray(
                t,
                vec![
                    segment_button(
                        t,
                        "vf-p-1000",
                        "1s",
                        s.voice.pause_ms == 1000,
                        |s: &mut WatchmanState, _| s.set_voice_pause_ms(1000),
                    ),
                    segment_button(
                        t,
                        "vf-p-2000",
                        "2s",
                        s.voice.pause_ms == 2000 || s.voice.pause_ms == 2500,
                        |s: &mut WatchmanState, _| s.set_voice_pause_ms(2000),
                    ),
                    segment_button(
                        t,
                        "vf-p-3000",
                        "3s",
                        s.voice.pause_ms == 3000,
                        |s: &mut WatchmanState, _| s.set_voice_pause_ms(3000),
                    ),
                    segment_button(
                        t,
                        "vf-p-5000",
                        "5s",
                        s.voice.pause_ms == 5000,
                        |s: &mut WatchmanState, _| s.set_voice_pause_ms(5000),
                    ),
                ],
            ))
    });

    let mut guide_col = col()
        .key("vf-command-guide")
        .w_full()
        .px(4.0)
        .pb(10.0)
        .gap(5.0)
        .child(
            text("What you can say")
                .font(typo::badge())
                .color(t.content_muted),
        )
        .child(
            text(format!(
                "Say “Hey {wake_name}” to start hands-free, or just “{wake_name}” while sleeping."
            ))
            .font(typo::badge())
            .color(t.content_faint)
            .wrap(),
        );
    for (idx, (say_phrase, desc)) in watchman_engine::app::voice_command_guide_rows()
        .into_iter()
        .enumerate()
    {
        guide_col = guide_col.child(
            col()
                .key(format!("vf-cmd-row-{idx}"))
                .w_full()
                .gap(1.0)
                .child(
                    text(say_phrase)
                        .font(typo::small())
                        .color(t.content)
                        .wrap(),
                )
                .child(
                    text(desc)
                        .font(typo::badge())
                        .color(t.content_muted)
                        .wrap(),
                ),
        );
    }

    let voice_pop_body = col()
        .w_full()
        .max_h(460.0)
        .scroll(ScrollSpec::default())
        .padding(10.0)
        .gap(8.0)
        .child(menu_header(t, "HANDS-FREE VOICE (UMA)"))
        .child(voice_toggle_row(
            t,
            "vf-autosend",
            "Send after a pause",
            s.voice.auto_send,
            |s: &mut WatchmanState, _| s.set_voice_auto_send(!s.voice.auto_send),
        ))
        .children(pause_row)
        .child(menu_divider(t))
        .child(voice_toggle_row(
            t,
            "vf-spoken",
            "Say “send” or “go” to send",
            s.voice.spoken_send,
            |s: &mut WatchmanState, _| s.set_voice_spoken_send(!s.voice.spoken_send),
        ))
        .child(voice_toggle_row_owned(
            t,
            "vf-wake",
            wake_label,
            s.composer_voice.wake_word_enabled,
            |s: &mut WatchmanState, _| s.set_voice_wake_word(!s.composer_voice.wake_word_enabled),
        ))
        .child(voice_toggle_row(
            t,
            "vf-narration",
            "Explain work live",
            s.voice.live_narration,
            |s: &mut WatchmanState, _| s.set_voice_live_narration(!s.voice.live_narration),
        ))
        .child(voice_toggle_row(
            t,
            "vf-noise",
            "Noise suppression (Sonora)",
            s.voice.noise_suppression,
            |s: &mut WatchmanState, _| s.set_voice_noise_suppression(!s.voice.noise_suppression),
        ))
        .child(voice_toggle_row(
            t,
            "vf-haru",
            "Hold phone & side talk (Haru)",
            s.voice.haru_filter,
            |s: &mut WatchmanState, _| s.set_voice_haru_filter(!s.voice.haru_filter),
        ))
        .child(menu_divider(t))
        .child(guide_col);

    let voice_opts = glass_popover(
        "comp-voice-pop",
        t,
        kit,
        overlays,
        s.active_popover == Some(SessionPopover::VoiceOptions),
        Placement::TopEnd,
        328.0,
        icon_button(
            t,
            "comp-voice-opts",
            &ic::CHEVRON_DOWN,
            "Hands-free voice options",
            22.0,
            s.active_popover == Some(SessionPopover::VoiceOptions),
            false,
            |s: &mut WatchmanState| {
                s.uma.close_popovers();
                s.toggle_popover(SessionPopover::VoiceOptions);
            },
        ),
        voice_pop_body,
        |s: &mut WatchmanState| s.close_popovers(),
    );

    row()
        .center_y()
        .gap(2.0)
        .child(dictate_btn)
        .child(handsfree_btn)
        .child(voice_opts)
}

/// Exact `VoiceWaves.tsx` 6-bar waveform icon (`[6, 12, 18, 10, 16, 8]` in 24-unit box)
/// with smooth phase-staggered vertical bar oscillation while hands-free is active.
fn voice_waves_icon(moving: bool, anim_secs: f32, mic_level: f32, color: Color) -> El {
    const BASE_HEIGHTS: [f32; 6] = [4.2, 8.2, 12.2, 6.8, 10.8, 5.4];
    let mut bars = row().size(16.0, 16.0).center().gap(1.2);
    for (i, &base_h) in BASE_HEIGHTS.iter().enumerate() {
        let h = if moving {
            let phase = anim_secs * 6.8 - (i as f32) * 0.85;
            let wave = 0.55 + 0.45 * phase.sin().abs();
            let boost = 1.0 + (mic_level.clamp(0.0, 1.0) * 0.35);
            (base_h * wave * boost).clamp(3.0, 14.0)
        } else {
            base_h
        };
        bars = bars.child(
            el().size(1.6, h)
                .radius(0.8)
                .fill(color),
        );
    }
    bars
}

/// Exact `SendLightMark.tsx` `SendQueuedDot`: small red dot in the button's top-right corner
/// while a spoken send word is queued waiting for Uma to finish speaking.
fn send_queued_dot(red: Color) -> El {
    el().absolute(18.0, 2.0)
        .size(6.0, 6.0)
        .radius(3.0)
        .fill(red)
}

/// Renders a single labeled toggle row inside the hands-free voice options popover.
/// Topic: voice controls
fn voice_toggle_row(
    t: &WatchmanTheme,
    key: &'static str,
    label: &'static str,
    checked: bool,
    on_press: impl Fn(&mut WatchmanState, &mut rune::Tx) + 'static,
) -> El {
    row()
        .w_full()
        .min_w(0.0)
        .px(4.0)
        .center_y()
        .justify_between()
        .gap(10.0)
        .help(label)
        .child(
            text(label)
                .font(typo::small())
                .color(t.content_secondary)
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .truncate(),
        )
        .child(el().shrink_by(0.0).child(toggle(t, key, label, checked, on_press)))
}

/// Renders a single owned-label toggle row inside the hands-free voice options popover.
/// Topic: voice controls
fn voice_toggle_row_owned(
    t: &WatchmanTheme,
    key: &'static str,
    label: String,
    checked: bool,
    on_press: impl Fn(&mut WatchmanState, &mut rune::Tx) + 'static,
) -> El {
    row()
        .w_full()
        .min_w(0.0)
        .px(4.0)
        .center_y()
        .justify_between()
        .gap(10.0)
        .help(label.clone())
        .child(
            text(label.clone())
                .font(typo::small())
                .color(t.content_secondary)
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .truncate(),
        )
        .child(el().shrink_by(0.0).child(toggle(t, key, &label, checked, on_press)))
}

#[cfg(test)]
mod composer_session_controls_tests {
    use super::*;
    use crate::state::RoadmapProgressSummary;

    #[test]
    fn composer_hides_session_controls_when_empty_and_vanishes_finished_roadmap() {
        assert_eq!(format_compact_tokens(980), "980");
        assert_eq!(format_compact_tokens(1_500), "1.5K");
        assert_eq!(format_compact_tokens(200_000), "200K");
        assert_eq!(format_compact_tokens(1_000_000), "1M");

        use rune::{Env, Runtime};
        let mut s = WatchmanState::default();
        s.boot.phase = crate::state::BootPhase::Dismissed;
        s.page = crate::state::Page::Workspace;
        s.engine.projects = vec![watchman_engine::ProjectItem {
            id: "demo".into(),
            name: "Demo".into(),
            path: "D:\\Projects\\Demo".into(),
            branch: "main".into(),
            branches: vec!["main".into()],
            pinned: false,
            additions: 0,
            deletions: 0,
        }];
        s.active_project = 0;
        let sid = s
            .ws_tabs
            .tabs
            .first()
            .and_then(|t| t.session_id.clone())
            .unwrap_or_else(|| "session-0".into());
        s.sessions = vec![SessionRecord {
            id: sid,
            title: "Demo Session".into(),
            agent: "agy".into(),
            model: "gemini-helium".into(),
            project_path: "D:\\Projects\\Demo".into(),
            branch: "main".into(),
            updated: "just now".into(),
            busy: false,
            status_done: false,
            active_activity: String::new(),
            provider_session_id: None,
            memory_primed_agent: None,
            memory_project: None,
            memory_topics: Vec::new(),
            memory_session_ids: Vec::new(),
            capture_seq: 0,
            context_pct: 25,
            context_tokens: 42_500,
            cache_last_used_ms: 0,
            cache_spell_acted: false,
            cache_warm: true,
            prefix_stability: Default::default(),
            last_prefix_status: None,
            review_open: false,
            edited_files: Vec::new(),
            subagents: Vec::new(),
            turns: Vec::new(),
            operator_enabled: false,
            saved_drafts: Vec::new(),
            pending_plan: None,
            orch_proposal: None,
            orch_run: None,
            turn_gen: 0,
            is_new_project: false,
        }];
        s.active_session = 0;
        s.ws_tabs.roadmap_summary = Some(RoadmapProgressSummary {
            done: 1,
            total: 4,
            parts_done: 1,
            parts_total: 2,
            progress_permille: 362,
            finished: false,
            line: "Roadmap: 1 of 4 done, next m2 Core".into(),
            detail: "m1 Init: done\nm2 Core: in progress".into(),
            held: false,
        });

        let mut rt = Runtime::new(s, crate::shell::view, (1280.0, 800.0), Env::new(true, 1.0));
        rt.frame(0.0);
        rt.frame(0.016);

        // Idle/empty session: reminder, hot cache, and context controls MUST be hidden!
        assert!(
            rt.find("comp-reminder-btn").is_none(),
            "reminder control must be hidden before a session is running"
        );
        assert!(
            rt.find("comp-cache-meter").is_none(),
            "hot cache control must be hidden before a session is running"
        );
        assert!(
            rt.find("comp-context-meter").is_none(),
            "context control must be hidden before a session is running"
        );
        // Active roadmap strip MUST render inside the composer box
        assert!(
            rt.find("roadmap-progress-strip").is_some(),
            "active roadmap bar must render inside composer"
        );

        // Start session + complete roadmap -> controls appear, roadmap vanishes!
        rt.update(|st, _| {
            if let Some(sess) = st.sessions.first_mut() {
                sess.busy = true;
            }
            st.ws_tabs.roadmap_summary = Some(RoadmapProgressSummary {
                done: 4,
                total: 4,
                parts_done: 2,
                parts_total: 2,
                progress_permille: 1000,
                finished: true,
                line: "Roadmap done: 4 of 4 milestones".into(),
                detail: "All done".into(),
                held: false,
            });
        });
        rt.frame(0.032);

        assert!(
            rt.find("comp-reminder-btn").is_some(),
            "reminder control must appear once session is running"
        );
        assert!(
            rt.find("comp-cache-meter").is_some(),
            "hot cache control must appear once session is running"
        );
        assert!(
            rt.find("comp-context-meter").is_some(),
            "context control must appear once session is running"
        );
        assert!(
            rt.find("roadmap-progress-strip").is_none(),
            "roadmap bar must vanish completely once all milestones are finished"
        );

        // Context Window popup header `0%` MUST sit strictly inside the popup (never clipped right!)
        rt.update(|st, _| st.active_popover = Some(SessionPopover::Context));
        rt.frame(0.048);
        let (pct_x, _) = rt.find("ctx-pct-label").expect("ctx-pct-label");
        let (btn_x, _) = rt.find("ctx-compact-btn").expect("ctx-compact-btn");
        assert!(
            pct_x < btn_x + 140.0 && pct_x < 1272.0,
            "context window percentage clipped outside popup: pct_x={pct_x:.1} btn_x={btn_x:.1}"
        );

        // Session Reminder popup header toggle MUST sit strictly inside the popup (never clipped right!)
        rt.update(|st, _| {
            st.active_popover = None;
            st.ws.reminder_menu_open = true;
        });
        rt.frame(0.064);
        let (sw_x, _) = rt.find("rem-enabled-sw").expect("rem-enabled-sw");
        let (r5_x, _) = rt.find("rem-5m").expect("rem-5m");
        assert!(
            sw_x < r5_x + 130.0 && sw_x < 1272.0,
            "reminder toggle clipped outside popup: sw_x={sw_x:.1} r5_x={r5_x:.1}"
        );

        // Hands-Free Voice popover toggles MUST align in ONE straight right column (never shove `vf-haru` out!)
        rt.update(|st, _| {
            st.ws.reminder_menu_open = false;
            st.active_popover = Some(SessionPopover::VoiceOptions);
        });
        rt.frame(0.080);
        let (auto_x, _) = rt.find("vf-autosend").expect("vf-autosend");
        let (haru_x, _) = rt.find("vf-haru").expect("vf-haru");
        assert!(
            (haru_x - auto_x).abs() < 1.5,
            "voice options toggle column misaligned/overflowing: auto_x={auto_x:.1} haru_x={haru_x:.1}"
        );

        // Runner Game capture-first Space starts on ground, Space jumps, typing letter exits
        // AND `SPACE TO PLAY` hint sits bottom-right right above the composer box!
        let (hint_x, hint_y) = rt
            .find("composer-runner-play-hint")
            .expect("composer-runner-play-hint");
        let (box_x, box_y) = rt
            .find("session-composer-box")
            .expect("session-composer-box");
        assert!(
            hint_x > box_x && hint_y < box_y,
            "runner SPACE TO PLAY hint must sit right-aligned above composer box: hint=({hint_x:.1},{hint_y:.1}) box=({box_x:.1},{box_y:.1})"
        );
        rt.update(|st, _| {
            st.active_popover = None;
            st.ws.reminder_menu_open = false;
            let space = rune::KeyEvent {
                key: Key::Text(" ".into()),
                mods: rune::Mods::default(),
            };
            assert!(crate::shell::composer_runner::handle_composer_runner_key(st, &space, true));
            assert!(st.runner_game.playing && st.runner_game.y == 0.0 && st.runner_game.vy == 0.0);
            assert!(crate::shell::composer_runner::handle_composer_runner_key(st, &space, true));
            assert!(st.runner_game.vy > 0.0);
            let typed = rune::KeyEvent {
                key: Key::Text("a".into()),
                mods: rune::Mods::default(),
            };
            assert!(!crate::shell::composer_runner::handle_composer_runner_key(st, &typed, true));
            assert!(!st.runner_game.playing);
        });
    }
}

