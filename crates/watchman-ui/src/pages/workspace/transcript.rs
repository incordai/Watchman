//! Session transcript turns (`UserMessageBlock`, collapsible `ActivityPhase`, `ActivityStep`,
//! markdown responses, and `SessionReview` modified-files strip).

#![forbid(unsafe_code)]

use rune::{El, Icon, SurfaceFit, col, el, row, text};
use rune_kit::{Kit, Markdown};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, diff_stat, glass_box, glass_divider, glass_icon,
    icon_button, neu_inset, neu_outset, neu_raised, neu_thinking_dots_inline, status_dot,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use super::diff_row;
use crate::state::{
    ActivityKind, ActivityPhase, ActivityStep, LiveOverlayTab, ProvidersTab, SessionRecord,
    SessionTurn, SettingsSection, WatchmanState,
};

/// Splits a handoff divider label around its center separator (`·`) so the UI can render a
/// centered memory icon between the left status phrase and right continuation hint.
/// Topic: transcript divider
fn split_handoff_divider_label(label: &str) -> (&str, Option<&str>) {
    if let Some((left, right)) = label.split_once(" · ") {
        let l = left.trim();
        let r = right.trim();
        if !l.is_empty() && !r.is_empty() {
            return (l, Some(r));
        }
    }
    if let Some((left, right)) = label.split_once('·') {
        let l = left.trim();
        let r = right.trim();
        if !l.is_empty() && !r.is_empty() {
            return (l, Some(r));
        }
    }
    (label.trim(), None)
}

/// 1. Right-aligned frosted `UserMessageBlock` (`.radius(12.0).clip_rounded(12.0)`)
/// 2. Collapsible `WorkFoldLine` -> vertical connector rail `ActivityPhaseGroup` -> `PhaseStep`
/// 3. Borderless `Markdown` assistant reply directly on the translucent glass canvas
/// 4. Icon-only Turn Action Footer with hover tooltips
///
/// Topic: transcript rendering
pub(super) fn turn_view(
    s: &WatchmanState,
    sess_idx: usize,
    turn_idx: usize,
    turn: &SessionTurn,
    t: &WatchmanTheme,
    kit: &Kit,
) -> El {
    // Render handoff/compact/clear boundaries as a centered terminal divider line with a
    // centered memory icon badge replacing the plain middle dot.
    if turn.agent == "divider" {
        let label = if turn.work_summary.trim().is_empty() {
            "Session handoff · continuing from fresh memory packet".to_string()
        } else {
            turn.work_summary.clone()
        };
        let (left_text, right_text) = split_handoff_divider_label(&label);
        let center_icon = el()
            .size(22.0, 22.0)
            .shrink_by(0.0)
            .radius(11.0)
            .fill(t.accent.alpha(0.12))
            .border(t.hair, t.accent.alpha(0.28))
            .center()
            .help("Incord memory handoff boundary")
            .child(glass_icon(t, &ic::BRAIN, 12.5, t.accent));
        let mut divider = row()
            .key(format!("turn-divider-{}", turn.id))
            .w_full()
            .center_y()
            .gap(8.0)
            .py(6.0)
            .child(el().grow(1.0).h(1.0).fill(t.stroke));
        if let Some(right) = right_text {
            divider = divider
                .child(
                    text(left_text)
                        .font(typo::badge())
                        .color(t.content_muted)
                        .selectable(true),
                )
                .child(center_icon)
                .child(
                    text(right)
                        .font(typo::badge())
                        .color(t.content_muted)
                        .selectable(true),
                );
        } else {
            divider = divider.child(center_icon).child(
                text(left_text)
                    .font(typo::badge())
                    .color(t.content_muted)
                    .selectable(true),
            );
        }
        return divider.child(el().grow(1.0).h(1.0).fill(t.stroke));
    }
    let att_row = (!turn.attachments.is_empty()).then(|| {
        let mut grid = col()
            .key(format!("turn-atts-{}", turn.id))
            .w_full()
            .gap(8.0);
        for (ri, chunk) in turn.attachments.chunks(3).enumerate() {
            let mut r = row()
                .key(format!("turn-atts-r-{}-{ri}", turn.id))
                .w_full()
                .gap(8.0);
            for att in chunk {
                let att_preview = att.clone();
                let preview = if let Some(img) = s.proj.media_images.get(&att.path) {
                    el().size(132.0, 88.0)
                        .shrink_by(0.0)
                        .radius(8.0)
                        .clip_rounded(8.0)
                        .border(t.hair, t.stroke)
                        .help("Click to view full image")
                        .on_press(move |st: &mut WatchmanState, _: &mut rune::Tx| {
                            st.ensure_media_image(&att_preview.path);
                            st.preview_image = Some(att_preview.clone());
                        })
                        .pixels_fit(img.pixels(), SurfaceFit::Fill)
                } else {
                    el().size(132.0, 88.0)
                        .shrink_by(0.0)
                        .center()
                        .radius(8.0)
                        .fill(t.content.alpha(0.06))
                        .border(t.hair, t.stroke)
                        .help("Click to view full image")
                        .on_press(move |st: &mut WatchmanState, _: &mut rune::Tx| {
                            st.ensure_media_image(&att_preview.path);
                            st.preview_image = Some(att_preview.clone());
                        })
                        .child(glass_icon(t, &ic::IMAGE, 20.0, t.accent))
                };
                r = r.child(
                    col()
                        .key(format!("turn-att-{}", att.id))
                        .shrink_by(0.0)
                        .gap(3.0)
                        .child(preview)
                        .child(
                            text(att.label.clone())
                                .font(typo::badge())
                                .color(t.content_muted)
                                .max_w(132.0)
                                .truncate(),
                        ),
                );
            }
            grid = grid.child(r);
        }
        grid
    });

    let user_ts = (!turn.timestamp.trim().is_empty() && turn.timestamp != "now")
        .then(|| turn.timestamp.clone());
    // Render user prompts with `wrap_anywhere(true)` so long unbroken GitHub/CI URLs wrap cleanly
    // inside the bubble instead of clipping past the right border, and stay clickable in-app.
    let user_prompt_el = Markdown::new(&turn.user_prompt)
        .selectable(true)
        .wrap_anywhere(true)
        .on_link(|st: &mut WatchmanState, url| {
            st.open_link_in_watchman_browser(url.to_string());
        })
        .build(kit)
        .key(format!("turn-user-md-{}", turn.id));
    let user_bubble = row()
        .key(format!("turn-user-{}", turn.id))
        .w_full()
        .min_w(0.0)
        .justify_end()
        .pl(56.0)
        .child(neu_raised(
            col()
                .max_w(576.0)
                .min_w(0.0)
                .shrink()
                .px(14.0)
                .py(10.0)
                .gap(6.0)
                .children(att_row)
                .child(user_prompt_el)
                // Show real date & time on every user message bubble inside the coding session.
                .children(user_ts.map(|ts| {
                    row()
                        .w_full()
                        .justify_end()
                        .child(text(ts).font(typo::badge()).color(t.content_faint))
                })),
            t,
            12.0,
        ));

    let mut turn_col = col()
        .key(format!("turn-{}", turn.id))
        .w_full()
        .gap(10.0)
        .child(user_bubble);

    // Exact 1:1 `AgentTranscript.tsx`: ONE clean borderless inline `WorkFoldLine` for both
    // pending and settled turns (no heavy floating background thinking card box in the chat!).
    if turn.pending || !turn.work_summary.is_empty() || !turn.phases.is_empty() {
        let fold_icon = if turn.work_open {
            &ic::CHEVRON_DOWN
        } else if !turn.agent.is_empty() {
            ic::resolve_provider(&turn.agent)
        } else {
            &ic::CHEVRON_RIGHT
        };
        let summary_label = if !turn.work_summary.trim().is_empty() {
            turn.work_summary.clone()
        } else if turn.pending {
            "Working…".into()
        } else {
            "Worked".into()
        };
        // Only show the expand chevron and phase list when non-thinking tool steps exist.
        let has_visible_steps = turn.phases.iter().any(|p| {
            p.steps
                .iter()
                .any(|st| !is_hidden_thinking_step(st))
        });
        let fold_line = row()
            .key(format!("work-fold-{}", turn.id))
            .role("button")
            .label(if turn.work_open {
                "Hide the work"
            } else {
                "Show the work"
            })
            .help(if turn.work_open {
                "Collapse AI activity steps"
            } else {
                "Expand AI activity steps"
            })
            .w_full()
            .py(4.0)
            .gap(8.0)
            .center_y()
            .radius(dim::RADIUS_CHIP)
            .clip_rounded(dim::RADIUS_CHIP)
            .hover(t.selection_subtle)
            .on_press(move |s: &mut WatchmanState| {
                if let Some(sess) = s.sessions.get_mut(sess_idx)
                    && let Some(tr) = sess.turns.get_mut(turn_idx)
                {
                    tr.work_open = !tr.work_open;
                }
            })
            .child(glass_icon(t, fold_icon, 13.5, t.content_muted))
            .child(
                text(summary_label)
                    .font(typo::label())
                    .color(if turn.pending {
                        t.content_secondary
                    } else {
                        t.content_muted
                    })
                    .truncate(),
            )
            .children(turn.pending.then(|| {
                neu_thinking_dots_inline(t, s.thinking_anim_secs, t.content, 8.0)
            }))
            .children((!turn.work_open && has_visible_steps).then(|| {
                glass_icon(t, &ic::CHEVRON_RIGHT, 11.5, t.content_faint)
            }));

        let mut activity_col = col()
            .key(format!("work-area-{}", turn.id))
            .w_full()
            .gap(2.0)
            .child(fold_line);
        // Filter out internal Think/Reasoning phases while preserving them in state for voice narration.
        if turn.work_open && has_visible_steps {
            let mut phases_list = col().w_full().pl(6.0).gap(4.0);
            for (phase_idx, phase) in turn.phases.iter().enumerate() {
                if let Some(pv) =
                    activity_phase_view(sess_idx, turn_idx, phase_idx, phase, t, kit)
                {
                    phases_list = phases_list.child(pv);
                }
            }
            activity_col = activity_col.child(phases_list);
        }
        turn_col = turn_col.child(activity_col);
    }

    // Render 1:1 `TaskListPreview` whenever a turn contains a TodoWrite / checklist snapshot
    let latest_checklist = turn
        .phases
        .iter()
        .flat_map(|p| p.steps.iter())
        .rev()
        .find_map(|st| {
            st.detail_markdown
                .as_deref()
                .and_then(watchman_engine::parse_legacy_task_list_from_text)
        });
    if let Some(items) = latest_checklist {
        let pairs: Vec<(&str, &str)> = items
            .iter()
            .map(|i| (i.text.as_str(), i.status))
            .collect();
        turn_col = turn_col.child(crate::shell::task_board::task_list_preview(
            t,
            format!("turn-tasks-{}", turn.id),
            &pairs,
            None,
        ));
    }

    // SubagentStack stays parked OUTSIDE the collapsible work fold (exact `AgentTranscript.tsx`!)
    // Gate active mascot hopping and pulsing dots on live turn/run state so stopped/failed turns stay still.
    let session_run_active = s
        .sessions
        .get(sess_idx)
        .and_then(|ss| ss.orch_run.as_ref())
        .is_some_and(|r| r.status == "active");
    if !turn.subagents.is_empty() {
        let mut sub_col = col()
            .key(format!("subagent-stack-{}", turn.id))
            .w_full()
            .gap(4.0);
        let live_anim_secs = (turn.pending || session_run_active).then_some(s.thinking_anim_secs);
        for (sub_idx, sub) in turn.subagents.iter().enumerate() {
            sub_col = sub_col.child(subagent_row_view(
                live_anim_secs,
                sess_idx,
                turn_idx,
                sub_idx,
                sub,
                t,
                kit,
            ));
        }
        turn_col = turn_col.child(sub_col);
    }

    // Inline compact `ExplainDeck` card when this turn contains an `explain` / `explain_deck`
    // tool step or explainer payload (`ExplainDeck.tsx` 1:1 port)
    if let Some(payload) = extract_explain_payload(turn) {
        turn_col = turn_col.child(inline_explain_deck_card(s, turn.id, &payload, t));
    }

    let visible_md = watchman_engine::strip_project_create_directives(
        &watchman_engine::without_reply_topic(&turn.assistant_markdown, turn.pending),
    );
    if !visible_md.is_empty() {
        // Render fenced ```mermaid blocks natively in Rune GPU alongside selectable Markdown prose.
        let mut ans_box = col().w_full().px(14.0).py(12.0).gap(8.0);
        for (si, seg) in watchman_kit::split_markdown_and_mermaid(&visible_md)
            .into_iter()
            .enumerate()
        {
            match seg {
                watchman_kit::MdSegment::Markdown(md_chunk) => {
                    let answer = Markdown::new(&md_chunk)
                        .selectable(true)
                        .wrap_anywhere(true)
                        .on_link(|st: &mut WatchmanState, url| {
                            st.open_link_in_watchman_browser(url.to_string());
                        })
                        .build(kit)
                        .key(format!("turn-md-{}-{si}", turn.id));
                    ans_box = ans_box.child(answer);
                }
                watchman_kit::MdSegment::Mermaid(src) => {
                    ans_box = ans_box.child(watchman_kit::mermaid_diagram_card(
                        t,
                        format!("turn-mermaid-{}-{si}", turn.id),
                        &src,
                    ));
                }
            }
        }
        if turn.pending {
            ans_box = ans_box.child(
                row()
                    .key(format!("turn-streaming-{}", turn.id))
                    .center_y()
                    .gap(8.0)
                    .child(neu_thinking_dots_inline(t, s.thinking_anim_secs, t.content, 8.0))
                    .child(
                        text(if turn.work_summary.trim().is_empty() {
                            "Streaming response…".to_string()
                        } else {
                            turn.work_summary.clone()
                        })
                        .font(typo::small())
                        .color(t.content_muted)
                        .truncate(),
                    ),
            );
        }
        turn_col = turn_col.child(neu_outset(ans_box, t, 12.0));
    }

    // Inline `"Sign in in Settings → Providers"` CTA right under auth/sign-in error banners
    // with an explicit Solution line and constrained width so it never clips the frame.
    if is_auth_error_turn(turn) {
        let auth_banner = row()
            .key(format!("turn-auth-cta-{}", turn.id))
            .w_full()
            .min_w(0.0)
            .px(12.0)
            .py(8.0)
            .center_y()
            .justify_between()
            .gap(10.0)
            .radius(dim::RADIUS_CHIP)
            .clip_rounded(dim::RADIUS_CHIP)
            .fill(t.danger.alpha(0.08))
            .border(t.hair, t.danger.alpha(0.32))
            .child(
                row()
                    .grow(1.0)
                    .min_w(0.0)
                    .shrink()
                    .gap(8.0)
                    .child(el().pt(2.0).shrink_by(0.0).child(glass_icon(t, &ic::ALERT_CIRCLE, 14.0, t.danger)))
                    .child(
                        col()
                            .grow(1.0)
                            .min_w(0.0)
                            .shrink()
                            .gap(2.0)
                            .child(
                                text("Provider authentication expired or not signed in.")
                                    .font(typo::small())
                                    .color(t.content)
                                    .selectable(true)
                                    .wrap(),
                            )
                            .child(
                                text("Solution: Automatic fallback checked other accounts. Sign in again in Settings › Providers › Accounts to restore this provider.")
                                    .font(typo::badge())
                                    .color(t.content_muted)
                                    .selectable(true)
                                    .wrap(),
                            ),
                    ),
            )
            .child(
                el().shrink_by(0.0).child(button(
                    t,
                    format!("turn-auth-signin-{}", turn.id),
                    "Sign in in Settings → Providers",
                    ButtonKind::Primary,
                    ButtonSize::Xs,
                    Some(&ic::LOG_IN),
                    None,
                    Some("Open Settings › Providers › Accounts to sign in"),
                    |st: &mut WatchmanState| {
                        st.providers.tab = ProvidersTab::Accounts;
                        st.open_settings(SettingsSection::Providers);
                    },
                )),
            );
        turn_col = turn_col.child(auth_banner);
    }
    if let Some(quota_banner) = super::session_polish::usage_limit_account_banner(s, turn, t) {
        turn_col = turn_col.child(quota_banner);
    }

    let footer = row()
        .key(format!("turn-footer-{}", turn.id))
        .w_full()
        .pt(2.0)
        .center_y()
        .justify_between()
        .child(
            row()
                .center_y()
                .gap(2.0)
                .child(icon_button(
                    t,
                    format!("turn-copy-{}", turn.id),
                    if turn.copied { &ic::CHECK } else { &ic::COPY },
                    if turn.copied { "Copied" } else { "Copy response" },
                    24.0,
                    turn.copied,
                    false,
                    move |s: &mut WatchmanState| {
                        s.copy_session_turn_response(sess_idx, turn_idx);
                    },
                ))
                .child(icon_button(
                    t,
                    format!("turn-note-{}", turn.id),
                    &ic::FILE_TEXT,
                    "Save response to Notes",
                    24.0,
                    false,
                    false,
                    move |s: &mut WatchmanState| {
                        s.save_session_turn_to_notes(sess_idx, turn_idx);
                    },
                ))
                .child(icon_button(
                    t,
                    format!("turn-opinion-{}", turn.id),
                    &ic::SPLIT,
                    "Ask another model for a second opinion",
                    24.0,
                    false,
                    false,
                    move |s: &mut WatchmanState| {
                        s.ask_second_opinion_for_turn(sess_idx, turn_idx);
                    },
                ))
                .child(super::session_polish::turn_quote_and_explain_buttons(
                    sess_idx, turn_idx, turn, t,
                ))
                .children(super::session_polish::turn_celebration_pill(turn, t)),
        )
        .child(
            row()
                .help(turn.metrics_tooltip.clone())
                .px(6.0)
                .py(2.0)
                .radius(dim::RADIUS_CHIP)
                .hover(t.selection_subtle)
                .gap(6.0)
                .center_y()
                .child(
                    text(turn.timestamp.clone())
                        .font(typo::small())
                        .color(t.content_faint),
                )
                // Hide placeholder `"…"`/`".."` duration strings so settled turns never show `now · ..`.
                .children((!turn.duration.is_empty() && turn.duration != "…" && turn.duration != "..").then(|| {
                    row()
                        .gap(6.0)
                        .child(text("·").font(typo::small()).color(t.content_faint))
                        .child(
                            text(turn.duration.clone())
                                .font(typo::small())
                                .color(t.content_faint),
                        )
                })),
        );

    let final_turn = turn_col.child(footer);

    // Highlight turn when selected via right-edge `PromptOutline` scrubber
    if s.phase7.prompt_outline_selected_turn == Some(turn.id) {
        let highlight_header = row()
            .w_full()
            .center_y()
            .justify_between()
            .child(badge(t, format!("Prompt #{}", turn_idx + 1), t.accent))
            .child(button(
                t,
                format!("turn-outline-clear-{}", turn.id),
                "Clear highlight",
                ButtonKind::Ghost,
                ButtonSize::Xs,
                Some(&ic::CLOSE),
                None,
                None,
                |st: &mut WatchmanState| st.phase7.prompt_outline_selected_turn = None,
            ));
        row()
            .key(format!("turn-outline-focus-{}", turn.id))
            .w_full()
            .gap(10.0)
            .padding(10.0)
            .radius(dim::RADIUS_CARD)
            .fill(t.accent.alpha(0.06))
            .border(1.0, t.accent.alpha(0.45))
            .child(el().w(3.0).h_full().radius(1.5).fill(t.accent))
            .child(
                col()
                    .grow(1.0)
                    .min_w(0.0)
                    .gap(8.0)
                    .child(highlight_header)
                    .child(final_turn),
            )
    } else {
        final_turn
    }
}

struct InlineExplainPayload {
    title: String,
    sentences: Vec<String>,
}

const EXPLAIN_MAX_SENTENCES: usize = 12;
const EXPLAIN_MAX_CHARS: usize = 300;

fn cap_explain_text(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.chars().count() <= EXPLAIN_MAX_CHARS {
        return trimmed.to_string();
    }
    let prefix: String = trimmed.chars().take(EXPLAIN_MAX_CHARS - 1).collect();
    format!("{}…", prefix.trim_end())
}

/// Exact 1:1 `explainTool.ts` `isExplainTool` across Claude Code (`mcp__memory__explain`),
/// Codex (`memory:explain`), OpenCode (`memory_explain`), ACP (`memory/explain`, `memory.explain`),
/// and legacy `explain_deck` names — strictly rejecting unrelated MCP servers (`mcp__other__explain`).
fn is_explain_tool_name(raw: &str) -> bool {
    let low = raw.trim().to_ascii_lowercase();
    matches!(
        low.as_str(),
        "explain"
            | "explain_deck"
            | "mcp__memory__explain"
            | "mcp__memory__explain_deck"
            | "mcp_memory_explain"
            | "mcp_memory_explain_deck"
            | "memory:explain"
            | "memory/explain"
            | "memory.explain"
            | "memory_explain"
            | "memory:explain_deck"
            | "memory/explain_deck"
            | "memory.explain_deck"
            | "memory_explain_deck"
    )
}

fn strip_markdown_fence(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```") {
        let after_lang = match rest.find('\n') {
            Some(pos) => &rest[pos + 1..],
            None => rest,
        };
        if let Some(body) = after_lang.strip_suffix("```") {
            return body.trim();
        }
        return after_lang.trim();
    }
    trimmed
}

fn is_incord_call_bridge_name(raw: &str) -> bool {
    let low = raw.trim().to_ascii_lowercase();
    matches!(
        low.as_str(),
        "incord_call"
            | "mcp__memory__incord_call"
            | "mcp_memory_incord_call"
            | "memory:incord_call"
            | "memory/incord_call"
            | "memory.incord_call"
            | "memory_incord_call"
    )
}

fn parse_explain_value(val: &serde_json::Value, fallback_title: &str) -> Option<InlineExplainPayload> {
    let obj = match val {
        serde_json::Value::String(s) => serde_json::from_str::<serde_json::Value>(s).ok()?,
        v if v.is_object() => v.clone(),
        _ => return None,
    };
    let sentences: Vec<String> = match obj.get("sentences") {
        Some(serde_json::Value::Array(arr)) => arr
            .iter()
            .filter_map(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .take(EXPLAIN_MAX_SENTENCES)
            .map(cap_explain_text)
            .collect(),
        Some(serde_json::Value::String(s)) => s
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .take(EXPLAIN_MAX_SENTENCES)
            .map(cap_explain_text)
            .collect(),
        _ => Vec::new(),
    };
    if sentences.is_empty() {
        return None;
    }
    let title = obj
        .get("title")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(cap_explain_text)
        .unwrap_or_else(|| cap_explain_text(fallback_title));
    Some(InlineExplainPayload { title, sentences })
}

/// Exact 1:1 `explainTool.ts` `explainFromTool(name, input)`: unwraps Antigravity's
/// `call_mcp_tool` (`ServerName: "memory"`, `ToolName`, `Arguments`), `incord_call` bridge
/// (`name`, `arguments`), or direct `explain` tool calls.
fn extract_explain_from_step(
    tool_name: &str,
    target: &str,
    detail: Option<&str>,
) -> Option<InlineExplainPayload> {
    let trimmed_name = tool_name.trim();
    let trimmed_target = target.trim();
    let raw = strip_markdown_fence(detail?);
    if raw.is_empty() {
        return None;
    }
    if trimmed_name.eq_ignore_ascii_case("call_mcp_tool")
        || trimmed_target.eq_ignore_ascii_case("call_mcp_tool")
    {
        let val = serde_json::from_str::<serde_json::Value>(raw).ok()?;
        let server = val.get("ServerName").and_then(|v| v.as_str()).unwrap_or("").trim();
        let tn = val.get("ToolName").and_then(|v| v.as_str()).unwrap_or("").trim();
        if server != "memory" || !is_explain_tool_name(tn) {
            return None;
        }
        return parse_explain_value(val.get("Arguments")?, "Interactive Explanation");
    }
    if is_incord_call_bridge_name(trimmed_name) || is_incord_call_bridge_name(trimmed_target) {
        let val = serde_json::from_str::<serde_json::Value>(raw).ok()?;
        let inner_name = val.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
        if !is_explain_tool_name(inner_name) {
            return None;
        }
        return parse_explain_value(val.get("arguments")?, "Interactive Explanation");
    }
    if is_explain_tool_name(trimmed_name) || is_explain_tool_name(trimmed_target) {
        let fallback_title = if !trimmed_target.is_empty() && !is_explain_tool_name(trimmed_target) {
            trimmed_target
        } else {
            "Interactive Explanation"
        };
        let val = serde_json::from_str::<serde_json::Value>(raw).ok()?;
        return parse_explain_value(&val, fallback_title);
    }
    None
}

fn split_explain_sentences(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let cleaned = line
            .trim()
            .trim_start_matches(['-', '*', '•', '>'])
            .trim();
        if cleaned.is_empty() || cleaned.starts_with("```") {
            continue;
        }
        if cleaned.len() > 160 {
            for part in cleaned.split_inclusive(['.', '!', '?']) {
                let s = part.trim();
                if !s.is_empty() {
                    out.push(cap_explain_text(s));
                }
            }
        } else {
            out.push(cap_explain_text(cleaned));
        }
    }
    out.truncate(EXPLAIN_MAX_SENTENCES);
    out
}

fn parse_explain_json_or_text(raw: &str, fallback_title: &str) -> Option<InlineExplainPayload> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed)
        && let Some(parsed) = parse_explain_value(&val, fallback_title)
    {
        return Some(parsed);
    }
    let sentences = split_explain_sentences(trimmed);
    if sentences.is_empty() {
        None
    } else {
        Some(InlineExplainPayload {
            title: cap_explain_text(fallback_title),
            sentences,
        })
    }
}

fn extract_explain_payload(turn: &SessionTurn) -> Option<InlineExplainPayload> {
    for phase in &turn.phases {
        for step in &phase.steps {
            if let Some(parsed) =
                extract_explain_from_step(&step.verb, &step.target, step.detail_markdown.as_deref())
            {
                return Some(parsed);
            }
        }
    }

    // Also support explicit fenced ```explain / ```explain_deck blocks in assistant markdown
    let md = &turn.assistant_markdown;
    for fence in ["```explain_deck", "```explain"] {
        if let Some(start) = md.find(fence) {
            let after = &md[start + fence.len()..];
            let body = after.split("```").next().unwrap_or(after);
            if let Some(parsed) = parse_explain_json_or_text(body, "Interactive Explanation") {
                return Some(parsed);
            }
        }
    }
    None
}

/// Compact inline `ExplainDeck` card rendered inside a session turn (`ExplainDeck.tsx` 1:1 port).
fn inline_explain_deck_card(
    s: &WatchmanState,
    turn_id: u64,
    payload: &InlineExplainPayload,
    t: &WatchmanTheme,
) -> El {
    let total = payload.sentences.len().max(1);
    let stage = s
        .phase7
        .explain_card_slides
        .get(&turn_id)
        .copied()
        .unwrap_or(0)
        .min(total - 1);
    let sentence = payload
        .sentences
        .get(stage)
        .cloned()
        .unwrap_or_default();
    let listen_id = format!("explain-turn-{turn_id}");
    let is_listening = s.uma.playing_audio_card_id.as_deref() == Some(listen_id.as_str());

    let mut progress_bars = row().w_full().gap(4.0);
    for idx in 0..total {
        let bar_col = if idx == stage {
            t.accent
        } else if idx < stage {
            t.accent.alpha(0.42)
        } else {
            t.content.alpha(0.15)
        };
        progress_bars = progress_bars.child(
            row()
                .key(format!("turn-explain-seg-{turn_id}-{idx}"))
                .role("button")
                .label(format!("Scene {}", idx + 1))
                .grow(1.0)
                .h(12.0)
                .center_y()
                .on_press(move |st: &mut WatchmanState| {
                    st.phase7.explain_card_slides.insert(turn_id, idx);
                })
                .child(el().w_full().h(3.5).radius(2.0).fill(bar_col)),
        );
    }

    let listen_text = sentence.clone();
    let listen_key = listen_id.clone();
    let open_slide = stage % 4;

    let card_inner = col()
        .w_full()
        .padding(12.0)
        .gap(10.0)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .gap(8.0)
                .child(
                    row()
                        .center_y()
                        .gap(7.0)
                        .min_w(0.0)
                        .child(glass_icon(t, &ic::SPARKLES, 14.0, t.accent))
                        .child(
                            text(payload.title.clone())
                                .font(typo::label())
                                .color(t.content)
                                .truncate(),
                        ),
                )
                .child(badge(t, format!("{} / {}", stage + 1, total), t.accent)),
        )
        .child(neu_inset(
            col()
                .w_full()
                .padding(12.0)
                .gap(8.0)
                .child(
                    text(sentence)
                        .font(typo::body())
                        .color(t.content)
                        .wrap(),
                ),
            t,
            dim::RADIUS_CHIP,
        ))
        .child(progress_bars)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .gap(6.0)
                .child(
                    row()
                        .center_y()
                        .gap(4.0)
                        .child(
                            icon_button(
                                t,
                                format!("explain-prev-{turn_id}"),
                                &ic::CHEVRON_LEFT,
                                "Previous scene",
                                24.0,
                                false,
                                false,
                                move |st: &mut WatchmanState| {
                                    let cur = st
                                        .phase7
                                        .explain_card_slides
                                        .get(&turn_id)
                                        .copied()
                                        .unwrap_or(0);
                                    st.phase7
                                        .explain_card_slides
                                        .insert(turn_id, cur.saturating_sub(1));
                                },
                            )
                            .opacity(if stage == 0 { 0.35 } else { 1.0 }),
                        )
                        .child(
                            icon_button(
                                t,
                                format!("explain-next-{turn_id}"),
                                &ic::CHEVRON_RIGHT,
                                "Next scene",
                                24.0,
                                false,
                                false,
                                move |st: &mut WatchmanState| {
                                    let cur = st
                                        .phase7
                                        .explain_card_slides
                                        .get(&turn_id)
                                        .copied()
                                        .unwrap_or(0);
                                    st.phase7
                                        .explain_card_slides
                                        .insert(turn_id, (cur + 1).min(total - 1));
                                },
                            )
                            .opacity(if stage + 1 >= total { 0.35 } else { 1.0 }),
                        )
                        .child(icon_button(
                            t,
                            format!("explain-replay-{turn_id}"),
                            &ic::ROTATE_CCW,
                            "Replay from scene 1",
                            24.0,
                            false,
                            false,
                            move |st: &mut WatchmanState| {
                                st.phase7.explain_card_slides.insert(turn_id, 0);
                            },
                        )),
                )
                .child(
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(button(
                            t,
                            format!("explain-listen-{turn_id}"),
                            if is_listening { "Stop" } else { "Listen" },
                            if is_listening {
                                ButtonKind::ActiveAccent
                            } else {
                                ButtonKind::Secondary
                            },
                            ButtonSize::Xs,
                            Some(if is_listening {
                                &ic::STOP_SQUARE
                            } else {
                                &ic::WAVES
                            }),
                            None,
                            Some("Speak this explanation scene aloud"),
                            move |st: &mut WatchmanState| {
                                st.uma_toggle_listen(listen_key.clone(), listen_text.clone());
                            },
                        ))
                        .child(button(
                            t,
                            format!("explain-full-{turn_id}"),
                            "Open full walkthrough",
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            Some(&ic::MAXIMIZE2),
                            None,
                            Some("Open the full ExplainDeck walkthrough modal"),
                            move |st: &mut WatchmanState| {
                                st.phase7.explain_slide = open_slide;
                                st.open_live_stage(LiveOverlayTab::ExplainDeck);
                            },
                        )),
                ),
        );

    el().key(format!("turn-explain-deck-{turn_id}"))
        .w_full()
        .max_w(576.0)
        .child(neu_raised(card_inner, t, dim::RADIUS_CARD))
}

/// Matches failed turns whose error indicates an expired / missing provider login
/// Returns true only when the turn itself failed due to provider/CLI authentication expiry
/// (`AgentTranscript.tsx:58-61` `isHarnessAuthError`). Never triggers on succeeded turns whose
/// internal tool steps or assistant prose mention `401`, `login`, or a revoked Watchman control grant.
/// Topic: transcript auth banner
fn is_auth_error_turn(turn: &SessionTurn) -> bool {
    if turn.pending {
        return false;
    }
    let summary_low = turn.work_summary.to_ascii_lowercase();
    let md_low = turn.assistant_markdown.to_ascii_lowercase();
    let is_turn_error = summary_low.contains("failed")
        || summary_low.contains("error")
        || md_low.starts_with("**request failed")
        || md_low.starts_with("**orchestrator lead error:")
        || md_low.contains(" error:**");
    if !is_turn_error {
        return false;
    }

    let haystack = format!("{summary_low} {md_low}");
    if haystack.contains("watchman access") || haystack.contains("control grant") {
        return false;
    }

    [
        "not signed in",
        "token has expired",
        "session has expired",
        "authentication_failed",
        "failed to authenticate",
        "needs to be authenticated",
        "not authenticated",
        "invalid api key",
        "re-authenticate",
        "please sign in",
        "please log in",
        "run `claude`",
    ]
    .iter()
    .any(|needle| haystack.contains(needle))
}

/// Renders one expandable subagent row with live activity and selectable report preview.
/// Mascots and pulsing dots animate ONLY when `sub.active && live_anim_secs.is_some()`.
/// Topic: workspace transcript
fn subagent_row_view(
    live_anim_secs: Option<f64>,
    sess_idx: usize,
    turn_idx: usize,
    sub_idx: usize,
    sub: &crate::state::SubagentRun,
    t: &WatchmanTheme,
    kit: &Kit,
) -> El {
    let live_active = sub.active && live_anim_secs.is_some();
    let anim_secs = live_anim_secs.unwrap_or(0.0);
    let (_, mascot_rest, mascot_talk) = ic::resolve_project_mascot_pair(&sub.name, None);
    let talk_phase = live_active && (((anim_secs * 1000.0) as u64 / 230) % 2 == 1);
    let mascot_glyph = if talk_phase { mascot_talk } else { mascot_rest };
    let mascot_color = if sub.failed {
        t.danger
    } else if live_active {
        t.content
    } else {
        t.content_muted
    };
    let mascot_el = if talk_phase {
        el().size(14.0, 16.0).pb(2.0).center().child(rune::icon(mascot_glyph, 14.0).color(mascot_color))
    } else {
        el().size(14.0, 16.0).pt(1.0).center().child(rune::icon(mascot_glyph, 14.0).color(mascot_color))
    };
    let live_activity = if live_active {
        if let Some(last) = sub.steps.last() {
            if last.target.trim().is_empty() {
                last.verb.clone()
            } else {
                format!("{} {}", last.verb, last.target)
            }
        } else if !sub.brief.trim().is_empty() {
            sub.brief.chars().take(68).collect()
        } else {
            "working…".to_string()
        }
    } else if sub.failed {
        "failed".to_string()
    } else if sub.active && live_anim_secs.is_none() {
        "stopped".to_string()
    } else if !sub.steps.is_empty() {
        if sub.steps.len() == 1 {
            "1 step".to_string()
        } else {
            format!("{} steps", sub.steps.len())
        }
    } else {
        "done".to_string()
    };
    let expandable = !sub.steps.is_empty() || sub.report.is_some();

    let mut header = row()
        .key(format!("subagent-row-{}", sub.id))
        .w_full()
        .px(8.0)
        .py(5.0)
        .gap(7.0)
        .center_y()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(if live_active || sub.open {
            t.content.alpha(0.04)
        } else {
            rune::Color::TRANSPARENT
        })
        .border(
            t.hair,
            if live_active {
                t.stroke
            } else {
                rune::Color::TRANSPARENT
            },
        )
        .hover(t.selection_subtle)
        .help(sub.brief.clone())
        .child(mascot_el)
        .child(
            text(sub.name.clone())
                .font(typo::label())
                .color(if sub.failed {
                    t.danger
                } else if live_active {
                    t.content
                } else {
                    t.content_secondary
                })
                .truncate(),
        )
        .children(live_active.then(|| {
            neu_thinking_dots_inline(t, anim_secs, t.content, 8.0)
        }))
        .child(
            el().grow(1.0).min_w(0.0).clip_x().child(
                text(live_activity)
                    .font(typo::small())
                    .color(if sub.failed {
                        t.danger
                    } else if live_active {
                        t.content_secondary
                    } else {
                        t.content_faint
                    })
                    .truncate(),
            ),
        )
        .children((!sub.model.is_empty()).then(|| {
            text(sub.model.clone())
                .font(typo::small())
                .color(t.content_faint)
                .truncate()
        }));

    if expandable {
        header = header
            .role("button")
            .label(format!("Subagent {}", sub.name))
            .on_press(move |s: &mut WatchmanState| {
                if let Some(sess) = s.sessions.get_mut(sess_idx)
                    && let Some(tr) = sess.turns.get_mut(turn_idx)
                    && let Some(sb) = tr.subagents.get_mut(sub_idx)
                {
                    sb.open = !sb.open;
                }
            })
            .child(glass_icon(
                t,
                if sub.open {
                    &ic::CHEVRON_DOWN
                } else {
                    &ic::CHEVRON_RIGHT
                },
                12.0,
                t.content_faint,
            ));
    }

    let mut out = col().w_full().child(header);
    if sub.open && expandable {
        let mut inner = col().w_full().pl(20.0).py(3.0).gap(3.0);
        for (st_idx, step) in sub.steps.iter().enumerate() {
            inner = inner.child(
                row()
                    .key(format!("sub-{}-step-{st_idx}", sub.id))
                    .w_full()
                    .gap(6.0)
                    .center_y()
                    .child(status_dot(
                        if step.succeeded { t.sage } else { t.danger },
                        4.0,
                        None,
                    ))
                    .child(text(step.verb.clone()).font(typo::small()).color(t.content_muted))
                    .child(
                        text(step.target.clone())
                            .font(typo::mono())
                            .color(t.content_secondary)
                            .truncate(),
                    ),
            );
        }
        if let Some(ref rep) = sub.report
            && !rep.trim().is_empty()
        {
            // Enable native text selection and copy on subagent reports.
            inner = inner.child(
                Markdown::new(rep)
                    .selectable(true)
                    .wrap_anywhere(true)
                    .build(kit)
                    .key(format!("sub-rep-{}", sub.id)),
            );
        }
        out = out.child(inner);
    }
    out
}

fn phase_icon(kind: ActivityKind) -> &'static Icon {
    match kind {
        ActivityKind::Research => &ic::SEARCH,
        ActivityKind::Edit => &ic::PEN_LINE,
        ActivityKind::Run => &ic::TERMINAL,
        ActivityKind::Agent => &ic::BOT,
        ActivityKind::Other => &ic::WRENCH,
    }
}

/// Returns true when an activity step is raw AI internal reasoning/thinking, which stays in
/// background state for voice narration but is hidden from the visible transcript UI.
/// Topic: workspace transcript
pub(crate) fn is_hidden_thinking_step(step: &ActivityStep) -> bool {
    let v = step.verb.trim();
    let t = step.target.trim();
    v.eq_ignore_ascii_case("think")
        || v.eq_ignore_ascii_case("thinking")
        || v.eq_ignore_ascii_case("reasoning")
        || t.eq_ignore_ascii_case("reasoning")
        || t.eq_ignore_ascii_case("thinking")
}

/// Renders one collapsible activity phase, returning `None` if it only contains hidden thinking steps.
/// Topic: workspace transcript
fn activity_phase_view(
    sess_idx: usize,
    turn_idx: usize,
    phase_idx: usize,
    phase: &ActivityPhase,
    t: &WatchmanTheme,
    kit: &Kit,
) -> Option<El> {
    // Exclude raw internal thinking steps from the visible transcript; keep real tool steps only.
    let visible_steps: Vec<(usize, &ActivityStep)> = phase
        .steps
        .iter()
        .enumerate()
        .filter(|(_, st)| !is_hidden_thinking_step(st))
        .collect();
    if visible_steps.is_empty() {
        return None;
    }

    let header = row()
        .key(format!("phase-{}", phase.id))
        .role("button")
        .label(phase.title.clone())
        .help(if phase.open {
            "Collapse phase steps"
        } else {
            "Show phase steps"
        })
        .w_full()
        .py(3.0)
        .px(4.0)
        .gap(7.0)
        .center_y()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .hover(t.selection_subtle)
        .on_press(move |s: &mut WatchmanState| {
            if let Some(sess) = s.sessions.get_mut(sess_idx)
                && let Some(tr) = sess.turns.get_mut(turn_idx)
                && let Some(ph) = tr.phases.get_mut(phase_idx)
            {
                ph.open = !ph.open;
            }
        })
        .child(
            glass_icon(t, phase_icon(phase.kind), 13.0, if phase.kind == ActivityKind::Agent {
                t.accent
            } else {
                t.content_muted
            }),
        )
        .child(
            text(phase.title.clone())
                .font(typo::label())
                .color(if phase.open {
                    t.content_secondary
                } else {
                    t.content_muted
                })
                .truncate(),
        );

    let mut group = col().w_full().child(header);

    if phase.open {
        let mut steps_col = col().grow(1.0).min_w(0.0).pl(12.0).gap(2.0);
        for (step_idx, step) in visible_steps {
            steps_col = steps_col.child(activity_step_row(
                sess_idx, turn_idx, phase_idx, step_idx, step, t, kit,
            ));
        }
        group = group.child(
            row()
                .w_full()
                .pl(10.0)
                .py(2.0)
                .child(el().w(t.hair).h_full().fill(t.stroke_strong))
                .child(steps_col),
        );
    }

    Some(group)
}

/// Renders one expandable tool activity step row with selectable markdown output preview.
/// Topic: workspace transcript
fn activity_step_row(
    sess_idx: usize,
    turn_idx: usize,
    phase_idx: usize,
    step_idx: usize,
    step: &ActivityStep,
    t: &WatchmanTheme,
    kit: &Kit,
) -> El {
    let has_detail = step.detail_markdown.is_some();
    let mut header = row()
        .key(format!("step-{}", step.id))
        .w_full()
        .py(3.0)
        .px(6.0)
        .gap(8.0)
        .center_y()
        .justify_between()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .hover(t.selection_subtle);

    if has_detail {
        header = header
            .role("button")
            .label(format!("{} {}", step.verb, step.target))
            .help("Click to inspect tool diff or output")
            .on_press(move |s: &mut WatchmanState| {
                if let Some(sess) = s.sessions.get_mut(sess_idx)
                    && let Some(tr) = sess.turns.get_mut(turn_idx)
                    && let Some(ph) = tr.phases.get_mut(phase_idx)
                    && let Some(st) = ph.steps.get_mut(step_idx)
                {
                    st.expanded = !st.expanded;
                }
            });
    }

    let left = row()
        .center_y()
        .gap(6.0)
        .min_w(0.0)
        .child(status_dot(
            if step.succeeded {
                t.sage.alpha(0.85)
            } else {
                t.danger
            },
            4.5,
            None,
        ))
        .child(
            text(step.verb.clone())
                .font(typo::small())
                .color(t.content_muted),
        )
        .child(
            text(step.target.clone())
                .font(typo::mono())
                .color(t.content_secondary)
                .truncate(),
        );

    let right = row()
        .center_y()
        .gap(5.0)
        .children(step.stat.as_ref().map(|st| {
            let color = if st.starts_with('+') {
                t.sage
            } else {
                t.content_faint
            };
            text(st.clone()).font(typo::mono()).color(color)
        }))
        .children(has_detail.then(|| {
            glass_icon(
                t,
                if step.expanded {
                    &ic::CHEVRON_DOWN
                } else {
                    &ic::CHEVRON_RIGHT
                },
                11.5,
                t.content_faint,
            )
        }));

    let mut out = col().w_full().child(header.child(left).child(right));

    if step.expanded
        && let Some(md) = &step.detail_markdown
    {
        // Enable native text selection and copy inside expanded tool output markdown blocks.
        let body_el = super::session_polish::inline_tool_diff_preview(md, t).unwrap_or_else(|| {
            el().padding(10.0).child(
                Markdown::new(md)
                    .selectable(true)
                    .wrap_anywhere(true)
                    .build(kit)
                    .key(format!("step-md-{}", step.id)),
            )
        });
        out = out.child(
            el().w_full().mt(2.0).mb(4.0).child(glass_box(t, 8.0, body_el)),
        );
    }

    out
}

/// Per-session edited files review strip (matches `SessionReview.tsx`: ONLY files edited by
/// this session, never unrelated repo-wide `git status` changes which live in Sidebar › Changes).
pub(super) fn session_review_strip(s: &WatchmanState, sess: &SessionRecord, t: &WatchmanTheme) -> El {
    let sess_idx = s.active_session;
    let cwd = if sess.project_path.is_empty() {
        s.active_workspace_cwd()
    } else {
        sess.project_path.clone()
    };
    let ckpt_items = watchman_engine::checkpoint_status(&sess.id, &cwd);
    let has_ckpt = !ckpt_items.is_empty();
    let has_undoable = has_ckpt && ckpt_items.iter().all(|c| c.undoable);
    // Exclude internal `.incord/` scratchpad/temp/worktree paths so the Changed-files bar
    // only reports real project edits and hides itself cleanly when nothing user-facing changed.
    let is_internal = |p: &str| {
        let norm = p.replace('\\', "/").to_ascii_lowercase();
        norm.starts_with(".incord/") || norm.contains("/.incord/")
    };
    let matched: Vec<(String, String, u32, u32, bool)> = if has_ckpt {
        ckpt_items
            .into_iter()
            .filter(|c| !is_internal(&c.path))
            .map(|c| {
                let status = if c.existed_before { "M" } else { "A" };
                (c.path, status.to_string(), c.additions, c.deletions, c.undoable)
            })
            .collect()
    } else {
        sess.edited_files
            .iter()
            .filter(|edited| !is_internal(edited))
            .map(|edited| {
                let hit = s.engine.git_changes.iter().find(|g| {
                    g.path == *edited
                        || g.path.ends_with(&format!("/{edited}"))
                        || g.path.ends_with(&format!("\\{edited}"))
                });
                match hit {
                    Some(g) => (g.path.clone(), g.status.clone(), g.additions, g.deletions, false),
                    None => (edited.clone(), "M".to_string(), 0, 0, false),
                }
            })
            .collect()
    };
    if matched.is_empty() {
        return el();
    }
    let total_add: u32 = matched.iter().map(|(_, _, a, _, _)| *a).sum();
    let total_del: u32 = matched.iter().map(|(_, _, _, d, _)| *d).sum();
    let count = matched.len();

    let header = row()
        .w_full()
        .px(12.0)
        .py(8.0)
        .center_y()
        .justify_between()
        .child(
            row()
                .key("review-toggle")
                .role("button")
                .label("Toggle modified files")
                .help("Expand files edited by this session")
                .center_y()
                .gap(8.0)
                .on_press(move |s: &mut WatchmanState| {
                    if let Some(sess) = s.sessions.get_mut(sess_idx) {
                        sess.review_open = !sess.review_open;
                    }
                })
                .child(glass_icon(
                    t,
                    if sess.review_open {
                        &ic::CHEVRON_DOWN
                    } else {
                        &ic::CHEVRON_RIGHT
                    },
                    13.0,
                    t.content_muted,
                ))
                .child(glass_icon(t, &ic::FILE_DIFF, 14.0, t.content_secondary))
                .child(
                    text(format!(
                        "Changed {count} {}",
                        if count == 1 { "file" } else { "files" }
                    ))
                    .font(typo::label())
                    .color(t.content),
                )
                .children((total_add > 0 || total_del > 0).then(|| diff_stat(t, total_add, total_del))),
        )
        .child(
            row()
                .center_y()
                .gap(6.0)
                .children(has_undoable.then(|| {
                    button(
                        t,
                        "review-undo",
                        "Undo",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        Some("Restore files edited in this session"),
                        move |s: &mut WatchmanState| s.undo_session_changes(sess_idx),
                    )
                }))
                .child(button(
                    t,
                    "review-keep",
                    "Keep",
                    ButtonKind::Ghost,
                    ButtonSize::Xs,
                    None,
                    None,
                    Some("Accept changes and clear session checkpoint"),
                    move |s: &mut WatchmanState| s.keep_session_changes(sess_idx),
                ))
                .child(icon_button(
                    t,
                    "review-refresh",
                    &ic::REFRESH,
                    "Refresh Git diff stats",
                    22.0,
                    false,
                    false,
                    |s: &mut WatchmanState| s.refresh_engines(),
                )),
        );

    let mut inner = col().w_full().child(header);
    if sess.review_open {
        let mut files = col().w_full().px(12.0).pb(10.0).gap(2.0);
        for (idx, (path, status, add, del, undoable)) in matched.iter().enumerate() {
            let p_diff = path.clone();
            let p_undo = path.clone();
            let row_el = row()
                .key(format!("review-file-{idx}"))
                .w_full()
                .center_y()
                .gap(4.0)
                .child(el().grow(1.0).min_w(0.0).child(diff_row(t, path, status, *add, *del)))
                .children(has_ckpt.then(|| {
                    button(
                        t,
                        format!("review-file-diff-{idx}"),
                        "Diff",
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        None,
                        None,
                        Some("Inspect pre-session checkpoint diff for this file"),
                        move |st: &mut WatchmanState| {
                            st.open_checkpoint_file_diff(sess_idx, p_diff.clone());
                        },
                    )
                }))
                .children(undoable.then(|| {
                    button(
                        t,
                        format!("review-file-undo-{idx}"),
                        "Undo",
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        None,
                        None,
                        Some("Restore this single file from pre-session checkpoint"),
                        move |st: &mut WatchmanState| {
                            st.undo_checkpoint_file(sess_idx, p_undo.clone());
                        },
                    )
                }));
            files = files.child(row_el);
        }
        inner = inner.child(glass_divider(t)).child(files);
    }

    el().key("session-review")
        .w_full()
        .child(glass_box(t, 10.0, inner))
}

#[cfg(test)]
mod explain_tool_tests {
    use super::*;

    #[test]
    fn recognizes_all_agent_explain_tool_names_and_wrappers() {
        for name in [
            "explain",
            "mcp__memory__explain",
            "memory:explain",
            "memory/explain",
            "memory.explain",
            "memory_explain",
            "mcp_memory_explain",
        ] {
            let parsed = extract_explain_from_step(
                name,
                "",
                Some(r#"{"title":"How TCP works","sentences":["SYN goes first.","SYN-ACK replies."]}"#),
            )
            .expect(name);
            assert_eq!(parsed.title, "How TCP works");
            assert_eq!(parsed.sentences.len(), 2);
        }

        // Antigravity `call_mcp_tool` wrapper
        let agy = extract_explain_from_step(
            "call_mcp_tool",
            "",
            Some(r#"{"ServerName":"memory","ToolName":"explain","Arguments":{"title":"Agy","sentences":"Line 1\nLine 2"}}"#),
        )
        .expect("agy call_mcp_tool");
        assert_eq!(agy.title, "Agy");
        assert_eq!(agy.sentences, vec!["Line 1", "Line 2"]);

        // Non-memory server rejected (both direct and via call_mcp_tool)
        assert!(!is_explain_tool_name("mcp__other__explain"));
        assert!(!is_explain_tool_name("mcp__other__explain_deck"));
        assert!(extract_explain_from_step(
            "mcp__other__explain",
            "",
            Some(r#"{"sentences":["Nope"]}"#),
        )
        .is_none());
        assert!(extract_explain_from_step(
            "call_mcp_tool",
            "",
            Some(r#"{"ServerName":"other","ToolName":"explain","Arguments":{"sentences":["Nope"]}}"#),
        )
        .is_none());

        // Incomplete streaming JSON & arbitrary non-JSON tool detail rejected
        assert!(extract_explain_from_step("explain", "", Some(r#"{"sentences":["half"#)).is_none());
        assert!(extract_explain_from_step("explain", "", Some("plain prose output")).is_none());

        // Markdown-fenced detail (exact format written by `apply_harness_event`) + 12-sentence cap
        let many: Vec<String> = (1..=16).map(|i| format!("Sentence {i}.")).collect();
        let fenced = format!(
            "```\n{}\n```",
            serde_json::json!({"title": "Capped", "sentences": many})
        );
        let capped_deck = extract_explain_from_step("explain", "", Some(&fenced)).expect("fenced");
        assert_eq!(capped_deck.title, "Capped");
        assert_eq!(capped_deck.sentences.len(), 12);

        // `incord_call` bridge wrapper
        let bridge = extract_explain_from_step(
            "mcp__memory__incord_call",
            "",
            Some(r#"{"name":"memory.explain","arguments":{"sentences":["Bridge works."]}}"#),
        )
        .expect("incord_call bridge");
        assert_eq!(bridge.sentences, vec!["Bridge works."]);

        // End-to-end live harness event -> `apply_harness_event` -> `extract_explain_payload`
        let mut s = WatchmanState::default();
        s.new_workspace_session_tab();
        let sid = s.sessions[0].id.clone();
        s.sessions[0].turns.push(crate::state::SessionTurn {
            id: 42,
            user_prompt: "Explain TLS".into(),
            agent: "claude".into(),
            model: "sonnet".into(),
            attachments: Vec::new(),
            work_summary: String::new(),
            work_open: false,
            phases: Vec::new(),
            subagents: Vec::new(),
            assistant_markdown: String::new(),
            pending: false,
            copied: false,
            timestamp: String::new(),
            duration: String::new(),
            metrics_tooltip: String::new(),
        });
        let mut claude = watchman_engine::ClaudeStreamParser::default();
        let (evs, _, _) = claude.read_line_with_edit_paths(
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"tu-1","name":"mcp__memory__explain","input":{"title":"TLS","sentences":["Client sends hello.","Server sends cert."]}}]}}"#,
        );
        for ev in evs {
            crate::state::session_hooks::apply_harness_event(&mut s, &sid, 0, 42, ev);
        }
        let (res_evs, _, _) = claude.read_line_with_edit_paths(
            r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"tu-1","content":"ok"}]}}"#,
        );
        for ev in res_evs {
            crate::state::session_hooks::apply_harness_event(&mut s, &sid, 0, 42, ev);
        }
        // Stateless completion update (e.g. ACP/Codex omitting rawInput) must also preserve explain JSON
        crate::state::session_hooks::apply_harness_event(
            &mut s,
            &sid,
            0,
            42,
            watchman_engine::HarnessStreamEvent::ToolStep {
                call_id: "tu-1".into(),
                kind: watchman_engine::HarnessToolKind::Other,
                verb: "MCP".into(),
                target: "memory:explain".into(),
                detail: Some("ok".into()),
                done: true,
                failed: false,
            },
        );
        let live_payload =
            extract_explain_payload(&s.sessions[0].turns[0]).expect("end-to-end claude explain");
        assert_eq!(live_payload.title, "TLS");
        assert_eq!(
            live_payload.sentences,
            vec!["Client sends hello.", "Server sends cert."]
        );

        // UTF-8 safe 300-char cap
        let long = "é".repeat(350);
        let capped = cap_explain_text(&long);
        assert_eq!(capped.chars().count(), 300);
        assert!(capped.ends_with('…'));
    }

    /// Raw Think/Reasoning steps must stay hidden from the visible transcript UI while real tool
    /// steps remain visible when the user expands the work fold.
    /// Topic: tests
    #[test]
    fn hidden_thinking_step_filter_hides_reasoning_and_keeps_tool_steps() {
        let mk = |verb: &str, target: &str| ActivityStep {
            id: 1,
            kind: ActivityKind::Research,
            verb: verb.into(),
            target: target.into(),
            stat: None,
            detail_markdown: None,
            expanded: false,
            succeeded: true,
        };
        assert!(is_hidden_thinking_step(&mk("Think", "Reasoning")));
        assert!(is_hidden_thinking_step(&mk("Thinking", "plan")));
        assert!(!is_hidden_thinking_step(&mk("Read", "src/main.rs")));
        assert!(!is_hidden_thinking_step(&mk("Edit", "src/lib.rs")));
    }

    /// Verifies stream-drop errors classify as retryable, every orchestration error maps to a
    /// concrete Solution line, and the manual quota-switch banner never triggers on succeeded turns.
    /// Topic: tests
    #[test]
    fn stream_drop_retry_error_solutions_and_quota_banner_guards() {
        assert_eq!(
            crate::state::session_fallback::classify_turn_failure(
                "Antigravity: the connection to the agent was interrupted before the response finished: conversation update stream lost: subscriber fell behind updates, stalled for 16s"
            ),
            crate::state::session_fallback::TurnFailureKind::CrashedEmpty
        );
        assert!(
            super::super::orch_cards::orchestration_error_solution("subscriber fell behind updates")
                .starts_with("Solution:")
        );
        assert!(
            super::super::orch_cards::orchestration_error_solution("HTTP 429 rate limit exceeded")
                .contains("automatic fallback")
        );
        assert!(
            super::super::orch_cards::orchestration_error_solution("E_TARGET: Linux only")
                .contains("leadVerifiedEvidence")
        );

        let mk_turn = |work_summary: &str, md: &str| crate::state::SessionTurn {
            id: 1,
            user_prompt: "test".into(),
            agent: "antigravity".into(),
            model: "gemini-4-carbon-high".into(),
            attachments: Vec::new(),
            work_summary: work_summary.into(),
            work_open: false,
            phases: Vec::new(),
            subagents: Vec::new(),
            assistant_markdown: md.into(),
            pending: false,
            copied: false,
            timestamp: String::new(),
            duration: String::new(),
            metrics_tooltip: String::new(),
        };
        // Normal succeeded reply discussing quota/429 must NEVER pop up the manual account-switch banner.
        let ok_turn = mk_turn("Worked 12s", "Watchman handles quota 429 rate limits automatically.");
        assert!(!super::super::session_polish::is_quota_limit_turn(&ok_turn));

        // Genuine failed unrecovered quota turn triggers the banner with its Solution line.
        let failed_turn = mk_turn("Failed after 5s", "**Request failed:** resource_exhausted (code 429)");
        assert!(super::super::session_polish::is_quota_limit_turn(&failed_turn));
    }

    /// Handoff divider labels split cleanly around `·` so the centered memory icon replaces
    /// the dot between left and right phrases while single-phrase labels stay intact.
    /// Topic: tests
    #[test]
    fn splits_handoff_divider_label_for_centered_icon() {
        assert_eq!(
            split_handoff_divider_label(
                "Session cleared with handoff · next turn loads fresh memory packet"
            ),
            (
                "Session cleared with handoff",
                Some("next turn loads fresh memory packet")
            )
        );
        assert_eq!(
            split_handoff_divider_label("Session compacted"),
            ("Session compacted", None)
        );
    }
}
