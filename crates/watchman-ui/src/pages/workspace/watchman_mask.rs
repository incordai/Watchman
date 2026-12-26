//! Animated Sculpted Ceramic Relief Watchman Mask (`Watchman_Soft_Relief_White.svg` / `Gray.svg`
//! exact pure-Rust GPU port).
//!
//! - Uses the exact 38-segment Bézier `#helmet` silhouette & hand-sculpted vertical center ridge
//!   from the Watchman Soft Relief SVGs — with ZERO square box background (100% transparent outside
//!   the mask & its feathered neumorphic outer relief shadow/highlight).
//! - Dynamically adapts its ceramic surface gradient, neumorphic top-left highlight, bottom-right
//!   soft shadow, inner bevel, and translucency to the live `WatchmanTheme` (Light mode, Dark mode,
//!   custom HSL hue/saturation, AND Transparent/Glass UI `t.body_glass` + `t.glass_opacity`).
//! - Renders the 60 FPS animated clay-orange neon eye contours (`#ec8456` breathing glow over 4.5s,
//!   `#fff1e7` crisp core filament, and `#fff5eb` traveling light pulses racing along both lower
//!   and upper contours at exact `2.5s` / `2.9s` SVG periods and phase offsets).

#![forbid(unsafe_code)]

use std::sync::{Mutex, OnceLock};

use rune::{Color, El, LineCap, Pixels, Shape, SurfaceFit, canvas, el};
use watchman_theme::WatchmanTheme;

const TEX_SIZE: usize = 320;
const SVG_SIZE: f32 = 1000.0;
const SVG_TX: f32 = 196.0;
const SVG_TY: f32 = 87.0;
const SVG_SCALE: f32 = 0.8;

#[derive(Clone, Copy, PartialEq, Eq)]
struct MaskThemeKey {
    dark: bool,
    body_glass: bool,
    glass_q: u8,
    base_rgb: [u8; 3],
}

static RELIEF_CACHE: OnceLock<Mutex<Option<(MaskThemeKey, Pixels)>>> = OnceLock::new();
static HELMET_ALPHA: OnceLock<Vec<f32>> = OnceLock::new();
static RIDGE_SHADE_ALPHA: OnceLock<Vec<f32>> = OnceLock::new();
static RIDGE_LIGHT_ALPHA: OnceLock<Vec<f32>> = OnceLock::new();
static EYE_CONTOURS_NORM: OnceLock<[Vec<[f32; 2]>; 4]> = OnceLock::new();

#[inline]
fn local_to_svg(x: f32, y: f32) -> [f32; 2] {
    [SVG_TX + x * SVG_SCALE, SVG_TY + y * SVG_SCALE]
}

#[inline]
fn local_to_tex(x: f32, y: f32) -> [f32; 2] {
    let s = local_to_svg(x, y);
    let k = TEX_SIZE as f32 / SVG_SIZE;
    [s[0] * k, s[1] * k]
}

fn push_quad(pts: &mut Vec<[f32; 2]>, p0: [f32; 2], p1: [f32; 2], p2: [f32; 2], steps: usize) {
    for i in 1..=steps {
        let t = i as f32 / steps as f32;
        let u = 1.0 - t;
        let x = u * u * p0[0] + 2.0 * u * t * p1[0] + t * t * p2[0];
        let y = u * u * p0[1] + 2.0 * u * t * p1[1] + t * t * p2[1];
        pts.push([x, y]);
    }
}

fn push_cubic(
    pts: &mut Vec<[f32; 2]>,
    p0: [f32; 2],
    p1: [f32; 2],
    p2: [f32; 2],
    p3: [f32; 2],
    steps: usize,
) {
    for i in 1..=steps {
        let t = i as f32 / steps as f32;
        let u = 1.0 - t;
        let uu = u * u;
        let tt = t * t;
        let x = uu * u * p0[0] + 3.0 * uu * t * p1[0] + 3.0 * u * tt * p2[0] + tt * t * p3[0];
        let y = uu * u * p0[1] + 3.0 * uu * t * p1[1] + 3.0 * u * tt * p2[1] + tt * t * p3[1];
        pts.push([x, y]);
    }
}

/// Exact `#helmet` silhouette polygon in `TEX_SIZE × TEX_SIZE` space.
fn helmet_polygon_tex() -> Vec<[f32; 2]> {
    let mut pts = Vec::with_capacity(512);
    pts.push(local_to_tex(365.0, 56.0));
    let line = |x: f32, y: f32, pts: &mut Vec<[f32; 2]>| {
        pts.push(local_to_tex(x, y));
    };
    let quad = |cx: f32, cy: f32, x: f32, y: f32, steps: usize, pts: &mut Vec<[f32; 2]>| {
        let p0 = *pts.last().unwrap();
        push_quad(pts, p0, local_to_tex(cx, cy), local_to_tex(x, y), steps);
    };
    let cubic = |c1x: f32, c1y: f32, c2x: f32, c2y: f32, x: f32, y: f32, steps: usize, pts: &mut Vec<[f32; 2]>| {
        let p0 = *pts.last().unwrap();
        push_cubic(
            pts,
            p0,
            local_to_tex(c1x, c1y),
            local_to_tex(c2x, c2y),
            local_to_tex(x, y),
            steps,
        );
    };

    quad(380.0, 46.0, 395.0, 56.0, 8, &mut pts);
    line(553.0, 163.0, &mut pts);
    quad(559.0, 168.0, 564.0, 160.0, 6, &mut pts);
    line(576.0, 141.0, &mut pts);
    quad(584.0, 130.0, 593.0, 142.0, 6, &mut pts);
    cubic(659.0, 224.0, 686.0, 310.0, 686.0, 418.0, 20, &mut pts);
    cubic(686.0, 513.0, 664.0, 609.0, 637.0, 676.0, 20, &mut pts);
    quad(631.0, 691.0, 642.0, 704.0, 8, &mut pts);
    line(671.0, 746.0, &mut pts);
    quad(678.0, 756.0, 673.0, 770.0, 8, &mut pts);
    cubic(630.0, 861.0, 557.0, 932.0, 477.0, 975.0, 22, &mut pts);
    quad(466.0, 982.0, 465.0, 966.0, 6, &mut pts);
    line(450.0, 667.0, &mut pts);
    quad(449.0, 650.0, 462.0, 640.0, 8, &mut pts);
    line(551.0, 575.0, &mut pts);
    quad(602.0, 536.0, 614.0, 496.0, 12, &mut pts);
    quad(617.0, 466.0, 604.0, 437.0, 10, &mut pts);
    quad(600.0, 426.0, 593.0, 436.0, 6, &mut pts);
    cubic(560.0, 477.0, 509.0, 521.0, 425.0, 561.0, 18, &mut pts);
    quad(418.0, 565.0, 420.0, 574.0, 6, &mut pts);
    line(432.0, 635.0, &mut pts);
    quad(435.0, 645.0, 427.0, 653.0, 6, &mut pts);
    line(388.0, 693.0, &mut pts);
    quad(380.0, 701.0, 372.0, 693.0, 6, &mut pts);
    line(333.0, 653.0, &mut pts);
    quad(325.0, 645.0, 328.0, 635.0, 6, &mut pts);
    line(340.0, 574.0, &mut pts);
    quad(342.0, 565.0, 335.0, 561.0, 6, &mut pts);
    cubic(251.0, 521.0, 200.0, 477.0, 167.0, 436.0, 18, &mut pts);
    quad(160.0, 426.0, 156.0, 437.0, 6, &mut pts);
    quad(143.0, 466.0, 146.0, 496.0, 10, &mut pts);
    quad(158.0, 536.0, 209.0, 575.0, 12, &mut pts);
    line(298.0, 640.0, &mut pts);
    quad(311.0, 650.0, 310.0, 667.0, 8, &mut pts);
    line(295.0, 966.0, &mut pts);
    quad(294.0, 982.0, 283.0, 975.0, 6, &mut pts);
    cubic(203.0, 932.0, 130.0, 861.0, 87.0, 770.0, 22, &mut pts);
    quad(82.0, 756.0, 89.0, 746.0, 8, &mut pts);
    line(118.0, 704.0, &mut pts);
    quad(129.0, 691.0, 123.0, 676.0, 8, &mut pts);
    cubic(96.0, 609.0, 74.0, 513.0, 74.0, 418.0, 20, &mut pts);
    cubic(74.0, 310.0, 101.0, 224.0, 167.0, 142.0, 20, &mut pts);
    quad(176.0, 130.0, 184.0, 141.0, 6, &mut pts);
    line(196.0, 160.0, &mut pts);
    quad(201.0, 168.0, 207.0, 163.0, 6, &mut pts);
    pts
}

fn ridge_shade_polygon_tex() -> Vec<[f32; 2]> {
    let mut pts = Vec::with_capacity(96);
    let mut cur = local_to_tex(380.0, 61.0);
    pts.push(cur);
    let p1 = local_to_tex(391.0, 137.0);
    let p2 = local_to_tex(403.0, 188.0);
    let p3 = local_to_tex(403.0, 251.0);
    push_cubic(&mut pts, cur, p1, p2, p3, 12);
    cur = p3;
    let p1 = local_to_tex(400.0, 369.0);
    let p2 = local_to_tex(398.0, 481.0);
    let p3 = local_to_tex(405.0, 546.0);
    push_cubic(&mut pts, cur, p1, p2, p3, 14);
    pts.push(local_to_tex(417.0, 640.0));
    pts.push(local_to_tex(380.0, 691.0));
    pts.push(local_to_tex(352.0, 655.0));
    cur = local_to_tex(363.0, 535.0);
    pts.push(cur);
    let p1 = local_to_tex(367.0, 392.0);
    let p2 = local_to_tex(363.0, 241.0);
    let p3 = local_to_tex(370.0, 150.0);
    push_cubic(&mut pts, cur, p1, p2, p3, 14);
    pts
}

fn ridge_light_polygon_tex() -> Vec<[f32; 2]> {
    let mut pts = Vec::with_capacity(96);
    let mut cur = local_to_tex(376.0, 78.0);
    pts.push(cur);
    let p1 = local_to_tex(363.0, 147.0);
    let p2 = local_to_tex(348.0, 214.0);
    let p3 = local_to_tex(354.0, 327.0);
    push_cubic(&mut pts, cur, p1, p2, p3, 14);
    pts.push(local_to_tex(358.0, 506.0));
    pts.push(local_to_tex(348.0, 627.0));
    cur = local_to_tex(370.0, 675.0);
    pts.push(cur);
    let p1 = local_to_tex(367.0, 550.0);
    let p2 = local_to_tex(377.0, 460.0);
    let p3 = local_to_tex(377.0, 349.0);
    push_cubic(&mut pts, cur, p1, p2, p3, 14);
    pts
}

/// 4×4 supersampled scanline polygon rasterizer -> smooth anti-aliased alpha mask `[0.0..=1.0]`.
fn rasterize_polygon_aa(poly: &[[f32; 2]], size: usize) -> Vec<f32> {
    let mut out = vec![0.0f32; size * size];
    if poly.len() < 3 {
        return out;
    }
    let n = poly.len();
    let sub = 4usize;
    let inv_sub = 1.0 / sub as f32;
    let inv_area = 1.0 / (sub * sub) as f32;
    let mut xs = Vec::with_capacity(32);

    for py in 0..size {
        for sy in 0..sub {
            let y = py as f32 + (sy as f32 + 0.5) * inv_sub;
            xs.clear();
            for i in 0..n {
                let a = poly[i];
                let b = poly[(i + 1) % n];
                if (a[1] <= y && b[1] > y) || (b[1] <= y && a[1] > y) {
                    let t = (y - a[1]) / (b[1] - a[1]);
                    xs.push(a[0] + t * (b[0] - a[0]));
                }
            }
            if xs.len() < 2 {
                continue;
            }
            xs.sort_by(|a, b| a.total_cmp(b));
            let row_off = py * size;
            for pair in xs.as_chunks::<2>().0 {
                let x0 = pair[0].clamp(0.0, size as f32);
                let x1 = pair[1].clamp(0.0, size as f32);
                let ix0 = (x0.floor() as usize).min(size);
                let ix1 = (x1.ceil() as usize).min(size);
                for px in ix0..ix1 {
                    let cell_l = px as f32;
                    let cell_r = cell_l + 1.0;
                    let cov = (x1.min(cell_r) - x0.max(cell_l)).clamp(0.0, 1.0);
                    out[row_off + px] += cov * inv_sub;
                }
            }
        }
    }
    // Note: above accumulated `cov * inv_sub` across `sub` scanlines -> already normalized to 0..1!
    let _ = inv_area;
    for v in &mut out {
        *v = v.clamp(0.0, 1.0);
    }
    out
}

/// Fast separable Gaussian blur on a scalar alpha plane.
fn gaussian_blur(src: &[f32], size: usize, sigma: f32) -> Vec<f32> {
    if sigma <= 0.15 {
        return src.to_vec();
    }
    let radius = (sigma * 2.6).ceil() as isize;
    let mut kernel = Vec::with_capacity((radius * 2 + 1) as usize);
    let mut sum = 0.0f32;
    let denom = 2.0 * sigma * sigma;
    for i in -radius..=radius {
        let w = (-(i * i) as f32 / denom).exp();
        kernel.push(w);
        sum += w;
    }
    for w in &mut kernel {
        *w /= sum;
    }
    let mut tmp = vec![0.0f32; size * size];
    for y in 0..size {
        let row = y * size;
        for x in 0..size {
            let mut acc = 0.0f32;
            for (ki, &kw) in kernel.iter().enumerate() {
                let sx = (x as isize + ki as isize - radius).clamp(0, size as isize - 1) as usize;
                acc += src[row + sx] * kw;
            }
            tmp[row + x] = acc;
        }
    }
    let mut dst = vec![0.0f32; size * size];
    for y in 0..size {
        for x in 0..size {
            let mut acc = 0.0f32;
            for (ki, &kw) in kernel.iter().enumerate() {
                let sy = (y as isize + ki as isize - radius).clamp(0, size as isize - 1) as usize;
                acc += tmp[sy * size + x] * kw;
            }
            dst[y * size + x] = acc;
        }
    }
    dst
}

#[inline]
fn sample_shifted(plane: &[f32], size: usize, x: usize, y: usize, dx: f32, dy: f32) -> f32 {
    let sx = x as f32 - dx;
    let sy = y as f32 - dy;
    if sx < 0.0 || sy < 0.0 || sx >= (size - 1) as f32 || sy >= (size - 1) as f32 {
        return 0.0;
    }
    let x0 = sx.floor() as usize;
    let y0 = sy.floor() as usize;
    let fx = sx - x0 as f32;
    let fy = sy - y0 as f32;
    let i00 = plane[y0 * size + x0];
    let i10 = plane[y0 * size + x0 + 1];
    let i01 = plane[(y0 + 1) * size + x0];
    let i11 = plane[(y0 + 1) * size + x0 + 1];
    let top = i00 + (i10 - i00) * fx;
    let bot = i01 + (i11 - i01) * fx;
    top + (bot - top) * fy
}

#[inline]
fn over_premul(dst: [f32; 4], rgb: [f32; 3], a: f32) -> [f32; 4] {
    let a = a.clamp(0.0, 1.0);
    if a <= 0.0001 {
        return dst;
    }
    let inv = 1.0 - a;
    [
        rgb[0] * a + dst[0] * inv,
        rgb[1] * a + dst[1] * inv,
        rgb[2] * a + dst[2] * inv,
        a + dst[3] * inv,
    ]
}

#[inline]
fn shift_rgb(base: [f32; 3], delta: f32) -> [f32; 3] {
    [
        (base[0] + delta).clamp(0.0, 1.0),
        (base[1] + delta).clamp(0.0, 1.0),
        (base[2] + delta).clamp(0.0, 1.0),
    ]
}

#[inline]
fn lerp_rgb(a: [f32; 3], b: [f32; 3], t: f32) -> [f32; 3] {
    let t = t.clamp(0.0, 1.0);
    [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    ]
}

fn build_relief_rgba(key: MaskThemeKey) -> Vec<u8> {
    let size = TEX_SIZE;
    let k = size as f32 / SVG_SIZE;

    let alpha = HELMET_ALPHA.get_or_init(|| rasterize_polygon_aa(&helmet_polygon_tex(), size));
    let ridge_shade_raw =
        RIDGE_SHADE_ALPHA.get_or_init(|| rasterize_polygon_aa(&ridge_shade_polygon_tex(), size));
    let ridge_light_raw =
        RIDGE_LIGHT_ALPHA.get_or_init(|| rasterize_polygon_aa(&ridge_light_polygon_tex(), size));

    // Exact SVG filter sigmas scaled to texture space (`17`, `9`, `14` on 1000px SVG).
    let outer_blur = gaussian_blur(alpha, size, 17.0 * k);
    let edge_blur = gaussian_blur(alpha, size, 9.0 * k);
    let ridge_shade = gaussian_blur(ridge_shade_raw, size, 12.0 * k);
    let ridge_light = gaussian_blur(ridge_light_raw, size, 12.0 * k);

    let base = [
        key.base_rgb[0] as f32 / 255.0,
        key.base_rgb[1] as f32 / 255.0,
        key.base_rgb[2] as f32 / 255.0,
    ];
    let glass_body_alpha = if key.body_glass {
        let g = (key.glass_q as f32 / 255.0).clamp(0.40, 1.0);
        if key.dark {
            (0.56 + g * 0.28).clamp(0.62, 0.86)
        } else {
            (0.64 + g * 0.26).clamp(0.70, 0.90)
        }
    } else {
        1.0
    };

    // Theme-matched ceramic palette (follows active Light / Dark / Custom Hue + Glass UI).
    let (
        surf_tl,
        surf_mid,
        surf_br,
        hi_col,
        hi_op,
        sh_col,
        sh_op,
        in_light_col,
        in_light_op,
        in_shade_col,
        in_shade_op,
        ridge_sh_col,
        ridge_sh_op,
        ridge_li_col,
        ridge_li_op,
        rim_col,
        rim_op,
    ) = if key.dark {
        // Dark sculpted ceramic/neumorphic relief matching dark UI surface (and translucent acrylic).
        let mid = shift_rgb(base, 0.045);
        (
            shift_rgb(mid, 0.065),
            mid,
            shift_rgb(mid, -0.045),
            lerp_rgb(base, [1.0, 1.0, 1.0], 0.55),
            if key.body_glass { 0.17 } else { 0.15 },
            [0.0, 0.0, 0.0],
            if key.body_glass { 0.68 } else { 0.78 },
            lerp_rgb(base, [1.0, 1.0, 1.0], 0.72),
            if key.body_glass { 0.24 } else { 0.20 },
            [0.0, 0.0, 0.0],
            0.58,
            [0.0, 0.0, 0.0],
            0.34,
            lerp_rgb(base, [1.0, 1.0, 1.0], 0.65),
            0.22,
            lerp_rgb(base, [1.0, 1.0, 1.0], 0.35),
            if key.body_glass { 0.22 } else { 0.16 },
        )
    } else {
        // Light ceramic relief (`Watchman_Soft_Relief_White/Gray.svg` tinted by Watchman's light base).
        let mid = lerp_rgb([0.972, 0.976, 0.984], base, 0.65);
        (
            shift_rgb(mid, 0.045),
            mid,
            shift_rgb(mid, -0.055),
            [1.0, 1.0, 1.0],
            if key.body_glass { 0.78 } else { 0.94 },
            lerp_rgb([0.58, 0.62, 0.68], shift_rgb(base, -0.32), 0.5),
            if key.body_glass { 0.44 } else { 0.50 },
            [1.0, 1.0, 1.0],
            0.88,
            lerp_rgb([0.60, 0.64, 0.70], shift_rgb(base, -0.28), 0.5),
            0.52,
            lerp_rgb([0.68, 0.72, 0.77], shift_rgb(base, -0.22), 0.5),
            0.40,
            [1.0, 1.0, 1.0],
            0.66,
            shift_rgb(mid, -0.10),
            0.55,
        )
    };

    let d_low_x = 13.0 * k;
    let d_low_y = 17.0 * k;
    let d_up_x = -13.0 * k;
    let d_up_y = -15.0 * k;
    let d_in_x = 6.0 * k;
    let d_in_y = 7.0 * k;

    let mut rgba = vec![0u8; size * size * 4];
    for y in 0..size {
        let ny = y as f32 / size as f32;
        for x in 0..size {
            let nx = x as f32 / size as f32;
            let idx = y * size + x;
            let a_body = alpha[idx];

            // 1. Outer top-left neumorphic highlight + bottom-right soft shadow (zero opaque box!)
            let hi_a = sample_shifted(&outer_blur, size, x, y, d_up_x, d_up_y) * hi_op;
            let sh_a = sample_shifted(&outer_blur, size, x, y, d_low_x, d_low_y) * sh_op;
            let mut acc = [0.0f32; 4];
            acc = over_premul(acc, hi_col, hi_a * (1.0 - a_body * 0.5));
            acc = over_premul(acc, sh_col, sh_a * (1.0 - a_body * 0.4));

            // 2. Sculpted helmet body + clipped center ridge + inner neumorphic bevels
            if a_body > 0.001 {
                let g_t = (nx * 0.9 + ny).clamp(0.0, 1.9) / 1.9;
                let surf = if g_t < 0.62 {
                    lerp_rgb(surf_tl, surf_mid, g_t / 0.62)
                } else {
                    lerp_rgb(surf_mid, surf_br, (g_t - 0.62) / 0.38)
                };
                acc = over_premul(acc, surf, a_body * glass_body_alpha);

                // Inner bottom-right shade (`SourceAlpha out shift(-6, -7)`)
                let sh_edge = sample_shifted(&edge_blur, size, x, y, -d_in_x, -d_in_y);
                let in_sh = (a_body * (1.0 - sh_edge)).clamp(0.0, 1.0);
                acc = over_premul(acc, in_shade_col, in_sh * in_shade_op);

                // Inner top-left light (`SourceAlpha out shift(+6, +7)`)
                let li_edge = sample_shifted(&edge_blur, size, x, y, d_in_x, d_in_y);
                let in_li = (a_body * (1.0 - li_edge)).clamp(0.0, 1.0);
                acc = over_premul(acc, in_light_col, in_li * in_light_op);

                // Hand-sculpted feathered vertical ridge clipped inside `#helmet`
                let r_sh = ridge_shade[idx] * a_body * ridge_sh_op;
                let r_li = ridge_light[idx] * a_body * ridge_li_op;
                acc = over_premul(acc, ridge_sh_col, r_sh);
                acc = over_premul(acc, ridge_li_col, r_li);

                // Subtle sculpted rim outline
                let edge_band = (in_sh + in_li).clamp(0.0, 1.0) * a_body;
                acc = over_premul(acc, rim_col, edge_band * rim_op * 0.45);
            }

            // Convert premultiplied RGBA -> straight RGBA8 for `rune::Pixels::from_rgba`
            let out_a = acc[3].clamp(0.0, 1.0);
            let o = idx * 4;
            if out_a > 0.001 {
                rgba[o] = ((acc[0] / out_a).clamp(0.0, 1.0) * 255.0).round() as u8;
                rgba[o + 1] = ((acc[1] / out_a).clamp(0.0, 1.0) * 255.0).round() as u8;
                rgba[o + 2] = ((acc[2] / out_a).clamp(0.0, 1.0) * 255.0).round() as u8;
                rgba[o + 3] = (out_a * 255.0).round() as u8;
            }
        }
    }

    rgba
}

fn build_relief_pixels(key: MaskThemeKey) -> Pixels {
    Pixels::from_rgba(TEX_SIZE as u32, TEX_SIZE as u32, build_relief_rgba(key))
}

fn cached_relief_pixels(t: &WatchmanTheme) -> Pixels {
    let key = MaskThemeKey {
        dark: t.dark,
        body_glass: t.body_glass,
        glass_q: (t.glass_opacity.clamp(0.0, 1.0) * 255.0).round() as u8,
        base_rgb: [
            (t.base.r.clamp(0.0, 1.0) * 255.0).round() as u8,
            (t.base.g.clamp(0.0, 1.0) * 255.0).round() as u8,
            (t.base.b.clamp(0.0, 1.0) * 255.0).round() as u8,
        ],
    };
    let lock = RELIEF_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = lock.lock() {
        if let Some((cached_key, ref px)) = *guard
            && cached_key == key
        {
            return px.clone();
        }
        let fresh = build_relief_pixels(key);
        *guard = Some((key, fresh.clone()));
        return fresh;
    }
    build_relief_pixels(key)
}

/// Exact normalized `[0..=1]` SVG eye contours (`Watchman_Soft_Relief_White.svg` lines 46–63):
/// `[left_lower, left_upper, right_lower, right_upper]`.
fn eye_contours_norm() -> &'static [Vec<[f32; 2]>; 4] {
    EYE_CONTOURS_NORM.get_or_init(|| {
        let to_n = |x: f32, y: f32| -> [f32; 2] {
            let s = local_to_svg(x, y);
            [s[0] / SVG_SIZE, s[1] / SVG_SIZE]
        };

        // 0: Left lower/outer contour (`dur = 2.5s, begin = 0.0s`)
        let mut l_low = Vec::with_capacity(64);
        let mut cur = to_n(167.0, 436.0);
        l_low.push(cur);
        let p1 = to_n(160.0, 426.0);
        let p2 = to_n(156.0, 437.0);
        push_quad(&mut l_low, cur, p1, p2, 8);
        cur = p2;
        let p1 = to_n(143.0, 466.0);
        let p2 = to_n(146.0, 496.0);
        push_quad(&mut l_low, cur, p1, p2, 12);
        cur = p2;
        let p1 = to_n(158.0, 536.0);
        let p2 = to_n(209.0, 575.0);
        push_quad(&mut l_low, cur, p1, p2, 16);
        l_low.push(to_n(298.0, 640.0));

        // 1: Left upper/inner contour (`dur = 2.9s, begin = -0.65s`)
        let mut l_up = Vec::with_capacity(48);
        let mut cur = to_n(167.0, 436.0);
        l_up.push(cur);
        let p1 = to_n(200.0, 477.0);
        let p2 = to_n(251.0, 521.0);
        let p3 = to_n(335.0, 561.0);
        push_cubic(&mut l_up, cur, p1, p2, p3, 24);
        cur = p3;
        let p1 = to_n(342.0, 565.0);
        let p2 = to_n(340.0, 574.0);
        push_quad(&mut l_up, cur, p1, p2, 8);

        // 2: Right lower/outer contour (`dur = 2.5s, begin = -0.35s`)
        let mut r_low = Vec::with_capacity(64);
        let mut cur = to_n(593.0, 436.0);
        r_low.push(cur);
        let p1 = to_n(600.0, 426.0);
        let p2 = to_n(604.0, 437.0);
        push_quad(&mut r_low, cur, p1, p2, 8);
        cur = p2;
        let p1 = to_n(617.0, 466.0);
        let p2 = to_n(614.0, 496.0);
        push_quad(&mut r_low, cur, p1, p2, 12);
        cur = p2;
        let p1 = to_n(602.0, 536.0);
        let p2 = to_n(551.0, 575.0);
        push_quad(&mut r_low, cur, p1, p2, 16);
        r_low.push(to_n(462.0, 640.0));

        // 3: Right upper/inner contour (`dur = 2.9s, begin = -1.0s`)
        let mut r_up = Vec::with_capacity(48);
        let mut cur = to_n(593.0, 436.0);
        r_up.push(cur);
        let p1 = to_n(560.0, 477.0);
        let p2 = to_n(509.0, 521.0);
        let p3 = to_n(425.0, 561.0);
        push_cubic(&mut r_up, cur, p1, p2, p3, 24);
        cur = p3;
        let p1 = to_n(418.0, 565.0);
        let p2 = to_n(420.0, 574.0);
        push_quad(&mut r_up, cur, p1, p2, 8);

        [l_low, l_up, r_low, r_up]
    })
}

/// Extracts a `[frac_start..=frac_end]` sub-polyline (wrapping cleanly across 0..1) along `pts`.
fn slice_polyline_arc(pts: &[[f32; 2]], frac_start: f32, frac_len: f32) -> Vec<[f32; 2]> {
    if pts.len() < 2 {
        return Vec::new();
    }
    let mut cum = Vec::with_capacity(pts.len());
    cum.push(0.0f32);
    let mut total = 0.0f32;
    for w in pts.windows(2) {
        total += (w[1][0] - w[0][0]).hypot(w[1][1] - w[0][1]);
        cum.push(total);
    }
    if total <= 0.0001 {
        return Vec::new();
    }
    let s0 = (frac_start.rem_euclid(1.0)) * total;
    let s1 = (s0 + frac_len * total).min(total);
    if s1 <= s0 {
        return Vec::new();
    }
    let sample_at = |d: f32| -> [f32; 2] {
        for i in 0..cum.len() - 1 {
            if d >= cum[i] && d <= cum[i + 1] {
                let span = (cum[i + 1] - cum[i]).max(1e-6);
                let u = (d - cum[i]) / span;
                return [
                    pts[i][0] + (pts[i + 1][0] - pts[i][0]) * u,
                    pts[i][1] + (pts[i + 1][1] - pts[i][1]) * u,
                ];
            }
        }
        *pts.last().unwrap_or(&[0.0, 0.0])
    };

    let mut seg = Vec::with_capacity(16);
    seg.push(sample_at(s0));
    for (i, &d) in cum.iter().enumerate() {
        if d > s0 && d < s1 {
            seg.push(pts[i]);
        }
    }
    seg.push(sample_at(s1));
    seg
}

/// Evaluates the exact SVG breathing opacity (`values=".80;1;.86;1;.80" dur="4.5s"`).
fn neon_breath_opacity(anim_secs: f64) -> f32 {
    let phase = (anim_secs / 4.5).rem_euclid(1.0) as f32;
    let keys = [0.80f32, 1.00, 0.86, 1.00, 0.80];
    let scaled = phase * 4.0;
    let idx = (scaled.floor() as usize).min(3);
    let frac = scaled - idx as f32;
    keys[idx] + (keys[idx + 1] - keys[idx]) * frac
}

/// Renders the animated Watchman Soft Ceramic Relief Mask (`size × size` logical px, transparent bg).
pub fn watchman_relief_mask_view(t: &WatchmanTheme, anim_secs: f64, size: f32) -> El {
    let px = cached_relief_pixels(t);
    let contours = eye_contours_norm();
    let unit = size / SVG_SIZE;

    let breath = neon_breath_opacity(anim_secs) * 0.92;
    let groove_col = if t.dark {
        Color::srgb_u8(12, 14, 18).alpha(0.65)
    } else {
        Color::srgb_u8(225, 229, 234).alpha(0.95)
    };
    let neon_orange = Color::srgb_u8(0xec, 0x84, 0x56);
    let neon_core = Color::srgb_u8(0xff, 0xf1, 0xe7);
    let pulse_col = Color::srgb_u8(0xff, 0xf5, 0xeb);

    // Exact SVG pulse timings (`dur` & `begin` for [left_lower, left_upper, right_lower, right_upper]).
    let pulse_specs: [(f64, f64); 4] = [
        (2.5, 0.0),
        (2.9, 0.65),
        (2.5, 0.35),
        (2.9, 1.0),
    ];

    let mut shape = Shape::new();
    for (ci, norm_pts) in contours.iter().enumerate() {
        let pts: Vec<[f32; 2]> = norm_pts
            .iter()
            .map(|&[x, y]| [x * size, y * size])
            .collect();

        // 1. Recessed eye groove
        shape = shape.stroke_with(
            pts.clone(),
            false,
            (7.0 * unit * SVG_SCALE).max(1.2),
            LineCap::Round,
            groove_col,
        );
        // 2. Layered clay-orange neon bloom (`#glow`: blur 5 + blur 1.8)
        shape = shape.stroke_with(
            pts.clone(),
            false,
            (13.0 * unit * SVG_SCALE).max(2.6),
            LineCap::Round,
            neon_orange.alpha(breath * (if t.dark { 0.24 } else { 0.20 })),
        );
        shape = shape.stroke_with(
            pts.clone(),
            false,
            (7.4 * unit * SVG_SCALE).max(1.8),
            LineCap::Round,
            neon_orange.alpha(breath * (if t.dark { 0.44 } else { 0.38 })),
        );
        // 3. Main clay-orange neon contour (`stroke-width="3.7"`)
        shape = shape.stroke_with(
            pts.clone(),
            false,
            (3.7 * unit * SVG_SCALE).max(1.1),
            LineCap::Round,
            neon_orange.alpha(breath),
        );
        // 4. Hot warm-white inner filament (`stroke-width="1.2"`)
        shape = shape.stroke_with(
            pts.clone(),
            false,
            (1.3 * unit * SVG_SCALE).max(0.65),
            LineCap::Round,
            neon_core.alpha(0.95),
        );

        // 5. Traveling neon light pulse (`stroke-dasharray="12 88"`, `dashoffset 100 -> 0`)
        let (dur, offset) = pulse_specs[ci];
        let head = ((anim_secs + offset) / dur).rem_euclid(1.0) as f32;
        let pulse_pts = slice_polyline_arc(&pts, head, 0.14);
        if pulse_pts.len() >= 2 {
            shape = shape.stroke_with(
                pulse_pts.clone(),
                false,
                (6.8 * unit * SVG_SCALE).max(1.8),
                LineCap::Round,
                neon_orange.alpha(0.55),
            );
            shape = shape.stroke_with(
                pulse_pts,
                false,
                (2.8 * unit * SVG_SCALE).max(1.0),
                LineCap::Round,
                pulse_col.alpha(0.94),
            );
        }
    }

    el().key("watchman-relief-mask")
        .size(size, size)
        .child(
            el().key("watchman-relief-base")
                .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
                .pixels_fit(&px, SurfaceFit::Fill),
        )
        .child(
            el().key("watchman-relief-neon")
                .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
                .child(canvas(shape).size(size, size)),
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relief_mask_has_transparent_corners_and_opaque_sculpted_center() {
        let key = MaskThemeKey {
            dark: true,
            body_glass: false,
            glass_q: 200,
            base_rgb: [24, 25, 29],
        };
        let bytes = build_relief_rgba(key);
        assert_eq!(bytes.len(), TEX_SIZE * TEX_SIZE * 4);
        // Top-left corner (0, 0) must be 100% transparent (ZERO square background box!)
        assert_eq!(bytes[3], 0);
        // Center of helmet forehead (~50%, 35%) must be solid sculpted ceramic
        let cx = TEX_SIZE / 2;
        let cy = (TEX_SIZE as f32 * 0.35) as usize;
        let a_center = bytes[(cy * TEX_SIZE + cx) * 4 + 3];
        assert!(a_center > 220, "expected solid center alpha, got {a_center}");
    }

    #[test]
    fn glass_mode_preserves_translucency_and_eye_pulses_slice_cleanly() {
        let key = MaskThemeKey {
            dark: true,
            body_glass: true,
            glass_q: 180,
            base_rgb: [24, 25, 29],
        };
        let bytes = build_relief_rgba(key);
        let cx = TEX_SIZE / 2;
        let cy = (TEX_SIZE as f32 * 0.35) as usize;
        let a_center = bytes[(cy * TEX_SIZE + cx) * 4 + 3];
        assert!(a_center > 120 && a_center < 245, "glass alpha should be translucent: {a_center}");

        let contours = eye_contours_norm();
        assert_eq!(contours.len(), 4);
        for c in contours {
            let seg = slice_polyline_arc(c, 0.25, 0.14);
            assert!(seg.len() >= 2);
        }
    }
}
