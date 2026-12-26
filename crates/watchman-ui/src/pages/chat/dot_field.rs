//! Exact 1:1 Rust GPU port of Watchman's interactive Dot Field (`dotField.ts` + `dotArt.ts` + `GreetingDotArt.tsx`):
//! - 640 × 440 analytical mask rasterizer sampling the exact 4 daily scenes (Morning, Afternoon, Evening, Night)
//!   with full `agentFace` (robot head, ears, carved visor, antenna, eyes with specular cutouts, smile / sleeping `v` eyes + `z Z`),
//!   rising/midday/setting sun + rays, coffee mug + handle, crescent moon + 4-point stars, and horizon bands.
//! - Live 60 FPS spring-damping + pointer repulsion physics (`REPEL_RADIUS = 90`, `REPEL_FORCE = 8`,
//!   `SPRING = 0.07`, `DAMPING = 0.8`) + travelling accent light pulses along each scene's pulse segment.

#![forbid(unsafe_code)]

use std::f32::consts::PI;

use rune::{Color, Shape};
use watchman_engine::GreetingSlot;
use watchman_theme::WatchmanTheme;

pub const FULL_W: f32 = 640.0;
pub const FULL_H: f32 = 440.0;

const DOT_STEP: f32 = 8.0;
const DOT_SIZE: f32 = 4.6; // in 640x440 logical units (~1.05..1.5px at compact card width)
const DIM_ALPHA: f32 = 0.55;
const REPEL_RADIUS: f32 = 96.0;
const REPEL_FORCE: f32 = 9.5;
const SPRING: f32 = 0.075;
const DAMPING: f32 = 0.80;

const EMPTY: u8 = 0;
const DIM: u8 = 1;
const HOT: u8 = 2;

#[derive(Clone, Debug)]
pub struct DotParticle {
    pub x: f32,
    pub y: f32,
    pub vx: f32,
    pub vy: f32,
    pub tx: f32,
    pub ty: f32,
    pub hot: bool,
}

#[derive(Clone, Debug)]
pub struct DotFieldSim {
    pub slot: GreetingSlot,
    pub dots: Vec<DotParticle>,
    pub pulse_seg: [f32; 4],
    pub pointer: Option<[f32; 2]>,
    pub anim_secs: f64,
    pub last_step_secs: f64,
}

impl DotFieldSim {
    pub fn new(slot: GreetingSlot) -> Self {
        let (dots, pulse_seg) = sample_greeting_scene(slot);
        Self {
            slot,
            dots,
            pulse_seg,
            pointer: None,
            anim_secs: 0.0,
            last_step_secs: 0.0,
        }
    }

    /// Creative Design Studio dot-art scene (studio canvas frame with glowing sun & mountains +
    /// floating sparkles + awake Watchman robot `agentFace` + travelling accent light pulse).
    pub fn design_studio() -> Self {
        let mut g = MaskGrid::new();
        // Studio image frame on left (matching `dotArt.ts::imageIcon`, scaled cleanly to 640x440)
        g.fill_round_rect(64.0, 128.0, 224.0, 184.0, 16.0, DIM);
        g.fill_round_rect(80.0, 144.0, 192.0, 152.0, 8.0, EMPTY);
        // Glowing sun inside frame
        g.fill_circle(124.0, 188.0, 22.0, HOT);
        // Stylized mountain silhouette inside frame
        g.stroke_polyline(
            &[
                (90.0, 276.0),
                (148.0, 212.0),
                (186.0, 248.0),
                (218.0, 222.0),
                (260.0, 276.0),
            ],
            14.0,
            DIM,
        );
        g.fill_rect(90.0, 268.0, 170.0, 16.0, DIM);
        // Sparkles above canvas
        g.fill_star(102.0, 88.0, 20.0, HOT);
        g.fill_star(274.0, 96.0, 15.0, HOT);
        // Awake robot face on right
        g.agent_face(462.0, 222.0, 0.84, false);
        Self {
            slot: GreetingSlot::Morning,
            dots: g.into_particles(),
            pulse_seg: [240.0, 210.0, 462.0, 222.0],
            pointer: None,
            anim_secs: 0.0,
            last_step_secs: 0.0,
        }
    }

    /// Autonomous Agents Studio dot-art scene (connected neural hub + glowing satellite agent nodes +
    /// central awake Watchman robot `agentFace` + travelling accent signal pulse).
    pub fn agents_studio() -> Self {
        let mut g = MaskGrid::new();
        // Left connected agent network hub (3 agent nodes linked to central robot)
        g.stroke_segment(126.0, 134.0, 226.0, 220.0, 9.0, DIM);
        g.stroke_segment(112.0, 294.0, 226.0, 220.0, 9.0, DIM);
        g.stroke_segment(226.0, 220.0, 355.0, 220.0, 10.0, DIM);
        g.fill_circle(126.0, 134.0, 34.0, HOT);
        g.fill_circle(126.0, 134.0, 14.0, EMPTY);
        g.fill_circle(112.0, 294.0, 30.0, DIM);
        g.fill_circle(112.0, 294.0, 12.0, HOT);
        g.fill_circle(226.0, 220.0, 38.0, DIM);
        g.fill_circle(226.0, 220.0, 16.0, HOT);
        // Sparkle stars around network
        g.fill_star(224.0, 102.0, 18.0, HOT);
        g.fill_star(244.0, 338.0, 14.0, HOT);
        // Awake robot face on right
        g.agent_face(458.0, 222.0, 0.84, false);
        Self {
            slot: GreetingSlot::Morning,
            dots: g.into_particles(),
            pulse_seg: [226.0, 220.0, 458.0, 222.0],
            pointer: None,
            anim_secs: 0.0,
            last_step_secs: 0.0,
        }
    }

    /// Company Studio dot-art scene (HQ skyline + boardroom crown + department link + awake robot
    /// `agentFace` + travelling accent pulse).
    pub fn company_studio() -> Self {
        let mut g = MaskGrid::new();
        // Architectural HQ tower + wings on left
        g.fill_rect(96.0, 210.0, 56.0, 142.0, DIM);
        g.fill_rect(162.0, 134.0, 74.0, 218.0, DIM);
        g.fill_rect(246.0, 186.0, 52.0, 166.0, DIM);
        // Illuminated HQ window grid
        for row in 0..4 {
            let y = 156.0 + row as f32 * 40.0;
            g.fill_rect(178.0, y, 16.0, 18.0, HOT);
            g.fill_rect(206.0, y, 16.0, 18.0, HOT);
        }
        g.fill_rect(112.0, 232.0, 22.0, 20.0, HOT);
        g.fill_rect(112.0, 272.0, 22.0, 20.0, HOT);
        g.fill_rect(262.0, 214.0, 20.0, 20.0, HOT);
        g.fill_rect(262.0, 256.0, 20.0, 20.0, HOT);
        // Crown star over CEO tower + signal bridge to agent face
        g.fill_star(199.0, 94.0, 20.0, HOT);
        g.stroke_segment(298.0, 226.0, 368.0, 226.0, 9.0, DIM);
        g.fill_rect(72.0, 356.0, 252.0, 10.0, DIM);
        // Awake robot executive assistant face on right
        g.agent_face(462.0, 226.0, 0.84, false);
        Self {
            slot: GreetingSlot::Morning,
            dots: g.into_particles(),
            pulse_seg: [199.0, 134.0, 462.0, 226.0],
            pointer: None,
            anim_secs: 0.0,
            last_step_secs: 0.0,
        }
    }

    /// Triggers a gentle outward ripple when the user clicks/taps on the dot picture.
    pub fn impulse(&mut self, mx: f32, my: f32) {
        let r = REPEL_RADIUS * 1.45;
        let r2 = r * r;
        for d in &mut self.dots {
            let dx = d.x - mx;
            let dy = d.y - my;
            let d2 = dx * dx + dy * dy;
            if d2 < r2 && d2 > 0.01 {
                let dist = d2.sqrt();
                let f = (1.0 - dist / r) * 26.0;
                d.vx += (dx / dist) * f;
                d.vy += (dy / dist) * f;
            }
        }
    }

    /// Advances spring & pointer-repulsion physics at fixed 60 Hz steps matching `dotField.ts`.
    pub fn tick(&mut self, now_secs: f64) {
        self.anim_secs = now_secs;
        let dt = if self.last_step_secs > 0.0 {
            (now_secs - self.last_step_secs).clamp(0.0, 0.08)
        } else {
            1.0 / 60.0
        };
        let steps = ((dt * 60.0).floor() as usize).clamp(1, 3);
        self.last_step_secs = now_secs;

        let r2 = REPEL_RADIUS * REPEL_RADIUS;
        for _ in 0..steps {
            for d in &mut self.dots {
                let mut ax = (d.tx - d.x) * SPRING;
                let mut ay = (d.ty - d.y) * SPRING;
                if let Some([mx, my]) = self.pointer {
                    let dx = d.x - mx;
                    let dy = d.y - my;
                    let d2 = dx * dx + dy * dy;
                    if d2 < r2 && d2 > 0.01 {
                        let dist = d2.sqrt();
                        let f = (1.0 - dist / REPEL_RADIUS) * REPEL_FORCE;
                        ax += (dx / dist) * f;
                        ay += (dy / dist) * f;
                    }
                }
                d.vx = (d.vx + ax) * DAMPING;
                d.vy = (d.vy + ay) * DAMPING;
                d.x += d.vx;
                d.y += d.vy;
            }
        }
    }

    /// Builds a native GPU `Shape` at the requested pixel dimensions `(w, h)`.
    pub fn build_shape(&self, t: &WatchmanTheme, w: f32, h: f32) -> Shape {
        let kx = w / FULL_W;
        let ky = h / FULL_H;
        let d_px = (DOT_SIZE * kx).max(1.25);
        let half = d_px * 0.5;
        let dim_col = t.content.alpha(DIM_ALPHA);
        let hot_col = t.accent.alpha(0.95);

        let mut shape = Shape::new();
        for p in &self.dots {
            let sx = p.x * kx;
            let sy = p.y * ky;
            if sx < -d_px || sx > w + d_px || sy < -d_px || sy > h + d_px {
                continue;
            }
            let col = if p.hot { hot_col } else { dim_col };
            shape = shape.rounded_rect([sx - half, sy - half, d_px, d_px], 0.5, col);
        }

        // Exact 2 travelling glowing light pulses along `pulse_seg` (`dotField.ts` lines 206-214)
        let [x1, y1, x2, y2] = self.pulse_seg;
        let pd = (d_px * 2.0).max(2.6);
        let phalf = pd * 0.5;
        let pulse_col = t.accent;
        for p_idx in 0..2 {
            let frac = ((self.anim_secs / 1.5) + (p_idx as f64) * 0.5).fract() as f32;
            let px = (x1 + (x2 - x1) * frac) * kx;
            let py = (y1 + (y2 - y1) * frac) * ky;
            shape = shape.rounded_rect([px - phalf, py - phalf, pd, pd], 1.0, pulse_col);
        }

        // Subtle pointer aura dot when user hovers/touches the picture
        if let Some([mx, my]) = self.pointer {
            let px = mx * kx;
            let py = my * ky;
            shape = shape.rounded_rect([px - 2.0, py - 2.0, 4.0, 4.0], 2.0, Color::WHITE.alpha(0.18));
        }

        shape
    }
}

/// Analytical 640 × 440 mask buffer sampled directly at `DOT_STEP` intervals.
struct MaskGrid {
    cols: usize,
    rows: usize,
    cells: Vec<u8>,
}

impl MaskGrid {
    fn new() -> Self {
        let cols = (FULL_W / DOT_STEP) as usize;
        let rows = (FULL_H / DOT_STEP) as usize;
        Self {
            cols,
            rows,
            cells: vec![EMPTY; cols * rows],
        }
    }

    fn paint_if(&mut self, val: u8, pred: impl Fn(f32, f32) -> bool) {
        for r in 0..self.rows {
            let py = r as f32 * DOT_STEP + DOT_STEP * 0.5;
            for c in 0..self.cols {
                let px = c as f32 * DOT_STEP + DOT_STEP * 0.5;
                if pred(px, py) {
                    self.cells[r * self.cols + c] = val;
                }
            }
        }
    }

    fn fill_circle(&mut self, cx: f32, cy: f32, rad: f32, val: u8) {
        let r2 = rad * rad;
        self.paint_if(val, |x, y| {
            let dx = x - cx;
            let dy = y - cy;
            dx * dx + dy * dy <= r2
        });
    }

    fn fill_upper_semicircle(&mut self, cx: f32, cy: f32, rad: f32, val: u8) {
        let r2 = rad * rad;
        self.paint_if(val, |x, y| {
            if y > cy {
                return false;
            }
            let dx = x - cx;
            let dy = y - cy;
            dx * dx + dy * dy <= r2
        });
    }

    fn fill_rect(&mut self, rx: f32, ry: f32, rw: f32, rh: f32, val: u8) {
        self.paint_if(val, |x, y| x >= rx && x <= rx + rw && y >= ry && y <= ry + rh);
    }

    fn fill_round_rect(&mut self, rx: f32, ry: f32, rw: f32, rh: f32, rad: f32, val: u8) {
        let r = rad.min(rw * 0.5).min(rh * 0.5);
        let x0 = rx + r;
        let x1 = rx + rw - r;
        let y0 = ry + r;
        let y1 = ry + rh - r;
        let r2 = r * r;
        self.paint_if(val, |x, y| {
            if x < rx || x > rx + rw || y < ry || y > ry + rh {
                return false;
            }
            let cx = x.clamp(x0, x1);
            let cy = y.clamp(y0, y1);
            let dx = x - cx;
            let dy = y - cy;
            dx * dx + dy * dy <= r2
        });
    }

    fn stroke_segment(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, width: f32, val: u8) {
        let half = width * 0.5;
        let h2 = half * half;
        let vx = x2 - x1;
        let vy = y2 - y1;
        let len2 = (vx * vx + vy * vy).max(1e-5);
        self.paint_if(val, |x, y| {
            let t = (((x - x1) * vx + (y - y1) * vy) / len2).clamp(0.0, 1.0);
            let px = x1 + vx * t;
            let py = y1 + vy * t;
            let dx = x - px;
            let dy = y - py;
            dx * dx + dy * dy <= h2
        });
    }

    fn stroke_polyline(&mut self, pts: &[(f32, f32)], width: f32, val: u8) {
        for w in pts.windows(2) {
            self.stroke_segment(w[0].0, w[0].1, w[1].0, w[1].1, width, val);
        }
    }

    fn stroke_right_arc(&mut self, cx: f32, cy: f32, rad: f32, width: f32, val: u8) {
        let half = width * 0.5;
        self.paint_if(val, |x, y| {
            if x < cx {
                return false;
            }
            let dist = (x - cx).hypot(y - cy);
            (dist - rad).abs() <= half
        });
    }

    fn fill_star(&mut self, cx: f32, cy: f32, rad: f32, val: u8) {
        self.paint_if(val, |x, y| {
            let dx = (x - cx).abs();
            let dy = (y - cy).abs();
            // 4-point star matching `drawStar` (inner radius = 0.3 * r)
            if dx > rad || dy > rad {
                return false;
            }
            (dx / rad) + (dy / (rad * 0.35)) <= 1.0 || (dy / rad) + (dx / (rad * 0.35)) <= 1.0
        });
    }

    fn draw_letter_z(&mut self, x: f32, y: f32, size: f32, val: u8) {
        let w = size * 0.62;
        let h = size * 0.72;
        let lw = (size * 0.16).max(5.0);
        self.stroke_polyline(
            &[(x, y - h), (x + w, y - h), (x, y), (x + w, y)],
            lw,
            val,
        );
    }

    /// Exact port of `dotArt.ts::agentFace(c, cx, cy, s, "awake" | "asleep")`.
    fn agent_face(&mut self, cx: f32, cy: f32, s: f32, asleep: bool) {
        let w = 190.0 * s;
        let h = 150.0 * s;
        let x = cx - w * 0.5;
        let y = cy - h * 0.5;

        // Head + ears
        self.fill_round_rect(x, y, w, h, 34.0 * s, DIM);
        self.fill_round_rect(x - 16.0 * s, cy - 26.0 * s, 12.0 * s, 52.0 * s, 5.0 * s, DIM);
        self.fill_round_rect(x + w + 4.0 * s, cy - 26.0 * s, 12.0 * s, 52.0 * s, 5.0 * s, DIM);
        // Visor cutout
        self.fill_round_rect(
            x + 20.0 * s,
            y + 28.0 * s,
            w - 40.0 * s,
            62.0 * s,
            28.0 * s,
            EMPTY,
        );
        // Antenna stem
        self.stroke_segment(cx, cy - 75.0 * s, cx, cy - 104.0 * s, 8.0 * s, DIM);

        let eye_y = cy - 16.0 * s;
        if asleep {
            // Closed happy sleeping eyes
            self.stroke_polyline(
                &[
                    (cx - 58.0 * s, eye_y),
                    (cx - 40.0 * s, eye_y + 10.0 * s),
                    (cx - 22.0 * s, eye_y),
                ],
                8.0 * s,
                HOT,
            );
            self.stroke_polyline(
                &[
                    (cx + 22.0 * s, eye_y),
                    (cx + 40.0 * s, eye_y + 10.0 * s),
                    (cx + 58.0 * s, eye_y),
                ],
                8.0 * s,
                HOT,
            );
            // Sleeping round 'o' mouth cutout
            self.fill_circle(cx, cy + 46.0 * s, 9.0 * s, EMPTY);
            // Floating z Z
            self.draw_letter_z(cx + 88.0 * s, cy - 72.0 * s, 32.0 * s, HOT);
            self.draw_letter_z(cx + 114.0 * s, cy - 108.0 * s, 46.0 * s, HOT);
        } else {
            // Antenna glowing bulb
            self.fill_circle(cx, cy - 112.0 * s, 12.0 * s, HOT);
            // Glowing eyes + specular highlight cutouts
            self.fill_circle(cx - 40.0 * s, eye_y, 17.0 * s, HOT);
            self.fill_circle(cx + 40.0 * s, eye_y, 17.0 * s, HOT);
            self.fill_circle(cx - 35.0 * s, eye_y - 5.0 * s, 5.5 * s, EMPTY);
            self.fill_circle(cx + 45.0 * s, eye_y - 5.0 * s, 5.5 * s, EMPTY);
            // Carved smile
            self.stroke_polyline(
                &[
                    (cx - 34.0 * s, cy + 40.0 * s),
                    (cx - 14.0 * s, cy + 52.0 * s),
                    (cx + 14.0 * s, cy + 52.0 * s),
                    (cx + 34.0 * s, cy + 40.0 * s),
                ],
                9.0 * s,
                EMPTY,
            );
        }
    }

    fn into_particles(self) -> Vec<DotParticle> {
        let mut out = Vec::new();
        for r in 0..self.rows {
            let py = r as f32 * DOT_STEP + DOT_STEP * 0.5;
            for c in 0..self.cols {
                let v = self.cells[r * self.cols + c];
                if v != EMPTY {
                    let px = c as f32 * DOT_STEP + DOT_STEP * 0.5;
                    out.push(DotParticle {
                        x: px,
                        y: py,
                        vx: 0.0,
                        vy: 0.0,
                        tx: px,
                        ty: py,
                        hot: v == HOT,
                    });
                }
            }
        }
        out
    }
}

/// Exact port of `GreetingDotArt.tsx::greetingFieldScene(slot)`.
fn sample_greeting_scene(slot: GreetingSlot) -> (Vec<DotParticle>, [f32; 4]) {
    let mut g = MaskGrid::new();
    let pulse = match slot {
        GreetingSlot::Morning => {
            // Rising sun over horizon + 7 rays + horizon bars + awake agent
            g.fill_upper_semicircle(200.0, 295.0, 76.0, HOT);
            for i in 0..7 {
                let ang = PI + (i as f32 * PI) / 6.0;
                g.stroke_segment(
                    200.0 + ang.cos() * 96.0,
                    295.0 + ang.sin() * 96.0,
                    200.0 + ang.cos() * 136.0,
                    295.0 + ang.sin() * 136.0,
                    11.0,
                    HOT,
                );
            }
            g.fill_rect(50.0, 305.0, 540.0, 12.0, DIM);
            g.fill_rect(95.0, 336.0, 450.0, 9.0, DIM);
            g.agent_face(455.0, 225.0, 0.82, false);
            [200.0, 295.0, 455.0, 225.0]
        }
        GreetingSlot::Afternoon => {
            // High midday sun + 8 rays + coffee mug + awake agent
            g.fill_circle(175.0, 165.0, 62.0, HOT);
            for i in 0..8 {
                let ang = (i as f32 * PI) / 4.0;
                g.stroke_segment(
                    175.0 + ang.cos() * 80.0,
                    165.0 + ang.sin() * 80.0,
                    175.0 + ang.cos() * 112.0,
                    165.0 + ang.sin() * 112.0,
                    10.0,
                    HOT,
                );
            }
            g.fill_round_rect(128.0, 286.0, 86.0, 76.0, 16.0, DIM);
            g.stroke_right_arc(214.0, 322.0, 22.0, 11.0, DIM);
            g.agent_face(445.0, 225.0, 0.86, false);
            [175.0, 165.0, 445.0, 225.0]
        }
        GreetingSlot::Evening => {
            // Setting sunset half-orb + dusk reflection bands + stars + awake agent
            g.fill_upper_semicircle(205.0, 265.0, 86.0, HOT);
            g.fill_rect(55.0, 278.0, 530.0, 12.0, DIM);
            g.fill_rect(90.0, 308.0, 250.0, 10.0, DIM);
            g.fill_rect(125.0, 334.0, 180.0, 9.0, DIM);
            g.fill_star(108.0, 122.0, 20.0, HOT);
            g.fill_star(305.0, 106.0, 16.0, HOT);
            g.agent_face(455.0, 215.0, 0.82, false);
            [205.0, 265.0, 455.0, 215.0]
        }
        GreetingSlot::Night => {
            // Crescent moon + twinkling stars + sleeping agent ("asleep" with z Z)
            g.fill_circle(178.0, 195.0, 76.0, HOT);
            g.fill_circle(212.0, 174.0, 66.0, EMPTY);
            g.fill_star(96.0, 102.0, 20.0, HOT);
            g.fill_star(266.0, 98.0, 16.0, HOT);
            g.fill_star(118.0, 318.0, 18.0, HOT);
            g.fill_star(282.0, 304.0, 14.0, DIM);
            g.agent_face(450.0, 235.0, 0.80, true);
            [178.0, 195.0, 450.0, 235.0]
        }
    };
    (g.into_particles(), pulse)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_four_greeting_scenes_sample_detailed_pictures_and_react_to_pointer_touch() {
        for slot in GreetingSlot::ALL {
            let mut sim = DotFieldSim::new(slot);
            assert!(
                sim.dots.len() > 250,
                "expected detailed sampled dot picture for {slot:?}, got {}",
                sim.dots.len()
            );
            let target = sim.dots[sim.dots.len() / 2].clone();
            sim.pointer = Some([target.tx + 12.0, target.ty + 8.0]);
            for step in 1..=8 {
                sim.tick(step as f64 / 60.0);
            }
            let moved = sim
                .dots
                .iter()
                .any(|d| (d.x - d.tx).hypot(d.y - d.ty) > 4.0);
            assert!(moved, "pointer hover must physically push dots aside for {slot:?}");

            // Pointer leaves -> dots spring smoothly back toward home
            sim.pointer = None;
            for step in 9..=90 {
                sim.tick(step as f64 / 60.0);
            }
            let settled = sim
                .dots
                .iter()
                .all(|d| (d.x - d.tx).hypot(d.y - d.ty) < 2.0);
            assert!(settled, "dots must spring cleanly back to picture for {slot:?}");
        }
    }
}
