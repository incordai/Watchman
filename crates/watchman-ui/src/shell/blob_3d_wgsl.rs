//! Exact 1:1 WGSL port of `D:\Projects\watchman\src\features\voice\ui\blob\expressiveBlobShaders.ts`
//! (Sumit's Three.js Expressive 3D Avatar: Head/Orb + Torso + Instanced Razor-Slender Needle Spikes
//! + Micro-Dot Halftone Lattice + Glowing SDF Eyes + 4-Color Simplex Noise Aurora Flow).
//!
//! Includes a tiny blit shader to composite the offscreen depth-buffered 3D scene cleanly onto
//! Rune's `El::effect(BLOB_3D_MARK)` slot with full premultiplied alpha transparency.

#![forbid(unsafe_code)]

pub const EXPRESSIVE_BLOB_3D_WGSL: &str = r#"
const PI: f32 = 3.14159265359;

struct BlobUniforms {
    proj: mat4x4<f32>,
    // [time, wave_time, flow_time, morph]
    times: vec4<f32>,
    // [body_spikes, spike_gain, spike_droop, crown_spikes]
    spikes_a: vec4<f32>,
    // [jaw_spikes, deflated_sag, bloom, is_torso]
    spikes_b: vec4<f32>,
    // [head_scale_x, head_scale_y, head_drop, shoulder_lift]
    sculpt: vec4<f32>,
    // [head_rot.xyz, bounce_y]
    head_rot_bounce: vec4<f32>,
    // [orb_rot.xyz, group_scale]
    orb_rot_scale: vec4<f32>,
    // [cam_x, cam_y, cam_z, eye_size]
    cam_eye: vec4<f32>,
    // [eye_look_x, eye_look_y, blink, _pad]
    eye_ctrl: vec4<f32>,
    // linear RGB colors (matching THREE.Color)
    color1: vec4<f32>,
    color2: vec4<f32>,
    color3: vec4<f32>,
    color4: vec4<f32>,
    // [rx, ry, tilt, brow_cut]
    left_eye_a: vec4<f32>,
    // [rx, ry, tilt, brow_cut]
    right_eye_a: vec4<f32>,
    // [left_smile, left_yoff, right_smile, right_yoff]
    eyes_b: vec4<f32>,
};

@group(0) @binding(0)
var<uniform> u: BlobUniforms;

// Exact GLSL smoothstep semantics for both ascending (e0 < e1) and descending (e0 > e1) edges.
fn ss(e0: f32, e1: f32, x: f32) -> f32 {
    let t = clamp((x - e0) / (e1 - e0), 0.0, 1.0);
    return t * t * (3.0 - 2.0 * t);
}

fn glsl_mod(x: f32, y: f32) -> f32 {
    return x - y * floor(x / y);
}

// Exact GLSL `mat2(c, -s, s, c)` column-major layout: col0 = (c, -s), col1 = (s, c).
fn rot2(a: f32) -> mat2x2<f32> {
    let s = sin(a);
    let c = cos(a);
    return mat2x2<f32>(vec2<f32>(c, -s), vec2<f32>(s, c));
}

// ============================================================================
// SHARED: SILKY CONTINUOUS SPIKE WAVE (Uses integrated uWaveTime — zero flash!)
// ============================================================================
fn eval_spike_wave(pos: vec3<f32>, wave_time: f32, morph: f32, spike_gain: f32) -> f32 {
    let wave_dir = normalize(vec3<f32>(
        cos(wave_time * 0.22) * 0.72,
        0.68 + 0.22 * sin(wave_time * 0.17),
        sin(wave_time * 0.19) * 0.42,
    ));
    let phase = dot(pos, wave_dir) * 1.55 - wave_time * 1.15;
    let band = ss(-0.55, 0.78, sin(phase));
    let bust_wave = pow(band, 1.25) * spike_gain;

    let orb_band = 0.5 + 0.5 * sin(dot(pos, vec3<f32>(0.35, 0.92, 0.22)) * 3.8 - wave_time * 2.4);
    let orb_wave = mix(0.24, 2.05, pow(orb_band, 1.65));

    return mix(bust_wave, orb_wave, morph);
}

// ============================================================================
// SHARED: SIMPLEX 3D NOISE & 4-COLOR AURORA FLOW
// ============================================================================
fn mod289_3(x: vec3<f32>) -> vec3<f32> { return x - floor(x * (1.0 / 289.0)) * 289.0; }
fn mod289_4(x: vec4<f32>) -> vec4<f32> { return x - floor(x * (1.0 / 289.0)) * 289.0; }
fn permute4(x: vec4<f32>) -> vec4<f32> { return mod289_4(((x * 34.0) + 1.0) * x); }
fn taylor_inv_sqrt(r: vec4<f32>) -> vec4<f32> { return 1.79284291400159 - 0.85373472095314 * r; }

fn snoise(v: vec3<f32>) -> f32 {
    let C = vec2<f32>(1.0 / 6.0, 1.0 / 3.0);
    let D = vec4<f32>(0.0, 0.5, 1.0, 2.0);
    var i = floor(v + dot(v, C.yyy));
    let x0 = v - i + dot(i, C.xxx);
    let g = step(x0.yzx, x0.xyz);
    let l = 1.0 - g;
    let i1 = min(g.xyz, l.zxy);
    let i2 = max(g.xyz, l.zxy);
    let x1 = x0 - i1 + C.xxx;
    let x2 = x0 - i2 + C.yyy;
    let x3 = x0 - D.yyy;
    i = mod289_3(i);
    let p = permute4(
        permute4(
            permute4(i.z + vec4<f32>(0.0, i1.z, i2.z, 1.0))
                + i.y + vec4<f32>(0.0, i1.y, i2.y, 1.0)
        )
            + i.x + vec4<f32>(0.0, i1.x, i2.x, 1.0)
    );
    let n_ = 0.142857142857;
    let ns = n_ * D.wyz - D.xzx;
    let j = p - 49.0 * floor(p * ns.z * ns.z);
    let x_ = floor(j * ns.z);
    let y_ = floor(j - 7.0 * x_);
    let x = x_ * ns.x + ns.yyyy;
    let y = y_ * ns.x + ns.yyyy;
    let h = 1.0 - abs(x) - abs(y);
    let b0 = vec4<f32>(x.xy, y.xy);
    let b1 = vec4<f32>(x.zw, y.zw);
    let s0 = floor(b0) * 2.0 + 1.0;
    let s1 = floor(b1) * 2.0 + 1.0;
    let sh = -step(h, vec4<f32>(0.0));
    let a0 = b0.xzyw + s0.xzyw * sh.xxyy;
    let a1 = b1.xzyw + s1.xzyw * sh.zzww;
    var p0 = vec3<f32>(a0.xy, h.x);
    var p1 = vec3<f32>(a0.zw, h.y);
    var p2 = vec3<f32>(a1.xy, h.z);
    var p3 = vec3<f32>(a1.zw, h.w);
    let norm = taylor_inv_sqrt(vec4<f32>(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
    p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
    var m = max(0.6 - vec4<f32>(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), vec4<f32>(0.0));
    m = m * m;
    return 42.0 * dot(m * m, vec4<f32>(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}

fn compute_aura_color(
    pos: vec3<f32>,
    flow_time: f32,
    c1: vec3<f32>,
    c2: vec3<f32>,
    c3: vec3<f32>,
    c4: vec3<f32>,
    crown_highlight: f32,
) -> vec3<f32> {
    let p = pos * 0.56;
    let n1 = snoise(p + vec3<f32>(flow_time * 0.30, -flow_time * 0.22, flow_time * 0.18));
    let n2 = snoise(p * 1.1 + vec3<f32>(-flow_time * 0.20, flow_time * 0.25, 2.8));
    let n3 = snoise(p * 0.82 + vec3<f32>(4.1, flow_time * 0.16, -flow_time * 0.24));

    let w_crown = ss(0.46, 1.24, pos.y + n1 * 0.36 - pos.x * 0.18);
    let w_shoulders = ss(-0.38, -1.18, pos.y + n2 * 0.34 - abs(pos.x) * 0.18);
    let w_accent = ss(0.08, 0.78, n3 * 0.56 + abs(pos.x) * 0.34 + ss(0.62, 1.28, pos.y) * 0.26);

    var col = c1;
    col = mix(col, c2, w_crown * 0.86);
    col = mix(col, c4, w_accent * 0.58);
    col = mix(col, c3, w_shoulders * 0.85);

    let outer_shoulder = ss(0.45, 1.22, abs(pos.x)) * ss(-0.32, -1.05, pos.y);
    col = mix(col, c4, outer_shoulder * 0.52);

    col = mix(col, c4, clamp(crown_highlight * 1.25, 0.0, 0.92));
    return col;
}

fn linear_to_srgb(x: vec3<f32>) -> vec3<f32> {
    let v = clamp(x, vec3<f32>(0.0), vec3<f32>(1.0));
    return select(1.055 * pow(v, vec3<f32>(1.0 / 2.4)) - 0.055, v * 12.92, v <= vec3<f32>(0.0031308));
}

// ============================================================================
// SHARED: SOFT SCULPTED HEAD/ORB + NECK/SHOULDERS GEOMETRY
// ============================================================================
fn eval_head_surface(uv: vec2<f32>) -> vec4<f32> {
    let time = u.times.x;
    let morph = u.times.w;
    let crown_spikes = u.spikes_a.w;
    let deflated_sag = u.spikes_b.y;
    let head_scale = u.sculpt.xy;
    let head_drop = u.sculpt.z;
    let head_rot = u.head_rot_bounce.xyz;
    let bounce_y = u.head_rot_bounce.w;
    let orb_rot = u.orb_rot_scale.xyz;

    let theta = (uv.x - 0.5) * 2.0 * PI;
    let phi = clamp(1.0 - uv.y, 0.002, 0.998) * PI;

    let c = cos(phi);
    let s = sin(phi);

    let ry = mix(0.71, 0.66, ss(-0.45, 0.45, c)) * head_scale.y;
    let jaw_taper = mix(0.76, 1.03, ss(-0.92, 0.32, c));
    let cheek_soft = 1.0 + 0.04 * ss(-0.6, 0.2, c) * ss(0.75, 0.0, c);

    let rx = 0.56 * jaw_taper * cheek_soft * head_scale.x;
    let rz = 0.58 * mix(0.80, 1.02, ss(-0.92, 0.32, c)) * mix(1.0, head_scale.x, 0.5);

    let chin_push = 0.068 * ss(0.25, -0.78, c) * ss(-1.0, -0.52, c);
    let nape_tuck = -0.055 * ss(0.15, -0.82, c) * ss(0.2, -0.75, cos(theta));

    var head_local = vec3<f32>(
        rx * s * sin(theta),
        ry * c,
        rz * s * cos(theta) + chin_push + nape_tuck,
    );

    var crown_amt: f32 = 0.0;
    if (crown_spikes > 0.001) {
        let dir = normalize(head_local + vec3<f32>(0.0, 0.0001, 0.0));
        let ridge_mask = ss(0.66, 0.93, dir.y) * ss(0.50, 0.05, abs(dir.z));
        let tufts = pow(max(0.0, 0.5 + 0.5 * cos(dir.x * 17.5)), 2.8);
        let sub_tufts = pow(max(0.0, 0.5 + 0.5 * sin(dir.x * 26.0 + dir.z * 9.0)), 3.5);
        let spk = ridge_mask * (tufts * 0.21 + sub_tufts * 0.08) * crown_spikes * (1.0 - morph);
        let flicker = 1.0 + 0.05 * sin(time * 7.0 + dir.x * 10.0);
        head_local += vec3<f32>(dir.x * 0.42, 1.0, dir.z * 0.22) * spk * flicker;
        crown_amt = clamp(spk * 4.5, 0.0, 1.0);
    }

    if (deflated_sag > 0.001) {
        let chin_zone = ss(-0.55, -0.92, c) * ss(-0.05, 0.5, cos(theta));
        let lobes = 0.5 + 0.5 * sin(theta * 5.0 + sin(time * 1.2) * 0.25);
        let sag = chin_zone * (0.024 + 0.04 * lobes) * deflated_sag * (1.0 - morph);
        head_local.y -= sag;
        head_local.z += sag * 0.35;
    }

    var head_bust = head_local + vec3<f32>(0.0, 0.64 + head_drop, 0.06);
    let pivot = vec3<f32>(0.0, 0.08 + head_drop * 0.4, -0.02);
    var hp = head_bust - pivot;
    let hp_xy = rot2(head_rot.z) * hp.xy;
    hp = vec3<f32>(hp_xy.x, hp_xy.y, hp.z);
    let hp_yz = rot2(-head_rot.x) * hp.yz;
    hp = vec3<f32>(hp.x, hp_yz.x, hp_yz.y);
    let hp_xz = rot2(head_rot.y) * hp.xz;
    hp = vec3<f32>(hp_xz.x, hp.y, hp_xz.y);
    head_bust = hp + pivot;
    head_bust.y += bounce_y;

    let r_orb = 0.64;
    let orb_breath = 1.0 + 0.026 * sin(time * 2.8 + phi * 2.0);
    var orb_pos = vec3<f32>(
        r_orb * s * sin(theta) * orb_breath,
        r_orb * c / orb_breath,
        r_orb * s * cos(theta),
    );
    let op_xy = rot2(orb_rot.z) * orb_pos.xy;
    orb_pos = vec3<f32>(op_xy.x, op_xy.y, orb_pos.z);
    let op_yz = rot2(-orb_rot.x) * orb_pos.yz;
    orb_pos = vec3<f32>(orb_pos.x, op_yz.x, op_yz.y);
    let op_xz = rot2(orb_rot.y) * orb_pos.xz;
    orb_pos = vec3<f32>(op_xz.x, orb_pos.y, op_xz.y);
    orb_pos.y += 0.22 + bounce_y * 1.55 + sin(time * 2.6) * 0.055;

    let final_pos = mix(head_bust, orb_pos, morph);
    return vec4<f32>(final_pos, crown_amt);
}

fn eval_head_normal(uv: vec2<f32>) -> vec3<f32> {
    let eps = 0.005;
    let p0 = eval_head_surface(uv).xyz;
    let pu = eval_head_surface(vec2<f32>(uv.x + eps, uv.y)).xyz;
    let dv = select(eps, -eps, uv.y > 0.985);
    let pv = eval_head_surface(vec2<f32>(uv.x, uv.y + dv)).xyz;
    let du_vec = pu - p0;
    let dv_vec = select(p0 - pv, pv - p0, dv > 0.0);
    let n = cross(du_vec, dv_vec);
    let len = length(n);
    return select(vec3<f32>(0.0, 1.0, 0.0), n / len, len > 0.00001);
}

fn eval_torso_surface(uv: vec2<f32>) -> vec3<f32> {
    let morph = u.times.w;
    let head_drop = u.sculpt.z;
    let shoulder_lift = u.sculpt.w;
    let head_rot = u.head_rot_bounce.xyz;
    let bounce_y = u.head_rot_bounce.w;

    let theta = (uv.x - 0.5) * 2.0 * PI;
    let v = clamp(uv.y, 0.0, 1.0);

    let y = mix(-1.72, 0.28 + head_drop * 0.5, v);
    let neck_waist = 0.265 + 0.032 * ss(-0.18, 0.26, y);

    let sh_curve = ss(-0.22, -1.16, y);
    let sh_profile = pow(max(0.0001, sh_curve), 0.72);

    let rx = neck_waist + 1.04 * sh_profile + 0.025 * ss(-1.15, -1.72, y);
    let rz = (0.25 + 0.025 * ss(-0.18, 0.26, y))
        + 0.20 * pow(max(0.0001, ss(-0.28, -1.25, y)), 0.78);

    let sx = sin(theta);
    let cz = cos(theta);
    let shoulder_round = 1.0 + 0.04 * sh_profile * (1.0 - abs(sx));
    let z_neck_shift = mix(0.02, -0.04, ss(-0.75, 0.15, y));

    let sh_lift_offset = shoulder_lift * ss(0.15, 0.85, sh_profile) * (1.0 - ss(-1.35, -1.72, y));

    var torso_pos = vec3<f32>(
        rx * sx,
        y + sh_lift_offset,
        rz * cz * shoulder_round + z_neck_shift,
    );

    let neck_flex = ss(-0.92, 0.22, y);
    let rot_factor = mix(0.08, 0.34, neck_flex);
    let pivot = vec3<f32>(0.0, -0.82, -0.02);
    var tp = torso_pos - pivot;
    let tp_xy = rot2(head_rot.z * rot_factor) * tp.xy;
    tp = vec3<f32>(tp_xy.x, tp_xy.y, tp.z);
    let tp_yz = rot2(-head_rot.x * rot_factor * 0.7) * tp.yz;
    tp = vec3<f32>(tp.x, tp_yz.x, tp_yz.y);
    let tp_xz = rot2(head_rot.y * rot_factor) * tp.xz;
    tp = vec3<f32>(tp_xz.x, tp.y, tp_xz.y);
    torso_pos = tp + pivot;
    torso_pos.y += bounce_y * mix(0.15, 0.5, neck_flex);

    let orb_tuck = vec3<f32>(0.0, 0.22, 0.0) + (torso_pos - vec3<f32>(0.0, 0.22, 0.0)) * 0.16;
    return mix(torso_pos, orb_tuck, ss(0.0, 0.85, morph));
}

fn eval_torso_normal(uv: vec2<f32>) -> vec3<f32> {
    let eps = 0.006;
    let p0 = eval_torso_surface(uv);
    let pu = eval_torso_surface(vec2<f32>(uv.x + eps, uv.y));
    let dv = select(eps, -eps, uv.y > 0.985);
    let pv = eval_torso_surface(vec2<f32>(uv.x, uv.y + dv));
    let du_vec = pu - p0;
    let dv_vec = select(p0 - pv, pv - p0, dv > 0.0);
    let n = cross(du_vec, dv_vec);
    let len = length(n);
    return select(vec3<f32>(0.0, 0.0, 1.0), n / len, len > 0.00001);
}

// ============================================================================
// HEAD & TORSO VERTEX + SHARED BODY FRAGMENT SHADER
// ============================================================================
struct BodyVsOut {
    @builtin(position) clip_pos: vec4<f32>,
    @location(0) v_normal: vec3<f32>,
    @location(1) v_world_pos: vec3<f32>,
    @location(2) v_local_pos: vec3<f32>,
    @location(3) v_head_angles: vec2<f32>,
    @location(4) v_surf_uv: vec2<f32>,
    @location(5) v_crown: f32,
};

@vertex
fn vs_head(@location(0) uv: vec2<f32>) -> BodyVsOut {
    let theta = (uv.x - 0.5) * 2.0 * PI;
    let phi = clamp(1.0 - uv.y, 0.002, 0.998) * PI;
    let res = eval_head_surface(uv);
    let norm = eval_head_normal(uv);
    let wp = res.xyz * u.orb_rot_scale.w;
    let view_pos = wp - u.cam_eye.xyz;

    var out: BodyVsOut;
    out.v_head_angles = vec2<f32>(theta, phi);
    out.v_surf_uv = uv;
    out.v_local_pos = res.xyz;
    out.v_crown = res.w;
    out.v_normal = normalize(norm);
    out.v_world_pos = wp;
    out.clip_pos = u.proj * vec4<f32>(view_pos, 1.0);
    return out;
}

@vertex
fn vs_torso(@location(0) uv: vec2<f32>) -> BodyVsOut {
    let pos = eval_torso_surface(uv);
    let norm = eval_torso_normal(uv);
    let wp = pos * u.orb_rot_scale.w;
    let view_pos = wp - u.cam_eye.xyz;

    var out: BodyVsOut;
    out.v_head_angles = vec2<f32>(99.0, 99.0);
    out.v_surf_uv = uv;
    out.v_local_pos = pos;
    out.v_crown = 0.0;
    out.v_normal = normalize(norm);
    out.v_world_pos = wp;
    out.clip_pos = u.proj * vec4<f32>(view_pos, 1.0);
    return out;
}

fn f_smin(a: f32, b: f32, k: f32) -> f32 {
    let h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
    return mix(b, a, h) - k * h * (1.0 - h);
}

fn f_smax(a: f32, b: f32, k: f32) -> f32 {
    return -f_smin(-a, -b, k);
}

fn eval_eye_sdf(p_in: vec2<f32>, eye_a: vec4<f32>, eye_b: vec2<f32>, eye_scale: f32, blink: f32) -> f32 {
    let p = rot2(eye_a.z) * p_in;
    let open_y = mix(1.0, 0.10, blink);
    let sz = vec2<f32>(
        eye_a.x * eye_scale * mix(1.0, 1.12, blink),
        max(0.011, eye_a.y * eye_scale * open_y),
    );
    var d = (length(p / sz) - 1.0) * min(sz.x, sz.y);

    let brow_cut = eye_a.w;
    if (brow_cut > 0.001) {
        let top_y = sz.y * (1.0 - brow_cut * 0.94 * open_y);
        d = f_smax(d, p.y - top_y, 0.014 * eye_scale);
    }

    let smile = eye_b.x;
    if (smile > 0.001) {
        let nx = p.x / max(0.001, sz.x);
        let base_y = -sz.y * (1.0 - smile * 1.12);
        let curve_drop = sz.y * (0.76 * smile) * nx * nx;
        let cheek_line = (base_y - curve_drop) - p.y;
        d = f_smax(d, cheek_line * ss(0.35, 0.0, blink), 0.016 * eye_scale);
    }
    return d;
}

@fragment
fn fs_body(in: BodyVsOut) -> @location(0) vec4<f32> {
    let wave_time = u.times.y;
    let flow_time = u.times.z;
    let morph = u.times.w;
    let body_spikes = u.spikes_a.x;
    let spike_gain = u.spikes_a.y;
    let jaw_spikes = u.spikes_b.x;
    let bloom = u.spikes_b.z;
    let is_torso = u.spikes_b.w;
    let eye_size = u.cam_eye.w;
    let eye_look = u.eye_ctrl.xy;
    let blink = u.eye_ctrl.z;

    let N = normalize(in.v_normal);
    let V = normalize(u.cam_eye.xyz - in.v_world_pos);
    let L = normalize(vec3<f32>(0.24, 0.56, 0.86));

    let base_col = compute_aura_color(
        in.v_local_pos,
        flow_time,
        u.color1.rgb,
        u.color2.rgb,
        u.color3.rgb,
        u.color4.rgb,
        in.v_crown,
    );

    let diff = dot(N, L) * 0.5 + 0.5;
    var shade = mix(0.89, 1.05, diff);

    if (is_torso > 0.5) {
        let chin_shadow = ss(-0.32, 0.14, in.v_local_pos.y) * ss(-0.22, 0.24, in.v_local_pos.z);
        shade *= mix(1.0, 0.88, chin_shadow * (1.0 - morph));
    }

    let fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.5);
    var col = base_col * shade;
    col = mix(col, vec3<f32>(1.0), fresnel * (0.24 + bloom * 0.45) + bloom * 0.16);

    // --- REFINED MICRO-DOT HALFTONE LATTICE ---
    let wave = eval_spike_wave(in.v_local_pos, wave_time, morph, spike_gain);
    let jaw_band = ss(-0.48, -0.04, in.v_local_pos.y) * ss(0.26, -0.06, in.v_local_pos.y);
    let wave_strength = clamp(wave * body_spikes * (1.0 + jaw_spikes * jaw_band * 0.45), 0.0, 1.15);

    if (wave_strength > 0.025) {
        var grid_uv: vec2<f32>;
        var aspect_fix: f32 = 1.0;
        var pole_fade: f32 = 1.0;
        var dot_opacity: f32 = 0.44;
        var max_dot_r: f32 = 0.27;

        if (is_torso < 0.5) {
            let sin_phi = max(0.22, sin(in.v_head_angles.y));
            grid_uv = vec2<f32>(in.v_surf_uv.x * 96.0, in.v_surf_uv.y * 62.0);
            aspect_fix = sin_phi;
            pole_fade = ss(0.06, 0.24, sin(in.v_head_angles.y));
            dot_opacity = 0.46;
            max_dot_r = 0.28;
        } else {
            grid_uv = vec2<f32>(in.v_surf_uv.x * 116.0, in.v_surf_uv.y * 124.0);
            let sh_w = ss(-0.22, -1.16, in.v_local_pos.y);
            aspect_fix = mix(0.88, 2.15, sh_w);
            pole_fade = ss(-1.52, -0.65, in.v_local_pos.y);
            dot_opacity = 0.34;
            max_dot_r = 0.25;
        }

        let row_idx = floor(grid_uv.y);
        grid_uv.x += glsl_mod(row_idx, 2.0) * 0.5;

        var cell = fract(grid_uv) - vec2<f32>(0.5);
        cell.x *= aspect_fix;
        let dist = length(cell);

        let dot_r = clamp(wave_strength * max_dot_r, 0.0, max_dot_r);
        var dot_mask = ss(dot_r + 0.11, dot_r - 0.05, dist);
        dot_mask *= ss(0.04, 0.28, wave_strength) * pole_fade;

        if (is_torso < 0.5 && cos(in.v_head_angles.x) > 0.0) {
            let eye_sep = mix(0.31, 0.35, morph);
            let eye_phi = mix(1.48, 1.50, morph);
            let aspect = sin(eye_phi);
            let d_eye_l = length(vec2<f32>((in.v_head_angles.x - (eye_sep + eye_look.x)) * aspect, in.v_head_angles.y - (eye_phi - eye_look.y)));
            let d_eye_r = length(vec2<f32>((in.v_head_angles.x - (-eye_sep + eye_look.x)) * aspect, in.v_head_angles.y - (eye_phi - eye_look.y)));
            dot_mask *= ss(0.18 * eye_size, 0.44 * eye_size, min(d_eye_l, d_eye_r));
        }

        let dot_col = mix(col * 1.12 + vec3<f32>(0.05), vec3<f32>(1.0), 0.48);
        col = mix(col, dot_col, dot_mask * dot_opacity);
    }

    // --- EXPRESSIVE GLOWING WHITE EYES ---
    if (is_torso < 0.5 && cos(in.v_head_angles.x) > 0.05) {
        let eye_sep = mix(0.31, 0.35, morph);
        let eye_phi = mix(1.48, 1.50, morph);
        let aspect = sin(eye_phi);

        let p_l = vec2<f32>(
            (in.v_head_angles.x - (eye_sep + eye_look.x)) * aspect,
            -(in.v_head_angles.y - (eye_phi - eye_look.y - u.eyes_b.y)),
        );
        let p_r = vec2<f32>(
            (in.v_head_angles.x - (-eye_sep + eye_look.x)) * aspect,
            -(in.v_head_angles.y - (eye_phi - eye_look.y - u.eyes_b.w)),
        );

        let d_l = eval_eye_sdf(p_l, u.left_eye_a, u.eyes_b.xy, eye_size, blink);
        let d_r = eval_eye_sdf(p_r, u.right_eye_a, u.eyes_b.zw, eye_size, blink);
        let d_eye = min(d_l, d_r);

        let core = ss(0.008, -0.008, d_eye);
        let halo = ss(0.105 * eye_size, -0.005, d_eye) * 0.36;
        let eye_glow = clamp(core + halo, 0.0, 1.0);

        col = mix(col, vec3<f32>(1.0), eye_glow);
    }

    var alpha: f32 = 1.0;
    if (is_torso > 0.5) {
        let bottom_edge = ss(-1.72, -1.28, in.v_local_pos.y);
        let morph_fade = 1.0 - ss(0.15, 0.62, morph);
        alpha = bottom_edge * morph_fade;
        if (alpha < 0.01) {
            discard;
        }
    }

    let srgb = linear_to_srgb(col);
    return vec4<f32>(srgb * alpha, alpha);
}

// ============================================================================
// RAZOR-SLENDER ORDERED INSTANCED NEEDLE SPIKES (Contour halo + 3D Orb fur!)
// ============================================================================
struct SpikeVsOut {
    @builtin(position) clip_pos: vec4<f32>,
    @location(0) v_normal: vec3<f32>,
    @location(1) v_local_pos: vec3<f32>,
    @location(2) v_crown: f32,
    @location(3) v_visible: f32,
    @location(4) v_tip: f32,
};

@vertex
fn vs_spike(
    @location(0) position: vec3<f32>,
    @location(1) a_surf_uv: vec2<f32>,
    @location(2) a_part: f32,
    @location(3) a_seed: f32,
) -> SpikeVsOut {
    let wave_time = u.times.y;
    let morph = u.times.w;
    let body_spikes = u.spikes_a.x;
    let spike_gain = u.spikes_a.y;
    let spike_droop = u.spikes_a.z;
    let jaw_spikes = u.spikes_b.x;
    let eye_size = u.cam_eye.w;
    let eye_look = u.eye_ctrl.xy;

    var base_pos: vec3<f32>;
    var N: vec3<f32>;
    var crown_val: f32 = 0.0;
    var part_alpha: f32 = 1.0;
    var eye_clear: f32 = 1.0;
    var part_scale: f32 = 1.0;
    var part_radius: f32 = 0.0058;

    if (a_part < 0.5) {
        let res = eval_head_surface(a_surf_uv);
        base_pos = res.xyz;
        crown_val = res.w;
        N = eval_head_normal(a_surf_uv);

        let theta = (a_surf_uv.x - 0.5) * 2.0 * PI;
        let phi = clamp(1.0 - a_surf_uv.y, 0.002, 0.998) * PI;
        if (cos(theta) > 0.0) {
            let eye_sep = mix(0.31, 0.35, morph);
            let eye_phi = mix(1.48, 1.50, morph);
            let aspect = sin(eye_phi);
            let d_l = length(vec2<f32>((theta - (eye_sep + eye_look.x)) * aspect, phi - (eye_phi - eye_look.y)));
            let d_r = length(vec2<f32>((theta - (-eye_sep + eye_look.x)) * aspect, phi - (eye_phi - eye_look.y)));
            eye_clear = ss(0.18 * eye_size, 0.40 * eye_size, min(d_l, d_r));
        }
        part_scale = 1.0;
        part_radius = mix(0.0085, 0.0110, morph);
    } else {
        base_pos = eval_torso_surface(a_surf_uv);
        N = eval_torso_normal(a_surf_uv);
        let chin_clear = ss(0.20, -0.14, base_pos.y);
        part_alpha = (1.0 - ss(0.10, 0.50, morph)) * ss(-1.66, -1.24, base_pos.y) * chin_clear;
        part_scale = 0.48;
        part_radius = 0.0068;
    }

    let wave_factor = eval_spike_wave(base_pos, wave_time, morph, spike_gain);

    let view_n = normalize(N);
    let view_pos = base_pos * u.orb_rot_scale.w - u.cam_eye.xyz;
    let view_dir = normalize(-view_pos);
    let grazing = 1.0 - abs(dot(view_n, view_dir));
    let contour_mask = mix(ss(0.22, 0.68, grazing), 1.0, max(morph, jaw_spikes * 0.35));

    let jaw_band = ss(-0.48, -0.05, base_pos.y) * ss(0.22, -0.08, base_pos.y);
    let jaw_boost = 1.0 + jaw_spikes * jaw_band * 1.15 * (1.0 - morph);

    let spike_height = body_spikes * 0.132 * part_scale * wave_factor * contour_mask * jaw_boost * eye_clear * part_alpha * (0.88 + 0.24 * a_seed);
    let spike_radius = part_radius * (0.86 + 0.24 * min(body_spikes, 1.3)) * part_alpha;

    let visible = ss(0.003, 0.012, spike_height) * part_alpha;

    let spike_dir = normalize(N + vec3<f32>(0.0, -0.52 * spike_droop * (1.0 - morph), 0.0));
    let up_ref = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(spike_dir.y) < 0.95);
    let T = normalize(cross(up_ref, spike_dir));
    let B = cross(spike_dir, T);

    let displaced = base_pos
        - spike_dir * 0.005
        + T * (position.x * spike_radius)
        + B * (position.z * spike_radius)
        + spike_dir * (position.y * spike_height);

    let wp = displaced * u.orb_rot_scale.w;
    let vpos = wp - u.cam_eye.xyz;

    var out: SpikeVsOut;
    out.v_local_pos = base_pos;
    out.v_crown = crown_val;
    out.v_normal = view_n;
    out.v_visible = visible;
    out.v_tip = position.y;
    out.clip_pos = u.proj * vec4<f32>(vpos, 1.0);
    return out;
}

@fragment
fn fs_spike(in: SpikeVsOut) -> @location(0) vec4<f32> {
    if (in.v_visible < 0.02) {
        discard;
    }

    let flow_time = u.times.z;
    let bloom = u.spikes_b.z;

    let N = normalize(in.v_normal);
    let L = normalize(vec3<f32>(0.24, 0.56, 0.86));
    let diff = dot(N, L) * 0.5 + 0.5;

    let base_col = compute_aura_color(
        in.v_local_pos,
        flow_time,
        u.color1.rgb,
        u.color2.rgb,
        u.color3.rgb,
        u.color4.rgb,
        in.v_crown,
    );
    var col = base_col * mix(0.90, 1.06, diff);
    col = mix(col, vec3<f32>(1.0), 0.14 + in.v_tip * 0.42 + bloom * 0.22);

    let tip_alpha = mix(0.96, 0.34, pow(clamp(in.v_tip, 0.0, 1.0), 1.35)) * in.v_visible;
    let srgb = linear_to_srgb(col);
    return vec4<f32>(srgb * tip_alpha, tip_alpha);
}
"#;

pub const BLOB_BLIT_WGSL: &str = r#"
struct BlitParams {
    // x: srgb_blend (1.0 if target expects premultiplied sRGB, 0.0 if linear), y: opacity
    flags: vec4<f32>,
};

@group(0) @binding(0) var t_blob: texture_2d<f32>;
@group(0) @binding(1) var s_blob: sampler;
@group(0) @binding(2) var<uniform> params: BlitParams;

struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs_blit(@builtin(vertex_index) vi: u32) -> VsOut {
    let x = f32((vi << 1u) & 2u);
    let y = f32(vi & 2u);
    var out: VsOut;
    out.pos = vec4<f32>(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
    out.uv = vec2<f32>(x, y);
    return out;
}

fn srgb_to_linear(x: vec3<f32>) -> vec3<f32> {
    let v = clamp(x, vec3<f32>(0.0), vec3<f32>(1.0));
    return select(pow((v + 0.055) / 1.055, vec3<f32>(2.4)), v / 12.92, v <= vec3<f32>(0.04045));
}

@fragment
fn fs_blit(in: VsOut) -> @location(0) vec4<f32> {
    let sample = textureSample(t_blob, s_blob, in.uv);
    let a = clamp(sample.a * params.flags.y, 0.0, 1.0);
    if (a <= 0.001) {
        return vec4<f32>(0.0);
    }
    let straight_srgb = clamp(sample.rgb / max(sample.a, 0.0001), vec3<f32>(0.0), vec3<f32>(1.0));
    if (params.flags.x > 0.5) {
        return vec4<f32>(straight_srgb * a, a);
    }
    let linear = srgb_to_linear(straight_srgb);
    return vec4<f32>(linear * a, a);
}
"#;
