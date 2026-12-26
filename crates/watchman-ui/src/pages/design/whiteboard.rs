//! Design › Pure-Rust GPU Whiteboard:
//! - AI Draw Bar wired to zero-MCP `inmem` HTTP Whiteboard API (`whiteboard.<tool>`)
//! - Live `wm=1` Browser Board tab launcher when the board server is active
//! - Native GPU Visual Cards for AI-drawn charts, function plots, math steps, flowcharts,
//!   tables, timelines, and answers
//! - Interactive Rune `canvas()` grid, connectors, freehand pen strokes & draggable Sticky Notes,
//!   Component Boxes, and Section Headers + Undo, Clear, and Save to Pages & Notes.

#![forbid(unsafe_code)]

use rune::{Color, El, LineCap, Phase, Shape, canvas, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::WhiteboardVisualCard;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, ai_thinking_card, badge, button, glass_input, neu_raised,
};
use watchman_theme::{WatchmanTheme, dim, srgb, typo};

use crate::state::{WatchmanState, WhiteboardKind};

const BOARD_W: f32 = 1080.0;
const BOARD_H: f32 = 430.0;

fn card_tint(idx: usize, t: &WatchmanTheme) -> Color {
    match idx % 4 {
        0 => t.accent.alpha(0.22),
        1 => t.sage.alpha(0.22),
        2 => t.skill.alpha(0.22),
        _ => srgb(0x88, 0x7A, 0xE8).alpha(0.22),
    }
}

fn visual_card_el(card: &WhiteboardVisualCard, idx: usize, t: &WatchmanTheme) -> El {
    let accent = match idx % 4 {
        0 => t.accent,
        1 => t.sage,
        2 => t.skill,
        _ => srgb(0x88, 0x7A, 0xE8),
    };

    let mut body = col()
        .w_full()
        .min_w(0.0)
        .padding(12.0)
        .gap(8.0)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .gap(8.0)
                .child(
                    el().grow(1.0).min_w(0.0).clip_x().child(
                        text(card.title.clone())
                            .font(typo::label())
                            .color(t.content)
                            .truncate(),
                    ),
                )
                .child(badge(t, card.tool.clone(), accent)),
        );

    if !card.summary.is_empty() {
        body = body.child(
            text(card.summary.clone())
                .font(typo::small())
                .color(t.content_secondary)
                .wrap(),
        );
    }

    // Native GPU bar chart for draw_chart / draw_plot numeric series
    if !card.values.is_empty() {
        let chart_w = 300.0_f32;
        let chart_h = 84.0_f32;
        let max_v = card
            .values
            .iter()
            .map(|(_, v)| v.abs())
            .fold(1.0_f32, f32::max);
        let n = card.values.len().max(1) as f32;
        let gap = 8.0_f32;
        let bar_w = ((chart_w - gap * (n + 1.0)) / n).clamp(10.0, 42.0);
        let mut sh = Shape::new();
        sh = sh.stroke_with(
            vec![[0.0, chart_h - 4.0], [chart_w, chart_h - 4.0]],
            false,
            1.0,
            LineCap::Butt,
            t.stroke_strong,
        );
        for (i, (_, val)) in card.values.iter().take(12).enumerate() {
            let h = ((val.abs() / max_v) * (chart_h - 14.0)).max(6.0);
            let x = gap + i as f32 * (bar_w + gap);
            let y = chart_h - 4.0 - h;
            let bar_col = if *val < 0.0 { t.danger } else { accent };
            sh = sh.stroke_with(
                vec![[x + bar_w * 0.5, chart_h - 4.0], [x + bar_w * 0.5, y]],
                false,
                bar_w,
                LineCap::Butt,
                bar_col.alpha(0.82),
            );
        }
        let labels = card
            .values
            .iter()
            .take(6)
            .map(|(k, v)| format!("{k}: {v:.1}"))
            .collect::<Vec<_>>()
            .join(" · ");
        body = body
            .child(
                el().w_full()
                    .h(chart_h)
                    .clip_x()
                    .child(canvas(sh).size(chart_w, chart_h)),
            )
            .child(
                text(labels)
                    .font(typo::small())
                    .color(t.content_muted)
                    .wrap(),
            );
    }

    if !card.lines.is_empty() {
        let mut lines_col = col().w_full().gap(4.0);
        for line in card.lines.iter().take(6) {
            lines_col = lines_col.child(
                text(format!("• {line}"))
                    .font(typo::small())
                    .color(t.content)
                    .wrap(),
            );
        }
        body = body.child(lines_col);
    }

    if let Some(first_say) = card.say.first() {
        body = body.child(
            text(format!("“{first_say}”"))
                .font(typo::small())
                .color(t.content_faint)
                .wrap(),
        );
    }

    el().key(format!("wb-visual-card-{idx}"))
        .grow(1.0)
        .min_w(260.0)
        .child(neu_raised(body, t, dim::RADIUS_CARD))
}

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let ai_bar = row()
        .key("wb-ai-draw-bar")
        .w_full()
        .center_y()
        .gap(8.0)
        .child(
            el().grow(1.0).min_w(0.0).child(glass_input(
                t,
                kit,
                "wb-ai-prompt-in",
                &s.studio.wb_ai_prompt,
                "Ask AI to draw a chart, flowchart, math proof, timeline, or table on the Whiteboard…",
                Some(&ic::SPARKLES),
                |st: &mut WatchmanState| &mut st.studio.wb_ai_prompt,
            )),
        )
        .child(button(
            t,
            "wb-ai-draw-btn",
            if s.studio.wb_busy { "Drawing…" } else { "AI Draw" },
            ButtonKind::Primary,
            ButtonSize::Xs,
            Some(&ic::SPARKLES),
            None,
            Some("Execute Whiteboard HTTP API calls via inmem and render on GPU"),
            |st: &mut WatchmanState| st.wb_run_ai_prompt(),
        ))
        .children(s.studio.wb_live_board_url.as_ref().map(|_| {
            button(
                t,
                "wb-open-live-tab",
                "Open Live Board",
                ButtonKind::ActiveAccent,
                ButtonSize::Xs,
                Some(&ic::EXTERNAL_LINK),
                None,
                Some("Focus the active wm=1 live Whiteboard tab in Watchman Browser"),
                |st: &mut WatchmanState| st.wb_open_live_board_tab(),
            )
        }))
        .child(button(
            t,
            "wb-export-note",
            "Save to Notes",
            ButtonKind::Secondary,
            ButtonSize::Xs,
            Some(&ic::SAVE),
            None,
            Some("Export sticky notes and AI visual cards into Pages & Notes"),
            |st: &mut WatchmanState| st.wb_export_to_note(),
        ));

    let toolbar = row()
        .w_full()
        .center_y()
        .gap(8.0)
        .child(
            el().grow(1.0).min_w(0.0).child(glass_input(
                t,
                kit,
                "wb-text-in",
                &s.studio.wb_input,
                "Label for next sticky note, box, or header…",
                Some(&ic::PEN_LINE),
                |st: &mut WatchmanState| &mut st.studio.wb_input,
            )),
        )
        .child(button(
            t,
            "wb-draw-toggle",
            if s.studio.wb_draw_mode { "Pen: ON" } else { "Pen" },
            if s.studio.wb_draw_mode {
                ButtonKind::ActiveAccent
            } else {
                ButtonKind::Secondary
            },
            ButtonSize::Xs,
            Some(&ic::PEN_LINE),
            None,
            Some("Toggle freehand GPU drawing mode vs pan mode"),
            |st: &mut WatchmanState| st.studio.wb_draw_mode = !st.studio.wb_draw_mode,
        ))
        .child(button(
            t,
            "wb-add-sticky",
            "+ Sticky",
            ButtonKind::Secondary,
            ButtonSize::Xs,
            None,
            None,
            None,
            |st: &mut WatchmanState| st.wb_add_item(WhiteboardKind::Sticky),
        ))
        .child(button(
            t,
            "wb-add-box",
            "+ Box",
            ButtonKind::Secondary,
            ButtonSize::Xs,
            None,
            None,
            None,
            |st: &mut WatchmanState| st.wb_add_item(WhiteboardKind::Box),
        ))
        .child(button(
            t,
            "wb-add-header",
            "+ Header",
            ButtonKind::Secondary,
            ButtonSize::Xs,
            None,
            None,
            None,
            |st: &mut WatchmanState| st.wb_add_item(WhiteboardKind::Header),
        ))
        .child(button(
            t,
            "wb-undo-btn",
            "Undo",
            ButtonKind::Secondary,
            ButtonSize::Xs,
            None,
            None,
            None,
            |st: &mut WatchmanState| st.wb_undo_action(),
        ))
        .child(button(
            t,
            "wb-clear-btn",
            "Clear",
            ButtonKind::Danger,
            ButtonSize::Xs,
            Some(&ic::TRASH2),
            None,
            None,
            |st: &mut WatchmanState| st.wb_clear_action(),
        ));

    let pan_x = s.studio.wb_pan_x;
    let pan_y = s.studio.wb_pan_y;

    // Build GPU grid + sequential connector strokes + freehand pen strokes
    let mut shape = Shape::new();
    let grid_col = t.content.alpha(0.06);
    let mut x = 36.0 + (pan_x % 36.0);
    while x < BOARD_W {
        if x >= 0.0 {
            shape = shape.stroke_with(
                vec![[x, 0.0], [x, BOARD_H]],
                false,
                1.0,
                LineCap::Butt,
                grid_col,
            );
        }
        x += 36.0;
    }
    let mut y = 36.0 + (pan_y % 36.0);
    while y < BOARD_H {
        if y >= 0.0 {
            shape = shape.stroke_with(
                vec![[0.0, y], [BOARD_W, y]],
                false,
                1.0,
                LineCap::Butt,
                grid_col,
            );
        }
        y += 36.0;
    }
    for pair in s.studio.wb_items.windows(2) {
        let a = &pair[0];
        let b = &pair[1];
        shape = shape.stroke_with(
            vec![
                [a.x + pan_x + a.w * 0.5, a.y + pan_y + a.h * 0.5],
                [b.x + pan_x + b.w * 0.5, b.y + pan_y + b.h * 0.5],
            ],
            false,
            1.6,
            LineCap::Round,
            t.accent.alpha(0.55),
        );
    }
    for stroke in &s.studio.wb_strokes {
        if stroke.len() >= 2 {
            let shifted: Vec<[f32; 2]> = stroke
                .iter()
                .map(|[sx, sy]| [sx + pan_x, sy + pan_y])
                .collect();
            shape = shape.stroke_with(shifted, false, 2.2, LineCap::Round, t.accent);
        }
    }

    let mut board = el()
        .key("wb-canvas-stage")
        .w_full()
        .h(BOARD_H)
        .radius(dim::RADIUS_CARD)
        .clip_rounded(dim::RADIUS_CARD)
        .fill(t.canvas_bg.alpha(0.65))
        .border(1.0, t.stroke)
        .on_drag(|st: &mut WatchmanState, drag, _| {
            if st.studio.wb_draw_mode {
                let pt = [drag.x - st.studio.wb_pan_x, drag.y - st.studio.wb_pan_y];
                match drag.phase {
                    Phase::Down => st.studio.wb_strokes.push(vec![pt]),
                    Phase::Move => {
                        if let Some(last) = st.studio.wb_strokes.last_mut() {
                            last.push(pt);
                        }
                    }
                    _ => {}
                }
            } else {
                match drag.phase {
                    Phase::Down => {
                        drag.data = st.studio.wb_pan_x;
                    }
                    Phase::Move => {
                        st.studio.wb_pan_x = (drag.data + drag.dx).clamp(-600.0, 600.0);
                        st.studio.wb_pan_y =
                            (st.studio.wb_pan_y + drag.dy * 0.08).clamp(-400.0, 400.0);
                    }
                    _ => {}
                }
            }
        })
        .child(canvas(shape).size(BOARD_W, BOARD_H));

    for item in &s.studio.wb_items {
        let active = s.studio.wb_selected.as_deref() == Some(item.id.as_str());
        let id_clone = item.id.clone();
        let id_drag = item.id.clone();
        let kind_lbl = match item.kind {
            WhiteboardKind::Sticky => "sticky",
            WhiteboardKind::Box => "box",
            WhiteboardKind::Header => "header",
        };
        board = board.child(
            col()
                .key(format!("wb-node-{}", item.id))
                .role("button")
                .absolute(item.x + pan_x, item.y + pan_y)
                .w(item.w)
                .h(item.h)
                .padding(10.0)
                .gap(4.0)
                .radius(dim::RADIUS_CHIP)
                .clip_rounded(dim::RADIUS_CHIP)
                .fill(card_tint(item.color_idx, t))
                .border(1.0, if active { t.accent } else { t.stroke_strong })
                .on_press(move |st: &mut WatchmanState| {
                    st.studio.wb_selected = Some(id_clone.clone());
                })
                .on_drag(move |st: &mut WatchmanState, drag, _| {
                    if let Some(it) = st.studio.wb_items.iter_mut().find(|n| n.id == id_drag) {
                        match drag.phase {
                            Phase::Down => {
                                st.studio.wb_selected = Some(id_drag.clone());
                                drag.data = it.x;
                            }
                            Phase::Move => {
                                it.x = (drag.data + drag.dx).clamp(0.0, BOARD_W - it.w);
                                it.y = (it.y + drag.dy * 0.12).clamp(0.0, BOARD_H - it.h);
                            }
                            _ => {}
                        }
                    }
                })
                .child(badge(t, kind_lbl, t.content_secondary))
                .child(
                    text(item.text.clone())
                        .font(if item.kind == WhiteboardKind::Header {
                            typo::title()
                        } else {
                            typo::label()
                        })
                        .color(t.content)
                        .wrap(),
                ),
        );
    }

    let mut root = col()
        .key("design-whiteboard-view")
        .w_full()
        .gap(10.0)
        .child(ai_bar)
        .child(toolbar);

    if s.studio.wb_busy {
        let agent_id = s.uma_effective_agent();
        root = root.child(ai_thinking_card(
            t,
            "wb-thinking-card",
            ic::resolve_provider(&agent_id),
            s.uma_model_label(),
            "Drawing visuals on the Whiteboard…",
            Some("Generating structured charts, diagrams, or steps via inmem".into()),
            None,
            s.thinking_anim_secs,
        ));
    }

    if !s.studio.wb_visual_cards.is_empty() {
        let mut grid = col().key("wb-visual-cards-strip").w_full().gap(8.0);
        for chunk in s.studio.wb_visual_cards.chunks(2).enumerate() {
            let (row_idx, pair) = chunk;
            let mut r = row().w_full().gap(10.0);
            for (j, card) in pair.iter().enumerate() {
                r = r.child(visual_card_el(card, row_idx * 2 + j, t));
            }
            grid = grid.child(r);
        }
        root = root.child(grid);
    }

    root.child(board)
}
