//! Agents › Sandboxes & Codex tab: pooled isolated Git worktree sandboxes (`sandbox_pool.rs`)
//! + local `~/.codex/sessions` JSONL inspector (`live_codex.rs`).

#![forbid(unsafe_code)]

use rune::{El, col, row, text};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_card, settings_group, settings_row,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::WatchmanState;

pub fn view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let header_bar = glass_card(
        t,
        row()
            .w_full()
            .padding(12.0)
            .center_y()
            .justify_between()
            .child(
                col()
                    .gap(2.0)
                    .child(text("Isolated Git Worktree Sandbox Pool").font(typo::label()).color(t.content))
                    .child(
                        text(format!("{} active/cached sandbox slots (max 8)", s.ac.sandboxes.len()))
                            .font(typo::small())
                            .color(t.content_muted),
                    ),
            )
            .child(button(
                t,
                "sandbox-prune-btn",
                "Prune Idle",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                Some(&ic::TRASH2),
                None,
                None,
                |st: &mut WatchmanState| st.prune_idle_sandboxes_action(),
            )),
    );

    let sandboxes_el = if s.ac.sandboxes.is_empty() {
        glass_card(
            t,
            col().w_full().padding(14.0).child(
                text("No pooled worktree sandboxes allocated yet.")
                    .font(typo::small())
                    .color(t.content_muted),
            ),
        )
    } else {
        settings_group(
            t,
            Some("Sandbox Slots"),
            s.ac.sandboxes
                .iter()
                .map(|slot| {
                    let sid = slot.id.clone();
                    let sub = format!("{} · {}", slot.branch, slot.worktree_path);
                    settings_row(
                        t,
                        slot.id.clone(),
                        Some(sub.as_str()),
                        row()
                            .center_y()
                            .gap(6.0)
                            .child(badge(
                                t,
                                if slot.busy { "busy" } else { "idle" },
                                if slot.busy { t.accent } else { t.sage },
                            ))
                            .children(slot.busy.then(|| {
                                button(
                                    t,
                                    format!("sandbox-rel-{}", slot.id),
                                    "Release",
                                    ButtonKind::Secondary,
                                    ButtonSize::Xs,
                                    None,
                                    None,
                                    None,
                                    move |st: &mut WatchmanState| {
                                        st.release_sandbox_action(sid.clone());
                                    },
                                )
                            })),
                    )
                })
                .collect(),
        )
    };

    let codex_el = if s.ac.codex_sessions.is_empty() {
        glass_card(
            t,
            col().w_full().padding(14.0).child(
                text("No local Codex CLI JSONL sessions discovered in ~/.codex/sessions.")
                    .font(typo::small())
                    .color(t.content_muted),
            ),
        )
    } else {
        settings_group(
            t,
            Some("Local Codex Sessions (~/.codex/sessions)"),
            s.ac.codex_sessions
                .iter()
                .map(|c| {
                    settings_row(
                        t,
                        c.id.clone(),
                        Some(c.path.as_str()),
                        badge(t, format!("{} KB", (c.byte_len / 1024).max(1)), t.content_secondary),
                    )
                })
                .collect(),
        )
    };

    col()
        .key("agents-sandboxes")
        .w_full()
        .gap(14.0)
        .child(header_bar)
        .child(sandboxes_el)
        .child(codex_el)
}
