//! Agents › Live & Orchestrator tab: embeds live running agents + Orchestrator runs with
//! Pause/Resume/Wake/Stop controls + Proposals Approve/Reject cards.

#![forbid(unsafe_code)]

use rune::{El, col, row, text};
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_card, settings_group, settings_row,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::WatchmanState;

pub fn view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let base = crate::pages::settings_http::agents_orch_view(s, t);

    let proposal_cards = if s.host.orch_proposals.is_empty() {
        glass_card(
            t,
            col().w_full().padding(14.0).child(
                text("No pending Orchestrator proposals awaiting owner sign-off.")
                    .font(typo::small())
                    .color(t.content_muted),
            ),
        )
    } else {
        settings_group(
            t,
            Some("Orchestrator Proposals (Approve / Reject)"),
            s.host
                .orch_proposals
                .iter()
                .map(|p| {
                    let id_ok = p.id.clone();
                    let id_no = p.id.clone();
                    settings_row(
                        t,
                        p.title.clone(),
                        (!p.summary.is_empty()).then_some(p.summary.as_str()),
                        row()
                            .gap(6.0)
                            .child(badge(t, p.status.clone(), t.accent))
                            .child(button(
                                t,
                                format!("orch-prop-ok-{}", p.id),
                                "Approve",
                                ButtonKind::Primary,
                                ButtonSize::Xs,
                                None,
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.respond_orch_proposal_action(id_ok.clone(), "approve");
                                },
                            ))
                            .child(button(
                                t,
                                format!("orch-prop-no-{}", p.id),
                                "Reject",
                                ButtonKind::Danger,
                                ButtonSize::Xs,
                                None,
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.respond_orch_proposal_action(id_no.clone(), "reject");
                                },
                            )),
                    )
                })
                .collect(),
        )
    };

    let wake_rows = (!s.host.orch_runs.is_empty()).then(|| {
        settings_group(
            t,
            Some("Run Wake Triggers"),
            s.host
                .orch_runs
                .iter()
                .map(|r| {
                    let rid = r.id.clone();
                    settings_row(
                        t,
                        r.id.clone(),
                        Some(r.status.as_str()),
                        button(
                            t,
                            format!("orch-wake-{}", r.id),
                            "Wake Run",
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            None,
                            None,
                            None,
                            move |st: &mut WatchmanState| st.wake_orch_run_action(rid.clone()),
                        ),
                    )
                })
                .collect(),
        )
    });

    col()
        .key("agents-live-orch")
        .w_full()
        .gap(14.0)
        .child(base)
        .child(proposal_cards)
        .children(wake_rows)
}
