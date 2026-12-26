//! Exact 1:1 GPU port of `D:\Projects\watchman\src\features\terminal\ui\PlayGhost.tsx`
//! and its `.play-ghost*` keyframes from `src/styles/index.css`.
//!
//! 14×14 pixel grid at `PIXEL_PX = 4.0` (`56×56` px):
//! - Frosted see-through glass body + crisp rim (white on dark theme, slate on light theme)
//! - 500ms half-beat bob (`0` / `-4px`) + synchronized skirt flap (`SKIRT_A` / `SKIRT_B`)
//! - Soft shadow oval underneath oscillating `0.45` / `0.20` opacity in phase with the bob
//! - White `EYES` (`0.60`) + glancing slate `PUPILS` (`0.55`, 3s cycle shifting `+1px` right)

#![forbid(unsafe_code)]

use rune::{Color, El, Shape, canvas, el};
use watchman_theme::WatchmanTheme;

const BODY: [&str; 12] = [
    ".....####.....",
    "...########...",
    "..##########..",
    ".############.",
    ".############.",
    ".############.",
    "##############",
    "##############",
    "##############",
    "##############",
    "##############",
    "##############",
];

const SKIRT_A: [&str; 2] = ["##.###..###.##", "#...##..##...#"];
const SKIRT_B: [&str; 2] = ["####.####.####", ".##...##...##."];

const EYES: [&str; 8] = [
    "",
    "",
    "",
    "..##....##....",
    ".####..####...",
    ".####..####...",
    ".####..####...",
    "..##....##....",
];

const PUPILS: [&str; 7] = ["", "", "", "", "", ".##....##.....", ".##....##....."];

pub const PIXEL_PX: f32 = 4.0;
pub const GHOST_GRID: usize = 14;
pub const GHOST_SIZE: f32 = (GHOST_GRID as f32) * PIXEL_PX; // 56.0 px

fn push_pixel_runs(
    mut shape: Shape,
    rows: &[&str],
    top_row: usize,
    ox: f32,
    oy: f32,
    color: Color,
) -> Shape {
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
                    ox + (start as f32) * PIXEL_PX,
                    oy + ((top_row + y) as f32) * PIXEL_PX,
                    run * PIXEL_PX,
                    PIXEL_PX,
                ],
                color,
            );
        }
    }
    shape
}

/// Renders the exact 56×56 animated frosted pixel ghost (`PlayGhost.tsx`).
pub fn play_ghost(t: &WatchmanTheme, anim_ms: f32) -> El {
    let half_beat = ((anim_ms / 250.0).floor() as u32) % 2 == 1;
    let glance = ((anim_ms / 1_500.0).floor() as u32) % 2 == 1;

    let bob_y = if half_beat { -4.0 } else { 0.0 };
    let shadow_alpha = if half_beat { 0.20 } else { 0.45 };
    let skirt = if half_beat { &SKIRT_B } else { &SKIRT_A };
    let pupil_dx = if glance { PIXEL_PX } else { 0.0 };

    // Glass tint + luminous rim (white on dark theme, dark slate on light theme).
    let (tint_col, rim_col) = if t.dark {
        (Color::WHITE.alpha(0.14), Color::WHITE.alpha(0.55))
    } else {
        (
            Color::srgb_u8(15, 23, 42).alpha(0.25),
            Color::srgb_u8(15, 23, 42).alpha(0.60),
        )
    };
    let eye_col = Color::WHITE.alpha(0.60);
    let pupil_col = Color::srgb_u8(15, 23, 42).alpha(0.55);

    // Shadow oval beneath the ghost (`top: 88%`, `w: 48`, `h: 10`).
    let shadow_shape = Shape::with_capacity(1).rounded_rect(
        [(GHOST_SIZE - 48.0) * 0.5, GHOST_SIZE * 0.88, 48.0, 10.0],
        5.0,
        Color::BLACK.alpha(shadow_alpha * 0.55),
    );

    // Ghost pixel body + flapping skirt + eyes + glancing pupils.
    let mut ghost_shape = Shape::with_capacity(48);
    ghost_shape = push_pixel_runs(ghost_shape, &BODY, 0, 0.0, 0.0, tint_col);
    ghost_shape = push_pixel_runs(ghost_shape, skirt, BODY.len(), 0.0, 0.0, tint_col);
    ghost_shape = push_pixel_runs(ghost_shape, &EYES, 0, 0.0, 0.0, eye_col);
    ghost_shape = push_pixel_runs(ghost_shape, &PUPILS, 0, pupil_dx, 0.0, pupil_col);

    el().key("play-ghost-root")
        .size(GHOST_SIZE, GHOST_SIZE + 8.0)
        .child(canvas(shadow_shape).size(GHOST_SIZE, GHOST_SIZE + 8.0))
        .child(
            el().key("play-ghost-body")
                .absolute(0.0, bob_y)
                .size(GHOST_SIZE, GHOST_SIZE)
                .drop_shadow(0.0, 0.0, 1.0, rim_col)
                .child(canvas(ghost_shape).size(GHOST_SIZE, GHOST_SIZE)),
        )
}
