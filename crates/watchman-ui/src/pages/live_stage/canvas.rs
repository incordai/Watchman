//! Pure-Rust GPU vector renderers for Watchman Live Stage (`hang.live` counterpart):
//! - `hang_rainbow_bg`: animated wobbling diagonal rainbow lines on `#060608`
//! - `uma_work_blob_canvas`: transparent liquid-glass Uma WorkBlob with full rubber jelly vertex deformation
//! - `jelly_tile_chrome`: jelly-deformed `#040406` outer border + audio-reactive ripple ring (with bleed so curves never clip)

#![forbid(unsafe_code)]

use rune::{Color, El, LineCap, Shape, canvas};
use watchman_theme::srgb;

use crate::state::{JellyDeform, UmaBlobVisualState};

pub const JELLY_BLEED: f32 = 24.0;

fn hsl_to_color(h_deg: f32, s: f32, l: f32, alpha: f32) -> Color {
    let h = ((h_deg % 360.0) + 360.0) % 360.0;
    let c = (1.0 - (2.0 * l - 1.0).abs()) * s;
    let x = c * (1.0 - ((h / 60.0) % 2.0 - 1.0).abs());
    let m = l - c * 0.5;
    let (r1, g1, b1) = match (h as i32) / 60 {
        0 => (c, x, 0.0),
        1 => (x, c, 0.0),
        2 => (0.0, c, x),
        3 => (0.0, x, c),
        4 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    srgb(
        ((r1 + m).clamp(0.0, 1.0) * 255.0) as u8,
        ((g1 + m).clamp(0.0, 1.0) * 255.0) as u8,
        ((b1 + m).clamp(0.0, 1.0) * 255.0) as u8,
    )
    .alpha(alpha)
}

/// Animated wobbling diagonal rainbow lines matching `moq-dev/hang.live`'s `background.frag`.
pub fn hang_rainbow_bg(w: f32, h: f32, time_sec: f64) -> El {
    let t = time_sec as f32;
    let mut shape = Shape::new();
    let cx = w * 0.5;
    let cy = h * 0.5;
    let angle = -0.32_f32;
    let cos_a = angle.cos();
    let sin_a = angle.sin();
    let span = w.hypot(h) * 0.65;
    let spacing = 30.0_f32;
    let half_lines = (span / spacing).ceil() as i32;

    for i in -half_lines..=half_lines {
        let base_y = i as f32 * spacing;
        let hue = i as f32 * 25.0 + t * 8.0;
        let col = hsl_to_color(hue, 0.75, 0.52, 0.14);
        let mut pts = Vec::with_capacity(18);
        let steps = 16usize;
        for step in 0..=steps {
            let lx = -span + (2.0 * span) * (step as f32 / steps as f32);
            let wobble = (lx * 0.008 + t * 0.65 + i as f32 * 0.9).sin() * 4.5;
            let ly = base_y + wobble;
            let px = cx + lx * cos_a - ly * sin_a;
            let py = cy + lx * sin_a + ly * cos_a;
            pts.push([px, py]);
        }
        shape = shape.stroke(pts, 2.2, col);
    }

    canvas(shape).w_full().h_full()
}

fn deform_pt(
    px: f32,
    py: f32,
    width: f32,
    height: f32,
    deform: &JellyDeform,
    bleed: f32,
) -> [f32; 2] {
    if deform.is_active() {
        let (dx, dy) = deform.apply(px / width.max(1.0), py / height.max(1.0), width, height);
        [dx + bleed, dy + bleed]
    } else {
        [px + bleed, py + bleed]
    }
}

#[allow(clippy::too_many_arguments)]
fn deformed_blob_polygon(
    cx: f32,
    cy: f32,
    radius: f32,
    time: f32,
    morph_speed: f32,
    lvl: f32,
    width: f32,
    height: f32,
    deform: &JellyDeform,
) -> Vec<[f32; 2]> {
    let pts = 64usize;
    let mut out = Vec::with_capacity(pts);
    for i in 0..pts {
        let theta = (i as f32 / pts as f32) * std::f32::consts::TAU;
        let wave = (theta * 2.0 + time * morph_speed + 0.6).sin() * 0.055
            + (theta * 3.0 - time * morph_speed * 0.8).cos() * (0.032 + lvl * 0.025);
        let r = radius * (1.0 + wave);
        let px = cx + theta.cos() * r;
        let py = cy + theta.sin() * r;
        out.push(deform_pt(px, py, width, height, deform, JELLY_BLEED));
    }
    out
}

/// Transparent liquid-glass WorkBlob matching `umaBlobRenderer.ts` with live `hang.live` jelly deformation.
pub fn uma_work_blob_canvas(
    width: f32,
    height: f32,
    time_sec: f64,
    audio_level: f32,
    state: UmaBlobVisualState,
    deform: &JellyDeform,
) -> El {
    let t = time_sec as f32;
    let lvl = audio_level.clamp(0.0, 1.0);
    let (ar, ag, ab) = match state {
        UmaBlobVisualState::Idle => (255u8, 158u8, 66u8),
        UmaBlobVisualState::Listening => (110u8, 220u8, 235u8),
        UmaBlobVisualState::Thinking => (170u8, 130u8, 255u8),
        UmaBlobVisualState::Speaking => (255u8, 158u8, 66u8),
    };
    let accent = srgb(ar, ag, ab);

    let cx = width * 0.5;
    let bob_amp = if state == UmaBlobVisualState::Speaking {
        3.5 + lvl * 2.5
    } else {
        4.0
    };
    let bob_freq = match state {
        UmaBlobVisualState::Speaking => 2.4,
        UmaBlobVisualState::Thinking => 1.5,
        _ => 1.05,
    };
    let cy = height * 0.45 + (t * bob_freq).sin() * bob_amp;
    let size = width.min(height) * 0.68;
    let base_r = size * 0.5;
    let morph_speed = match state {
        UmaBlobVisualState::Speaking => 2.2,
        UmaBlobVisualState::Thinking => 1.4,
        _ => 0.72,
    };
    let scale_pulse = 1.0
        + if state == UmaBlobVisualState::Speaking {
            lvl * 0.12
        } else {
            lvl * 0.05
        };

    let mut shape = Shape::new();

    // 1. Soft multi-ring diffused ambient aura (.incord-blob-aura)
    let aura_pulse = 1.0 + lvl * 0.22 + (t * 1.3).sin() * 0.04;
    for (mult, alpha) in [(1.52_f32, 0.08_f32), (1.30, 0.14), (1.12, 0.22 + lvl * 0.12)] {
        let poly = deformed_blob_polygon(
            cx,
            cy,
            base_r * mult * aura_pulse,
            t,
            morph_speed * 0.7,
            lvl,
            width,
            height,
            deform,
        );
        shape = shape.fill(poly, accent.alpha(alpha));
    }

    // 2. Organic liquid-glass body silhouette + translucent specular sheen + rim
    let body_r = base_r * scale_pulse;
    let body_poly = deformed_blob_polygon(
        cx,
        cy,
        body_r,
        t,
        morph_speed,
        lvl,
        width,
        height,
        deform,
    );
    shape = shape.fill(body_poly.clone(), accent.alpha(0.32 + lvl * 0.14));

    let sheen_poly = deformed_blob_polygon(
        cx - body_r * 0.28,
        cy - body_r * 0.34,
        body_r * 0.40,
        t,
        morph_speed * 0.5,
        0.0,
        width,
        height,
        deform,
    );
    shape = shape.fill(sheen_poly, srgb(255, 255, 255).alpha(0.24));

    shape = shape.stroke_with(
        body_poly,
        true,
        1.4,
        LineCap::Round,
        srgb(255, 255, 255).alpha(0.34),
    );

    // 3. Minimalist pure-white vertical pill eyes (bend smoothly with jelly pull!)
    let eye_w = (size * 0.064).max(4.0);
    let base_eye_h = match state {
        UmaBlobVisualState::Thinking => size * 0.105,
        UmaBlobVisualState::Speaking => size * (0.145 + lvl * 0.03),
        _ => size * 0.158,
    };
    let blink_cycle = t % 4.4;
    let blink_scale = if blink_cycle > 4.24 { 0.12 } else { 1.0 };
    let eye_h = (base_eye_h * blink_scale).max(2.0);
    let eye_gap = size * 0.118;
    let gaze_x = if state == UmaBlobVisualState::Thinking {
        -size * 0.035
    } else {
        (t * 0.65).sin() * size * 0.018
    };
    let gaze_y = if state == UmaBlobVisualState::Thinking {
        -size * 0.035
    } else {
        (t * 0.52).cos() * size * 0.012
    };
    let eye_cy = cy - size * 0.03 + gaze_y;

    for sign in [-1.0_f32, 1.0] {
        let ex_center = cx + sign * (eye_gap * 0.5 + eye_w * 0.5) + gaze_x;
        let top_p = deform_pt(ex_center, eye_cy - eye_h * 0.5, width, height, deform, JELLY_BLEED);
        let bot_p = deform_pt(ex_center, eye_cy + eye_h * 0.5, width, height, deform, JELLY_BLEED);
        shape = shape.stroke_with(
            vec![top_p, bot_p],
            false,
            eye_w,
            LineCap::Round,
            srgb(255, 255, 255),
        );
    }

    // 4. Three floating thinking dots above the eyes when Uma is thinking
    if state == UmaBlobVisualState::Thinking {
        let dot_y = cy - base_r * 0.56;
        for i in 0..3 {
            let phase = (t * 4.8 - i as f32 * 0.85).sin();
            let lift = phase.max(0.0) * 3.5;
            let alpha = 0.45 + phase.max(0.0) * 0.55;
            let dp = deform_pt(
                cx + (i as f32 - 1.0) * 9.0,
                dot_y - lift,
                width,
                height,
                deform,
                JELLY_BLEED,
            );
            shape = shape.stroke_with(
                vec![dp, [dp[0] + 0.01, dp[1]]],
                false,
                5.0,
                LineCap::Round,
                srgb(255, 255, 255).alpha(alpha),
            );
        }
    }

    canvas(shape)
        .absolute(-JELLY_BLEED, -JELLY_BLEED)
        .size(width + JELLY_BLEED * 2.0, height + JELLY_BLEED * 2.0)
}

/// Generates a subdivided jelly-deformed rounded rectangle polygon matching `traceDeformedRoundedRect`.
fn deformed_rounded_rect_pts(
    width: f32,
    height: f32,
    radius: f32,
    pad: f32,
    deform: &JellyDeform,
) -> Vec<[f32; 2]> {
    let x0 = -pad;
    let y0 = -pad;
    let w = width + pad * 2.0;
    let h = height + pad * 2.0;
    let r = (radius + pad * 0.5).min(w * 0.5).min(h * 0.5);
    let edge_steps = 6usize;
    let corner_steps = 4usize;
    let mut pts = Vec::with_capacity((edge_steps + corner_steps) * 4 + 4);

    let mut push_px = |px: f32, py: f32| {
        pts.push(deform_pt(px, py, width, height, deform, JELLY_BLEED));
    };

    for i in 0..=edge_steps {
        push_px(x0 + r + (w - 2.0 * r) * (i as f32 / edge_steps as f32), y0);
    }
    for i in 1..=corner_steps {
        let a = -std::f32::consts::FRAC_PI_2
            + std::f32::consts::FRAC_PI_2 * (i as f32 / corner_steps as f32);
        push_px(x0 + w - r + a.cos() * r, y0 + r + a.sin() * r);
    }
    for i in 1..=edge_steps {
        push_px(x0 + w, y0 + r + (h - 2.0 * r) * (i as f32 / edge_steps as f32));
    }
    for i in 1..=corner_steps {
        let a = std::f32::consts::FRAC_PI_2 * (i as f32 / corner_steps as f32);
        push_px(x0 + w - r + a.cos() * r, y0 + h - r + a.sin() * r);
    }
    for i in 1..=edge_steps {
        push_px(
            x0 + w - r - (w - 2.0 * r) * (i as f32 / edge_steps as f32),
            y0 + h,
        );
    }
    for i in 1..=corner_steps {
        let a = std::f32::consts::FRAC_PI_2
            + std::f32::consts::FRAC_PI_2 * (i as f32 / corner_steps as f32);
        push_px(x0 + r + a.cos() * r, y0 + h - r + a.sin() * r);
    }
    for i in 1..=edge_steps {
        push_px(
            x0,
            y0 + h - r - (h - 2.0 * r) * (i as f32 / edge_steps as f32),
        );
    }
    for i in 1..corner_steps {
        let a = std::f32::consts::PI
            + std::f32::consts::FRAC_PI_2 * (i as f32 / corner_steps as f32);
        push_px(x0 + r + a.cos() * r, y0 + r + a.sin() * r);
    }
    pts
}

/// Renders `hang.live`'s solid dark `#040406` jelly-deformed border + audio-reactive ripple ring.
pub fn jelly_tile_chrome(
    width: f32,
    height: f32,
    volume: f32,
    accent: Color,
    deform: &JellyDeform,
    time_sec: f64,
) -> El {
    let t = time_sec as f32;
    let vol = volume.clamp(0.0, 1.0);
    let mut shape = Shape::new();

    // 1. Audio-reactive expanding ripple ring (bends with rubber jelly!)
    if vol > 0.03 || deform.is_active() {
        let expand = 4.0 + vol * 9.0 + (t * 5.5).sin() * vol * 2.2;
        let ring = deformed_rounded_rect_pts(width, height, 10.0, expand, deform);
        let alpha = if vol > 0.03 {
            0.28 + vol * 0.58
        } else {
            0.42
        };
        shape = shape.stroke_with(ring, true, 2.2 + vol * 2.4, LineCap::Round, accent.alpha(alpha));
    }

    // 2. Solid dark `#040406` outer jelly border matching `hang.live`'s `border.frag`
    let border_poly = deformed_rounded_rect_pts(width, height, 10.0, 3.5, deform);
    shape = shape.fill(border_poly.clone(), srgb(4, 4, 6));
    shape = shape.stroke_with(border_poly, true, 1.2, LineCap::Round, accent.alpha(0.36));

    canvas(shape)
        .absolute(-JELLY_BLEED, -JELLY_BLEED)
        .size(width + JELLY_BLEED * 2.0, height + JELLY_BLEED * 2.0)
}
