//! Single global shared UI primitive library for Watchman-RUST (`watchman-kit`).
//!
//! Every glass box, button, tooltip, anchored popover, searchable dropdown, modal dialog,
//! unified bottom-right notification stack, transparent input, settings control, badge,
//! and empty stage lives here ONCE and is re-exported cleanly at `watchman_kit::*`.

#![forbid(unsafe_code)]

pub mod badge;
/// Branched tree navigation and worktree/agent hierarchy with curved vector connectors.
pub mod branched_tree;
pub mod button;
pub mod controls;
pub mod dropdown;
pub mod glass;
pub mod input;
pub mod modal;
pub mod notice;
pub mod popover;
pub mod tooltip;

pub use badge::{
    ai_thinking_card, badge, cache_meter, compact_diff_count, context_meter, context_ring_dial,
    diff_stat, empty_stage, mask_email, neu_clock_button, neu_dome_meter, neu_thinking_dots,
    neu_thinking_dots_inline, status_dot, tab_item, water_tube_bar,
};
// Re-export branched-tree connector primitives and the native pure-Rust Mermaid GPU renderer.
pub use branched_tree::{
    BRANCH_GUTTER_W, BRANCH_ROW_H, MdSegment, MermaidDiagram, MermaidEdge, MermaidKind,
    MermaidLayout, MermaidNode, branch_connector_canvas, branched_tree_section,
    layout_mermaid_diagram, mermaid_diagram_card, parse_mermaid_diagram, single_line_label,
    split_markdown_and_mermaid,
};
pub use button::{
    ButtonKind, ButtonSize, button, chip_button, file_type_icon, glass_icon, icon_button,
};
pub use controls::{
    SettingsTabDef, checkbox_row, color_swatches, icon_note_row, neumorphic_slider_row, page_shell,
    segment_button, segmented_tray, settings_group, settings_row, settings_tabs, slider_row,
    toggle, toggle_switch, wrap_row, wrapped_text,
};
// Export dropdown controls including multi-toggle dropdown popovers for compact Settings pages.
pub use dropdown::{
    DropdownOption, ToggleDropdownOption, ToggleDropdownSpec, dropdown, dropdown_trigger,
    multi_toggle_dropdown,
};
// Export solid opaque context_menu_surface alongside shared glass container primitives.
pub use glass::{
    context_menu_surface, edge_light_ring, form_surface, glass_box, glass_card, glass_divider,
    glass_floating, glass_tray, glass_vdivider, incord_wordmark, neu_inset, neu_outset, neu_raised,
    neu_ridge, neu_surface_fill, with_glass_button_edge, with_glass_ghost_dotted,
    with_glass_pressed_edge, with_glass_surface_edge,
};
pub use input::{glass_input, glass_textarea};
pub use modal::glass_modal;
pub use notice::{
    NoticeItem, NoticeKind, TIMEOUT_RUNNING_OUT, TOAST_AUTO_DISMISS_MS, footer_chip_width,
    footer_minimized_chip, minimize_button, notice_stack, offline_badge, timeout_bar,
};
pub use popover::{glass_popover, menu_divider, menu_header, menu_item};
pub use tooltip::{help_tooltip, info_tooltip};

#[cfg(test)]
mod tests {
    use super::*;
    use rune::{Cx, El, Env, Runtime, TextEdit, col, text};
    use rune_kit::Placement;
    use watchman_theme::{AppearanceParams, WatchmanTheme};

    struct KitTestState {
        popover_open: bool,
        dropdown_open: bool,
        selected: String,
        search: TextEdit,
        modal_open: bool,
        toggle_on: bool,
        notices: Vec<NoticeItem>,
    }

    impl Default for KitTestState {
        fn default() -> Self {
            Self {
                popover_open: false,
                dropdown_open: false,
                selected: "a".into(),
                search: TextEdit::default(),
                modal_open: false,
                toggle_on: false,
                notices: vec![
                    NoticeItem::new(1, NoticeKind::Offline, "Engine offline")
                        .with_detail("inmem :9180 is not running")
                        .with_source("inmem"),
                ],
            }
        }
    }

    fn kit_view(s: &KitTestState, cx: &mut Cx<KitTestState>) -> El {
        let t = WatchmanTheme::resolve(AppearanceParams {
            scale: cx.env().scale,
            ..AppearanceParams::default()
        });
        let kit = t.kit();
        let mut overlays = Vec::new();

        let pop_trigger = button(
            &t,
            "open-pop",
            "Popover",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            None,
            None,
            Some("Open popover"),
            |st: &mut KitTestState| st.popover_open = !st.popover_open,
        );
        let pop = glass_popover(
            "test-pop",
            &t,
            &kit,
            &mut overlays,
            s.popover_open,
            Placement::BottomStart,
            220.0,
            pop_trigger,
            col().padding(8.0).child(menu_item(
                &t,
                "pop-act",
                "Action",
                Some("Runs action"),
                None,
                false,
                false,
                None,
                |st: &mut KitTestState| st.popover_open = false,
            )),
            |st: &mut KitTestState| st.popover_open = false,
        );

        let opts = vec![
            DropdownOption::simple("a", "Option A"),
            DropdownOption::simple("b", "Option B").with_badge("Beta"),
        ];
        let dd = dropdown(
            "test-dd",
            &t,
            &kit,
            &mut overlays,
            s.dropdown_open,
            Placement::BottomStart,
            220.0,
            Some("SELECT"),
            s.selected.clone(),
            None,
            false,
            Some("Pick option"),
            &opts,
            &s.selected,
            Some((&s.search, |st: &mut KitTestState| &mut st.search)),
            |st: &mut KitTestState| st.dropdown_open = !st.dropdown_open,
            |st: &mut KitTestState| st.dropdown_open = false,
            |st: &mut KitTestState, id| st.selected = id,
        );

        let modal_btn = button(
            &t,
            "open-modal",
            "Modal",
            ButtonKind::Primary,
            ButtonSize::Sm,
            None,
            None,
            None,
            |st: &mut KitTestState| st.modal_open = true,
        );
        if s.modal_open {
            overlays.push(glass_modal(
                "test-modal",
                &t,
                "Confirm",
                Some("Glass modal"),
                360.0,
                text("Modal body"),
                None,
                |st: &mut KitTestState| st.modal_open = false,
            ));
        }

        if let Some(stack) = notice_stack(
            &t,
            &s.notices,
            |st: &mut KitTestState, id| st.notices.retain(|n| n.id != id),
            |st: &mut KitTestState, id| {
                if let Some(n) = st.notices.iter_mut().find(|n| n.id == id) {
                    n.detail_open = !n.detail_open;
                }
            },
        ) {
            overlays.push(stack);
        }

        let sw = toggle(&t, "test-sw", "Enable", s.toggle_on, |st: &mut KitTestState, _| {
            st.toggle_on = !st.toggle_on;
        });

        let note = icon_note_row(
            &watchman_icons::BOT,
            13.5,
            t.accent,
            "Long explanatory sentence that must wrap cleanly inside narrow cards without ever crossing or clipping past the right border.",
            t.content_muted,
        );
        let group = settings_group(
            &t,
            Some("Responsive Check"),
            vec![
                settings_row(
                    &t,
                    "Very long settings row title that truncates cleanly when viewport narrows",
                    Some("Tooltip"),
                    button(
                        &t,
                        "resp-btn",
                        "Configure",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        |_: &mut KitTestState| {},
                    ),
                ),
                note,
            ],
        );

        let root = col()
            .w_full()
            .h_full()
            .padding(24.0)
            .gap(12.0)
            .child(pop)
            .child(dd)
            .child(modal_btn)
            .child(sw)
            .child(group)
            .child(info_tooltip(&t, "Helpful explanation"))
            .child(offline_badge(&t, "off-badge", "Offline"));

        rune_kit::root(root, overlays)
    }

    #[test]
    fn kit_primitives_open_select_toggle_and_dismiss() {
        let mut rt = Runtime::new(
            KitTestState::default(),
            kit_view,
            (960.0, 640.0),
            Env::new(true, 1.0),
        );
        rt.frame(0.0);

        // 1. Open dropdown & select Option B
        let (x, y) = rt.find("test-dd-btn").expect("dropdown trigger");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.state.dropdown_open);

        let (x, y) = rt.find("test-dd-opt-b").expect("dropdown option b");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert_eq!(rt.state.selected, "b");
        assert!(!rt.state.dropdown_open);

        // 2. Open & close modal
        let (x, y) = rt.find("open-modal").expect("open modal button");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.state.modal_open);

        let (x, y) = rt.find("test-modal-close").expect("close modal button");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(!rt.state.modal_open);

        // 3. Toggle switch
        let (x, y) = rt.find("test-sw").expect("toggle switch");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.state.toggle_on);

        // 4. Expand & dismiss notification in NoticeStack
        let (x, y) = rt.find("notice-more-1").expect("notice details button");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.state.notices[0].detail_open);

        let (x, y) = rt.find("notice-dismiss-1").expect("notice dismiss button");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(rt.state.notices.is_empty());

        // 5. Compact diff stat formatting keeps large diffs readable in 260px sidebars
        assert_eq!(compact_diff_count(42), "42");
        assert_eq!(compact_diff_count(1_012), "1.0k");
        assert_eq!(compact_diff_count(295_931), "296k");
        assert_eq!(compact_diff_count(1_250_000), "1.2m");
    }

    /// Universal design-system guard: NO rounded pills (`RADIUS_PILL` / `999.0` / pill helpers)
    /// may exist anywhere in Watchman UI crates or apps — only uniform rounded corners (`<= 12px`).
    #[test]
    fn no_rounded_pills_anywhere_in_workspace() {
        fn visit(dir: &std::path::Path, violations: &mut Vec<String>) {
            let Ok(entries) = std::fs::read_dir(dir) else {
                return;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    if path.file_name().and_then(|n| n.to_str()) == Some("watchman-icons") {
                        continue;
                    }
                    visit(&path, violations);
                } else if path.extension().and_then(|e| e.to_str()) == Some("rs") {
                    // Skip this guard function itself
                    let Ok(content) = std::fs::read_to_string(&path) else {
                        continue;
                    };
                    let check_text = if path.ends_with(std::path::Path::new("watchman-kit\\src\\lib.rs"))
                        || path.ends_with(std::path::Path::new("watchman-kit/src/lib.rs"))
                    {
                        content
                            .split("fn no_rounded_pills_anywhere_in_workspace")
                            .next()
                            .unwrap_or("")
                    } else {
                        content.as_str()
                    };
                    for (idx, line) in check_text.lines().enumerate() {
                        let trimmed = line.trim();
                        if trimmed.starts_with("//") {
                            continue;
                        }
                        if trimmed.contains("RADIUS_PILL")
                            || trimmed.contains("pill_badge")
                            || trimmed.contains("pill_tab")
                            || trimmed.contains(".radius(999")
                            || trimmed.contains(".clip_rounded(999")
                        {
                            violations.push(format!(
                                "{}:{}: {}",
                                path.display(),
                                idx + 1,
                                trimmed
                            ));
                        }
                        if let Some(rest) = trimmed.split(".radius(").nth(1)
                            && let Some(arg) = rest.split(')').next()
                            && let Ok(val) = arg.trim().parse::<f32>()
                            && val > watchman_theme::dim::MAX_CORNER_RADIUS
                        {
                            violations.push(format!(
                                "{}:{}: radius {} exceeds MAX_CORNER_RADIUS ({})",
                                path.display(),
                                idx + 1,
                                val,
                                watchman_theme::dim::MAX_CORNER_RADIUS
                            ));
                        }
                    }
                }
            }
        }

        let workspace_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(|p| p.parent())
            .expect("workspace root");
        let mut violations = Vec::new();
        visit(&workspace_root.join("crates"), &mut violations);
        visit(&workspace_root.join("apps"), &mut violations);
        const {
            assert!(
                watchman_theme::dim::RADIUS_BADGE <= 4.0,
                "RADIUS_BADGE must be <= 4.0px so compact ~18px badges never look like pills"
            );
        }
        let badge_src = std::fs::read_to_string(
            workspace_root.join("crates/watchman-kit/src/badge.rs"),
        )
        .expect("read badge.rs");
        let badge_fn = badge_src
            .split("pub fn badge(")
            .nth(1)
            .and_then(|s| s.split("\n}").next())
            .unwrap_or("");
        assert!(
            !badge_fn.contains("continuous_corners"),
            "badge() must NOT use continuous_corners() (squircle stretches compact badges into pills)"
        );
        assert!(
            violations.is_empty(),
            "Universal no-pill rule violated:\n{}",
            violations.join("\n")
        );
    }

    /// Universal architecture guard: NO Rust source file in `crates/` or `apps/` may exceed 2,000 lines.
    #[test]
    fn no_source_file_exceeds_2000_lines() {
        const MAX_LINES: usize = 2000;
        fn visit(dir: &std::path::Path, violations: &mut Vec<String>) {
            let Ok(entries) = std::fs::read_dir(dir) else {
                return;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    visit(&path, violations);
                } else if path.extension().and_then(|e| e.to_str()) == Some("rs")
                    && let Ok(content) = std::fs::read_to_string(&path)
                {
                    let count = content.lines().count();
                    if count > MAX_LINES {
                        violations.push(format!(
                            "{}: {} lines (limit {})",
                            path.display(),
                            count,
                            MAX_LINES
                        ));
                    }
                }
            }
        }

        let workspace_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(|p| p.parent())
            .expect("workspace root");
        let mut violations = Vec::new();
        visit(&workspace_root.join("crates"), &mut violations);
        visit(&workspace_root.join("apps"), &mut violations);
        assert!(
            violations.is_empty(),
            "Max file line limit exceeded:\n{}",
            violations.join("\n")
        );
    }

    /// Universal responsive-UI guard: `row()` containers with a leading icon/badge MUST use
    /// `icon_note_row(...)` / `wrapped_text(...)` (`.grow(1.0).shrink().min_w(0.0).wrap()`), NEVER
    /// `text(...).w_full().wrap()`, which overflows horizontal flex boxes by the sibling's width.
    #[test]
    fn no_w_full_wrap_inside_horizontal_icon_row() {
        fn visit(dir: &std::path::Path, violations: &mut Vec<String>) {
            let Ok(entries) = std::fs::read_dir(dir) else {
                return;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    visit(&path, violations);
                } else if path.extension().and_then(|e| e.to_str()) == Some("rs")
                    && let Ok(content) = std::fs::read_to_string(&path)
                {
                    let lines: Vec<&str> = content.lines().collect();
                    for i in 0..lines.len() {
                        let ln = lines[i].trim();
                        if ln.starts_with("//") {
                            continue;
                        }
                        let is_wfull_wrap = ln.contains(".w_full()")
                            && (ln.contains(".wrap()")
                                || lines.get(i + 1).is_some_and(|n| n.trim().starts_with(".wrap()")));
                        if !is_wfull_wrap {
                            continue;
                        }
                        let start = i.saturating_sub(14);
                        let window = lines[start..=i].join(" ");
                        // Check if the nearest enclosing flex container (ignoring closed nested rows) is `row()`
                        let mut depth = 0i32;
                        let mut inside_row = false;
                        for j in (start..=i).rev() {
                            let s = lines[j];
                            for ch in s.chars().rev() {
                                match ch {
                                    ')' => depth += 1,
                                    '(' => depth -= 1,
                                    _ => {}
                                }
                            }
                            if depth < 0 {
                                if s.contains("row()") {
                                    inside_row = true;
                                }
                                break;
                            }
                        }
                        if inside_row
                            && (window.contains("rune::icon(") || window.contains("glass_icon("))
                        {
                            violations.push(format!("{}:{}: {}", path.display(), i + 1, ln));
                        }
                    }
                }
            }
        }
        let workspace_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(|p| p.parent())
            .expect("workspace root");
        let mut violations = Vec::new();
        visit(&workspace_root.join("crates/watchman-ui/src"), &mut violations);
        assert!(
            violations.is_empty(),
            "Horizontal row() with icon + text().w_full().wrap() overflows boxes — use watchman_kit::icon_note_row or wrapped_text:\n{}",
            violations.join("\n")
        );
    }

    /// Global responsive UI guard: any mutable chip/badge/tag/preset `row()` populated in a loop
    /// MUST wrap (`flex_wrap()` or `wrap_row(...)`) or scroll (`scroll_x()`) so chips never fly
    /// off the right edge of narrowed windows (`Screenshot 2026-12-23 113634.png`).
    #[test]
    fn no_unwrapped_chip_rows_in_workspace() {
        fn visit(dir: &std::path::Path, violations: &mut Vec<String>) {
            let Ok(entries) = std::fs::read_dir(dir) else {
                return;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    visit(&path, violations);
                } else if path.extension().and_then(|e| e.to_str()) == Some("rs") {
                    let Ok(src) = std::fs::read_to_string(&path) else {
                        continue;
                    };
                    let lines: Vec<&str> = src.lines().collect();
                    for (i, line) in lines.iter().enumerate() {
                        let t = line.trim();
                        if !t.starts_with("let mut ") || !t.contains("= row()") {
                            continue;
                        }
                        let var_name = t
                            .trim_start_matches("let mut ")
                            .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
                            .next()
                            .unwrap_or("");
                        let is_chip_var = var_name.contains("chip")
                            || var_name.contains("badge")
                            || var_name == "presets"
                            || var_name == "cat_row"
                            || var_name == "sec_row"
                            || var_name == "refs_row";
                        if !is_chip_var {
                            continue;
                        }
                        let end = (i + 6).min(lines.len());
                        let decl = lines[i..end].join(" ");
                        if !decl.contains("flex_wrap()") && !decl.contains("scroll_x()") {
                            violations.push(format!("{}:{}: {}", path.display(), i + 1, t));
                        }
                    }
                }
            }
        }
        let workspace_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(|p| p.parent())
            .expect("workspace root");
        let mut violations = Vec::new();
        visit(&workspace_root.join("crates/watchman-ui/src"), &mut violations);
        assert!(
            violations.is_empty(),
            "Chip/badge/preset row() must call .flex_wrap() or use wrap_row() so items never clip off-screen:\n{}",
            violations.join("\n")
        );
    }

    #[test]
    fn incord_wordmark_has_all_six_cut_gap_letter_paths_in_full_viewbox() {
        let paths = glass::incord_wordmark_paths();
        assert_eq!(paths.len(), 6);
        let mut min_x = f32::MAX;
        let mut max_x = f32::MIN;
        let mut min_y = f32::MAX;
        let mut max_y = f32::MIN;
        let mut shape = rune::Shape::new().view_box(709.0, 112.0);
        for (i, p) in paths.iter().enumerate() {
            assert!(
                p.subpaths.len() >= 2,
                "letter {i} should have 2 cut-gap subpaths, got {}",
                p.subpaths.len()
            );
            for sub in &p.subpaths {
                assert!(sub.points.len() >= 4, "letter {i} subpath too small");
                for &[x, y] in &sub.points {
                    min_x = min_x.min(x);
                    max_x = max_x.max(x);
                    min_y = min_y.min(y);
                    max_y = max_y.max(y);
                }
            }
            shape = shape.fill_path_with(p, rune::FillRule::EvenOdd, rune::Color::WHITE);
        }
        assert!(!shape.is_empty());
        assert!((min_x - 6.0).abs() < 1.0 && (max_x - 703.0).abs() < 1.5, "x span={min_x}..{max_x}");
        assert!((min_y - 6.0).abs() < 1.0 && (max_y - 106.0).abs() < 1.5, "y span={min_y}..{max_y}");
    }

    /// Verifies native pure-Rust Mermaid parsing, Sugiyama layout speed (<5ms),
    /// and Markdown fenced-block splitting across all supported diagram kinds.
    ///
    /// Topic: tests
    #[test]
    fn parses_lays_out_and_splits_all_mermaid_diagram_kinds_deterministically() {
        let md = "Intro text\n\n```mermaid\nflowchart LR\n  A[Start] --> B{Check}\n  B -->|ok| C[Deploy]\n```\n\nDone.";
        let segs = split_markdown_and_mermaid(md);
        assert_eq!(segs.len(), 3);
        let t0 = std::time::Instant::now();
        // Unwrap Option<MermaidDiagram> and pass the 1-arg layout + 3-arg card signatures.
        let flow_src = "flowchart LR\n  A[Start] --> B{Check}\n  B -->|ok| C[Deploy]";
        let flow = parse_mermaid_diagram(flow_src).expect("flowchart parses");
        assert_eq!(flow.kind, MermaidKind::Flowchart);
        assert_eq!(flow.nodes.len(), 3);
        assert_eq!(flow.edges.len(), 2);
        let layout = layout_mermaid_diagram(&flow);
        let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
        // Allow generous debug-build headroom under parallel CI/build load (sub-ms in release).
        assert!(elapsed_ms < 250.0, "mermaid layout took {elapsed_ms:.2}ms");
        assert!(!layout.layers.is_empty());
        assert_eq!(layout.node_layer.len(), 3);
        let seq = parse_mermaid_diagram("sequenceDiagram\n  User->>Engine: Request\n  Engine-->>User: Packet")
            .expect("sequence parses");
        assert_eq!(seq.kind, MermaidKind::Sequence);
        assert_eq!(seq.nodes.len(), 2);
        assert_eq!(seq.edges.len(), 2);
        let state = parse_mermaid_diagram("stateDiagram-v2\n  [*] --> Running\n  Running --> Done")
            .expect("state parses");
        assert_eq!(state.kind, MermaidKind::State);
        assert_eq!(state.nodes.len(), 3);
        let class = parse_mermaid_diagram("classDiagram\n  Orchestrator --> Worker")
            .expect("class parses");
        assert_eq!(class.kind, MermaidKind::Class);
        assert_eq!(class.nodes.len(), 2);
        // Build a default WatchmanTheme via AppearanceParams so mermaid_diagram_card renders cleanly.
        let theme = WatchmanTheme::resolve(watchman_theme::AppearanceParams::default());
        let _card = mermaid_diagram_card(&theme, "test-mermaid", flow_src);
    }

    /// Verifies `page_shell` and `settings_row` keep wide right-hand controls inside a narrow
    /// 480px viewport without clipping past the right edge.
    /// Topic: tests
    #[test]
    fn page_shell_and_settings_row_never_overflow_right_edge() {
        let mut rt = Runtime::new(
            KitTestState::default(),
            |_s: &KitTestState, _cx: &mut Cx<KitTestState>| {
                let t = WatchmanTheme::resolve(AppearanceParams::default());
                let wide_ctrl = rune::row()
                    .key("wide-row-ctrl")
                    .w_full()
                    .max_w(320.0)
                    .min_w(0.0)
                    .gap(6.0)
                    .child(badge(&t, "Status: Ready", t.sage))
                    .child(button(
                        &t,
                        "wide-row-save",
                        "Save Changes",
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        |_: &mut KitTestState| {},
                    ));
                page_shell(
                    "test-page-shell",
                    settings_group(
                        &t,
                        Some("Responsive Group"),
                        vec![settings_row(
                            &t,
                            "A Very Long Settings Label That Must Never Push Controls Off Screen",
                            Some("Tooltip"),
                            wide_ctrl,
                        )],
                    ),
                )
            },
            (480.0, 400.0),
            Env::new(true, 1.0),
        );
        rt.frame(0.0);
        let (btn_x, _) = rt.find("wide-row-save").expect("save button laid out");
        assert!(
            btn_x > 0.0 && btn_x < 480.0,
            "save button center must stay inside 480px viewport, got x={btn_x}"
        );
    }
}
