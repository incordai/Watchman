// From Uiverse.io by ashif_6672 - https://uiverse.io/ashif_6672/stale-bulldog-96
// MIT License, Copyright (c) ashif_6672 (Ashif)

//! Branched Tree Navigation & Worktree/Agent Hierarchy (`branched_tree`).
//!
//! Pure Rune GPU port of the Uiverse.io `branched-menu` component:
//! - Left vertical trunk line with rounded 90-degree elbow curves (`R = 8px`) into every child row
//! - Accent reach highlight tracing continuously from the top trunk into active/running branches
//! - Fixed compact single-line row heights with strict newline sanitization so multi-line text
//!   can never inflate a branch row into empty vertical whitespace.

#![forbid(unsafe_code)]

use rune::{Color, El, LineCap, Shape, canvas, col, el, row, text};
use watchman_theme::{WatchmanTheme, dim, typo};

/// Standard row height (px) for each branch item in a `branched_tree`.
pub const BRANCH_ROW_H: f32 = 28.0;
/// Horizontal width (px) reserved for the curved SVG/vector branch connector column.
pub const BRANCH_GUTTER_W: f32 = 24.0;
/// Trunk X coordinate (px) inside the connector gutter.
const TRUNK_X: f32 = 8.0;
/// Corner arc radius (px) for the rounded 90-degree branch elbow.
const ELBOW_R: f32 = 8.0;
/// Horizontal endpoint X coordinate (px) where the branch meets the item icon.
const BRANCH_END_X: f32 = 22.0;

/// Sanitizes arbitrary text into a single compact line (stripping `\r`/`\n` and collapsing runs of
/// whitespace) so multi-line prompts or logs can never inflate a tree row vertically.
/// Topic: branched tree ui
pub fn single_line_label(raw: &str, fallback: &str) -> String {
    let first = raw
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("");
    let compact: String = first.split_whitespace().collect::<Vec<_>>().join(" ");
    if compact.is_empty() {
        fallback.to_string()
    } else {
        compact
    }
}

/// Samples a circular arc of `steps` segments around `(cx, cy)` with radius `r`.
/// Topic: branched tree ui
fn sample_elbow_arc(cx: f32, cy: f32, r: f32, start: f32, end: f32, steps: usize) -> Vec<[f32; 2]> {
    let mut pts = Vec::with_capacity(steps + 1);
    for i in 0..=steps {
        let frac = i as f32 / steps as f32;
        let angle = start + (end - start) * frac;
        pts.push([cx + r * angle.cos(), cy + r * angle.sin()]);
    }
    pts
}

/// Builds the curved branch connector canvas for row `index` of `total` items.
/// - Muted base lines draw the vertical trunk and rounded elbow into this row.
/// - When `reach_active` is true (this row is active/selected/running, or a row below it is),
///   an accent reach stroke highlights the trunk down to the active branch elbow.
///
/// Topic: branched tree ui
pub fn branch_connector_canvas(
    t: &WatchmanTheme,
    is_last: bool,
    is_active: bool,
    active_below: bool,
    accent_override: Option<Color>,
    row_h: f32,
) -> El {
    let mid_y = row_h * 0.5;
    let elbow_start_y = (mid_y - ELBOW_R).max(0.0);
    let base_color = t.content.alpha(if t.dark { 0.22 } else { 0.26 });
    let reach_color = accent_override.unwrap_or(t.accent);
    let stroke_w = 1.5;

    let mut shape = Shape::new();

    // 1. Base vertical trunk: top -> bottom (or down to elbow start on the last child).
    let trunk_bottom = if is_last { elbow_start_y } else { row_h };
    if trunk_bottom > 0.0 {
        shape = shape.stroke_with(
            vec![[TRUNK_X, 0.0], [TRUNK_X, trunk_bottom]],
            false,
            stroke_w,
            LineCap::Round,
            base_color,
        );
    }

    // 2. Base rounded elbow from trunk `(TRUNK_X, elbow_start_y)` curving to `(BRANCH_END_X, mid_y)`.
    let mut elbow_pts = vec![[TRUNK_X, elbow_start_y]];
    elbow_pts.extend(sample_elbow_arc(
        TRUNK_X + ELBOW_R,
        elbow_start_y,
        ELBOW_R,
        std::f32::consts::PI,
        std::f32::consts::FRAC_PI_2,
        8,
    ));
    elbow_pts.push([BRANCH_END_X, mid_y]);
    shape = shape.stroke_with(elbow_pts.clone(), false, stroke_w, LineCap::Round, base_color);

    // 3. Active accent reach line: traces continuously from top trunk down through active branches.
    if active_below {
        shape = shape.stroke_with(
            vec![[TRUNK_X, 0.0], [TRUNK_X, row_h]],
            false,
            stroke_w,
            LineCap::Round,
            reach_color,
        );
    }
    if is_active {
        let mut reach_pts = vec![[TRUNK_X, 0.0], [TRUNK_X, elbow_start_y]];
        reach_pts.extend(elbow_pts.into_iter().skip(1));
        shape = shape.stroke_with(reach_pts, false, stroke_w, LineCap::Round, reach_color);
    }

    canvas(shape).size(BRANCH_GUTTER_W, row_h).shrink_by(0.0)
}

/// Renders a compact, crisp branched-tree list with curved SVG/vector connector lines, a left
/// section accent rail, and guaranteed single-line row heights (`BRANCH_ROW_H`).
/// Topic: branched tree ui
pub fn branched_tree_section(
    t: &WatchmanTheme,
    key: impl Into<String>,
    header_label: Option<String>,
    has_active: bool,
    rows: Vec<(String, bool, Option<Color>, El)>,
) -> El {
    let total = rows.len();
    let last_active_idx = rows
        .iter()
        .enumerate()
        .rev()
        .find(|(_, (_, active, _, _))| *active)
        .map(|(i, _)| i);

    let mut tree_col = col().w_full().min_w(0.0).gap(0.0);
    for (idx, (row_key, is_active, accent_override, content)) in rows.into_iter().enumerate() {
        let is_last = idx + 1 == total;
        let active_below = last_active_idx.is_some_and(|last_a| idx < last_a);
        let connector = branch_connector_canvas(
            t,
            is_last,
            is_active,
            active_below,
            accent_override,
            BRANCH_ROW_H,
        );
        tree_col = tree_col.child(
            row()
                .key(row_key)
                .w_full()
                .min_w(0.0)
                .h(BRANCH_ROW_H)
                .center_y()
                .gap(2.0)
                .child(connector)
                .child(
                    el().grow(1.0)
                        .min_w(0.0)
                        .h_full()
                        .center_y()
                        .clip_x()
                        .child(content),
                ),
        );
    }

    let left_rail = el()
        .w(2.0)
        .shrink_by(0.0)
        .h_full()
        .radius(1.0)
        .fill(if has_active {
            t.accent.alpha(0.75)
        } else {
            t.content.alpha(0.14)
        });

    let mut inner = col().grow(1.0).min_w(0.0).gap(2.0);
    if let Some(hdr) = header_label {
        inner = inner.child(
            text(single_line_label(&hdr, ""))
                .font(typo::badge())
                .color(if has_active {
                    t.content_secondary
                } else {
                    t.content_faint
                })
                .truncate(),
        );
    }
    inner = inner.child(tree_col);

    row()
        .key(key.into())
        .w_full()
        .min_w(0.0)
        .pl(6.0)
        .pt(3.0)
        .gap(6.0)
        .radius(dim::RADIUS_CHIP)
        .child(left_rail)
        .child(inner)
}
