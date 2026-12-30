//! Single canonical Watchman glassmorphism container & edge-bevel primitives.
//! Matches Watchman's `--ui-edge-card-shadow`, `--ui-edge-btn-sheen`, and `--ui-edge-btn-shadow`
//! using native GPU `.continuous_corners()`, `.border_gradient(top, bottom)`, `.gradient(...)`,
//! and inset specular `Shadow`s — zero protruding corner lines!

#![forbid(unsafe_code)]

use std::sync::OnceLock;

use rune::{BackdropBlur, Color, El, ElementShader, FillRule, Path, ShaderSpec, Shadow, Shape, canvas, col, el};
use watchman_theme::{WatchmanTheme, dim};

const EDGE_LIGHT_WGSL: &str = r#"
fn sd_rounded_box(p: vec2<f32>, b: vec2<f32>, r: f32) -> f32 {
    let q = abs(p) - b + vec2<f32>(r);
    return min(max(q.x, q.y), 0.0) + length(max(q, vec2<f32>(0.0))) - r;
}

@fragment
fn fs_main(in: RuneShaderIn) -> @location(0) vec4<f32> {
    let size = max(u_rune.size, vec2<f32>(2.0));
    let p = (in.uv - vec2<f32>(0.5)) * size;
    let half_sz = size * 0.5;
    let r = min(rune_param(4u), min(half_sz.x, half_sz.y));
    let d = sd_rounded_box(p, half_sz - vec2<f32>(0.5), max(r - 0.5, 0.0));
    // Crisp 1.4px perimeter border mask (exact `.edge-light::after` 1px excluded ring)
    let ring = smoothstep(-2.0, -0.8, d) * (1.0 - smoothstep(0.0, 0.85, d));
    if (ring <= 0.002) {
        return vec4<f32>(0.0);
    }

    // Conic gradient orbiting 360deg every 1.8s (`@keyframes edge-run 1.8s linear infinite`)
    let ang = atan2(p.y, p.x); // -PI..PI
    let rot = fract(u_rune.time / 1.8) * 6.2831853;
    let rel = fract((ang - rot) / 6.2831853);
    // Exact CSS stops: transparent 0..250deg (0.694), accent 85% @ 320deg (0.889), transparent 360deg
    let rise = smoothstep(0.66, 0.89, rel);
    let fall = 1.0 - smoothstep(0.89, 1.0, rel);
    let glow = rise * fall * 0.90;
    let alpha = ring * glow;
    if (alpha <= 0.002) {
        return vec4<f32>(0.0);
    }
    let accent = vec3<f32>(rune_param(0u), rune_param(1u), rune_param(2u));
    return vec4<f32>(accent * alpha, alpha);
}
"#;

fn edge_light_spec() -> &'static ShaderSpec {
    static SPEC: OnceLock<ShaderSpec> = OnceLock::new();
    SPEC.get_or_init(|| ShaderSpec::new(EDGE_LIGHT_WGSL))
}

/// Exact GPU WGSL port of `.incord-cut` / `@keyframes incord-cut-light` (`styles/index.css:1142-1157`)
/// over the 6 `CUTS` segments of `IncordLogo.tsx` (`viewBox="-6 -6 709 112"`):
/// a glowing `t.logo` dash (40% of each gap's length, 3u core + 6u soft bloom) crosses each
/// letter's cut in turn (I -> N -> C -> O -> R -> D), 0.5s apart over a 3.0s loop.
const INCORD_CUT_LIGHT_WGSL: &str = r#"
fn sd_segment(p: vec2<f32>, a: vec2<f32>, b: vec2<f32>) -> f32 {
    let pa = p - a;
    let ba = b - a;
    let denom = max(dot(ba, ba), 1e-6);
    let h = clamp(dot(pa, ba) / denom, 0.0, 1.0);
    return length(pa - ba * h);
}

fn eval_cut(p: vec2<f32>, a: vec2<f32>, b: vec2<f32>, delay: f32) -> f32 {
    let phase = fract((u_rune.time - delay) / 3.0);
    if (phase > 0.1666667) {
        return 0.0;
    }
    let u = phase / 0.1666667;
    let c0 = clamp(u * 1.4 - 0.4, 0.0, 1.0);
    let c1 = clamp(u * 1.4, 0.0, 1.0);
    if (c1 <= c0 + 0.001) {
        return 0.0;
    }
    let sa = mix(a, b, c0);
    let sb = mix(a, b, c1);
    let d = sd_segment(p, sa, sb);
    let core = 1.0 - smoothstep(1.2, 2.4, d);
    let glow = exp(-d * 0.24) * 0.58;
    return clamp(core + glow, 0.0, 1.0);
}

@fragment
fn fs_main(in: RuneShaderIn) -> @location(0) vec4<f32> {
    let p = vec2<f32>(-6.0 + in.uv.x * 709.0, -6.0 + in.uv.y * 112.0);
    var a = 0.0;
    a = max(a, eval_cut(p, vec2<f32>(0.0, 15.0),    vec2<f32>(29.0, 15.0),   0.0));
    a = max(a, eval_cut(p, vec2<f32>(132.2, 81.0),  vec2<f32>(161.2, 81.0),  0.5));
    a = max(a, eval_cut(p, vec2<f32>(240.0, 0.0),   vec2<f32>(240.0, 26.0),  1.0));
    a = max(a, eval_cut(p, vec2<f32>(349.0, 74.0),  vec2<f32>(349.0, 100.0), 1.5));
    a = max(a, eval_cut(p, vec2<f32>(442.0, 81.0),  vec2<f32>(469.0, 81.0),  2.0));
    a = max(a, eval_cut(p, vec2<f32>(653.0, 0.0),   vec2<f32>(653.0, 26.0),  2.5));
    if (a <= 0.003) {
        return vec4<f32>(0.0);
    }
    let col = vec3<f32>(rune_param(0u), rune_param(1u), rune_param(2u));
    return vec4<f32>(col * a, a);
}
"#;

fn incord_cut_light_spec() -> &'static ShaderSpec {
    static SPEC: OnceLock<ShaderSpec> = OnceLock::new();
    SPEC.get_or_init(|| ShaderSpec::new(INCORD_CUT_LIGHT_WGSL))
}

/// Exact `LETTERS` SVG path data from `D:\Projects\watchman\src\shared\ui\IncordLogo.tsx`
/// (`viewBox="-6 -6 709 112"` shifted by `(+6, +6)` into `[0..709, 0..112]`).
const INCORD_WORDMARK_LETTERS: [(f32, &str); 6] = [
    (0.0, "M0,0 H29 V12 H0 Z M0,18 H29 V100 H0 Z"),
    (37.0, "M0,0 H86 A28,28 0 0 1 112.4,22 L123.6,78 H94.6 L86.2,36 A12,12 0 0 0 74,26 H27 V100 H0 Z M95.8,84 H124.8 L128,100 H99 Z"),
    (169.0, "M28,0 H68 V26 H40 A13,13 0 0 0 27,39 V74 H119 V100 H0 V28 A28,28 0 0 1 28,0 Z M74,0 H88 V26 H74 Z"),
    (306.0, "M0,74 V28 A28,28 0 0 1 28,0 H91 A28,28 0 0 1 119,28 V72 A28,28 0 0 1 91,100 H46 V74 H92 V26 H40 A13,13 0 0 0 27,39 V74 Z M27,74 H40 V100 H27 Z"),
    (442.0, "M0,78 V28 A28,28 0 0 1 28,0 H88 V50 H119 V100 H88 V74 H61 V26 H27 V78 Z M0,84 H27 V100 H0 Z"),
    (578.0, "M0,0 H72 V26 H27 V74 H92 V26 H119 V72 A28,28 0 0 1 91,100 H0 Z M78,0 H92 V26 H78 Z"),
];

pub(crate) fn incord_wordmark_paths() -> &'static [Path] {
    static PATHS: OnceLock<Vec<Path>> = OnceLock::new();
    PATHS.get_or_init(|| {
        INCORD_WORDMARK_LETTERS
            .iter()
            .map(|&(dx, d)| {
                let mut path = Path::from_svg(d);
                for sub in &mut path.subpaths {
                    for pt in &mut sub.points {
                        pt[0] += dx + 6.0;
                        pt[1] += 6.0;
                    }
                }
                path
            })
            .collect()
    })
}

/// Exact 1:1 port of `IncordWordmark` (`D:\Projects\watchman\src\shared\ui\IncordLogo.tsx`):
/// custom cut-gap `"INCORD"` vector paths rendered via GPU `Shape::fill_path_with(..., FillRule::EvenOdd)`
/// at exact `709:112` aspect ratio (never shrunk into a square `icon()` box!), overlaid with the
/// GPU-animated `t.logo` light beam running across each letter's gap (I -> N -> C -> O -> R -> D).
pub fn incord_wordmark(t: &WatchmanTheme, height: f32) -> El {
    let width = (height * (709.0 / 112.0)).round();
    let mut shape = Shape::new().view_box(709.0, 112.0);
    for path in incord_wordmark_paths() {
        shape = shape.fill_path_with(path, FillRule::EvenOdd, t.content);
    }
    let cut_shader = ElementShader::new(incord_cut_light_spec())
        .with_clock()
        .uniform_color(t.logo);

    el().key("incord-wordmark")
        .role("img")
        .label("Incord")
        .shrink_by(0.0)
        .size(width, height)
        .child(canvas(shape).size(width, height))
        .child(
            el().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
                .fill(Color::TRANSPARENT)
                .shader(cut_shader),
        )
}

/// Exact port of Watchman's `.edge-light::after`: invisible at rest (`opacity 0`), and when the
/// parent `.hover_group()` is hovered, smoothly fades in a rotating 1.8s conic accent glare along
/// the 1px rounded border rim (never a permanent static orange border!).
pub fn edge_light_ring(t: &WatchmanTheme, radius: f32) -> El {
    let r = clamp_corner_radius(radius);
    let shader = ElementShader::new(edge_light_spec())
        .with_clock()
        .uniform_color(t.accent)
        .uniform_f32(r);
    el().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
        .radius(r)
        .continuous_corners()
        .group_opacity(0.0, 1.0)
        .fill(Color::TRANSPARENT)
        .shader(shader)
}

/// Clamps every corner radius to `dim::MAX_CORNER_RADIUS` so full-capsule pills can never exist.
#[inline]
fn clamp_corner_radius(radius: f32) -> f32 {
    radius.clamp(0.0, dim::MAX_CORNER_RADIUS)
}

/// Sheer liquid-glass surface fill when `body_glass` is active so EVERY neumorphic component
/// across EVERY page lets the exact global frosted background & wallpaper color shine through
/// (97.5% transparent — zero opaque dark cover box!), while keeping soft sculpted edges visible.
#[inline]
pub fn neu_surface_fill(t: &WatchmanTheme) -> Color {
    if t.body_glass {
        if t.dark {
            Color::WHITE.alpha(0.025)
        } else {
            Color::WHITE.alpha(0.14)
        }
    } else {
        t.window_bg
    }
}

#[inline]
fn neu_shadow_pair(t: &WatchmanTheme) -> (Color, Color) {
    if t.dark {
        (Color::BLACK.alpha(0.56), Color::WHITE.alpha(0.16))
    } else {
        (Color::BLACK.alpha(0.18), Color::WHITE.alpha(0.90))
    }
}

#[inline]
fn neu_bevel_rim(t: &WatchmanTheme, inset: bool) -> (Color, Color) {
    if t.dark {
        if inset {
            (Color::BLACK.alpha(0.36), Color::WHITE.alpha(0.13))
        } else {
            (Color::WHITE.alpha(0.18), Color::BLACK.alpha(0.28))
        }
    } else if inset {
        (Color::BLACK.alpha(0.14), Color::WHITE.alpha(0.85))
    } else {
        (Color::WHITE.alpha(0.92), Color::BLACK.alpha(0.12))
    }
}

/// Exact `outset-shadow` from `neumorphic-design-elements/src/style.scss` over translucent glass:
/// uses `.shadow_outside()` + soft top-left specular bevel so the transparent glass card lifts
/// cleanly off the global background without darkening its interior.
pub fn neu_outset(box_el: El, t: &WatchmanTheme, radius: f32) -> El {
    let r = clamp_corner_radius(radius);
    let (dark, light) = neu_shadow_pair(t);
    let (top_rim, bot_rim) = neu_bevel_rim(t, false);
    box_el
        .min_w(0.0)
        .radius(r)
        .continuous_corners()
        .clip_rounded(r)
        .fill(neu_surface_fill(t))
        .border_gradient(t.hair, top_rim, bot_rim)
        .shadow_outside()
        .box_shadow(Shadow {
            x: 5.0,
            y: 5.0,
            blur: 10.0,
            spread: 0.0,
            color: dark,
            inset: false,
        })
        .box_shadow(Shadow {
            x: -3.5,
            y: -3.5,
            blur: 8.0,
            spread: 0.0,
            color: light,
            inset: false,
        })
}

/// Exact `inset-shadow` from `neumorphic-design-elements/src/style.scss` carved directly into
/// the transparent glass background (zero opaque cover box!).
pub fn neu_inset(box_el: El, t: &WatchmanTheme, radius: f32) -> El {
    let r = clamp_corner_radius(radius);
    let (dark, light) = if t.dark {
        (Color::BLACK.alpha(0.60), Color::WHITE.alpha(0.16))
    } else {
        (Color::BLACK.alpha(0.20), Color::WHITE.alpha(0.90))
    };
    let (top_rim, bot_rim) = neu_bevel_rim(t, true);
    box_el
        .min_w(0.0)
        .radius(r)
        .continuous_corners()
        .clip_rounded(r)
        .fill(if t.body_glass {
            Color::TRANSPARENT
        } else {
            t.window_bg
        })
        .border_gradient(t.hair, top_rim, bot_rim)
        .box_shadow(Shadow {
            x: 3.5,
            y: 3.5,
            blur: 8.0,
            spread: 0.0,
            color: dark,
            inset: true,
        })
        .box_shadow(Shadow {
            x: -3.0,
            y: -3.0,
            blur: 7.0,
            spread: 0.0,
            color: light,
            inset: true,
        })
}

/// Exact `raised-shadow` from `neumorphic-design-elements/src/style.scss` over translucent glass:
/// combines inner convex pillow bevel + `.shadow_outside()` soft outer lift + specular glass rim!
pub fn neu_raised(box_el: El, t: &WatchmanTheme, radius: f32) -> El {
    let r = clamp_corner_radius(radius);
    let (dark, light) = neu_shadow_pair(t);
    let (in_light, in_dark) = if t.dark {
        (Color::WHITE.alpha(0.15), Color::BLACK.alpha(0.38))
    } else {
        (Color::WHITE.alpha(0.88), Color::BLACK.alpha(0.13))
    };
    let (top_rim, bot_rim) = neu_bevel_rim(t, false);
    box_el
        .min_w(0.0)
        .radius(r)
        .continuous_corners()
        .clip_rounded(r)
        .fill(neu_surface_fill(t))
        .border_gradient(t.hair, top_rim, bot_rim)
        .shadow_outside()
        .box_shadow(Shadow {
            x: 2.5,
            y: 2.5,
            blur: 6.0,
            spread: 0.0,
            color: in_light,
            inset: true,
        })
        .box_shadow(Shadow {
            x: -2.5,
            y: -2.5,
            blur: 6.0,
            spread: 0.0,
            color: in_dark,
            inset: true,
        })
        .box_shadow(Shadow {
            x: 5.5,
            y: 5.5,
            blur: 11.0,
            spread: 0.0,
            color: dark,
            inset: false,
        })
        .box_shadow(Shadow {
            x: -3.5,
            y: -3.5,
            blur: 8.5,
            spread: 0.0,
            color: light,
            inset: false,
        })
}

/// Exact `ridge-shadow` from `neumorphic-design-elements/src/style.scss` over translucent glass.
pub fn neu_ridge(box_el: El, t: &WatchmanTheme, radius: f32) -> El {
    let r = clamp_corner_radius(radius);
    let (dark, light) = neu_shadow_pair(t);
    let (top_rim, bot_rim) = neu_bevel_rim(t, false);
    box_el
        .radius(r)
        .continuous_corners()
        .clip_rounded(r)
        .fill(neu_surface_fill(t))
        .border_gradient(t.hair, top_rim, bot_rim)
        .shadow_outside()
        .box_shadow(Shadow {
            x: 2.5,
            y: 2.5,
            blur: 5.5,
            spread: 0.0,
            color: dark,
            inset: true,
        })
        .box_shadow(Shadow {
            x: -2.5,
            y: -2.5,
            blur: 5.5,
            spread: 0.0,
            color: light,
            inset: true,
        })
        .box_shadow(Shadow {
            x: 3.5,
            y: 3.5,
            blur: 7.0,
            spread: 0.0,
            color: dark,
            inset: false,
        })
        .box_shadow(Shadow {
            x: -2.5,
            y: -2.5,
            blur: 5.5,
            spread: 0.0,
            color: light,
            inset: false,
        })
}

/// Applies Watchman's curved liquid-glass top-to-bottom specular rim + bevel shadows to any box.
pub fn with_glass_surface_edge(box_el: El, t: &WatchmanTheme, radius: f32, elevated: bool) -> El {
    let radius = clamp_corner_radius(radius);
    let top_rim = if t.dark {
        Color::WHITE.alpha(if elevated { 0.22 } else { 0.16 })
    } else {
        Color::WHITE.alpha(0.92)
    };
    let bottom_rim = if t.dark {
        Color::WHITE.alpha(0.05)
    } else {
        Color::BLACK.alpha(0.10)
    };
    let inset_top = if t.dark {
        Color::WHITE.alpha(if elevated { 0.12 } else { 0.08 })
    } else {
        Color::WHITE.alpha(0.75)
    };
    let inset_bot = if t.dark {
        Color::BLACK.alpha(0.28)
    } else {
        Color::BLACK.alpha(0.07)
    };

    box_el
        .radius(radius)
        .continuous_corners()
        .clip_rounded(radius)
        .border_gradient(t.hair, top_rim, bottom_rim)
        .box_shadow(Shadow {
            x: 0.0,
            y: 1.0,
            blur: 0.0,
            spread: 0.0,
            color: inset_top,
            inset: true,
        })
        .box_shadow(Shadow {
            x: 0.0,
            y: -1.0,
            blur: 0.0,
            spread: 0.0,
            color: inset_bot,
            inset: true,
        })
}

/// Applies Watchman's raised convex neumorphic-glass button edge (exact `$shadow` from
/// `neumorphic-elements`: diagonal top-left light highlight + bottom-right soft outer shadow,
/// plus subtle inner specular bevel on primary clay buttons).
pub fn with_glass_button_edge(
    btn: El,
    t: &WatchmanTheme,
    radius: f32,
    accent: bool,
    subtle: bool,
) -> El {
    let radius = clamp_corner_radius(radius);
    let (outer_dark, outer_light) = if t.dark {
        (
            Color::BLACK.alpha(if subtle { 0.45 } else { 0.62 }),
            Color::WHITE.alpha(if accent { 0.16 } else if subtle { 0.08 } else { 0.11 }),
        )
    } else {
        (
            Color::BLACK.alpha(if subtle { 0.14 } else { 0.22 }),
            Color::WHITE.alpha(if subtle { 0.72 } else { 0.92 }),
        )
    };

    let mut out = btn
        .radius(radius)
        .continuous_corners()
        .clip_rounded(radius)
        .shadow_outside()
        .box_shadow(Shadow {
            x: 3.0,
            y: 3.0,
            blur: 7.0,
            spread: 0.0,
            color: outer_dark,
            inset: false,
        })
        .box_shadow(Shadow {
            x: -2.0,
            y: -2.0,
            blur: 5.5,
            spread: 0.0,
            color: outer_light,
            inset: false,
        });

    if accent {
        // Exact `.btn__primary` dual inner bevel + convex lift
        out = out
            .box_shadow(Shadow {
                x: 2.0,
                y: 2.0,
                blur: 6.0,
                spread: 0.0,
                color: Color::WHITE.alpha(0.32),
                inset: true,
            })
            .box_shadow(Shadow {
                x: -2.0,
                y: -2.0,
                blur: 6.0,
                spread: 0.0,
                color: Color::BLACK.alpha(0.32),
                inset: true,
            });
    }
    out
}

/// Global neumorphic INVERT / CONCAVE pressed-in well — delegates directly to `neu_inset`
/// so every input, active well, and pressed control shares one unified global style.
pub fn with_glass_pressed_edge(el_in: El, t: &WatchmanTheme, radius: f32) -> El {
    neu_inset(el_in, t, radius)
}

/// Subtle idle ghost selector with a faint dotted hairline edge — sits completely flush at rest
/// and transitions into `with_glass_pressed_edge` when selected or opened.
pub fn with_glass_ghost_dotted(el_in: El, t: &WatchmanTheme, radius: f32) -> El {
    let radius = clamp_corner_radius(radius);
    let dot_border = if t.dark {
        Color::WHITE.alpha(0.12)
    } else {
        Color::BLACK.alpha(0.13)
    };
    el_in
        .radius(radius)
        .continuous_corners()
        .clip_rounded(radius)
        .fill(Color::TRANSPARENT)
        .border(t.hair, dot_border)
        .border_dash(1.5, 2.5)
}

/// Global neumorphic carved card well — delegates directly to `neu_inset` so every settings group,
/// stat tile, and list container across every page shares the exact same global glass & shadow system.
pub fn glass_card(t: &WatchmanTheme, inner: El) -> El {
    neu_inset(col().w_full().min_w(0.0).child(inner), t, dim::RADIUS_CARD)
}

/// Coverless form container: sits directly on the global glass background with NO outer box,
/// NO fill, and NO border — so inverted `glass_input` wells carve straight into the global canvas.
pub fn form_surface(t: &WatchmanTheme, title: Option<&str>, inner: El) -> El {
    let mut out = col().w_full().min_w(0.0).gap(8.0);
    if let Some(title) = title {
        out = out.child(
            rune::text(title.to_uppercase())
                .font(watchman_theme::typo::section_title())
                .color(t.content_faint),
        );
    }
    out.child(inner)
}

/// Lighter translucent neumorphic-glass container (composer box, review strip).
pub fn glass_box(t: &WatchmanTheme, radius: f32, inner: El) -> El {
    let mut box_el = neu_raised(col().w_full().min_w(0.0), t, radius);
    if t.body_glass && t.blur_sigma > 0.5 {
        box_el = box_el.backdrop_blur(BackdropBlur::new(t.blur_sigma * 0.55).saturate(1.22));
    }
    box_el.child(inner)
}

/// Elevated floating neumorphic-glass surface (popovers, modals, command palette, notices).
/// Same UI color & glass transparency (`t.menu_bg`) + GPU `BackdropBlur` + sculpted neumorphic bevel.
pub fn glass_floating(t: &WatchmanTheme, radius: f32, inner: El) -> El {
    let mut box_el = neu_raised(col().w_full().min_w(0.0), t, radius)
        .fill(t.menu_bg)
        .gradient(t.glass_sheen, Color::TRANSPARENT)
        .shadow(10.0, 26.0, t.shadow);
    if t.body_glass && t.blur_sigma > 0.5 {
        box_el = box_el.backdrop_blur(BackdropBlur::new(t.blur_sigma * 1.2).saturate(1.35));
    }
    box_el.child(inner)
}

/// Solid, opaque floating surface for right-click context menus and anchored popups, matching
/// notification cards so text stays sharp over any background.
/// Topic: context menu surface
pub fn context_menu_surface(
    t: &WatchmanTheme,
    key: impl Into<String>,
    width: f32,
    padding: f32,
    inner: El,
) -> El {
    glass_floating(
        t,
        10.0,
        el().key(key.into())
            .w(width)
            .padding(padding)
            .child(inner),
    )
    .border(t.hair, t.stroke_strong)
}

/// Recessed neumorphic-glass tray for segmented controls, tab strips, and compact toolbars.
pub fn glass_tray(t: &WatchmanTheme, radius: f32, inner: El) -> El {
    neu_inset(el().min_w(0.0).shrink().child(inner), t, radius)
}

/// Horizontal hairline divider matching Watchman's `--color-stroke`.
pub fn glass_divider(t: &WatchmanTheme) -> El {
    el().w_full().h(t.hair).fill(t.stroke)
}

/// Vertical hairline divider matching Watchman's `--color-stroke`.
pub fn glass_vdivider(t: &WatchmanTheme) -> El {
    el().w(t.hair).h_full().fill(t.stroke)
}
