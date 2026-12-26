//! Unified Full-Bleed Grid Canvas Renderer (`TerminalGridBackground.tsx` + `speechBubble.ts` 1:1).
//!
//! Renders ANY `GridArcade` (`Pac-Man`, `Snake`, `Chess`, `Blocks`) onto the exact `CELL=6, GAP=1, PITCH=7`
//! grid with:
//! - Subtle `1px` outlined grid cells (`BORDER_OPACITY = 0.06 * fade`)
//! - Stamped active cells (`PEAK_OPACITY = 0.72 * dim`, tinted via `arcadePalette.ts` colour wheel)
//! - Provider logo pickups (`HARNESS_ICONS` via `watchman_icons::resolve_provider`)
//! - Smooth fractional-position Pac-Man wedge & 8×8 `PROJECT_MASCOTS` ghosts (both `rest`/`talk` frames + floating eyes)
//! - Pixel-art stepped speech bubble with offset shadow & staircase tail chasing the speaker

#![forbid(unsafe_code)]

use std::f32::consts::PI;

use rune::{Color, El, Family, LineCap, Shape, TextStyle, canvas, el, icon, text};
use watchman_icons as ic;
use watchman_theme::WatchmanTheme;

use crate::state::WatchmanState;
use crate::state::arcade::{
    ArcadeGameId, ArcadeSprite, CELL, GAP, MASCOT_GRID, MascotFrame, PITCH, Rgb, SpriteKind,
    find_mascot, palette_for, slot_rgb,
};

const BORDER_OPACITY: f32 = 0.06;
const PEAK_OPACITY: f32 = 0.72;
const LOGO_OPACITY: f32 = 0.70;
const BUBBLE_OPACITY: f32 = 0.90;
const PAC_OPACITY: f32 = 0.92;
const GHOST_OPACITY: f32 = 0.80;
const SPRITE_SCALE: f32 = 0.80;

// Speech bubble art constants (`speechBubble.ts`).
const BUBBLE_UNIT: f32 = 2.0;
const BUBBLE_STEP: f32 = BUBBLE_UNIT;
const BUBBLE_TAIL_STEPS: usize = 3;
const BUBBLE_TAIL_H: f32 = (BUBBLE_TAIL_STEPS as f32) * BUBBLE_STEP;
const BUBBLE_SHADOW_OFFSET: f32 = 2.0 * BUBBLE_UNIT;
const BUBBLE_FONT_PX: f32 = 10.0;
const BUBBLE_PAD_X: f32 = 3.0 * BUBBLE_UNIT;
const BUBBLE_PAD_Y: f32 = 2.0 * BUBBLE_UNIT;

#[inline]
fn linear_to_srgb_u8(v: f32) -> u8 {
    let c = v.clamp(0.0, 1.0);
    let s = if c <= 0.003_130_8 {
        c * 12.92
    } else {
        1.055 * c.powf(1.0 / 2.4) - 0.055
    };
    (s.clamp(0.0, 1.0) * 255.0).round() as u8
}

#[inline]
fn color_to_rgb(c: Color) -> Rgb {
    [
        linear_to_srgb_u8(c.r),
        linear_to_srgb_u8(c.g),
        linear_to_srgb_u8(c.b),
    ]
}

#[inline]
fn rgb_color([r, g, b]: Rgb, alpha: f32) -> Color {
    Color::srgb_u8(r, g, b).alpha(alpha)
}

#[inline]
fn snap_bubble(value: f32) -> f32 {
    (value / BUBBLE_UNIT).round() * BUBBLE_UNIT
}

/// Clockwise stepped outline of the pixel-art speech bubble (`speechBubble.ts::outline`).
fn bubble_outline(x: f32, y: f32, w: f32, h: f32, tail_x: f32, below: bool) -> Vec<[f32; 2]> {
    let mut pts = Vec::with_capacity(28);
    pts.push([x + BUBBLE_STEP, y]);
    if below {
        pts.push([x + tail_x, y]);
        pts.push([x + tail_x, y - BUBBLE_TAIL_H]);
        for step in (1..=BUBBLE_TAIL_STEPS).rev() {
            let dx = ((BUBBLE_TAIL_STEPS - step + 1) as f32) * BUBBLE_STEP;
            pts.push([x + tail_x + dx, y - (step as f32) * BUBBLE_STEP]);
            pts.push([x + tail_x + dx, y - ((step - 1) as f32) * BUBBLE_STEP]);
        }
    }
    pts.push([x + w - BUBBLE_STEP, y]);
    pts.push([x + w - BUBBLE_STEP, y + BUBBLE_STEP]);
    pts.push([x + w, y + BUBBLE_STEP]);

    pts.push([x + w, y + h - BUBBLE_STEP]);
    pts.push([x + w - BUBBLE_STEP, y + h - BUBBLE_STEP]);
    pts.push([x + w - BUBBLE_STEP, y + h]);
    if !below {
        for step in 1..=BUBBLE_TAIL_STEPS {
            let dx = ((BUBBLE_TAIL_STEPS - step + 1) as f32) * BUBBLE_STEP;
            pts.push([x + tail_x + dx, y + h + ((step - 1) as f32) * BUBBLE_STEP]);
            pts.push([x + tail_x + dx, y + h + (step as f32) * BUBBLE_STEP]);
        }
        pts.push([x + tail_x, y + h + BUBBLE_TAIL_H]);
        pts.push([x + tail_x, y + h]);
    }
    pts.push([x + BUBBLE_STEP, y + h]);
    pts.push([x + BUBBLE_STEP, y + h - BUBBLE_STEP]);
    pts.push([x, y + h - BUBBLE_STEP]);

    pts.push([x, y + BUBBLE_STEP]);
    pts.push([x + BUBBLE_STEP, y + BUBBLE_STEP]);
    pts
}

/// Wedge-mouthed circle facing `(dx, dy)` (`TerminalGridBackground.tsx::drawPacman`).
fn draw_pacman(shape: Shape, sprite: &ArcadeSprite, fill: Color) -> Shape {
    let px = sprite.cx * PITCH + CELL * 0.5;
    let py = sprite.cy * PITCH + CELL * 0.5;
    let radius = (sprite.size * PITCH * SPRITE_SCALE) * 0.5;
    let facing = sprite.dy.atan2(sprite.dx);
    let mouth = sprite.mouth * PI;
    if mouth >= PI - 0.02 || radius <= 0.5 {
        return shape;
    }

    const SEGS: usize = 28;
    let mut pts = Vec::with_capacity(SEGS + 3);
    if mouth <= 0.01 {
        for i in 0..SEGS {
            let a = (i as f32 / SEGS as f32) * PI * 2.0;
            pts.push([px + a.cos() * radius, py + a.sin() * radius]);
        }
    } else {
        pts.push([px, py]);
        let start = facing + mouth;
        let sweep = (PI * 2.0 - mouth * 2.0).max(0.05);
        for i in 0..=SEGS {
            let a = start + (i as f32 / SEGS as f32) * sweep;
            pts.push([px + a.cos() * radius, py + a.sin() * radius]);
        }
    }
    shape.fill(pts, fill)
}

/// 8×8 `PROJECT_MASCOTS` sprite with both `rest` and `talk` frames, or floating eyes when eaten
/// (`TerminalGridBackground.tsx::drawGhost`).
fn draw_ghost(mut shape: Shape, sprite: &ArcadeSprite, fill: Color) -> Shape {
    let span = sprite.size * PITCH * SPRITE_SCALE;
    let left = sprite.cx * PITCH + CELL * 0.5 - span * 0.5;
    let top = sprite.cy * PITCH + CELL * 0.5 - span * 0.5;
    let unit = span / MASCOT_GRID as f32;

    if sprite.eyes {
        let lean_x = if sprite.dx > 0.0 {
            unit * 0.6
        } else if sprite.dx < 0.0 {
            -unit * 0.6
        } else {
            0.0
        };
        let lean_y = if sprite.dy > 0.0 {
            unit * 0.6
        } else if sprite.dy < 0.0 {
            -unit * 0.6
        } else {
            0.0
        };
        for offset in [2.0f32, 5.0] {
            shape = shape.rect(
                [
                    left + offset * unit + lean_x,
                    top + 3.0 * unit + lean_y,
                    unit,
                    unit * 1.5,
                ],
                fill,
            );
        }
        return shape;
    }

    let Some(mascot) = find_mascot(sprite.mascot) else {
        return shape;
    };
    let rows = match sprite.frame {
        MascotFrame::Rest => &mascot.rest,
        MascotFrame::Talk => &mascot.talk,
    };
    // Merge contiguous horizontal '#' runs into single rects for zero seams.
    for (y, row_str) in rows.iter().enumerate() {
        let bytes = row_str.as_bytes();
        let mut x = 0usize;
        while x < bytes.len() {
            if bytes[x] != b'#' {
                x += 1;
                continue;
            }
            let start = x;
            while x < bytes.len() && bytes[x] == b'#' {
                x += 1;
            }
            let run = (x - start) as f32;
            shape = shape.rect(
                [
                    left + (start as f32) * unit,
                    top + (y as f32) * unit,
                    run * unit,
                    unit,
                ],
                fill,
            );
        }
    }
    shape
}

/// Renders one `GridArcade` board (`0 = Pac-Man`, `1 = Snake`, `2 = Chess`, `3 = Blocks`)
/// edge-to-edge at `(w, h)` using exact `TerminalGridBackground.tsx` visual constants.
pub fn render_grid_board(
    s: &WatchmanState,
    t: &WatchmanTheme,
    board_idx: usize,
    w: f32,
    h: f32,
    controlled: bool,
) -> El {
    let Some(arcade) = s.arcade.board(board_idx) else {
        return el().size(w, h);
    };
    let game_id = ArcadeGameId::ALL[board_idx];
    let cols = ((w / PITCH).ceil() as usize).clamp(1, 320);
    let rows = ((h / PITCH).ceil() as usize).clamp(1, 200);

    let dim = if controlled { 1.0 } else { game_id.idle_dim() };
    let fade = arcade.fade();

    let content_rgb = color_to_rgb(t.content);
    let accent_rgb = color_to_rgb(t.accent);
    let palette = palette_for(
        s.arcade.colour_mode,
        &s.arcade.picked_hex,
        Some(accent_rgb),
        Some(accent_rgb),
    );

    let mut stamp = vec![0.0f32; cols * rows];
    let mut tints = vec![0u8; cols * rows];
    arcade.stamp(&mut stamp, cols, rows, &mut tints);

    let mut shape = Shape::with_capacity(2 * (cols + rows) + 512);

    // 1. Subtle 1px outlined cell borders (`BORDER_OPACITY * fade`).
    let border_alpha = BORDER_OPACITY * fade;
    if border_alpha > 0.002 {
        let border_col = rgb_color(content_rgb, border_alpha);
        let grid_w = (cols as f32 * PITCH - GAP).max(0.0);
        let grid_h = (rows as f32 * PITCH - GAP).max(0.0);
        for r in 0..rows {
            let py = r as f32 * PITCH;
            shape = shape.rect([0.0, py, grid_w, 1.0], border_col);
            shape = shape.rect([0.0, py + CELL - 1.0, grid_w, 1.0], border_col);
        }
        for c in 0..cols {
            let px = c as f32 * PITCH;
            shape = shape.rect([px, 0.0, 1.0, grid_h], border_col);
            shape = shape.rect([px + CELL - 1.0, 0.0, 1.0, grid_h], border_col);
        }
    }

    // 2. Stamped active cells (`CELL × CELL` filled squares).
    let peak = PEAK_OPACITY * dim;
    for y in 0..rows {
        let row_off = y * cols;
        let py = y as f32 * PITCH;
        for x in 0..cols {
            let idx = row_off + x;
            let fill_opacity = stamp[idx] * peak;
            if fill_opacity > 0.02 {
                let rgb = slot_rgb(tints[idx], &palette, content_rgb);
                shape = shape.rect(
                    [x as f32 * PITCH, py, CELL, CELL],
                    rgb_color(rgb, fill_opacity),
                );
            }
        }
    }

    // 3. Sprites (Pac-Man wedge & 8×8 mascots / eyes).
    for sprite in arcade.sprites() {
        let base_op = match sprite.kind {
            SpriteKind::Pacman => PAC_OPACITY,
            SpriteKind::Ghost => GHOST_OPACITY,
        };
        let opacity = sprite.alpha * dim * base_op;
        if opacity <= 0.02 {
            continue;
        }
        let rgb = slot_rgb(sprite.tint, &palette, content_rgb);
        let fill = rgb_color(rgb, opacity);
        shape = match sprite.kind {
            SpriteKind::Pacman => draw_pacman(shape, &sprite, fill),
            SpriteKind::Ghost => draw_ghost(shape, &sprite, fill),
        };
    }

    // 4. Pixel-art speech bubble (`speechBubble.ts`).
    let mut bubble_text_el: Option<El> = None;
    if let Some(bubble) = arcade.speech_bubble() {
        let b_alpha = bubble.alpha * BUBBLE_OPACITY * dim;
        if b_alpha > 0.01 {
            let (head_x, head_y) = s.arcade.bubble_at[board_idx]
                .unwrap_or((bubble.x * PITCH, bubble.y * PITCH));
            // 10px monospace + 1px letterSpacing ~= 7.0px per glyph.
            let text_w = (bubble.text.chars().count() as f32) * 7.0;
            let bw = snap_bubble(text_w + BUBBLE_PAD_X * 2.0);
            let bh = snap_bubble(BUBBLE_FONT_PX + BUBBLE_PAD_Y * 2.0);
            let margin = BUBBLE_UNIT + BUBBLE_SHADOW_OFFSET;

            let above = head_y - BUBBLE_UNIT - BUBBLE_TAIL_H - bh;
            let below = above < margin;
            let by = snap_bubble(if below {
                head_y + CELL + BUBBLE_UNIT + BUBBLE_TAIL_H
            } else {
                above
            });
            let bx = snap_bubble(
                (head_x - 4.0 * BUBBLE_STEP).clamp(margin, (w - bw - margin).max(margin)),
            );
            let tail_x = snap_bubble(head_x - bx).clamp(
                2.0 * BUBBLE_STEP,
                (bw - (BUBBLE_TAIL_STEPS + 2) as f32 * BUBBLE_STEP).max(2.0 * BUBBLE_STEP),
            );

            let fg = rgb_color(content_rgb, 1.0);
            let bg = t.base;

            // Hard offset shadow.
            let shadow_pts = bubble_outline(
                bx + BUBBLE_SHADOW_OFFSET,
                by + BUBBLE_SHADOW_OFFSET,
                bw,
                bh,
                tail_x,
                below,
            );
            shape = shape.fill_crisp(shadow_pts, fg.alpha(b_alpha * 0.2));

            // Stepped bubble body + crisp 2px outline.
            let body_pts = bubble_outline(bx, by, bw, bh, tail_x, below);
            shape = shape.fill_crisp(body_pts.clone(), bg.alpha(b_alpha));
            shape = shape.stroke_with(
                body_pts,
                true,
                BUBBLE_UNIT,
                LineCap::Square,
                fg.alpha(b_alpha),
            );

            let bubble_style = TextStyle::new(BUBBLE_FONT_PX, 600.0)
                .family(Family::Named("Geist Mono"))
                .tracking(1.0);
            bubble_text_el = Some(
                el().key(format!("arcade-bubble-txt-{board_idx}"))
                    .absolute(bx + BUBBLE_PAD_X, by)
                    .h(bh)
                    .center_y()
                    .child(text(bubble.text).font(bubble_style).color(fg.alpha(b_alpha))),
            );
        }
    }

    // 5. Provider logo pickup (`HARNESS_ICONS` drawn over the grid).
    let logo_el = arcade.logo_pickup().and_then(|pickup| {
        let alpha = pickup.alpha * LOGO_OPACITY * dim;
        if alpha <= 0.02 {
            return None;
        }
        let span = (pickup.cells as f32 * PITCH - GAP).max(8.0);
        let dx = pickup.x * PITCH;
        let dy = pickup.y * PITCH;
        let glyph = ic::resolve_provider(pickup.harness);
        Some(
            el().key(format!("arcade-logo-{board_idx}"))
                .absolute(dx, dy)
                .size(span, span)
                .center()
                .opacity(alpha)
                .child(icon(glyph, span).color(t.content)),
        )
    });

    el().size(w, h)
        .clip_rounded(0.0)
        .child(canvas(shape).size(w, h))
        .children(logo_el)
        .children(bubble_text_el)
}
