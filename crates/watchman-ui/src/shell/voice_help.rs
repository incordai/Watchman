//! 1:1 pure-Rust Watchman Voice Help Blob (`VoiceHelpBlob.tsx` + `voiceHelpBlob.css`):
//! - Exact liquid-glass drop rendered by a native GPU WGSL fragment shader (`VOICE_HELP_ORB_WGSL`)
//!   with 1:1 CSS asymmetric `@keyframes vh-morph` (`42% 58% 55% 45% / 48% 42% 58% 52%`),
//!   `@keyframes vh-bob` (`3.6s`), true transparent radial glass sheen (`rgba(255,255,255,0.30)` ->
//!   `0.05` -> `accent/24%`), top-left rotated `-28deg` blurred specular highlight, inset top lip &
//!   bottom accent caustic glow, outer accent aura pulsing with live MP3 audio level (`--vg-l`),
//!   window-wide cursor-tracking white oval eyes with pupils & catchlights, and interactive
//!   Play/Pause smile mouth button.
//! - Two exact variants:
//!   - `composer_orb(...)`: compact `28×28` orb at the top-right corner of every chat input box
//!   - `floating_orb_overlay(...)`: full-size `56×56` orb anchored bottom-right on Settings & main pages
//! - `Watchman Voice Help` glass popup (`376px` wide) with `This | All` topic switcher, live
//!   sentence-synced captions, Pause/Resume/Stop, `Go to setting`, follow-up choices menu,
//!   offline Ask matcher, and pre-recorded MP3 playback.

#![forbid(unsafe_code)]

use std::sync::OnceLock;

use rune::{Color, El, ElementShader, Key, ScrollSpec, ShaderSpec, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::{
    normalize_page_id, settings_section_from_page_id, voice_help_catalog,
};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, button, glass_divider, glass_input, glass_popover, icon_button,
    neu_inset, neu_outset, neu_raised,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::WatchmanState;

/// Exact 1:1 WGSL GPU port of `D:\Projects\watchman\src\features\voice-help\ui\voiceHelpBlob.css`:
/// transparent liquid-glass morphing drop + specular sheen + inner/outer glows + cursor-tracking
/// white eyes + translucent Play/Pause mouth with voice light.
const VOICE_HELP_ORB_WGSL: &str = r#"
const TAU: f32 = 6.2831853;

fn over(dst: vec4<f32>, src: vec4<f32>) -> vec4<f32> {
    return src + dst * (1.0 - src.a);
}

fn premul(rgb: vec3<f32>, a: f32) -> vec4<f32> {
    let ca = clamp(a, 0.0, 1.0);
    return vec4<f32>(rgb * ca, ca);
}

fn ease_io(t: f32) -> f32 {
    let x = clamp(t, 0.0, 1.0);
    return x * x * (3.0 - 2.0 * x);
}

// Asymmetric CSS `border-radius: tl tr br bl / vtl vtr vbr vbl` signed distance (in px).
fn sd_css_blob(p: vec2<f32>, half_d: f32, rx4: vec4<f32>, ry4: vec4<f32>) -> f32 {
    // Quadrant selection: TL=(x<0,y<0), TR=(x>=0,y<0), BR=(x>=0,y>=0), BL=(x<0,y>=0)
    var rx: f32;
    var ry: f32;
    if (p.y < 0.0) {
        if (p.x < 0.0) {
            rx = rx4.x; ry = ry4.x;
        } else {
            rx = rx4.y; ry = ry4.y;
        }
    } else {
        if (p.x >= 0.0) {
            rx = rx4.z; ry = ry4.z;
        } else {
            rx = rx4.w; ry = ry4.w;
        }
    }
    let d = half_d * 2.0;
    let rad = vec2<f32>(clamp(rx * d, 2.0, half_d * 1.18), clamp(ry * d, 2.0, half_d * 1.18));
    let ap = abs(p);
    let inner = vec2<f32>(half_d) - rad;
    let q = ap - inner;
    if (q.x > 0.0 && q.y > 0.0) {
        // Smooth elliptical corner SDF
        let qn = q / rad;
        let k0 = length(qn);
        let k1 = length(qn / rad);
        return (k0 * (k0 - 1.0)) / max(k1, 1e-4);
    }
    return max(ap.x - half_d, ap.y - half_d);
}

// Rounded box with independent top & bottom corner radii (for `.vh-mouth: 5px 5px 10px 10px`).
fn sd_mouth_box(p: vec2<f32>, b: vec2<f32>, r_top: f32, r_bot: f32) -> f32 {
    let r = select(r_bot, r_top, p.y < 0.0);
    let q = abs(p) - b + vec2<f32>(r);
    return min(max(q.x, q.y), 0.0) + length(max(q, vec2<f32>(0.0))) - r;
}

fn sd_rounded_box(p: vec2<f32>, b: vec2<f32>, r: f32) -> f32 {
    let q = abs(p) - b + vec2<f32>(r);
    return min(max(q.x, q.y), 0.0) + length(max(q, vec2<f32>(0.0))) - r;
}

fn sd_ellipse(p: vec2<f32>, r: vec2<f32>) -> f32 {
    let k0 = length(p / r);
    let k1 = length(p / (r * r));
    return (k0 * (k0 - 1.0)) / max(k1, 1e-4);
}

fn sd_triangle(p: vec2<f32>, a: vec2<f32>, b: vec2<f32>, c: vec2<f32>) -> f32 {
    let e0 = b - a; let e1 = c - b; let e2 = a - c;
    let v0 = p - a; let v1 = p - b; let v2 = p - c;
    let pq0 = v0 - e0 * clamp(dot(v0, e0) / dot(e0, e0), 0.0, 1.0);
    let pq1 = v1 - e1 * clamp(dot(v1, e1) / dot(e1, e1), 0.0, 1.0);
    let pq2 = v2 - e2 * clamp(dot(v2, e2) / dot(e2, e2), 0.0, 1.0);
    let s = sign(e0.x * e2.y - e0.y * e2.x);
    let d = min(
        min(vec2<f32>(dot(pq0, pq0), s * (v0.x * e0.y - v0.y * e0.x)),
            vec2<f32>(dot(pq1, pq1), s * (v1.x * e1.y - v1.y * e1.x))),
        vec2<f32>(dot(pq2, pq2), s * (v2.x * e2.y - v2.y * e2.x)),
    );
    return -sqrt(d.x) * sign(d.y);
}

@fragment
fn fs_main(in: RuneShaderIn) -> @location(0) vec4<f32> {
    let accent = vec3<f32>(rune_param(0u), rune_param(1u), rune_param(2u));
    let lvl = clamp(rune_param(4u), 0.0, 1.0);
    let eye_off = vec2<f32>(rune_param(5u), rune_param(6u));
    let flags = u32(rune_param(7u) + 0.5);

    let is_playing = (flags & 1u) != 0u;
    let compact = (flags & 2u) != 0u;
    let is_dark = (flags & 4u) != 0u;
    let orb_hover = (flags & 8u) != 0u;
    let mouth_hover = (flags & 16u) != 0u;

    let size = max(u_rune.size, vec2<f32>(2.0));
    let p_raw = (in.uv - vec2<f32>(0.5)) * size;

    // Exact CSS `@keyframes vh-bob 3.6s ease-in-out infinite`
    let bob_amp = select(3.0, 1.3, compact);
    let bob_y = -0.5 * (1.0 - cos(u_rune.time * TAU / 3.6)) * bob_amp + bob_amp * 0.35;
    let p = p_raw - vec2<f32>(0.0, bob_y);

    // Exact CSS `@keyframes vh-morph` (7s idle, 1.8s speaking)
    let morph_period = select(7.0, 1.8, is_playing);
    let phase = fract(u_rune.time / morph_period) * 3.0;
    let rx0 = vec4<f32>(0.42, 0.58, 0.55, 0.45);
    let ry0 = vec4<f32>(0.48, 0.42, 0.58, 0.52);
    let rx1 = vec4<f32>(0.58, 0.42, 0.40, 0.60);
    let ry1 = vec4<f32>(0.55, 0.60, 0.40, 0.45);
    let rx2 = vec4<f32>(0.45, 0.55, 0.60, 0.40);
    let ry2 = vec4<f32>(0.40, 0.52, 0.48, 0.60);

    var rx4: vec4<f32>;
    var ry4: vec4<f32>;
    if (phase < 1.0) {
        let k = ease_io(phase);
        rx4 = mix(rx0, rx1, k);
        ry4 = mix(ry0, ry1, k);
    } else if (phase < 2.0) {
        let k = ease_io(phase - 1.0);
        rx4 = mix(rx1, rx2, k);
        ry4 = mix(ry1, ry2, k);
    } else {
        let k = ease_io(phase - 2.0);
        rx4 = mix(rx2, rx0, k);
        ry4 = mix(ry2, ry0, k);
    }

    let base_d = select(52.0, 26.0, compact);
    let blob_scale = 1.0 + lvl * 0.24;
    let half_d = base_d * 0.5 * blob_scale;
    let d_blob = sd_css_blob(p, half_d, rx4, ry4);

    var out = vec4<f32>(0.0);

    // Zero color or halo outside the liquid-glass drop contour (`d_blob > 0` stays 100% transparent).
    // 1. Truly transparent liquid-glass body (`radial-gradient(120% 120% at 30% 22%, ...)`)
    let blob_mask = 1.0 - smoothstep(-0.75, 0.75, d_blob);
    if (blob_mask > 0.001) {
        let uv_b = (p / (half_d * 2.0)) + vec2<f32>(0.5);
        let grad_t = clamp(length((uv_b - vec2<f32>(0.30, 0.22)) / vec2<f32>(0.92, 0.92)), 0.0, 1.0);

        var body_col: vec4<f32>;
        if (is_dark) {
            let c0 = vec4<f32>(1.0, 1.0, 1.0, 0.30);
            let c1 = vec4<f32>(1.0, 1.0, 1.0, 0.06);
            let c2 = vec4<f32>(accent, 0.28 + lvl * 0.14);
            let g_col = select(
                mix(c1, c2, clamp((grad_t - 0.45) / 0.55, 0.0, 1.0)),
                mix(c0, c1, clamp(grad_t / 0.45, 0.0, 1.0)),
                grad_t < 0.45,
            );
            body_col = premul(g_col.rgb, g_col.a * blob_mask);
        } else {
            let c0 = vec4<f32>(1.0, 1.0, 1.0, 0.78);
            let c1 = vec4<f32>(1.0, 1.0, 1.0, 0.35);
            let c2 = vec4<f32>(accent, 0.34 + lvl * 0.14);
            let g_col = select(
                mix(c1, c2, clamp((grad_t - 0.48) / 0.52, 0.0, 1.0)),
                mix(c0, c1, clamp(grad_t / 0.48, 0.0, 1.0)),
                grad_t < 0.48,
            );
            body_col = premul(g_col.rgb, g_col.a * blob_mask);
        }
        out = over(out, body_col);

        // Inset bottom accent caustic glow (`inset 0 -6px 12px accent/32%`)
        let bot_depth = exp(d_blob / select(9.0, 4.5, compact));
        let bot_dir = smoothstep(0.15, 0.92, uv_b.y);
        let bot_a = bot_depth * bot_dir * (select(0.28, 0.36, is_dark) + lvl * 0.24) * blob_mask;
        out = over(out, premul(accent, bot_a));

        // Inset top specular lip (`inset 0 1px 1px white/55%`)
        let top_lip = (1.0 - smoothstep(0.0, select(2.6, 1.6, compact), -d_blob))
            * smoothstep(0.52, 0.05, uv_b.y)
            * select(0.88, 0.56, is_dark)
            * blob_mask;
        out = over(out, premul(vec3<f32>(1.0), top_lip));

        // Top-left rotated (-28deg) blurred specular sheen (`.vh-blob::before`)
        let sp_center = vec2<f32>(-half_d * 0.30, -half_d * 0.48);
        let sp_p = p - sp_center;
        let ang = 0.4887; // +28deg inverse rotate
        let ca = cos(ang); let sa = sin(ang);
        let sp_r = vec2<f32>(sp_p.x * ca - sp_p.y * sa, sp_p.x * sa + sp_p.y * ca);
        let sp_rad = vec2<f32>(half_d * 0.34, half_d * 0.21);
        let sp_d = length(sp_r / sp_rad);
        let sp_a = exp(-sp_d * sp_d * 1.85) * select(0.68, 0.54, is_dark) * blob_mask;
        out = over(out, premul(vec3<f32>(1.0), sp_a));

        // Crisp 1px liquid-glass border (`border: 1px solid rgba(255,255,255,0.24)`)
        let rim = smoothstep(-1.55, -0.55, d_blob) * (1.0 - smoothstep(0.15, 0.95, d_blob));
        var rim_rgb = vec3<f32>(1.0);
        var rim_a = select(0.32, 0.28, is_dark);
        if (!is_dark) {
            rim_rgb = mix(vec3<f32>(0.0), accent, 0.55);
        }
        if (orb_hover) {
            rim_rgb = mix(vec3<f32>(1.0), accent, 0.70);
            rim_a = 0.85;
        }
        out = over(out, premul(rim_rgb, rim * rim_a));
    }

    // 3. Face overlay (`.vh-face`: scales 1 + lvl * 0.14)
    let fp = p / (1.0 + lvl * 0.14);

    // Exact CSS eye dimensions (`10x11` full / `5.5x6` compact, gap `6` / `3`)
    let eye_rx = select(5.0, 2.75, compact);
    let eye_ry = select(5.5, 3.0, compact);
    let eye_gap = select(6.0, 3.0, compact);
    let face_gap = select(4.0, 2.0, compact);
    let mouth_w = select(22.0, 12.0, compact);
    let mouth_h = select(14.0, 8.0, compact);
    let total_face_h = eye_ry * 2.0 + face_gap + mouth_h;
    let eye_cy = -total_face_h * 0.5 + eye_ry + 0.5;
    let mouth_cy = total_face_h * 0.5 - mouth_h * 0.5;
    let eye_dx = eye_gap * 0.5 + eye_rx;
    let pupil_r = select(2.5, 1.4, compact);

    for (var ei: i32 = 0; ei < 2; ei = ei + 1) {
        let sx = select(1.0, -1.0, ei == 0);
        let ec = vec2<f32>(sx * eye_dx, eye_cy);
        let ep = fp - ec;
        let d_eye = sd_ellipse(ep, vec2<f32>(eye_rx, eye_ry));

        // Eye drop shadow (`0 1px 2px black/0.32`)
        let d_esh = sd_ellipse(ep - vec2<f32>(0.0, 0.9), vec2<f32>(eye_rx, eye_ry));
        let esh_a = (1.0 - smoothstep(-0.4, 1.6, d_esh)) * 0.30 * smoothstep(-0.6, 0.6, d_eye);
        out = over(out, premul(vec3<f32>(0.0), esh_a));

        // White eye sclera (`rgba(255,255,255,0.94)`) + subtle top inner shadow
        let eye_m = 1.0 - smoothstep(-0.55, 0.55, d_eye);
        if (eye_m > 0.001) {
            let inner_sh = smoothstep(-eye_ry * 0.25, -eye_ry, ep.y) * 0.16;
            let sclera = vec3<f32>(1.0 - inner_sh);
            out = over(out, premul(sclera, 0.95 * eye_m));

            // Cursor-tracking dark pupil (`#121212`) clipped inside the eye
            let pp = ep - eye_off;
            let d_pup = length(pp) - pupil_r;
            let pup_m = (1.0 - smoothstep(-0.5, 0.5, d_pup)) * eye_m;
            out = over(out, premul(vec3<f32>(0.071, 0.071, 0.075), pup_m));

            // White pupil catchlight (top-left 35% of pupil)
            let g_off = vec2<f32>(-pupil_r * 0.32, -pupil_r * 0.34);
            let g_r = max(pupil_r * 0.35, 0.55);
            let g_m = (1.0 - smoothstep(-0.35, 0.35, length(pp - g_off) - g_r)) * pup_m;
            out = over(out, premul(vec3<f32>(1.0), g_m));
        }
    }

    // 4. Interactive Play / Pause mouth (`.vh-mouth`: `border-radius: 5px 5px 10px 10px`)
    let m_scale = select(1.0, 1.09, mouth_hover);
    let mp = (fp - vec2<f32>(0.0, mouth_cy)) / m_scale;
    let mb = vec2<f32>(mouth_w * 0.5, mouth_h * 0.5);
    let r_top = select(5.0, 3.0, compact);
    let r_bot = select(10.0, 6.0, compact);
    let d_m = sd_mouth_box(mp, mb, r_top, r_bot);

    // Outer mouth voice glow stays strictly clipped inside the liquid-glass drop
    if (is_playing && blob_mask > 0.001) {
        let mg_blur = select(4.5, 2.4, compact) + lvl * select(5.0, 2.6, compact);
        let mg_a = exp(-max(d_m, 0.0) / mg_blur)
            * (0.20 + lvl * 0.45)
            * smoothstep(-1.0, 0.6, d_m)
            * blob_mask;
        out = over(out, premul(accent, mg_a));
    }

    let m_mask = 1.0 - smoothstep(-0.55, 0.55, d_m);
    if (m_mask > 0.001) {
        var m_rgb = vec3<f32>(0.055, 0.055, 0.058);
        var m_a = select(0.58, 0.82, mouth_hover);
        if (is_playing) {
            m_rgb = mix(m_rgb, accent, 0.32);
            m_a = 0.76;
        }
        out = over(out, premul(m_rgb, m_a * m_mask));

        // Inner radial voice light (`.vh-mouth::before`)
        let vl_d = length(mp / max(mb, vec2<f32>(1.0)));
        let vl_a = exp(-vl_d * vl_d * 1.4) * clamp(lvl * 1.65, 0.0, 0.95) * m_mask;
        out = over(out, premul(accent, vl_a));

        // Mouth 1px border
        let m_rim = smoothstep(-1.35, -0.45, d_m) * (1.0 - smoothstep(0.1, 0.75, d_m));
        var mr_rgb = vec3<f32>(1.0);
        var mr_a = 0.30;
        if (mouth_hover || is_playing) {
            mr_rgb = accent;
            mr_a = 0.90;
        }
        out = over(out, premul(mr_rgb, m_rim * mr_a));

        // Crisp white Play triangle or Pause twin bars inside mouth
        let g_col = select(vec3<f32>(1.0), accent, mouth_hover && !is_playing);
        if (is_playing) {
            let bw = select(1.3, 0.78, compact);
            let bh = select(3.6, 2.05, compact);
            let bx = select(2.3, 1.35, compact);
            let d_p1 = sd_rounded_box(mp - vec2<f32>(-bx, 0.0), vec2<f32>(bw, bh), select(0.6, 0.35, compact));
            let d_p2 = sd_rounded_box(mp - vec2<f32>(bx, 0.0), vec2<f32>(bw, bh), select(0.6, 0.35, compact));
            let pm = 1.0 - smoothstep(-0.45, 0.45, min(d_p1, d_p2));
            out = over(out, premul(g_col, pm * m_mask));
        } else {
            let tw = select(3.2, 1.85, compact);
            let th = select(3.6, 2.05, compact);
            let tx_shift = select(0.45, 0.25, compact);
            let a = vec2<f32>(-tw * 0.78 + tx_shift, -th);
            let b = vec2<f32>(-tw * 0.78 + tx_shift, th);
            let c = vec2<f32>(tw * 1.12 + tx_shift, 0.0);
            let d_tri = sd_triangle(mp, a, b, c) - select(0.35, 0.2, compact);
            let tm = 1.0 - smoothstep(-0.45, 0.45, d_tri);
            out = over(out, premul(g_col, tm * m_mask));
        }
    }

    return out;
}
"#;

fn voice_help_orb_spec() -> &'static ShaderSpec {
    static SPEC: OnceLock<ShaderSpec> = OnceLock::new();
    SPEC.get_or_init(|| ShaderSpec::new(VOICE_HELP_ORB_WGSL))
}

/// Compact `28×28` inline Voice Help Blob placed at the top-right corner of chat input boxes.
pub fn composer_orb(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    page_id: &'static str,
    btn_key: &'static str,
) -> El {
    let trigger = orb_widget(s, t, page_id, btn_key, true);
    let body = popup_body(s, t, kit, page_id);
    glass_popover(
        format!("{btn_key}-pop"),
        t,
        kit,
        overlays,
        s.voice_help.show_popover(),
        Placement::TopEnd,
        376.0,
        trigger,
        body,
        |st: &mut WatchmanState| {
            st.voice_help.open = false;
            st.voice_help.menu_title = None;
            st.voice_help.menu_ids.clear();
            st.voice_help.suggest_ids.clear();
            if st.voice_help.paused {
                st.voice_help_stop();
            }
        },
    )
}

/// Full-size `56×56` floating Voice Help Blob anchored bottom-right on Settings and main pages
/// whenever no inline composer orb is currently visible.
pub fn floating_orb_overlay(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> Option<El> {
    if s.voice_help_has_inline_composer_orb() {
        return None;
    }
    let page_id = s.voice_help_page_id();
    let trigger = orb_widget(s, t, page_id, "floating-voice-help-btn", false);
    let body = popup_body(s, t, kit, page_id);
    let pop = glass_popover(
        "floating-voice-help-pop",
        t,
        kit,
        overlays,
        s.voice_help.show_popover(),
        Placement::TopEnd,
        376.0,
        trigger,
        body,
        |st: &mut WatchmanState| {
            st.voice_help.open = false;
            st.voice_help.menu_title = None;
            st.voice_help.menu_ids.clear();
            st.voice_help.suggest_ids.clear();
            if st.voice_help.paused {
                st.voice_help_stop();
            }
        },
    );

    // Bottom-right overlay anchor above UsageFooter (`El::pin(left, top, right, bottom)`).
    // Always stays anchored in the bottom-right corner; NoticeStack renders above it in z-order
    // so the blob sits cleanly behind notifications when any notification is open.
    let bottom_pad = if s.settings_open { 14.0 } else { 42.0 };
    Some(
        el().key("floating-voice-help-anchor")
            .pin(None, None, Some(14.0), Some(bottom_pad))
            .child(pop),
    )
}

/* ── Living Liquid-Glass Orb Widget (GPU WGSL Shader + Play/Pause Mouth) ─── */

fn orb_widget(
    s: &WatchmanState,
    t: &WatchmanTheme,
    page_id: &'static str,
    btn_key: &'static str,
    compact: bool,
) -> El {
    let size = if compact { 28.0_f32 } else { 56.0_f32 };
    let bleed = if compact { 3.0_f32 } else { 5.0_f32 };
    let shader_size = size + bleed * 2.0;

    let is_playing = s.voice_help.is_playing();
    let lvl = if is_playing {
        s.voice_help.live_level.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let flags: u32 = (u32::from(is_playing))
        | (u32::from(compact) << 1)
        | (u32::from(t.dark) << 2)
        | (u32::from(s.voice_help.orb_hovered) << 3)
        | (u32::from(s.voice_help.mouth_hovered) << 4);

    let orb_shader = ElementShader::new(voice_help_orb_spec())
        .with_clock()
        .uniform_color(t.accent)
        .uniform_f32(lvl)
        .uniform_f32(s.voice_help.eye_x)
        .uniform_f32(s.voice_help.eye_y)
        .uniform_f32(flags as f32);

    let mouth_w = if compact { 12.0 } else { 22.0 };
    let mouth_h = if compact { 8.0 } else { 14.0 };
    let mouth_top = if compact { 15.0 } else { 30.0 };
    let mouth_left = (size - mouth_w) * 0.5;
    let mouth_key = format!("{btn_key}-mouth");

    let mouth_hit = el()
        .key(mouth_key)
        .role("button")
        .label(if is_playing {
            "Pause voice help"
        } else if s.voice_help.speaking_id.is_some() && s.voice_help.paused {
            "Resume voice help"
        } else {
            "Play voice help for this page"
        })
        .help(if is_playing {
            "Pause voice help"
        } else {
            "Play voice help for this page"
        })
        .size(mouth_w, mouth_h)
        .on_hover_change(|st: &mut WatchmanState, over, _| {
            st.voice_help.mouth_hovered = over;
        })
        .on_press(move |st: &mut WatchmanState| st.voice_help_toggle_mouth(page_id));

    el().key(btn_key)
        .role("button")
        .label(if s.voice_help.open {
            "Close voice help"
        } else {
            "Open voice help"
        })
        .help("Watchman Voice Help · Click orb to browse or ask, click mouth to play/pause")
        .size(size, size)
        .on_layout(move |st: &mut WatchmanState, rect| {
            st.voice_help.orb_center = [rect[0] + rect[2] * 0.5, rect[1] + rect[3] * 0.5];
            st.voice_help.orb_compact = compact;
        })
        .on_hover_change(|st: &mut WatchmanState, over, _| {
            st.voice_help.orb_hovered = over;
        })
        .on_press(|st: &mut WatchmanState| st.voice_help_toggle_open())
        .child(
            el().pin(Some(-bleed), Some(-bleed), None, None)
                .size(shader_size, shader_size)
                .fill(Color::TRANSPARENT)
                .shader(orb_shader),
        )
        .child(mouth_hit.pin(Some(mouth_left), Some(mouth_top), None, None))
}

/* ── Watchman Voice Help Popup Window (`vh-bubble`, 376px wide) ──────────── */

fn popup_body(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    page_id: &'static str,
) -> El {
    let vh = &s.voice_help;
    let cat = voice_help_catalog();
    let norm_page = normalize_page_id(page_id);
    let page_entries = cat.entries_for_page(&norm_page);
    let summary = page_entries.iter().find(|e| e.page).copied();
    let parts: Vec<_> = page_entries.iter().filter(|e| !e.page).copied().collect();

    // 1. Header: `WATCHMAN VOICE HELP` + `This | All` switcher + Close `×`
    let scope_tabs = vh.open.then(|| {
        neu_inset(
            row()
                .key("vh-scope-tabs")
                .padding(2.0)
                .gap(2.0)
                .child(scope_tab(t, "vh-scope-page", "This", !vh.scope_all, |st| {
                    st.voice_help.menu_title = None;
                    st.voice_help.menu_ids.clear();
                    st.voice_help.scope_all = false;
                }))
                .child(scope_tab(t, "vh-scope-all", "All", vh.scope_all, |st| {
                    st.voice_help.menu_title = None;
                    st.voice_help.menu_ids.clear();
                    st.voice_help.scope_all = true;
                })),
            t,
            6.0,
        )
    });

    let header = row()
        .key("vh-popup-header")
        .w_full()
        .min_w(0.0)
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(
            text("WATCHMAN VOICE HELP")
                .font(typo::section_title())
                .color(t.accent),
        )
        .child(
            row()
                .center_y()
                .gap(6.0)
                .children(scope_tabs)
                .child(icon_button(
                    t,
                    "vh-popup-close",
                    &ic::CLOSE,
                    "Close voice help panel",
                    22.0,
                    false,
                    false,
                    |st: &mut WatchmanState| st.voice_help_close(),
                )),
        );

    // 2. Now Speaking block (title, live sentence caption, level bar, Pause/Resume/Stop, Go to setting)
    let speaking_block = vh.speaking_id.as_ref().map(|_| {
        let away_section = if !vh.speaking_path.is_empty() && vh.speaking_path != norm_page {
            settings_section_from_page_id(&vh.speaking_path).map(str::to_string)
        } else {
            None
        };
        let bar_w = (332.0 * vh.live_level.clamp(0.04, 1.0)).max(6.0);
        neu_outset(
            col()
                .key("vh-now-speaking")
                .w_full()
                .min_w(0.0)
                .padding(10.0)
                .gap(6.0)
                .child(
                    text(vh.speaking_title.clone())
                        .font(typo::body_medium())
                        .color(t.accent)
                        .w_full()
                        .wrap(),
                )
                .child(
                    text(vh.live_line.clone())
                        .font(typo::small())
                        .color(t.content)
                        .w_full()
                        .wrap(),
                )
                .child(
                    row()
                        .w_full()
                        .h(3.0)
                        .radius(1.5)
                        .fill(t.content.alpha(0.10))
                        .child(el().w(bar_w).h(3.0).radius(1.5).fill(t.accent)),
                )
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .gap(8.0)
                        .child(button(
                            t,
                            "vh-pause-resume-btn",
                            if vh.paused { "Resume" } else { "Pause" },
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            None,
                            None,
                            None,
                            |st: &mut WatchmanState| {
                                if st.voice_help.paused {
                                    st.voice_help_resume();
                                } else {
                                    st.voice_help_pause();
                                }
                            },
                        ))
                        .child(button(
                            t,
                            "vh-stop-btn",
                            "Stop",
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            None,
                            None,
                            None,
                            |st: &mut WatchmanState| st.voice_help_stop(),
                        ))
                        .children(away_section.map(|sec| {
                            button(
                                t,
                                "vh-goto-setting-btn",
                                "Go to setting",
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                None,
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.voice_help_jump_to_setting(&sec);
                                },
                            )
                        })),
                ),
            t,
            10.0,
        )
    });

    // 3. Follow-up choices menu (when a topic has `choices`)
    let choices_block = (!vh.menu_ids.is_empty()).then(|| {
        let mut items_col = col()
            .w_full()
            .max_h(176.0)
            .scroll(ScrollSpec::default())
            .gap(2.0);
        for cid in &vh.menu_ids {
            if let Some(entry) = cat.entry_by_id(cid) {
                let active = vh.speaking_id.as_deref() == Some(entry.id.as_str());
                items_col = items_col.child(topic_row(t, &entry.id, &entry.title, active));
            }
        }
        col()
            .key("vh-choices-menu")
            .w_full()
            .gap(6.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .child(
                        text(
                            vh.menu_title
                                .clone()
                                .unwrap_or_else(|| "FOLLOW-UP TOPICS".into()),
                        )
                        .font(typo::badge())
                        .color(t.content_faint),
                    )
                    .child(button(
                        t,
                        "vh-menu-back-btn",
                        "Back",
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| {
                            st.voice_help.menu_title = None;
                            st.voice_help.menu_ids.clear();
                        },
                    )),
            )
            .child(items_col)
    });

    // 4. Page topic list (`This` tab)
    let page_list_block = (vh.open
        && vh.menu_ids.is_empty()
        && !vh.scope_all
        && (summary.is_some() || !parts.is_empty()))
    .then(|| {
        let mut rows = col()
            .key("vh-list-page")
            .w_full()
            .max_h(210.0)
            .scroll(ScrollSpec::default())
            .gap(2.0);
        if let Some(sum) = summary {
            let active = vh.speaking_id.as_deref() == Some(sum.id.as_str());
            rows = rows.child(topic_row(t, &sum.id, "Explain this page", active));
        }
        for topic in &parts {
            let active = vh.speaking_id.as_deref() == Some(topic.id.as_str());
            rows = rows.child(topic_row(t, &topic.id, &topic.title, active));
        }
        let browse_all = parts.is_empty().then(|| {
            row()
                .key("vh-browse-all-btn")
                .role("button")
                .label("Browse all Watchman topics")
                .px(6.0)
                .py(4.0)
                .hover(t.selection_subtle)
                .radius(6.0)
                .on_press(|st: &mut WatchmanState| st.voice_help.scope_all = true)
                .child(
                    text("Browse all Watchman topics ->")
                        .font(typo::small())
                        .color(t.content_muted),
                )
        });
        col().w_full().gap(4.0).child(rows).children(browse_all)
    });

    // 5. All Watchman topics grouped by page (`All` tab, live-filtered by `question`)
    let all_list_block = (vh.open && vh.menu_ids.is_empty() && vh.scope_all).then(|| {
        let q = vh.question.text.trim().to_ascii_lowercase();
        let mut groups_col = col()
            .key("vh-list-all")
            .w_full()
            .max_h(230.0)
            .scroll(ScrollSpec::default())
            .gap(8.0);
        let mut any = false;
        for group in &cat.pages {
            let label_lc = group.label.to_ascii_lowercase();
            let matching: Vec<_> = group
                .entries
                .iter()
                .filter(|item| {
                    q.is_empty()
                        || item.title.to_ascii_lowercase().contains(&q)
                        || label_lc.contains(&q)
                        || item.asks.iter().any(|a| a.to_ascii_lowercase().contains(&q))
                })
                .collect();
            if matching.is_empty() {
                continue;
            }
            any = true;
            let mut g_col = col().w_full().gap(2.0).child(
                el().px(6.0).child(
                    text(group.label.to_uppercase())
                        .font(typo::badge())
                        .color(t.content_faint),
                ),
            );
            for item in matching {
                let active = vh.speaking_id.as_deref() == Some(item.id.as_str());
                g_col = g_col.child(topic_row(t, &item.id, &item.title, active));
            }
            groups_col = groups_col.child(g_col);
        }
        if !any {
            groups_col = groups_col.child(
                text("No matching topics. Press Ask for closest matches.")
                    .font(typo::small())
                    .color(t.content_muted),
            );
        }
        groups_col
    });

    // 6. Ask Watchman voice help input + Ask button
    let ask_bar = vh.open.then(|| {
        let p_enter = page_id;
        let p_btn = page_id;
        col()
            .w_full()
            .gap(6.0)
            .child(glass_divider(t))
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .center_y()
                    .gap(6.0)
                    .child(
                        el().grow(1.0)
                            .min_w(0.0)
                            .on_key(move |st: &mut WatchmanState, ev, _| {
                                if ev.key == Key::Enter {
                                    st.voice_help_ask(p_enter);
                                    return true;
                                }
                                false
                            })
                            .child(glass_input(
                                t,
                                kit,
                                "vh-ask-input",
                                &vh.question,
                                "Ask what any control or setting does…",
                                Some(&ic::SEARCH),
                                |st: &mut WatchmanState| &mut st.voice_help.question,
                            )),
                    )
                    .child(button(
                        t,
                        "vh-ask-btn",
                        "Ask",
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        move |st: &mut WatchmanState| st.voice_help_ask(p_btn),
                    )),
            )
    });

    // 7. Closest topic suggestions (shown after no-match)
    let suggest_block = (vh.open && !vh.suggest_ids.is_empty()).then(|| {
        let mut s_col = col().key("vh-suggestions").w_full().gap(2.0);
        for sid in &vh.suggest_ids {
            if let Some(entry) = cat.entry_by_id(sid) {
                let id_cl = entry.id.clone();
                s_col = s_col.child(
                    row()
                        .key(format!("vh-sug-{}", entry.id))
                        .role("button")
                        .label(entry.title.clone())
                        .w_full()
                        .px(6.0)
                        .py(4.0)
                        .radius(6.0)
                        .hover(t.selection_subtle)
                        .on_press(move |st: &mut WatchmanState| st.voice_help_speak_entry(&id_cl))
                        .child(
                            text(format!("-> {}", entry.title))
                                .font(typo::small())
                                .color(t.content_muted)
                                .truncate(),
                        ),
                );
            }
        }
        s_col
    });

    col()
        .key("vh-popup-window")
        .w_full()
        .max_h(480.0)
        .padding(12.0)
        .gap(8.0)
        .child(header)
        .children(speaking_block)
        .children(choices_block)
        .children(page_list_block)
        .children(all_list_block)
        .children(ask_bar)
        .children(suggest_block)
}

fn scope_tab(
    t: &WatchmanTheme,
    key: &'static str,
    label: &'static str,
    active: bool,
    on_press: impl Fn(&mut WatchmanState) + 'static,
) -> El {
    let btn = row()
        .key(key)
        .role("button")
        .label(label)
        .h(20.0)
        .px(8.0)
        .center()
        .hover(t.selection_subtle)
        .on_press(on_press)
        .child(
            text(label)
                .font(typo::badge())
                .color(if active { t.accent } else { t.content_muted }),
        );
    if active {
        neu_raised(btn, t, 5.0)
    } else {
        btn.radius(5.0)
    }
}

fn topic_row(t: &WatchmanTheme, id: &str, label: &str, active: bool) -> El {
    let id_cl = id.to_string();
    let row_el = row()
        .key(format!("vh-topic-{id}"))
        .role("button")
        .label(label.to_string())
        .w_full()
        .min_w(0.0)
        .px(8.0)
        .py(5.0)
        .center_y()
        .gap(6.0)
        .hover(t.selection_subtle)
        .on_press(move |st: &mut WatchmanState| st.voice_help_speak_entry(&id_cl))
        .child(
            text(">")
                .font(typo::badge())
                .color(if active { t.accent } else { t.content_faint }),
        )
        .child(
            text(label.to_string())
                .font(typo::small())
                .color(if active { t.accent } else { t.content })
                .truncate(),
        );
    if active {
        neu_outset(row_el, t, 6.0)
    } else {
        row_el.radius(6.0)
    }
}
