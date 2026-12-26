//! Settings › DNA › User sub-tabs:
//! - `voice_signals_view`: Platform Voice fingerprints + Observed Episodic Stream (what AI learned from chats)
//! - `watchlist_learning_view`: Holdings & Watchlist (BTC/ETH/Stocks) + Learning Map (Guide/Teacher mode)

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use rune_kit::Kit;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, form_surface, glass_card, glass_divider, glass_input,
    icon_button, segment_button, segmented_tray,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::WatchmanState;

pub fn voice_signals_view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let voices = &s.dna.snapshot.dna_platform_voice;
    let episodic = &s.dna.snapshot.dna_events_episodic;
    let mask = s.mask_emails && !s.dna.reveal_all;

    let voice_body = if voices.is_empty() {
        text("No platform voice fingerprints observed yet in dna.redb. Run Observer or connect social/chat channels.")
            .font(typo::small())
            .color(t.content_muted)
            .wrap()
    } else {
        let mut list = col().w_full();
        for (idx, v) in voices.iter().enumerate() {
            if idx > 0 {
                list = list.child(glass_divider(t));
            }
            let pid_lock = v.platform.clone();
            let pid_del = v.platform.clone();
            let locked = v.locked_by_owner;
            list = list.child(
                row()
                    .key(format!("dna-voice-{}", v.platform))
                    .w_full()
                    .px(12.0)
                    .py(8.0)
                    .center_y()
                    .justify_between()
                    .gap(10.0)
                    .child(
                        col()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(3.0)
                            .child(
                                row()
                                    .center_y()
                                    .gap(6.0)
                                    .child(
                                        text(v.platform.to_uppercase())
                                            .font(typo::body_medium())
                                            .color(t.content),
                                    )
                                    .children(v.handle.as_ref().map(|h| {
                                        text(if mask { "••••".into() } else { h.clone() })
                                            .font(typo::small())
                                            .color(t.content_muted)
                                    }))
                                    .child(badge(
                                        t,
                                        format!("avg {} chars · {} samples", v.avg_chars, v.observed_count),
                                        t.accent,
                                    )),
                            )
                            .child(
                                text(format!(
                                    "Formality {}% · Directness {}% · Emoji {}%{}",
                                    (v.formality * 100.0).round() as i32,
                                    (v.directness * 100.0).round() as i32,
                                    (v.emoji_rate * 100.0).round() as i32,
                                    if v.punctuation_style.is_empty() {
                                        String::new()
                                    } else {
                                        format!(" · {}", v.punctuation_style)
                                    }
                                ))
                                .font(typo::small())
                                .color(t.content_secondary)
                                .wrap(),
                            ),
                    )
                    .child(
                        row()
                            .center_y()
                            .gap(4.0)
                            .child(icon_button(
                                t,
                                format!("dna-vlock-{}", v.platform),
                                &ic::LOCK,
                                if locked { "Unlock" } else { "Lock" },
                                24.0,
                                locked,
                                false,
                                move |st: &mut WatchmanState| {
                                    st.toggle_dna_entry_lock(
                                        "dna_platform_voice",
                                        pid_lock.clone(),
                                        locked,
                                    );
                                },
                            ))
                            .child(icon_button(
                                t,
                                format!("dna-vdel-{}", v.platform),
                                &ic::TRASH2,
                                "Delete voice profile",
                                24.0,
                                false,
                                false,
                                move |st: &mut WatchmanState| {
                                    st.delete_dna_entry_action(
                                        "dna_platform_voice",
                                        pid_del.clone(),
                                    );
                                },
                            )),
                    ),
            );
        }
        glass_card(t, list)
    };

    let episodic_body = if episodic.is_empty() {
        text("No distilled behavioral signals recorded yet. Every time AI observes a preference or fact while talking with you, it logs it here in dna.redb.")
            .font(typo::small())
            .color(t.content_muted)
            .wrap()
    } else {
        let mut list = col().w_full();
        for (idx, ev) in episodic.iter().take(40).enumerate() {
            if idx > 0 {
                list = list.child(glass_divider(t));
            }
            let eid = ev.event_id.clone();
            list = list.child(
                row()
                    .key(format!("dna-ep-{}", ev.event_id))
                    .w_full()
                    .px(12.0)
                    .py(8.0)
                    .center_y()
                    .justify_between()
                    .gap(10.0)
                    .child(
                        col()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(3.0)
                            .child(
                                row()
                                    .center_y()
                                    .gap(6.0)
                                    .child(badge(
                                        t,
                                        if ev.platform.is_empty() {
                                            "chat".into()
                                        } else {
                                            ev.platform.clone()
                                        },
                                        t.accent,
                                    ))
                                    .child(
                                        text(ev.action_kind.clone())
                                            .font(typo::badge())
                                            .color(t.content_muted),
                                    ),
                            )
                            .child(
                                text(if mask {
                                    "••••••••••••••••".into()
                                } else {
                                    ev.distilled_signal.clone()
                                })
                                .font(typo::small())
                                .color(t.content_secondary)
                                .wrap(),
                            ),
                    )
                    .child(icon_button(
                        t,
                        format!("dna-epdel-{}", ev.event_id),
                        &ic::TRASH2,
                        "Delete observed signal",
                        24.0,
                        false,
                        false,
                        move |st: &mut WatchmanState| {
                            st.delete_dna_entry_action("dna_events_episodic", eid.clone());
                        },
                    )),
            );
        }
        glass_card(t, list)
    };

    col()
        .key("dna-user-panel-voice")
        .w_full()
        .gap(16.0)
        .child(form_surface(
            t,
            Some(&format!("Platform Voice Fingerprints ({})", voices.len())),
            voice_body,
        ))
        .child(form_surface(
            t,
            Some(&format!("Observed Chat Signals ({})", episodic.len())),
            episodic_body,
        ))
}

pub fn watchlist_learning_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let holdings = &s.dna.snapshot.dna_interests_holdings;
    let learning = &s.dna.snapshot.dna_learning_map;

    let mut holdings_col = col().w_full().gap(10.0).child(
        row()
            .w_full()
            .center_y()
            .gap(8.0)
            .child(el().w(110.0).child(glass_input(
                t,
                kit,
                "dna-hold-sym",
                &s.dna.holding_symbol,
                "BTC, AAPL",
                None,
                |st: &mut WatchmanState| &mut st.dna.holding_symbol,
            )))
            .child(el().grow(1.0).min_w(0.0).child(glass_input(
                t,
                kit,
                "dna-hold-name",
                &s.dna.holding_name,
                "Asset name (e.g. Bitcoin)",
                None,
                |st: &mut WatchmanState| &mut st.dna.holding_name,
            )))
            .child(segmented_tray(
                t,
                vec![
                    segment_button(
                        t,
                        "dna-hkind-crypto",
                        "Crypto",
                        s.dna.holding_kind == "crypto",
                        |st: &mut WatchmanState, _| st.dna.holding_kind = "crypto".into(),
                    ),
                    segment_button(
                        t,
                        "dna-hkind-stock",
                        "Stock",
                        s.dna.holding_kind == "stock",
                        |st: &mut WatchmanState, _| st.dna.holding_kind = "stock".into(),
                    ),
                    segment_button(
                        t,
                        "dna-hkind-interest",
                        "Topic",
                        s.dna.holding_kind == "interest",
                        |st: &mut WatchmanState, _| st.dna.holding_kind = "interest".into(),
                    ),
                ],
            ))
            .child(el().w(68.0).child(glass_input(
                t,
                kit,
                "dna-hold-pct",
                &s.dna.holding_pct_24h,
                "6%",
                None,
                |st: &mut WatchmanState| &mut st.dna.holding_pct_24h,
            )))
            .child(button(
                t,
                "dna-hold-add-btn",
                "Add",
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::PLUS),
                None,
                Some("Add holding or watchlist item to dna.redb"),
                |st: &mut WatchmanState| st.add_dna_holding_action(),
            )),
    );

    if holdings.is_empty() {
        holdings_col = holdings_col.child(
            text("No holdings or watchlist items yet. Add BTC, ETH, or a stock above for proactive watcher alerts.")
                .font(typo::small())
                .color(t.content_faint),
        );
    } else {
        let mut list = col().w_full();
        for (idx, h) in holdings.iter().enumerate() {
            if idx > 0 {
                list = list.child(glass_divider(t));
            }
            let hid_lock = h.id.clone();
            let hid_del = h.id.clone();
            let locked = h.locked_by_owner;
            list = list.child(
                row()
                    .key(format!("dna-hold-{}", h.id))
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
                            .gap(6.0)
                            .children((!h.symbol.is_empty()).then(|| badge(t, h.symbol.clone(), t.accent)))
                            .child(
                                text(h.name.clone())
                                    .font(typo::body_medium())
                                    .color(t.content),
                            )
                            .child(badge(
                                t,
                                format!("{} · {}", h.kind, h.status),
                                t.content_muted,
                            ))
                            .children(h.watch_rules.pct_move_24h.map(|p| {
                                badge(t, format!("24h ≥ {p}%"), t.sage)
                            })),
                    )
                    .child(
                        row()
                            .center_y()
                            .gap(4.0)
                            .child(icon_button(
                                t,
                                format!("dna-hlock-{}", h.id),
                                &ic::LOCK,
                                if locked { "Unlock" } else { "Lock" },
                                24.0,
                                locked,
                                false,
                                move |st: &mut WatchmanState| {
                                    st.toggle_dna_entry_lock(
                                        "dna_interests_holdings",
                                        hid_lock.clone(),
                                        locked,
                                    );
                                },
                            ))
                            .child(icon_button(
                                t,
                                format!("dna-hdel-{}", h.id),
                                &ic::TRASH2,
                                "Delete holding",
                                24.0,
                                false,
                                false,
                                move |st: &mut WatchmanState| {
                                    st.delete_dna_entry_action(
                                        "dna_interests_holdings",
                                        hid_del.clone(),
                                    );
                                },
                            )),
                    ),
            );
        }
        holdings_col = holdings_col.child(glass_card(t, list));
    }

    let mut learn_col = col().w_full().gap(10.0).child(
        row()
            .w_full()
            .center_y()
            .gap(8.0)
            .child(el().w(170.0).child(glass_input(
                t,
                kit,
                "dna-learn-domain",
                &s.dna.learning_domain,
                "Topic (e.g. Rust Async)",
                None,
                |st: &mut WatchmanState| &mut st.dna.learning_domain,
            )))
            .child(el().grow(1.0).min_w(0.0).child(glass_input(
                t,
                kit,
                "dna-learn-goal",
                &s.dna.learning_goal,
                "Goal (e.g. Master Pin & Futures)",
                None,
                |st: &mut WatchmanState| &mut st.dna.learning_goal,
            )))
            .child(segmented_tray(
                t,
                vec![
                    segment_button(
                        t,
                        "dna-lvl-beg",
                        "Beginner",
                        s.dna.learning_level == "beginner",
                        |st: &mut WatchmanState, _| st.dna.learning_level = "beginner".into(),
                    ),
                    segment_button(
                        t,
                        "dna-lvl-int",
                        "Intermediate",
                        s.dna.learning_level == "intermediate",
                        |st: &mut WatchmanState, _| st.dna.learning_level = "intermediate".into(),
                    ),
                    segment_button(
                        t,
                        "dna-lvl-adv",
                        "Advanced",
                        s.dna.learning_level == "advanced",
                        |st: &mut WatchmanState, _| st.dna.learning_level = "advanced".into(),
                    ),
                ],
            ))
            .child(button(
                t,
                "dna-learn-add-btn",
                "Add",
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::PLUS),
                None,
                Some("Add learning topic to dna.redb"),
                |st: &mut WatchmanState| st.add_dna_learning_action(),
            )),
    );

    if learning.is_empty() {
        learn_col = learn_col.child(
            text("No learning tracks yet. Add a topic above for Teacher / Guide mode.")
                .font(typo::small())
                .color(t.content_faint),
        );
    } else {
        let mut list = col().w_full();
        for (idx, topic) in learning.iter().enumerate() {
            if idx > 0 {
                list = list.child(glass_divider(t));
            }
            let tid_del = topic.topic_id.clone();
            list = list.child(
                row()
                    .key(format!("dna-learn-{}", topic.topic_id))
                    .w_full()
                    .px(12.0)
                    .py(8.0)
                    .center_y()
                    .justify_between()
                    .gap(8.0)
                    .child(
                        col()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(2.0)
                            .child(
                                row()
                                    .center_y()
                                    .gap(6.0)
                                    .child(
                                        text(topic.domain.clone())
                                            .font(typo::body_medium())
                                            .color(t.content),
                                    )
                                    .child(badge(t, topic.level.clone(), t.accent)),
                            )
                            .children((!topic.goal.is_empty()).then(|| {
                                text(topic.goal.clone())
                                    .font(typo::small())
                                    .color(t.content_secondary)
                                    .wrap()
                            })),
                    )
                    .child(icon_button(
                        t,
                        format!("dna-ldel-{}", topic.topic_id),
                        &ic::TRASH2,
                        "Delete learning topic",
                        24.0,
                        false,
                        false,
                        move |st: &mut WatchmanState| {
                            st.delete_dna_entry_action("dna_learning_map", tid_del.clone());
                        },
                    )),
            );
        }
        learn_col = learn_col.child(glass_card(t, list));
    }

    col()
        .key("dna-user-panel-watchlist")
        .w_full()
        .gap(16.0)
        .child(form_surface(
            t,
            Some(&format!("Holdings & Watchlist ({})", holdings.len())),
            holdings_col,
        ))
        .child(form_surface(
            t,
            Some(&format!("Learning Map ({})", learning.len())),
            learn_col,
        ))
}
