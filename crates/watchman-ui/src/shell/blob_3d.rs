//! Exact 1:1 pure-Rust `wgpu` 3D port of `ExpressiveBlobAvatar.tsx` + `expressiveBlobShaders.ts`:
//! - Real 3D `PlaneGeometry(1, 1, 64, 64)` Head/Orb mesh (`vs_head` + `fs_body`)
//! - Real 3D `PlaneGeometry(1, 1, 56, 48)` Neck/Shoulders Torso mesh (`vs_torso` + `fs_body`)
//! - Real 3D Instanced `ConeGeometry(1, 1, 4, 1)` Razor-Slender Needle Spikes (`vs_spike` + `fs_spike`,
//!   ~3,800 instanced 3D cones over exact head & torso staggered rings)
//! - Real `Depth32Float` depth buffer + `PerspectiveCamera(34°, aspect, 0.1, 50.0)`
//! - Exact 8 `EXPRESSIVE_EMOTIONS` presets, HSL rainbow idle orbit, eye animations, blinking,
//!   pointer gaze tracking, Half-Human ↔ 3D Blob Orb morph, and live OS mic voice reactivity!

#![forbid(unsafe_code)]

use rune::{
    Compositor, El, Frame,
    compose::DeviceKey,
    el,
    render::EffectSite,
    wgpu,
};

use crate::shell::blob_3d_wgsl::{BLOB_BLIT_WGSL, EXPRESSIVE_BLOB_3D_WGSL};
use crate::state::WatchmanState;

/// Effect slot mark used by `El::effect(BLOB_3D_MARK)` across Spatial Air-HUD & Voice Stage.
pub const BLOB_3D_MARK: u32 = 0x574D_3D01;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExpressiveEmotion {
    Calm = 0,
    Warm = 1,
    Listening = 2,
    Curious = 3,
    Startled = 4,
    Angry = 5,
    Deflated = 6,
    Delighted = 7,
}

impl ExpressiveEmotion {
    pub fn from_u8(v: u8) -> Self {
        match v {
            1 => Self::Warm,
            2 => Self::Listening,
            3 => Self::Curious,
            4 => Self::Startled,
            5 => Self::Angry,
            6 => Self::Deflated,
            7 => Self::Delighted,
            _ => Self::Calm,
        }
    }
}

/// Inserts a real 3D Expressive Uma Blob effect slot into any Rune view tree.
/// `morph`: `0.0` = Expressive Half-Human Bust (head + neck/shoulders), `1.0` = 3D Spiky Blob Orb.
pub fn blob_3d_slot(
    key: &'static str,
    size: f32,
    morph: f32,
    emotion: ExpressiveEmotion,
    compact: bool,
) -> El {
    blob_3d_slot_rect(key, size, size, morph, emotion, compact)
}

/// Inserts a rectangular real 3D Expressive Uma Blob effect slot so the Half-Human Bust
/// (`morph = 0.0`) has full horizontal shoulder room and vertical soft chest fade without clipping.
/// Sets `data[3] = 1.0` so MiniBar, Air-HUD, and Voice Stage keep automatic audio-to-orb morphing.
pub fn blob_3d_slot_rect(
    key: &'static str,
    width: f32,
    height: f32,
    morph: f32,
    emotion: ExpressiveEmotion,
    compact: bool,
) -> El {
    el().key(key)
        .size(width, height)
        .effect(BLOB_3D_MARK)
        .effect_data([
            morph.clamp(0.0, 1.0),
            (emotion as u8) as f32,
            if compact { 1.0 } else { 0.0 },
            1.0,
        ])
}

/// Inserts a rectangular 3D Expressive Uma Bust slot with `allow_audio_morph = false` (`data[3] = 0.0`)
/// so Hands-Free in Chat & Session renders the full Half-Human expressive bust (`morph = 0.0`) with
/// all 8 sculpted emotions while spikes, glow, eye smile & bounce react live to mic/TTS audio.
pub fn blob_3d_slot_expressive(
    key: &'static str,
    width: f32,
    height: f32,
    morph: f32,
    emotion: ExpressiveEmotion,
    compact: bool,
) -> El {
    el().key(key)
        .size(width, height)
        .effect(BLOB_3D_MARK)
        .effect_data([
            morph.clamp(0.0, 1.0),
            (emotion as u8) as f32,
            if compact { 1.0 } else { 0.0 },
            0.0,
        ])
}

#[derive(Clone, Copy)]
struct EyeShape {
    rx: f32,
    ry: f32,
    tilt: f32,
    brow_cut: f32,
    smile_curve: f32,
    y_off: f32,
}

#[derive(Clone, Copy)]
struct EmotionPreset {
    id: ExpressiveEmotion,
    colors: [u32; 4],
    bloom: f32,
    head_scale_x: f32,
    head_scale_y: f32,
    head_drop: f32,
    shoulder_lift: f32,
    head_tilt: f32,
    head_pitch: f32,
    crown_spikes: f32,
    jaw_spikes: f32,
    deflated_sag: f32,
    bounce_amp: f32,
    bounce_freq: f32,
    spike_gain: f32,
    spike_speed: f32,
    spike_droop: f32,
    blink_duration: f32,
    blink_interval: f32,
    left_eye: EyeShape,
    right_eye: EyeShape,
}

const EMOTIONS: [EmotionPreset; 8] = [
    EmotionPreset {
        id: ExpressiveEmotion::Calm,
        colors: [0x6cf045, 0xd49a33, 0x9b82c7, 0xcc958e],
        bloom: 0.08,
        head_scale_x: 1.0,
        head_scale_y: 1.0,
        head_drop: 0.0,
        shoulder_lift: 0.0,
        head_tilt: 0.0,
        head_pitch: 0.0,
        crown_spikes: 0.0,
        jaw_spikes: 0.0,
        deflated_sag: 0.0,
        bounce_amp: 0.012,
        bounce_freq: 1.35,
        spike_gain: 0.56,
        spike_speed: 0.55,
        spike_droop: 0.0,
        blink_duration: 0.18,
        blink_interval: 3.6,
        left_eye: EyeShape { rx: 0.108, ry: 0.132, tilt: -0.05, brow_cut: 0.0, smile_curve: 0.0, y_off: 0.0 },
        right_eye: EyeShape { rx: 0.108, ry: 0.132, tilt: 0.05, brow_cut: 0.0, smile_curve: 0.0, y_off: 0.0 },
    },
    EmotionPreset {
        id: ExpressiveEmotion::Warm,
        colors: [0xff9d3b, 0xc886ed, 0x7ad9a8, 0xff745c],
        bloom: 0.10,
        head_scale_x: 1.03,
        head_scale_y: 0.98,
        head_drop: -0.01,
        shoulder_lift: 0.02,
        head_tilt: 0.05,
        head_pitch: 0.03,
        crown_spikes: 0.0,
        jaw_spikes: 0.0,
        deflated_sag: 0.0,
        bounce_amp: 0.018,
        bounce_freq: 1.65,
        spike_gain: 0.62,
        spike_speed: 0.65,
        spike_droop: 0.0,
        blink_duration: 0.22,
        blink_interval: 3.8,
        left_eye: EyeShape { rx: 0.135, ry: 0.095, tilt: 0.04, brow_cut: 0.0, smile_curve: 0.62, y_off: 0.005 },
        right_eye: EyeShape { rx: 0.135, ry: 0.095, tilt: -0.04, brow_cut: 0.0, smile_curve: 0.62, y_off: 0.005 },
    },
    EmotionPreset {
        id: ExpressiveEmotion::Listening,
        colors: [0x87ccf7, 0x6eb8eb, 0xc7f29e, 0xa8e5ff],
        bloom: 0.12,
        head_scale_x: 0.98,
        head_scale_y: 1.04,
        head_drop: 0.02,
        shoulder_lift: 0.01,
        head_tilt: -0.06,
        head_pitch: 0.04,
        crown_spikes: 0.0,
        jaw_spikes: 0.0,
        deflated_sag: 0.0,
        bounce_amp: 0.01,
        bounce_freq: 1.25,
        spike_gain: 0.72,
        spike_speed: 0.72,
        spike_droop: 0.0,
        blink_duration: 0.16,
        blink_interval: 4.5,
        left_eye: EyeShape { rx: 0.118, ry: 0.162, tilt: 0.0, brow_cut: 0.0, smile_curve: 0.0, y_off: 0.012 },
        right_eye: EyeShape { rx: 0.118, ry: 0.162, tilt: 0.0, brow_cut: 0.0, smile_curve: 0.0, y_off: 0.012 },
    },
    EmotionPreset {
        id: ExpressiveEmotion::Curious,
        colors: [0x52c8ff, 0x9f80ff, 0xb8ff54, 0x7b9eff],
        bloom: 0.11,
        head_scale_x: 0.99,
        head_scale_y: 1.02,
        head_drop: 0.01,
        shoulder_lift: 0.03,
        head_tilt: -0.22,
        head_pitch: 0.04,
        crown_spikes: 0.0,
        jaw_spikes: 0.0,
        deflated_sag: 0.0,
        bounce_amp: 0.015,
        bounce_freq: 1.8,
        spike_gain: 0.88,
        spike_speed: 0.85,
        spike_droop: 0.0,
        blink_duration: 0.17,
        blink_interval: 3.2,
        left_eye: EyeShape { rx: 0.132, ry: 0.162, tilt: -0.04, brow_cut: 0.0, smile_curve: 0.0, y_off: -0.012 },
        right_eye: EyeShape { rx: 0.095, ry: 0.105, tilt: 0.08, brow_cut: 0.12, smile_curve: 0.0, y_off: 0.028 },
    },
    EmotionPreset {
        id: ExpressiveEmotion::Startled,
        colors: [0xc8e6ff, 0xeef7ff, 0xfff599, 0xd8e6ff],
        bloom: 0.32,
        head_scale_x: 0.94,
        head_scale_y: 1.07,
        head_drop: 0.06,
        shoulder_lift: 0.09,
        head_tilt: 0.02,
        head_pitch: -0.07,
        crown_spikes: 1.0,
        jaw_spikes: 0.2,
        deflated_sag: 0.0,
        bounce_amp: 0.02,
        bounce_freq: 4.5,
        spike_gain: 0.92,
        spike_speed: 1.45,
        spike_droop: 0.0,
        blink_duration: 0.12,
        blink_interval: 6.0,
        left_eye: EyeShape { rx: 0.115, ry: 0.18, tilt: 0.0, brow_cut: 0.0, smile_curve: 0.0, y_off: 0.022 },
        right_eye: EyeShape { rx: 0.115, ry: 0.18, tilt: 0.0, brow_cut: 0.0, smile_curve: 0.0, y_off: 0.022 },
    },
    EmotionPreset {
        id: ExpressiveEmotion::Angry,
        colors: [0xf53822, 0xff9524, 0xe82078, 0xffe438],
        bloom: 0.07,
        head_scale_x: 1.05,
        head_scale_y: 0.96,
        head_drop: -0.03,
        shoulder_lift: 0.08,
        head_tilt: 0.0,
        head_pitch: 0.13,
        crown_spikes: 0.9,
        jaw_spikes: 0.85,
        deflated_sag: 0.0,
        bounce_amp: 0.015,
        bounce_freq: 4.4,
        spike_gain: 0.96,
        spike_speed: 1.7,
        spike_droop: 0.0,
        blink_duration: 0.14,
        blink_interval: 4.8,
        left_eye: EyeShape { rx: 0.132, ry: 0.12, tilt: 0.36, brow_cut: 0.56, smile_curve: 0.0, y_off: -0.015 },
        right_eye: EyeShape { rx: 0.132, ry: 0.12, tilt: -0.36, brow_cut: 0.56, smile_curve: 0.0, y_off: -0.015 },
    },
    EmotionPreset {
        id: ExpressiveEmotion::Deflated,
        colors: [0x969bad, 0x7c8698, 0xaba6bd, 0xbdc4d1],
        bloom: 0.06,
        head_scale_x: 1.04,
        head_scale_y: 0.9,
        head_drop: -0.14,
        shoulder_lift: -0.12,
        head_tilt: 0.09,
        head_pitch: 0.22,
        crown_spikes: 0.0,
        jaw_spikes: 0.0,
        deflated_sag: 1.0,
        bounce_amp: 0.008,
        bounce_freq: 0.85,
        spike_gain: 0.48,
        spike_speed: 0.32,
        spike_droop: 1.0,
        blink_duration: 0.42,
        blink_interval: 2.9,
        left_eye: EyeShape { rx: 0.126, ry: 0.108, tilt: -0.24, brow_cut: 0.62, smile_curve: 0.0, y_off: -0.038 },
        right_eye: EyeShape { rx: 0.126, ry: 0.108, tilt: 0.24, brow_cut: 0.62, smile_curve: 0.0, y_off: -0.038 },
    },
    EmotionPreset {
        id: ExpressiveEmotion::Delighted,
        colors: [0xff70c8, 0xffea4d, 0xff9e7d, 0xff91df],
        bloom: 0.15,
        head_scale_x: 1.02,
        head_scale_y: 1.01,
        head_drop: 0.03,
        shoulder_lift: 0.05,
        head_tilt: 0.05,
        head_pitch: -0.05,
        crown_spikes: 0.0,
        jaw_spikes: 0.0,
        deflated_sag: 0.0,
        bounce_amp: 0.04,
        bounce_freq: 3.2,
        spike_gain: 0.84,
        spike_speed: 1.15,
        spike_droop: 0.0,
        blink_duration: 0.15,
        blink_interval: 3.4,
        left_eye: EyeShape { rx: 0.138, ry: 0.125, tilt: -0.1, brow_cut: 0.0, smile_curve: 0.82, y_off: 0.015 },
        right_eye: EyeShape { rx: 0.138, ry: 0.125, tilt: 0.1, brow_cut: 0.0, smile_curve: 0.82, y_off: 0.015 },
    },
];

fn srgb_ch_to_linear(c: f32) -> f32 {
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

fn hex_to_linear_rgb(hex: u32) -> [f32; 3] {
    let r = ((hex >> 16) & 0xFF) as f32 / 255.0;
    let g = ((hex >> 8) & 0xFF) as f32 / 255.0;
    let b = (hex & 0xFF) as f32 / 255.0;
    [srgb_ch_to_linear(r), srgb_ch_to_linear(g), srgb_ch_to_linear(b)]
}

fn hsl_to_linear_rgb(h_in: f32, s: f32, l: f32) -> [f32; 3] {
    let h = h_in.rem_euclid(1.0);
    let hue2rgb = |p: f32, q: f32, t_in: f32| -> f32 {
        let t = t_in.rem_euclid(1.0);
        if t < 1.0 / 6.0 {
            p + (q - p) * 6.0 * t
        } else if t < 0.5 {
            q
        } else if t < 2.0 / 3.0 {
            p + (q - p) * (2.0 / 3.0 - t) * 6.0
        } else {
            p
        }
    };
    let (r, g, b) = if s <= 0.0001 {
        (l, l, l)
    } else {
        let q = if l < 0.5 { l * (1.0 + s) } else { l + s - l * s };
        let p = 2.0 * l - q;
        (
            hue2rgb(p, q, h + 1.0 / 3.0),
            hue2rgb(p, q, h),
            hue2rgb(p, q, h - 1.0 / 3.0),
        )
    };
    [srgb_ch_to_linear(r), srgb_ch_to_linear(g), srgb_ch_to_linear(b)]
}

fn damp(a: f32, b: f32, lambda: f32, dt: f32) -> f32 {
    let t = 1.0 - (-lambda * dt).exp();
    a + (b - a) * t
}

fn smoothstep(e0: f32, e1: f32, x: f32) -> f32 {
    let t = ((x - e0) / (e1 - e0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn perspective_rh_wgpu(fov_deg: f32, aspect: f32, near: f32, far: f32) -> [f32; 16] {
    let f = 1.0 / (fov_deg.to_radians() * 0.5).tan();
    let a = aspect.max(0.25);
    let nf = 1.0 / (near - far);
    // Column-major mat4x4<f32> matching wgpu NDC z in [0, 1]
    [
        f / a, 0.0, 0.0, 0.0,
        0.0, f, 0.0, 0.0,
        0.0, 0.0, far * nf, -1.0,
        0.0, 0.0, near * far * nf, 0.0,
    ]
}

fn f32_slice_to_bytes(floats: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(floats.len() * 4);
    for &f in floats {
        out.extend_from_slice(&f.to_le_bytes());
    }
    out
}

fn u32_slice_to_bytes(indices: &[u32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(indices.len() * 4);
    for &i in indices {
        out.extend_from_slice(&i.to_le_bytes());
    }
    out
}

fn build_plane_uv_mesh(segs_x: u32, segs_y: u32) -> (Vec<u8>, Vec<u8>, u32) {
    let cols = segs_x + 1;
    let rows = segs_y + 1;
    let mut verts = Vec::with_capacity((cols * rows * 2) as usize);
    for iy in 0..rows {
        let v = 1.0 - (iy as f32 / segs_y as f32);
        for ix in 0..cols {
            let u = ix as f32 / segs_x as f32;
            verts.push(u);
            verts.push(v);
        }
    }
    let mut indices = Vec::with_capacity((segs_x * segs_y * 6) as usize);
    for iy in 0..segs_y {
        for ix in 0..segs_x {
            let a = iy * cols + ix;
            let b = (iy + 1) * cols + ix;
            let c = (iy + 1) * cols + (ix + 1);
            let d = iy * cols + (ix + 1);
            indices.extend_from_slice(&[a, b, d, b, c, d]);
        }
    }
    let count = indices.len() as u32;
    (f32_slice_to_bytes(&verts), u32_slice_to_bytes(&indices), count)
}

fn build_spike_cone_mesh() -> (Vec<u8>, Vec<u8>, u32) {
    // Exact Three.js `ConeGeometry(1, 1, 4, 1)` translated `(0, +0.5, 0)`:
    // Apex at (0, 1, 0), 4 base vertices on y=0 unit circle.
    let mut verts = vec![0.0_f32, 1.0, 0.0];
    for k in 0..4 {
        let a = (k as f32 / 4.0) * std::f32::consts::TAU;
        verts.push(a.sin());
        verts.push(0.0);
        verts.push(a.cos());
    }
    let indices: [u32; 12] = [0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 1];
    (f32_slice_to_bytes(&verts), u32_slice_to_bytes(&indices), indices.len() as u32)
}

fn build_spike_instances() -> (Vec<u8>, u32) {
    let mut data: Vec<f32> = Vec::with_capacity(5000 * 4);
    let mut count = 0u32;

    // Exact head rings (`ExpressiveBlobAvatar.tsx`: 46 rings, 76 base cols)
    let head_rings = 46;
    let head_cols_base = 76.0_f32;
    for r in 1..head_rings {
        let v = r as f32 / head_rings as f32;
        let phi = (1.0 - v) * std::f32::consts::PI;
        let sin_phi = phi.sin();
        let cols = ((head_cols_base * sin_phi).round() as i32).max(10);
        let row_offset = if r % 2 == 1 { 0.5 } else { 0.0 };
        for c in 0..cols {
            let u = ((c as f32 + row_offset) / cols as f32).rem_euclid(1.0);
            let seed = (((r * 31 + c * 17) as f32 * 0.618_033_9).rem_euclid(1.0) + 1.0).rem_euclid(1.0);
            data.extend_from_slice(&[u, v, 0.0, seed]);
            count += 1;
        }
    }

    // Exact torso rings (`ExpressiveBlobAvatar.tsx`: 38 rings)
    let torso_rings = 38;
    for r in 0..torso_rings {
        let v = 0.05 + (r as f32 / (torso_rings - 1) as f32) * 0.85;
        let y = -1.72 + (0.28 - -1.72) * v;
        let sh_w = smoothstep(-0.22, -1.16, y);
        let cols = (42.0 + sh_w * 62.0).round() as i32;
        let row_offset = if r % 2 == 1 { 0.5 } else { 0.0 };
        for c in 0..cols {
            let u = ((c as f32 + row_offset) / cols as f32).rem_euclid(1.0);
            let seed = (((r * 23 + c * 41) as f32 * 0.618_033_9).rem_euclid(1.0) + 1.0).rem_euclid(1.0);
            data.extend_from_slice(&[u, v, 1.0, seed]);
            count += 1;
        }
    }

    (f32_slice_to_bytes(&data), count)
}

struct AnimState {
    elapsed: f32,
    wave_time: f32,
    flow_time: f32,
    current_wave_speed: f32,
    morph: f32,
    body_spikes: f32,
    spike_gain: f32,
    spike_droop: f32,
    crown_spikes: f32,
    jaw_spikes: f32,
    deflated_sag: f32,
    head_scale_x: f32,
    head_scale_y: f32,
    head_drop: f32,
    shoulder_lift: f32,
    head_rot: [f32; 3],
    orb_rot: [f32; 3],
    orb_spin_angle: f32,
    bounce_y: f32,
    bloom: f32,
    colors: [[f32; 3]; 4],
    eye_look: [f32; 2],
    blink: f32,
    next_blink_time: f32,
    blink_progress: f32,
    left_eye_a: [f32; 4],
    left_eye_b: [f32; 2],
    right_eye_a: [f32; 4],
    right_eye_b: [f32; 2],
    smooth_audio: f32,
    voice_hold_until: f32,
    jolt: f32,
    last_emotion: ExpressiveEmotion,
}

impl AnimState {
    fn new(initial_morph: f32) -> Self {
        let p = &EMOTIONS[0];
        Self {
            elapsed: 0.0,
            wave_time: 1.2,
            flow_time: 1.4,
            current_wave_speed: p.spike_speed,
            morph: initial_morph,
            body_spikes: 0.84,
            spike_gain: p.spike_gain,
            spike_droop: p.spike_droop,
            crown_spikes: p.crown_spikes,
            jaw_spikes: p.jaw_spikes,
            deflated_sag: p.deflated_sag,
            head_scale_x: p.head_scale_x,
            head_scale_y: p.head_scale_y,
            head_drop: p.head_drop,
            shoulder_lift: p.shoulder_lift,
            head_rot: [0.02, 0.12, -0.02],
            orb_rot: [0.0, 0.0, 0.0],
            orb_spin_angle: 0.0,
            bounce_y: 0.0,
            bloom: p.bloom,
            colors: [
                hex_to_linear_rgb(p.colors[0]),
                hex_to_linear_rgb(p.colors[1]),
                hex_to_linear_rgb(p.colors[2]),
                hex_to_linear_rgb(p.colors[3]),
            ],
            eye_look: [0.0, 0.0],
            blink: 0.0,
            next_blink_time: 2.8,
            blink_progress: -1.0,
            left_eye_a: [p.left_eye.rx, p.left_eye.ry, p.left_eye.tilt, p.left_eye.brow_cut],
            left_eye_b: [p.left_eye.smile_curve, p.left_eye.y_off],
            right_eye_a: [p.right_eye.rx, p.right_eye.ry, p.right_eye.tilt, p.right_eye.brow_cut],
            right_eye_b: [p.right_eye.smile_curve, p.right_eye.y_off],
            smooth_audio: 0.0,
            voice_hold_until: 0.0,
            jolt: 0.0,
            last_emotion: ExpressiveEmotion::Calm,
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn step(
        &mut self,
        dt_raw: f32,
        target_morph: f32,
        emotion: ExpressiveEmotion,
        raw_audio: f32,
        px: f32,
        py: f32,
        allow_audio_morph: bool,
    ) {
        let dt = dt_raw.clamp(0.001, 0.05);
        self.elapsed += dt;
        let elapsed = self.elapsed;
        let clamped_audio = raw_audio.clamp(0.0, 1.0);
        // On MiniBar / Air-HUD (`allow_audio_morph = true`), active speech (`>= 0.055`, 0.9s tail)
        // morphs the standing Half-Human into the 3D Spiky Blob Orb (`morph = 1.0`).
        // In Hands-Free expressive mode (`allow_audio_morph = false`), keep `target_morph` so the
        // Half-Human bust stays visible across all 8 emotions while spikes/glow/eyes react live!
        if clamped_audio >= 0.055 {
            self.voice_hold_until = elapsed + 0.90;
        }
        let hearing_activity = elapsed < self.voice_hold_until;
        let effective_morph = if allow_audio_morph && hearing_activity {
            1.0
        } else {
            target_morph
        };
        let effective_emotion = if hearing_activity && emotion == ExpressiveEmotion::Calm {
            ExpressiveEmotion::Listening
        } else {
            emotion
        };

        if effective_emotion == ExpressiveEmotion::Startled
            && self.last_emotion != ExpressiveEmotion::Startled
        {
            self.jolt = 1.0;
        }
        self.last_emotion = effective_emotion;
        let preset = &EMOTIONS[effective_emotion as usize];

        self.smooth_audio = damp(self.smooth_audio, clamped_audio, 12.0, dt);
        let sa = self.smooth_audio;

        self.flow_time += dt * (0.78 + sa * 1.15);
        self.current_wave_speed = damp(self.current_wave_speed, preset.spike_speed + sa * 0.65, 3.6, dt);
        self.wave_time += dt * self.current_wave_speed;
        self.morph = damp(self.morph, effective_morph, 4.6, dt);

        self.body_spikes = damp(self.body_spikes, 0.84 + sa * 0.42, 7.0, dt);
        self.spike_gain = damp(self.spike_gain, preset.spike_gain + sa * 0.38, 5.0, dt);
        self.spike_droop = damp(self.spike_droop, preset.spike_droop, 4.5, dt);
        self.crown_spikes = damp(self.crown_spikes, preset.crown_spikes, 6.5, dt);
        self.jaw_spikes = damp(self.jaw_spikes, preset.jaw_spikes, 5.5, dt);
        self.deflated_sag = damp(self.deflated_sag, preset.deflated_sag, 4.5, dt);
        self.bloom = damp(self.bloom, preset.bloom.max(0.18) + sa * 0.16, 5.0, dt);

        let bounce_wave = (elapsed * preset.bounce_freq).sin();
        let delight_squash = if preset.id == ExpressiveEmotion::Delighted {
            bounce_wave * 0.03
        } else {
            0.0
        };
        self.head_scale_x = damp(self.head_scale_x, preset.head_scale_x - delight_squash + sa * 0.05, 6.5, dt);
        self.head_scale_y = damp(
            self.head_scale_y,
            preset.head_scale_y + delight_squash + self.jolt * 0.06 + sa * 0.07,
            6.5,
            dt,
        );
        self.head_drop = damp(self.head_drop, preset.head_drop, 5.0, dt);
        self.shoulder_lift = damp(self.shoulder_lift, preset.shoulder_lift, 5.0, dt);

        // Exact Sumit/Watchman iridescent HSL orbit on Calm, or preset colors on active emotions
        let targets: [[f32; 3]; 4] = if effective_emotion == ExpressiveEmotion::Calm {
            let base = elapsed * 0.085;
            [
                hsl_to_linear_rgb(0.46 + base, 0.92, 0.58),
                hsl_to_linear_rgb(0.76 + base * 1.18, 0.90, 0.62),
                hsl_to_linear_rgb(0.95 + base * 0.86, 0.92, 0.60),
                hsl_to_linear_rgb(0.14 + base * 1.32, 0.94, 0.58),
            ]
        } else {
            [
                hex_to_linear_rgb(preset.colors[0]),
                hex_to_linear_rgb(preset.colors[1]),
                hex_to_linear_rgb(preset.colors[2]),
                hex_to_linear_rgb(preset.colors[3]),
            ]
        };
        let c_rate = 1.0 - (-4.5 * dt).exp();
        for i in 0..4 {
            for ch in 0..3 {
                self.colors[i][ch] += (targets[i][ch] - self.colors[i][ch]) * c_rate;
            }
        }

        self.jolt = damp(self.jolt, 0.0, 7.0, dt);

        let angry_tremor = if preset.id == ExpressiveEmotion::Angry {
            (elapsed * 22.0).sin() * 0.018
        } else {
            0.0
        };
        let deflated_sway = if preset.id == ExpressiveEmotion::Deflated {
            (elapsed * 0.75).sin() * 0.025
        } else {
            0.0
        };
        self.head_rot[0] = damp(self.head_rot[0], -py * 0.26 + preset.head_pitch - self.jolt * 0.14 + deflated_sway, 6.0, dt);
        self.head_rot[1] = damp(self.head_rot[1], px * 0.44 + (elapsed * 0.65).sin() * 0.025, 6.0, dt);
        self.head_rot[2] = damp(self.head_rot[2], preset.head_tilt - px * 0.05 + angry_tremor, 5.5, dt);

        self.orb_spin_angle += dt * if self.morph > 0.4 { 1.15 + sa * 0.8 } else { 0.25 };
        let oa = self.orb_spin_angle;
        self.orb_rot[0] = damp(self.orb_rot[0], -py * 0.28 + (oa * 1.1).sin() * 0.14, 5.0, dt);
        self.orb_rot[1] = damp(self.orb_rot[1], px * 0.42 + (oa * 0.85).sin() * 0.24, 5.0, dt);
        self.orb_rot[2] = damp(self.orb_rot[2], (oa * 0.9).cos() * 0.14 - px * 0.08, 5.0, dt);

        self.bounce_y = damp(self.bounce_y, bounce_wave * preset.bounce_amp + self.jolt * 0.12 + sa * 0.06, 8.5, dt);

        if elapsed >= self.next_blink_time && self.blink_progress < 0.0 {
            self.blink_progress = 0.0;
            let pseudo = ((elapsed * 12.9898).sin() * 43_758.547).fract().abs();
            self.next_blink_time = elapsed + preset.blink_interval * (0.72 + pseudo * 0.56);
        }
        if self.blink_progress >= 0.0 {
            self.blink_progress += dt / preset.blink_duration;
            if self.blink_progress >= 1.0 {
                self.blink_progress = -1.0;
                self.blink = 0.0;
            } else {
                self.blink = (self.blink_progress * std::f32::consts::PI).sin();
            }
        } else {
            self.blink = 0.0;
        }

        let mut l_rx = preset.left_eye.rx;
        let mut l_ry = preset.left_eye.ry;
        let mut l_tilt = preset.left_eye.tilt;
        let mut l_brow = preset.left_eye.brow_cut;
        let mut l_smile = preset.left_eye.smile_curve;
        let mut l_yoff = preset.left_eye.y_off;

        let mut r_rx = preset.right_eye.rx;
        let mut r_ry = preset.right_eye.ry;
        let mut r_tilt = preset.right_eye.tilt;
        let mut r_brow = preset.right_eye.brow_cut;
        let mut r_smile = preset.right_eye.smile_curve;
        let mut r_yoff = preset.right_eye.y_off;

        let mut look_x = px * 0.085;
        let mut look_y = py * 0.065;

        match preset.id {
            ExpressiveEmotion::Warm => {
                let cozy = 0.5 + 0.5 * (elapsed * 2.4).sin();
                l_smile += cozy * 0.1 + sa * 0.14;
                r_smile += cozy * 0.1 + sa * 0.14;
            }
            ExpressiveEmotion::Listening => {
                let att = (elapsed * 2.2).sin() * 0.008 + sa * 0.022;
                l_ry += att;
                r_ry += att;
                look_x += (elapsed * 0.9).sin() * 0.02;
            }
            ExpressiveEmotion::Curious => {
                let quiz = (elapsed * 2.0).sin();
                l_ry += quiz * 0.012;
                r_ry -= quiz * 0.008;
                r_yoff += (elapsed * 1.6).sin() * 0.01;
            }
            ExpressiveEmotion::Startled => {
                let shiv = (elapsed * 26.0).sin() * 0.008;
                l_rx += shiv;
                r_rx += shiv;
                l_ry += 0.012 + shiv.abs();
                r_ry += 0.012 + shiv.abs();
                look_x += (elapsed * 11.0).sin() * 0.025;
                look_y += 0.018;
            }
            ExpressiveEmotion::Angry => {
                let glare = 0.5 + 0.5 * (elapsed * 6.5).sin();
                l_brow += glare * 0.1;
                r_brow += glare * 0.1;
                l_tilt += glare * 0.05;
                r_tilt -= glare * 0.05;
            }
            ExpressiveEmotion::Deflated => {
                let sigh = 0.5 + 0.5 * (elapsed * 0.9).sin();
                l_ry -= sigh * 0.018;
                r_ry -= sigh * 0.018;
                l_brow += sigh * 0.06;
                r_brow += sigh * 0.06;
                look_y -= 0.038;
            }
            ExpressiveEmotion::Delighted => {
                let joy = 0.5 + 0.5 * (elapsed * 3.4).sin();
                l_smile += joy * 0.12;
                r_smile += joy * 0.12;
                l_yoff += joy * 0.014;
                r_yoff += joy * 0.014;
            }
            ExpressiveEmotion::Calm => {}
        }

        self.eye_look[0] = damp(self.eye_look[0], look_x, 8.0, dt);
        self.eye_look[1] = damp(self.eye_look[1], look_y, 8.0, dt);

        self.left_eye_a[0] = damp(self.left_eye_a[0], l_rx, 9.0, dt);
        self.left_eye_a[1] = damp(self.left_eye_a[1], l_ry, 9.0, dt);
        self.left_eye_a[2] = damp(self.left_eye_a[2], l_tilt, 9.0, dt);
        self.left_eye_a[3] = damp(self.left_eye_a[3], l_brow, 9.0, dt);
        self.left_eye_b[0] = damp(self.left_eye_b[0], l_smile, 9.0, dt);
        self.left_eye_b[1] = damp(self.left_eye_b[1], l_yoff, 9.0, dt);

        self.right_eye_a[0] = damp(self.right_eye_a[0], r_rx, 9.0, dt);
        self.right_eye_a[1] = damp(self.right_eye_a[1], r_ry, 9.0, dt);
        self.right_eye_a[2] = damp(self.right_eye_a[2], r_tilt, 9.0, dt);
        self.right_eye_a[3] = damp(self.right_eye_a[3], r_brow, 9.0, dt);
        self.right_eye_b[0] = damp(self.right_eye_b[0], r_smile, 9.0, dt);
        self.right_eye_b[1] = damp(self.right_eye_b[1], r_yoff, 9.0, dt);
    }

    fn pack_uniforms(&self, aspect: f32, compact: bool, is_torso: bool) -> Vec<u8> {
        let proj = perspective_rh_wgpu(34.0, aspect, 0.1, 50.0);
        // Unclipped Half-Human framing (`morph = 0.0`): keeps the entire crown + spikes,
        // both rounded shoulders, and the full feathered chest fade (`y = -1.72..-1.28`)
        // strictly inside the transparent canvas with zero hard edges!
        let m = self.morph.clamp(0.0, 1.0);
        let orb_cam_z = if compact { 4.55 } else { 4.95 };
        let orb_scale = if compact { 1.08 } else { 1.02 };
        let cam_y = -0.10 * (1.0 - m) + 0.02 * m;
        let cam_z = 5.65 * (1.0 - m) + orb_cam_z * m;
        let group_scale = 0.96 * (1.0 - m) + orb_scale * m;

        let mut floats = Vec::with_capacity(16 + 15 * 4);
        floats.extend_from_slice(&proj);
        floats.extend_from_slice(&[self.elapsed, self.wave_time, self.flow_time, self.morph]);
        floats.extend_from_slice(&[self.body_spikes, self.spike_gain, self.spike_droop, self.crown_spikes]);
        floats.extend_from_slice(&[self.jaw_spikes, self.deflated_sag, self.bloom, if is_torso { 1.0 } else { 0.0 }]);
        floats.extend_from_slice(&[self.head_scale_x, self.head_scale_y, self.head_drop, self.shoulder_lift]);
        floats.extend_from_slice(&[self.head_rot[0], self.head_rot[1], self.head_rot[2], self.bounce_y]);
        floats.extend_from_slice(&[self.orb_rot[0], self.orb_rot[1], self.orb_rot[2], group_scale]);
        floats.extend_from_slice(&[0.0, cam_y, cam_z, 1.08]);
        floats.extend_from_slice(&[self.eye_look[0], self.eye_look[1], self.blink, 0.0]);
        for c in self.colors {
            floats.extend_from_slice(&[c[0], c[1], c[2], 1.0]);
        }
        floats.extend_from_slice(&self.left_eye_a);
        floats.extend_from_slice(&self.right_eye_a);
        floats.extend_from_slice(&[
            self.left_eye_b[0],
            self.left_eye_b[1],
            self.right_eye_b[0],
            self.right_eye_b[1],
        ]);
        f32_slice_to_bytes(&floats)
    }
}

struct OffscreenTargets {
    width: u32,
    height: u32,
    msaa_color_view: wgpu::TextureView,
    color_view: wgpu::TextureView,
    depth_view: wgpu::TextureView,
    blit_bg: wgpu::BindGroup,
}

struct GpuBlobResources {
    device_key: DeviceKey,
    head_pipeline: wgpu::RenderPipeline,
    torso_pipeline: wgpu::RenderPipeline,
    spike_pipeline: wgpu::RenderPipeline,
    head_vb: wgpu::Buffer,
    head_ib: wgpu::Buffer,
    head_indices: u32,
    torso_vb: wgpu::Buffer,
    torso_ib: wgpu::Buffer,
    torso_indices: u32,
    cone_vb: wgpu::Buffer,
    cone_ib: wgpu::Buffer,
    cone_indices: u32,
    spike_inst_vb: wgpu::Buffer,
    spike_instances: u32,
    head_ubo: wgpu::Buffer,
    torso_ubo: wgpu::Buffer,
    head_bg: wgpu::BindGroup,
    torso_bg: wgpu::BindGroup,
    blit_shader: wgpu::ShaderModule,
    blit_bgl: wgpu::BindGroupLayout,
    blit_layout: wgpu::PipelineLayout,
    blit_sampler: wgpu::Sampler,
    blit_ubo: wgpu::Buffer,
    blit_pipelines: Vec<(wgpu::TextureFormat, wgpu::RenderPipeline)>,
    targets: Option<OffscreenTargets>,
}

const OFFSCREEN_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;
const DEPTH_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Depth32Float;
const SAMPLE_COUNT: u32 = 4;

impl GpuBlobResources {
    fn new(device: &wgpu::Device, queue: &wgpu::Queue, device_key: DeviceKey) -> Self {
        wgpu::register_wgsl_compiler();
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("watchman expressive 3d blob"),
            source: wgpu::ShaderSource::Wgsl(EXPRESSIVE_BLOB_3D_WGSL.into()),
        });

        let ubo_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("blob 3d ubo bgl"),
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
                count: None,
            }],
        });
        let layouts = [Some(&ubo_bgl)];
        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("blob 3d layout"),
            bind_group_layouts: &layouts,
            immediate_size: 0,
        });

        let uv_attrs = [wgpu::VertexAttribute {
            format: wgpu::VertexFormat::Float32x2,
            offset: 0,
            shader_location: 0,
        }];
        let make_body_pipeline = |entry: &str, label: &str| {
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some(label),
                layout: Some(&pipeline_layout),
                vertex: wgpu::VertexState {
                    module: &shader,
                    entry_point: Some(entry),
                    compilation_options: Default::default(),
                    buffers: &[Some(wgpu::VertexBufferLayout {
                        array_stride: 8,
                        step_mode: wgpu::VertexStepMode::Vertex,
                        attributes: &uv_attrs,
                    })],
                },
                primitive: wgpu::PrimitiveState {
                    topology: wgpu::PrimitiveTopology::TriangleList,
                    strip_index_format: None,
                    front_face: wgpu::FrontFace::Ccw,
                    cull_mode: Some(wgpu::Face::Back),
                    unclipped_depth: false,
                    polygon_mode: wgpu::PolygonMode::Fill,
                    conservative: false,
                },
                depth_stencil: Some(wgpu::DepthStencilState {
                    format: DEPTH_FORMAT,
                    depth_write_enabled: Some(true),
                    depth_compare: Some(wgpu::CompareFunction::LessEqual),
                    stencil: Default::default(),
                    bias: Default::default(),
                }),
                multisample: wgpu::MultisampleState {
                    count: SAMPLE_COUNT,
                    mask: !0,
                    alpha_to_coverage_enabled: false,
                },
                fragment: Some(wgpu::FragmentState {
                    module: &shader,
                    entry_point: Some("fs_body"),
                    compilation_options: Default::default(),
                    targets: &[Some(wgpu::ColorTargetState {
                        format: OFFSCREEN_FORMAT,
                        blend: Some(wgpu::BlendState::PREMULTIPLIED_ALPHA_BLENDING),
                        write_mask: wgpu::ColorWrites::ALL,
                    })],
                }),
                multiview_mask: None,
                cache: None,
            })
        };

        let head_pipeline = make_body_pipeline("vs_head", "blob 3d head");
        let torso_pipeline = make_body_pipeline("vs_torso", "blob 3d torso");

        let cone_pos_attr = [wgpu::VertexAttribute {
            format: wgpu::VertexFormat::Float32x3,
            offset: 0,
            shader_location: 0,
        }];
        let spike_inst_attrs = [
            wgpu::VertexAttribute { format: wgpu::VertexFormat::Float32x2, offset: 0, shader_location: 1 },
            wgpu::VertexAttribute { format: wgpu::VertexFormat::Float32, offset: 8, shader_location: 2 },
            wgpu::VertexAttribute { format: wgpu::VertexFormat::Float32, offset: 12, shader_location: 3 },
        ];
        let spike_pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("blob 3d spikes"),
            layout: Some(&pipeline_layout),
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some("vs_spike"),
                compilation_options: Default::default(),
                buffers: &[
                    Some(wgpu::VertexBufferLayout {
                        array_stride: 12,
                        step_mode: wgpu::VertexStepMode::Vertex,
                        attributes: &cone_pos_attr,
                    }),
                    Some(wgpu::VertexBufferLayout {
                        array_stride: 16,
                        step_mode: wgpu::VertexStepMode::Instance,
                        attributes: &spike_inst_attrs,
                    }),
                ],
            },
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::TriangleList,
                strip_index_format: None,
                front_face: wgpu::FrontFace::Ccw,
                cull_mode: None,
                unclipped_depth: false,
                polygon_mode: wgpu::PolygonMode::Fill,
                conservative: false,
            },
            depth_stencil: Some(wgpu::DepthStencilState {
                format: DEPTH_FORMAT,
                depth_write_enabled: Some(false),
                depth_compare: Some(wgpu::CompareFunction::LessEqual),
                stencil: Default::default(),
                bias: Default::default(),
            }),
            multisample: wgpu::MultisampleState {
                count: SAMPLE_COUNT,
                mask: !0,
                alpha_to_coverage_enabled: false,
            },
            fragment: Some(wgpu::FragmentState {
                module: &shader,
                entry_point: Some("fs_spike"),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState {
                    format: OFFSCREEN_FORMAT,
                    blend: Some(wgpu::BlendState::PREMULTIPLIED_ALPHA_BLENDING),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
            }),
            multiview_mask: None,
            cache: None,
        });

        let make_buf = |label: &str, bytes: &[u8], usage: wgpu::BufferUsages| {
            let buf = device.create_buffer(&wgpu::BufferDescriptor {
                label: Some(label),
                size: bytes.len().max(16) as u64,
                usage: usage | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            queue.write_buffer(&buf, 0, bytes);
            buf
        };

        let (head_v, head_i, head_indices) = build_plane_uv_mesh(64, 64);
        let head_vb = make_buf("blob head vb", &head_v, wgpu::BufferUsages::VERTEX);
        let head_ib = make_buf("blob head ib", &head_i, wgpu::BufferUsages::INDEX);

        let (torso_v, torso_i, torso_indices) = build_plane_uv_mesh(56, 48);
        let torso_vb = make_buf("blob torso vb", &torso_v, wgpu::BufferUsages::VERTEX);
        let torso_ib = make_buf("blob torso ib", &torso_i, wgpu::BufferUsages::INDEX);

        let (cone_v, cone_i, cone_indices) = build_spike_cone_mesh();
        let cone_vb = make_buf("blob cone vb", &cone_v, wgpu::BufferUsages::VERTEX);
        let cone_ib = make_buf("blob cone ib", &cone_i, wgpu::BufferUsages::INDEX);

        let (inst_bytes, spike_instances) = build_spike_instances();
        let spike_inst_vb = make_buf("blob spike inst vb", &inst_bytes, wgpu::BufferUsages::VERTEX);

        let ubo_size = ((16 + 15 * 4) * 4) as u64;
        let head_ubo = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("blob head ubo"),
            size: ubo_size,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let torso_ubo = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("blob torso ubo"),
            size: ubo_size,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let head_bg = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("blob head bg"),
            layout: &ubo_bgl,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: head_ubo.as_entire_binding(),
            }],
        });
        let torso_bg = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("blob torso bg"),
            layout: &ubo_bgl,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: torso_ubo.as_entire_binding(),
            }],
        });

        let blit_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("blob 3d blit"),
            source: wgpu::ShaderSource::Wgsl(BLOB_BLIT_WGSL.into()),
        });
        let blit_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("blob blit bgl"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
            ],
        });
        let blit_layouts = [Some(&blit_bgl)];
        let blit_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("blob blit layout"),
            bind_group_layouts: &blit_layouts,
            immediate_size: 0,
        });
        let blit_sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("blob blit sampler"),
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            ..Default::default()
        });
        let blit_ubo = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("blob blit ubo"),
            size: 16,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });

        Self {
            device_key,
            head_pipeline,
            torso_pipeline,
            spike_pipeline,
            head_vb,
            head_ib,
            head_indices,
            torso_vb,
            torso_ib,
            torso_indices,
            cone_vb,
            cone_ib,
            cone_indices,
            spike_inst_vb,
            spike_instances,
            head_ubo,
            torso_ubo,
            head_bg,
            torso_bg,
            blit_shader,
            blit_bgl,
            blit_layout,
            blit_sampler,
            blit_ubo,
            blit_pipelines: Vec::new(),
            targets: None,
        }
    }

    fn ensure_targets(&mut self, device: &wgpu::Device, width: u32, height: u32) {
        let w = width.clamp(64, 1024);
        let h = height.clamp(64, 1024);
        if self.targets.as_ref().is_some_and(|t| t.width == w && t.height == h) {
            return;
        }
        let msaa_tex = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("blob 3d offscreen msaa color"),
            size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: SAMPLE_COUNT,
            dimension: wgpu::TextureDimension::D2,
            format: OFFSCREEN_FORMAT,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            view_formats: &[],
        });
        let msaa_color_view = msaa_tex.create_view(&Default::default());
        let color_tex = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("blob 3d offscreen resolve color"),
            size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: OFFSCREEN_FORMAT,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        let color_view = color_tex.create_view(&Default::default());
        let depth_tex = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("blob 3d offscreen msaa depth"),
            size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: SAMPLE_COUNT,
            dimension: wgpu::TextureDimension::D2,
            format: DEPTH_FORMAT,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            view_formats: &[],
        });
        let depth_view = depth_tex.create_view(&Default::default());
        let blit_bg = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("blob blit bg"),
            layout: &self.blit_bgl,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&color_view) },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&self.blit_sampler) },
                wgpu::BindGroupEntry { binding: 2, resource: self.blit_ubo.as_entire_binding() },
            ],
        });
        self.targets = Some(OffscreenTargets {
            width: w,
            height: h,
            msaa_color_view,
            color_view,
            depth_view,
            blit_bg,
        });
    }

    fn blit_pipeline_for(&mut self, device: &wgpu::Device, format: wgpu::TextureFormat) -> usize {
        if let Some(idx) = self.blit_pipelines.iter().position(|(f, _)| *f == format) {
            return idx;
        }
        let pipe = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("blob blit pipeline"),
            layout: Some(&self.blit_layout),
            vertex: wgpu::VertexState {
                module: &self.blit_shader,
                entry_point: Some("vs_blit"),
                compilation_options: Default::default(),
                buffers: &[],
            },
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::TriangleList,
                ..Default::default()
            },
            depth_stencil: None,
            multisample: Default::default(),
            fragment: Some(wgpu::FragmentState {
                module: &self.blit_shader,
                entry_point: Some("fs_blit"),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState {
                    format,
                    blend: Some(wgpu::BlendState::PREMULTIPLIED_ALPHA_BLENDING),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
            }),
            multiview_mask: None,
            cache: None,
        });
        self.blit_pipelines.push((format, pipe));
        self.blit_pipelines.len() - 1
    }

    #[allow(clippy::too_many_arguments)]
    fn render_3d(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        encoder: &mut wgpu::CommandEncoder,
        anim: &AnimState,
        width: u32,
        height: u32,
        compact: bool,
    ) {
        self.ensure_targets(device, width, height);
        let Some(targets) = &self.targets else { return };
        let aspect = targets.width as f32 / targets.height.max(1) as f32;

        let head_bytes = anim.pack_uniforms(aspect, compact, false);
        let torso_bytes = anim.pack_uniforms(aspect, compact, true);
        queue.write_buffer(&self.head_ubo, 0, &head_bytes);
        queue.write_buffer(&self.torso_ubo, 0, &torso_bytes);

        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("watchman 3d blob pass"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &targets.msaa_color_view,
                depth_slice: None,
                resolve_target: Some(&targets.color_view),
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                    store: wgpu::StoreOp::Discard,
                },
            })],
            depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                view: &targets.depth_view,
                depth_ops: Some(wgpu::Operations {
                    load: wgpu::LoadOp::Clear(1.0),
                    store: wgpu::StoreOp::Store,
                }),
                stencil_ops: None,
            }),
            timestamp_writes: None,
            occlusion_query_set: None,
            multiview_mask: None,
        });

        // 1. Torso (`renderOrder = 1`, depth write ON)
        pass.set_pipeline(&self.torso_pipeline);
        pass.set_bind_group(0, &self.torso_bg, &[]);
        pass.set_vertex_buffer(0, self.torso_vb.slice(..));
        pass.set_index_buffer(self.torso_ib.slice(..), wgpu::IndexFormat::Uint32);
        pass.draw_indexed(0..self.torso_indices, 0, 0..1);

        // 2. Head / Orb (`renderOrder = 2`, depth write ON)
        pass.set_pipeline(&self.head_pipeline);
        pass.set_bind_group(0, &self.head_bg, &[]);
        pass.set_vertex_buffer(0, self.head_vb.slice(..));
        pass.set_index_buffer(self.head_ib.slice(..), wgpu::IndexFormat::Uint32);
        pass.draw_indexed(0..self.head_indices, 0, 0..1);

        // 3. Instanced Razor-Slender 3D Needle Spikes (`renderOrder = 3`, depth test ON, depth write OFF)
        pass.set_pipeline(&self.spike_pipeline);
        pass.set_bind_group(0, &self.head_bg, &[]);
        pass.set_vertex_buffer(0, self.cone_vb.slice(..));
        pass.set_vertex_buffer(1, self.spike_inst_vb.slice(..));
        pass.set_index_buffer(self.cone_ib.slice(..), wgpu::IndexFormat::Uint32);
        pass.draw_indexed(0..self.cone_indices, 0, 0..self.spike_instances);
    }

    fn blit(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        pass: &mut wgpu::RenderPass<'_>,
        site: &EffectSite<'_>,
    ) {
        let pipe_idx = self.blit_pipeline_for(device, site.format);
        let Some(targets) = &self.targets else { return };
        let flags = f32_slice_to_bytes(&[
            if site.srgb_blend { 1.0 } else { 0.0 },
            site.opacity,
            0.0,
            0.0,
        ]);
        queue.write_buffer(&self.blit_ubo, 0, &flags);

        let r = site.instance.rect;
        let vx = (r[0] - site.origin[0]).max(0.0);
        let vy = (r[1] - site.origin[1]).max(0.0);
        let vw = r[2].max(1.0);
        let vh = r[3].max(1.0);

        pass.set_viewport(vx, vy, vw, vh, 0.0, 1.0);
        pass.set_pipeline(&self.blit_pipelines[pipe_idx].1);
        pass.set_bind_group(0, &targets.blit_bg, &[]);
        pass.draw(0..3, 0..1);
        pass.set_viewport(0.0, 0.0, site.size[0] as f32, site.size[1] as f32, 0.0, 1.0);
    }
}

/// Rune GPU Compositor that renders the exact 1:1 3D Expressive Uma Blob (`headMesh`, `torsoMesh`,
/// and instanced `spikeMesh`) inside any window containing `El::effect(BLOB_3D_MARK)`.
pub struct Blob3dCompositor {
    anim: AnimState,
    gpu: Option<GpuBlobResources>,
    active: bool,
}

impl Blob3dCompositor {
    pub fn new(initial_morph: f32) -> Self {
        Self {
            anim: AnimState::new(initial_morph),
            gpu: None,
            active: false,
        }
    }
}

impl Compositor<WatchmanState> for Blob3dCompositor {
    fn render(&mut self, f: &mut Frame<'_, WatchmanState>) {
        let slot_info = f
            .effect_slot(BLOB_3D_MARK)
            .map(|s| (s.rect, s.scale, s.data));
        self.active = slot_info.is_some();

        if let Some((rect, scale, data)) = slot_info {
            let dk = f.device_key();
            if self.gpu.as_ref().is_none_or(|g| g.device_key != dk) {
                self.gpu = Some(GpuBlobResources::new(f.device, f.queue, dk));
            }

            let target_morph = data[0].clamp(0.0, 1.0);
            let emotion = ExpressiveEmotion::from_u8(data[1].round().clamp(0.0, 7.0) as u8);
            let compact = data[2] > 0.5;
            let allow_audio_morph = data[3] > 0.5;

            let inv_scale = 1.0 / scale.max(1.0);
            let win_key = f.window_key();
            let is_minibar = win_key == Some(crate::state::shell_phase7::MINIBAR_WINDOW_KEY);
            let is_air = win_key == Some(crate::state::shell_phase7::SPATIAL_HUD_WINDOW_KEY);

            let raw_audio = if is_minibar || is_air {
                f.rt.state.phase7.air_voice_level.get()
            } else if watchman_engine::app::is_tts_speaking() {
                watchman_engine::app::tts_output_level().max(0.18)
            } else if f.rt.state.voice.hands_free
                && !f.rt.state.composer_voice.hands_free_muted
                && !f.rt.state.composer_voice.hands_free_paused_by_nav
            {
                f.rt.state.composer_voice.level
            } else {
                f.rt.state.phase7.air_voice_level.get()
            };

            // Full-desktop / full-window cursor gaze tracking:
            // - Floating MiniBar & Air-HUD read live OS screen cursor + live OS window rect so
            //   the Half-Human follows your cursor across the entire desktop even after you drag
            //   the MiniBar to any corner of the screen!
            // - Main window converts device-pixel `rect` to logical points before comparing with
            //   `f.rt.pointer()` across a generous full-window tracking radius.
            let (px, py) = if (is_minibar || is_air)
                && let Some((gx, gy)) = watchman_engine::global_cursor_pos_px()
            {
                let (wx, wy) = if is_minibar {
                    if let Some((l, t, _, _)) =
                        watchman_engine::get_window_rect_px(crate::state::shell_phase7::MINIBAR_WINDOW_TITLE)
                    {
                        (l as f32, t as f32)
                    } else {
                        let (lx, ly) = f.rt.state.phase7.minibar_screen_pos;
                        (lx * scale, ly * scale)
                    }
                } else if let Some((l, t, _, _)) =
                    watchman_engine::get_window_rect_px(crate::state::shell_phase7::SPATIAL_HUD_WINDOW_TITLE)
                {
                    (l as f32, t as f32)
                } else {
                    (0.0, 0.0)
                };
                let cx_px = wx + rect[0] + rect[2] * 0.5;
                let cy_px = wy + rect[1] + rect[3] * 0.42;
                let nx = ((gx as f32 - cx_px) / (460.0 * scale)).clamp(-1.0, 1.0);
                let raw_ny = (-((gy as f32 - cy_px) / (440.0 * scale))).clamp(-1.0, 1.0);
                let ny = if is_minibar { raw_ny.clamp(-0.65, 0.52) } else { raw_ny };
                (nx, ny)
            } else if let Some((mx, my)) = f.rt.pointer() {
                let cx = (rect[0] + rect[2] * 0.5) * inv_scale;
                let cy = (rect[1] + rect[3] * 0.42) * inv_scale;
                let nx = ((mx - cx) / 360.0).clamp(-1.0, 1.0);
                let ny = (-((my - cy) / 300.0)).clamp(-0.85, 0.70);
                (nx, ny)
            } else {
                (0.08, 0.04)
            };

            let dt = if f.dt > 0.0 { f.dt as f32 } else { 1.0 / 60.0 };
            self.anim
                .step(dt, target_morph, emotion, raw_audio, px, py, allow_audio_morph);

            // Render at 2× physical pixels with 4× MSAA (8× sub-pixel coverage for silky needles!)
            let pw = (rect[2] * 2.0).round() as u32;
            let ph = (rect[3] * 2.0).round() as u32;

            if let Some(gpu) = &mut self.gpu {
                gpu.render_3d(f.device, f.queue, f.encoder, &self.anim, pw, ph, compact);
            }
        }

        let (device, queue, clear) = (f.device, f.queue, f.rt.clear_color());
        f.prepare_ui();
        let gpu_ref = &mut self.gpu;
        f.ui.draw_with(f.encoder, f.target, clear, &mut |pass, site| {
            if site.mark == BLOB_3D_MARK
                && let Some(gpu) = gpu_ref.as_mut()
            {
                gpu.blit(device, queue, pass, site);
            }
        });
    }

    fn release_gpu(&mut self) {
        self.gpu = None;
    }

    fn animating(&self) -> bool {
        self.active
    }

    fn draws_own(&self) -> bool {
        self.active
    }
}
