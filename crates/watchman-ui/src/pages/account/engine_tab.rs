//! Settings › Account › Engine tab: Local `inmem` status, check/start/log folder,
//! and Embedding Model (`Local model` vs `Manthan Embeddings API`) + background backfill pace.

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::{MAX_EMBED_PACE, inmem_base_url};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_card, glass_divider, glass_input, info_tooltip,
    status_dot,
};
use watchman_theme::{WatchmanTheme, typo};

use super::sync_tab::mode_option;
use crate::state::WatchmanState;

pub(super) fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let snap = &s.account.snapshot;
    let online = snap.engine_online || s.engine.inmem.online;
    let ver = if snap.engine_online {
        snap.engine_version.as_str()
    } else if s.engine.inmem.online {
        s.engine.inmem.version.as_str()
    } else {
        "offline"
    };

    // ── Card 1: Memory Engine ──
    let repairing = s.account.busy.as_deref() == Some("engine-repair");
    let mut actions = row().center_y().gap(6.0);
    if !online {
        actions = actions.child(button(
            t,
            "acc-eng-start",
            "Start engine",
            ButtonKind::Primary,
            ButtonSize::Sm,
            None,
            None,
            None,
            |s: &mut WatchmanState| s.start_inmem_engine(),
        ));
    }
    actions = actions
        .child(button(
            t,
            "acc-eng-repair",
            if repairing { "Working…" } else { "Repair" },
            ButtonKind::Secondary,
            ButtonSize::Sm,
            None,
            None,
            Some("Restart and verify the local Incord memory engine"),
            |s: &mut WatchmanState| s.account_repair_engine(),
        ))
        .child(button(
            t,
            "acc-eng-check",
            if s.account.loading {
                "Checking…"
            } else {
                "Check again"
            },
            ButtonKind::Secondary,
            ButtonSize::Sm,
            Some(&ic::REFRESH),
            None,
            None,
            |s: &mut WatchmanState| {
                s.refresh_account();
                s.refresh_engines();
            },
        ));

    let mut eng_rows = col().w_full().child(
        row()
            .w_full()
            .px(14.0)
            .py(12.0)
            .center_y()
            .justify_between()
            .gap(12.0)
            .child(
                col()
                    .grow(1.0)
                    .min_w(0.0)
                    .gap(2.0)
                    .child(
                        row()
                            .center_y()
                            .gap(7.0)
                            .child(status_dot(if online { t.sage } else { t.danger }, 7.0, None))
                            .child(
                                text(if online { "Connected" } else { "Unreachable" })
                                    .font(typo::label())
                                    .color(t.content),
                            )
                            .child(badge(t, format!("v{ver}"), if online { t.sage } else { t.content_faint })),
                    )
                    .child(
                        text(format!("{} · local Incord memory engine", inmem_base_url()))
                            .font(typo::mono())
                            .color(t.content_faint),
                    ),
            )
            .child(actions),
    );

    if let Some(log_dir) = snap.log_dir.clone() {
        eng_rows = eng_rows.child(glass_divider(t)).child(
            row()
                .w_full()
                .px(14.0)
                .py(10.0)
                .center_y()
                .justify_between()
                .gap(10.0)
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(1.0)
                        .child(text("Engine data & logs").font(typo::small()).color(t.content_secondary))
                        .child(text(log_dir.clone()).font(typo::mono()).color(t.content_faint).truncate()),
                )
                .child(button(
                    t,
                    "acc-open-log-dir",
                    "Open folder",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::FOLDER),
                    None,
                    None,
                    move |s: &mut WatchmanState| {
                        if let Err(err) = watchman_engine::open_folder_in_explorer(&log_dir) {
                            s.push_notice(
                                watchman_kit::NoticeKind::Error,
                                "Could not open engine folder",
                                Some(err),
                                Some("account"),
                            );
                        }
                    },
                )),
        );
    }

    let engine_card = col()
        .w_full()
        .gap(8.0)
        .child(
            row()
                .center_y()
                .gap(6.0)
                .child(
                    text("MEMORY ENGINE")
                        .font(typo::section_title())
                        .color(t.content_faint),
                )
                .child(info_tooltip(
                    t,
                    "The local Incord engine (inmem) that Watchman reads and writes.",
                )),
        )
        .child(glass_card(t, eng_rows));

    // ── Card 2: Embedding Model & Background Pace ──
    let embed_body = if let Some(emb) = snap.embed_settings.as_ref() {
        let locked = emb.mode_locked || s.account.busy.is_some();
        let mode_row = row()
            .w_full()
            .px(14.0)
            .py(12.0)
            .gap(10.0)
            .child(mode_option(
                t,
                "acc-embed-local",
                "Local model",
                if emb.local_available {
                    "On this machine · free · private"
                } else {
                    "No local embedder loaded — ingest stores raw text"
                },
                emb.mode == "local",
                locked,
                |s: &mut WatchmanState| s.account_set_embed_mode("local"),
            ))
            .child(mode_option(
                t,
                "acc-embed-api",
                "Manthan Embeddings API",
                if emb.api_available {
                    "Free with your Incord sign-in · automatic local fallback if offline"
                } else {
                    "Sign in to your Incord account to auto-enable free Manthan embeddings"
                },
                emb.mode == "api",
                locked,
                |s: &mut WatchmanState| s.account_set_embed_mode("api"),
            ));

        let mut c = col().w_full().child(mode_row);
        if emb.pace.is_some() {
            c = c.child(glass_divider(t)).child(
                row()
                    .w_full()
                    .px(14.0)
                    .py(11.0)
                    .center_y()
                    .justify_between()
                    .gap(12.0)
                    .child(
                        col()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(2.0)
                            .child(
                                text("Background embedding pace")
                                    .font(typo::label())
                                    .color(t.content),
                            )
                            .child(
                                text(format!(
                                    "Backlog rows embedded per minute (0 = unlimited, max {MAX_EMBED_PACE}). Search never waits on it."
                                ))
                                .font(typo::small())
                                .color(t.content_faint)
                                .wrap(),
                            ),
                    )
                    .child(
                        row()
                            .center_y()
                            .gap(6.0)
                            .child(el().w(90.0).child(glass_input(
                                t,
                                kit,
                                "acc-embed-pace-input",
                                &s.account.embed_pace_input,
                                "60",
                                None,
                                |s: &mut WatchmanState| &mut s.account.embed_pace_input,
                            )))
                            .child(text("rows / min").font(typo::small()).color(t.content_faint))
                            .child(button(
                                t,
                                "acc-embed-pace-save",
                                "Save",
                                ButtonKind::Secondary,
                                ButtonSize::Sm,
                                None,
                                None,
                                None,
                                |s: &mut WatchmanState| s.account_save_embed_pace(),
                            )),
                    ),
            );
        }
        c
    } else {
        col().w_full().padding(14.0).child(
            text(if s.account.loading {
                "Reading embedding settings…"
            } else {
                "Connect local inmem :9180 to inspect and configure embedding mode & pace."
            })
            .font(typo::small())
            .color(t.content_faint),
        )
    };

    let embed_card = col()
        .w_full()
        .gap(8.0)
        .child(
            row()
                .center_y()
                .gap(6.0)
                .child(
                    text("EMBEDDING MODEL")
                        .font(typo::section_title())
                        .color(t.content_faint),
                )
                .child(info_tooltip(
                    t,
                    "Which model turns your memories into search vectors. Applies immediately with no restart.",
                )),
        )
        .child(glass_card(t, embed_body));

    col()
        .key("acc-tab-engine-body")
        .w_full()
        .gap(16.0)
        .child(engine_card)
        .child(embed_card)
}
