//! Native Rune GPU Git Commit Graph (`GitHistoryGraph.tsx` + `gitGraph.ts` 1:1 port).
//! Implements multi-lane swimlane layout, smooth curved branch/merge arcs, HEAD ring,
//! merge double-dot, commit circles, subject/author columns, and colored branch/tag badges.

#![forbid(unsafe_code)]

use std::collections::BTreeMap;

use rune::{Color, El, FillRule, LineCap, ScrollSpec, Shape, canvas, col, el, row, text};
use watchman_engine::{GitCommitEntry, GitRefInfo};
use watchman_icons as ic;
use watchman_kit::{badge, glass_icon};
use watchman_theme::{WatchmanTheme, dim, srgb, typo};

use crate::state::WatchmanState;

pub const GRAPH_ROW_H: f32 = 22.0;
const LANE_W: f32 = 11.0;
const CURVE_R: f32 = 5.0;
const NODE_R: f32 = 3.6;

fn lane_palette() -> [Color; 5] {
    [
        srgb(0xFF, 0xB0, 0x00), // gold
        srgb(0xDC, 0x26, 0x7F), // magenta
        srgb(0x99, 0x4F, 0x00), // bronze
        srgb(0x40, 0xB0, 0xA6), // teal
        srgb(0xB6, 0x6D, 0xFF), // violet
    ]
}

fn remote_ref_color() -> Color {
    srgb(0xB1, 0x80, 0xD7)
}

#[derive(Clone, Debug)]
struct Swimlane {
    id: String,
    color: Color,
}

#[derive(Clone, Debug)]
struct GraphRef {
    name: String,
    kind: String,
    color: Option<Color>,
}

#[derive(Clone, Debug)]
struct GraphRowModel {
    sha: String,
    parent_ids: Vec<String>,
    is_head: bool,
    input_lanes: Vec<Swimlane>,
    output_lanes: Vec<Swimlane>,
    refs: Vec<GraphRef>,
}

fn ref_key(r: &GitRefInfo) -> String {
    format!("{}:{}", r.kind, r.name)
}

fn layout_git_graph(commits: &[GitCommitEntry], accent: Color) -> Vec<GraphRowModel> {
    let palette = lane_palette();
    let mut color_map: BTreeMap<String, Option<Color>> = BTreeMap::new();

    let head_commit = commits.iter().find(|c| c.is_head);
    let current_local = head_commit
        .and_then(|c| c.refs.iter().find(|r| r.kind == "local"))
        .cloned();
    let current_remote = current_local.as_ref().and_then(|loc| {
        head_commit.and_then(|c| {
            c.refs
                .iter()
                .find(|r| {
                    r.kind == "remote"
                        && (r.name == loc.name || r.name.ends_with(&format!("/{}", loc.name)))
                })
                .cloned()
        })
    });

    let current_local_id = current_local.as_ref().map(ref_key);
    let current_remote_id = current_remote.as_ref().map(ref_key);

    if let Some(ref loc_id) = current_local_id {
        color_map.insert(loc_id.clone(), Some(accent));
        if let Some(ref rem_id) = current_remote_id {
            color_map.insert(rem_id.clone(), Some(remote_ref_color()));
        }
    }
    for c in commits {
        for r in &c.refs {
            color_map.entry(ref_key(r)).or_insert(None);
        }
    }

    let label_color = |refs: &[GitRefInfo], map: &BTreeMap<String, Option<Color>>| -> Option<Color> {
        for r in refs {
            if let Some(Some(col)) = map.get(&ref_key(r)) {
                return Some(*col);
            }
        }
        None
    };

    let mut color_idx: usize = 0;
    let mut rows: Vec<GraphRowModel> = Vec::with_capacity(commits.len());

    for commit in commits {
        let input_lanes: Vec<Swimlane> = rows
            .last()
            .map(|prev| prev.output_lanes.clone())
            .unwrap_or_default();
        let mut output_lanes: Vec<Swimlane> = Vec::new();
        let mut first_parent_added = false;

        if !commit.parents.is_empty() {
            for lane in &input_lanes {
                if lane.id == commit.sha {
                    if !first_parent_added {
                        output_lanes.push(Swimlane {
                            id: commit.parents[0].clone(),
                            color: label_color(&commit.refs, &color_map).unwrap_or(lane.color),
                        });
                        first_parent_added = true;
                    }
                    continue;
                }
                output_lanes.push(lane.clone());
            }
        }

        let start = if first_parent_added { 1 } else { 0 };
        for i in start..commit.parents.len() {
            let pid = &commit.parents[i];
            let mut lane_col = if i == 0 {
                label_color(&commit.refs, &color_map)
            } else {
                commits
                    .iter()
                    .find(|c| &c.sha == pid)
                    .and_then(|p| label_color(&p.refs, &color_map))
            };
            if lane_col.is_none() {
                lane_col = Some(palette[color_idx % palette.len()]);
                color_idx += 1;
            }
            output_lanes.push(Swimlane {
                id: pid.clone(),
                color: lane_col.unwrap_or(accent),
            });
        }

        let input_idx = input_lanes.iter().position(|l| l.id == commit.sha);
        let circle_idx = input_idx.unwrap_or(input_lanes.len());
        let fallback_col = output_lanes
            .get(circle_idx)
            .or_else(|| input_lanes.get(circle_idx))
            .map(|l| l.color)
            .unwrap_or(accent);

        let mut refs: Vec<GraphRef> = commit
            .refs
            .iter()
            .map(|r| {
                let id = ref_key(r);
                let col = match color_map.get(&id) {
                    Some(Some(c)) => Some(*c),
                    Some(None) => Some(fallback_col),
                    None => None,
                };
                GraphRef {
                    name: r.name.clone(),
                    kind: r.kind.clone(),
                    color: col,
                }
            })
            .collect();

        refs.sort_by_key(|r| {
            let id = format!("{}:{}", r.kind, r.name);
            if current_local_id.as_deref() == Some(id.as_str()) {
                1u8
            } else if current_remote_id.as_deref() == Some(id.as_str()) {
                2u8
            } else if r.color.is_some() {
                4u8
            } else {
                99u8
            }
        });

        rows.push(GraphRowModel {
            sha: commit.sha.clone(),
            parent_ids: commit.parents.clone(),
            is_head: commit.is_head,
            input_lanes,
            output_lanes,
            refs,
        });
    }

    rows
}

fn sample_arc(cx: f32, cy: f32, r: f32, start_rad: f32, end_rad: f32, steps: usize) -> Vec<[f32; 2]> {
    (0..=steps)
        .map(|i| {
            let a = start_rad + (i as f32 / steps as f32) * (end_rad - start_rad);
            [cx + r * a.cos(), cy + r * a.sin()]
        })
        .collect()
}

fn circle_svg_path(cx: f32, cy: f32, r: f32) -> String {
    format!(
        "M {:.2} {:.2} A {:.2} {:.2} 0 1 0 {:.2} {:.2} A {:.2} {:.2} 0 1 0 {:.2} {:.2} Z",
        cx - r,
        cy,
        r,
        r,
        cx + r,
        cy,
        r,
        r,
        cx - r,
        cy
    )
}

fn build_row_canvas(row_vm: &GraphRowModel, t: &WatchmanTheme) -> El {
    let input_idx = row_vm.input_lanes.iter().position(|l| l.id == row_vm.sha);
    let circle_idx = input_idx.unwrap_or(row_vm.input_lanes.len());
    let circle_color = row_vm
        .output_lanes
        .get(circle_idx)
        .or_else(|| row_vm.input_lanes.get(circle_idx))
        .map(|l| l.color)
        .unwrap_or(t.accent);

    let max_lanes = row_vm
        .input_lanes
        .len()
        .max(row_vm.output_lanes.len())
        .clamp(1, 6);
    let width = LANE_W * (max_lanes as f32 + 1.0);
    let mid_y = GRAPH_ROW_H * 0.5;
    let stroke_w = 1.4;

    let mut shape = Shape::new();

    // 1. Pass-through & converging input lanes
    let mut out_idx = 0usize;
    for (idx, lane) in row_vm.input_lanes.iter().enumerate() {
        let x_in = LANE_W * (idx as f32 + 1.0);
        if lane.id == row_vm.sha {
            if idx != circle_idx {
                let x_target = LANE_W * (circle_idx as f32 + 1.0);
                // Smooth curve from top of `x_in` into `mid_y` at `x_target`
                let mut pts = Vec::new();
                pts.push([x_in, 0.0]);
                let arc = sample_arc(
                    x_in - LANE_W,
                    0.0,
                    LANE_W,
                    0.0,
                    std::f32::consts::FRAC_PI_2,
                    8,
                );
                pts.extend(arc);
                pts.push([x_target, mid_y]);
                shape = shape.stroke_with(pts, false, stroke_w, LineCap::Round, lane.color);
            } else {
                out_idx += 1;
            }
        } else if out_idx < row_vm.output_lanes.len() && row_vm.output_lanes[out_idx].id == lane.id {
            if idx == out_idx {
                shape = shape.stroke_with(
                    vec![[x_in, 0.0], [x_in, GRAPH_ROW_H]],
                    false,
                    stroke_w,
                    LineCap::Round,
                    lane.color,
                );
            } else {
                let x_out = LANE_W * (out_idx as f32 + 1.0);
                let mut pts = vec![[x_in, 0.0], [x_in, 6.0]];
                pts.extend(sample_arc(
                    x_in - CURVE_R,
                    6.0,
                    CURVE_R,
                    0.0,
                    std::f32::consts::FRAC_PI_2,
                    6,
                ));
                pts.push([x_out + CURVE_R, mid_y]);
                pts.extend(sample_arc(
                    x_out + CURVE_R,
                    mid_y + CURVE_R,
                    CURVE_R,
                    -std::f32::consts::FRAC_PI_2,
                    -std::f32::consts::PI,
                    6,
                ));
                pts.push([x_out, GRAPH_ROW_H]);
                shape = shape.stroke_with(pts, false, stroke_w, LineCap::Round, lane.color);
            }
            out_idx += 1;
        }
    }

    // 2. Branch-out curves for merge secondary parents (parents[1..])
    for pid in row_vm.parent_ids.iter().skip(1) {
        if let Some(p_out_idx) = row_vm.output_lanes.iter().rposition(|l| &l.id == pid) {
            let p_col = row_vm.output_lanes[p_out_idx].color;
            let x_node = LANE_W * (circle_idx as f32 + 1.0);
            let x_parent = LANE_W * (p_out_idx as f32 + 1.0);
            let x_corner = LANE_W * (p_out_idx as f32);
            let mut pts = vec![[x_node, mid_y], [x_corner, mid_y]];
            pts.extend(sample_arc(
                x_corner,
                GRAPH_ROW_H,
                LANE_W,
                -std::f32::consts::FRAC_PI_2,
                0.0,
                8,
            ));
            pts.push([x_parent, GRAPH_ROW_H]);
            shape = shape.stroke_with(pts, false, stroke_w, LineCap::Round, p_col);
        }
    }

    // 3. Incoming top stem & outgoing bottom stem on the commit's own lane
    let cx = LANE_W * (circle_idx as f32 + 1.0);
    if let Some(in_i) = input_idx {
        shape = shape.stroke_with(
            vec![[cx, 0.0], [cx, mid_y]],
            false,
            stroke_w,
            LineCap::Round,
            row_vm.input_lanes[in_i].color,
        );
    }
    if !row_vm.parent_ids.is_empty() {
        shape = shape.stroke_with(
            vec![[cx, mid_y], [cx, GRAPH_ROW_H]],
            false,
            stroke_w,
            LineCap::Round,
            circle_color,
        );
    }

    // 4. Commit dot / Merge double-dot / HEAD ring
    if row_vm.is_head {
        shape = shape
            .fill_svg_with(
                &circle_svg_path(cx, mid_y, NODE_R + 1.8),
                FillRule::NonZero,
                circle_color,
            )
            .fill_svg_with(
                &circle_svg_path(cx, mid_y, NODE_R - 0.5),
                FillRule::NonZero,
                t.sidebar_bg,
            )
            .fill_svg_with(
                &circle_svg_path(cx, mid_y, 1.5),
                FillRule::NonZero,
                circle_color,
            );
    } else if row_vm.parent_ids.len() > 1 {
        shape = shape
            .fill_svg_with(
                &circle_svg_path(cx, mid_y, NODE_R + 1.0),
                FillRule::NonZero,
                circle_color,
            )
            .fill_svg_with(
                &circle_svg_path(cx, mid_y, NODE_R - 1.1),
                FillRule::NonZero,
                t.sidebar_bg,
            );
    } else {
        shape = shape.fill_svg_with(
            &circle_svg_path(cx, mid_y, NODE_R),
            FillRule::NonZero,
            circle_color,
        );
    }

    canvas(shape).size(width, GRAPH_ROW_H)
}

pub(super) fn view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let commits = &s.ws.git.recent_commits;
    let chevron = if s.ws.graph_open {
        &ic::CHEVRON_DOWN
    } else {
        &ic::CHEVRON_RIGHT
    };

    let hdr = row()
        .key("ws-git-history-toggle")
        .role("button")
        .w_full()
        .h(28.0)
        .px(10.0)
        .gap(5.0)
        .center_y()
        .justify_between()
        .hover(t.selection_subtle)
        .on_press(|s: &mut WatchmanState| s.ws.graph_open = !s.ws.graph_open)
        .child(
            row()
                .center_y()
                .gap(5.0)
                .child(
                    text("GRAPH")
                        .font(typo::section_title())
                        .color(t.content_muted),
                )
                .children((!commits.is_empty()).then(|| {
                    badge(t, commits.len().to_string(), t.content_faint)
                })),
        )
        .child(glass_icon(t, chevron, 12.0, t.content_faint));

    let mut sec = col().key("ws-git-graph-section").w_full().child(hdr);

    if s.ws.graph_open {
        if commits.is_empty() {
            sec = sec.child(
                col().px(10.0).py(8.0).child(
                    text("No commits yet")
                        .font(typo::small())
                        .color(t.content_faint),
                ),
            );
        } else {
            let vms = layout_git_graph(commits, t.accent);
            let mut rows_col = col().w_full().pb(4.0);
            for (idx, (commit, vm)) in commits.iter().zip(vms.iter()).enumerate() {
                let sha = commit.sha.clone();
                let short = commit.short_sha.clone();
                let subj = commit.subject.clone();
                let tip = format!(
                    "{} — {} ({}, {})",
                    commit.short_sha, commit.subject, commit.author, commit.relative_time
                );

                let graph_el = build_row_canvas(vm, t);
                let top_ref = vm
                    .refs
                    .iter()
                    .find(|r| r.color.is_some())
                    .or_else(|| vm.refs.first());

                let mut item = row()
                    .key(format!("git-commit-row-{idx}"))
                    .role("button")
                    .help(tip)
                    .w_full()
                    .h(GRAPH_ROW_H)
                    .pr(6.0)
                    .gap(4.0)
                    .center_y()
                    .clip_x()
                    .fill(Color::TRANSPARENT)
                    .hover(t.selection_subtle)
                    .on_press(move |s: &mut WatchmanState| {
                        s.open_git_commit_diff(sha.clone(), short.clone(), subj.clone());
                    })
                    .child(graph_el)
                    .child(
                        el().grow(1.0).min_w(0.0).clip_x().child(
                            text(if commit.subject.is_empty() {
                                commit.short_sha.clone()
                            } else {
                                commit.subject.clone()
                            })
                            .font(if vm.is_head {
                                typo::label()
                            } else {
                                typo::small()
                            })
                            .color(if vm.is_head {
                                t.content
                            } else {
                                t.content_secondary
                            })
                            .truncate(),
                        ),
                    );

                if let Some(rf) = top_ref {
                    let ref_col = rf.color.unwrap_or(t.accent);
                    item = item.child(
                        row()
                            .max_w(78.0)
                            .px(4.5)
                            .py(1.0)
                            .gap(2.5)
                            .center_y()
                            .radius(dim::RADIUS_BADGE)
                            .clip_rounded(dim::RADIUS_BADGE)
                            .fill(ref_col.alpha(0.18))
                            .border(t.hair, ref_col.alpha(0.35))
                            .children((rf.kind == "local").then(|| {
                                glass_icon(t, &ic::GIT_BRANCH, 9.5, ref_col)
                            }))
                            .child(
                                el().min_w(0.0).child(
                                    text(rf.name.clone())
                                        .font(typo::badge())
                                        .color(ref_col)
                                        .truncate(),
                                ),
                            ),
                    );
                }

                if !vm.is_head {
                    let cp_sha = commit.sha.clone();
                    item = item.child(watchman_kit::icon_button(
                        t,
                        format!("git-cp-{}", commit.short_sha),
                        &ic::GIT_PULL_REQUEST,
                        "Cherry-pick this commit onto current branch",
                        16.0,
                        false,
                        false,
                        move |s: &mut WatchmanState| s.git_cherry_pick_commit(cp_sha.clone()),
                    ));
                }

                rows_col = rows_col.child(item);
            }
            sec = sec.child(rows_col.h(198.0).scroll(ScrollSpec::default()));
        }
    }

    sec
}
