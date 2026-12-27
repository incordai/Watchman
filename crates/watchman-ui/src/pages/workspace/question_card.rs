//! Exact 1:1 pure-Rust GPU port of:
//! - `QuestionForm.tsx` + `ApprovalToasts.tsx` (selection-based clickable question cards for both
//!   live `inmem` `OwnerCard.questions` and settled assistant prose questions)
//! - `NewProjectDialog.tsx` ("Start a new project?" modal with folder name, projects root, and git init)

#![forbid(unsafe_code)]

use rune::{Color, El, Key, ScrollSpec, TextEdit, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::{
    OwnerCard, OwnerQuestion, cached_design_backgrounds, cached_design_palette,
    extract_inline_reply_questions, extract_project_create_proposal, format_background_picks,
    parse_background_picks, parse_option_visual_with_label, valid_project_name,
};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_divider, glass_icon, glass_input, glass_modal,
    neu_inset, neu_raised,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::{SessionRecord, WatchmanState};

fn q_state_key(form_key: &str, q_idx: usize) -> String {
    format!("{form_key}::q{q_idx}")
}

fn format_answers(
    s: &WatchmanState,
    form_key: &str,
    questions: &[OwnerQuestion],
) -> String {
    let mut lines: Vec<String> = Vec::new();
    for (qi, q) in questions.iter().enumerate() {
        let sk = q_state_key(form_key, qi);
        let mut chosen = s
            .notices_ui
            .question_selections
            .get(&sk)
            .cloned()
            .unwrap_or_default();
        if let Some(other) = s.notices_ui.question_other_inputs.get(&sk) {
            let custom = other.text.trim();
            if !custom.is_empty() {
                chosen.push(custom.to_string());
            }
        }
        if chosen.is_empty() {
            continue;
        }
        let ans = chosen.join(", ");
        if questions.len() == 1 {
            lines.push(ans);
        } else {
            let label = if !q.header.trim().is_empty() {
                q.header.trim()
            } else {
                q.question.trim()
            };
            lines.push(format!("{}. {}: {}", qi + 1, label, ans));
        }
    }
    lines.join("\n")
}

fn has_any_answer(s: &WatchmanState, form_key: &str, questions: &[OwnerQuestion]) -> bool {
    questions.iter().enumerate().any(|(qi, _)| {
        let sk = q_state_key(form_key, qi);
        let picked = s
            .notices_ui
            .question_selections
            .get(&sk)
            .is_some_and(|v| !v.is_empty());
        let custom = s
            .notices_ui
            .question_other_inputs
            .get(&sk)
            .is_some_and(|ed| !ed.text.trim().is_empty());
        picked || custom
    })
}

fn clear_form_answers(s: &mut WatchmanState, form_key: &str, count: usize) {
    for qi in 0..count {
        let sk = q_state_key(form_key, qi);
        s.notices_ui.question_selections.remove(&sk);
        s.notices_ui.question_other_inputs.remove(&sk);
    }
}

fn parse_hex_rgb(hex: &str) -> Option<Color> {
    let h = hex.trim().trim_start_matches('#');
    match h.len() {
        3 => {
            let r = u8::from_str_radix(&h[0..1], 16).ok()? * 17;
            let g = u8::from_str_radix(&h[1..2], 16).ok()? * 17;
            let b = u8::from_str_radix(&h[2..3], 16).ok()? * 17;
            Some(Color::srgb_u8(r, g, b))
        }
        6 | 8 => {
            let r = u8::from_str_radix(&h[0..2], 16).ok()?;
            let g = u8::from_str_radix(&h[2..4], 16).ok()?;
            let b = u8::from_str_radix(&h[4..6], 16).ok()?;
            Some(Color::srgb_u8(r, g, b))
        }
        _ => None,
    }
}

fn swatch_strip_row(t: &WatchmanTheme, label: &str, hexes: &[String]) -> El {
    let mut r = row().w_full().min_w(0.0).wrap().center_y().gap(4.0).child(
        text(label)
            .font(typo::badge())
            .color(t.content_faint),
    );
    for hex in hexes.iter().take(10) {
        if let Some(c) = parse_hex_rgb(hex) {
            r = r.child(
                el().size(15.0, 15.0)
                    .radius(4.0)
                    .fill(c)
                    .border(t.hair, t.stroke.alpha(0.65))
                    .help(hex.clone()),
            );
        }
    }
    r
}

fn background_gallery_view(
    s: &WatchmanState,
    t: &WatchmanTheme,
    sk: &str,
    form_key: &str,
    qi: usize,
) -> El {
    let Some(presets) = cached_design_backgrounds() else {
        return text("Loading background gallery…")
            .font(typo::badge())
            .color(t.content_faint);
    };
    let existing = s
        .notices_ui
        .question_selections
        .get(sk)
        .and_then(|v| v.first())
        .cloned()
        .unwrap_or_default();
    let (picked_light, picked_dark) = parse_background_picks(&existing);

    let mut box_col = col().w_full().min_w(0.0).gap(6.0);
    for (mode, title, current) in [
        ("light", "Light backgrounds", picked_light.as_deref()),
        ("dark", "Dark backgrounds", picked_dark.as_deref()),
    ] {
        let mut strip = row().w_full().min_w(0.0).wrap().gap(5.0);
        for bg in presets.iter().filter(|b| b.mode == mode).take(12) {
            let active = current == Some(bg.id.as_str());
            let fill = parse_hex_rgb(&bg.base_hex).unwrap_or(t.content.alpha(0.08));
            let sk_c = sk.to_string();
            let id_c = bg.id.clone();
            let is_light = mode == "light";
            let other_pick = if is_light {
                picked_dark.clone()
            } else {
                picked_light.clone()
            };
            strip = strip.child(
                row()
                    .key(format!("qbg-{form_key}-{qi}-{mode}-{}", bg.id))
                    .role("button")
                    .label(bg.name.clone())
                    .px(7.0)
                    .py(4.0)
                    .radius(6.0)
                    .center_y()
                    .gap(5.0)
                    .fill(if active {
                        t.accent.alpha(0.18)
                    } else {
                        t.content.alpha(0.04)
                    })
                    .hover(t.accent.alpha(0.22))
                    .border(
                        t.hair,
                        if active {
                            t.accent.alpha(0.8)
                        } else {
                            t.stroke.alpha(0.6)
                        },
                    )
                    .on_press(move |st: &mut WatchmanState| {
                        let (l, d) = if is_light {
                            (Some(id_c.as_str()), other_pick.as_deref())
                        } else {
                            (other_pick.as_deref(), Some(id_c.as_str()))
                        };
                        let formatted = format_background_picks(l, d);
                        let entry = st
                            .notices_ui
                            .question_selections
                            .entry(sk_c.clone())
                            .or_default();
                        entry.clear();
                        if !formatted.is_empty() {
                            entry.push(formatted);
                        }
                    })
                    .child({
                        let mut preview = row()
                            .h(14.0)
                            .radius(3.0)
                            .clip_rounded(3.0)
                            .border(t.hair, t.stroke.alpha(0.7));
                        if bg.stop_hexes.len() >= 2 {
                            for stop in bg.stop_hexes.iter().take(3) {
                                let c = parse_hex_rgb(stop).unwrap_or(fill);
                                preview = preview.child(el().size(7.0, 14.0).fill(c));
                            }
                        } else {
                            preview = preview.child(el().size(14.0, 14.0).fill(fill));
                        }
                        preview
                    })
                    .child(
                        text(bg.name.clone())
                            .font(typo::badge())
                            .color(if active { t.content } else { t.content_secondary }),
                    ),
            );
        }
        box_col = box_col
            .child(text(title).font(typo::badge()).color(t.content_muted))
            .child(strip);
    }
    box_col
}

type AutoSubmitCb = std::sync::Arc<dyn Fn(&mut WatchmanState, String) + Send + Sync>;

/// Renders the interactive selection buttons + optional "Other…" input for `questions`.
fn question_blocks_view(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    form_key: &str,
    questions: &[OwnerQuestion],
    immediate_single_submit: Option<AutoSubmitCb>,
) -> El {
    let single_auto = questions.len() == 1 && !questions[0].multi_select;
    let mut blocks = col().w_full().min_w(0.0).gap(10.0);

    for (qi, q) in questions.iter().enumerate() {
        let sk = q_state_key(form_key, qi);
        let selected = s
            .notices_ui
            .question_selections
            .get(&sk)
            .cloned()
            .unwrap_or_default();

        let mut opts_col = col().w_full().min_w(0.0).gap(6.0);
        for (oi, opt) in q.options.iter().enumerate() {
            let is_sel = selected.iter().any(|x| x == &opt.label);
            let sk_c = sk.clone();
            let lbl_c = opt.label.clone();
            let multi = q.multi_select;
            let auto_cb = if single_auto {
                immediate_single_submit.clone()
            } else {
                None
            };
            let btn_lbl = if multi {
                if is_sel {
                    format!("✓ {}", opt.label)
                } else {
                    opt.label.clone()
                }
            } else {
                opt.label.clone()
            };
            let visual = parse_option_visual_with_label(&opt.label, &opt.description);
            let fetched_pal = visual
                .palette_seed
                .as_deref()
                .and_then(cached_design_palette);
            let light_swatches = if !visual.swatches.is_empty() {
                visual.swatches.clone()
            } else {
                fetched_pal
                    .as_ref()
                    .map(|p| p.swatches.clone())
                    .unwrap_or_default()
            };
            let dark_swatches = if !visual.dark_swatches.is_empty() {
                visual.dark_swatches.clone()
            } else {
                fetched_pal
                    .as_ref()
                    .map(|p| p.dark_swatches.clone())
                    .unwrap_or_default()
            };
            let is_gallery = visual.gallery_backgrounds;
            let tip = (!visual.clean_description.is_empty())
                .then(|| visual.clean_description.clone());
            let mut opt_row = row()
                .w_full()
                .min_w(0.0)
                .px(10.0)
                .py(7.0)
                .radius(8.0)
                .center_y()
                .gap(8.0)
                .fill(if is_sel {
                    t.accent.alpha(0.18)
                } else {
                    t.content.alpha(0.04)
                })
                .hover(if is_sel {
                    t.accent.alpha(0.24)
                } else {
                    t.content.alpha(0.10)
                })
                .border(
                    t.hair,
                    if is_sel {
                        t.accent.alpha(0.65)
                    } else {
                        t.stroke.alpha(0.75)
                    },
                )
                .key(format!("qopt-{form_key}-{qi}-{oi}"))
                .role("button")
                .label(opt.label.clone())
                .on_press(move |st: &mut WatchmanState| {
                    if is_gallery {
                        return;
                    }
                    if let Some(ref cb) = auto_cb {
                        cb(st, lbl_c.clone());
                        return;
                    }
                    let entry = st
                        .notices_ui
                        .question_selections
                        .entry(sk_c.clone())
                        .or_default();
                    if multi {
                        if let Some(pos) = entry.iter().position(|x| x == &lbl_c) {
                            entry.remove(pos);
                        } else {
                            entry.push(lbl_c.clone());
                        }
                    } else if entry.len() == 1 && entry[0] == lbl_c {
                        entry.clear();
                    } else {
                        entry.clear();
                        entry.push(lbl_c.clone());
                    }
                });
            if let Some(ref desc) = tip {
                opt_row = opt_row.help(desc.clone());
            }
            if is_sel && !multi {
                opt_row = opt_row.child(glass_icon(t, &ic::CHECK, 13.0, t.accent));
            }
            let mut label_col = col()
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .gap(4.0)
                .child(
                    row()
                        .w_full()
                        .min_w(0.0)
                        .center_y()
                        .gap(6.0)
                        .child(
                            text(btn_lbl)
                                .font(typo::small())
                                .color(if is_sel { t.content } else { t.content_secondary })
                                .grow(1.0)
                                .min_w(0.0)
                                .wrap(),
                        )
                        .children(visual.tag.map(|tg| badge(t, tg, t.content_muted))),
                )
                .children(tip.map(|d| {
                    text(d)
                        .font(typo::badge())
                        .color(t.content_faint)
                        .w_full()
                        .min_w(0.0)
                        .wrap()
                }));
            if !light_swatches.is_empty() {
                label_col = label_col.child(swatch_strip_row(t, "Light", &light_swatches));
            }
            if !dark_swatches.is_empty() {
                label_col = label_col.child(swatch_strip_row(t, "Dark", &dark_swatches));
            }
            if is_gallery {
                label_col = label_col.child(background_gallery_view(s, t, &sk, form_key, qi));
            }
            opt_row = opt_row.child(label_col);
            opts_col = opts_col.child(opt_row);
        }

        let sk_other = sk.clone();
        let other_val = s
            .notices_ui
            .question_other_inputs
            .get(&sk)
            .cloned()
            .unwrap_or_default();
        let mut q_col = col().w_full().min_w(0.0).gap(6.0);
        if !q.header.trim().is_empty() {
            q_col = q_col.child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .center_y()
                    .gap(6.0)
                    .child(badge(t, q.header.clone(), t.accent))
                    .children(q.multi_select.then(|| badge(t, "Multi-select", t.content_muted))),
            );
        }
        q_col = q_col
            .child(
                text(q.question.clone())
                    .font(typo::label())
                    .color(t.content)
                    .w_full()
                    .min_w(0.0)
                    .wrap(),
            )
            .child(opts_col)
            .child(
                el().w_full().min_w(0.0).child(glass_input(
                    t,
                    kit,
                    format!("qother-{form_key}-{qi}"),
                    &other_val,
                    "Or type a custom answer…",
                    None,
                    move |st: &mut WatchmanState| {
                        st.notices_ui
                            .question_other_inputs
                            .entry(sk_other.clone())
                            .or_default()
                    },
                )),
            );

        blocks = blocks.child(q_col);
    }

    blocks
}

/// Interactive selection-based body + footer for an `OwnerCard` with `!card.questions.is_empty()`
/// (used in `shell/notices.rs::decision_card_view` and inline inside `SessionPane`).
pub fn owner_question_form(
    s: &WatchmanState,
    card: &OwnerCard,
    t: &WatchmanTheme,
    kit: &Kit,
    key_prefix: &str,
    on_minibar: bool,
) -> El {
    let form_key = format!("owner-{}", card.token);
    let busy = s.notices_ui.card_busy_token.as_deref() == Some(card.token.as_str());
    let can_send = !busy && has_any_answer(s, &form_key, &card.questions);

    let is_terminal_inline = key_prefix == "sess-inline-card";
    let tok_auto = card.token.clone();
    let auto_submit: Option<AutoSubmitCb> =
        Some(std::sync::Arc::new(move |st: &mut WatchmanState, chosen: String| {
            let pin = st.notices_ui.card_pin_input.text.trim().to_string();
            if is_terminal_inline {
                st.answer_terminal_question_card(tok_auto.clone(), chosen, pin);
            } else {
                st.decide_floating_card_action(tok_auto.clone(), "change", chosen, pin);
            }
        }));

    let tok_send = card.token.clone();
    let fk_send = form_key.clone();
    let qs_send = card.questions.clone();
    let tok_dis = card.token.clone();
    let fk_dis = form_key.clone();
    let q_count_dis = card.questions.len();

    let answered_count = card
        .questions
        .iter()
        .enumerate()
        .filter(|(qi, _)| {
            let sk = q_state_key(&form_key, *qi);
            s.notices_ui
                .question_selections
                .get(&sk)
                .is_some_and(|v| !v.is_empty())
                || s.notices_ui
                    .question_other_inputs
                    .get(&sk)
                    .is_some_and(|ed| !ed.text.trim().is_empty())
        })
        .count();
    let total_q = card.questions.len();
    let err_note = s
        .notices_ui
        .card_error_note
        .as_ref()
        .filter(|(t_id, _)| t_id == &card.token)
        .map(|(_, msg)| msg.clone());

    let blocks = question_blocks_view(s, t, kit, &form_key, &card.questions, auto_submit);

    let actions = row()
        .w_full()
        .min_w(0.0)
        .clip_x()
        .px(12.0)
        .py(8.0)
        .center_y()
        .justify_between()
        .gap(6.0)
        .flex_wrap()
        .child(
            row()
                .min_w(0.0)
                .shrink()
                .center_y()
                .gap(6.0)
                .child(button(
                    t,
                    format!("{key_prefix}-qsend-{}", card.token),
                    if busy {
                        "Sending…"
                    } else if total_q > 1 {
                        "Send answers"
                    } else {
                        "Send answer"
                    },
                    ButtonKind::Primary,
                    ButtonSize::Xs,
                    Some(&ic::CHECK),
                    None,
                    None,
                    move |st: &mut WatchmanState| {
                        if !can_send {
                            return;
                        }
                        let answer = format_answers(st, &fk_send, &qs_send);
                        if answer.trim().is_empty() {
                            return;
                        }
                        let pin = st.notices_ui.card_pin_input.text.trim().to_string();
                        if is_terminal_inline {
                            st.answer_terminal_question_card(tok_send.clone(), answer, pin);
                        } else {
                            st.decide_floating_card_action(tok_send.clone(), "change", answer, pin);
                        }
                    },
                ))
                .children((total_q > 1).then(|| {
                    let lbl = if total_q > 2 {
                        format!("{answered_count}/{total_q} · ↕")
                    } else {
                        format!("{answered_count}/{total_q}")
                    };
                    text(lbl)
                        .font(typo::badge())
                        .color(t.content_faint)
                        .shrink_by(0.0)
                })),
        )
        .child(button(
            t,
            format!("{key_prefix}-qdis-{}", card.token),
            if on_minibar {
                "Skip"
            } else if card.source == "proxy-ask" {
                "Answer in chat"
            } else if !is_terminal_inline {
                "Answer in terminal"
            } else {
                "Dismiss"
            },
            ButtonKind::Secondary,
            ButtonSize::Xs,
            Some(if card.source == "proxy-ask" {
                &ic::MESSAGE_SQUARE
            } else if !on_minibar && !is_terminal_inline {
                &ic::TERMINAL
            } else {
                &ic::CLOSE
            }),
            None,
            None,
            move |st: &mut WatchmanState| {
                let pin = st.notices_ui.card_pin_input.text.trim().to_string();
                clear_form_answers(st, &fk_dis, q_count_dis);
                if is_terminal_inline {
                    st.dismiss_terminal_question_card(tok_dis.clone(), pin);
                } else {
                    st.decide_floating_card_action(tok_dis.clone(), "dismiss", String::new(), pin);
                }
            },
        ));

    // Keyed `col()` scroll container is REQUIRED by Rune so wheel scroll persists across frames
    // and clips cleanly above the footer instead of overflowing behind `Send answers`.
    let blocks_wrap = if on_minibar || !is_terminal_inline {
        col()
            .key(format!("{key_prefix}-qscroll-{}", card.token))
            .w_full()
            .min_w(0.0)
            .min_h(0.0)
            .max_h(if on_minibar { 280.0 } else { 300.0 })
            .scroll(ScrollSpec::default())
            .px(12.0)
            .pb(10.0)
            .child(blocks)
    } else {
        el().w_full().min_w(0.0).px(12.0).pb(10.0).child(blocks)
    };

    col()
        .w_full()
        .min_w(0.0)
        .child(blocks_wrap)
        // Wrap validation error text inside a vertical container so it never clips horizontally.
        .children(err_note.map(|msg| {
            col().w_full().min_w(0.0).px(12.0).pb(8.0).child(
                text(msg)
                    .font(typo::badge())
                    .color(t.danger)
                    .w_full()
                    .min_w(0.0)
                    .shrink()
                    .wrap(),
            )
        }))
        .child(glass_divider(t))
        .child(actions)
}

/// Inline selection-based Question Card rendered directly inside the active Session transcript:
/// 1. Live pending `OwnerCard` with `!questions.is_empty()` for this session/project
/// 2. Or structured choices extracted from the last settled assistant reply (`extract_inline_reply_questions`)
/// 3. Plus a quick `"Create project folder"` CTA when a blank New Project session proposes a folder!
pub fn inline_session_question_card(
    s: &WatchmanState,
    sess: &SessionRecord,
    t: &WatchmanTheme,
    kit: &Kit,
) -> Option<El> {
    // 1. Live or persisted in-terminal `OwnerCard` carrying structured `ask_question` choices
    //    (NEVER expires when the floating popup's `wait_until` timer runs out!)
    if let Some(card) = s.terminal_question_card_for_session(sess) {
        let card_body = col()
            .w_full()
            .min_w(0.0)
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .px(12.0)
                    .pt(10.0)
                    .pb(6.0)
                    .center_y()
                    .justify_between()
                    .gap(8.0)
                    .child(
                        row()
                            .grow(1.0)
                            .min_w(0.0)
                            .center_y()
                            .gap(6.0)
                            .child(glass_icon(t, &ic::HELP_CIRCLE, 14.0, t.accent))
                            .child(
                                text("Agent needs your choice")
                                    .font(typo::label())
                                    .color(t.content)
                                    .truncate(),
                            )
                            .child(badge(t, "Select to answer", t.accent)),
                    ),
            )
            .child(owner_question_form(s, card, t, kit, "sess-inline-card", false));
        return Some(
            el().key(format!("sess-live-qcard-{}", card.token))
                .w_full()
                .min_w(0.0)
                .child(neu_raised(card_body, t, 12.0)),
        );
    }

    // 2. Settled reply prose questions OR `[CREATE_PROJECT: ...]` proposal on a New Project session
    if sess.busy {
        return None;
    }
    let last_turn = sess.turns.last()?;
    if last_turn.pending || last_turn.assistant_markdown.trim().is_empty() {
        return None;
    }

    let form_key = format!("inline-{}::turn-{}", sess.id, last_turn.id);
    let proposal = sess
        .is_new_project
        .then(|| extract_project_create_proposal(&last_turn.assistant_markdown))
        .flatten();
    let questions = if s.notices_ui.dismissed_inline_q_keys.contains(&form_key) {
        Vec::new()
    } else {
        extract_inline_reply_questions(&last_turn.assistant_markdown)
    };

    if questions.is_empty() && proposal.is_none() {
        return None;
    }

    let mut card_col = col().w_full().min_w(0.0);

    if let Some(prop) = proposal {
        let sid_p = sess.id.clone();
        let name_p = prop.name.clone();
        let sum_p = prop.summary.clone();
        card_col = card_col.child(
            row()
                .w_full()
                .min_w(0.0)
                .px(12.0)
                .py(10.0)
                .center_y()
                .justify_between()
                .gap(10.0)
                .child(
                    row()
                        .grow(1.0)
                        .shrink()
                        .min_w(0.0)
                        .center_y()
                        .gap(8.0)
                        .child(glass_icon(t, &ic::SPARKLES, 15.0, t.accent))
                        .child(
                            col()
                                .grow(1.0)
                                .shrink()
                                .min_w(0.0)
                                .gap(2.0)
                                .child(
                                    text(format!("Create new project folder “{}”?", prop.name))
                                        .font(typo::label())
                                        .color(t.content)
                                        .w_full()
                                        .min_w(0.0)
                                        .wrap(),
                                )
                                .children((!prop.summary.is_empty()).then(|| {
                                    text(prop.summary.clone())
                                        .font(typo::small())
                                        .color(t.content_muted)
                                        .w_full()
                                        .min_w(0.0)
                                        .wrap()
                                })),
                        ),
                )
                .child(button(
                    t,
                    format!("sess-create-proj-{}", last_turn.id),
                    "Create project…",
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    Some(&ic::FOLDER_PLUS),
                    None,
                    None,
                    move |st: &mut WatchmanState| {
                        st.open_new_project_dialog(sid_p.clone(), name_p.clone(), sum_p.clone());
                    },
                )),
        );
        if !questions.is_empty() {
            card_col = card_col.child(glass_divider(t));
        }
    }

    if !questions.is_empty() {
        let fk_auto = form_key.clone();
        let q_count = questions.len();
        let auto_cb: Option<AutoSubmitCb> =
            Some(std::sync::Arc::new(move |st: &mut WatchmanState, chosen: String| {
                st.notices_ui.dismissed_inline_q_keys.insert(fk_auto.clone());
                clear_form_answers(st, &fk_auto, q_count);
                st.session_input = TextEdit::new(&chosen);
                st.send_session_turn();
            }));

        let can_send = has_any_answer(s, &form_key, &questions);
        let fk_send = form_key.clone();
        let qs_send = questions.clone();
        let fk_skip = form_key.clone();

        let blocks = question_blocks_view(s, t, kit, &form_key, &questions, auto_cb);
        card_col = card_col
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .px(12.0)
                    .pt(10.0)
                    .pb(6.0)
                    .center_y()
                    .gap(6.0)
                    .child(glass_icon(t, &ic::SPARKLES, 13.5, t.accent))
                    .child(
                        text("Quick reply choices")
                            .font(typo::label())
                            .color(t.content),
                    )
                    .child(badge(t, "Click to select", t.accent)),
            )
            .child(el().w_full().min_w(0.0).px(12.0).pb(10.0).child(blocks))
            .child(glass_divider(t))
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .px(12.0)
                    .py(8.0)
                    .center_y()
                    .justify_between()
                    .gap(8.0)
                    .child(button(
                        t,
                        format!("inline-qsend-{}", last_turn.id),
                        if questions.len() > 1 {
                            "Send answers"
                        } else {
                            "Send answer"
                        },
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        Some(&ic::CHECK),
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            if !can_send {
                                return;
                            }
                            let answer = format_answers(st, &fk_send, &qs_send);
                            if answer.trim().is_empty() {
                                return;
                            }
                            st.notices_ui.dismissed_inline_q_keys.insert(fk_send.clone());
                            clear_form_answers(st, &fk_send, qs_send.len());
                            st.session_input = TextEdit::new(&answer);
                            st.send_session_turn();
                        },
                    ))
                    .child(button(
                        t,
                        format!("inline-qskip-{}", last_turn.id),
                        "Dismiss",
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        Some(&ic::CLOSE),
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            st.notices_ui.dismissed_inline_q_keys.insert(fk_skip.clone());
                            clear_form_answers(st, &fk_skip, q_count);
                        },
                    )),
            );
    }

    Some(
        el().key(format!("sess-inline-qwrap-{}", last_turn.id))
            .w_full()
            .min_w(0.0)
            .child(neu_raised(card_col, t, 12.0)),
    )
}

/// Exact 1:1 `NewProjectDialog.tsx` modal ("Start a new project?").
pub fn new_project_dialog_modal(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
) -> Option<El> {
    let dlg = s.proj.new_project_dialog.as_ref()?;
    let name_trimmed = dlg.name_input.text.trim();
    let name_err = valid_project_name(name_trimmed).err();
    let preview_path = if name_err.is_none() && !dlg.place.trim().is_empty() {
        let sep = if dlg.place.ends_with(['/', '\\']) { "" } else { "\\" };
        Some(format!("{}{}{}", dlg.place.trim(), sep, name_trimmed))
    } else {
        None
    };

    let mut body = col()
        .w_full()
        .min_w(0.0)
        .gap(12.0)
        .child(
            text("Watchman will create this folder in your projects directory, run git init, add it as its own project, and carry this chat on there (never touching any other open project).".to_string())
            .font(typo::small())
            .color(t.content_secondary)
            .w_full()
            .min_w(0.0)
            .wrap(),
        );

    // Wrap dialog summary text inside a vertical container so long summaries never clip.
    if !dlg.summary.trim().is_empty() {
        body = body.child(neu_inset(
            col().w_full().min_w(0.0).padding(8.0).child(
                text(dlg.summary.clone())
                    .font(typo::small())
                    .color(t.content)
                    .w_full()
                    .min_w(0.0)
                    .shrink()
                    .wrap(),
            ),
            t,
            8.0,
        ));
    }

    body = body
        .child(
            col()
                .w_full()
                .min_w(0.0)
                .gap(4.0)
                .child(text("Name").font(typo::badge()).color(t.content_muted))
                .child(
                    el().w_full()
                        .min_w(0.0)
                        .on_key(|st: &mut WatchmanState, ev, _| {
                            if ev.key == Key::Enter {
                                st.confirm_create_new_project();
                                return true;
                            }
                            if ev.key == Key::Escape {
                                st.close_new_project_dialog();
                                return true;
                            }
                            false
                        })
                        .child(glass_input(
                            t,
                            kit,
                            "new-proj-name-in",
                            &dlg.name_input,
                            "Enter project folder name…",
                            Some(&ic::FOLDER_PLUS),
                            |st: &mut WatchmanState| {
                                &mut st
                                    .proj
                                    .new_project_dialog
                                    .as_mut()
                                    .expect("dialog open")
                                    .name_input
                            },
                        )),
                )
                .children(name_err.as_ref().map(|e| {
                    text(e.clone())
                        .font(typo::badge())
                        .color(t.danger)
                        .w_full()
                        .min_w(0.0)
                        .wrap()
                })),
        )
        .child(
            col()
                .w_full()
                .min_w(0.0)
                .gap(4.0)
                .child(
                    text("Folder location")
                        .font(typo::badge())
                        .color(t.content_muted),
                )
                .child(
                    row()
                        .w_full()
                        .min_w(0.0)
                        .center_y()
                        .gap(8.0)
                        .child(neu_inset(
                            el().grow(1.0).shrink().min_w(0.0).px(8.0).py(6.0).child(
                                text(dlg.place.clone())
                                    .font(typo::mono())
                                    .color(t.content_secondary)
                                    .truncate(),
                            ),
                            t,
                            6.0,
                        ))
                        .child(button(
                            t,
                            "new-proj-change-place",
                            "Choose folder…",
                            ButtonKind::Secondary,
                            ButtonSize::Sm,
                            Some(&ic::FOLDER),
                            None,
                            None,
                            |st: &mut WatchmanState| st.pick_new_project_place_dialog(),
                        )),
                )
                .children(dlg.place_problem.as_ref().map(|e| {
                    text(e.clone())
                        .font(typo::badge())
                        .color(t.danger)
                        .w_full()
                        .min_w(0.0)
                        .wrap()
                }))
                .children(preview_path.map(|p| {
                    text(format!("It will be made at {p}"))
                        .font(typo::badge())
                        .color(t.content_faint)
                        .w_full()
                        .min_w(0.0)
                        .wrap()
                })),
        );

    let can_create = name_err.is_none() && !dlg.busy;
    let footer = row()
        .w_full()
        .justify_end()
        .gap(8.0)
        .child(button(
            t,
            "new-proj-cancel",
            "Not now",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            None,
            None,
            None,
            |st: &mut WatchmanState| st.close_new_project_dialog(),
        ))
        .child(button(
            t,
            "new-proj-create",
            if dlg.busy { "Creating…" } else { "Create project" },
            ButtonKind::Primary,
            ButtonSize::Sm,
            Some(&ic::CHECK),
            None,
            None,
            move |st: &mut WatchmanState| {
                if can_create {
                    st.confirm_create_new_project();
                }
            },
        ));

    Some(glass_modal(
        "new-project-modal",
        t,
        "Start a new project?",
        Some(&format!("Session: {}", dlg.session_title)),
        480.0,
        body,
        Some(footer),
        |st: &mut WatchmanState| st.close_new_project_dialog(),
    ))
}

/// Convenience helper for opening the New Project modal prefilled from the active session.
pub fn open_new_project_modal_for_session(s: &mut WatchmanState) {
    let sid = s
        .current_session()
        .map(|x| x.id.clone())
        .unwrap_or_default();
    s.open_new_project_dialog(sid, String::new(), String::new());
}
