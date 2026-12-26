//! Single canonical Watchman badges, meters, status indicators, tabs, privacy masking,
//! and empty-stage placeholder (`WatchmanEmptyStage`).

#![forbid(unsafe_code)]

use std::sync::OnceLock;

use rune::{Color, El, ElementShader, ShaderSpec, Shadow, col, el, row, text};
use watchman_icons as ic;
use watchman_theme::{WatchmanTheme, dim, srgb, typo};

use crate::button::glass_icon;
use crate::glass::{
    neu_outset, neu_raised, neu_surface_fill, with_glass_ghost_dotted, with_glass_pressed_edge,
};

/// 60 FPS GPU WGSL liquid water-level shader for the `20×20` Prompt Cache cold/hot window meter.
/// Mirrors the footer liquid-water power gauge (`Blue cold -> Amber cooling -> Hot coral-red`).
const CACHE_WATER_WGSL: &str = r#"
fn over(dst: vec4<f32>, src: vec4<f32>) -> vec4<f32> {
    return src + dst * (1.0 - src.a);
}

fn premul(rgb: vec3<f32>, a: f32) -> vec4<f32> {
    let ca = clamp(a, 0.0, 1.0);
    return vec4<f32>(rgb * ca, ca);
}

@fragment
fn fs_main(in: RuneShaderIn) -> @location(0) vec4<f32> {
    let level = clamp(rune_param(0u), 0.22, 0.92);
    let col = vec3<f32>(rune_param(1u), rune_param(2u), rune_param(3u));
    let is_dark = rune_param(4u) > 0.5;
    let is_open = rune_param(5u) > 0.5;

    let uv = in.uv;
    let t = u_rune.time;

    let amp = 0.048 + 0.024 * level;
    let wave1 = sin(uv.x * 7.4 + t * 2.4) * amp;
    let wave2 = cos(uv.x * 13.2 - t * 3.2) * (amp * 0.45);
    let surface_y = 1.0 - level + wave1 + wave2;

    // Sheer glass vessel backing matching `neu_surface_fill` (lets exact UI background color shine through)
    let bg_rgb = select(vec3<f32>(1.0), vec3<f32>(1.0), is_dark);
    let bg_a = select(0.10, 0.025, is_dark) + select(0.0, 0.04, is_open);
    var out = premul(bg_rgb, bg_a);

    let depth = uv.y - surface_y;
    let water_mask = smoothstep(-0.048, 0.048, depth);
    if (water_mask > 0.001) {
        let depth_t = clamp(depth / max(level, 0.18), 0.0, 1.0);
        let top_col = mix(col, vec3<f32>(1.0), 0.25);
        let deep_col = col * select(0.84, 0.70, is_dark);
        let water_rgb = mix(top_col, deep_col, depth_t);
        let water_a = mix(0.70, 0.90, depth_t) * water_mask;
        out = over(out, premul(water_rgb, water_a));

        let crest_d = depth / 0.058;
        let crest = exp(-(crest_d * crest_d)) * water_mask;
        out = over(out, premul(mix(col, vec3<f32>(1.0), 0.75), crest * 0.68));
    }

    let sheen_v = clamp(1.0 - length(uv - vec2<f32>(0.22, 0.18)) * 1.4, 0.0, 1.0);
    let sheen = sheen_v * sheen_v;
    out = over(out, premul(vec3<f32>(1.0), sheen * select(0.28, 0.16, is_dark)));

    return out;
}
"#;

fn cache_water_spec() -> &'static ShaderSpec {
    static SPEC: OnceLock<ShaderSpec> = OnceLock::new();
    SPEC.get_or_init(|| ShaderSpec::new(CACHE_WATER_WGSL))
}

/// GPU SDF 3-layer concentric translucent-glass neumorphic circular ring dial:
/// raised outer glass disc -> recessed circular track groove with rounded-cap progress arc ->
/// raised inner glass center disc. Respects `surf.a` so the exact global UI background & theme
/// color shine cleanly through (`body_glass` transparent or solid `window_bg`).
/// Uniforms:
/// - `param 0`: progress ratio `0.0..=1.0`
/// - `param 1..=3`: active arc RGB
/// - `param 4..=7`: `neu_surface_fill(t)` RGBA (r, g, b, a)
/// - `param 8`: `1.0` if dark mode, `0.0` if light mode
const NEU_RING_WGSL: &str = r#"
const PI: f32 = 3.14159265;
const TAU: f32 = 6.28318530;

fn over(dst: vec4<f32>, src: vec4<f32>) -> vec4<f32> {
    return src + dst * (1.0 - src.a);
}

fn premul(rgb: vec3<f32>, a: f32) -> vec4<f32> {
    let ca = clamp(a, 0.0, 1.0);
    return vec4<f32>(rgb * ca, ca);
}

@fragment
fn fs_main(in: RuneShaderIn) -> @location(0) vec4<f32> {
    let pct = clamp(rune_param(0u), 0.0, 1.0);
    let arc_col = vec3<f32>(rune_param(1u), rune_param(2u), rune_param(3u));
    let surf_rgb = vec3<f32>(rune_param(4u), rune_param(5u), rune_param(6u));
    let surf_a = clamp(rune_param(7u), 0.0, 1.0);
    let is_dark = rune_param(8u) > 0.5;

    let size = max(u_rune.size, vec2<f32>(2.0));
    let dim = min(size.x, size.y);
    let px = 1.0 / max(dim, 1.0);
    let p = (in.uv - vec2<f32>(0.5)) * (size / dim);
    let r = length(p);

    // Exact 3-layer concentric ring proportions
    let r_outer = 0.448;
    let r_track_out = 0.380;
    let r_track_in = 0.276;
    let r_track_mid = 0.5 * (r_track_out + r_track_in);
    let r_track_half = 0.5 * (r_track_out - r_track_in);
    let r_inner = 0.266;

    let hi_col = vec3<f32>(1.0);
    let lo_col = vec3<f32>(0.0);
    let light_dir = normalize(vec2<f32>(-0.7, -0.7));

    var out = vec4<f32>(0.0);

    // 1. Soft outer neumorphic cast shadows OUTSIDE the outer disc only (never darkens interior!)
    let outside_mask = smoothstep(r_outer - px, r_outer + px, r);
    if (outside_mask > 0.001) {
        let sh_off = vec2<f32>(0.026, 0.030);
        let d_sh_lo = length(p - sh_off) - r_outer;
        let sh_lo_a = (1.0 - smoothstep(-0.01, 0.060, d_sh_lo)) * select(0.16, 0.44, is_dark);
        out = over(out, premul(lo_col, sh_lo_a * outside_mask));

        let d_sh_hi = length(p + sh_off * 0.85) - r_outer;
        let sh_hi_a = (1.0 - smoothstep(-0.01, 0.052, d_sh_hi)) * select(0.75, 0.14, is_dark);
        out = over(out, premul(hi_col, sh_hi_a * outside_mask));
    }

    // 2. Outer raised translucent glass disc (matches exact UI color & transparency via surf_a)
    let outer_m = 1.0 - smoothstep(r_outer - px, r_outer + px, r);
    if (outer_m > 0.001) {
        let grad = dot(p / max(r_outer, 0.001), light_dir);
        // Base sheer glass tint following global theme surface
        out = over(out, premul(surf_rgb, surf_a * outer_m));
        // Subtle directional glass sheen (top-left bright, bottom-right soft shade)
        let sheen_a = clamp(grad, 0.0, 1.0) * select(0.14, 0.055, is_dark);
        let shade_a = clamp(-grad, 0.0, 1.0) * select(0.05, 0.14, is_dark);
        out = over(out, premul(hi_col, sheen_a * outer_m));
        out = over(out, premul(lo_col, shade_a * outer_m));

        // Crisp neumorphic outer rim bevel
        let rim_d = (r - (r_outer - px * 1.0)) / (px * 1.9);
        let rim = exp(-(rim_d * rim_d)) * outer_m;
        let rim_hi = clamp(grad * 0.85 + 0.20, 0.0, 1.0);
        let rim_lo = clamp(-grad * 0.85 + 0.15, 0.0, 1.0);
        out = over(out, premul(hi_col, rim * rim_hi * select(0.85, 0.24, is_dark)));
        out = over(out, premul(lo_col, rim * rim_lo * select(0.14, 0.38, is_dark)));
    }

    // 3. Recessed circular groove / track channel (translucent carved well, never opaque black!)
    let d_track = abs(r - r_track_mid) - r_track_half;
    let track_m = 1.0 - smoothstep(-px, px, d_track);
    if (track_m > 0.001) {
        let groove_n = normalize(p + vec2<f32>(1e-5));
        let g_dot = dot(groove_n, light_dir);
        // Translucent recessed groove tint
        let groove_rgb = select(vec3<f32>(0.55, 0.60, 0.68), vec3<f32>(0.0), is_dark);
        let groove_a = select(0.16, 0.28, is_dark);
        out = over(out, premul(groove_rgb, groove_a * track_m));

        // Inner bevel along outer wall of groove (top-left shadow, bottom-right highlight)
        let edge_t = clamp((r - r_track_in) / max(r_track_out - r_track_in, 0.001), 0.0, 1.0);
        let top_shadow = smoothstep(0.55, 1.0, edge_t) * clamp(g_dot, 0.0, 1.0);
        let bot_catch = smoothstep(0.55, 1.0, edge_t) * clamp(-g_dot, 0.0, 1.0);
        out = over(out, premul(lo_col, top_shadow * track_m * select(0.16, 0.34, is_dark)));
        out = over(out, premul(hi_col, bot_catch * track_m * select(0.45, 0.14, is_dark)));
    }

    // 4. Active smooth rounded-cap progress arc sweeping clockwise from 12 o'clock
    if (pct > 0.001) {
        let sweep = max(pct * TAU, 0.04);
        var ang = atan2(p.x, -p.y);
        if (ang < 0.0) {
            ang = ang + TAU;
        }
        var d_arc = 10.0;
        if (pct >= 0.995) {
            d_arc = abs(r - r_track_mid) - r_track_half;
        } else {
            if (ang <= sweep) {
                d_arc = abs(r - r_track_mid) - r_track_half;
            }
            let cap0 = vec2<f32>(0.0, -r_track_mid);
            let cap1 = vec2<f32>(sin(sweep) * r_track_mid, -cos(sweep) * r_track_mid);
            d_arc = min(d_arc, length(p - cap0) - r_track_half);
            d_arc = min(d_arc, length(p - cap1) - r_track_half);
        }
        let arc_m = 1.0 - smoothstep(-px * 1.1, px * 1.1, d_arc);
        if (arc_m > 0.001) {
            let t_grad = clamp(ang / max(sweep, 0.01), 0.0, 1.0);
            let lit = mix(arc_col * 0.90, mix(arc_col, vec3<f32>(1.0), 0.18), t_grad);
            out = over(out, premul(lit, arc_m));
        }
    } else {
        let cap0 = vec2<f32>(0.0, -r_track_mid);
        let d_dot = length(p - cap0) - r_track_half * 0.80;
        let dot_m = 1.0 - smoothstep(-px, px, d_dot);
        out = over(out, premul(arc_col, dot_m * 0.92));
    }

    // 5. Inner raised translucent glass center disc (soft shadow into groove + sheer center + specular rim)
    let in_outside = smoothstep(r_inner - px, r_inner + px, r);
    let in_sh_off = vec2<f32>(0.015, 0.017);
    let d_in_lo = length(p - in_sh_off) - r_inner;
    let in_lo_a = (1.0 - smoothstep(-0.008, 0.036, d_in_lo)) * select(0.16, 0.40, is_dark);
    out = over(out, premul(lo_col, in_lo_a * in_outside * track_m));

    let inner_m = 1.0 - smoothstep(r_inner - px, r_inner + px, r);
    if (inner_m > 0.001) {
        let grad = dot(p / max(r_inner, 0.001), light_dir);
        // Slight luminous glass lift matching the outer disc's UI transparency
        let center_sheen = (0.02 + clamp(grad, 0.0, 1.0) * select(0.14, 0.05, is_dark));
        out = over(out, premul(hi_col, center_sheen * inner_m));

        // Concentric inner raised bevel rim
        let in_rim_d = (r - (r_inner - px * 0.95)) / (px * 1.9);
        let in_rim = exp(-(in_rim_d * in_rim_d)) * inner_m;
        let rim_hi = clamp(grad * 0.85 + 0.22, 0.0, 1.0);
        let rim_lo = clamp(-grad * 0.85 + 0.12, 0.0, 1.0);
        out = over(out, premul(hi_col, in_rim * rim_hi * select(0.85, 0.24, is_dark)));
        out = over(out, premul(lo_col, in_rim * rim_lo * select(0.14, 0.34, is_dark)));
    }

    return out;
}
"#;

fn neu_ring_spec() -> &'static ShaderSpec {
    static SPEC: OnceLock<ShaderSpec> = OnceLock::new();
    SPEC.get_or_init(|| ShaderSpec::new(NEU_RING_WGSL))
}

/// GPU SDF 180-degree translucent-glass neumorphic dome meter (`neu_dome_meter`) for
/// 5-min / 1-hr Prompt Cache TTL & context usage popups.
/// Uniforms:
/// - `param 0`: progress ratio `0.0..=1.0`
/// - `param 1..=3`: active arc RGB
/// - `param 4..=7`: `neu_surface_fill(t)` RGBA
/// - `param 8`: `1.0` dark, `0.0` light
const NEU_DOME_WGSL: &str = r#"
const PI: f32 = 3.14159265;

fn over(dst: vec4<f32>, src: vec4<f32>) -> vec4<f32> {
    return src + dst * (1.0 - src.a);
}

fn premul(rgb: vec3<f32>, a: f32) -> vec4<f32> {
    let ca = clamp(a, 0.0, 1.0);
    return vec4<f32>(rgb * ca, ca);
}

@fragment
fn fs_main(in: RuneShaderIn) -> @location(0) vec4<f32> {
    let pct = clamp(rune_param(0u), 0.0, 1.0);
    let arc_col = vec3<f32>(rune_param(1u), rune_param(2u), rune_param(3u));
    let surf_rgb = vec3<f32>(rune_param(4u), rune_param(5u), rune_param(6u));
    let surf_a = clamp(rune_param(7u), 0.0, 1.0);
    let is_dark = rune_param(8u) > 0.5;

    let size = max(u_rune.size, vec2<f32>(2.0));
    let px = 1.0 / max(size.x, 1.0);
    // Origin near bottom-center so upper semi-circle fits cleanly inside w x (w*0.58)
    let aspect = size.y / size.x;
    let p = vec2<f32>(in.uv.x - 0.5, (in.uv.y - 0.86) * aspect);
    let r = length(p);
    let r_mid = 0.37;
    let r_half = 0.056;
    let r_outer = 0.46;

    var out = vec4<f32>(0.0);

    // Subtle translucent dome backdrop (upper semi-disc)
    let in_dome = (1.0 - smoothstep(r_outer - px, r_outer + px, r)) * (1.0 - smoothstep(-0.005, 0.025, p.y));
    if (in_dome > 0.001) {
        out = over(out, premul(surf_rgb, surf_a * 0.65 * in_dome));
        let rim_d = (r - (r_outer - px * 1.2)) / (px * 1.8);
        let rim = exp(-(rim_d * rim_d)) * in_dome;
        out = over(out, premul(vec3<f32>(1.0), rim * select(0.45, 0.16, is_dark)));
    }

    // Track groove along upper semi-circle (angle 0 = left (-1,0) -> PI = right (+1,0))
    let upper = 1.0 - smoothstep(-0.01, 0.02, p.y);
    let cap_l = vec2<f32>(-r_mid, 0.0);
    let cap_r = vec2<f32>(r_mid, 0.0);
    var d_track = 10.0;
    if (p.y <= 0.0) {
        d_track = abs(r - r_mid) - r_half;
    }
    d_track = min(d_track, length(p - cap_l) - r_half);
    d_track = min(d_track, length(p - cap_r) - r_half);
    let track_m = 1.0 - smoothstep(-px * 1.2, px * 1.2, d_track);
    if (track_m > 0.001) {
        let groove_rgb = select(vec3<f32>(0.55, 0.60, 0.68), vec3<f32>(0.0), is_dark);
        out = over(out, premul(groove_rgb, select(0.18, 0.34, is_dark) * track_m));
    }

    // Active progress arc sweeping left -> top -> right
    if (pct > 0.005) {
        let sweep = max(pct * PI, 0.05);
        // theta = 0 at left (-1,0), PI/2 at top (0,-1), PI at right (+1,0); keep endcap gradient seamless for p.y > 0
        let raw_theta = atan2(-p.y, -p.x);
        let theta = select(raw_theta, select(0.0, PI, p.x >= 0.0), p.y > 0.0);
        var d_arc = 10.0;
        if (p.y <= 0.002 && theta >= 0.0 && theta <= sweep) {
            d_arc = abs(r - r_mid) - r_half;
        }
        let end_pt = vec2<f32>(-cos(sweep) * r_mid, -sin(sweep) * r_mid);
        d_arc = min(d_arc, length(p - cap_l) - r_half);
        d_arc = min(d_arc, length(p - end_pt) - r_half);
        let arc_m = 1.0 - smoothstep(-px * 1.3, px * 1.3, d_arc);
        if (arc_m > 0.001) {
            let t_grad = clamp(theta / max(sweep, 0.01), 0.0, 1.0);
            let lit = mix(arc_col * 0.88, mix(arc_col, vec3<f32>(1.0), 0.22), t_grad);
            out = over(out, premul(lit, arc_m));
        }
    } else if (upper > 0.5) {
        let dot_m = 1.0 - smoothstep(-px, px, length(p - cap_l) - r_half * 0.72);
        out = over(out, premul(arc_col, dot_m * 0.55));
    }

    return out;
}
"#;

fn neu_dome_spec() -> &'static ShaderSpec {
    static SPEC: OnceLock<ShaderSpec> = OnceLock::new();
    SPEC.get_or_init(|| ShaderSpec::new(NEU_DOME_WGSL))
}

/// GPU SDF sculpted neumorphic circular clock face (`neu_clock_button`) with raised translucent
/// outer bezel, recessed dial well, 12/3/6/9 ticks, crisp clock hands, and armed indicator glow.
/// Uniforms:
/// - `param 0`: `1.0` if reminder armed, `0.0` otherwise
/// - `param 1`: `1.0` if popup open, `0.0` otherwise
/// - `param 2..=4`: accent RGB
/// - `param 5..=8`: `neu_surface_fill(t)` RGBA
/// - `param 9`: `1.0` dark, `0.0` light
const NEU_CLOCK_WGSL: &str = r#"
fn over(dst: vec4<f32>, src: vec4<f32>) -> vec4<f32> {
    return src + dst * (1.0 - src.a);
}

fn premul(rgb: vec3<f32>, a: f32) -> vec4<f32> {
    let ca = clamp(a, 0.0, 1.0);
    return vec4<f32>(rgb * ca, ca);
}

fn sd_seg(p: vec2<f32>, a: vec2<f32>, b: vec2<f32>) -> f32 {
    let pa = p - a;
    let ba = b - a;
    let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
    return length(pa - ba * h);
}

@fragment
fn fs_main(in: RuneShaderIn) -> @location(0) vec4<f32> {
    let armed = rune_param(0u) > 0.5;
    let is_open = rune_param(1u) > 0.5;
    let acc = vec3<f32>(rune_param(2u), rune_param(3u), rune_param(4u));
    let surf_rgb = vec3<f32>(rune_param(5u), rune_param(6u), rune_param(7u));
    let surf_a = clamp(rune_param(8u), 0.0, 1.0);
    let is_dark = rune_param(9u) > 0.5;

    let size = max(u_rune.size, vec2<f32>(2.0));
    let dim = min(size.x, size.y);
    let px = 1.0 / max(dim, 1.0);
    let p = (in.uv - vec2<f32>(0.5)) * (size / dim);
    let r = length(p);
    let light_dir = normalize(vec2<f32>(-0.7, -0.7));
    let r_outer = 0.455;
    let r_well = 0.345;

    var out = vec4<f32>(0.0);

    // 1. Outer raised neumorphic glass disc
    let outer_m = 1.0 - smoothstep(r_outer - px, r_outer + px, r);
    if (outer_m > 0.001) {
        let grad = dot(p / max(r_outer, 0.001), light_dir);
        out = over(out, premul(surf_rgb, (surf_a + select(0.0, 0.08, is_open)) * outer_m));
        out = over(out, premul(vec3<f32>(1.0), clamp(grad, 0.0, 1.0) * select(0.18, 0.07, is_dark) * outer_m));
        out = over(out, premul(vec3<f32>(0.0), clamp(-grad, 0.0, 1.0) * select(0.07, 0.18, is_dark) * outer_m));
        let rim_d = (r - (r_outer - px * 0.9)) / (px * 1.7);
        let rim = exp(-(rim_d * rim_d)) * outer_m;
        let rim_col = select(vec3<f32>(1.0), acc, armed || is_open);
        out = over(out, premul(rim_col, rim * select(select(0.75, 0.28, is_dark), 0.72, armed || is_open)));
    }

    // 2. Concave recessed inner dial well
    let well_m = 1.0 - smoothstep(r_well - px, r_well + px, r);
    if (well_m > 0.001) {
        let grad = dot(p / max(r_well, 0.001), light_dir);
        let well_rgb = select(vec3<f32>(0.62, 0.67, 0.75), vec3<f32>(0.0), is_dark);
        out = over(out, premul(well_rgb, select(0.14, 0.28, is_dark) * well_m));
        let well_d = (r - (r_well - px * 0.8)) / (px * 1.5);
        let well_rim = exp(-(well_d * well_d)) * well_m;
        out = over(out, premul(vec3<f32>(0.0), clamp(grad, 0.0, 1.0) * well_rim * select(0.18, 0.38, is_dark)));
        out = over(out, premul(vec3<f32>(1.0), clamp(-grad, 0.0, 1.0) * well_rim * select(0.45, 0.16, is_dark)));
    }

    // 3. Cardinal 12/3/6/9 dial pips
    let tick_col = select(vec3<f32>(0.25, 0.30, 0.38), vec3<f32>(0.80, 0.85, 0.92), is_dark);
    let r_tick = 0.265;
    let d_ticks = min(
        min(length(p - vec2<f32>(0.0, -r_tick)), length(p - vec2<f32>(0.0, r_tick))),
        min(length(p - vec2<f32>(r_tick, 0.0)), length(p - vec2<f32>(-r_tick, 0.0)))
    ) - px * 0.95;
    let tick_m = 1.0 - smoothstep(-px * 0.8, px * 0.8, d_ticks);
    out = over(out, premul(tick_col, tick_m * 0.55));

    // 4. Crisp clock hands (12 o'clock minute hand + 4 o'clock hour hand; gentle glow when armed)
    let hand_col = select(select(vec3<f32>(0.18, 0.22, 0.30), vec3<f32>(0.90, 0.93, 0.98), is_dark), acc, armed);
    let d_min = sd_seg(p, vec2<f32>(0.0, 0.0), vec2<f32>(0.0, -0.215)) - px * 1.05;
    let d_hr = sd_seg(p, vec2<f32>(0.0, 0.0), vec2<f32>(0.145, 0.085)) - px * 1.15;
    let d_hub = length(p) - px * 1.65;
    let hand_m = 1.0 - smoothstep(-px * 0.8, px * 0.8, min(min(d_min, d_hr), d_hub));
    out = over(out, premul(hand_col, hand_m * 0.95));

    // 5. Armed top-right indicator dot
    if (armed) {
        let dot_m = 1.0 - smoothstep(-px * 0.8, px * 0.8, length(p - vec2<f32>(0.27, -0.27)) - px * 2.1);
        out = over(out, premul(acc, dot_m));
    }

    return out;
}
"#;

fn neu_clock_spec() -> &'static ShaderSpec {
    static SPEC: OnceLock<ShaderSpec> = OnceLock::new();
    SPEC.get_or_init(|| ShaderSpec::new(NEU_CLOCK_WGSL))
}

/// 60 FPS GPU WGSL horizontal thin liquid water-tube progress meter (`water_tube_bar`)
/// for the integrated Roadmap strip inside the top edge of the chat composer.
/// Uniforms:
/// - `param 0`: progress ratio `0.0..=1.0`
/// - `param 1..=3`: liquid water RGB
/// - `param 4`: `1.0` dark, `0.0` light
/// - `param 5`: segment count (milestone tick dividers, e.g. 4.0)
const WATER_TUBE_WGSL: &str = r#"
fn over(dst: vec4<f32>, src: vec4<f32>) -> vec4<f32> {
    return src + dst * (1.0 - src.a);
}

fn premul(rgb: vec3<f32>, a: f32) -> vec4<f32> {
    let ca = clamp(a, 0.0, 1.0);
    return vec4<f32>(rgb * ca, ca);
}

@fragment
fn fs_main(in: RuneShaderIn) -> @location(0) vec4<f32> {
    let pct = clamp(rune_param(0u), 0.0, 1.0);
    let col = vec3<f32>(rune_param(1u), rune_param(2u), rune_param(3u));
    let is_dark = rune_param(4u) > 0.5;
    let segs = max(rune_param(5u), 1.0);

    let uv = in.uv;
    let t = u_rune.time;

    // Translucent recessed glass tube channel
    let tube_rgb = select(vec3<f32>(0.55, 0.62, 0.72), vec3<f32>(1.0), is_dark);
    var out = premul(tube_rgb, select(0.14, 0.07, is_dark));

    // Gentle liquid fill from left -> pct (show tiny leading meniscus even at 0% so tube reads alive)
    let fill_x = max(pct, 0.025);
    let wave = sin(uv.y * 12.0 + t * 3.0) * 0.004;
    let edge = fill_x + wave;
    let water_m = 1.0 - smoothstep(edge - 0.012, edge + 0.008, uv.x);
    if (water_m > 0.001) {
        let shimmer = 0.5 + 0.5 * sin(uv.x * 24.0 - t * 2.6);
        let top_v = clamp(1.0 - uv.y * 1.45, 0.0, 1.0);
        let top_sheen = top_v * top_v;
        let base_rgb = mix(col * select(0.88, 0.78, is_dark), mix(col, vec3<f32>(1.0), 0.28), shimmer * 0.45 + top_sheen * 0.45);
        let fill_a = select(0.82, 0.88, is_dark) * select(0.55, 1.0, pct > 0.005);
        out = over(out, premul(base_rgb, fill_a * water_m));

        // Bright meniscus highlight at the water front
        let men_d = (uv.x - edge) / 0.016;
        let meniscus = exp(-(men_d * men_d)) * water_m;
        out = over(out, premul(mix(col, vec3<f32>(1.0), 0.75), meniscus * 0.72));
    }

    // Subtle glass top highlight reflection across entire tube
    let ghi_d = (uv.y - 0.18) / 0.18;
    let glass_hi = exp(-(ghi_d * ghi_d));
    out = over(out, premul(vec3<f32>(1.0), glass_hi * select(0.35, 0.16, is_dark)));

    // Crisp milestone segment tick marks along the tube
    if (segs > 1.5 && segs <= 16.0) {
        let pos = uv.x * segs;
        let dist_tick = abs(fract(pos + 0.5) - 0.5) / segs;
        let not_edge = step(0.03, uv.x) * step(uv.x, 0.97);
        let tick_m = (1.0 - smoothstep(0.0012, 0.0032, dist_tick)) * not_edge;
        let tick_rgb = select(vec3<f32>(0.15, 0.18, 0.24), vec3<f32>(0.0), is_dark);
        out = over(out, premul(tick_rgb, tick_m * select(0.28, 0.48, is_dark)));
    }

    return out;
}
"#;

fn water_tube_spec() -> &'static ShaderSpec {
    static SPEC: OnceLock<ShaderSpec> = OnceLock::new();
    SPEC.get_or_init(|| ShaderSpec::new(WATER_TUBE_WGSL))
}

fn cache_temp_rgb(warmth: f32) -> (f32, f32, f32) {
    let w = warmth.clamp(0.0, 1.0);
    // Cold Sky-Blue (#38BDF8) -> Cooling Amber (#F59E0B) -> Hot Coral-Red (#F87171)
    let cold = (56.0 / 255.0, 189.0 / 255.0, 248.0 / 255.0);
    let mid = (245.0 / 255.0, 158.0 / 255.0, 11.0 / 255.0);
    let hot = (248.0 / 255.0, 113.0 / 255.0, 113.0 / 255.0);
    if w <= 0.5 {
        let u = w * 2.0;
        (
            cold.0 + (mid.0 - cold.0) * u,
            cold.1 + (mid.1 - cold.1) * u,
            cold.2 + (mid.2 - cold.2) * u,
        )
    } else {
        let u = (w - 0.5) * 2.0;
        (
            mid.0 + (hot.0 - mid.0) * u,
            mid.1 + (hot.1 - mid.1) * u,
            mid.2 + (hot.2 - mid.2) * u,
        )
    }
}

/// Global Watchman ghost-dotted status/tag badge (used everywhere for tags, modes, counts,
/// and statuses): transparent interior (NO full colored fill box), colored dotted outer border,
/// generous optically centered inner padding, and crisp non-pill corners (no `continuous_corners`).
pub fn badge(t: &WatchmanTheme, label: impl Into<String>, color: Color) -> El {
    row()
        .shrink_by(0.0)
        .px(9.0)
        .pt(5.0)
        .pb(3.0)
        .center()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(Color::TRANSPARENT)
        .border(t.hair, color.alpha(0.62))
        .border_dash(1.8, 2.5)
        .child(text(label.into()).font(typo::badge()).color(color))
}

/// Small circular status dot with optional hover tooltip.
pub fn status_dot(color: Color, size: f32, tooltip: Option<&str>) -> El {
    let mut dot = el().size(size, size).radius(size * 0.5).fill(color);
    if let Some(tip) = tooltip {
        dot = dot.help(tip.to_string());
    }
    dot
}

/// Exact 1:1 `.loader-1` from `C:\Users\ravik\Downloads\neumorphic-design-elements\src\style.scss`:
/// 3 sculpted circular dots in the EXACT UI background surface color (`neu_surface_fill(t)` —
/// ZERO orange or accent fill!), smoothly cycling on a 1.2s wave (`-0.6s`, `-0.3s`, `0s`) between
/// convex `raised-shadow` (popped out) and concave `inset-shadow` (pressed in).
pub fn neu_thinking_dots_inline(t: &WatchmanTheme, phase_secs: f64, _color: Color, dot_size: f32) -> El {
    let sz = dot_size.clamp(7.0, 12.0);
    let r = sz * 0.5;
    let gap = (sz * 0.65).clamp(5.0, 8.0);
    let base_fill = neu_surface_fill(t);
    let (dark_base, light_base) = (Color::BLACK, Color::WHITE);
    let dark_a = if t.dark { 0.62 } else { 0.22 };
    let light_a = if t.dark { 0.20 } else { 0.92 };

    let mut dots = row().center_y().gap(gap).h(sz + 4.0);
    for i in 0..3 {
        // Exact 1.2s period with staggered delays: -0.6s, -0.3s, 0.0s (loader-1 keyframes)
        let delay = match i {
            0 => 0.6,
            1 => 0.3,
            _ => 0.0,
        };
        let cycle = ((phase_secs + delay) / 1.2) * std::f64::consts::TAU;
        // 1.0 = fully raised (0% / 100%), 0.0 = fully inset (50%)
        let raised = (cycle.cos() * 0.5 + 0.5) as f32;
        let pressed = 1.0 - raised;

        let light_scale: f32 = if t.dark { 1.0 } else { 3.5 };
        let dark_scale: f32 = if t.dark { 1.0 } else { 0.45 };
        let top_rim = if raised >= 0.5 {
            light_base.alpha(((0.06 + raised * 0.16) * light_scale).min(1.0))
        } else {
            dark_base.alpha(((0.12 + pressed * 0.34) * dark_scale).min(1.0))
        };
        let bot_rim = if raised >= 0.5 {
            dark_base.alpha(((0.16 + raised * 0.26) * dark_scale).min(1.0))
        } else {
            light_base.alpha(((0.06 + pressed * 0.16) * light_scale).min(1.0))
        };

        let mut dot = el()
            .size(sz, sz)
            .radius(r)
            .fill(base_fill)
            .border_gradient(t.hair, top_rim, bot_rim);

        if raised > 0.15 {
            // Convex raised-shadow (outer drop + inner top-left pillow highlight)
            dot = dot
                .shadow_outside()
                .box_shadow(Shadow {
                    x: 2.2 * raised,
                    y: 2.2 * raised,
                    blur: 4.5,
                    spread: 0.0,
                    color: dark_base.alpha(dark_a * raised),
                    inset: false,
                })
                .box_shadow(Shadow {
                    x: -1.8 * raised,
                    y: -1.8 * raised,
                    blur: 4.0,
                    spread: 0.0,
                    color: light_base.alpha(light_a * raised),
                    inset: false,
                })
                .box_shadow(Shadow {
                    x: 1.4 * raised,
                    y: 1.4 * raised,
                    blur: 3.0,
                    spread: 0.0,
                    color: light_base.alpha(light_a * 0.85 * raised),
                    inset: true,
                });
        }
        if pressed > 0.15 {
            // Concave inset-shadow (carved into surface)
            dot = dot
                .box_shadow(Shadow {
                    x: 2.0 * pressed,
                    y: 2.0 * pressed,
                    blur: 4.2,
                    spread: 0.0,
                    color: dark_base.alpha(dark_a * pressed),
                    inset: true,
                })
                .box_shadow(Shadow {
                    x: -1.6 * pressed,
                    y: -1.6 * pressed,
                    blur: 3.6,
                    spread: 0.0,
                    color: light_base.alpha(light_a * pressed),
                    inset: true,
                });
        }
        dots = dots.child(dot);
    }
    dots
}

/// Exact `.loader-1` neumorphic 3-dot loader (10px surface-colored sculpted dots, no colored fill,
/// no outer box — rising directly from the UI surface).
pub fn neu_thinking_dots(t: &WatchmanTheme, phase_secs: f64, color: Color) -> El {
    neu_thinking_dots_inline(t, phase_secs, color, 10.0)
}

/// Unified glass-neumorphic AI Thinking / Live Activity Card used across Chat, Session,
/// Proxy Chat, and Whiteboard whenever an AI agent is actively working.
#[allow(clippy::too_many_arguments)]
pub fn ai_thinking_card(
    t: &WatchmanTheme,
    key: impl Into<String>,
    provider_icon: &'static rune::Icon,
    agent_label: impl Into<String>,
    status_line: impl Into<String>,
    detail_line: Option<String>,
    elapsed_label: Option<String>,
    phase_secs: f64,
) -> El {
    let icon_tile = neu_raised(
        el().size(26.0, 26.0)
            .center()
            .child(glass_icon(t, provider_icon, 14.0, t.content)),
        t,
        7.0,
    );

    let top_row = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(
            row()
                .center_y()
                .gap(10.0)
                .child(
                    text(agent_label.into())
                        .font(typo::label())
                        .color(t.content),
                )
                .child(neu_thinking_dots(t, phase_secs, t.content)),
        )
        .children(elapsed_label.map(|elap| {
            text(elap)
                .font(typo::small())
                .color(t.content_faint)
        }));

    let mut info = col()
        .grow(1.0)
        .min_w(0.0)
        .gap(4.0)
        .child(top_row)
        .child(
            text(status_line.into())
                .font(typo::small())
                .color(t.content_secondary)
                .wrap(),
        );

    if let Some(detail) = detail_line
        && !detail.trim().is_empty()
    {
        info = info.child(
            text(detail)
                .font(typo::badge())
                .color(t.content_faint)
                .wrap(),
        );
    }

    neu_outset(
        row()
            .key(key.into())
            .w_full()
            .px(14.0)
            .py(11.0)
            .gap(11.0)
            .center_y()
            .child(icon_tile)
            .child(info),
        t,
        12.0,
    )
}

/// Format large line counts cleanly (`295931` -> `"296k"`, `1012` -> `"1.0k"`) so narrow
/// sidebar tabs never clip while exact totals remain in tooltips.
pub fn compact_diff_count(n: u32) -> String {
    if n >= 1_000_000 {
        format!("{:.1}m", n as f64 / 1_000_000.0)
    } else if n >= 10_000 {
        format!("{}k", (n + 500) / 1_000)
    } else if n >= 1_000 {
        format!("{:.1}k", n as f64 / 1_000.0)
    } else {
        n.to_string()
    }
}

/// Compact `+add -del` diff stat indicator (sage additions, danger deletions).
pub fn diff_stat(t: &WatchmanTheme, additions: u32, deletions: u32) -> El {
    let mut r = row().center_y().gap(3.0).min_w(0.0).shrink();
    if additions > 0 {
        r = r.child(
            text(format!("+{}", compact_diff_count(additions)))
                .font(typo::badge())
                .color(t.sage),
        );
    }
    if deletions > 0 {
        r = r.child(
            text(format!("-{}", compact_diff_count(deletions)))
                .font(typo::badge())
                .color(t.danger),
        );
    }
    r
}

/// Liquid-water Prompt Cache cold/hot window gauge (`warmth` in `0.0..=1.0`, matching the
/// 60 FPS GPU WGSL liquid-water style of the footer power monitor: Cold Blue -> Cooling Amber -> Hot Red).
pub fn cache_meter<S: 'static>(
    t: &WatchmanTheme,
    key: impl Into<String>,
    warmth: f32,
    open: bool,
    tooltip: impl Into<String>,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    let w = warmth.clamp(0.0, 1.0);
    let level = 0.24 + w * 0.66;
    let (r, g, b) = cache_temp_rgb(w);
    let tint = srgb((r * 255.0) as u8, (g * 255.0) as u8, (b * 255.0) as u8);
    let shader = ElementShader::new(cache_water_spec())
        .with_clock()
        .uniform_f32(level)
        .uniform_f32(r)
        .uniform_f32(g)
        .uniform_f32(b)
        .uniform_f32(if t.dark { 1.0 } else { 0.0 })
        .uniform_f32(if open { 1.0 } else { 0.0 });
    let tip = tooltip.into();

    let vessel = el()
        .key(key.into())
        .role("button")
        .label("Prompt cache status")
        .help(tip)
        .size(20.0, 20.0)
        .center()
        .radius(6.0)
        .clip_rounded(6.0)
        .shader(shader)
        .border(1.0, tint.alpha(if open { 0.72 } else { 0.42 }))
        .hover(tint.alpha(0.16))
        .on_press(on_press);
    neu_outset(vessel, t, 6.0)
}

/// Liquid-water Context Window / Compact vessel gauge (60 FPS GPU WGSL animated water fill
/// matching the Prompt Cache water vessel: Aqua/Emerald -> Sky-Blue -> Amber -> Coral-Red).
pub fn context_meter<S: 'static>(
    t: &WatchmanTheme,
    key: impl Into<String>,
    percent: u8,
    tooltip: impl Into<String>,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    let pct = percent.min(100);
    let ratio = (pct as f32) / 100.0;
    let level = 0.22 + ratio * 0.70;
    let (r, g, b) = if pct >= 90 {
        (248.0 / 255.0, 113.0 / 255.0, 113.0 / 255.0)
    } else if pct >= 75 {
        (245.0 / 255.0, 158.0 / 255.0, 11.0 / 255.0)
    } else if pct >= 45 {
        (56.0 / 255.0, 189.0 / 255.0, 248.0 / 255.0)
    } else {
        (45.0 / 255.0, 212.0 / 255.0, 191.0 / 255.0)
    };
    let tint = srgb((r * 255.0) as u8, (g * 255.0) as u8, (b * 255.0) as u8);
    let shader = ElementShader::new(cache_water_spec())
        .with_clock()
        .uniform_f32(level)
        .uniform_f32(r)
        .uniform_f32(g)
        .uniform_f32(b)
        .uniform_f32(if t.dark { 1.0 } else { 0.0 })
        .uniform_f32(0.0);

    let vessel = el()
        .key(key.into())
        .role("button")
        .label(format!("Context window {pct}% used"))
        .help(tooltip.into())
        .size(20.0, 20.0)
        .center()
        .radius(6.0)
        .clip_rounded(6.0)
        .shader(shader)
        .border(1.0, tint.alpha(0.45))
        .hover(tint.alpha(0.16))
        .on_press(on_press);
    neu_outset(vessel, t, 6.0)
}

/// 180-degree translucent-glass dome meter for Hot Cache (5m / 1h TTL) & Context usage popups.
pub fn neu_dome_meter(
    t: &WatchmanTheme,
    ratio: f32,
    color: Color,
    value_text: impl Into<String>,
    label: impl Into<String>,
    width: f32,
) -> El {
    let r = ratio.clamp(0.0, 1.0);
    let surf = neu_surface_fill(t);
    let h = (width * 0.58).round();
    let shader = ElementShader::new(neu_dome_spec())
        .uniform_f32(r)
        .uniform_f32(color.r)
        .uniform_f32(color.g)
        .uniform_f32(color.b)
        .uniform_f32(surf.r)
        .uniform_f32(surf.g)
        .uniform_f32(surf.b)
        .uniform_f32(surf.a)
        .uniform_f32(if t.dark { 1.0 } else { 0.0 });

    col()
        .items_center()
        .gap(2.0)
        .child(
            el().size(width, h)
                .child(el().absolute(0.0, 0.0).size(width, h).shader(shader))
                .child(
                    col()
                        .w_full()
                        .h_full()
                        .items_center()
                        .justify_end()
                        .pb(4.0)
                        .child(
                            text(value_text.into())
                                .font(typo::label())
                                .color(t.content),
                        ),
                ),
        )
        .child(
            text(label.into())
                .font(typo::badge())
                .color(t.content_muted),
        )
}

/// Sculpted 22×22 neumorphic circular clock face button for Session Reminders.
pub fn neu_clock_button<S: 'static>(
    t: &WatchmanTheme,
    key: impl Into<String>,
    armed: bool,
    open: bool,
    tooltip: impl Into<String>,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    let surf = neu_surface_fill(t);
    let acc = if armed { t.sage } else { t.accent };
    let shader = ElementShader::new(neu_clock_spec())
        .uniform_f32(if armed { 1.0 } else { 0.0 })
        .uniform_f32(if open { 1.0 } else { 0.0 })
        .uniform_f32(acc.r)
        .uniform_f32(acc.g)
        .uniform_f32(acc.b)
        .uniform_f32(surf.r)
        .uniform_f32(surf.g)
        .uniform_f32(surf.b)
        .uniform_f32(surf.a)
        .uniform_f32(if t.dark { 1.0 } else { 0.0 });

    el().key(key.into())
        .role("button")
        .label("Session reminder")
        .help(tooltip.into())
        .size(22.0, 22.0)
        .center()
        .shader(shader)
        .on_press(on_press)
}

/// Horizontal thin liquid water-tube progress meter (integrated inside the top of the
/// session composer for Roadmap progress and inside the Context popup).
pub fn water_tube_bar(
    t: &WatchmanTheme,
    ratio: f32,
    color: Color,
    segments: usize,
    height: f32,
) -> El {
    let r = ratio.clamp(0.0, 1.0);
    let h = height.clamp(4.0, 10.0);
    let rad = (h * 0.5).min(4.0);
    let shader = ElementShader::new(water_tube_spec())
        .with_clock()
        .uniform_f32(r)
        .uniform_f32(color.r)
        .uniform_f32(color.g)
        .uniform_f32(color.b)
        .uniform_f32(if t.dark { 1.0 } else { 0.0 })
        .uniform_f32(segments.max(1) as f32);

    el().w_full()
        .h(h)
        .radius(rad)
        .clip_rounded(rad)
        .border(t.hair, t.stroke)
        .shader(shader)
}

/// Large concentric neumorphic circular ring dial (`size × size`) with centered percentage + caption
/// for popovers (matches the 3-layer raised-outer / recessed-track / raised-center dial).
pub fn context_ring_dial(t: &WatchmanTheme, percent: u8, caption: &str, size: f32) -> El {
    let pct = percent.min(100);
    let ratio = (pct as f32) / 100.0;
    let ring_color = if pct >= 80 {
        srgb(248, 113, 113)
    } else if pct >= 45 {
        srgb(56, 189, 248)
    } else {
        srgb(74, 222, 128)
    };
    let surf = neu_surface_fill(t);
    let shader = ElementShader::new(neu_ring_spec())
        .uniform_f32(ratio)
        .uniform_f32(ring_color.r)
        .uniform_f32(ring_color.g)
        .uniform_f32(ring_color.b)
        .uniform_f32(surf.r)
        .uniform_f32(surf.g)
        .uniform_f32(surf.b)
        .uniform_f32(surf.a)
        .uniform_f32(if t.dark { 1.0 } else { 0.0 });

    el().size(size, size)
        .center()
        .shader(shader)
        .child(
            col()
                .items_center()
                .gap(1.0)
                .child(
                    text(format!("{pct}%"))
                        .font(typo::label())
                        .color(t.content),
                )
                .child(
                    text(caption.to_string())
                        .font(typo::badge())
                        .color(t.content_muted),
                ),
        )
}

/// Canonical privacy-masked email/secret text (`PrivateEmail.tsx` / `PrivateText.tsx`).
pub fn mask_email(raw: &str, masked: bool) -> String {
    if !masked {
        return raw.to_string();
    }
    match raw.split_once('@') {
        Some((local, domain)) => {
            let prefix: String = local.chars().take(2).collect();
            format!("{prefix}•••@{domain}")
        }
        None => "••••••".to_string(),
    }
}

/// Single rounded-corner tab button (used for sidebar tabs, settings tabs, inbox tabs):
/// - Active/selected: pressed INWARD into the glass (`with_glass_pressed_edge`)
/// - Inactive: subtle ghost with faint dotted edge (`with_glass_ghost_dotted`)
pub fn tab_item<S: 'static>(
    t: &WatchmanTheme,
    key: impl Into<String>,
    label: impl Into<String>,
    active: bool,
    tooltip: Option<&str>,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    let label_str = label.into();
    let base = el()
        .key(key.into())
        .role("tab")
        .label(label_str.clone())
        .checked(active)
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .clip_x()
        .h(25.0)
        .px(6.0)
        .center()
        .hover(t.selection_subtle)
        .on_press(on_press)
        .child(
            text(label_str)
                .font(typo::small())
                .color(if active { t.content } else { t.content_muted })
                .min_w(0.0)
                .shrink()
                .truncate(),
        );
    let mut tab = if active {
        with_glass_pressed_edge(base, t, dim::RADIUS_CHIP)
    } else {
        with_glass_ghost_dotted(base, t, dim::RADIUS_CHIP)
    };
    if let Some(tip) = tooltip {
        tab = tab.help(tip.to_string());
    }
    tab
}

/// Exact Watchman `WatchmanEmptyStage`: centered turbine brand mark + title + hint + optional CTA.
/// Used cleanly whenever live data is empty — NEVER replaced with mock data!
pub fn empty_stage(
    t: &WatchmanTheme,
    key: impl Into<String>,
    title: impl Into<String>,
    hint: impl Into<String>,
    action: Option<El>,
) -> El {
    let mut stage = col()
        .key(key.into())
        .grow(1.0)
        .min_h(0.0)
        .w_full()
        .center()
        .gap(10.0)
        .padding(24.0)
        .child(glass_icon(t, &ic::INCORD_MARK, 36.0, t.logo.alpha(0.92)))
        .child(
            text(title.into())
                .font(typo::page_title())
                .color(t.content),
        )
        .child(
            text(hint.into())
                .font(typo::body())
                .color(t.content_muted),
        );
    if let Some(cta) = action {
        stage = stage.child(el().pt(4.0).child(cta));
    }
    stage
}
