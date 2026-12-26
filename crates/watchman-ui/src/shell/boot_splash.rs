//! Exact 1:1 GPU-rendered Watchman Startup Loader (`index.html` `#boot-splash` + `engineGate.ts`):
//! - 300×300 px 60-bar radial progress ring rendered via pure GPU WGSL shader (`BOOT_RING_WGSL`):
//!   - Inactive bar: 4×36 px rounded cap, `#9c9c9c` -> `rgba(127,127,127,0.15)`
//!   - Active bar: 6×54 px rounded cap, `#ff6b4a` -> `#4a150a`
//!   - 100% Green wave bar: 6×54 px rounded cap, `#22c55e` -> `#064e3b` + soft emerald glow
//! - Bold `56px` percentage centered inside the ring (`#ffffff` dark / `#1a1a1a` light)
//! - Single monospace terminal line underneath: coral-orange `› ` + step text + blinking `_`
//! - Contextual action buttons: `Restart installation`, `Open without <model>`, `Open anyway`

#![forbid(unsafe_code)]

use std::sync::OnceLock;

use rune::{El, ElementShader, Family, ShaderSpec, TextStyle, col, el, row, text};
use watchman_icons as ic;
use watchman_kit::glass_icon;
use watchman_theme::{WatchmanTheme, srgb, typo};

use crate::state::{BootPhase, WatchmanState};

/// 60 FPS GPU WGSL shader rendering the exact 60-line Watchman boot progress ring (`index.html`).
/// Uniforms:
/// - `param 0`: progress ratio `0.0..=1.0` (`shown_percent / 100.0`)
/// - `param 1`: green wave elapsed seconds (`< 0.0` before wave, `0.0..=1.5` during `GreenWave`/`FadeOut`)
/// - `param 2`: overall opacity `0.0..=1.0`
/// - `param 3`: `1.0` if dark mode, `0.0` if light mode
/// - `param 4`: leading bar pop-out animation cursor (`0.0..=72.0`)
const BOOT_RING_WGSL: &str = r#"
const PI: f32 = 3.14159265;
const TAU: f32 = 6.28318530;
const BARS: f32 = 60.0;
const WAVE_STEP_S: f32 = 0.010;
const BAR_TRANSITION_S: f32 = 0.40;

fn over(dst: vec4<f32>, src: vec4<f32>) -> vec4<f32> {
    return src + dst * (1.0 - src.a);
}

fn premul(rgb: vec3<f32>, a: f32) -> vec4<f32> {
    let ca = clamp(a, 0.0, 1.0);
    return vec4<f32>(rgb * ca, ca);
}

// Smooth match for CSS `cubic-bezier(0.25, 1, 0.5, 1)` (quartic ease-out).
fn ease_out_quart(t: f32) -> f32 {
    let u = 1.0 - clamp(t, 0.0, 1.0);
    return 1.0 - u * u * u * u;
}

fn sd_capsule_y(p: vec2<f32>, half_w: f32, y0: f32, y1: f32) -> f32 {
    let yc = clamp(p.y, y0 + half_w, y1 - half_w);
    return length(vec2<f32>(p.x, p.y - yc)) - half_w;
}

@fragment
fn fs_main(in: RuneShaderIn) -> @location(0) vec4<f32> {
    let pct = clamp(rune_param(0u), 0.0, 1.0);
    let wave_s = rune_param(1u);
    let master_a = clamp(rune_param(2u), 0.0, 1.0);
    let is_dark = rune_param(3u) > 0.5;
    let lit_anim = rune_param(4u);

    let size = max(u_rune.size, vec2<f32>(2.0));
    let px = (in.uv - vec2<f32>(0.5)) * size;
    let r_px = length(px);
    // Quick radial cull outside the ring + glow envelope (r_inner=92, max r_outer=146, glow ~16px)
    if (r_px < 72.0 || r_px > 166.0) {
        return vec4<f32>(0.0);
    }

    // Rotate so bar 0 is at 12 o'clock (0 deg) and increases clockwise!
    var ang = atan2(px.x, -px.y);
    if (ang < 0.0) {
        ang = ang + TAU;
    }

    let step_ang = TAU / BARS;
    let center_idx = i32(floor((ang + step_ang * 0.5) / step_ang)) % 60;
    let lit_count = floor(pct * BARS);
    let r_inner = 92.0;

    // Evaluate 5 adjacent bars (-2..=+2) so green `box-shadow: 0 0 8px rgba(34, 197, 94, 0.3)`
    // blends smoothly across neighboring wedges with ZERO hard sector cuts!
    var glow_acc = 0.0;
    var bar_out = vec4<f32>(0.0);

    for (var off: i32 = -2; off <= 2; off = off + 1) {
        let idx_i = (center_idx + off + 60) % 60;
        let idx_f = f32(idx_i);
        let bar_ang = idx_f * step_ang;

        let ca = cos(bar_ang);
        let sa = sin(bar_ang);
        let radial = vec2<f32>(sa, -ca);
        let tangent = vec2<f32>(ca, sa);
        let local = vec2<f32>(dot(px, tangent), dot(px, radial));

        let bar_wave_start = idx_f * WAVE_STEP_S;
        let is_done = wave_s >= 0.0 && wave_s >= bar_wave_start;
        let is_active = !is_done && idx_f < lit_count;

        var grow = 0.0;
        if (is_done) {
            let retract_t = clamp((wave_s - bar_wave_start) / BAR_TRANSITION_S, 0.0, 1.0);
            grow = 1.0 - ease_out_quart(retract_t);
        } else if (is_active) {
            let pop_t = clamp((lit_anim - idx_f) / 12.0, 0.0, 1.0);
            grow = ease_out_quart(pop_t);
        }

        let half_w = mix(2.0, 3.0, grow);
        let bar_h = mix(36.0, 54.0, grow);
        let r_outer = r_inner + bar_h;

        let d = sd_capsule_y(local, half_w, r_inner, r_outer);

        // Exact CSS `box-shadow: 0 0 8px rgba(34, 197, 94, 0.3)` on done bars
        if (is_done && d < 14.0) {
            let g = exp(-pow(max(d, 0.0) / 3.8, 2.0)) * 0.22;
            glow_acc = max(glow_acc, g);
        }

        let mask = 1.0 - smoothstep(-0.6, 0.6, d);
        if (mask > 0.001) {
            let grad_t = clamp((r_outer - local.y) / max(bar_h, 1.0), 0.0, 1.0);
            if (is_done) {
                // #22c55e -> #064e3b
                let rgb = mix(vec3<f32>(0.133, 0.773, 0.369), vec3<f32>(0.024, 0.306, 0.231), grad_t);
                bar_out = over(bar_out, premul(rgb, mask * master_a));
            } else if (is_active) {
                // #ff6b4a -> #4a150a
                let rgb = mix(vec3<f32>(1.0, 0.420, 0.290), vec3<f32>(0.290, 0.082, 0.039), grad_t);
                bar_out = over(bar_out, premul(rgb, mask * master_a));
            } else {
                // #9c9c9c -> rgba(127,127,127,0.15)
                let top_rgb = select(vec3<f32>(0.52), vec3<f32>(0.612), is_dark);
                let bot_rgb = vec3<f32>(0.498);
                let rgb = mix(top_rgb, bot_rgb, grad_t);
                let a = mix(0.90, 0.15, grad_t) * mask * master_a;
                bar_out = over(bar_out, premul(rgb, a));
            }
        }
    }

    var out = premul(vec3<f32>(0.133, 0.773, 0.369), glow_acc * master_a);
    out = over(out, bar_out);
    return out;
}
"#;

fn boot_ring_spec() -> &'static ShaderSpec {
    static SPEC: OnceLock<ShaderSpec> = OnceLock::new();
    SPEC.get_or_init(|| ShaderSpec::new(BOOT_RING_WGSL))
}

pub fn overlay(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let b = &s.boot;
    let alpha = b.opacity.clamp(0.0, 1.0);
    let coral = srgb(0xff, 0x6b, 0x4a).alpha(alpha);
    let emerald = srgb(0x22, 0xc5, 0x5e).alpha(alpha);
    let backdrop_fill = t.window_bg.alpha((t.window_bg.a * alpha).clamp(0.0, 1.0));

    let win_bar = row()
        .key("boot-win-bar")
        .w_full()
        .h(36.0)
        .px(10.0)
        .center_y()
        .justify_end()
        .gap(4.0)
        .child(
            el().key("boot-win-min")
                .role("button")
                .label("Minimize")
                .size(28.0, 26.0)
                .radius(6.0)
                .center()
                .hover(t.content.alpha(0.08))
                .on_press(|_: &mut WatchmanState, tx: &mut rune::Tx| tx.minimize())
                .child(glass_icon(t, &ic::MINUS, 13.0, t.content_muted.alpha(alpha))),
        )
        .child(
            el().key("boot-win-close")
                .role("button")
                .label("Close")
                .size(28.0, 26.0)
                .radius(6.0)
                .center()
                .hover(t.danger.alpha(0.18))
                .on_press(|_: &mut WatchmanState, tx: &mut rune::Tx| tx.quit())
                .child(glass_icon(t, &ic::CLOSE, 13.0, t.content_muted.alpha(alpha))),
        );

    // Exact `index.html`: before any memory check runs (or if already 100% up on first check),
    // show the 112x112 spinning Watchman turbine logo (`spin 1.5s linear infinite`).
    let show_logo_only = b.phase == BootPhase::Logo
        || (b.phase == BootPhase::FadeOut && b.wave_elapsed < 0.0);
    if show_logo_only {
        let spin_rad = ((b.anim_secs / 1.5) * std::f64::consts::TAU) as f32;
        return col()
            .key("boot-splash")
            .w_full()
            .h_full()
            .fill(backdrop_fill)
            .child(win_bar)
            .child(
                col()
                    .grow(1.0)
                    .w_full()
                    .pb(36.0)
                    .center()
                    .child(
                        el().key("boot-logo-spin")
                            .size(112.0, 112.0)
                            .center()
                            .rotate(spin_rad)
                            .child(glass_icon(t, &ic::INCORD_MARK, 104.0, coral)),
                    ),
            );
    }

    let is_done = matches!(b.phase, BootPhase::GreenWave | BootPhase::FadeOut);
    let wave_s = match b.phase {
        BootPhase::GreenWave => b.wave_elapsed.max(0.0),
        BootPhase::FadeOut => b.wave_elapsed.max(1.2),
        _ => -1.0,
    };

    let pct_color = if t.dark {
        srgb(0xff, 0xff, 0xff).alpha(alpha)
    } else {
        srgb(0x1a, 0x1a, 0x1a).alpha(alpha)
    };
    let status_color = if is_done {
        emerald
    } else if t.dark {
        srgb(0x9a, 0x9a, 0xa5).alpha(alpha)
    } else {
        srgb(0x3a, 0x3a, 0x44).alpha(alpha)
    };

    let ring_shader = ElementShader::new(boot_ring_spec())
        .uniform_f32(b.shown_percent as f32 / 100.0)
        .uniform_f32(wave_s)
        .uniform_f32(alpha)
        .uniform_f32(if t.dark { 1.0 } else { 0.0 })
        .uniform_f32(b.lit_anim_pos);

    let ring_box = el()
        .key("boot-check")
        .size(300.0, 300.0)
        .child(
            // 340×340 shader canvas centered around the 300×300 ring so 8px green glow never clips!
            el().key("boot-ring")
                .absolute(-20.0, -20.0)
                .size(340.0, 340.0)
                .shader(ring_shader),
        )
        .child(
            col()
                .key("boot-ring-percent-wrap")
                .absolute(0.0, 0.0)
                .size(300.0, 300.0)
                .center()
                .child(
                    text(format!("{}%", b.shown_percent))
                        .font(
                            TextStyle::new(56.0, 700.0)
                                .family(Family::Named("Geist"))
                                .tracking(-2.0),
                        )
                        .color(pct_color),
                ),
        );

    let blink_on = ((b.anim_secs * 2.0) as u64).is_multiple_of(2);
    let cursor = if blink_on { "_" } else { " " };
    let status_line = row()
        .key("boot-splash-status")
        .w(560.0)
        .max_w(560.0)
        .px(20.0)
        .pt(4.0)
        .center()
        .child(text("› ").font(typo::mono()).color(coral))
        .child(
            text(format!("{}{cursor}", b.status_text))
                .font(typo::mono())
                .color(status_color)
                .wrap(),
        );

    let restart_btn = b.stopped.then(|| {
        el().key("boot-splash-restart")
            .role("button")
            .label("Restart installation")
            .px(16.0)
            .py(8.0)
            .radius(8.0)
            .fill(coral.alpha(0.12 * alpha))
            .border(1.0, coral.alpha(0.60 * alpha))
            .hover(coral.alpha(0.22 * alpha))
            .on_press(|st: &mut WatchmanState| st.boot_restart_installation())
            .child(
                row()
                    .center_y()
                    .gap(8.0)
                    .child(glass_icon(t, &ic::REFRESH, 14.0, coral))
                    .child(
                        text("Restart installation")
                            .font(typo::label())
                            .color(coral),
                    ),
            )
    });

    let skip_btn = b.skip_model.as_ref().map(|(id, name)| {
        let skip_id = id.clone();
        let label = format!("Open without {name}");
        el().key("boot-splash-skip")
            .role("button")
            .label(label.clone())
            .px(16.0)
            .py(8.0)
            .radius(8.0)
            .fill(t.content.alpha(0.03 * alpha))
            .border(1.0, t.content.alpha(0.35 * alpha))
            .hover(t.content.alpha(0.08 * alpha))
            .on_press(move |st: &mut WatchmanState| st.boot_skip_model(skip_id.clone()))
            .child(text(label).font(typo::label()).color(t.content.alpha(alpha)))
    });

    let open_anyway_btn = b.overdue.then(|| {
        el().key("boot-splash-open")
            .role("button")
            .label("Open anyway")
            .px(16.0)
            .py(8.0)
            .radius(8.0)
            .fill(t.content.alpha(0.03 * alpha))
            .border(1.0, t.content.alpha(0.35 * alpha))
            .hover(t.content.alpha(0.08 * alpha))
            .on_press(|st: &mut WatchmanState| st.boot_open_anyway())
            .child(
                text("Open anyway")
                    .font(typo::label())
                    .color(t.content.alpha(alpha)),
            )
    });

    col()
        .key("boot-splash")
        .w_full()
        .h_full()
        .fill(backdrop_fill)
        .child(win_bar)
        .child(
            col()
                .grow(1.0)
                .w_full()
                .pb(36.0)
                .center()
                .gap(16.0)
                .child(ring_box)
                .child(status_line)
                .children(restart_btn)
                .children(skip_btn)
                .children(open_anyway_btn),
        )
}
