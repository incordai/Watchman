//! Chronological Inline UMA Cards (`AssistantActivityCards.tsx` + `TodayChannelStrip.tsx`
//! + `AssistantOnboardingCard.tsx` + inline Computer Use Execution Card):
//!
//! All styled cleanly in global transparent neumorphic-glass with ghost-dotted status badges.

#![forbid(unsafe_code)]

use rune::{El, Key, LineCap, Shape, canvas, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::{
    ActivityCardRecord, EarnedAutonomyItem, GreetingSlot, build_card_voice_summary,
    extract_docs_from_card, extract_news_from_card, extract_radar_charts_from_card,
    extract_weather_from_card, patch_weather_summary_text, personal_briefing_health_and_life_tips,
};
use watchman_icons as ic;
// Drop unused `glass_divider` import after simplifying Computer Use card to a compact single line.
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, chip_button, glass_icon, glass_input,
    glass_textarea, icon_button, neu_inset, neu_outset, neu_raised, wrap_row,
};
use watchman_theme::{WatchmanTheme, typo};

use super::visuals;
use crate::state::{
    ComputerUseRunCard, CuRunStatus, UmaChannelFilter, WatchmanState, classify_card_channel,
    is_briefing_card,
};

fn connector_icon(connector: &str) -> &'static rune::Icon {
    match connector.trim().to_ascii_lowercase().as_str() {
        c if c.contains("whatsapp") || c == "wa" => &ic::MESSAGE_SQUARE,
        c if c == "x" || c.contains("twitter") => &ic::X_LOGO,
        c if c.contains("github") => &ic::GITHUB,
        c if c.contains("linkedin") => &ic::LINKEDIN,
        c if c.contains("calendar") => &ic::CALENDAR,
        c if c.starts_with("briefing") || c == "research" => &ic::SPARKLES,
        _ => &ic::MAIL,
    }
}

fn fmt_countdown(secs: i64) -> String {
    let s = secs.max(0);
    format!("{}:{:02}", s / 60, s % 60)
}

/// Exact 1:1 `TodayChannelStrip.tsx`: "So far today" + pending drafts count on the left,
/// and Email / WhatsApp / X / Calendar channel counts on the right (zero time-of-day buttons).
pub fn today_channel_strip(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let cards = s.uma.visible_cards();
    let count_for = |ch: UmaChannelFilter| {
        cards.iter().filter(|c| classify_card_channel(c) == ch).count()
    };
    let pending_for = |ch: UmaChannelFilter| {
        cards
            .iter()
            .filter(|c| {
                classify_card_channel(c) == ch
                    && c.kind == "draft"
                    && c.status == "pending_approval"
            })
            .count()
    };
    let total_pending = pending_for(UmaChannelFilter::Email)
        + pending_for(UmaChannelFilter::WhatsApp)
        + pending_for(UmaChannelFilter::X)
        + pending_for(UmaChannelFilter::Calendar);

    let ch_btn = |key: &'static str, ch: UmaChannelFilter, icon: &'static rune::Icon, name: &'static str| {
        let n = count_for(ch);
        let p = pending_for(ch);
        let label = if p > 0 {
            format!("{name} {n} · {p}")
        } else {
            format!("{name} {n}")
        };
        let active = s.uma.channel_filter == ch;
        chip_button(
            t,
            key,
            label,
            Some(icon),
            active,
            format!("Filter today's {name} messages & drafts"),
            move |st: &mut WatchmanState| {
                st.uma.channel_filter = if st.uma.channel_filter == ch {
                    UmaChannelFilter::All
                } else {
                    ch
                };
            },
        )
    };

    neu_outset(
        row()
            .key("uma-today-channel-strip")
            .w_full()
            .min_w(0.0)
            .flex_wrap()
            .px(12.0)
            .py(7.0)
            .gap(8.0)
            .center_y()
            .justify_between()
            .child(
                row()
                    .center_y()
                    .gap(8.0)
                    .child(
                        text("So far today")
                            .font(typo::small())
                            .color(t.content_muted),
                    )
                    .children((total_pending > 0).then(|| {
                        badge(
                            t,
                            format!(
                                "{total_pending} {} waiting",
                                if total_pending == 1 { "draft" } else { "drafts" }
                            ),
                            t.accent,
                        )
                    })),
            )
            .child(
                row()
                    .min_w(0.0)
                    .flex_wrap()
                    .center_y()
                    .gap(5.0)
                    .child(ch_btn("uma-ch-email", UmaChannelFilter::Email, &ic::MAIL, "Email"))
                    .child(ch_btn("uma-ch-wa", UmaChannelFilter::WhatsApp, &ic::MESSAGE_SQUARE, "WhatsApp"))
                    .child(ch_btn("uma-ch-x", UmaChannelFilter::X, &ic::X_LOGO, "X"))
                    .child(ch_btn("uma-ch-cal", UmaChannelFilter::Calendar, &ic::CALENDAR, "Calendar"))
                    .children((s.uma.channel_filter != UmaChannelFilter::All).then(|| {
                        button(
                            t,
                            "uma-ch-reset",
                            "All",
                            ButtonKind::Ghost,
                            ButtonSize::Xs,
                            None,
                            None,
                            Some("Show all channels"),
                            |st: &mut WatchmanState| st.uma.channel_filter = UmaChannelFilter::All,
                        )
                    })),
            ),
        t,
        10.0,
    )
}

/// First-time UMA onboarding card showing connected personal apps (`AssistantOnboardingCard.tsx`).
pub fn onboarding_card(s: &WatchmanState, t: &WatchmanTheme) -> Option<El> {
    if s.uma.onboarding_dismissed || s.uma.settings.onboarding_completed {
        return None;
    }
    let name = if s.uma.settings.assistant_name.trim().is_empty() {
        "Uma"
    } else {
        s.uma.settings.assistant_name.trim()
    };
    let owner_name = crate::state::chat_dna::resolve_owner_greeting_name(
        &s.uma.user_profile,
        &s.profile.name_input.text,
        &s.dna.snapshot,
    );
    let greeting_intro = match owner_name.as_deref() {
        Some(owner) => format!(
            "Hi {owner}! I'm {name}, your unified personal AI assistant. Briefings, market charts, weather, news, drafts, research, and desktop Computer Use all live right here in one daily stream."
        ),
        None => format!(
            "Hi there! I'm {name}, your unified personal AI assistant. Briefings, market charts, weather, news, drafts, research, and desktop Computer Use all live right here in one daily stream."
        ),
    };
    let (today, slot) = watchman_engine::current_date_and_slot();
    let app_badges: Vec<El> = s
        .uma
        .connected_apps
        .iter()
        .map(|a| badge(t, format!("{} · Connected", a.label), t.sage))
        .collect();

    Some(neu_raised(
        col()
            .key("uma-onboarding-card")
            .w_full()
            .px(14.0)
            .py(12.0)
            .gap(8.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .child(
                        row()
                            .center_y()
                            .gap(6.0)
                            .child(glass_icon(t, &ic::SPARKLES, 14.0, t.accent))
                            .child(
                                text(format!("{name} · Personal Assistant"))
                                    .font(typo::label())
                                    .color(t.accent),
                            ),
                    )
                    .child(icon_button(
                        t,
                        "uma-onboard-dismiss",
                        &ic::CLOSE,
                        "Dismiss welcome",
                        20.0,
                        false,
                        false,
                        |st: &mut WatchmanState| {
                            st.uma.onboarding_dismissed = true;
                            st.uma.settings.onboarding_completed = true;
                            st.uma_save_settings();
                        },
                    )),
            )
            .child(visuals::greeting_dot_art(
                s,
                t,
                "onboarding",
                slot,
                &today,
                name,
                None,
            ))
            .child(
                text(greeting_intro)
                    .font(typo::body())
                    .color(t.content_secondary)
                    .wrap(),
            )
            .children((!app_badges.is_empty()).then(|| wrap_row(6.0).children(app_badges)))
            .child(
                row().gap(8.0).child(button(
                    t,
                    "uma-onboard-continue",
                    format!("Continue with {name}"),
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::CHECK),
                    None,
                    None,
                    |st: &mut WatchmanState| {
                        st.uma.onboarding_dismissed = true;
                        st.uma.settings.onboarding_completed = true;
                        st.uma_save_settings();
                    },
                )),
            ),
        t,
        12.0,
    ))
}

/// Earned Autonomy promotion banner (`EarnedAutonomyBanner`).
pub fn earned_autonomy_card(s: &WatchmanState, t: &WatchmanTheme, item: &EarnedAutonomyItem) -> El {
    let busy = s.uma.busy_card_ids.contains(&item.id);
    let id1 = item.id.clone();
    let c1 = item.connector.clone();
    let k1 = item.contact_key.clone();
    let id2 = item.id.clone();
    let c2 = item.connector.clone();
    let k2 = item.contact_key.clone();

    neu_raised(
        col()
            .key(format!("uma-autonomy-{}", item.id))
            .w_full()
            .px(14.0)
            .py(12.0)
            .gap(6.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .gap(6.0)
                    .child(glass_icon(t, connector_icon(&item.connector), 14.0, t.accent))
                    .child(badge(t, "Auto-reply eligible", t.accent)),
            )
            .child(
                text(format!(
                    "{} — {}/{} clean approvals",
                    item.contact_name, item.clean_approvals, item.required_approvals
                ))
                .font(typo::label())
                .color(t.content),
            )
            .child(
                text(if item.reason.is_empty() {
                    "Promote to auto-reply with an undo countdown window, or keep requiring draft approval."
                        .to_string()
                } else {
                    item.reason.clone()
                })
                .font(typo::small())
                .color(t.content_muted)
                .wrap(),
            )
            .child(
                row()
                    .gap(6.0)
                    .pt(2.0)
                    .child(button(
                        t,
                        format!("uma-auto-promote-{}", item.id),
                        if busy { "Saving…" } else { "Promote to Auto-Reply" },
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        Some(&ic::CHECK),
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            st.uma_promote_autonomy(id1.clone(), c1.clone(), k1.clone(), true);
                        },
                    ))
                    .child(button(
                        t,
                        format!("uma-auto-keep-{}", item.id),
                        "Keep Draft",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            st.uma_promote_autonomy(id2.clone(), c2.clone(), k2.clone(), false);
                        },
                    )),
            ),
        t,
        12.0,
    )
}

/// Dispatcher for any `ActivityCardRecord` (Receipt / Draft / Briefing / Watch / Calendar).
pub fn activity_card(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    card: &ActivityCardRecord,
) -> El {
    match card.kind.as_str() {
        "receipt" => receipt_card(s, t, card),
        "draft" => draft_approval_card(s, t, kit, card),
        _ => briefing_or_watch_card(s, t, card),
    }
}

fn listen_btn(s: &WatchmanState, t: &WatchmanTheme, card_id: &str, voice_text: String) -> El {
    let playing = s.uma.playing_audio_card_id.as_deref() == Some(card_id);
    let cid = card_id.to_string();
    button(
        t,
        format!("uma-listen-{card_id}"),
        if playing { "Stop" } else { "Listen" },
        ButtonKind::Ghost,
        ButtonSize::Xs,
        Some(if playing { &ic::STOP_SQUARE } else { &ic::WAVES }),
        None,
        Some("Play recorded voice summary"),
        move |st: &mut WatchmanState| st.uma_toggle_listen(cid.clone(), voice_text.clone()),
    )
}

fn receipt_card(s: &WatchmanState, t: &WatchmanTheme, card: &ActivityCardRecord) -> El {
    let undo_until = card.undo_until_unix.unwrap_or(0);
    let remaining = (undo_until - s.uma.now_unix).max(0);
    let can_undo = card.status == "scheduled_undo" && remaining > 0;
    let busy = s.uma.busy_card_ids.contains(&card.id);
    let (status_label, status_color) = if card.status == "undone" {
        ("Undone".into(), t.content_muted)
    } else if can_undo {
        (format!("Sending in {}", fmt_countdown(remaining)), t.accent)
    } else {
        ("Sent".into(), t.sage)
    };
    let cid_undo = card.id.clone();
    let cid_rm = card.id.clone();
    let err = s.uma.card_errors.get(&card.id);

    neu_outset(
        col()
            .key(format!("uma-receipt-{}", card.id))
            .w_full()
            .px(14.0)
            .py(12.0)
            .gap(6.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .child(
                        row()
                            .center_y()
                            .gap(6.0)
                            .child(glass_icon(t, connector_icon(&card.connector), 14.0, t.content_secondary))
                            .child(badge(t, status_label, status_color)),
                    )
                    .child(
                        row()
                            .center_y()
                            .gap(4.0)
                            .child(listen_btn(s, t, &card.id, format!("{}. {}", card.title, card.body)))
                            .child(icon_button(
                                t,
                                format!("uma-rm-{}", card.id),
                                &ic::CLOSE,
                                "Dismiss card",
                                20.0,
                                false,
                                false,
                                move |st: &mut WatchmanState| {
                                    st.uma.dismissed_card_ids.insert(cid_rm.clone());
                                },
                            )),
                    ),
            )
            .child(text(card.title.clone()).font(typo::label()).color(t.content).wrap())
            .children((!card.body.is_empty()).then(|| {
                text(card.body.clone())
                    .font(typo::small())
                    .color(t.content_secondary)
                    .wrap()
            }))
            .children(err.map(|e| text(e.clone()).font(typo::small()).color(t.danger).wrap()))
            .children(can_undo.then(|| {
                row().pt(2.0).child(button(
                    t,
                    format!("uma-undo-{}", card.id),
                    if busy {
                        "Undoing…".into()
                    } else {
                        format!("Undo ({})", fmt_countdown(remaining))
                    },
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::REFRESH),
                    None,
                    None,
                    move |st: &mut WatchmanState| st.uma_undo_receipt(cid_undo.clone()),
                ))
            })),
        t,
        12.0,
    )
}

/// Renders a draft approval card inside UMA Chat with inline edit, rewrite, and wrapped preview.
/// Topic: chat cards ui
fn draft_approval_card(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    card: &ActivityCardRecord,
) -> El {
    let is_pending = card.status == "pending_approval";
    let is_editing = s.uma.draft_editing_id.as_deref() == Some(card.id.as_str());
    let is_rewriting = s.uma.draft_rewrite_id.as_deref() == Some(card.id.as_str());
    let busy = s.uma.busy_card_ids.contains(&card.id);
    let err = s.uma.card_errors.get(&card.id);

    let (st_lbl, st_col) = if is_pending {
        ("Your move", t.accent)
    } else if card.status == "rejected" {
        ("Rejected", t.content_muted)
    } else {
        ("Approved", t.sage)
    };

    let cid_approve = card.id.clone();
    let cid_reject = card.id.clone();
    let cid_edit = card.id.clone();
    let body_for_edit = card.body.clone();
    let cid_rw = card.id.clone();
    let cid_rm = card.id.clone();
    let rw_connector = card.connector.clone();
    let rw_target = card
        .recipient
        .clone()
        .unwrap_or_else(|| card.title.clone());
    let rw_body = card.body.clone();

    neu_raised(
        col()
            .key(format!("uma-draft-{}", card.id))
            .w_full()
            .px(14.0)
            .py(12.0)
            .gap(7.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .child(
                        row()
                            .center_y()
                            .gap(6.0)
                            .child(glass_icon(t, connector_icon(&card.connector), 14.0, t.accent))
                            .child(badge(t, "Draft", t.content_secondary))
                            .child(badge(t, st_lbl, st_col)),
                    )
                    .child(
                        row()
                            .center_y()
                            .gap(4.0)
                            .child(listen_btn(s, t, &card.id, format!("{}. {}", card.title, card.body)))
                            .child(icon_button(
                                t,
                                format!("uma-rm-{}", card.id),
                                &ic::CLOSE,
                                "Dismiss draft",
                                20.0,
                                false,
                                false,
                                move |st: &mut WatchmanState| {
                                    st.uma.dismissed_card_ids.insert(cid_rm.clone());
                                },
                            )),
                    ),
            )
            .children(card.recipient.as_ref().map(|rec| {
                text(format!("To: {rec}"))
                    .font(typo::small())
                    .color(t.content_muted)
            }))
            .child(text(card.title.clone()).font(typo::label()).color(t.content).wrap())
            .child(if is_editing && is_pending {
                neu_inset(
                    el().w_full().padding(6.0).child(glass_textarea(
                        kit,
                        &s.uma.draft_edit_text,
                        "Edit proposed reply…",
                        2,
                        6,
                        |st: &mut WatchmanState| &mut st.uma.draft_edit_text,
                        |_, _, _| false,
                    )),
                    t,
                    8.0,
                )
            } else {
                // Use a vertical container with `min_w(0.0)` so draft bodies wrap instead of clipping.
                neu_inset(
                    col().w_full().min_w(0.0).px(10.0).py(8.0).child(
                        text(card.body.clone())
                            .font(typo::small())
                            .color(t.content_secondary)
                            .w_full()
                            .min_w(0.0)
                            .shrink()
                            .wrap(),
                    ),
                    t,
                    8.0,
                )
            })
            .children((is_rewriting && is_pending).then(|| {
                let target_clone = rw_target.clone();
                let conn_clone = rw_connector.clone();
                let body_clone = rw_body.clone();
                neu_inset(
                    row()
                        .w_full()
                        .padding(6.0)
                        .gap(6.0)
                        .center_y()
                        .child(
                            el().grow(1.0)
                                .on_key(move |st: &mut WatchmanState, ev, _| {
                                    if ev.key == Key::Enter {
                                        let instr = st.uma.draft_rewrite_input.text.trim().to_string();
                                        if !instr.is_empty() {
                                            st.uma.draft_rewrite_id = None;
                                            st.uma.draft_rewrite_input = rune::TextEdit::default();
                                            st.uma_prefill_and_send(format!(
                                                "Rewrite this {conn_clone} draft for {target_clone} with these changes: {instr}\n\nCurrent draft:\n{body_clone}"
                                            ));
                                        }
                                        return true;
                                    }
                                    false
                                })
                                .child(glass_input(
                                    t,
                                    kit,
                                    "uma-draft-rw-in",
                                    &s.uma.draft_rewrite_input,
                                    "Tell Uma how to rewrite (e.g. warmer, mention 7pm)…",
                                    None,
                                    |st: &mut WatchmanState| &mut st.uma.draft_rewrite_input,
                                )),
                        )
                        .child(button(
                            t,
                            format!("uma-rw-go-{}", card.id),
                            "Rewrite",
                            ButtonKind::Primary,
                            ButtonSize::Xs,
                            Some(&ic::SPARKLES),
                            None,
                            None,
                            move |st: &mut WatchmanState| {
                                let instr = st.uma.draft_rewrite_input.text.trim().to_string();
                                if !instr.is_empty() {
                                    st.uma.draft_rewrite_id = None;
                                    st.uma.draft_rewrite_input = rune::TextEdit::default();
                                    st.uma_prefill_and_send(format!(
                                        "Rewrite this {} draft for {} with these changes: {instr}\n\nCurrent draft:\n{}",
                                        rw_connector, rw_target, rw_body
                                    ));
                                }
                            },
                        )),
                    t,
                    8.0,
                )
            }))
            .children(err.map(|e| text(e.clone()).font(typo::small()).color(t.danger).wrap()))
            .children(is_pending.then(|| {
                row()
                    .gap(6.0)
                    .pt(2.0)
                    .child(button(
                        t,
                        format!("uma-draft-send-{}", card.id),
                        if busy { "Sending…" } else { "Send" },
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        Some(&ic::CHECK),
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            let edited = if st.uma.draft_editing_id.as_deref() == Some(cid_approve.as_str()) {
                                Some(st.uma.draft_edit_text.text.trim().to_string())
                            } else {
                                None
                            };
                            st.uma_decide_draft(cid_approve.clone(), "approve", edited);
                        },
                    ))
                    .child(button(
                        t,
                        format!("uma-draft-rw-{}", card.id),
                        "Rewrite",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::REFRESH),
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            if st.uma.draft_rewrite_id.as_deref() == Some(cid_rw.as_str()) {
                                st.uma.draft_rewrite_id = None;
                            } else {
                                st.uma.draft_rewrite_id = Some(cid_rw.clone());
                                st.uma.draft_rewrite_input = rune::TextEdit::default();
                            }
                        },
                    ))
                    .child(button(
                        t,
                        format!("uma-draft-edit-{}", card.id),
                        if is_editing { "Done" } else { "Edit" },
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::PEN_LINE),
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            if st.uma.draft_editing_id.as_deref() == Some(cid_edit.as_str()) {
                                st.uma.draft_editing_id = None;
                            } else {
                                st.uma.draft_editing_id = Some(cid_edit.clone());
                                st.uma.draft_edit_text = rune::TextEdit::new(&body_for_edit);
                            }
                        },
                    ))
                    .child(button(
                        t,
                        format!("uma-draft-rej-{}", card.id),
                        "Reject",
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        Some(&ic::CLOSE),
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            st.uma_decide_draft(cid_reject.clone(), "reject", None);
                        },
                    ))
            })),
        t,
        12.0,
    )
}

fn briefing_or_watch_card(s: &WatchmanState, t: &WatchmanTheme, card: &ActivityCardRecord) -> El {
    let slot = GreetingSlot::parse_connector(&card.connector, &card.title);
    let is_collapsed = s.uma.collapsed_card_ids.contains(&card.id);
    let radar_charts = extract_radar_charts_from_card(card);
    let card_mentions_weather = {
        let low = format!("{} {}", card.title, card.body).to_ascii_lowercase();
        low.contains("weather") || low.contains("forecast") || low.contains("temperature")
    };
    // Exact 1:1 `AssistantActivityCards.tsx:1120-1127`: ALWAYS prefer real-time
    // `live_context.weather` FIRST for briefing & radar cards so stale/wrong baked cities
    // never overwrite actual current local weather.
    let live_weather = s.uma.live_context.as_ref().and_then(|c| c.weather.clone());
    let card_weather = if slot.is_some()
        || (card.connector.eq_ignore_ascii_case("research") && card_mentions_weather)
    {
        live_weather
            .clone()
            .or_else(|| extract_weather_from_card(card))
    } else {
        extract_weather_from_card(card)
    };
    let news_items = extract_news_from_card(card);
    let doc_items = extract_docs_from_card(card);

    // On briefing cards, `GreetingDotArt` already displays `card.summary` (the daily quote/joke),
    // so NEVER fall back `exec_summary` to `card.summary` and duplicate it!
    let raw_exec_summary = card
        .meta
        .get("executive_summary")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|x| !x.is_empty())
        .or_else(|| {
            if slot.is_none() {
                card.summary.as_deref().map(str::trim).filter(|x| !x.is_empty())
            } else {
                None
            }
        });
    let exec_summary: Option<String> = raw_exec_summary.map(|es| match card_weather.as_ref() {
        Some(w) if live_weather.is_some() => patch_weather_summary_text(es, w),
        _ => es.to_string(),
    });

    let meta_health_tip = card
        .meta
        .get("health_tip")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|x| !x.is_empty())
        .map(str::to_string);
    let meta_life_tip = card
        .meta
        .get("life_tip")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|x| !x.is_empty())
        .map(str::to_string);

    let (health_tip, life_tip) = if let Some(sl) = slot {
        if meta_health_tip.is_some() && meta_life_tip.is_some() {
            (meta_health_tip, meta_life_tip)
        } else {
            let dkey = card
                .timestamp
                .as_deref()
                .and_then(|ts| ts.get(..10))
                .unwrap_or(&s.uma.feed_date);
            let owner_name = crate::state::chat_dna::resolve_owner_greeting_name(
                &s.uma.user_profile,
                &s.profile.name_input.text,
                &s.dna.snapshot,
            );
            let mut dna_focus: Vec<String> = Vec::new();
            if !s.uma.user_profile.job.trim().is_empty() {
                dna_focus.push(s.uma.user_profile.job.trim().to_string());
            }
            for item in &s.uma.user_profile.interests {
                if !item.trim().is_empty() {
                    dna_focus.push(item.trim().to_string());
                }
            }
            let dna_goals: Vec<String> = s
                .dna
                .snapshot
                .dna_identity
                .iter()
                .filter(|row| {
                    let k = row.field_id.to_ascii_lowercase();
                    k.contains("goal") || k.contains("focus") || k.contains("project") || k.contains("priority")
                })
                .map(|row| row.value.trim().to_string())
                .filter(|v| !v.is_empty())
                .collect();
            let (gen_health, gen_life) = personal_briefing_health_and_life_tips(
                sl,
                dkey,
                card_weather.as_ref(),
                owner_name.as_deref(),
                &dna_focus,
                &dna_goals,
            );
            (
                meta_health_tip.or(Some(gen_health)),
                meta_life_tip.or(Some(gen_life)),
            )
        }
    } else {
        (meta_health_tip, meta_life_tip)
    };

    let cid_toggle = card.id.clone();
    let cid_rm = card.id.clone();
    let voice_text = build_card_voice_summary(
        card,
        live_weather.as_ref(),
        exec_summary.as_deref(),
        health_tip.as_deref(),
        life_tip.as_deref(),
        &radar_charts,
        &news_items,
    );

    // Compact 1-line collapsed view for older briefing cards
    if is_collapsed {
        return neu_outset(
            row()
                .key(format!("uma-card-collapsed-{}", card.id))
                .w_full()
                .px(12.0)
                .py(8.0)
                .gap(8.0)
                .center_y()
                .justify_between()
                .child(
                    row()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(8.0)
                        .center_y()
                        .child(glass_icon(t, connector_icon(&card.connector), 14.0, t.accent))
                        .children(slot.map(|sl| badge(t, sl.short_label(), t.accent)))
                        .child(text(card.title.clone()).font(typo::label()).color(t.content).truncate())
                        .children((!radar_charts.is_empty()).then(|| {
                            badge(t, format!("{} charts", radar_charts.len()), t.content_secondary)
                        }))
                        .children((!news_items.is_empty()).then(|| {
                            badge(t, format!("{} news", news_items.len()), t.content_secondary)
                        })),
                )
                .child(
                    row()
                        .shrink_by(0.0)
                        .gap(4.0)
                        .child(listen_btn(s, t, &card.id, voice_text))
                        .child(button(
                            t,
                            format!("uma-expand-{}", card.id),
                            "Expand",
                            ButtonKind::Ghost,
                            ButtonSize::Xs,
                            Some(&ic::CHEVRON_DOWN),
                            None,
                            None,
                            move |st: &mut WatchmanState| {
                                st.uma.collapsed_card_ids.remove(&cid_toggle);
                            },
                        )),
                ),
            t,
            10.0,
        );
    }

    let is_radar = is_briefing_card(card);
    let hide_raw = slot.is_some()
        || (is_radar
            && (!radar_charts.is_empty()
                || !news_items.is_empty()
                || !doc_items.is_empty()
                || exec_summary.is_some()));
    let ask_title = card.title.clone();
    let ask_conn = card.connector.clone();

    neu_outset(
        col()
            .key(format!("uma-card-{}", card.id))
            .w_full()
            .px(14.0)
            .py(12.0)
            .gap(7.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .child(
                        row()
                            .center_y()
                            .gap(6.0)
                            .child(glass_icon(t, connector_icon(&card.connector), 14.0, t.accent))
                            .child(badge(
                                t,
                                slot.map(GreetingSlot::short_label)
                                    .unwrap_or(card.connector.as_str()),
                                if slot.is_some() { t.accent } else { t.content_secondary },
                            ))
                            .children((card.status == "needs_reply").then(|| {
                                badge(t, "Needs reply", t.accent)
                            })),
                    )
                    .child(
                        row()
                            .center_y()
                            .gap(4.0)
                            .children(is_radar.then(|| {
                                icon_button(
                                    t,
                                    format!("uma-collapse-{}", card.id),
                                    &ic::CHEVRON_UP,
                                    "Collapse briefing card",
                                    20.0,
                                    false,
                                    false,
                                    move |st: &mut WatchmanState| {
                                        st.uma.collapsed_card_ids.insert(cid_toggle.clone());
                                    },
                                )
                            }))
                            .child(listen_btn(s, t, &card.id, voice_text))
                            .child(icon_button(
                                t,
                                format!("uma-rm-{}", card.id),
                                &ic::CLOSE,
                                "Dismiss card",
                                20.0,
                                false,
                                false,
                                move |st: &mut WatchmanState| {
                                    st.uma.dismissed_card_ids.insert(cid_rm.clone());
                                },
                            )),
                    ),
            )
            .children(slot.map(|sl| {
                let dkey = card
                    .timestamp
                    .as_deref()
                    .and_then(|ts| ts.get(..10))
                    .unwrap_or(&s.uma.feed_date);
                let aname = card
                    .recipient
                    .as_deref()
                    .filter(|x| !x.is_empty())
                    .unwrap_or(s.uma.settings.assistant_name.as_str());
                visuals::greeting_dot_art(s, t, &card.id, sl, dkey, aname, card.summary.as_deref())
            }))
            .children(slot.is_none().then(|| {
                text(card.title.clone()).font(typo::label()).color(t.content).wrap()
            }))
            .children(exec_summary.as_ref().map(|es| {
                text(es.clone())
                    .font(typo::body())
                    .color(t.content_secondary)
                    .wrap()
            }))
            .children((health_tip.is_some() || life_tip.is_some()).then(|| {
                let heart_svg = Shape::new().view_box(24.0, 24.0).stroke_svg(
                    "M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z",
                    2.0,
                    LineCap::Round,
                    t.sage,
                );
                col()
                    .w_full()
                    .min_w(0.0)
                    .px(10.0)
                    .py(7.0)
                    .gap(6.0)
                    .radius(6.0)
                    .fill(t.content.alpha(0.03))
                    .border(t.hair, t.stroke.alpha(0.60))
                    .children(health_tip.as_ref().map(|ht| {
                        row()
                            .w_full()
                            .min_w(0.0)
                            .items_start()
                            .gap(8.0)
                            .child(
                                el().mt(2.0)
                                    .size(14.0, 14.0)
                                    .shrink_by(0.0)
                                    .help("Health tip")
                                    .child(canvas(heart_svg.clone()).size(14.0, 14.0)),
                            )
                            .child(
                                text(ht.clone())
                                    .font(typo::small())
                                    .color(t.content_secondary)
                                    .grow(1.0)
                                    .min_w(0.0)
                                    .wrap(),
                            )
                    }))
                    .children(life_tip.as_ref().map(|lt| {
                        row()
                            .w_full()
                            .min_w(0.0)
                            .items_start()
                            .gap(8.0)
                            .child(
                                el().mt(2.0)
                                    .size(14.0, 14.0)
                                    .shrink_by(0.0)
                                    .help("Personal action tip")
                                    .child(glass_icon(t, &ic::SPARKLES, 14.0, t.accent)),
                            )
                            .child(
                                text(lt.clone())
                                    .font(typo::small())
                                    .color(t.content_secondary)
                                    .grow(1.0)
                                    .min_w(0.0)
                                    .wrap(),
                            )
                    }))
            }))
            .children((!radar_charts.is_empty()).then(|| {
                visuals::radar_chart_box(s, t, &card.id, &radar_charts)
            }))
            .children(
                card_weather
                    .as_ref()
                    .map(|w| visuals::weather_box(s, t, &card.id, w)),
            )
            .children((!news_items.is_empty()).then(|| {
                visuals::news_box(s, t, &card.id, &news_items)
            }))
            .children((!doc_items.is_empty()).then(|| {
                visuals::docs_box(t, &card.id, &doc_items)
            }))
            .children((!hide_raw && !card.body.is_empty()).then(|| {
                text(card.body.clone())
                    .font(typo::small())
                    .color(t.content_muted)
                    .w_full()
                    .min_w(0.0)
                    .wrap()
            }))
            .children({
                let is_social_radar = card.title.to_ascii_lowercase().contains("social growth")
                    || card.connector.eq_ignore_ascii_case("x")
                    || card.connector.eq_ignore_ascii_case("linkedin")
                    || card.connector.to_ascii_lowercase().contains("reddit");
                (is_social_radar && slot.is_none()).then(|| {
                    let topic_seed = card.title.clone();
                    row().pt(4.0).gap(6.0).child(button(
                        t,
                        format!("uma-queue-social-draft-{}", card.id),
                        "Create draft for approval",
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        Some(&ic::PEN_LINE),
                        None,
                        Some("Draft a post and queue it as an approval card before anything is posted"),
                        move |st: &mut WatchmanState| {
                            st.uma_draft_social_post(Some(topic_seed.clone()));
                        },
                    ))
                })
            })
            .children((!is_radar && slot.is_none()).then(|| {
                row().pt(2.0).child(button(
                    t,
                    format!("uma-ask-draft-{}", card.id),
                    "Ask Uma to draft reply",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::SPARKLES),
                    None,
                    None,
                    move |st: &mut WatchmanState| {
                        st.uma_prefill_and_send(format!(
                            "Draft a clean {ask_conn} reply for: {ask_title}"
                        ));
                    },
                ))
            })),
        t,
        12.0,
    )
}

/// Formats a compact, human-readable single-line Computer Use action description without raw JSON.
/// Topic: computer use ui
fn compact_cu_action_summary(run: &ComputerUseRunCard) -> String {
    if let Some(step) = run.steps.last() {
        let tgt = step.target.trim();
        let verb = match step.tool.as_str() {
            "open_app" => "Opened",
            "open_url" | "navigate" => "Opened",
            "click" => "Clicked",
            "type" | "type_text" => "Typed in",
            "key" | "hotkey" => "Pressed",
            "screenshot" | "capture" => "Captured",
            "scroll" => "Scrolled",
            _ => step.tool.as_str(),
        };
        if !tgt.is_empty() {
            return format!("{verb} {tgt}");
        }
        return verb.to_string();
    }
    if run.status == CuRunStatus::WaitingConfirm {
        return format!("Confirm: {}", run.prompt.trim());
    }
    let clean = run.prompt.trim();
    if clean.is_empty() {
        "Running desktop action…".into()
    } else {
        clean.chars().take(72).collect()
    }
}

/// Compact single-line Inline Computer Use indicator directly inside the unified UMA chat stream
/// (clean summary + status badge + real date/time; zero raw JSON dumps and zero nonsensical Undo button).
/// Topic: computer use ui
pub fn computer_use_run_card(t: &WatchmanTheme, run: &ComputerUseRunCard) -> El {
    let (status_label, status_color) = match run.status {
        CuRunStatus::WaitingConfirm => ("Confirm", t.accent),
        CuRunStatus::Running => ("Running…", t.accent),
        CuRunStatus::Verified => ("Done", t.sage),
        CuRunStatus::Stopped => ("Stopped", t.content_muted),
        CuRunStatus::Undone => ("Undone", t.content_secondary),
        CuRunStatus::Failed => ("Failed", t.danger),
    };
    let rid_stop = run.id.clone();
    let can_stop = matches!(run.status, CuRunStatus::Running | CuRunStatus::WaitingConfirm);
    let summary = compact_cu_action_summary(run);
    let time_lbl = if run.created_at_unix > 0 {
        watchman_engine::format_local_datetime_from_unix(run.created_at_unix)
    } else {
        String::new()
    };

    neu_outset(
        row()
            .key(format!("uma-cu-card-{}", run.id))
            .w_full()
            .px(12.0)
            .py(8.0)
            .center_y()
            .justify_between()
            .gap(8.0)
            .child(
                row()
                    .grow(1.0)
                    .min_w(0.0)
                    .center_y()
                    .gap(7.0)
                    .child(glass_icon(t, &ic::CURSOR_CLICK, 13.0, t.accent))
                    .child(
                        text(format!("Computer Use · {summary}"))
                            .key("uma-cu-prompt")
                            .font(typo::small())
                            .color(t.content)
                            .selectable(true)
                            .truncate(),
                    )
                    .child(badge(t, status_label, status_color)),
            )
            .child(
                row()
                    .shrink_by(0.0)
                    .center_y()
                    .gap(6.0)
                    .children((!time_lbl.is_empty()).then(|| {
                        text(time_lbl)
                            .font(typo::badge())
                            .color(t.content_faint)
                    }))
                    .children(can_stop.then(|| {
                        button(
                            t,
                            format!("uma-cu-stop-{}", run.id),
                            "Stop",
                            ButtonKind::Danger,
                            ButtonSize::Xs,
                            Some(&ic::STOP_SQUARE),
                            None,
                            None,
                            move |st: &mut WatchmanState| st.uma_stop_cu_run(rid_stop.clone()),
                        )
                    })),
            ),
        t,
        10.0,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use watchman_engine::ComputerUseStepResult;

    /// Verifies compact single-line Computer Use formatting hides raw JSON and builds
    /// a clean human-readable action label (e.g. `"Opened Brave Browser"`).
    /// Topic: tests
    #[test]
    fn compact_cu_summary_formats_clean_single_line_without_raw_json() {
        let run = ComputerUseRunCard {
            id: "cu-1".into(),
            prompt: "opne brave bruser".into(),
            status: CuRunStatus::Verified,
            created_at_unix: 1_798_576_000,
            safety: None,
            steps: vec![ComputerUseStepResult {
                tool: "open_app".into(),
                target: "Brave Browser".into(),
                output: "{\"app\":\"Brave\",\"opened\":true}".into(),
                ok: true,
                reversible_note: None,
            }],
            reversible_note: Some("Close Brave".into()),
        };
        let label = compact_cu_action_summary(&run);
        assert_eq!(label, "Opened Brave Browser");
        assert!(!label.contains('{'));
    }
}
