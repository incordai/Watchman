//! 1:1 `BackgroundJobsPanel.tsx`:
//! Install-wide background title job (`GET/POST /memory/settings/jobs`, `POST /jobs/run`):
//! - Header with On/Off switch (`Active` / `Active · failing` / `Inactive`), `Save`, `Reset`, `Cancel`
//! - **Model**: resolved engine model / `runs_on` summary + link to `Settings › Agents`
//! - **Runs**: `Run now` button (blocked when off or unsaved), `Last title written`, `Sessions` (`titled` · `waiting`)
//! - **Pace**: `Titles per cycle` (`max_calls`), `Interval (seconds)` (`interval_secs`),
//!   `Model calls per hour` (`max_calls_per_hour`), and pinned `env_locks` notice.

#![forbid(unsafe_code)]

use rune::{El, ScrollSpec, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::jobs_is_on;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, button, glass_divider, glass_icon, glass_input, settings_group,
    settings_row, toggle_switch,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::WatchmanState;

fn format_epoch_ms_human(ms: u64) -> String {
    let secs = (ms / 1000) as i64;
    let days = secs.div_euclid(86_400);
    let sod = secs.rem_euclid(86_400);
    let hour = sod / 3_600;
    let min = (sod % 3_600) / 60;
    // Howard Hinnant civil_from_days (exact Gregorian UTC)
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };

    let stamp = format!("{year:04}-{m:02}-{d:02} {hour:02}:{min:02} UTC");
    let now_secs = (watchman_engine::current_unix_ms() / 1000) as i64;
    let diff = now_secs.saturating_sub(secs);
    if diff < 0 {
        stamp
    } else if diff < 60 {
        format!("{stamp} (just now)")
    } else if diff < 3_600 {
        format!("{stamp} ({}m ago)", diff / 60)
    } else if diff < 86_400 {
        format!("{stamp} ({}h ago)", diff / 3_600)
    } else if diff < 86_400 * 14 {
        format!("{stamp} ({}d ago)", diff / 86_400)
    } else {
        stamp
    }
}

/// Renders the install-wide Background Jobs panel (header toggle, model, runs, and pace settings).
/// Topic: automations ui
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let d = &s.auto.jobs_draft;
    let st = &s.auto.jobs_state;
    let on = jobs_is_on(&d.settings);
    let failing = st
        .status
        .as_ref()
        .map(|js| js.state == "failing")
        .unwrap_or(false);

    // Wrap Background Jobs header rows with `min_w(0.0)` so Save/Reset and subtitle never clip.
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
                .child(
                    text("Background jobs")
                        .font(typo::page_title())
                        .color(t.content),
                )
                .child(
                    row()
                        .min_w(0.0)
                        .flex_wrap()
                        .center_y()
                        .gap(6.0)
                        .children(s.auto.save_note.as_ref().map(|m| {
                            text(m.clone()).font(typo::small()).color(t.sage)
                        }))
                        .children(d.dirty.then(|| {
                            button(
                                t,
                                "jobs-reset-btn",
                                "Reset",
                                ButtonKind::Secondary,
                                ButtonSize::Sm,
                                Some(&ic::ROTATE_CCW),
                                None,
                                None,
                                |st: &mut WatchmanState| st.load_jobs_draft(),
                            )
                        }))
                        .child(button(
                            t,
                            "jobs-save-btn",
                            if s.auto.saving { "Saving…" } else { "Save" },
                            ButtonKind::Primary,
                            ButtonSize::Sm,
                            Some(&ic::CHECK),
                            None,
                            None,
                            |st: &mut WatchmanState| st.save_jobs_draft_action(),
                        )),
                ),
        )
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .center_y()
                .gap(8.0)
                .child(toggle_switch(
                    t,
                    "jobs-enabled-sw",
                    "Background title job",
                    on,
                    |st: &mut WatchmanState| {
                        let cur_on = jobs_is_on(&st.auto.jobs_draft.settings);
                        st.toggle_jobs_card_action(!cur_on);
                    },
                ))
                .child(
                    text(if on {
                        if failing { "Active · failing" } else { "Active" }
                    } else {
                        "Inactive"
                    })
                    .font(typo::small())
                    .color(if failing {
                        t.danger
                    } else if on {
                        t.sage
                    } else {
                        t.content_muted
                    }),
                )
                .child(el().w(1.0).h(12.0).fill(t.stroke))
                // Shrink subtitle text inside the horizontal row so it truncates cleanly instead of overflowing.
                .child(
                    text("Between sessions, the model below gives each session a title in place of its first words.")
                        .font(typo::small())
                        .color(t.content_muted)
                        .grow(1.0)
                        .shrink()
                        .min_w(0.0)
                        .truncate(),
                ),
        );

    // 1. Model section (`JobModelSummary job="titles"` — shared card with per-provider logos + ActiveCliNote)
    let model_sec = super::job_model_summary_card(s, t, "titles", "Session titling model", None);

    // 2. Runs section (`JobsStatusRows` + `Run now`)
    let run_hint = if let Some(ref note) = d.run_note {
        note.as_str()
    } else if !on {
        "Switch the job on first."
    } else if d.dirty {
        "Save first: a run uses the saved model."
    } else {
        "Instead of waiting for the interval."
    };
    let can_run = on && !d.dirty && !d.running;
    let run_btn = if can_run {
        button(
            t,
            "jobs-run-now-btn",
            "Run now",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            Some(&ic::PLAY),
            None,
            None,
            |st: &mut WatchmanState| st.run_jobs_now_action(),
        )
    } else {
        row()
            .key("jobs-run-now-btn")
            .role("button")
            .label(if d.running { "Running…" } else { "Run now" })
            .help(run_hint)
            .h(28.0)
            .px(10.0)
            .center_y()
            .gap(6.0)
            .radius(dim::RADIUS_CHIP)
            .fill(t.content.alpha(0.03))
            .border(t.hair, t.stroke)
            .opacity(0.45)
            .child(glass_icon(
                t,
                if d.running {
                    &ic::LOADER_CIRCLE
                } else {
                    &ic::PLAY
                },
                13.0,
                t.content_faint,
            ))
            .child(
                text(if d.running { "Running…" } else { "Run now" })
                    .font(typo::small())
                    .color(t.content_faint),
            )
    };
    let mut run_rows = vec![settings_row(t, "Run now", Some(run_hint), run_btn)];

    if let Some(ref status) = st.status {
        let last_ok = match status.last_ok_ms {
            Some(ms) if ms > 0 => format_epoch_ms_human(ms as u64),
            _ => "never".into(),
        };
        run_rows.push(settings_row(
            t,
            "Last title written",
            (status.state == "never").then_some("It has not run yet."),
            text(last_ok).font(typo::small()).color(t.content_secondary),
        ));
        if status.titled_total.is_some() || status.pending.is_some() {
            let mut parts = Vec::new();
            if let Some(tot) = status.titled_total {
                parts.push(format!("{tot} titled"));
            }
            if let Some(pend) = status.pending {
                parts.push(format!("{pend} waiting"));
            }
            run_rows.push(settings_row(
                t,
                "Sessions",
                None,
                text(parts.join(" · "))
                    .font(typo::small())
                    .color(t.content_secondary),
            ));
        }
    }
    let runs_sec = settings_group(t, Some("Runs"), run_rows);

    // 3. Pace section (`JobsPaceSection`)
    let mut pace_rows = vec![
        settings_row(
            t,
            "Titles per cycle",
            Some("Model calls per cycle for titling (1–1000)."),
            el().w(96.0).child(glass_input(
                t,
                kit,
                "jobs-max-calls-in",
                &d.max_calls_in,
                "5",
                None,
                |st: &mut WatchmanState| {
                    st.auto.jobs_draft.dirty = true;
                    &mut st.auto.jobs_draft.max_calls_in
                },
            )),
        ),
        settings_row(
            t,
            "Interval (seconds)",
            Some("0 = every cycle of the engine's background loop (0–86400)."),
            el().w(96.0).child(glass_input(
                t,
                kit,
                "jobs-interval-in",
                &d.interval_in,
                "0",
                None,
                |st: &mut WatchmanState| {
                    st.auto.jobs_draft.dirty = true;
                    &mut st.auto.jobs_draft.interval_in
                },
            )),
        ),
    ];

    if d.settings.max_calls_per_hour.is_some() || !d.max_per_hour_in.text.is_empty() {
        pace_rows.push(settings_row(
            t,
            "Model calls per hour",
            Some("At most this many in any hour, however short the interval (1–600)."),
            el().w(96.0).child(glass_input(
                t,
                kit,
                "jobs-max-hour-in",
                &d.max_per_hour_in,
                "60",
                None,
                |st: &mut WatchmanState| {
                    st.auto.jobs_draft.dirty = true;
                    &mut st.auto.jobs_draft.max_per_hour_in
                },
            )),
        ));
    }
    let pace_sec = settings_group(t, Some("Pace"), pace_rows);

    let locked_fields: Vec<String> = st
        .locks
        .iter()
        .filter(|(_, locked)| **locked)
        .map(|(k, _)| k.clone())
        .collect();

    // Constrain Background Jobs editor and scroll container horizontally.
    col()
        .key("jobs-editor")
        .grow(1.0)
        .min_w(0.0)
        .h_full()
        .clip_x()
        .child(header)
        .child(glass_divider(t))
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .min_h(0.0)
                .w_full()
                .clip_x()
                .scroll(ScrollSpec::default())
                .padding(24.0)
                .gap(16.0)
                .child(model_sec)
                .child(runs_sec)
                .child(pace_sec)
                .children((!locked_fields.is_empty()).then(|| {
                    text(format!(
                        "Pinned by an environment variable, so not editable here: {}.",
                        locked_fields.join(", ")
                    ))
                    .font(typo::small())
                    .color(t.content_faint)
                })),
        )
}

#[cfg(test)]
mod jobs_view_tests {
    use crate::state::{BuiltinSelection, Page, WatchmanState};
    use rune::{Env, Runtime};

    /// Verifies Background Jobs panel wraps its header actions and stays inside viewport bounds.
    /// Topic: tests
    #[test]
    fn jobs_view_renders_within_narrow_viewport_bounds() {
        // Select Background Jobs in Automations and render at a compact 960px width.
        let mut st = WatchmanState {
            page: Page::Automations,
            ..WatchmanState::default()
        };
        st.auto.selection = Some(BuiltinSelection::Jobs);
        let mut rt = Runtime::new(st, crate::shell::view, (960.0, 720.0), Env::new(true, 1.0));
        rt.frame(0.0);
        assert!(rt.find("jobs-editor").is_some());
        assert!(rt.find("jobs-enabled-sw").is_some());
        let (save_x, _) = rt.find("jobs-save-btn").expect("jobs-save-btn");
        assert!(save_x <= 960.0, "Save button must stay inside viewport width");
    }
}
