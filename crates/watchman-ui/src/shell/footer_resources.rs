//! Footer System Monitor: ONE compact liquid water-filling Power icon button (`footer-resource-meter`)
//! whose water level & color transition smoothly from Water Blue (`<= 50%`) -> Warm Yellow (`51-80%`)
//! -> Urgent Red (`> 80%`) based on peak CPU / GPU / RAM load, opening a glass-neumorphic IMS-style
//! Instrument Gauge & Slider Popover (`SessionPopover::FooterResources`).

#![forbid(unsafe_code)]

use std::sync::OnceLock;

use rune::{Color, El, ElementShader, ShaderSpec, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::{SystemResources, format_bytes};
use watchman_icons as ic;
use watchman_kit::{badge, glass_divider, glass_icon, glass_popover, neu_inset};
use watchman_theme::{WatchmanTheme, srgb, typo};

use crate::state::{SessionPopover, WatchmanState};

/// 60 FPS GPU WGSL liquid water-level shader for the `22×22` Footer Power icon.
/// Uniforms:
/// - `param 0`: normalized fill level `0.0..=1.0` (water height from bottom)
/// - `param 1..=3`: primary liquid RGB (`Blue -> Yellow -> Red`)
/// - `param 4`: `1.0` if dark mode, `0.0` if light mode
/// - `param 5`: `1.0` if popover open/active
const WATER_POWER_WGSL: &str = r#"
fn over(dst: vec4<f32>, src: vec4<f32>) -> vec4<f32> {
    return src + dst * (1.0 - src.a);
}

fn premul(rgb: vec3<f32>, a: f32) -> vec4<f32> {
    let ca = clamp(a, 0.0, 1.0);
    return vec4<f32>(rgb * ca, ca);
}

@fragment
fn fs_main(in: RuneShaderIn) -> @location(0) vec4<f32> {
    let level = clamp(rune_param(0u), 0.14, 0.96);
    let col = vec3<f32>(rune_param(1u), rune_param(2u), rune_param(3u));
    let is_dark = rune_param(4u) > 0.5;
    let is_open = rune_param(5u) > 0.5;

    let uv = in.uv;
    let t = u_rune.time;

    // Gentle dual-harmonic water wave across the top liquid surface
    let amp = 0.045 + 0.025 * level;
    let wave1 = sin(uv.x * 7.2 + t * 2.5) * amp;
    let wave2 = cos(uv.x * 13.0 - t * 3.4) * (amp * 0.45);
    let surface_y = 1.0 - level + wave1 + wave2;

    // Soft glass vessel backing
    let bg_rgb = select(vec3<f32>(0.0, 0.0, 0.0), vec3<f32>(1.0, 1.0, 1.0), is_dark);
    let bg_a = select(0.06, 0.08, is_dark) + select(0.0, 0.06, is_open);
    var out = premul(bg_rgb, bg_a);

    // Distance below the wave surface (`> 0` is submerged water)
    let depth = uv.y - surface_y;
    let water_mask = smoothstep(-0.045, 0.045, depth);
    if (water_mask > 0.001) {
        let depth_t = clamp(depth / max(level, 0.15), 0.0, 1.0);
        // Lighter translucent crest near top, deeper rich liquid tint toward bottom
        let top_col = mix(col, vec3<f32>(1.0), 0.24);
        let deep_col = col * select(0.86, 0.72, is_dark);
        let water_rgb = mix(top_col, deep_col, depth_t);
        let water_a = mix(0.68, 0.88, depth_t) * water_mask;
        out = over(out, premul(water_rgb, water_a));

        // Crisp luminous meniscus highlight right along the moving water crest
        let crest = exp(-pow(depth / 0.055, 2.0)) * water_mask;
        out = over(out, premul(mix(col, vec3<f32>(1.0), 0.75), crest * 0.65));
    }

    // Subtle specular glass sheen from upper-left
    let sheen = pow(clamp(1.0 - length(uv - vec2<f32>(0.22, 0.18)) * 1.4, 0.0, 1.0), 2.0);
    out = over(out, premul(vec3<f32>(1.0), sheen * select(0.28, 0.16, is_dark)));

    return out;
}
"#;

/// GPU WGSL 270° IMS-style instrument gauge dial (`84×54`) with graduated ticks, liquid
/// Blue -> Yellow -> Red progress arc, and glowing indicator needle tip.
/// Uniforms:
/// - `param 0`: normalized value `0.0..=1.0`
/// - `param 1..=3`: condition RGB (`Blue -> Yellow -> Red`)
/// - `param 4`: `1.0` if dark mode
const IMS_GAUGE_WGSL: &str = r#"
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
    let col = vec3<f32>(rune_param(1u), rune_param(2u), rune_param(3u));
    let is_dark = rune_param(4u) > 0.5;

    let size = max(u_rune.size, vec2<f32>(2.0));
    let p = (in.uv - vec2<f32>(0.5, 0.62)) * size;
    let r = length(p);

    // Angle sweep from bottom-left (135° = 2.356 rad) clockwise 270° to bottom-right (405° / 45°)
    // In screen coords (+y down): left = PI, top = -PI/2, right = 0, bottom-left = 0.75*PI, bottom-right = 0.25*PI
    let raw_ang = atan2(p.y, p.x); // -PI..PI
    var sweep = raw_ang - 0.75 * PI;
    if (sweep < 0.0) {
        sweep = sweep + 2.0 * PI;
    }
    let total_sweep = 1.5 * PI; // 270 degrees
    let norm = sweep / total_sweep;

    let radius = min(size.x * 0.40, size.y * 0.56);
    let track_half = 3.2;

    var out = vec4<f32>(0.0);

    // 1. Track arc (0..=1 along the 270° sweep)
    let in_arc = smoothstep(-0.025, 0.01, norm) * (1.0 - smoothstep(0.99, 1.025, norm));
    let d_ring = abs(r - radius) - track_half;
    let track_mask = (1.0 - smoothstep(-0.75, 0.75, d_ring)) * in_arc;
    if (track_mask > 0.001) {
        let tr_rgb = select(vec3<f32>(0.0), vec3<f32>(1.0), is_dark);
        let tr_a = select(0.11, 0.13, is_dark) * track_mask;
        out = over(out, premul(tr_rgb, tr_a));

        // Filled active gauge arc (blue -> yellow -> red condition tint)
        let fill_edge = max(pct, 0.02);
        let fill_mask = (1.0 - smoothstep(fill_edge - 0.02, fill_edge + 0.015, norm)) * track_mask;
        if (fill_mask > 0.001) {
            let grad = mix(col * 0.80, mix(col, vec3<f32>(1.0), 0.25), clamp(norm / max(fill_edge, 0.05), 0.0, 1.0));
            out = over(out, premul(grad, 0.94 * fill_mask));
        }
    }

    // 2. Subtle precision instrument tick marks just inside the arc (11 ticks)
    let tick_ring = abs(r - (radius - 6.8)) - 1.4;
    let tick_r_mask = 1.0 - smoothstep(-0.5, 0.6, tick_ring);
    if (tick_r_mask > 0.001 && in_arc > 0.1) {
        let tick_pos = fract(norm * 10.0 + 0.04);
        let is_tick = 1.0 - smoothstep(0.06, 0.13, min(tick_pos, 1.0 - tick_pos));
        let tick_col = select(vec3<f32>(0.0), vec3<f32>(1.0), is_dark);
        out = over(out, premul(tick_col, is_tick * tick_r_mask * in_arc * 0.22));
    }

    // 3. Glowing indicator cap at the active needle tip
    let tip_ang = 0.75 * PI + max(pct, 0.02) * total_sweep;
    let tip_pos = vec2<f32>(cos(tip_ang), sin(tip_ang)) * radius;
    let d_tip = length(p - tip_pos);
    let glow = exp(-d_tip * d_tip / 26.0) * 0.55;
    out = over(out, premul(col, glow));
    let dot_m = 1.0 - smoothstep(2.6, 3.6, d_tip);
    out = over(out, premul(mix(col, vec3<f32>(1.0), 0.7), dot_m));

    return out;
}
"#;

fn water_power_spec() -> &'static ShaderSpec {
    static SPEC: OnceLock<ShaderSpec> = OnceLock::new();
    SPEC.get_or_init(|| ShaderSpec::new(WATER_POWER_WGSL))
}

fn ims_gauge_spec() -> &'static ShaderSpec {
    static SPEC: OnceLock<ShaderSpec> = OnceLock::new();
    SPEC.get_or_init(|| ShaderSpec::new(IMS_GAUGE_WGSL))
}

/// Liquid water-fill health color: **Blue** (`<= 50%`) -> **Yellow** (`51..=80%`) -> **Red** (`> 80%`).
pub fn water_condition_color(percent: u8, t: &WatchmanTheme) -> Color {
    let p = percent.min(100);
    if p <= 50 {
        if t.dark {
            srgb(56, 189, 248) // Cool liquid cyan-blue (#38bdf8)
        } else {
            srgb(14, 165, 233) // Crisp sky blue (#0ea5e9)
        }
    } else if p <= 80 {
        if t.dark {
            srgb(250, 204, 21) // Warm amber-yellow (#facc15)
        } else {
            srgb(217, 155, 16) // Deep warm yellow
        }
    } else if t.dark {
        srgb(248, 81, 73) // Urgent crimson red (#f85149)
    } else {
        srgb(220, 38, 38) // Deep red
    }
}

fn condition_label(percent: u8) -> &'static str {
    let p = percent.min(100);
    if p <= 50 {
        "Cool"
    } else if p <= 80 {
        "Warm"
    } else {
        "High"
    }
}

fn overall_status_label(peak: u8) -> &'static str {
    let p = peak.min(100);
    if p <= 50 {
        "Healthy"
    } else if p <= 80 {
        "Elevated"
    } else {
        "High Load"
    }
}

fn peak_load(res: &SystemResources) -> u8 {
    let cpu = res.cpu_percent.min(100);
    let gpu = res.gpu_percent.unwrap_or(0).min(100);
    let mem = res.memory_percent.unwrap_or(0).min(100);
    cpu.max(gpu).max(mem)
}

/// Single compact Footer Power icon with live liquid water-fill color (`Blue -> Yellow -> Red`)
/// that opens the IMS-style System Monitor gauge & slider popover.
pub fn popover_button(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let open = s.active_popover == Some(SessionPopover::FooterResources);
    let fallback = SystemResources::default();
    let res = s.resources.as_ref().unwrap_or(&fallback);
    let peak = peak_load(res);
    let water_col = water_condition_color(peak, t);
    let level = (peak as f32 / 100.0).clamp(0.16, 0.96);

    let tip = if s.resources.is_some() {
        format!("{} · Click for System Monitor", res.format_tooltip())
    } else {
        "System Monitor · Sampling CPU, GPU & RAM…".into()
    };

    let water_shader = ElementShader::new(water_power_spec())
        .with_clock()
        .uniform_f32(level)
        .uniform_f32(water_col.r)
        .uniform_f32(water_col.g)
        .uniform_f32(water_col.b)
        .uniform_f32(if t.dark { 1.0 } else { 0.0 })
        .uniform_f32(if open { 1.0 } else { 0.0 });

    let border_col = if open {
        water_col.alpha(0.75)
    } else {
        water_col.alpha(0.38)
    };
    let icon_col = if t.dark {
        Color::WHITE.alpha(0.95)
    } else if peak >= 45 {
        Color::WHITE.alpha(0.96)
    } else {
        t.content
    };

    let trigger = el()
        .key("footer-resource-meter")
        .role("button")
        .label("System Monitor")
        .help(tip)
        .size(22.0, 22.0)
        .shrink_by(0.0)
        .radius(5.0)
        .clip_rounded(5.0)
        .border(1.0, border_col)
        .center()
        .on_press(|st: &mut WatchmanState| st.toggle_popover(SessionPopover::FooterResources))
        .child(
            el().size(22.0, 22.0)
                .shader(water_shader)
                .pin(Some(0.0), Some(0.0), None, None),
        )
        .child(glass_icon(t, &ic::POWER, 13.0, icon_col));

    let pop_w = (watchman_theme::viewport_width() - 24.0).clamp(300.0, 368.0);
    let body = system_monitor_popover_body(s, res, peak, water_col, pop_w, t);

    glass_popover(
        "footer-resources-pop",
        t,
        kit,
        overlays,
        open,
        Placement::TopEnd,
        pop_w,
        trigger,
        body,
        |st: &mut WatchmanState| st.close_popovers(),
    )
}

fn system_monitor_popover_body(
    s: &WatchmanState,
    res: &SystemResources,
    peak: u8,
    peak_col: Color,
    pop_w: f32,
    t: &WatchmanTheme,
) -> El {
    let cpu = res.cpu_percent.min(100);
    let gpu = res.gpu_percent.map(|g| g.min(100));
    let mem = res.memory_percent.unwrap_or(0).min(100);
    let track_w = (pop_w - 24.0).max(200.0);

    // Header row: Power icon + System Monitor + overall condition badge + peak %
    let header = row()
        .w_full()
        .min_w(0.0)
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(
            row()
                .grow(1.0)
                .min_w(0.0)
                .center_y()
                .gap(7.0)
                .child(el().shrink_by(0.0).child(glass_icon(t, &ic::POWER, 14.0, peak_col)))
                .child(
                    text("System Monitor")
                        .font(typo::label())
                        .color(t.content)
                        .truncate(),
                ),
        )
        .child(
            row()
                .shrink_by(0.0)
                .center_y()
                .gap(6.0)
                .child(badge(t, overall_status_label(peak), peak_col))
                .child(
                    text(format!("{peak}%"))
                        .font(typo::label())
                        .color(peak_col),
                ),
        );

    // Row of IMS-style 270° instrument dials (label strictly in card footer, never over dial!)
    let mut dials = row().key("sys-meter-dials").w_full().gap(8.0);
    dials = dials.child(ims_dial_card("sys-gauge-cpu", "CPU", cpu, t));
    if let Some(g) = gpu {
        dials = dials.child(ims_dial_card("sys-gauge-gpu", "GPU", g, t));
    }
    dials = dials.child(ims_dial_card("sys-gauge-ram", "RAM", mem, t));

    // Detailed condition slider-meters (blue -> yellow -> red)
    let core_word = if res.cpu_cores == 1 { "core" } else { "cores" };
    let cpu_sub = if res.cpu_cores > 0 {
        format!("{} {core_word} · {}% headroom", res.cpu_cores, 100u8.saturating_sub(cpu))
    } else {
        format!("{}% headroom", 100u8.saturating_sub(cpu))
    };

    let mem_sub = match (res.free_memory_bytes, res.total_memory_bytes) {
        (Some(free), Some(total)) if total > 0 => {
            let used = total.saturating_sub(free);
            format!("{} / {} ({} free)", format_bytes(used), format_bytes(total), format_bytes(free))
        }
        _ => format!("{}% free", 100u8.saturating_sub(mem)),
    };

    let mut sliders = col().w_full().min_w(0.0).gap(10.0);
    sliders = sliders.child(condition_slider_row("sys-slider-cpu", "CPU Load", cpu, &cpu_sub, track_w, t));
    if let Some(g) = gpu {
        let gpu_sub = format!("{}% headroom", 100u8.saturating_sub(g));
        sliders = sliders.child(condition_slider_row("sys-slider-gpu", "GPU Compute", g, &gpu_sub, track_w, t));
    }
    sliders = sliders.child(condition_slider_row("sys-slider-ram", "Memory (RAM)", mem, &mem_sub, track_w, t));

    // Legend footer explaining the water-fill color thresholds
    let legend = row()
        .w_full()
        .min_w(0.0)
        .center_y()
        .justify_between()
        .gap(6.0)
        .flex_wrap()
        .child(
            row()
                .min_w(0.0)
                .center_y()
                .gap(10.0)
                .flex_wrap()
                .child(legend_dot(water_condition_color(25, t), "0–50% Cool", t))
                .child(legend_dot(water_condition_color(65, t), "51–80% Warm", t))
                .child(legend_dot(water_condition_color(92, t), "81%+ High", t)),
        )
        .children(s.resources.is_none().then(|| {
            text("Sampling…").font(typo::badge()).color(t.content_faint)
        }));

    col()
        .key("sys-meter-popover")
        .w_full()
        .min_w(0.0)
        .clip_x()
        .padding(12.0)
        .gap(10.0)
        .child(header)
        .child(glass_divider(t))
        .child(dials)
        .child(glass_divider(t))
        .child(sliders)
        .child(glass_divider(t))
        .child(legend)
}

fn ims_dial_card(key: &'static str, title: &'static str, percent: u8, t: &WatchmanTheme) -> El {
    let p = percent.min(100);
    let col_c = water_condition_color(p, t);
    let gauge_shader = ElementShader::new(ims_gauge_spec())
        .uniform_f32(p as f32 / 100.0)
        .uniform_f32(col_c.r)
        .uniform_f32(col_c.g)
        .uniform_f32(col_c.b)
        .uniform_f32(if t.dark { 1.0 } else { 0.0 });

    let inner = col()
        .w_full()
        .px(6.0)
        .py(7.0)
        .items_center()
        .gap(3.0)
        .child(
            el().size(76.0, 50.0)
                .center()
                .child(
                    el().size(76.0, 50.0)
                        .shader(gauge_shader)
                        .pin(Some(0.0), Some(0.0), None, None),
                )
                .child(
                    text(format!("{p}%"))
                        .font(typo::label())
                        .color(col_c),
                ),
        )
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .px(2.0)
                .child(text(title).font(typo::badge()).color(t.content_secondary))
                .child(text(condition_label(p)).font(typo::badge()).color(col_c)),
        );

    el().key(key)
        .grow(1.0)
        .min_w(0.0)
        .child(neu_inset(inner, t, 8.0))
}

fn condition_slider_row(
    key: &'static str,
    label: &'static str,
    percent: u8,
    detail: &str,
    track_w: f32,
    t: &WatchmanTheme,
) -> El {
    let p = percent.min(100);
    let col_c = water_condition_color(p, t);
    let fill_w = (track_w * (p as f32 / 100.0)).max(if p > 0 { 6.0 } else { 0.0 });
    let knob_x = (fill_w - 5.0).clamp(0.0, track_w - 10.0);

    col()
        .key(key)
        .w_full()
        .min_w(0.0)
        .gap(4.0)
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .center_y()
                .justify_between()
                .gap(8.0)
                .child(
                    row()
                        .grow(1.0)
                        .min_w(0.0)
                        .clip_x()
                        .center_y()
                        .gap(6.0)
                        .child(el().shrink_by(0.0).child(text(label).font(typo::label()).color(t.content)))
                        .child(
                            text(detail.to_string())
                                .font(typo::badge())
                                .color(t.content_faint)
                                .min_w(0.0)
                                .shrink()
                                .truncate(),
                        ),
                )
                .child(
                    el().key(format!("{key}-pct")).shrink_by(0.0).child(
                        text(format!("{p}%"))
                            .font(typo::label())
                            .color(col_c),
                    ),
                ),
        )
        .child(
            el().w(track_w)
                .h(10.0)
                .center_y()
                .child(
                    // Recessed glass track with liquid condition fill (Blue -> Yellow -> Red)
                    el().w(track_w)
                        .h(6.0)
                        .radius(3.0)
                        .clip_rounded(3.0)
                        .fill(t.content.alpha(0.11))
                        .child(
                            el().w(fill_w)
                                .h(6.0)
                                .radius(3.0)
                                .fill(col_c.alpha(0.86)),
                        ),
                )
                .child(
                    // Crisp slider indicator thumb sitting cleanly on the live load point
                    el().size(10.0, 10.0)
                        .radius(3.0)
                        .fill(col_c)
                        .border(1.0, Color::WHITE.alpha(if t.dark { 0.72 } else { 0.90 }))
                        .pin(Some(knob_x), Some(0.0), None, None),
                ),
        )
}

fn legend_dot(color: Color, label: &'static str, t: &WatchmanTheme) -> El {
    row()
        .center_y()
        .gap(4.0)
        .child(el().size(6.0, 6.0).radius(2.0).fill(color))
        .child(text(label).font(typo::badge()).color(t.content_muted))
}
