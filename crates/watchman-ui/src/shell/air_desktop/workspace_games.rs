//! Center-column panels of the Watchman AI Desktop:
//! - **Workspace** (`Home | Chat | Browser | Terminal` switcher, animated Watchman ceramic relief
//!   mask + `"How can I help?"` + frosted `"Ask Watchman..."` voice/text bar)
//! - **Game Lounge** (playable CPU / AI games carousel with pure-Rust GPU vector glass Chess board,
//!   Sudoku, Solitaire & Arcade quick-launch tiles)

#![forbid(unsafe_code)]

use rune::{Color, El, Key, LineCap, Path, Shape, TextStyle, canvas, col, el, row, text};
use rune_kit::Kit;
use watchman_icons as ic;
use watchman_kit::{glass_icon, glass_input};
use watchman_theme::{WatchmanTheme, typo};

use crate::pages::workspace::watchman_mask;
use crate::state::WatchmanState;

use super::{AirDesktopPanel, AirPalette, air_panel_card};

pub fn workspace_card(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    pal: &AirPalette,
    slot_idx: usize,
    compact: bool,
) -> El {
    let tab = s.phase7.air_desktop.workspace_tab;
    let page_badge = match tab {
        1 => "Chat",
        2 => "Browser",
        3 => "Terminal",
        4 => "Notes",
        5 => "Projects",
        _ => "Home",
    };
    let page_pill = el()
        .px(10.0)
        .py(3.5)
        .radius(12.0)
        .fill(pal.pill_fill)
        .border(1.0, pal.pill_border)
        .child(text(page_badge).font(typo::badge()).color(pal.ink_sub));

    let body = match tab {
        1 => workspace_chat_preview(s, t, kit, pal),
        2 => workspace_browser_preview(pal, t),
        3 => workspace_terminal_preview(pal, t),
        4 => workspace_notes_preview(s, pal, t),
        5 => workspace_projects_preview(s, pal, t),
        _ => workspace_home_stage(s, t, kit, pal, compact),
    };

    air_panel_card(
        s,
        t,
        pal,
        slot_idx,
        AirDesktopPanel::Workspace,
        &ic::PANEL_TOP,
        Some(page_pill),
        None,
        body,
    )
}

fn workspace_notes_preview(s: &WatchmanState, pal: &AirPalette, t: &WatchmanTheme) -> El {
    let notes: Vec<_> = s.host.notes.iter().filter(|n| !n.archived).collect();
    let count = notes.len();
    let mut list = col().w_full().min_w(0.0).gap(6.0);
    for note in notes.into_iter().take(4) {
        list = list.child(
            row()
                .w_full()
                .px(10.0)
                .py(7.0)
                .radius(10.0)
                .fill(pal.inner_fill)
                .border(1.0, pal.inner_border)
                .center_y()
                .justify_between()
                .child(
                    text(note.title.clone())
                        .font(typo::small())
                        .color(pal.ink)
                        .truncate(),
                )
                .child(glass_icon(t, &ic::FILE, 12.0, pal.ink_muted)),
        );
    }
    if count == 0 {
        list = list.child(
            text("No notes yet — dictate or ask Watchman to save a note.")
                .font(typo::small())
                .color(pal.ink_muted),
        );
    }
    col()
        .w_full()
        .h_full()
        .gap(8.0)
        .child(
            text(format!("Pages & Notes · {count} saved"))
                .font(typo::badge())
                .color(pal.ink_sub),
        )
        .child(list)
}

fn workspace_projects_preview(s: &WatchmanState, pal: &AirPalette, t: &WatchmanTheme) -> El {
    let mut list = col().w_full().min_w(0.0).gap(6.0);
    for proj in s.engine.projects.iter().take(4) {
        list = list.child(
            row()
                .w_full()
                .px(10.0)
                .py(7.0)
                .radius(10.0)
                .fill(pal.inner_fill)
                .border(1.0, pal.inner_border)
                .center_y()
                .justify_between()
                .gap(8.0)
                .child(
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(glass_icon(t, &ic::FOLDER, 13.0, pal.ink_sub))
                        .child(text(proj.name.clone()).font(typo::small()).color(pal.ink).truncate()),
                )
                .child(
                    text(proj.branch.clone())
                        .font(typo::badge())
                        .color(pal.ink_muted),
                ),
        );
    }
    if s.engine.projects.is_empty() {
        list = list.child(
            text("No registered projects yet — say \"Start a new project\".")
                .font(typo::small())
                .color(pal.ink_muted),
        );
    }
    col()
        .w_full()
        .h_full()
        .gap(8.0)
        .child(
            text(format!("Workspaces · {} projects", s.engine.projects.len()))
                .font(typo::badge())
                .color(pal.ink_sub),
        )
        .child(list)
}

fn workspace_home_stage(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    pal: &AirPalette,
    compact: bool,
) -> El {
    let mask_sz = if compact { 96.0 } else { 152.0 };
    let voice_on = s.phase7.air_desktop.voice_operator_listening;

    let prompt_bar = row()
        .key("air-ws-ask-bar")
        .w_full()
        .max_w(480.0)
        .px(8.0)
        .py(5.0)
        .radius(12.0)
        .clip_rounded(12.0)
        .fill(pal.pill_active)
        .border(1.0, pal.card_border)
        .center_y()
        .gap(6.0)
        .child(
            el().grow(1.0)
                .min_w(0.0)
                .on_key(|st: &mut WatchmanState, ev, _| {
                    if ev.key == Key::Enter {
                        submit_air_ask(st);
                        return true;
                    }
                    false
                })
                .child(glass_input(
                    t,
                    kit,
                    "air-ws-ask-input",
                    &s.phase7.air_desktop.ask_input,
                    "Ask Watchman…",
                    Some(&ic::MESSAGE_SQUARE),
                    |st: &mut WatchmanState| &mut st.phase7.air_desktop.ask_input,
                )),
        )
        .child(
            el().key("air-ws-ask-mic")
                .role("button")
                .label("Speak command to Watchman")
                .size(30.0, 30.0)
                .center()
                .radius(12.0)
                .hover(pal.pill_fill)
                .on_press(|st: &mut WatchmanState| {
                    st.phase7.air_desktop.voice_operator_listening =
                        !st.phase7.air_desktop.voice_operator_listening;
                })
                .child(glass_icon(
                    t,
                    if voice_on { &ic::MIC } else { &ic::MIC_OFF },
                    14.5,
                    if voice_on { t.accent } else { pal.ink_muted },
                )),
        )
        .child(
            el().key("air-ws-ask-send")
                .role("button")
                .label("Send to Watchman")
                .size(30.0, 30.0)
                .center()
                .radius(12.0)
                .fill(pal.ink.alpha(0.16))
                .border(1.0, pal.card_border)
                .hover(pal.ink.alpha(0.24))
                .on_press(submit_air_ask)
                .child(glass_icon(t, &ic::SEND, 13.5, pal.ink)),
        );

    col()
        .key("air-ws-home-stage")
        .w_full()
        .h_full()
        .center()
        .gap(12.0)
        .child(watchman_mask::watchman_relief_mask_view(
            t,
            s.thinking_anim_secs,
            mask_sz,
        ))
        .child(
            text("How can I help?")
                .font(TextStyle::new(26.0, 350.0))
                .color(pal.ink),
        )
        .child(prompt_bar)
}

fn submit_air_ask(st: &mut WatchmanState) {
    let q = st.phase7.air_desktop.ask_input.text.trim().to_string();
    if q.is_empty() {
        return;
    }
    st.phase7.air_desktop.last_companion_note = q;
    st.phase7.air_desktop.ask_input.text.clear();
}

fn workspace_chat_preview(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, pal: &AirPalette) -> El {
    col()
        .w_full()
        .h_full()
        .justify_between()
        .gap(10.0)
        .child(
            col()
                .w_full()
                .gap(8.0)
                .child(
                    el().w_full()
                        .padding(10.0)
                        .radius(12.0)
                        .fill(pal.inner_fill)
                        .border(1.0, pal.inner_border)
                        .child(
                            text("Coding & Chat workspace — ready to wire directly to your live Watchman sessions in Phase 2.")
                                .font(typo::small())
                                .color(pal.ink_sub)
                                .wrap(),
                        ),
                )
                .child(
                    el().w_full()
                        .padding(10.0)
                        .radius(12.0)
                        .fill(pal.pill_fill)
                        .border(1.0, pal.inner_border)
                        .child(
                            text(format!(
                                "Last command: {}",
                                s.phase7.air_desktop.last_companion_note
                            ))
                            .font(typo::small())
                            .color(pal.ink)
                            .wrap(),
                        ),
                ),
        )
        .child(glass_input(
            t,
            kit,
            "air-ws-chat-input",
            &s.phase7.air_desktop.ask_input,
            "Ask an agent to code, research, or run computer-use…",
            Some(&ic::MESSAGE_SQUARE),
            |st: &mut WatchmanState| &mut st.phase7.air_desktop.ask_input,
        ))
}

fn workspace_browser_preview(pal: &AirPalette, t: &WatchmanTheme) -> El {
    col()
        .w_full()
        .h_full()
        .gap(8.0)
        .child(
            row()
                .w_full()
                .px(10.0)
                .py(6.0)
                .radius(12.0)
                .fill(pal.inner_fill)
                .border(1.0, pal.inner_border)
                .center_y()
                .gap(7.0)
                .child(glass_icon(t, &ic::GLOBE, 13.5, pal.ink_muted))
                .child(
                    text("watchman://browser · Operator web view")
                        .font(typo::mono())
                        .color(pal.ink_sub)
                        .truncate(),
                ),
        )
        .child(
            el().grow(1.0)
                .w_full()
                .radius(12.0)
                .fill(pal.inner_fill)
                .border(1.0, pal.inner_border)
                .center()
                .child(
                    text("Watchman Browser surface (Phase 2 wires live browser tabs)")
                        .font(typo::small())
                        .color(pal.ink_muted),
                ),
        )
}

fn workspace_terminal_preview(pal: &AirPalette, t: &WatchmanTheme) -> El {
    col()
        .w_full()
        .h_full()
        .padding(12.0)
        .radius(12.0)
        .fill(if pal.dark {
            Color::srgba_u8(10, 12, 16, 180)
        } else {
            Color::srgba_u8(236, 240, 246, 165)
        })
        .border(1.0, pal.inner_border)
        .gap(6.0)
        .child(
            row()
                .center_y()
                .gap(6.0)
                .child(glass_icon(t, &ic::TERMINAL, 13.0, pal.ink_sub))
                .child(
                    text("watchman-term · voice & agent shell")
                        .font(typo::mono())
                        .color(pal.ink_sub),
                ),
        )
        .child(
            text("$ ready — Phase 2 embeds your live Watchman PTY terminal here.")
                .font(typo::mono())
                .color(pal.ink_muted)
                .wrap(),
        )
}

pub fn game_lounge_card(
    s: &WatchmanState,
    t: &WatchmanTheme,
    pal: &AirPalette,
    slot_idx: usize,
    compact: bool,
) -> El {
    let idx = s.phase7.air_desktop.game_idx % 4;
    let vs_ai = s.phase7.air_desktop.game_vs_ai;
    let game_names = ["Chess", "Sudoku", "Solitaire", "Arcade Pool"];

    let controls = row()
        .center_y()
        .gap(6.0)
        .child(
            el().key("air-game-mode-btn")
                .role("button")
                .label("Switch CPU or AI opponent")
                .px(8.0)
                .py(3.0)
                .radius(10.0)
                .fill(pal.pill_fill)
                .border(1.0, pal.pill_border)
                .hover(pal.pill_active)
                .on_press(|st: &mut WatchmanState| {
                    st.phase7.air_desktop.game_vs_ai = !st.phase7.air_desktop.game_vs_ai;
                })
                .child(
                    text(if vs_ai { "vs AI" } else { "vs CPU" })
                        .font(typo::badge())
                        .color(pal.ink),
                ),
        )
        .child(
            el().key("air-game-prev")
                .role("button")
                .label("Previous game")
                .size(22.0, 22.0)
                .center()
                .radius(11.0)
                .hover(pal.pill_active)
                .on_press(|st: &mut WatchmanState| {
                    st.phase7.air_desktop.game_idx =
                        (st.phase7.air_desktop.game_idx + 3) % 4;
                })
                .child(glass_icon(t, &ic::CHEVRON_LEFT, 13.0, pal.ink_sub)),
        )
        .child(
            row().center_y().gap(4.0).children((0..4).map(|d| {
                el().size(if d == idx { 6.0 } else { 4.5 }, if d == idx { 6.0 } else { 4.5 })
                    .radius(3.0)
                    .fill(if d == idx {
                        pal.ink
                    } else {
                        pal.ink_muted.alpha(0.45)
                    })
            })),
        )
        .child(
            el().key("air-game-next")
                .role("button")
                .label("Next game")
                .size(22.0, 22.0)
                .center()
                .radius(11.0)
                .hover(pal.pill_active)
                .on_press(|st: &mut WatchmanState| {
                    st.phase7.air_desktop.game_idx =
                        (st.phase7.air_desktop.game_idx + 1) % 4;
                })
                .child(glass_icon(t, &ic::CHEVRON_RIGHT, 13.0, pal.ink_sub)),
        );

    let hero = col()
        .grow(1.35)
        .min_w(0.0)
        .h_full()
        .center()
        .gap(6.0)
        .child(glass_chess_preview(pal, if compact { 130.0 } else { 210.0 }, 118.0))
        .child(
            text(format!(
                "{} · {}",
                game_names[idx],
                if vs_ai { "Play vs AI" } else { "Play vs CPU" }
            ))
            .font(typo::badge())
            .color(pal.ink_sub),
        );

    let right_tiles = (!compact).then(|| {
        col()
            .grow(0.85)
            .min_w(130.0)
            .h_full()
            .justify_center()
            .gap(10.0)
            .child(game_quick_tile(t, pal, "Sudoku", 1, idx == 1))
            .child(game_quick_tile(t, pal, "Solitaire", 2, idx == 2))
    });

    let body = row()
        .w_full()
        .h_full()
        .min_w(0.0)
        .center_y()
        .gap(14.0)
        .child(hero)
        .children(right_tiles);

    air_panel_card(
        s,
        t,
        pal,
        slot_idx,
        AirDesktopPanel::GameLounge,
        &ic::GAMEPAD,
        None,
        Some(controls),
        body,
    )
}

fn game_quick_tile(
    t: &WatchmanTheme,
    pal: &AirPalette,
    name: &'static str,
    target_idx: usize,
    active: bool,
) -> El {
    row()
        .key(format!("air-game-tile-{target_idx}"))
        .role("button")
        .label(name)
        .w_full()
        .px(14.0)
        .py(14.0)
        .radius(12.0)
        .fill(if active { pal.pill_active } else { pal.inner_fill })
        .border(1.0, if active { pal.card_border } else { pal.inner_border })
        .hover(pal.pill_active)
        .center_y()
        .justify_between()
        .gap(10.0)
        .on_press(move |st: &mut WatchmanState| st.phase7.air_desktop.game_idx = target_idx)
        .child(
            row()
                .center_y()
                .gap(10.0)
                .child(glass_icon(t, &ic::GAMEPAD, 18.0, pal.ink_sub))
                .child(text(name).font(typo::body_medium()).color(pal.ink)),
        )
        .child(glass_icon(t, &ic::CHEVRON_RIGHT, 14.0, pal.ink_muted))
}

/// Pure-Rust GPU vector isometric frosted-glass Chess board hero (zero bitmap assets required).
fn glass_chess_preview(pal: &AirPalette, w: f32, h: f32) -> El {
    let mut sh = Shape::new();
    let cx = w * 0.5;
    let top_y = h * 0.14;
    let bot_y = h * 0.88;
    let mid_y = (top_y + bot_y) * 0.5;
    let half_w = (w * 0.44).min(96.0);

    // Isometric board slab + frosted edge
    let board = vec![
        [cx, top_y],
        [cx + half_w, mid_y],
        [cx, bot_y],
        [cx - half_w, mid_y],
    ];
    let slab_depth = 8.0;
    let front_l = vec![
        [cx - half_w, mid_y],
        [cx, bot_y],
        [cx, bot_y + slab_depth],
        [cx - half_w, mid_y + slab_depth],
    ];
    let front_r = vec![
        [cx, bot_y],
        [cx + half_w, mid_y],
        [cx + half_w, mid_y + slab_depth],
        [cx, bot_y + slab_depth],
    ];
    sh = sh
        .fill_path(&Path::new().polygon(front_l), pal.shadow_soft.alpha(0.55))
        .fill_path(&Path::new().polygon(front_r), pal.shadow_soft.alpha(0.35))
        .fill_path(&Path::new().polygon(board.clone()), pal.pill_active.alpha(0.85));

    // 6x6 frosted checker squares
    let n = 6usize;
    let lerp2 = |a: [f32; 2], b: [f32; 2], u: f32| [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
    let grid_pt = |r: usize, c: usize| -> [f32; 2] {
        let ur = r as f32 / n as f32;
        let uc = c as f32 / n as f32;
        let left_e = lerp2(board[0], board[3], ur);
        let right_e = lerp2(board[1], board[2], ur);
        lerp2(left_e, right_e, uc)
    };
    let dark_sq = pal.ink.alpha(if pal.dark { 0.18 } else { 0.10 });
    for r in 0..n {
        for c in 0..n {
            if (r + c) % 2 == 1 {
                let sq_path = Path::new().polygon([
                    grid_pt(r, c),
                    grid_pt(r, c + 1),
                    grid_pt(r + 1, c + 1),
                    grid_pt(r + 1, c),
                ]);
                sh = sh.fill_path(&sq_path, dark_sq);
            }
        }
    }
    sh = sh.stroke_with(board.clone(), true, 1.3, LineCap::Round, pal.card_border);

    // Sculpted obsidian & crystal chess piece silhouettes on opposite sides
    let draw_piece = |sh: Shape, p: [f32; 2], tall: f32, dark_piece: bool| -> Shape {
        let body_col = if dark_piece {
            pal.ink.alpha(if pal.dark { 0.78 } else { 0.72 })
        } else {
            Color::WHITE.alpha(if pal.dark { 0.75 } else { 0.90 })
        };
        let rim = if dark_piece {
            pal.card_border
        } else {
            pal.ink_muted.alpha(0.45)
        };
        let bw = 5.0;
        let poly = vec![
            [p[0] - bw, p[1]],
            [p[0] - bw * 0.55, p[1] - tall * 0.72],
            [p[0], p[1] - tall],
            [p[0] + bw * 0.55, p[1] - tall * 0.72],
            [p[0] + bw, p[1]],
        ];
        sh.fill_path(&Path::new().polygon(poly.clone()), body_col)
            .stroke_with(poly, true, 1.0, LineCap::Round, rim)
    };
    for c in 0..n {
        let p_dark = grid_pt(n - 1, c);
        let p_light = grid_pt(1, c);
        let h_dark = if c == 2 || c == 3 { 24.0 } else { 17.0 };
        let h_light = if c == 2 || c == 3 { 22.0 } else { 15.0 };
        sh = draw_piece(sh, [p_dark[0], p_dark[1] - 2.0], h_dark, true);
        sh = draw_piece(sh, [p_light[0], p_light[1] - 2.0], h_light, false);
    }

    canvas(sh).size(w, h)
}
