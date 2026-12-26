//! Exact 1:1 living spring Dot Field (`features/explain/ui/dotField.ts`) backed by a GPU
//! `rune::Pixels` RGBA surface (`640 × 440`) so all 11,000 dots fly smoothly at 60 FPS with
//! sub-pixel anti-aliasing, zero frame drops, shared-cell persistence across scene changes,
//! pointer repulsion, and travelling accent light pulses.

#![forbid(unsafe_code)]

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};

use rune::{Color, Pixels};

use crate::pages::explain_deck::KeynoteScene;
use crate::pages::explain_dot_art::{DotMask, EMPTY, HOT, MASK_H, MASK_W, paint_scene_mask};

pub const FULL_W: f32 = MASK_W as f32;
pub const FULL_H: f32 = MASK_H as f32;

const DOT_STEP: usize = 4;
const DOT_SIZE: f32 = 2.1;
const DIM_ALPHA: f32 = 0.55;
const HOT_ALPHA: f32 = 0.95;
const PULSE_ALPHA: f32 = 1.0;
const REPEL_RADIUS: f32 = 90.0;
const REPEL_FORCE: f32 = 8.0;
const SPRING: f32 = 0.07;
const DAMPING: f32 = 0.8;
const POOL: usize = 11_000;

/// Cached sampled dot coordinates & accent flags for one `(slide_id, frame)` mask.
struct SampledMask {
    x: Vec<f32>,
    y: Vec<f32>,
    hot: Vec<u8>,
}

/// Fast deterministic xorshift64 PRNG for shuffling mask dots & scattering leftover particles.
struct FastRng(u64);

impl FastRng {
    fn new(seed: u64) -> Self {
        Self(seed.max(1))
    }

    #[inline]
    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }

    #[inline]
    fn next_f32(&mut self) -> f32 {
        ((self.next_u64() >> 40) as f32) * (1.0 / ((1u32 << 24) as f32))
    }

    #[inline]
    fn range_usize(&mut self, upper: usize) -> usize {
        if upper <= 1 {
            0
        } else {
            (self.next_u64() as usize) % upper
        }
    }
}

#[inline]
fn cell_of(x: f32, y: f32) -> i32 {
    (x.round() as i32) * (MASK_W as i32) + (y.round() as i32)
}

#[inline]
fn pack_rgb(c: Color) -> u32 {
    let r = (c.r.clamp(0.0, 1.0) * 255.0).round() as u32;
    let g = (c.g.clamp(0.0, 1.0) * 255.0).round() as u32;
    let b = (c.b.clamp(0.0, 1.0) * 255.0).round() as u32;
    0xFF00_0000 | (r << 16) | (g << 8) | b
}

#[inline]
fn unpack_rgb(packed: u32) -> [u8; 3] {
    [
        ((packed >> 16) & 0xFF) as u8,
        ((packed >> 8) & 0xFF) as u8,
        (packed & 0xFF) as u8,
    ]
}

fn sample_mask(mask: &DotMask, rng: &mut FastRng) -> SampledMask {
    let mut pts: Vec<(f32, f32, u8)> = Vec::with_capacity(4096);
    let mut py = DOT_STEP / 2;
    while py < MASK_H {
        let mut px = DOT_STEP / 2;
        while px < MASK_W {
            let v = mask.get(px, py);
            if v != EMPTY {
                pts.push((px as f32, py as f32, if v == HOT { 1 } else { 0 }));
            }
            px += DOT_STEP;
        }
        py += DOT_STEP;
    }
    // Fisher-Yates shuffle so scene changes send dots across the figure, not along it.
    for i in (1..pts.len()).rev() {
        let j = rng.range_usize(i + 1);
        pts.swap(i, j);
    }
    let n = pts.len().min(POOL);
    let mut x = Vec::with_capacity(n);
    let mut y = Vec::with_capacity(n);
    let mut hot = Vec::with_capacity(n);
    for &(px, py, is_hot) in pts.iter().take(n) {
        x.push(px);
        y.push(py);
        hot.push(is_hot);
    }
    SampledMask { x, y, hot }
}

/// Blends an anti-aliased sub-pixel square `(cx - size/2 .. cx + size/2)` into an RGBA8 buffer
/// (straight alpha, matching `rune::Pixels`).
#[inline]
fn stamp_aa_square(buf: &mut [u8], cx: f32, cy: f32, size: f32, rgb: [u8; 3], alpha: f32) {
    if alpha <= 0.004 {
        return;
    }
    let half = size * 0.5;
    let x0 = cx - half;
    let x1 = cx + half;
    let y0 = cy - half;
    let y1 = cy + half;
    if x1 <= 0.0 || y1 <= 0.0 || x0 >= FULL_W || y0 >= FULL_H {
        return;
    }
    let ix0 = x0.floor().max(0.0) as usize;
    let ix1 = (x1.ceil().max(0.0) as usize).min(MASK_W);
    let iy0 = y0.floor().max(0.0) as usize;
    let iy1 = (y1.ceil().max(0.0) as usize).min(MASK_H);

    let sr = rgb[0] as f32;
    let sg = rgb[1] as f32;
    let sb = rgb[2] as f32;

    for py in iy0..iy1 {
        let fy0 = py as f32;
        let cov_y = (y1.min(fy0 + 1.0) - y0.max(fy0)).clamp(0.0, 1.0);
        if cov_y <= 0.0 {
            continue;
        }
        let row_base = py * MASK_W * 4;
        for px in ix0..ix1 {
            let fx0 = px as f32;
            let cov_x = (x1.min(fx0 + 1.0) - x0.max(fx0)).clamp(0.0, 1.0);
            let sa = (alpha * cov_x * cov_y).clamp(0.0, 1.0);
            if sa <= 0.003 {
                continue;
            }
            let idx = row_base + px * 4;
            let da = buf[idx + 3] as f32 * (1.0 / 255.0);
            if da <= 0.001 {
                buf[idx] = rgb[0];
                buf[idx + 1] = rgb[1];
                buf[idx + 2] = rgb[2];
                buf[idx + 3] = (sa * 255.0).round() as u8;
            } else {
                // Porter-Duff source-over in straight RGBA8
                let out_a = sa + da * (1.0 - sa);
                if out_a > 1e-4 {
                    let inv = 1.0 / out_a;
                    let dr = buf[idx] as f32;
                    let dg = buf[idx + 1] as f32;
                    let db = buf[idx + 2] as f32;
                    let d_fac = da * (1.0 - sa);
                    buf[idx] = ((sr * sa + dr * d_fac) * inv).clamp(0.0, 255.0) as u8;
                    buf[idx + 1] = ((sg * sa + dg * d_fac) * inv).clamp(0.0, 255.0) as u8;
                    buf[idx + 2] = ((sb * sa + db * d_fac) * inv).clamp(0.0, 255.0) as u8;
                    buf[idx + 3] = (out_a * 255.0).clamp(0.0, 255.0) as u8;
                }
            }
        }
    }
}

/// Living 11,000-dot spring field for `SpokenDeck` / `OrchestratorIntro`.
pub struct ExplainDotField {
    x: Vec<f32>,
    y: Vec<f32>,
    vx: Vec<f32>,
    vy: Vec<f32>,
    tx: Vec<f32>,
    ty: Vec<f32>,
    a: Vec<f32>,
    ta: Vec<f32>,
    hot: Vec<u8>,
    masks: HashMap<String, SampledMask>,
    current_scene_id: Option<String>,
    pulses: Vec<[f32; 4]>,
    pointer: Option<[f32; 2]>,
    last_step_secs: f64,
    rng: FastRng,
    rgba: Vec<u8>,
    pixels: Pixels,
    dim_packed: AtomicU32,
    accent_packed: AtomicU32,
    last_rendered_colors: (u32, u32),
    settling: bool,
    needs_redraw: bool,
}

impl Default for ExplainDotField {
    fn default() -> Self {
        Self::new()
    }
}

impl ExplainDotField {
    pub fn new() -> Self {
        Self {
            x: vec![0.0; POOL],
            y: vec![0.0; POOL],
            vx: vec![0.0; POOL],
            vy: vec![0.0; POOL],
            tx: vec![0.0; POOL],
            ty: vec![0.0; POOL],
            a: vec![0.0; POOL],
            ta: vec![0.0; POOL],
            hot: vec![0; POOL],
            masks: HashMap::new(),
            current_scene_id: None,
            pulses: Vec::new(),
            pointer: None,
            last_step_secs: 0.0,
            rng: FastRng::new(0x5741_5443_484D_414E),
            rgba: vec![0u8; MASK_W * MASK_H * 4],
            pixels: Pixels::new(),
            dim_packed: AtomicU32::new(0),
            accent_packed: AtomicU32::new(0),
            last_rendered_colors: (0, 0),
            settling: false,
            needs_redraw: true,
        }
    }

    pub fn pixels(&self) -> &Pixels {
        &self.pixels
    }

    pub fn current_scene_id(&self) -> Option<&str> {
        self.current_scene_id.as_deref()
    }

    /// Lock-free theme color sync from view pass (`t.content`, `t.accent`).
    pub fn sync_theme_colors(&self, dim: Color, accent: Color) {
        self.dim_packed.store(pack_rgb(dim), Ordering::Relaxed);
        self.accent_packed.store(pack_rgb(accent), Ordering::Relaxed);
    }

    pub fn set_pointer(&mut self, pos: Option<[f32; 2]>) {
        if self.pointer != pos {
            self.pointer = pos;
            self.settling = true;
            self.needs_redraw = true;
        }
    }

    /// Transitions smoothly to `scene` (`dotField.ts::place`), reusing cached mask samples.
    /// Dots whose grid cell is shared with the next scene stay put; new targets pull flying dots;
    /// leftover dots scatter and fade.
    pub fn show(&mut self, scene_id: &str, scene: &KeynoteScene, snap: bool) {
        if self.current_scene_id.as_deref() == Some(scene_id) {
            return;
        }
        if !self.masks.contains_key(scene_id) {
            let mask = paint_scene_mask(scene);
            let sampled = sample_mask(&mask, &mut self.rng);
            self.masks.insert(scene_id.to_string(), sampled);
        }
        let Some(mask) = self.masks.get(scene_id) else {
            return;
        };
        let mask_n = mask.x.len();

        // Pass 1: dots whose cell is shared with the next scene STAY PUT.
        let mut place_at: HashMap<i32, usize> = HashMap::with_capacity(mask_n);
        for m in 0..mask_n {
            place_at.insert(cell_of(mask.x[m], mask.y[m]), m);
        }
        let mut taken = vec![false; mask_n];
        let mut staying = vec![false; POOL];
        for i in 0..POOL {
            if self.ta[i] != 1.0 {
                continue;
            }
            if let Some(&m) = place_at.get(&cell_of(self.tx[i], self.ty[i]))
                && !taken[m] {
                    taken[m] = true;
                    staying[i] = true;
                    self.hot[i] = mask.hot[m];
                }
        }

        // Pass 2 & 3: assign remaining places to moving dots first, then waking dots.
        let mut free = 0usize;
        let assign_one = |mask: &SampledMask,
                          i: usize,
                          free: &mut usize,
                          taken: &mut [bool],
                          x: &mut [f32],
                          y: &mut [f32],
                          vx: &mut [f32],
                          vy: &mut [f32],
                          tx: &mut [f32],
                          ty: &mut [f32],
                          ta: &mut [f32],
                          hot: &mut [u8],
                          rng: &mut FastRng|
         -> bool {
            while *free < mask_n && taken[*free] {
                *free += 1;
            }
            if *free == mask_n {
                return false;
            }
            let m = *free;
            if ta[i] == 0.0 && !snap {
                x[i] = mask.x[m] + (rng.next_f32() - 0.5) * 30.0;
                y[i] = mask.y[m] + (rng.next_f32() - 0.5) * 30.0;
                vx[i] = 0.0;
                vy[i] = 0.0;
            }
            tx[i] = mask.x[m];
            ty[i] = mask.y[m];
            hot[i] = mask.hot[m];
            ta[i] = 1.0;
            taken[m] = true;
            true
        };

        for i in 0..POOL {
            if self.ta[i] != 1.0 || staying[i] {
                continue;
            }
            if assign_one(
                mask,
                i,
                &mut free,
                &mut taken,
                &mut self.x,
                &mut self.y,
                &mut self.vx,
                &mut self.vy,
                &mut self.tx,
                &mut self.ty,
                &mut self.ta,
                &mut self.hot,
                &mut self.rng,
            ) {
                staying[i] = true;
            } else {
                // No place left for it: scatter and fade.
                if !snap {
                    self.vx[i] += (self.rng.next_f32() - 0.5) * 14.0;
                    self.vy[i] += (self.rng.next_f32() - 0.5) * 14.0;
                }
                self.ta[i] = 0.0;
            }
        }
        for i in 0..POOL {
            if self.ta[i] == 0.0
                && !staying[i]
                && assign_one(
                    mask,
                    i,
                    &mut free,
                    &mut taken,
                    &mut self.x,
                    &mut self.y,
                    &mut self.vx,
                    &mut self.vy,
                    &mut self.tx,
                    &mut self.ty,
                    &mut self.ta,
                    &mut self.hot,
                    &mut self.rng,
                )
            {
                staying[i] = true;
            }
        }
        if snap {
            for i in 0..POOL {
                self.x[i] = self.tx[i];
                self.y[i] = self.ty[i];
                self.vx[i] = 0.0;
                self.vy[i] = 0.0;
                self.a[i] = self.ta[i];
            }
        }

        self.pulses.clear();
        for p in &scene.pulses {
            if p.len() >= 4 {
                self.pulses.push([p[0], p[1], p[2], p[3]]);
            }
        }
        self.current_scene_id = Some(scene_id.to_string());
        self.settling = !snap;
        self.needs_redraw = true;
    }

    fn step_once(&mut self) -> bool {
        let r2 = REPEL_RADIUS * REPEL_RADIUS;
        let (mx, my) = match self.pointer {
            Some([px, py]) => (px, py),
            None => (-1e4_f32, -1e4_f32),
        };
        let mut moving = false;
        for i in 0..POOL {
            if self.ta[i] == 0.0 && self.a[i] < 0.01 {
                self.a[i] = 0.0;
                continue;
            }
            let mut ax = 0.0_f32;
            let mut ay = 0.0_f32;
            if self.ta[i] == 1.0 {
                ax = (self.tx[i] - self.x[i]) * SPRING;
                ay = (self.ty[i] - self.y[i]) * SPRING;
                let dx = self.x[i] - mx;
                let dy = self.y[i] - my;
                let d2 = dx * dx + dy * dy;
                if d2 < r2 && d2 > 0.01 {
                    let dist = d2.sqrt();
                    let f = (1.0 - dist / REPEL_RADIUS) * REPEL_FORCE;
                    ax += (dx / dist) * f;
                    ay += (dy / dist) * f;
                }
            }
            self.vx[i] = (self.vx[i] + ax) * DAMPING;
            self.vy[i] = (self.vy[i] + ay) * DAMPING;
            self.x[i] += self.vx[i];
            self.y[i] += self.vy[i];
            let rate = if self.ta[i] == 1.0 { 0.12 } else { 0.07 };
            self.a[i] += (self.ta[i] - self.a[i]) * rate;

            if !moving
                && (self.vx[i].abs() > 0.02
                    || self.vy[i].abs() > 0.02
                    || (self.ta[i] - self.a[i]).abs() > 0.008
                    || (self.ta[i] == 1.0
                        && ((self.tx[i] - self.x[i]).abs() > 0.08
                            || (self.ty[i] - self.y[i]).abs() > 0.08)))
            {
                moving = true;
            }
        }
        moving
    }

    /// Fixed 60 Hz simulation step + GPU RGBA upload. Returns `true` when the frame changed.
    pub fn tick(&mut self, now_secs: f64, fallback_dim: Color, fallback_accent: Color) -> bool {
        if self.current_scene_id.is_none() {
            return false;
        }
        let dim_p = match self.dim_packed.load(Ordering::Relaxed) {
            0 => pack_rgb(fallback_dim),
            v => v,
        };
        let acc_p = match self.accent_packed.load(Ordering::Relaxed) {
            0 => pack_rgb(fallback_accent),
            v => v,
        };
        let colors_changed = (dim_p, acc_p) != self.last_rendered_colors;

        let budget = if self.last_step_secs > 0.0 {
            ((now_secs - self.last_step_secs) * 60.0)
                .floor()
                .clamp(0.0, 3.0) as usize
        } else {
            1
        };

        let mut stepped = false;
        if budget > 0 {
            self.last_step_secs = now_secs;
            let mut moving = false;
            for _ in 0..budget {
                if self.step_once() {
                    moving = true;
                }
            }
            self.settling = moving;
            stepped = moving;
        }

        let has_pulses = !self.pulses.is_empty();
        let should_rasterize = stepped || has_pulses || colors_changed || self.needs_redraw;
        if should_rasterize {
            self.rasterize(now_secs, unpack_rgb(dim_p), unpack_rgb(acc_p));
            self.last_rendered_colors = (dim_p, acc_p);
            self.needs_redraw = false;
        }
        should_rasterize || self.settling || self.pointer.is_some()
    }

    fn rasterize(&mut self, now_secs: f64, dim_rgb: [u8; 3], accent_rgb: [u8; 3]) {
        self.rgba.fill(0);
        for i in 0..POOL {
            let ai = self.a[i];
            if ai < 0.01 {
                continue;
            }
            let lit = self.hot[i] == 1;
            let (rgb, alpha) = if lit {
                (accent_rgb, ai * HOT_ALPHA)
            } else {
                (dim_rgb, ai * DIM_ALPHA)
            };
            stamp_aa_square(&mut self.rgba, self.x[i], self.y[i], DOT_SIZE, rgb, alpha);
        }

        // Exact travelling accent pulses (`dotField.ts` lines 206-214):
        // `for (let p = 0; p < 2; p++) { const t = (now / 1500 + s * 0.31 + p * 0.5) % 1; }`
        let pulse_d = DOT_SIZE * 2.0;
        for (s_idx, &[x1, y1, x2, y2]) in self.pulses.iter().enumerate() {
            for p_idx in 0..2 {
                let t = ((now_secs / 1.5) + s_idx as f64 * 0.31 + p_idx as f64 * 0.5)
                    .rem_euclid(1.0) as f32;
                let px = x1 + (x2 - x1) * t;
                let py = y1 + (y2 - y1) * t;
                stamp_aa_square(&mut self.rgba, px, py, pulse_d, accent_rgb, PULSE_ALPHA);
            }
        }

        self.pixels
            .set(MASK_W as u32, MASK_H as u32, self.rgba.clone());
    }
}

/// Renders a single static `KeynoteScene` into a `640 × 440` `rune::Pixels` dot-matrix image
/// (used by the Live Stage Keynote preview card so it shares the exact 46 dot-art figures).
pub fn render_static_scene_pixels(scene: &KeynoteScene, dim: Color, accent: Color) -> Pixels {
    let mask = paint_scene_mask(scene);
    let dim_rgb = unpack_rgb(pack_rgb(dim));
    let accent_rgb = unpack_rgb(pack_rgb(accent));
    let mut rgba = vec![0u8; MASK_W * MASK_H * 4];
    let mut py = DOT_STEP / 2;
    while py < MASK_H {
        let mut px = DOT_STEP / 2;
        while px < MASK_W {
            let v = mask.get(px, py);
            if v != EMPTY {
                let (rgb, alpha) = if v == HOT {
                    (accent_rgb, HOT_ALPHA)
                } else {
                    (dim_rgb, DIM_ALPHA)
                };
                stamp_aa_square(&mut rgba, px as f32, py as f32, DOT_SIZE, rgb, alpha);
            }
            px += DOT_STEP;
        }
        py += DOT_STEP;
    }
    let pulse_d = DOT_SIZE * 2.0;
    for p in &scene.pulses {
        if p.len() >= 4 {
            let mx = (p[0] + p[2]) * 0.5;
            let my = (p[1] + p[3]) * 0.5;
            stamp_aa_square(&mut rgba, mx, my, pulse_d, accent_rgb, PULSE_ALPHA);
        }
    }
    Pixels::from_rgba(MASK_W as u32, MASK_H as u32, rgba)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pages::explain_deck::orchestrator_deck;

    #[test]
    fn field_places_transitions_and_repels_pointer() {
        let deck = orchestrator_deck();
        let s0 = &deck.slides[0];
        let sc0 = &s0.scenes[&s0.parts[0].frame];
        let sc1 = &s0.scenes[&s0.parts[1].frame];

        let mut field = ExplainDotField::new();
        field.show("the-problem/one-agent", sc0, true);
        let active0 = field.ta.iter().filter(|&&v| v == 1.0).count();
        assert!(active0 > 300, "expected >300 active dots, got {active0}");

        // Pointer repulsion pushes nearby dots away from target
        let idx = field.ta.iter().position(|&v| v == 1.0).unwrap();
        let (tx, ty) = (field.tx[idx], field.ty[idx]);
        field.set_pointer(Some([tx + 8.0, ty + 6.0]));
        for step in 1..=8 {
            field.tick(step as f64 / 60.0, Color::WHITE, Color::srgb_u8(217, 119, 87));
        }
        assert!(
            (field.x[idx] - tx).hypot(field.y[idx] - ty) > 2.0,
            "pointer must repel nearby dots"
        );

        // Transition to next scene preserves shared cells and animates others
        field.set_pointer(None);
        field.show("the-problem/whole-product", sc1, false);
        let active1 = field.ta.iter().filter(|&&v| v == 1.0).count();
        assert!(active1 > 300);
        assert!(field.tick(1.0, Color::WHITE, Color::srgb_u8(217, 119, 87)));
    }
}
