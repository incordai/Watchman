//! Native GPU Composer Runner Pet & Playable Jump Game (`ComposerRunner.tsx` + `composerRunner.ts`
//! + `runnerGame.ts` 1:1 port):
//! - Track aligns pixel-for-pixel with the full width of the composer box (`max_w(860)`), NOT a
//!   hardcoded narrow strip!
//! - Renders exact 8×8 / 6×6 pixel-art bitmaps for red beetles (`12×12`), green cacti (`16×16`),
//!   spinning gold coins (`12×12`), orbiting gold crash stars (`8×8`), and 4-puff rocket takeoff
//!   smoke (`6×6`).
//! - Only the pet's tap target (`mascotTapPx = height + 12`) and the right-aligned `SPACE TO PLAY`
//!   / `ESC` badge capture clicks — the rest of the transcript above the composer stays clickable
//!   and scrollable (`ComposerRunner.tsx:621-629`).
//! - Capture-first `handle_composer_runner_key` intercepts `Space` / `ArrowUp` / `Escape` when the
//!   composer is empty BEFORE the textarea inserts spaces or recalls history, and typing any other
//!   letter exits the game seamlessly and enters the composer.

#![forbid(unsafe_code)]

use rune::{Color, El, Key, KeyEvent, SurfaceFit, el};
use watchman_engine::{
    PET_ATLAS_COLS, PET_ATLAS_ROWS, PET_BASE_PX, pet_foot_px, pet_px, pet_width,
};
use watchman_theme::WatchmanTheme;

use super::project_menu;
use crate::state::arcade::{
    COIN_SIZE, COLLECT_POP_MS, COLLECT_POP_PX, EXIT_MS, PUFF_MS, RUNNER_INSET, RunnerBugKind,
    exit_jump_y, game_jump_peak, idle_coin_hover, sprite_clip_bottom,
};
use crate::state::{Page, WatchmanState};

/// Fallback track width before `on_layout` measures the composer box.
pub const RUNNER_GAME_TRACK_W: f32 = 760.0;

/// Exact 1:1 3×5 arcade pixel font from old Watchman's `pixelText.ts` (`SPACE TO PLAY`, `HI 00085 00051`).
/// Topic: composer runner
fn pixel_font_glyph(ch: char) -> Option<[&'static str; 5]> {
    match ch.to_ascii_uppercase() {
        '0' => Some(["###", "#.#", "#.#", "#.#", "###"]),
        '1' => Some([".#.", "##.", ".#.", ".#.", "###"]),
        '2' => Some(["###", "..#", "###", "#..", "###"]),
        '3' => Some(["###", "..#", "###", "..#", "###"]),
        '4' => Some(["#.#", "#.#", "###", "..#", "..#"]),
        '5' => Some(["###", "#..", "###", "..#", "###"]),
        '6' => Some(["###", "#..", "###", "#.#", "###"]),
        '7' => Some(["###", "..#", "..#", "..#", "..#"]),
        '8' => Some(["###", "#.#", "###", "#.#", "###"]),
        '9' => Some(["###", "#.#", "###", "..#", "###"]),
        'A' => Some([".#.", "#.#", "###", "#.#", "#.#"]),
        'C' => Some([".##", "#..", "#..", "#..", ".##"]),
        'E' => Some(["###", "#..", "##.", "#..", "###"]),
        'H' => Some(["#.#", "#.#", "###", "#.#", "#.#"]),
        'I' => Some(["###", ".#.", ".#.", ".#.", "###"]),
        'L' => Some(["#..", "#..", "#..", "#..", "###"]),
        'O' => Some([".#.", "#.#", "#.#", "#.#", ".#."]),
        'P' => Some(["##.", "#.#", "##.", "#..", "#.."]),
        'S' => Some([".##", "#..", ".#.", "..#", "##."]),
        'T' => Some(["###", ".#.", ".#.", ".#.", ".#."]),
        'Y' => Some(["#.#", "#.#", ".#.", ".#.", ".#."]),
        _ => None,
    }
}

/// Renders crisp bare 3×5 arcade pixel text at `scale` px per font dot (zero background box/pill,
/// exact 1:1 match to `pixelTextSvg(text, scale = 2)` in old `ComposerRunner.tsx`).
/// Topic: composer runner
fn pixel_text_el(label: &str, scale: f32, color: Color) -> El {
    const GLYPH_W: f32 = 3.0;
    const SPACE_W: f32 = 2.0;
    const GAP: f32 = 1.0;
    const ROWS: f32 = 5.0;

    let mut x_units = 0.0_f32;
    let mut rects: Vec<(f32, f32, f32)> = Vec::new();
    for ch in label.chars() {
        let Some(glyph) = pixel_font_glyph(ch) else {
            x_units += SPACE_W;
            continue;
        };
        for (y, row_str) in glyph.iter().enumerate() {
            let bytes = row_str.as_bytes();
            let mut col_i = 0usize;
            while col_i < bytes.len() {
                if bytes[col_i] != b'#' {
                    col_i += 1;
                    continue;
                }
                let start = col_i;
                while col_i < bytes.len() && bytes[col_i] == b'#' {
                    col_i += 1;
                }
                rects.push((x_units + start as f32, y as f32, (col_i - start) as f32));
            }
        }
        x_units += GLYPH_W + GAP;
    }
    let total_w = (x_units - GAP).max(0.0) * scale;
    let total_h = ROWS * scale;
    let mut box_el = el().size(total_w, total_h);
    for (rx, ry, rw) in rects {
        box_el = box_el.child(
            el().absolute(rx * scale, ry * scale)
                .size(rw * scale, scale)
                .fill(color),
        );
    }
    box_el
}

// Exact 1:1 8×8 / 6×6 pixel-art bitmaps from `runnerGame.ts` & `composerRunner.ts`
const BEETLE_ROWS: [&str; 8] = [
    "........",
    "........",
    "..#..#..",
    "...##...",
    ".######.",
    "########",
    ".######.",
    "#.#..#.#",
];
/// 8x8 pixel-art bitmap rows for the cactus obstacle sprite.
/// Topic: composer runner
const CACTUS_ROWS: [&str; 8] = [
    "...##...",
    "...##...",
    "#..##..#",
    "#..##..#",
    "########",
    "...##...",
    "...##...",
    "...##...",
];
/// 8x8 pixel-art bitmap rows for the front-facing coin sprite.
/// Topic: composer runner
const COIN_FACE_ROWS: [&str; 8] = [
    "........",
    "..####..",
    ".######.",
    "########",
    "########",
    ".######.",
    "..####..",
    "........",
];
/// 8x8 pixel-art bitmap rows for the edge-on spinning coin sprite.
/// Topic: composer runner
const COIN_EDGE_ROWS: [&str; 8] = [
    "........",
    "...##...",
    "...##...",
    "...##...",
    "...##...",
    "...##...",
    "...##...",
    "........",
];
/// 8x8 pixel-art bitmap rows for the front-facing bonus star sprite.
/// Topic: composer runner
const STAR_FACE_ROWS: [&str; 8] = [
    "...##...",
    "...##...",
    "..####..",
    "########",
    "########",
    "..####..",
    "...##...",
    "...##...",
];
/// 8x8 pixel-art bitmap rows for the edge-on spinning bonus star sprite.
/// Topic: composer runner
const STAR_EDGE_ROWS: [&str; 8] = [
    "........",
    "...##...",
    "...##...",
    "..####..",
    "..####..",
    "...##...",
    "...##...",
    "........",
];
/// 6x6 pixel-art bitmap rows for the takeoff smoke puff sprite.
/// Topic: composer runner
const PUFF_ROWS: [&str; 6] = [
    "..##..",
    ".####.",
    "######",
    "######",
    ".####.",
    "..##..",
];

/// Renders a crisp run-length pixel-art bitmap (`crispEdges` SVG equivalent) at `draw_px × draw_px`.
fn pixel_art_sprite(rows: &[&str], draw_px: f32, color: Color) -> El {
    let grid = rows.len().max(1) as f32;
    let cell = draw_px / grid;
    let mut box_el = el().size(draw_px, draw_px);
    for (r, line) in rows.iter().enumerate() {
        let bytes = line.as_bytes();
        let mut c = 0usize;
        while c < bytes.len() {
            if bytes[c] == b'#' {
                let start = c;
                while c < bytes.len() && bytes[c] == b'#' {
                    c += 1;
                }
                let run_w = ((c - start) as f32) * cell;
                box_el = box_el.child(
                    el().size(run_w, cell)
                        .fill(color)
                        .absolute((start as f32) * cell, (r as f32) * cell),
                );
            } else {
                c += 1;
            }
        }
    }
    box_el
}

/// Live composer-box width matching `ComposerRunner.tsx::runnerTrack` (`box.getBoundingClientRect().width`).
pub fn composer_runner_track_width(s: &WatchmanState) -> f32 {
    let rect = match s.page {
        Page::Chat => s.composer_voice.chat_composer_rect,
        _ => s.composer_voice.session_composer_rect,
    };
    if let Some([_, _, w, _]) = rect
        && w > 140.0
    {
        return w.clamp(220.0, 860.0);
    }
    let dock_w = if s.page == Page::Chat {
        s.page_main_width(watchman_theme::dim::WORKSPACE_SIDEBAR_W)
    } else {
        s.session_composer_width()
    };
    let pad = if dock_w < 580.0 { 20.0 } else { 48.0 };
    (dock_w - pad).clamp(220.0, 860.0)
}

/// Whether the active page currently has a live running turn for the Composer Runner.
pub fn active_page_runner_busy(s: &WatchmanState) -> bool {
    if s.settings_open
        || !s.agent_sec.chat_prefs.composer_mascot
        || (s.voice.hands_free && !s.composer_voice.hands_free_paused_by_nav)
    {
        return false;
    }
    match s.page {
        Page::Workspace if !s.project_board.open => s.current_session().is_some_and(|x| {
            x.busy || x.turns.iter().any(|tr| tr.pending || tr.subagents.iter().any(|sub| sub.active))
        }),
        Page::Chat => s.uma.busy,
        _ => false,
    }
}

/// Exact 1:1 `ComposerRunner.tsx::onKey`: capture-first keyboard handler called by BOTH the
/// Workspace/Chat composer textareas AND the global window key handler.
pub fn handle_composer_runner_key(
    s: &mut WatchmanState,
    ev: &KeyEvent,
    is_workspace: bool,
) -> bool {
    if ev.mods.ctrl || ev.mods.cmd || ev.mods.alt {
        return false;
    }
    if s.settings_open || !s.agent_sec.chat_prefs.composer_mascot {
        return false;
    }
    let busy = if is_workspace {
        !s.project_board.open
            && s.current_session().is_some_and(|x| {
                x.busy
                    || x.turns
                        .iter()
                        .any(|tr| tr.pending || tr.subagents.iter().any(|sub| sub.active))
            })
    } else {
        s.uma.busy
    };
    if !busy {
        return false;
    }
    let input_empty = if is_workspace {
        s.session_input.text.trim().is_empty()
    } else {
        s.chat_input.text.trim().is_empty()
    };
    let track_w = composer_runner_track_width(s);
    let pet_h = pet_px(PET_BASE_PX, &s.app_ui.pet_size);

    if s.runner_game.playing {
        match &ev.key {
            Key::Escape => {
                s.runner_game.exit();
                return true;
            }
            Key::Up if input_empty => {
                s.runner_game.press(track_w, pet_h);
                return true;
            }
            Key::Text(t) if input_empty && (t == " " || t.eq_ignore_ascii_case("w")) => {
                s.runner_game.press(track_w, pet_h);
                return true;
            }
            Key::Text(_) => {
                // Typing a message steps the game aside and lets the key go through to the composer!
                s.runner_game.exit();
                return false;
            }
            _ => return false,
        }
    }

    // Idle runner -> Space in empty composer starts the Jump Game cleanly (never types a space!)
    if input_empty && matches!(&ev.key, Key::Text(t) if t == " ") {
        s.runner_game.start_game(track_w, pet_h);
        return true;
    }
    false
}

/// Renders the animated pet runner ledge & playable Jump Runner Game right on the composer's top rim.
pub fn composer_runner_ledge(
    s: &WatchmanState,
    t: &WatchmanTheme,
    busy: bool,
    project_path: Option<&str>,
    _status_label: &str,
) -> Option<El> {
    if !s.agent_sec.chat_prefs.composer_mascot
        || (s.voice.hands_free && !s.composer_voice.hands_free_paused_by_nav)
        || !s.runner_game.is_visible(busy)
    {
        return None;
    }

    let anim_ms = s.app_ui.pet_anim_ms;
    let height = pet_px(PET_BASE_PX, &s.app_ui.pet_size);
    let cell_w = pet_width(height);
    let foot = pet_foot_px(height);
    let track_w = composer_runner_track_width(s);
    let peak = game_jump_peak(height).max(idle_coin_hover(height));
    let ledge_h = (height + peak + 16.0).ceil();
    let tap_px = height + 12.0;

    let selected_id = s.app_ui.pet_id.as_str();
    let sheet = s
        .app_ui
        .pet_sheets
        .get(selected_id)
        .or_else(|| s.app_ui.pet_sheets.get(watchman_engine::BUILTIN_PET_ID));

    let make_pet = |row_idx: usize, frames: u64, fps: u64, clip_bottom: f32| -> El {
        let col_idx = ((anim_ms * fps) / 1000) % frames;
        let visible_h = (height - clip_bottom).max(0.0);
        if let Some(img) = sheet {
            let sheet_w = cell_w * PET_ATLAS_COLS as f32;
            let sheet_h = height * PET_ATLAS_ROWS as f32;
            el().size(cell_w, visible_h)
                .clip_rounded(0.0)
                .child(
                    el().size(sheet_w, sheet_h)
                        .absolute(-(col_idx as f32) * cell_w, -(row_idx as f32) * height)
                        .pixels_fit(img.pixels(), SurfaceFit::Fill),
                )
        } else {
            let seed = project_path.unwrap_or("uma");
            project_menu::animated_mascot_icon(s, seed, None, t.accent, 16.0, true)
        }
    };

    let render_puffs = |mut canvas: El| -> El {
        for (pi, puff) in s.runner_game.puffs.iter().enumerate() {
            let frac = (puff.age_ms / PUFF_MS).clamp(0.0, 1.0);
            let ease = 1.0 - (1.0 - frac) * (1.0 - frac);
            let opacity = ((1.0 - frac) * 0.8).clamp(0.0, 1.0);
            let sz = (6.0 * (0.6 + 0.7 * ease)).round().max(3.0);
            for j in 0..4usize {
                let side = if j % 2 == 0 { -1.0_f32 } else { 1.0_f32 };
                let far = j < 2;
                let dx = side * (2.0 + if far { 14.0 } else { 6.0 } * ease);
                let dy = -1.0 - if far { 2.0 } else { 5.0 } * ease;
                canvas = canvas.child(
                    el().key(format!("runner-puff-{pi}-{j}"))
                        .absolute(
                            (puff.x + dx - sz * 0.5).clamp(0.0, (track_w - sz).max(0.0)),
                            (ledge_h + dy - sz).clamp(0.0, (ledge_h - sz).max(0.0)),
                        )
                        .child(pixel_art_sprite(
                            &PUFF_ROWS,
                            sz,
                            Color::srgb_u8(232, 228, 220).alpha(opacity),
                        )),
                );
            }
        }
        canvas
    };

    let g = &s.runner_game;
    let coin_edge = (anim_ms / 150) % 2 == 1;
    let coin_rows: &[&str] = if coin_edge {
        &COIN_EDGE_ROWS
    } else {
        &COIN_FACE_ROWS
    };
    let coin_color = Color::srgb_u8(232, 185, 35);

    // ── Mode 1: Playable Jump Game (`runnerGame.ts` 1:1) ──
    if g.playing {
        let (row_idx, frames, fps) = if g.over {
            (5usize, 8u64, 7u64) // failed/sad
        } else if g.y > 0.5 {
            (4usize, 5u64, 10u64) // jump
        } else {
            (1usize, 8u64, 12u64) // runRight
        };
        let shake_x = if g.over && g.over_for_ms < 480.0 {
            let decay = 1.0 - g.over_for_ms / 480.0;
            ((g.over_for_ms / 32.0).sin() * 3.0 * decay).round()
        } else {
            0.0
        };
        let shake_y = if g.over && g.over_for_ms < 480.0 {
            let decay = 1.0 - g.over_for_ms / 480.0;
            ((g.over_for_ms / 26.0).cos() * 2.0 * decay).round()
        } else {
            0.0
        };
        let px = (g.x - cell_w * 0.5 + shake_x).clamp(0.0, (track_w - cell_w).max(0.0));
        let py = (ledge_h - height + foot - g.y + shake_y).max(0.0);

        let mut canvas = el()
            .key("composer-runner-game-track")
            .size(track_w, ledge_h);

        canvas = render_puffs(canvas);

        // Hanging gold coins (8×8 pixel art spinning coin)
        for c in &g.pickups {
            if c.taken {
                continue;
            }
            let cx = (c.x - COIN_SIZE * 0.5).clamp(0.0, (track_w - COIN_SIZE).max(0.0));
            let cy = (ledge_h - c.height - COIN_SIZE * 0.5).max(0.0);
            canvas = canvas.child(
                el().key(format!("runner-coin-{}", c.id))
                    .absolute(cx, cy)
                    .child(pixel_art_sprite(coin_rows, COIN_SIZE, coin_color)),
            );
        }

        // Incoming bugs: exact 8×8 pixel-art red beetle (12×12) & green cactus (16×16)
        for b in &g.bugs {
            let (rows, col): (&[&str], Color) = match b.kind {
                RunnerBugKind::Beetle => (&BEETLE_ROWS, Color::srgb_u8(229, 72, 77)),
                RunnerBugKind::Cactus => (&CACTUS_ROWS, Color::srgb_u8(70, 167, 88)),
            };
            let bx = b.x.clamp(0.0, (track_w - b.size).max(0.0));
            let by = (ledge_h - b.size + 1.0).max(0.0);
            canvas = canvas.child(
                el().key(format!("runner-bug-{}", b.id))
                    .absolute(bx, by)
                    .child(pixel_art_sprite(rows, b.size, col)),
            );
        }

        // Pet sprite + scoped tap hitbox (`mascotTapPx`, NEVER blocks transcript clicks!)
        canvas = canvas
            .child(el().absolute(px, py).child(make_pet(row_idx, frames, fps, 0.0)))
            .child(
                el().key("composer-runner-pet-tap")
                    .role("button")
                    .label("Jump (Space or click mascot)")
                    .help("Space / ↑ / Click mascot to jump · Esc to stop game")
                    .size(tap_px, tap_px)
                    .absolute(
                        (g.x - tap_px * 0.5).clamp(0.0, (track_w - tap_px).max(0.0)),
                        (ledge_h - g.y - height * 0.5 - tap_px * 0.5)
                            .clamp(0.0, (ledge_h - tap_px).max(0.0)),
                    )
                    .on_press(move |st: &mut WatchmanState| {
                        let ph = pet_px(PET_BASE_PX, &st.app_ui.pet_size);
                        let tw = composer_runner_track_width(st);
                        st.runner_game.press(tw, ph);
                    }),
            );

        // 3 orbiting pixel stars on crash (`composerRunner.ts::stunStars`)
        if g.over && g.over_for_ms < 560.0 {
            let fade_at = 560.0 - 140.0;
            let op = if g.over_for_ms < fade_at {
                1.0
            } else {
                (1.0 - (g.over_for_ms - fade_at) / 140.0).clamp(0.0, 1.0)
            };
            let orbit = (cell_w * 0.5 - 2.0).max(12.0);
            let head_y = py + height * 0.2;
            let angle = (g.over_for_ms / 520.0) * std::f32::consts::TAU;
            let star_rows: &[&str] = if (anim_ms / 130) % 2 == 1 {
                &STAR_EDGE_ROWS
            } else {
                &STAR_FACE_ROWS
            };
            let star_col = Color::srgb_u8(244, 226, 122).alpha(op);
            for i in 0..3 {
                let a = angle + i as f32 * (std::f32::consts::TAU / 3.0);
                let sx = (g.x + a.cos() * orbit - 4.0).clamp(0.0, (track_w - 8.0).max(0.0));
                let sy = (head_y + a.sin() * (orbit * 0.35) - 4.0).max(0.0);
                canvas = canvas.child(
                    el().key(format!("runner-star-{i}"))
                        .absolute(sx, sy)
                        .child(pixel_art_sprite(star_rows, 8.0, star_col)),
                );
            }
        }

        // Right-aligned bare 3×5 pixel-art arcade score (`HI 00085 00051` or `00051`),
        // sitting 3px above the composer rim exactly like old `ComposerRunner.tsx::showHud`.
        let sc = g.score();
        let hi = g.best_score.max(sc);
        let hud_text = if g.best_score > 0 {
            format!("HI {hi:05} {sc:05}")
        } else {
            format!("{sc:05}")
        };
        let blink_dim = g.over && ((g.over_for_ms / 400.0) as u32) % 2 == 1;
        let hud_col = if g.over {
            t.danger.alpha(if blink_dim { 0.3 } else { 0.9 })
        } else {
            t.content_secondary.alpha(0.85)
        };
        canvas = canvas.child(
            el().key("composer-runner-hud")
                .pin(None, None, Some(RUNNER_INSET), Some(3.0))
                .role("button")
                .label(format!("Score {hud_text}. Press Esc to exit."))
                .help("Space / ↑ to jump · Esc or click score to exit")
                .on_press(|st: &mut WatchmanState| st.runner_game.exit())
                .child(pixel_text_el(&hud_text, 2.0, hud_col)),
        );

        return Some(
            el().key("composer-runner-ledge")
                .w_full()
                .items_center()
                .child(canvas),
        );
    }

    // ── Mode 2: Exit Hop Behind Rim (`composerRunner.ts::exitJumpY` 1:1) ──
    if g.exiting {
        let t_norm = (g.exit_elapsed_ms / EXIT_MS).clamp(0.0, 1.0);
        let y = exit_jump_y(t_norm, height);
        let clip_b = sprite_clip_bottom(y, height, foot);
        let px = (g.exit_x - cell_w * 0.5).clamp(0.0, (track_w - cell_w).max(0.0));
        let py = (ledge_h - height + foot - y).clamp(0.0, ledge_h);

        let mut canvas = el()
            .key("composer-runner-track")
            .size(track_w, ledge_h);
        canvas = render_puffs(canvas);
        for c in &g.idle_coins {
            let pop = c
                .collected_age_ms
                .map(|a| (a / COLLECT_POP_MS).clamp(0.0, 1.0))
                .unwrap_or(0.0);
            if pop >= 1.0 {
                continue;
            }
            let cx = (c.x - COIN_SIZE * 0.5).clamp(0.0, (track_w - COIN_SIZE).max(0.0));
            let cy = (ledge_h - c.height - COIN_SIZE * 0.5 - COLLECT_POP_PX * pop).max(0.0);
            canvas = canvas.child(
                el().key(format!("runner-icoin-{}", c.id))
                    .absolute(cx, cy)
                    .child(pixel_art_sprite(
                        coin_rows,
                        COIN_SIZE,
                        coin_color.alpha((1.0 - pop).clamp(0.0, 1.0)),
                    )),
            );
        }
        canvas = canvas.child(el().absolute(px, py).child(make_pet(4, 5, 10, clip_b)));
        return Some(
            el().key("composer-runner-ledge")
                .w_full()
                .items_center()
                .child(canvas),
        );
    }

    // ── Mode 3: Idle Run Across Full Composer Rim (`composerRunner.ts` 1:1) ──
    let center_x = g.idle_center_x(track_w);
    let hop_px = g.idle_y;
    let (row_idx, frames, fps) = if hop_px > 0.5 {
        (4usize, 5u64, 10u64) // jump
    } else if g.idle_facing >= 0 {
        (1usize, 8u64, 12u64) // runRight
    } else {
        (2usize, 8u64, 12u64) // runLeft
    };
    let x_pos = (center_x - cell_w * 0.5).clamp(0.0, (track_w - cell_w).max(0.0));
    let y_pos = (ledge_h - height + foot - hop_px).max(0.0);

    let mut canvas = el()
        .key("composer-runner-track")
        .size(track_w, ledge_h);

    canvas = render_puffs(canvas);

    // Random bobbing gold coins with collection upward fade pop (`ComposerRunner.tsx:837-858`)
    let bob = ((anim_ms as f32) / 180.0).sin() * 2.0;
    for c in &g.idle_coins {
        let pop = c
            .collected_age_ms
            .map(|a| (a / COLLECT_POP_MS).clamp(0.0, 1.0))
            .unwrap_or(0.0);
        if pop >= 1.0 {
            continue;
        }
        let bob_y = if c.collected_age_ms.is_none() { bob } else { 0.0 };
        let cx = (c.x - COIN_SIZE * 0.5).clamp(0.0, (track_w - COIN_SIZE).max(0.0));
        let cy = (ledge_h - c.height - COIN_SIZE * 0.5 - bob_y - COLLECT_POP_PX * pop).max(0.0);
        canvas = canvas.child(
            el().key(format!("runner-icoin-{}", c.id))
                .absolute(cx, cy)
                .child(pixel_art_sprite(
                    coin_rows,
                    COIN_SIZE,
                    coin_color.alpha((1.0 - pop).clamp(0.0, 1.0)),
                )),
        );
    }

    // Pet sprite + scoped tap target on pet + right-aligned `SPACE TO PLAY` hint
    canvas = canvas
        .child(el().absolute(x_pos, y_pos).child(make_pet(row_idx, frames, fps, 0.0)))
        .child(
            el().key("composer-runner-pet-tap")
                .role("button")
                .label("Play composer runner game")
                .help("Click mascot or press Space (empty composer) to play jump runner")
                .size(tap_px, tap_px)
                .absolute(
                    (center_x - tap_px * 0.5).clamp(0.0, (track_w - tap_px).max(0.0)),
                    (ledge_h - hop_px - height * 0.5 - tap_px * 0.5)
                        .clamp(0.0, (ledge_h - tap_px).max(0.0)),
                )
                .on_press(move |st: &mut WatchmanState| {
                    let ph = pet_px(PET_BASE_PX, &st.app_ui.pet_size);
                    let tw = composer_runner_track_width(st);
                    st.runner_game.start_game(tw, ph);
                }),
        )
        // Bare 3×5 pixel-art `SPACE TO PLAY` hint sitting 3px above the composer rim (no pill box,
        // exact 1:1 match to old `ComposerRunner.tsx::placeHint` + `pixelTextSvg`).
        .child(
            el().key("composer-runner-play-hint")
                .pin(None, None, Some(RUNNER_INSET), Some(3.0))
                .role("button")
                .label("Press Space to play")
                .help("Press Space (in empty composer) or click to play jump runner")
                .on_press(move |st: &mut WatchmanState| {
                    let ph = pet_px(PET_BASE_PX, &st.app_ui.pet_size);
                    let tw = composer_runner_track_width(st);
                    st.runner_game.start_game(tw, ph);
                })
                .child(pixel_text_el(
                    "SPACE TO PLAY",
                    2.0,
                    t.content_muted.alpha(0.62),
                )),
        );

    Some(
        el().key("composer-runner-ledge")
            .w_full()
            .items_center()
            .child(canvas),
    )
}
