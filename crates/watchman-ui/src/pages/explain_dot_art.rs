//! Exact 1:1 pure-Rust software mask rasterizer & ALL 46 dot-art drawing functions
//! ported line-by-line from Watchman's `features/explain/art/dotArt.ts` & `deckDraw.ts`.
//!
//! Canvas space is `640 × 440` (`MASK_W × MASK_H`), where each pixel is:
//! - `EMPTY (0)` — transparent / erased (`destination-out` / `clearRect`)
//! - `DIM   (1)` — theme quiet dot colour (`--color-content` at `DIM_ALPHA = 0.55`)
//! - `HOT   (2)` — theme accent dot colour (`--color-accent` at `0.95`)

#![forbid(unsafe_code)]

use std::f32::consts::{PI, TAU};

use serde_json::Value;

use crate::pages::explain_deck::KeynoteScene;

pub const MASK_W: usize = 640;
pub const MASK_H: usize = 440;

pub const EMPTY: u8 = 0;
pub const DIM: u8 = 1;
pub const HOT: u8 = 2;

/// 640 × 440 offscreen mask canvas matching Canvas2D semantics for `dotArt.ts`.
pub struct DotMask {
    pixels: Vec<u8>,
}

impl Default for DotMask {
    fn default() -> Self {
        Self::new()
    }
}

impl DotMask {
    pub fn new() -> Self {
        Self {
            pixels: vec![EMPTY; MASK_W * MASK_H],
        }
    }

    #[inline]
    pub fn get(&self, x: usize, y: usize) -> u8 {
        if x < MASK_W && y < MASK_H {
            self.pixels[y * MASK_W + x]
        } else {
            EMPTY
        }
    }

    #[inline]
    fn bounds_x(x0: f32, x1: f32) -> (usize, usize) {
        let min_x = x0.floor().max(0.0) as usize;
        let max_x = (x1.ceil().max(0.0) as usize).min(MASK_W);
        (min_x.min(MASK_W), max_x)
    }

    #[inline]
    fn bounds_y(y0: f32, y1: f32) -> (usize, usize) {
        let min_y = y0.floor().max(0.0) as usize;
        let max_y = (y1.ceil().max(0.0) as usize).min(MASK_H);
        (min_y.min(MASK_H), max_y)
    }

    /// `c.clearRect(x, y, w, h)`
    pub fn clear_rect(&mut self, x: f32, y: f32, w: f32, h: f32) {
        self.fill_rect(x, y, w, h, EMPTY);
    }

    /// `c.fillRect(x, y, w, h)`
    pub fn fill_rect(&mut self, x: f32, y: f32, w: f32, h: f32, color: u8) {
        if w <= 0.0 || h <= 0.0 {
            return;
        }
        let (x0, x1) = Self::bounds_x(x, x + w);
        let (y0, y1) = Self::bounds_y(y, y + h);
        for py in y0..y1 {
            let fy = py as f32 + 0.5;
            if fy < y || fy > y + h {
                continue;
            }
            let row = py * MASK_W;
            for px in x0..x1 {
                let fx = px as f32 + 0.5;
                if fx >= x && fx <= x + w {
                    self.pixels[row + px] = color;
                }
            }
        }
    }

    /// `c.roundRect(x, y, w, h, r); c.fill()`
    pub fn round_rect(&mut self, x: f32, y: f32, w: f32, h: f32, r: f32, color: u8) {
        if w <= 0.0 || h <= 0.0 {
            return;
        }
        let rad = r.clamp(0.0, (w * 0.5).min(h * 0.5));
        if rad <= 0.25 {
            self.fill_rect(x, y, w, h, color);
            return;
        }
        let (x0, x1) = Self::bounds_x(x, x + w);
        let (y0, y1) = Self::bounds_y(y, y + h);
        let ix0 = x + rad;
        let ix1 = x + w - rad;
        let iy0 = y + rad;
        let iy1 = y + h - rad;
        let r2 = rad * rad;
        for py in y0..y1 {
            let fy = py as f32 + 0.5;
            if fy < y || fy > y + h {
                continue;
            }
            let cy = fy.clamp(iy0, iy1);
            let dy = fy - cy;
            let dy2 = dy * dy;
            let row = py * MASK_W;
            for px in x0..x1 {
                let fx = px as f32 + 0.5;
                if fx < x || fx > x + w {
                    continue;
                }
                let cx = fx.clamp(ix0, ix1);
                let dx = fx - cx;
                if dx * dx + dy2 <= r2 {
                    self.pixels[row + px] = color;
                }
            }
        }
    }

    /// `c.arc(cx, cy, r, 0, Math.PI * 2); c.fill()`
    pub fn fill_circle(&mut self, cx: f32, cy: f32, r: f32, color: u8) {
        if r <= 0.0 {
            return;
        }
        let (x0, x1) = Self::bounds_x(cx - r, cx + r);
        let (y0, y1) = Self::bounds_y(cy - r, cy + r);
        let r2 = r * r;
        for py in y0..y1 {
            let dy = (py as f32 + 0.5) - cy;
            let dy2 = dy * dy;
            if dy2 > r2 {
                continue;
            }
            let row = py * MASK_W;
            for px in x0..x1 {
                let dx = (px as f32 + 0.5) - cx;
                if dx * dx + dy2 <= r2 {
                    self.pixels[row + px] = color;
                }
            }
        }
    }

    /// `c.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2); c.fill()`
    pub fn fill_ellipse(&mut self, cx: f32, cy: f32, rx: f32, ry: f32, color: u8) {
        if rx <= 0.0 || ry <= 0.0 {
            return;
        }
        let (x0, x1) = Self::bounds_x(cx - rx, cx + rx);
        let (y0, y1) = Self::bounds_y(cy - ry, cy + ry);
        let inv_rx = 1.0 / rx;
        let inv_ry = 1.0 / ry;
        for py in y0..y1 {
            let ny = ((py as f32 + 0.5) - cy) * inv_ry;
            let ny2 = ny * ny;
            if ny2 > 1.0 {
                continue;
            }
            let row = py * MASK_W;
            for px in x0..x1 {
                let nx = ((px as f32 + 0.5) - cx) * inv_rx;
                if nx * nx + ny2 <= 1.0 {
                    self.pixels[row + px] = color;
                }
            }
        }
    }

    /// `c.arc(cx, cy, r, 0, Math.PI * 2); c.stroke()`
    pub fn stroke_circle(&mut self, cx: f32, cy: f32, r: f32, width: f32, color: u8) {
        if r <= 0.0 || width <= 0.0 {
            return;
        }
        let half = width * 0.5;
        let outer = r + half;
        let inner = (r - half).max(0.0);
        let outer2 = outer * outer;
        let inner2 = inner * inner;
        let (x0, x1) = Self::bounds_x(cx - outer, cx + outer);
        let (y0, y1) = Self::bounds_y(cy - outer, cy + outer);
        for py in y0..y1 {
            let dy = (py as f32 + 0.5) - cy;
            let dy2 = dy * dy;
            if dy2 > outer2 {
                continue;
            }
            let row = py * MASK_W;
            for px in x0..x1 {
                let dx = (px as f32 + 0.5) - cx;
                let d2 = dx * dx + dy2;
                if d2 <= outer2 && d2 >= inner2 {
                    self.pixels[row + px] = color;
                }
            }
        }
    }

    /// Clockwise Canvas2D `c.arc(cx, cy, r, start_angle, end_angle); c.stroke()`
    #[allow(clippy::too_many_arguments)]
    pub fn stroke_arc(
        &mut self,
        cx: f32,
        cy: f32,
        r: f32,
        start_angle: f32,
        end_angle: f32,
        width: f32,
        round_cap: bool,
        color: u8,
    ) {
        if r <= 0.0 || width <= 0.0 {
            return;
        }
        let raw_diff = end_angle - start_angle;
        let sweep = if raw_diff.abs() >= TAU - 1e-4 {
            self.stroke_circle(cx, cy, r, width, color);
            return;
        } else {
            raw_diff.rem_euclid(TAU)
        };
        let start = start_angle.rem_euclid(TAU);
        let half = width * 0.5;
        let outer = r + half;
        let inner = (r - half).max(0.0);
        let outer2 = outer * outer;
        let inner2 = inner * inner;
        let (x0, x1) = Self::bounds_x(cx - outer, cx + outer);
        let (y0, y1) = Self::bounds_y(cy - outer, cy + outer);
        for py in y0..y1 {
            let dy = (py as f32 + 0.5) - cy;
            let dy2 = dy * dy;
            if dy2 > outer2 {
                continue;
            }
            let row = py * MASK_W;
            for px in x0..x1 {
                let dx = (px as f32 + 0.5) - cx;
                let d2 = dx * dx + dy2;
                if d2 <= outer2 && d2 >= inner2 {
                    let ang = dy.atan2(dx).rem_euclid(TAU);
                    let delta = (ang - start).rem_euclid(TAU);
                    if delta <= sweep {
                        self.pixels[row + px] = color;
                    }
                }
            }
        }
        if round_cap {
            self.fill_circle(
                cx + start_angle.cos() * r,
                cy + start_angle.sin() * r,
                half,
                color,
            );
            self.fill_circle(
                cx + end_angle.cos() * r,
                cy + end_angle.sin() * r,
                half,
                color,
            );
        }
    }

    /// Capsule segment (round cap + round join when chained).
    pub fn stroke_segment(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, width: f32, color: u8) {
        if width <= 0.0 {
            return;
        }
        let half = width * 0.5;
        let h2 = half * half;
        let (bx0, bx1) = Self::bounds_x(x1.min(x2) - half, x1.max(x2) + half);
        let (by0, by1) = Self::bounds_y(y1.min(y2) - half, y1.max(y2) + half);
        let vx = x2 - x1;
        let vy = y2 - y1;
        let len2 = vx * vx + vy * vy;
        if len2 <= 1e-6 {
            self.fill_circle(x1, y1, half, color);
            return;
        }
        let inv_len2 = 1.0 / len2;
        for py in by0..by1 {
            let fy = py as f32 + 0.5;
            let row = py * MASK_W;
            for px in bx0..bx1 {
                let fx = px as f32 + 0.5;
                let t = (((fx - x1) * vx + (fy - y1) * vy) * inv_len2).clamp(0.0, 1.0);
                let dx = fx - (x1 + vx * t);
                let dy = fy - (y1 + vy * t);
                if dx * dx + dy * dy <= h2 {
                    self.pixels[row + px] = color;
                }
            }
        }
    }

    /// Flat-coordinate polyline `[x0, y0, x1, y1, ...]` with round cap & join (`dotArt.ts::line`).
    pub fn polyline_flat(&mut self, pts: &[f32], width: f32, color: u8) {
        if pts.len() < 4 {
            return;
        }
        let mut i = 0;
        while i + 3 < pts.len() {
            self.stroke_segment(pts[i], pts[i + 1], pts[i + 2], pts[i + 3], width, color);
            i += 2;
        }
    }

    /// Exact scanline polygon fill (even-odd rule, matching Canvas2D simple closed paths).
    pub fn fill_polygon(&mut self, pts: &[(f32, f32)], color: u8) {
        if pts.len() < 3 {
            return;
        }
        let mut min_y = f32::INFINITY;
        let mut max_y = f32::NEG_INFINITY;
        for &(_, y) in pts {
            if y < min_y {
                min_y = y;
            }
            if y > max_y {
                max_y = y;
            }
        }
        let (y0, y1) = Self::bounds_y(min_y, max_y);
        let mut xs: Vec<f32> = Vec::with_capacity(16);
        let n = pts.len();
        for py in y0..y1 {
            let fy = py as f32 + 0.5;
            xs.clear();
            let mut j = n - 1;
            for i in 0..n {
                let (xi, yi) = pts[i];
                let (xj, yj) = pts[j];
                if (yi > fy) != (yj > fy) {
                    let x_int = xi + (fy - yi) * (xj - xi) / (yj - yi);
                    xs.push(x_int);
                }
                j = i;
            }
            xs.sort_by(|a, b| a.total_cmp(b));
            let row = py * MASK_W;
            let mut k = 0;
            while k + 1 < xs.len() {
                let (x0, x1) = Self::bounds_x(xs[k], xs[k + 1]);
                for px in x0..x1 {
                    let fx = px as f32 + 0.5;
                    if fx >= xs[k] && fx <= xs[k + 1] {
                        self.pixels[row + px] = color;
                    }
                }
                k += 2;
            }
        }
    }

    /// Bold geometric sans-serif `"z"` matching Canvas2D `font = "700 ${size}px sans-serif"`.
    fn fill_glyph_z(&mut self, x: f32, baseline_y: f32, size: f32, color: u8) {
        let w = size * 0.48;
        let h = size * 0.52;
        let lw = (size * 0.14).max(3.5);
        let top = baseline_y - h;
        let bot = baseline_y - lw * 0.45;
        self.polyline_flat(&[x, top, x + w, top, x, bot, x + w, bot], lw, color);
    }

    /// Bold geometric sans-serif `"?"` matching Canvas2D `font = "700 ${size}px sans-serif"`.
    fn fill_glyph_question(
        &mut self,
        x: f32,
        baseline_y: f32,
        size: f32,
        centered: bool,
        color: u8,
    ) {
        let cx = if centered { x } else { x + size * 0.28 };
        let lw = (size * 0.135).max(4.0);
        let r = size * 0.175;
        let hook_cy = baseline_y - size * 0.555;
        // Upper hook from left-ish (1.05 * PI) clockwise over top through right to bottom-right (0.28 * PI)
        self.stroke_arc(cx, hook_cy, r, PI * 1.05, PI * 0.28, lw, true, color);
        // Smooth bend from right end of hook down into center vertical stem
        let hx = cx + (PI * 0.28).cos() * r;
        let hy = hook_cy + (PI * 0.28).sin() * r;
        let stem_top = baseline_y - size * 0.34;
        let stem_bot = baseline_y - size * 0.23;
        self.polyline_flat(&[hx, hy, cx, stem_top, cx, stem_bot], lw, color);
        // Bottom dot
        self.fill_circle(cx, baseline_y - size * 0.065, lw * 0.58, color);
    }

    fn text_rows(&mut self, x: f32, y: f32, w: f32, n: usize, color: u8, gap: f32) {
        const LENGTHS: [f32; 7] = [0.9, 0.6, 0.78, 0.45, 0.85, 0.55, 0.7];
        for i in 0..n {
            self.fill_rect(x, y + i as f32 * gap, w * LENGTHS[i % LENGTHS.len()], 5.0, color);
        }
    }
}

fn push_quad(pts: &mut Vec<(f32, f32)>, p0: (f32, f32), p1: (f32, f32), p2: (f32, f32), steps: usize) {
    for step in 1..=steps {
        let t = step as f32 / steps as f32;
        let u = 1.0 - t;
        let x = u * u * p0.0 + 2.0 * u * t * p1.0 + t * t * p2.0;
        let y = u * u * p0.1 + 2.0 * u * t * p1.1 + t * t * p2.1;
        pts.push((x, y));
    }
}

#[inline]
fn js_fract_sin(v: f64) -> f32 {
    let s = v.sin() * 43758.5453_f64;
    (s - s.floor()) as f32
}

// ============================================================================
// ALL 46 `dotArt.ts` DRAWING FUNCTIONS — 1:1 PORT
// ============================================================================

/// 1. `agentFace(c, cx, cy, s = 1, mood = "awake")`
pub fn agent_face(c: &mut DotMask, cx: f32, cy: f32, s: f32, mood: &str) {
    let half = |c: &mut DotMask, dx: f32| {
        let w = 190.0 * s;
        let h = 150.0 * s;
        let x = cx - w * 0.5 + dx;
        let y = cy - h * 0.5;
        c.round_rect(x, y, w, h, 34.0 * s, DIM);
        // Ears
        c.round_rect(x - 16.0 * s, cy - 26.0 * s, 12.0 * s, 52.0 * s, 5.0 * s, DIM);
        c.round_rect(x + w + 4.0 * s, cy - 26.0 * s, 12.0 * s, 52.0 * s, 5.0 * s, DIM);
        // Visor cutout
        c.round_rect(x + 20.0 * s, y + 28.0 * s, w - 40.0 * s, 62.0 * s, 28.0 * s, EMPTY);
    };
    let eye_y = cy - 16.0 * s;
    match mood {
        "blank" => {
            half(c, 0.0);
            c.polyline_flat(&[cx, cy - 75.0 * s, cx, cy - 104.0 * s], 7.0 * s, DIM);
            c.fill_circle(cx - 40.0 * s, eye_y, 5.0 * s, HOT);
            c.fill_circle(cx + 40.0 * s, eye_y, 5.0 * s, HOT);
            c.fill_rect(cx - 30.0 * s, cy + 44.0 * s, 60.0 * s, 7.0 * s, EMPTY);
        }
        "asleep" => {
            half(c, 0.0);
            c.polyline_flat(&[cx, cy - 75.0 * s, cx, cy - 104.0 * s], 7.0 * s, DIM);
            c.polyline_flat(
                &[cx - 58.0 * s, eye_y, cx - 40.0 * s, eye_y + 9.0 * s, cx - 22.0 * s, eye_y],
                7.0 * s,
                HOT,
            );
            c.polyline_flat(
                &[cx + 22.0 * s, eye_y, cx + 40.0 * s, eye_y + 9.0 * s, cx + 58.0 * s, eye_y],
                7.0 * s,
                HOT,
            );
            c.fill_circle(cx, cy + 46.0 * s, 8.0 * s, EMPTY);
            c.fill_glyph_z(cx + 92.0 * s, cy - 76.0 * s, 34.0 * s, HOT);
            c.fill_glyph_z(cx + 116.0 * s, cy - 112.0 * s, 50.0 * s, HOT);
        }
        "broken" => {
            half(c, 0.0);
            c.polyline_flat(&[cx - 6.0 * s, cy - 75.0 * s, cx - 22.0 * s, cy - 100.0 * s], 7.0 * s, DIM);
            c.fill_circle(cx - 40.0 * s, eye_y, 13.0 * s, HOT);
            c.polyline_flat(
                &[cx + 28.0 * s, eye_y - 12.0 * s, cx + 52.0 * s, eye_y + 12.0 * s],
                6.0 * s,
                DIM,
            );
            c.polyline_flat(
                &[cx + 52.0 * s, eye_y - 12.0 * s, cx + 28.0 * s, eye_y + 12.0 * s],
                6.0 * s,
                DIM,
            );
            // Crack top to bottom
            c.polyline_flat(
                &[
                    cx + 4.0 * s, cy - 82.0 * s,
                    cx - 8.0 * s, cy - 44.0 * s,
                    cx + 10.0 * s, cy - 14.0 * s,
                    cx - 6.0 * s, cy + 22.0 * s,
                    cx + 8.0 * s, cy + 82.0 * s,
                ],
                8.0 * s,
                EMPTY,
            );
            // Frown
            c.polyline_flat(
                &[
                    cx - 30.0 * s, cy + 54.0 * s,
                    cx - 12.0 * s, cy + 42.0 * s,
                    cx + 12.0 * s, cy + 42.0 * s,
                    cx + 30.0 * s, cy + 54.0 * s,
                ],
                7.0 * s,
                EMPTY,
            );
        }
        other => {
            // "awake" or "busy"
            half(c, 0.0);
            c.polyline_flat(&[cx, cy - 75.0 * s, cx, cy - 104.0 * s], 7.0 * s, DIM);
            c.fill_circle(cx, cy - 112.0 * s, 11.0 * s, HOT);
            c.fill_circle(cx - 40.0 * s, eye_y, 17.0 * s, HOT);
            c.fill_circle(cx + 40.0 * s, eye_y, 17.0 * s, HOT);
            c.fill_circle(cx - 35.0 * s, eye_y - 5.0 * s, 5.0 * s, EMPTY);
            c.fill_circle(cx + 45.0 * s, eye_y - 5.0 * s, 5.0 * s, EMPTY);
            if other == "awake" {
                c.polyline_flat(
                    &[
                        cx - 34.0 * s, cy + 40.0 * s,
                        cx - 14.0 * s, cy + 52.0 * s,
                        cx + 14.0 * s, cy + 52.0 * s,
                        cx + 34.0 * s, cy + 40.0 * s,
                    ],
                    8.0 * s,
                    EMPTY,
                );
            } else {
                c.fill_rect(cx - 38.0 * s, cy + 40.0 * s, 76.0 * s, 14.0 * s, EMPTY);
                for i in 0..6 {
                    c.fill_rect(
                        cx - 36.0 * s + i as f32 * 13.0 * s,
                        cy + 42.0 * s,
                        8.0 * s,
                        10.0 * s,
                        HOT,
                    );
                }
            }
        }
    }
}

/// 2. `personAtLaptop(c, hipX, hipY, s = 1, down = false)`
pub fn person_at_laptop(c: &mut DotMask, hip_x: f32, hip_y: f32, s: f32, down: bool) {
    let x = |n: f32| hip_x + n * s;
    let y = |n: f32| hip_y + n * s;
    // Chair
    c.polyline_flat(&[x(-42.0), y(30.0), x(36.0), y(30.0)], 9.0 * s, DIM);
    c.polyline_flat(&[x(-44.0), y(30.0), x(-54.0), y(-58.0)], 8.0 * s, DIM);
    c.polyline_flat(&[x(-6.0), y(30.0), x(-6.0), y(88.0)], 8.0 * s, DIM);
    c.polyline_flat(&[x(-38.0), y(92.0), x(26.0), y(92.0)], 7.0 * s, DIM);
    // Legs
    c.polyline_flat(&[x(-4.0), y(6.0), x(70.0), y(8.0), x(72.0), y(84.0)], 22.0 * s, DIM);
    c.polyline_flat(&[x(72.0), y(90.0), x(100.0), y(92.0)], 12.0 * s, DIM);
    // Table
    c.polyline_flat(&[x(62.0), y(-30.0), x(250.0), y(-30.0)], 8.0 * s, DIM);
    c.polyline_flat(&[x(236.0), y(-30.0), x(236.0), y(92.0)], 8.0 * s, DIM);
    // Laptop
    c.polyline_flat(&[x(92.0), y(-40.0), x(186.0), y(-40.0)], 7.0 * s, DIM);
    c.fill_polygon(
        &[
            (x(186.0), y(-40.0)),
            (x(226.0), y(-142.0)),
            (x(136.0), y(-142.0)),
            (x(112.0), y(-44.0)),
        ],
        DIM,
    );
    c.fill_polygon(
        &[
            (x(177.0), y(-50.0)),
            (x(214.0), y(-133.0)),
            (x(145.0), y(-133.0)),
            (x(124.0), y(-50.0)),
        ],
        EMPTY,
    );
    for &(rx, ry, rw) in &[
        (150.0, -122.0, 48.0),
        (145.0, -108.0, 34.0),
        (140.0, -94.0, 44.0),
        (135.0, -80.0, 26.0),
        (131.0, -66.0, 36.0),
    ] {
        c.fill_rect(x(rx), y(ry), rw * s, 6.0 * s, HOT);
    }
    // Body
    let shoulder = if down { (34.0, -86.0) } else { (4.0, -92.0) };
    let head = if down { (66.0, -112.0) } else { (18.0, -142.0) };
    c.polyline_flat(&[x(-6.0), y(-4.0), x(shoulder.0), y(shoulder.1)], 44.0 * s, DIM);
    c.polyline_flat(
        &[x(shoulder.0 + 2.0), y(shoulder.1 - 8.0), x(head.0 - 2.0), y(head.1 + 16.0)],
        16.0 * s,
        DIM,
    );
    // Head + profile nose & chin
    c.fill_circle(x(head.0), y(head.1), 31.0 * s, DIM);
    c.fill_polygon(
        &[
            (x(head.0 + 27.0), y(head.1 - 10.0)),
            (x(head.0 + 41.0), y(head.1 + 6.0)),
            (x(head.0 + 26.0), y(head.1 + 11.0)),
            (x(head.0 + 22.0), y(head.1 + 28.0)),
            (x(head.0 + 4.0), y(head.1 + 30.0)),
        ],
        DIM,
    );
    // Hair gap & eye cutout
    c.polyline_flat(
        &[
            x(head.0 - 8.0), y(head.1 + 26.0),
            x(head.0 - 4.0), y(head.1 - 8.0),
            x(head.0 + 26.0), y(head.1 - 16.0),
        ],
        5.0 * s,
        EMPTY,
    );
    c.fill_circle(x(head.0 + 18.0), y(head.1 - 3.0), 4.5 * s, EMPTY);
    // Arm cut out of body
    let hand = if down { (head.0 + 16.0, head.1 + 22.0) } else { (106.0, -48.0) };
    let elbow = if down { (84.0, -60.0) } else { (52.0, -46.0) };
    let arm = [
        x(shoulder.0), y(shoulder.1 + 8.0),
        x(elbow.0), y(elbow.1),
        x(hand.0), y(hand.1),
    ];
    c.polyline_flat(&arm, 24.0 * s, EMPTY);
    c.polyline_flat(&arm, 15.0 * s, DIM);
    if down {
        c.fill_glyph_question(x(head.0 - 18.0), y(head.1 - 38.0), 72.0 * s, false, HOT);
    }
}

/// 3. `browserWindow(c, x, y, w, h)`
pub fn browser_window(c: &mut DotMask, x: f32, y: f32, w: f32, h: f32) {
    c.round_rect(x, y, w, h, 10.0, DIM);
    c.fill_rect(x + 6.0, y + 24.0, w - 12.0, h - 30.0, EMPTY);
    c.fill_circle(x + 14.0, y + 12.0, 4.0, EMPTY);
    c.fill_circle(x + 28.0, y + 12.0, 4.0, EMPTY);
    c.fill_circle(x + 42.0, y + 12.0, 4.0, EMPTY);
    c.round_rect(x + 56.0, y + 6.0, w - 68.0, 12.0, 6.0, EMPTY);
    let side = 46.0_f32.min(w * 0.3);
    c.round_rect(x + 14.0, y + 34.0, side, h - 52.0, 3.0, HOT);
    let rows = ((h - 42.0) / 11.0).floor().max(0.0) as usize;
    c.text_rows(x + 20.0 + side, y + 34.0, w - 44.0 - side, rows, DIM, 11.0);
}

/// 4. `terminal(c, x, y, w, h)`
pub fn terminal(c: &mut DotMask, x: f32, y: f32, w: f32, h: f32) {
    c.round_rect(x, y, w, h, 10.0, DIM);
    c.round_rect(x + 6.0, y + 6.0, w - 12.0, h - 12.0, 6.0, EMPTY);
    c.polyline_flat(&[x + 16.0, y + 18.0, x + 26.0, y + 26.0, x + 16.0, y + 34.0], 5.0, HOT);
    let rows = ((h - 34.0) / 11.0).floor().max(0.0) as usize;
    c.text_rows(x + 34.0, y + 22.0, w - 54.0, rows, HOT, 11.0);
}

/// 5. `database(c, cx, cy, s = 1)`
pub fn database(c: &mut DotMask, cx: f32, cy: f32, s: f32) {
    for i in (0..=2).rev() {
        let y = cy - 26.0 * s + i as f32 * 26.0 * s;
        c.fill_ellipse(cx, y + 12.0 * s, 40.0 * s, 16.0 * s, DIM);
        c.fill_rect(cx - 40.0 * s, y, 80.0 * s, 12.0 * s, DIM);
        c.fill_ellipse(cx, y - 4.0 * s, 44.0 * s, 18.0 * s, EMPTY);
        c.fill_ellipse(cx, y, 40.0 * s, 14.0 * s, if i == 0 { HOT } else { DIM });
    }
}

/// 6. `shield(c, cx, cy, s = 1)`
pub fn shield(c: &mut DotMask, cx: f32, cy: f32, s: f32) {
    let mut pts = Vec::with_capacity(52);
    pts.push((cx, cy - 46.0 * s));
    let p_r = (cx + 40.0 * s, cy - 32.0 * s);
    let p_b = (cx, cy + 48.0 * s);
    let p_l = (cx - 40.0 * s, cy - 32.0 * s);
    pts.push(p_r);
    push_quad(&mut pts, p_r, (cx + 42.0 * s, cy + 22.0 * s), p_b, 24);
    push_quad(&mut pts, p_b, (cx - 42.0 * s, cy + 22.0 * s), p_l, 24);
    c.fill_polygon(&pts, DIM);
    let check = [cx - 20.0 * s, cy, cx - 5.0 * s, cy + 16.0 * s, cx + 22.0 * s, cy - 16.0 * s];
    c.polyline_flat(&check, 15.0 * s, EMPTY);
    c.polyline_flat(&check, 8.0 * s, HOT);
}

/// 7. `microphone(c, cx, cy, s = 1)`
pub fn microphone(c: &mut DotMask, cx: f32, cy: f32, s: f32) {
    c.round_rect(cx - 17.0 * s, cy - 46.0 * s, 34.0 * s, 58.0 * s, 17.0 * s, HOT);
    c.stroke_arc(cx, cy - 8.0 * s, 30.0 * s, 0.1, PI - 0.1, 7.0 * s, false, DIM);
    c.polyline_flat(&[cx, cy + 22.0 * s, cx, cy + 42.0 * s], 7.0 * s, DIM);
    c.polyline_flat(&[cx - 20.0 * s, cy + 44.0 * s, cx + 20.0 * s, cy + 44.0 * s], 7.0 * s, DIM);
}

/// 8. `phone(c, cx, cy, s = 1)`
pub fn phone(c: &mut DotMask, cx: f32, cy: f32, s: f32) {
    c.round_rect(cx - 26.0 * s, cy - 48.0 * s, 52.0 * s, 96.0 * s, 9.0 * s, DIM);
    c.fill_rect(cx - 20.0 * s, cy - 38.0 * s, 40.0 * s, 72.0 * s, EMPTY);
    c.text_rows(cx - 15.0 * s, cy - 30.0 * s, 30.0 * s, 5, HOT, 12.0 * s);
}

/// 9. `documentPage(c, cx, cy, s = 1)`
pub fn document_page(c: &mut DotMask, cx: f32, cy: f32, s: f32) {
    c.fill_polygon(
        &[
            (cx - 34.0 * s, cy - 46.0 * s),
            (cx + 14.0 * s, cy - 46.0 * s),
            (cx + 34.0 * s, cy - 26.0 * s),
            (cx + 34.0 * s, cy + 46.0 * s),
            (cx - 34.0 * s, cy + 46.0 * s),
        ],
        DIM,
    );
    for i in 0..5 {
        let rw = if i % 2 != 0 { 34.0 } else { 48.0 } * s;
        c.fill_rect(cx - 24.0 * s, cy - 18.0 * s + i as f32 * 13.0 * s, rw, 5.0 * s, EMPTY);
    }
}

/// 10. `outline(c, x, y, w, h, r = 12, t = 5, color = DIM)`
#[allow(clippy::too_many_arguments)]
pub fn outline(c: &mut DotMask, x: f32, y: f32, w: f32, h: f32, r: f32, t: f32, color: u8) {
    c.round_rect(x, y, w, h, r, color);
    c.round_rect(x + t, y + t, w - t * 2.0, h - t * 2.0, (r - t).max(0.0), EMPTY);
}

/// 11. `noteCard(c, x, y, w, h, titled = false)`
pub fn note_card(c: &mut DotMask, x: f32, y: f32, w: f32, h: f32, titled: bool) {
    outline(c, x, y, w, h, 7.0, 4.0, DIM);
    if titled {
        c.fill_rect(x + 10.0, y + 11.0, w * 0.55, 7.0, HOT);
    }
    let rows = (((h - if titled { 32.0 } else { 18.0 }) / 11.0).floor() as isize).max(1) as usize;
    c.text_rows(x + 10.0, y + if titled { 26.0 } else { 13.0 }, w - 20.0, rows, DIM, 11.0);
}

/// 12. `watchmanEye(c, cx, cy, s = 1)`
pub fn watchman_eye(c: &mut DotMask, cx: f32, cy: f32, s: f32) {
    c.stroke_circle(cx, cy, 92.0 * s, 7.0 * s, DIM);
    let p_l = (cx - 70.0 * s, cy);
    let p_r = (cx + 70.0 * s, cy);
    let mut pts = Vec::with_capacity(50);
    pts.push(p_l);
    push_quad(&mut pts, p_l, (cx, cy - 66.0 * s), p_r, 24);
    push_quad(&mut pts, p_r, (cx, cy + 66.0 * s), p_l, 24);
    c.fill_polygon(&pts, DIM);
    c.fill_circle(cx, cy, 30.0 * s, EMPTY);
    c.fill_circle(cx, cy, 22.0 * s, HOT);
    c.fill_circle(cx + 7.0 * s, cy - 7.0 * s, 6.0 * s, EMPTY);
}

/// 13. `gear(c, cx, cy, s = 1, color = DIM)`
pub fn gear(c: &mut DotMask, cx: f32, cy: f32, s: f32, color: u8) {
    for i in 0..8 {
        let a = (i as f32 / 8.0) * TAU;
        c.polyline_flat(
            &[
                cx + a.cos() * 26.0 * s,
                cy + a.sin() * 26.0 * s,
                cx + a.cos() * 40.0 * s,
                cy + a.sin() * 40.0 * s,
            ],
            13.0 * s,
            color,
        );
    }
    c.fill_circle(cx, cy, 30.0 * s, color);
    c.fill_circle(cx, cy, 13.0 * s, EMPTY);
}

/// 14. `cloudShape(c, cx, cy, s = 1, color = DIM)`
pub fn cloud_shape(c: &mut DotMask, cx: f32, cy: f32, s: f32, color: u8) {
    c.fill_circle(cx - 48.0 * s, cy + 8.0 * s, 30.0 * s, color);
    c.fill_circle(cx - 8.0 * s, cy - 18.0 * s, 40.0 * s, color);
    c.fill_circle(cx + 44.0 * s, cy + 2.0 * s, 34.0 * s, color);
    c.round_rect(cx - 76.0 * s, cy + 4.0 * s, 152.0 * s, 34.0 * s, 16.0 * s, color);
}

/// 15. `server(c, cx, cy, s = 1)`
pub fn server(c: &mut DotMask, cx: f32, cy: f32, s: f32) {
    for i in 0..3 {
        let y = cy - 40.0 * s + i as f32 * 28.0 * s;
        c.round_rect(cx - 44.0 * s, y, 88.0 * s, 22.0 * s, 5.0 * s, DIM);
        c.fill_rect(cx - 4.0 * s, y + 8.0 * s, 38.0 * s, 5.0 * s, EMPTY);
        c.fill_circle(cx - 28.0 * s, y + 11.0 * s, 5.0 * s, HOT);
    }
}

/// 16. `building(c, cx, cy, s = 1)`
pub fn building(c: &mut DotMask, cx: f32, cy: f32, s: f32) {
    c.round_rect(cx - 42.0 * s, cy - 56.0 * s, 84.0 * s, 112.0 * s, 4.0 * s, DIM);
    for row in 0..4 {
        for col in 0..3 {
            c.fill_rect(
                cx - 32.0 * s + col as f32 * 24.0 * s,
                cy - 46.0 * s + row as f32 * 21.0 * s,
                14.0 * s,
                12.0 * s,
                EMPTY,
            );
        }
    }
    c.fill_rect(cx - 9.0 * s, cy + 34.0 * s, 18.0 * s, 22.0 * s, HOT);
}

/// 17. `magnifier(c, cx, cy, s = 1)`
pub fn magnifier(c: &mut DotMask, cx: f32, cy: f32, s: f32) {
    c.stroke_circle(cx, cy, 30.0 * s, 9.0 * s, HOT);
    c.polyline_flat(&[cx + 22.0 * s, cy + 22.0 * s, cx + 50.0 * s, cy + 50.0 * s], 12.0 * s, HOT);
}

/// 18. `lock(c, cx, cy, s = 1, color = HOT)`
pub fn lock(c: &mut DotMask, cx: f32, cy: f32, s: f32, color: u8) {
    c.stroke_arc(cx, cy - 8.0 * s, 12.0 * s, PI, 0.0, 6.0 * s, false, color);
    c.polyline_flat(&[cx + 12.0 * s, cy - 8.0 * s, cx + 12.0 * s, cy], 6.0 * s, color);
    c.polyline_flat(&[cx - 12.0 * s, cy - 8.0 * s, cx - 12.0 * s, cy], 6.0 * s, color);
    c.round_rect(cx - 18.0 * s, cy - 2.0 * s, 36.0 * s, 26.0 * s, 4.0 * s, color);
}

/// 19. `soundWaves(c, cx, cy, s = 1, dir = 1, color = HOT)`
pub fn sound_waves(c: &mut DotMask, cx: f32, cy: f32, s: f32, dir: f32, color: u8) {
    let middle = if dir > 0.0 { 0.0 } else { PI };
    for i in 1..=3 {
        c.stroke_arc(
            cx,
            cy,
            20.0 * s * i as f32,
            middle - 0.65,
            middle + 0.65,
            6.0 * s,
            true,
            color,
        );
    }
}

/// 20. `checkMark(c, cx, cy, s = 1, color = HOT)`
pub fn check_mark(c: &mut DotMask, cx: f32, cy: f32, s: f32, color: u8) {
    c.polyline_flat(
        &[cx - 24.0 * s, cy, cx - 6.0 * s, cy + 20.0 * s, cx + 28.0 * s, cy - 22.0 * s],
        10.0 * s,
        color,
    );
}

/// 21. `crossMark(c, cx, cy, s = 1, color = DIM)`
pub fn cross_mark(c: &mut DotMask, cx: f32, cy: f32, s: f32, color: u8) {
    c.polyline_flat(&[cx - 20.0 * s, cy - 20.0 * s, cx + 20.0 * s, cy + 20.0 * s], 9.0 * s, color);
    c.polyline_flat(&[cx + 20.0 * s, cy - 20.0 * s, cx - 20.0 * s, cy + 20.0 * s], 9.0 * s, color);
}

/// 22. `personBust(c, cx, cy, s = 1, color = DIM)`
pub fn person_bust(c: &mut DotMask, cx: f32, cy: f32, s: f32, color: u8) {
    c.fill_circle(cx, cy - 22.0 * s, 19.0 * s, color);
    let p_l = (cx - 34.0 * s, cy + 34.0 * s);
    let p_t = (cx, cy + 2.0 * s);
    let p_r = (cx + 34.0 * s, cy + 34.0 * s);
    let mut pts = Vec::with_capacity(50);
    pts.push(p_l);
    push_quad(&mut pts, p_l, (cx - 34.0 * s, cy + 2.0 * s), p_t, 24);
    push_quad(&mut pts, p_t, (cx + 34.0 * s, cy + 2.0 * s), p_r, 24);
    c.fill_polygon(&pts, color);
}

/// 23. `speakingHead(c, cx, cy, s = 1)`
pub fn speaking_head(c: &mut DotMask, cx: f32, cy: f32, s: f32) {
    c.fill_circle(cx, cy, 62.0 * s, DIM);
    c.fill_polygon(
        &[
            (cx + 54.0 * s, cy - 20.0 * s),
            (cx + 84.0 * s, cy + 14.0 * s),
            (cx + 56.0 * s, cy + 22.0 * s),
            (cx + 52.0 * s, cy + 60.0 * s),
            (cx + 8.0 * s, cy + 62.0 * s),
        ],
        DIM,
    );
    c.round_rect(cx - 30.0 * s, cy + 44.0 * s, 56.0 * s, 50.0 * s, 8.0 * s, DIM);
    let p_l = (cx - 90.0 * s, cy + 170.0 * s);
    let p_t = (cx - 10.0 * s, cy + 92.0 * s);
    let p_r = (cx + 72.0 * s, cy + 170.0 * s);
    let mut pts = Vec::with_capacity(50);
    pts.push(p_l);
    push_quad(&mut pts, p_l, (cx - 88.0 * s, cy + 92.0 * s), p_t, 24);
    push_quad(&mut pts, p_t, (cx + 62.0 * s, cy + 92.0 * s), p_r, 24);
    c.fill_polygon(&pts, DIM);
    c.polyline_flat(
        &[
            cx - 16.0 * s, cy + 54.0 * s,
            cx - 8.0 * s, cy - 16.0 * s,
            cx + 52.0 * s, cy - 32.0 * s,
        ],
        8.0 * s,
        EMPTY,
    );
    c.fill_circle(cx + 36.0 * s, cy - 6.0 * s, 8.0 * s, EMPTY);
    c.polyline_flat(&[cx + 44.0 * s, cy + 34.0 * s, cx + 68.0 * s, cy + 28.0 * s], 7.0 * s, EMPTY);
}

/// 24. `monitor(c, cx, cy, s = 1)`
pub fn monitor(c: &mut DotMask, cx: f32, cy: f32, s: f32) {
    outline(c, cx - 100.0 * s, cy - 76.0 * s, 200.0 * s, 130.0 * s, 9.0 * s, 7.0 * s, DIM);
    c.text_rows(cx - 84.0 * s, cy - 58.0 * s, 168.0 * s, 8, HOT, 12.0 * s);
    c.polyline_flat(&[cx, cy + 56.0 * s, cx, cy + 82.0 * s], 12.0 * s, DIM);
    c.polyline_flat(&[cx - 44.0 * s, cy + 84.0 * s, cx + 44.0 * s, cy + 84.0 * s], 8.0 * s, DIM);
}

/// 25. `laptopFront(c, cx, cy, s = 1)`
pub fn laptop_front(c: &mut DotMask, cx: f32, cy: f32, s: f32) {
    outline(c, cx - 56.0 * s, cy - 44.0 * s, 112.0 * s, 72.0 * s, 6.0 * s, 5.0 * s, DIM);
    c.text_rows(cx - 46.0 * s, cy - 34.0 * s, 92.0 * s, 4, HOT, 12.0 * s);
    c.polyline_flat(&[cx - 70.0 * s, cy + 34.0 * s, cx + 70.0 * s, cy + 34.0 * s], 8.0 * s, DIM);
}

/// 26. `imageIcon(c, cx, cy, s = 1)`
pub fn image_icon(c: &mut DotMask, cx: f32, cy: f32, s: f32) {
    outline(c, cx - 42.0 * s, cy - 34.0 * s, 84.0 * s, 68.0 * s, 6.0 * s, 5.0 * s, DIM);
    c.fill_circle(cx - 18.0 * s, cy - 12.0 * s, 8.0 * s, HOT);
    c.fill_polygon(
        &[
            (cx - 32.0 * s, cy + 26.0 * s),
            (cx - 4.0 * s, cy - 4.0 * s),
            (cx + 12.0 * s, cy + 10.0 * s),
            (cx + 22.0 * s, cy),
            (cx + 34.0 * s, cy + 26.0 * s),
        ],
        DIM,
    );
}

/// 27. `videoIcon(c, cx, cy, s = 1)`
pub fn video_icon(c: &mut DotMask, cx: f32, cy: f32, s: f32) {
    outline(c, cx - 42.0 * s, cy - 34.0 * s, 84.0 * s, 68.0 * s, 6.0 * s, 5.0 * s, DIM);
    c.fill_polygon(
        &[
            (cx - 14.0 * s, cy - 18.0 * s),
            (cx + 20.0 * s, cy),
            (cx - 14.0 * s, cy + 18.0 * s),
        ],
        HOT,
    );
}

/// 28. `noise(c, x, y, w, h, density = 0.42)`
pub fn noise(c: &mut DotMask, x: f32, y: f32, w: f32, h: f32, density: f32) {
    let mut py = 0.0;
    while py < h {
        let mut px = 0.0;
        while px < w {
            let v = js_fract_sin((px + x) as f64 * 12.9898 + (py + y) as f64 * 78.233);
            if v < density {
                c.fill_rect(x + px, y + py, 4.0, 4.0, DIM);
            }
            px += 4.0;
        }
        py += 4.0;
    }
}

/// 29. `downArrow(c, cx, cy, s = 1, color = HOT)`
pub fn down_arrow(c: &mut DotMask, cx: f32, cy: f32, s: f32, color: u8) {
    c.polyline_flat(&[cx, cy - 34.0 * s, cx, cy + 26.0 * s], 11.0 * s, color);
    c.polyline_flat(
        &[cx - 24.0 * s, cy + 4.0 * s, cx, cy + 30.0 * s, cx + 24.0 * s, cy + 4.0 * s],
        11.0 * s,
        color,
    );
}

/// 30. `barChart(c, cx, cy, s = 1)`
pub fn bar_chart(c: &mut DotMask, cx: f32, cy: f32, s: f32) {
    for (i, &bh) in [20.0_f32, 38.0, 30.0, 54.0].iter().enumerate() {
        c.fill_rect(
            cx - 36.0 * s + i as f32 * 19.0 * s,
            cy + 28.0 * s - bh * s,
            14.0 * s,
            bh * s,
            if i == 3 { HOT } else { DIM },
        );
    }
}

/// 31. `codeRows(c, x, y, w, n, gap = 14, color = DIM)`
pub fn code_rows(c: &mut DotMask, x: f32, y: f32, w: f32, n: usize, gap: f32, color: u8) {
    for i in 0..n {
        let v = js_fract_sin((i + 3) as f64 * 12.9898);
        let indent = if i % 4 == 1 { 18.0 } else { 0.0 };
        c.fill_rect(x + indent, y + i as f32 * gap, w * (0.4 + 0.5 * v), 6.0, color);
    }
}

/// 32. `speechBubble(c, x, y, w, h)`
pub fn speech_bubble(c: &mut DotMask, x: f32, y: f32, w: f32, h: f32) {
    outline(c, x, y, w, h, 16.0, 5.0, DIM);
    c.fill_polygon(
        &[
            (x + 40.0, y + h - 2.0),
            (x + 28.0, y + h + 26.0),
            (x + 72.0, y + h - 2.0),
        ],
        DIM,
    );
}

/// 33. `stopSign(c, cx, cy, r)`
pub fn stop_sign(c: &mut DotMask, cx: f32, cy: f32, r: f32) {
    let mut pts = Vec::with_capacity(8);
    for i in 0..8 {
        let a = PI / 8.0 + (i as f32 / 8.0) * TAU;
        pts.push((cx + a.cos() * r, cy + a.sin() * r));
    }
    c.fill_polygon(&pts, HOT);
    c.fill_rect(cx - r * 0.72, cy - 17.0, r * 1.44, 34.0, EMPTY);
}

/// 34. `weekGrid(c, x, y)`
pub fn week_grid(c: &mut DotMask, x: f32, y: f32) {
    const CELL: f32 = 12.0;
    const GAP: f32 = 3.0;
    for col in 0..40 {
        for row in 0..9 {
            let v = js_fract_sin((col + 1) as f64 * 12.9898 + (row + 1) as f64 * 78.233);
            let color = if v < 0.82 { HOT } else { DIM };
            c.fill_rect(
                x + col as f32 * (CELL + GAP),
                y + row as f32 * (CELL + GAP),
                CELL,
                CELL,
                color,
            );
        }
    }
}

/// 35. `ring(c, x, y, r, color = HOT, width = 7)`
pub fn ring(c: &mut DotMask, x: f32, y: f32, r: f32, color: u8, width: f32) {
    c.stroke_circle(x, y, r, width, color);
}

/// 36. `bigQuestion(c, x, y, size = 200)`
pub fn big_question(c: &mut DotMask, x: f32, y: f32, size: f32) {
    c.fill_glyph_question(x, y, size, true, HOT);
}

/// 37. `testList(c, x, y, rows, failed = [])`
pub fn test_list(c: &mut DotMask, x: f32, y: f32, rows: usize, failed: &[usize]) {
    outline(c, x, y, 300.0, rows as f32 * 56.0 + 24.0, 12.0, 5.0, DIM);
    for i in 0..rows {
        let row_y = y + 40.0 + i as f32 * 56.0;
        if failed.contains(&i) {
            cross_mark(c, x + 36.0, row_y, 0.5, HOT);
        } else {
            check_mark(c, x + 36.0, row_y, 0.5, DIM);
        }
        c.fill_rect(x + 70.0, row_y - 4.0, 190.0 - (i % 3) as f32 * 36.0, 7.0, DIM);
    }
}

/// 38. `meter(c, x, y, w, level, color = DIM)`
pub fn meter(c: &mut DotMask, x: f32, y: f32, w: f32, level: f32, color: u8) {
    outline(c, x, y, w, 26.0, 8.0, 4.0, DIM);
    if level > 0.0 {
        let fill_w = ((w - 16.0) * level.min(1.0)).max(6.0);
        c.round_rect(x + 8.0, y + 8.0, fill_w, 10.0, 4.0, color);
    }
    for i in 0..=10 {
        let major = i % 5 == 0;
        c.fill_rect(
            x + 8.0 + ((w - 20.0) * i as f32) / 10.0,
            y - if major { 12.0 } else { 8.0 },
            4.0,
            if major { 8.0 } else { 4.0 },
            DIM,
        );
    }
}

/// 39. `contextBox(c, x, y, w, h, fill, color = DIM)`
pub fn context_box(c: &mut DotMask, x: f32, y: f32, w: f32, h: f32, fill: f32, color: u8) {
    outline(c, x, y, w, h, 12.0, 5.0, DIM);
    let rows = (((h - 26.0) * fill.clamp(0.0, 1.0)) / 13.0).floor().max(0.0) as usize;
    for i in 0..rows {
        let v = js_fract_sin((i + 7) as f64 * 12.9898);
        c.fill_rect(
            x + 14.0,
            y + h - 20.0 - i as f32 * 13.0,
            (w - 28.0) * (0.45 + 0.55 * v),
            7.0,
            color,
        );
    }
}

/// 40. `backpack(c, cx, cy, s = 1, bulge = 0)`
pub fn backpack(c: &mut DotMask, cx: f32, cy: f32, s: f32, bulge: f32) {
    let w = (110.0 + 60.0 * bulge) * s;
    let h = (130.0 + 30.0 * bulge) * s;
    let x = cx - w * 0.5;
    let y = cy - h * 0.5;
    if bulge > 0.0 {
        for (i, &f) in [-0.3_f32, -0.05, 0.2].iter().enumerate() {
            c.round_rect(
                cx + f * w,
                y - (30.0 + (i % 2) as f32 * 16.0) * bulge * s,
                30.0 * s,
                60.0 * s,
                4.0 * s,
                if i == 1 { HOT } else { DIM },
            );
        }
    }
    c.polyline_flat(
        &[
            cx - 24.0 * s, y + 6.0 * s,
            cx - 24.0 * s, y - 16.0 * s,
            cx + 24.0 * s, y - 16.0 * s,
            cx + 24.0 * s, y + 6.0 * s,
        ],
        7.0 * s,
        DIM,
    );
    c.round_rect(x, y, w, h, 26.0 * s, DIM);
    let pocket_y = y + h * 0.45;
    c.round_rect(x + 14.0 * s, pocket_y, w - 28.0 * s, h * 0.4, 14.0 * s, EMPTY);
    c.round_rect(
        x + 22.0 * s,
        pocket_y + 8.0 * s,
        w - 44.0 * s,
        h * 0.4 - 16.0 * s,
        10.0 * s,
        DIM,
    );
    c.polyline_flat(&[x + 18.0 * s, y + h * 0.28, x + w - 18.0 * s, y + h * 0.28], 5.0 * s, HOT);
}

/// 41. `parcel(c, cx, cy, s = 1, color = HOT)`
pub fn parcel(c: &mut DotMask, cx: f32, cy: f32, s: f32, color: u8) {
    c.round_rect(cx - 28.0 * s, cy - 22.0 * s, 56.0 * s, 44.0 * s, 6.0 * s, color);
    c.fill_rect(cx - 2.5 * s, cy - 22.0 * s, 5.0 * s, 44.0 * s, EMPTY);
    c.fill_rect(cx - 28.0 * s, cy - 5.0 * s, 56.0 * s, 5.0 * s, EMPTY);
}

/// 42. `clock(c, cx, cy, s = 1, hours = 3, minutes = 10)`
pub fn clock(c: &mut DotMask, cx: f32, cy: f32, s: f32, hours: f32, minutes: f32) {
    ring(c, cx, cy, 70.0 * s, DIM, 7.0 * s);
    for i in 0..12 {
        let a = (i as f32 / 12.0) * TAU;
        c.fill_circle(
            cx + a.sin() * 54.0 * s,
            cy - a.cos() * 54.0 * s,
            if i % 3 == 0 { 5.0 } else { 3.0 } * s,
            DIM,
        );
    }
    let draw_hand = |c: &mut DotMask, turn: f32, len: f32, width: f32| {
        let a = turn * TAU;
        c.polyline_flat(
            &[cx, cy, cx + a.sin() * len * s, cy - a.cos() * len * s],
            width * s,
            HOT,
        );
    };
    draw_hand(c, ((hours.rem_euclid(12.0)) + minutes / 60.0) / 12.0, 30.0, 8.0);
    draw_hand(c, minutes / 60.0, 46.0, 5.0);
    c.fill_circle(cx, cy, 7.0 * s, HOT);
}

/// 43. `suitcase(c, cx, cy, s = 1, color = DIM)`
pub fn suitcase(c: &mut DotMask, cx: f32, cy: f32, s: f32, color: u8) {
    let w = 100.0 * s;
    let h = 110.0 * s;
    let x = cx - w * 0.5;
    let y = cy - h * 0.5 + 10.0 * s;
    c.polyline_flat(
        &[
            cx - 20.0 * s, y + 2.0 * s,
            cx - 20.0 * s, y - 18.0 * s,
            cx + 20.0 * s, y - 18.0 * s,
            cx + 20.0 * s, y + 2.0 * s,
        ],
        7.0 * s,
        color,
    );
    c.round_rect(x, y, w, h, 14.0 * s, color);
    c.fill_rect(x + w * 0.28, y + 8.0 * s, 6.0 * s, h - 16.0 * s, EMPTY);
    c.fill_rect(x + w * 0.72 - 6.0 * s, y + 8.0 * s, 6.0 * s, h - 16.0 * s, EMPTY);
}

/// 44. `sun(c, cx, cy, s = 1, color = HOT)`
pub fn sun(c: &mut DotMask, cx: f32, cy: f32, s: f32, color: u8) {
    c.fill_circle(cx, cy, 34.0 * s, color);
    for i in 0..12 {
        let a = (i as f32 / 12.0) * TAU;
        c.polyline_flat(
            &[
                cx + a.cos() * 48.0 * s,
                cy + a.sin() * 48.0 * s,
                cx + a.cos() * 66.0 * s,
                cy + a.sin() * 66.0 * s,
            ],
            6.0 * s,
            color,
        );
    }
}

/// 45. `dotBox` / `"box"`
pub fn dot_box(c: &mut DotMask, x: f32, y: f32, w: f32, h: f32, r: f32, color: u8) {
    c.round_rect(x, y, w, h, r, color);
}

/// 46. `dotLine` / `"line"`
pub fn dot_line(c: &mut DotMask, points: &[f32], width: f32, color: u8) {
    c.polyline_flat(points, width, color);
}

// ============================================================================
// `deckDraw.ts`: `runDrawing` + `labelBox` + `paint_scene_mask`
// ============================================================================

fn arg_f32(args: &[Value], i: usize, def: f32) -> f32 {
    args.get(i)
        .and_then(Value::as_f64)
        .map(|v| v as f32)
        .unwrap_or(def)
}

fn arg_usize(args: &[Value], i: usize, def: usize) -> usize {
    args.get(i)
        .and_then(Value::as_f64)
        .map(|v| v.max(0.0) as usize)
        .unwrap_or(def)
}

fn arg_bool(args: &[Value], i: usize, def: bool) -> bool {
    args.get(i).and_then(Value::as_bool).unwrap_or(def)
}

fn arg_str<'a>(args: &'a [Value], i: usize, def: &'a str) -> &'a str {
    args.get(i).and_then(Value::as_str).unwrap_or(def)
}

fn arg_color(args: &[Value], i: usize, def: u8) -> u8 {
    match args.get(i).and_then(Value::as_str) {
        Some("HOT") | Some("#fff") | Some("#ffffff") => HOT,
        Some("DIM") | Some("#777") | Some("#777777") => DIM,
        _ => def,
    }
}

/// Runs one `["name", ...arguments]` entry of a scene's `draw` list (`deckDraw.ts::runDrawing`).
pub fn run_drawing(c: &mut DotMask, cmd: &[Value]) {
    let Some(name) = cmd.first().and_then(Value::as_str) else {
        return;
    };
    let a = &cmd[1..];
    match name {
        "agentFace" => agent_face(
            c,
            arg_f32(a, 0, 320.0),
            arg_f32(a, 1, 220.0),
            arg_f32(a, 2, 1.0),
            arg_str(a, 3, "awake"),
        ),
        "backpack" => backpack(
            c,
            arg_f32(a, 0, 320.0),
            arg_f32(a, 1, 220.0),
            arg_f32(a, 2, 1.0),
            arg_f32(a, 3, 0.0),
        ),
        "barChart" => bar_chart(c, arg_f32(a, 0, 320.0), arg_f32(a, 1, 220.0), arg_f32(a, 2, 1.0)),
        "bigQuestion" => big_question(
            c,
            arg_f32(a, 0, 320.0),
            arg_f32(a, 1, 280.0),
            arg_f32(a, 2, 200.0),
        ),
        "box" => dot_box(
            c,
            arg_f32(a, 0, 0.0),
            arg_f32(a, 1, 0.0),
            arg_f32(a, 2, 40.0),
            arg_f32(a, 3, 40.0),
            arg_f32(a, 4, 6.0),
            arg_color(a, 5, DIM),
        ),
        "browserWindow" => browser_window(
            c,
            arg_f32(a, 0, 0.0),
            arg_f32(a, 1, 0.0),
            arg_f32(a, 2, 200.0),
            arg_f32(a, 3, 140.0),
        ),
        "building" => building(c, arg_f32(a, 0, 320.0), arg_f32(a, 1, 220.0), arg_f32(a, 2, 1.0)),
        "checkMark" => check_mark(
            c,
            arg_f32(a, 0, 320.0),
            arg_f32(a, 1, 220.0),
            arg_f32(a, 2, 1.0),
            arg_color(a, 3, HOT),
        ),
        "clock" => clock(
            c,
            arg_f32(a, 0, 320.0),
            arg_f32(a, 1, 220.0),
            arg_f32(a, 2, 1.0),
            arg_f32(a, 3, 3.0),
            arg_f32(a, 4, 10.0),
        ),
        "cloudShape" => cloud_shape(
            c,
            arg_f32(a, 0, 320.0),
            arg_f32(a, 1, 220.0),
            arg_f32(a, 2, 1.0),
            arg_color(a, 3, DIM),
        ),
        "codeRows" => code_rows(
            c,
            arg_f32(a, 0, 0.0),
            arg_f32(a, 1, 0.0),
            arg_f32(a, 2, 160.0),
            arg_usize(a, 3, 5),
            arg_f32(a, 4, 14.0),
            arg_color(a, 5, DIM),
        ),
        "contextBox" => context_box(
            c,
            arg_f32(a, 0, 0.0),
            arg_f32(a, 1, 0.0),
            arg_f32(a, 2, 140.0),
            arg_f32(a, 3, 180.0),
            arg_f32(a, 4, 0.5),
            arg_color(a, 5, DIM),
        ),
        "crossMark" => cross_mark(
            c,
            arg_f32(a, 0, 320.0),
            arg_f32(a, 1, 220.0),
            arg_f32(a, 2, 1.0),
            arg_color(a, 3, DIM),
        ),
        "database" => database(c, arg_f32(a, 0, 320.0), arg_f32(a, 1, 220.0), arg_f32(a, 2, 1.0)),
        "documentPage" => document_page(c, arg_f32(a, 0, 320.0), arg_f32(a, 1, 220.0), arg_f32(a, 2, 1.0)),
        "downArrow" => down_arrow(
            c,
            arg_f32(a, 0, 320.0),
            arg_f32(a, 1, 220.0),
            arg_f32(a, 2, 1.0),
            arg_color(a, 3, HOT),
        ),
        "gear" => gear(
            c,
            arg_f32(a, 0, 320.0),
            arg_f32(a, 1, 220.0),
            arg_f32(a, 2, 1.0),
            arg_color(a, 3, DIM),
        ),
        "imageIcon" => image_icon(c, arg_f32(a, 0, 320.0), arg_f32(a, 1, 220.0), arg_f32(a, 2, 1.0)),
        "laptopFront" => laptop_front(c, arg_f32(a, 0, 320.0), arg_f32(a, 1, 220.0), arg_f32(a, 2, 1.0)),
        "line" => {
            if let Some(arr) = a.first().and_then(Value::as_array) {
                let pts: Vec<f32> = arr
                    .iter()
                    .filter_map(Value::as_f64)
                    .map(|v| v as f32)
                    .collect();
                dot_line(c, &pts, arg_f32(a, 1, 4.0), arg_color(a, 2, DIM));
            }
        }
        "lock" => lock(
            c,
            arg_f32(a, 0, 320.0),
            arg_f32(a, 1, 220.0),
            arg_f32(a, 2, 1.0),
            arg_color(a, 3, HOT),
        ),
        "magnifier" => magnifier(c, arg_f32(a, 0, 320.0), arg_f32(a, 1, 220.0), arg_f32(a, 2, 1.0)),
        "meter" => meter(
            c,
            arg_f32(a, 0, 0.0),
            arg_f32(a, 1, 0.0),
            arg_f32(a, 2, 180.0),
            arg_f32(a, 3, 0.5),
            arg_color(a, 4, DIM),
        ),
        "microphone" => microphone(c, arg_f32(a, 0, 320.0), arg_f32(a, 1, 220.0), arg_f32(a, 2, 1.0)),
        "monitor" => monitor(c, arg_f32(a, 0, 320.0), arg_f32(a, 1, 220.0), arg_f32(a, 2, 1.0)),
        "noise" => noise(
            c,
            arg_f32(a, 0, 0.0),
            arg_f32(a, 1, 0.0),
            arg_f32(a, 2, 120.0),
            arg_f32(a, 3, 120.0),
            arg_f32(a, 4, 0.42),
        ),
        "noteCard" => note_card(
            c,
            arg_f32(a, 0, 0.0),
            arg_f32(a, 1, 0.0),
            arg_f32(a, 2, 160.0),
            arg_f32(a, 3, 120.0),
            arg_bool(a, 4, false),
        ),
        "outline" => outline(
            c,
            arg_f32(a, 0, 0.0),
            arg_f32(a, 1, 0.0),
            arg_f32(a, 2, 100.0),
            arg_f32(a, 3, 60.0),
            arg_f32(a, 4, 12.0),
            arg_f32(a, 5, 5.0),
            arg_color(a, 6, DIM),
        ),
        "parcel" => parcel(
            c,
            arg_f32(a, 0, 320.0),
            arg_f32(a, 1, 220.0),
            arg_f32(a, 2, 1.0),
            arg_color(a, 3, HOT),
        ),
        "personAtLaptop" => person_at_laptop(
            c,
            arg_f32(a, 0, 200.0),
            arg_f32(a, 1, 280.0),
            arg_f32(a, 2, 1.0),
            arg_bool(a, 3, false),
        ),
        "personBust" => person_bust(
            c,
            arg_f32(a, 0, 320.0),
            arg_f32(a, 1, 220.0),
            arg_f32(a, 2, 1.0),
            arg_color(a, 3, DIM),
        ),
        "phone" => phone(c, arg_f32(a, 0, 320.0), arg_f32(a, 1, 220.0), arg_f32(a, 2, 1.0)),
        "ring" => ring(
            c,
            arg_f32(a, 0, 320.0),
            arg_f32(a, 1, 220.0),
            arg_f32(a, 2, 24.0),
            arg_color(a, 3, HOT),
            arg_f32(a, 4, 7.0),
        ),
        "server" => server(c, arg_f32(a, 0, 320.0), arg_f32(a, 1, 220.0), arg_f32(a, 2, 1.0)),
        "shield" => shield(c, arg_f32(a, 0, 320.0), arg_f32(a, 1, 220.0), arg_f32(a, 2, 1.0)),
        "soundWaves" => sound_waves(
            c,
            arg_f32(a, 0, 320.0),
            arg_f32(a, 1, 220.0),
            arg_f32(a, 2, 1.0),
            arg_f32(a, 3, 1.0),
            arg_color(a, 4, HOT),
        ),
        "speakingHead" => speaking_head(c, arg_f32(a, 0, 320.0), arg_f32(a, 1, 200.0), arg_f32(a, 2, 1.0)),
        "speechBubble" => speech_bubble(
            c,
            arg_f32(a, 0, 0.0),
            arg_f32(a, 1, 0.0),
            arg_f32(a, 2, 200.0),
            arg_f32(a, 3, 100.0),
        ),
        "stopSign" => stop_sign(c, arg_f32(a, 0, 320.0), arg_f32(a, 1, 220.0), arg_f32(a, 2, 58.0)),
        "suitcase" => suitcase(
            c,
            arg_f32(a, 0, 320.0),
            arg_f32(a, 1, 220.0),
            arg_f32(a, 2, 1.0),
            arg_color(a, 3, DIM),
        ),
        "sun" => sun(
            c,
            arg_f32(a, 0, 320.0),
            arg_f32(a, 1, 220.0),
            arg_f32(a, 2, 1.0),
            arg_color(a, 3, HOT),
        ),
        "terminal" => terminal(
            c,
            arg_f32(a, 0, 0.0),
            arg_f32(a, 1, 0.0),
            arg_f32(a, 2, 200.0),
            arg_f32(a, 3, 140.0),
        ),
        "testList" => {
            let failed: Vec<usize> = a
                .get(3)
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_f64)
                        .map(|v| v.max(0.0) as usize)
                        .collect()
                })
                .unwrap_or_default();
            test_list(
                c,
                arg_f32(a, 0, 0.0),
                arg_f32(a, 1, 0.0),
                arg_usize(a, 2, 4),
                &failed,
            );
        }
        "videoIcon" => video_icon(c, arg_f32(a, 0, 320.0), arg_f32(a, 1, 220.0), arg_f32(a, 2, 1.0)),
        "watchmanEye" => watchman_eye(c, arg_f32(a, 0, 320.0), arg_f32(a, 1, 220.0), arg_f32(a, 2, 1.0)),
        "weekGrid" => week_grid(c, arg_f32(a, 0, 20.0), arg_f32(a, 1, 140.0)),
        _ => {}
    }
}

/// Room behind a label, so text is never read over dots (`deckDraw.ts::labelBox`).
pub fn label_box(text: &str, big: bool) -> (f32, f32) {
    let len = text.chars().count() as f32;
    (len * if big { 16.0 } else { 9.0 } + 10.0, if big { 38.0 } else { 22.0 })
}

/// Paints a full `KeynoteScene` (`draw` entries + `labelBox` cutouts) into a `640 × 440` `DotMask`.
pub fn paint_scene_mask(scene: &KeynoteScene) -> DotMask {
    let mut mask = DotMask::new();
    for entry in &scene.draw {
        run_drawing(&mut mask, entry);
    }
    for lbl in &scene.labels {
        let Some(txt) = lbl.first().and_then(Value::as_str) else {
            continue;
        };
        let lx = lbl.get(1).and_then(Value::as_f64).unwrap_or(320.0) as f32;
        let ly = lbl.get(2).and_then(Value::as_f64).unwrap_or(220.0) as f32;
        let big = lbl.get(3).and_then(Value::as_bool) == Some(true);
        let (w, h) = label_box(txt, big);
        mask.clear_rect(lx - w * 0.5, ly - h * 0.5, w, h);
    }
    mask
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pages::explain_deck::orchestrator_deck;
    use serde_json::json;

    #[test]
    fn all_46_drawings_produce_visible_pixels() {
        let samples: Vec<Value> = vec![
            json!(["agentFace", 320, 220, 1.0, "awake"]),
            json!(["backpack", 320, 220, 1.0, 0.5]),
            json!(["barChart", 320, 220, 1.0]),
            json!(["bigQuestion", 320, 300, 180]),
            json!(["box", 100, 100, 80, 60, 8, "HOT"]),
            json!(["browserWindow", 100, 100, 220, 160]),
            json!(["building", 320, 220, 1.0]),
            json!(["checkMark", 320, 220, 1.0, "HOT"]),
            json!(["clock", 320, 220, 1.0, 3, 10]),
            json!(["cloudShape", 320, 220, 1.0, "DIM"]),
            json!(["codeRows", 100, 100, 200, 5, 14, "DIM"]),
            json!(["contextBox", 100, 100, 160, 200, 0.7, "HOT"]),
            json!(["crossMark", 320, 220, 1.0, "HOT"]),
            json!(["database", 320, 220, 1.0]),
            json!(["documentPage", 320, 220, 1.0]),
            json!(["downArrow", 320, 220, 1.0, "HOT"]),
            json!(["gear", 320, 220, 1.0, "DIM"]),
            json!(["imageIcon", 320, 220, 1.0]),
            json!(["laptopFront", 320, 220, 1.0]),
            json!(["line", [100, 200, 500, 200], 6, "DIM"]),
            json!(["lock", 320, 220, 1.0, "HOT"]),
            json!(["magnifier", 320, 220, 1.0]),
            json!(["meter", 100, 200, 240, 0.65, "HOT"]),
            json!(["microphone", 320, 220, 1.0]),
            json!(["monitor", 320, 220, 1.0]),
            json!(["noise", 100, 100, 160, 160, 0.42]),
            json!(["noteCard", 100, 100, 200, 150, true]),
            json!(["outline", 100, 100, 160, 100, 12, 5, "DIM"]),
            json!(["parcel", 320, 220, 1.0, "HOT"]),
            json!(["personAtLaptop", 200, 260, 0.85, true]),
            json!(["personBust", 320, 220, 1.2, "DIM"]),
            json!(["phone", 320, 220, 1.0]),
            json!(["ring", 320, 220, 40, "HOT", 7]),
            json!(["server", 320, 220, 1.0]),
            json!(["shield", 320, 220, 1.0]),
            json!(["soundWaves", 320, 220, 1.0, 1, "HOT"]),
            json!(["speakingHead", 320, 180, 0.9]),
            json!(["speechBubble", 100, 100, 240, 120]),
            json!(["stopSign", 320, 220, 58]),
            json!(["suitcase", 320, 220, 1.0, "DIM"]),
            json!(["sun", 320, 220, 1.0, "HOT"]),
            json!(["terminal", 100, 100, 220, 160]),
            json!(["testList", 100, 80, 4, [1, 3]]),
            json!(["videoIcon", 320, 220, 1.0]),
            json!(["watchmanEye", 320, 220, 1.0]),
            json!(["weekGrid", 20, 140]),
        ];
        assert_eq!(samples.len(), 46);
        for cmd in samples {
            let arr = cmd.as_array().unwrap();
            let mut m = DotMask::new();
            run_drawing(&mut m, arr);
            let lit = m.pixels.iter().filter(|&&v| v != EMPTY).count();
            assert!(lit > 100, "drawing {:?} painted only {lit} pixels", arr[0]);
        }
    }

    #[test]
    fn every_orchestrator_deck_scene_paints_rich_mask() {
        let deck = orchestrator_deck();
        assert!(!deck.slides.is_empty());
        for slide in &deck.slides {
            for (frame, scene) in &slide.scenes {
                let mask = paint_scene_mask(scene);
                let lit = mask.pixels.iter().filter(|&&v| v != EMPTY).count();
                assert!(
                    lit > 1000,
                    "scene {}/{frame} painted only {lit} pixels",
                    slide.id
                );
            }
        }
    }
}
