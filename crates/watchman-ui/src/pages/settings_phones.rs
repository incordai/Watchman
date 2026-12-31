//! Settings › Phones & Devices (`PhonesPage.tsx`, `PhoneLinkCard.tsx`, `CloudBoxCard.tsx` 1:1 port).
//! 2 compact left-aligned icon tabs:
//! - `Remote` — Away from home (Relay Link + E2E pairing QR + paired phones) + Cloud Box (provision, pair QR, phones allow/remove)
//! - `Local` — Phone Access on local Wi-Fi (enable toggle, port, LAN URLs + GPU QR canvas) + Paired Devices (one-time token + revoke)

#![forbid(unsafe_code)]

use rune::{Color, El, LineCap, Shape, canvas, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::{DeviceAccess, MAX_PHONE_PORT, MIN_PHONE_PORT, PHONE_APP_PAIR_HOST};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, SettingsTabDef, badge, button, form_surface, glass_input,
    settings_group, settings_row, settings_tabs, toggle,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::{PhonesTab, WatchmanState};

const PHONES_TABS: [SettingsTabDef; 2] = [
    SettingsTabDef {
        id: "remote",
        label: "Remote",
        icon: &ic::GLOBE,
        description: Some("Pair a phone away from home over the relay, or use a cloud box."),
    },
    SettingsTabDef {
        id: "local",
        label: "Local",
        icon: &ic::SMARTPHONE,
        description: Some("Open Watchman on your phone over local Wi-Fi and manage device tokens."),
    },
];

// ── Pure-Rust ISO/IEC 18004 QR Code Encoder (Versions 1–10, Byte Mode, EC Level L, Mask 0) ──

#[derive(Clone, Copy)]
struct QrVersionSpec {
    ver: u8,
    ec_per_block: usize,
    g1_blocks: usize,
    g1_data_cw: usize,
    g2_blocks: usize,
    g2_data_cw: usize,
    align: &'static [usize],
}

const QR_SPECS_L: [QrVersionSpec; 11] = [
    QrVersionSpec { ver: 1, ec_per_block: 7, g1_blocks: 1, g1_data_cw: 19, g2_blocks: 0, g2_data_cw: 0, align: &[] },
    QrVersionSpec { ver: 2, ec_per_block: 10, g1_blocks: 1, g1_data_cw: 34, g2_blocks: 0, g2_data_cw: 0, align: &[6, 18] },
    QrVersionSpec { ver: 3, ec_per_block: 15, g1_blocks: 1, g1_data_cw: 55, g2_blocks: 0, g2_data_cw: 0, align: &[6, 22] },
    QrVersionSpec { ver: 4, ec_per_block: 20, g1_blocks: 1, g1_data_cw: 80, g2_blocks: 0, g2_data_cw: 0, align: &[6, 26] },
    QrVersionSpec { ver: 5, ec_per_block: 26, g1_blocks: 1, g1_data_cw: 108, g2_blocks: 0, g2_data_cw: 0, align: &[6, 30] },
    QrVersionSpec { ver: 6, ec_per_block: 18, g1_blocks: 2, g1_data_cw: 68, g2_blocks: 0, g2_data_cw: 0, align: &[6, 34] },
    QrVersionSpec { ver: 7, ec_per_block: 20, g1_blocks: 2, g1_data_cw: 78, g2_blocks: 0, g2_data_cw: 0, align: &[6, 22, 38] },
    QrVersionSpec { ver: 8, ec_per_block: 24, g1_blocks: 2, g1_data_cw: 97, g2_blocks: 0, g2_data_cw: 0, align: &[6, 24, 42] },
    QrVersionSpec { ver: 9, ec_per_block: 30, g1_blocks: 2, g1_data_cw: 116, g2_blocks: 0, g2_data_cw: 0, align: &[6, 26, 46] },
    QrVersionSpec { ver: 10, ec_per_block: 18, g1_blocks: 2, g1_data_cw: 68, g2_blocks: 2, g2_data_cw: 69, align: &[6, 28, 50] },
    QrVersionSpec { ver: 11, ec_per_block: 20, g1_blocks: 4, g1_data_cw: 81, g2_blocks: 0, g2_data_cw: 0, align: &[6, 30, 54] },
];

fn gf256_mul(mut a: u8, mut b: u8) -> u8 {
    let mut p = 0u8;
    for _ in 0..8 {
        if (b & 1) != 0 {
            p ^= a;
        }
        let hi = (a & 0x80) != 0;
        a <<= 1;
        if hi {
            a ^= 0x1d; // Primitive polynomial 0x11d (x^8 + x^4 + x^3 + x^2 + 1)
        }
        b >>= 1;
    }
    p
}

fn rs_remainder(data: &[u8], ec_len: usize) -> Vec<u8> {
    let mut poly = vec![1u8];
    let mut root = 1u8;
    for _ in 0..ec_len {
        let mut next = vec![0u8; poly.len() + 1];
        for (i, &c) in poly.iter().enumerate() {
            next[i] ^= c;
            next[i + 1] ^= gf256_mul(c, root);
        }
        poly = next;
        root = gf256_mul(root, 2);
    }
    let mut rem = vec![0u8; ec_len];
    for &b in data {
        let factor = b ^ rem[0];
        rem.copy_within(1..ec_len, 0);
        rem[ec_len - 1] = 0;
        for j in 0..ec_len {
            rem[j] ^= gf256_mul(poly[j + 1], factor);
        }
    }
    rem
}

fn qr_format_bits_l_mask0() -> u16 {
    let data: u16 = 0b01_000; // EC Level L (01), Mask 0 (000)
    let mut rem = data << 10;
    for i in (10..=14).rev() {
        if (rem & (1 << i)) != 0 {
            rem ^= 0x537 << (i - 10);
        }
    }
    ((data << 10) | rem) ^ 0x5412
}

fn qr_version_bits(ver: u8) -> u32 {
    let v = ver as u32;
    let mut rem = v << 12;
    for i in (12..=17).rev() {
        if (rem & (1 << i)) != 0 {
            rem ^= 0x1f25 << (i - 12);
        }
    }
    (v << 12) | rem
}

fn encode_qr_matrix(payload: &str) -> Vec<Vec<bool>> {
    let raw_bytes = payload.as_bytes();
    let spec = QR_SPECS_L
        .iter()
        .find(|sp| {
            let total_data = sp.g1_blocks * sp.g1_data_cw + sp.g2_blocks * sp.g2_data_cw;
            let count_bits = if sp.ver <= 9 { 8 } else { 16 };
            let cap = (total_data * 8 - 4 - count_bits) / 8;
            raw_bytes.len() <= cap
        })
        .copied()
        .unwrap_or(QR_SPECS_L[QR_SPECS_L.len() - 1]);

    let total_data_cw = spec.g1_blocks * spec.g1_data_cw + spec.g2_blocks * spec.g2_data_cw;
    let count_bits = if spec.ver <= 9 { 8usize } else { 16usize };
    let max_bytes = (total_data_cw * 8 - 4 - count_bits) / 8;
    let bytes = &raw_bytes[..raw_bytes.len().min(max_bytes)];

    // 1. Pack Byte-mode bitstream (mode 0100, char count, bytes, terminator, pad bytes)
    let mut bits: Vec<bool> = Vec::with_capacity(total_data_cw * 8);
    let push_bits = |dst: &mut Vec<bool>, val: u32, len: usize| {
        for i in (0..len).rev() {
            dst.push(((val >> i) & 1) != 0);
        }
    };
    push_bits(&mut bits, 0b0100, 4);
    push_bits(&mut bits, bytes.len() as u32, count_bits);
    for &b in bytes {
        push_bits(&mut bits, b as u32, 8);
    }
    let term_len = (total_data_cw * 8).saturating_sub(bits.len()).min(4);
    bits.resize(bits.len() + term_len, false);
    while !bits.len().is_multiple_of(8) {
        bits.push(false);
    }
    let mut data_cw = Vec::with_capacity(total_data_cw);
    for chunk in bits.as_chunks::<8>().0 {
        let mut byte = 0u8;
        for &bit in chunk {
            byte = (byte << 1) | u8::from(bit);
        }
        data_cw.push(byte);
    }
    for pad_idx in 0..total_data_cw.saturating_sub(data_cw.len()) {
        data_cw.push(if pad_idx % 2 == 0 { 0xEC } else { 0x11 });
    }

    // 2. Split into RS blocks, compute EC codewords, and interleave
    let mut blocks: Vec<&[u8]> = Vec::with_capacity(spec.g1_blocks + spec.g2_blocks);
    let mut off = 0usize;
    for _ in 0..spec.g1_blocks {
        blocks.push(&data_cw[off..off + spec.g1_data_cw]);
        off += spec.g1_data_cw;
    }
    for _ in 0..spec.g2_blocks {
        blocks.push(&data_cw[off..off + spec.g2_data_cw]);
        off += spec.g2_data_cw;
    }
    let ec_blocks: Vec<Vec<u8>> = blocks
        .iter()
        .map(|blk| rs_remainder(blk, spec.ec_per_block))
        .collect();

    let max_blk_len = blocks.iter().map(|b| b.len()).max().unwrap_or(0);
    let mut codewords = Vec::with_capacity(total_data_cw + blocks.len() * spec.ec_per_block);
    for i in 0..max_blk_len {
        for blk in &blocks {
            if i < blk.len() {
                codewords.push(blk[i]);
            }
        }
    }
    for i in 0..spec.ec_per_block {
        for ec in &ec_blocks {
            codewords.push(ec[i]);
        }
    }

    // 3. Build module grid & function patterns
    let n = 17usize + 4 * (spec.ver as usize);
    let mut grid = vec![vec![false; n]; n];
    let mut is_func = vec![vec![false; n]; n];

    let set_fn = |grid: &mut [Vec<bool>], is_func: &mut [Vec<bool>], r: usize, c: usize, dark: bool| {
        grid[r][c] = dark;
        is_func[r][c] = true;
    };

    // Finder patterns + 1-module white separators
    for (tr, tc) in [(0isize, 0isize), (0, n as isize - 7), (n as isize - 7, 0)] {
        for dr in -1isize..=7 {
            for dc in -1isize..=7 {
                let r = tr + dr;
                let c = tc + dc;
                if r >= 0 && r < n as isize && c >= 0 && c < n as isize {
                    let in_box = (0..=6).contains(&dr) && (0..=6).contains(&dc);
                    let dark = in_box
                        && (dr == 0
                            || dr == 6
                            || dc == 0
                            || dc == 6
                            || ((2..=4).contains(&dr) && (2..=4).contains(&dc)));
                    set_fn(&mut grid, &mut is_func, r as usize, c as usize, dark);
                }
            }
        }
    }

    // Alignment patterns (Versions 2..=10)
    for &ar in spec.align {
        for &ac in spec.align {
            let overlaps_finder = (ar <= 8 && ac <= 8)
                || (ar <= 8 && ac >= n - 8)
                || (ar >= n - 8 && ac <= 8);
            if overlaps_finder {
                continue;
            }
            for dr in -2isize..=2 {
                for dc in -2isize..=2 {
                    let r = (ar as isize + dr) as usize;
                    let c = (ac as isize + dc) as usize;
                    let dark = dr.abs() == 2 || dc.abs() == 2 || (dr == 0 && dc == 0);
                    set_fn(&mut grid, &mut is_func, r, c, dark);
                }
            }
        }
    }

    // Timing patterns
    for i in 8..n - 8 {
        let dark = i % 2 == 0;
        if !is_func[6][i] {
            set_fn(&mut grid, &mut is_func, 6, i, dark);
        }
        if !is_func[i][6] {
            set_fn(&mut grid, &mut is_func, i, 6, dark);
        }
    }

    // Format information (EC Level L, Mask 0) + Dark Module
    let fmt = qr_format_bits_l_mask0();
    let fmt_bit = |idx: u16| ((fmt >> idx) & 1) != 0;
    let tl_coords: [(usize, usize); 15] = [
        (8, 0), (8, 1), (8, 2), (8, 3), (8, 4), (8, 5), (8, 7), (8, 8),
        (7, 8), (5, 8), (4, 8), (3, 8), (2, 8), (1, 8), (0, 8),
    ];
    for (i, &(r, c)) in tl_coords.iter().enumerate() {
        set_fn(&mut grid, &mut is_func, r, c, fmt_bit(14 - i as u16));
    }
    for i in 0..7usize {
        set_fn(&mut grid, &mut is_func, n - 1 - i, 8, fmt_bit(14 - i as u16));
    }
    set_fn(&mut grid, &mut is_func, n - 8, 8, true); // Dark module
    for i in 0..8usize {
        set_fn(&mut grid, &mut is_func, 8, n - 8 + i, fmt_bit(7 - i as u16));
    }

    // Version information blocks (Versions 7..=10)
    if spec.ver >= 7 {
        let vbits = qr_version_bits(spec.ver);
        for k in 0..18usize {
            let dark = ((vbits >> k) & 1) != 0;
            let a = k / 3;
            let b = n - 11 + (k % 3);
            set_fn(&mut grid, &mut is_func, a, b, dark);
            set_fn(&mut grid, &mut is_func, b, a, dark);
        }
    }

    // 4. Zigzag data placement with Mask 0: `(r + c) % 2 == 0`
    let mut bit_idx = 0usize;
    let total_bits = codewords.len() * 8;
    let mut col_i = n as isize - 1;
    let mut upward = true;
    while col_i > 0 {
        if col_i == 6 {
            col_i -= 1; // Skip vertical timing pattern column
        }
        for step in 0..n {
            let r = if upward { n - 1 - step } else { step };
            for dx in 0..2isize {
                let c = (col_i - dx) as usize;
                if is_func[r][c] {
                    continue;
                }
                let raw_bit = if bit_idx < total_bits {
                    let byte = codewords[bit_idx / 8];
                    ((byte >> (7 - (bit_idx % 8))) & 1) != 0
                } else {
                    false
                };
                bit_idx += 1;
                let mask = (r + c).is_multiple_of(2);
                grid[r][c] = raw_bit ^ mask;
            }
        }
        upward = !upward;
        col_i -= 2;
    }

    grid
}

/// Real scannable ISO/IEC 18004 QR code rendered natively on the GPU with high-contrast quiet zone.
pub(crate) fn qr_matrix_canvas_sized(
    key: &'static str,
    payload: &str,
    target_px: f32,
    t: &WatchmanTheme,
) -> El {
    let matrix = encode_qr_matrix(payload);
    let n = matrix.len().max(21);
    let quiet = 3usize;
    let total_mods = n + quiet * 2;
    let cell = (target_px / total_mods as f32).clamp(2.2, 5.2);
    let size = total_mods as f32 * cell;
    let mut shape = Shape::new();
    for (r, row_bits) in matrix.iter().enumerate() {
        for (c, &on) in row_bits.iter().enumerate() {
            if on {
                let x = (c + quiet) as f32 * cell;
                let y = (r + quiet) as f32 * cell + cell * 0.5;
                shape = shape.stroke_with(
                    vec![[x, y], [x + cell, y]],
                    false,
                    cell,
                    LineCap::Butt,
                    Color::BLACK,
                );
            }
        }
    }

    el().key(key)
        .size(size + 8.0, size + 8.0)
        .padding(4.0)
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(Color::WHITE)
        .border(1.0, t.stroke_strong)
        .child(canvas(shape).size(size, size))
}

fn qr_matrix_canvas(key: &'static str, payload: &str, t: &WatchmanTheme) -> El {
    qr_matrix_canvas_sized(key, payload, 148.0, t)
}

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let tab = s.sys.phones_tab;
    let active_id = match tab {
        PhonesTab::Remote => "remote",
        PhonesTab::Local => "local",
    };
    let tab_bar = settings_tabs(t, "phones", &PHONES_TABS, active_id, |st: &mut WatchmanState, id| {
        st.sys.phones_tab = if id == "local" {
            PhonesTab::Local
        } else {
            PhonesTab::Remote
        };
    });

    let body = match tab {
        PhonesTab::Remote => remote_tab(s, t),
        PhonesTab::Local => local_tab(s, t, kit),
    };

    col()
        .key("settings-phones-page")
        .w_full()
        .gap(14.0)
        .child(tab_bar)
        .child(body)
}

/// Renders Settings › Phones › Remote (relay bridge status, QR pairing, and per-phone allowlist).
/// Topic: pwa phone link
fn remote_tab(s: &WatchmanState, t: &WatchmanTheme) -> El {
    // ── 1. Away from home (Relay Link) ────────────────────────────────────
    let linked = s.sys.relay_status.as_ref().is_some_and(|st| st.linked);
    let connected = s.sys.relay_status.as_ref().is_some_and(|st| st.connected);
    let status_text = match &s.sys.relay_status {
        None => {
            if s.sys.relay_error.is_some() {
                "Not linked (inmem offline or unlinked).".to_string()
            } else {
                "Checking away-from-home relay link…".to_string()
            }
        }
        Some(st) if st.connected => format!(
            "Linked through {}.",
            st.relay.as_deref().unwrap_or("the relay")
        ),
        Some(st) => st.last_error.clone().unwrap_or_else(|| {
            if st.linked {
                "Connecting to the relay…".into()
            } else {
                "Not linked. Sign in to reach this computer from your phone on any network.".into()
            }
        }),
    };

    let mut relay_rows = vec![
        settings_row(
            t,
            "Relay connection",
            Some(status_text.as_str()),
            row()
                .center_y()
                .gap(8.0)
                .child(badge(
                    t,
                    if connected {
                        "Connected"
                    } else if linked {
                        "Connecting"
                    } else {
                        "Not linked"
                    },
                    if connected { t.sage } else { t.content_faint },
                ))
                // Show desktop `/v1/link/local` bridge status so users can confirm `watchman.incord.ai` reaches this PC.
                .child(badge(
                    t,
                    if s.sys.link_bridge_status.connected {
                        "Desktop Bridge: Ready"
                    } else {
                        "Desktop Bridge: Connecting"
                    },
                    if s.sys.link_bridge_status.connected {
                        t.sage
                    } else {
                        t.content_faint
                    },
                ))
                .child(if linked {
                    button(
                        t,
                        "phones-relay-signout",
                        "Sign out",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        Some("Sign out of away from home relay"),
                        |st: &mut WatchmanState| st.phones_relay_sign_out(),
                    )
                } else {
                    button(
                        t,
                        "phones-relay-signin",
                        "Sign in to Incord",
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        Some(&ic::LOG_IN),
                        None,
                        Some("Link this computer for your phone (does not enable memory sync)"),
                        |st: &mut WatchmanState| st.phones_relay_sign_in(),
                    )
                })
                .child(button(
                    t,
                    "phones-relay-refresh",
                    "",
                    ButtonKind::Ghost,
                    ButtonSize::Xs,
                    Some(&ic::REFRESH_CW),
                    None,
                    Some("Refresh relay & cloud box status"),
                    |st: &mut WatchmanState| st.refresh_phones_all(),
                )),
        ),
        settings_row(
            t,
            "Pair a phone",
            Some("Choose access level and mint a one-time E2E encrypted pairing link."),
            row()
                .center_y()
                .gap(6.0)
                .child(button(
                    t,
                    "phones-relay-acc-full",
                    "Full",
                    if s.sys.relay_access == DeviceAccess::Full {
                        ButtonKind::Primary
                    } else {
                        ButtonKind::Secondary
                    },
                    ButtonSize::Xs,
                    None,
                    None,
                    None,
                    |st: &mut WatchmanState| st.sys.relay_access = DeviceAccess::Full,
                ))
                .child(button(
                    t,
                    "phones-relay-acc-read",
                    "Read only",
                    if s.sys.relay_access == DeviceAccess::Read {
                        ButtonKind::Primary
                    } else {
                        ButtonKind::Secondary
                    },
                    ButtonSize::Xs,
                    None,
                    None,
                    None,
                    |st: &mut WatchmanState| st.sys.relay_access = DeviceAccess::Read,
                ))
                .child(button(
                    t,
                    "phones-relay-pair-btn",
                    if s.sys.relay_busy {
                        "Pairing…"
                    } else {
                        "Pair a phone"
                    },
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::SMARTPHONE),
                    None,
                    None,
                    |st: &mut WatchmanState| st.phones_relay_start_pair(),
                )),
        ),
    ];

    if let Some(pair) = &s.sys.relay_pairing {
        let url_cp = pair.url.clone();
        relay_rows.push(
            row()
                .key("phones-relay-pair-box")
                .w_full()
                .px(16.0)
                .py(14.0)
                .center_y()
                .gap(16.0)
                .fill(t.card_hover_bg)
                .child(qr_matrix_canvas("phones-relay-qr", &pair.url, t))
                .child(
                    col()
                        .grow(1.0)
                        .gap(6.0)
                        .child(
                            text("Scan this with your phone")
                                .font(typo::title())
                                .color(t.content),
                        )
                        .child(
                            text(format!(
                                "In the Watchman phone app ({PHONE_APP_PAIR_HOST}), tap Scan QR code or enter code {}.",
                                pair.code
                            ))
                            .font(typo::small())
                            .color(t.content_secondary),
                        )
                        .child(
                            row()
                                .gap(8.0)
                                .child(button(
                                    t,
                                    "phones-relay-copy-link",
                                    "Copy link",
                                    ButtonKind::Primary,
                                    ButtonSize::Xs,
                                    Some(&ic::COPY),
                                    None,
                                    None,
                                    move |st: &mut WatchmanState| {
                                        let _ = watchman_engine::copy_to_clipboard(&url_cp);
                                        st.push_notice(
                                            watchman_kit::NoticeKind::Info,
                                            "Pairing link copied",
                                            None,
                                            Some("phones"),
                                        );
                                    },
                                ))
                                .child(button(
                                    t,
                                    "phones-relay-cancel-pair",
                                    "Cancel",
                                    ButtonKind::Ghost,
                                    ButtonSize::Xs,
                                    None,
                                    None,
                                    None,
                                    |st: &mut WatchmanState| st.sys.relay_pairing = None,
                                )),
                        ),
                ),
        );
    }

    if s.sys.relay_phones.is_empty() {
        relay_rows.push(
            el().px(16.0).py(12.0).child(
                text("No phones paired over the relay yet.")
                    .font(typo::small())
                    .color(t.content_muted),
            ),
        );
    } else {
        for ph in &s.sys.relay_phones {
            let allowed = s
                .sys
                .link_devices
                .iter()
                .find(|d| d.id == ph.device_id)
                .map(|d| d.access);
            let status_desc = match allowed {
                Some(DeviceAccess::Full) => format!("Full access · {}", ph.device_id),
                Some(DeviceAccess::Read) => format!("Read only · {}", ph.device_id),
                None => format!("Paired, not let in yet · {}", ph.device_id),
            };
            let id_r = ph.device_id.clone();
            let name_r = ph.name.clone();
            let id_f = ph.device_id.clone();
            let name_f = ph.name.clone();
            let id_rm = ph.device_id.clone();
            // Let the owner grant/switch Read vs Full desktop access per paired phone (`link-devices.json`).
            let actions = row()
                .center_y()
                .gap(6.0)
                .child(button(
                    t,
                    format!("phones-relay-allow-read-{}", ph.device_id),
                    if allowed == Some(DeviceAccess::Read) {
                        "Read only"
                    } else {
                        "Let in, read"
                    },
                    if allowed == Some(DeviceAccess::Read) {
                        ButtonKind::Primary
                    } else {
                        ButtonKind::Secondary
                    },
                    ButtonSize::Xs,
                    None,
                    None,
                    None,
                    move |st: &mut WatchmanState| {
                        st.phones_relay_allow(id_r.clone(), name_r.clone(), DeviceAccess::Read)
                    },
                ))
                .child(button(
                    t,
                    format!("phones-relay-allow-full-{}", ph.device_id),
                    if allowed == Some(DeviceAccess::Full) {
                        "Full access"
                    } else {
                        "Let in, full"
                    },
                    if allowed == Some(DeviceAccess::Full) {
                        ButtonKind::Primary
                    } else {
                        ButtonKind::Secondary
                    },
                    ButtonSize::Xs,
                    None,
                    None,
                    None,
                    move |st: &mut WatchmanState| {
                        st.phones_relay_allow(id_f.clone(), name_f.clone(), DeviceAccess::Full)
                    },
                ))
                .child(button(
                    t,
                    format!("phones-relay-rm-{}", ph.device_id),
                    "Remove",
                    ButtonKind::Danger,
                    ButtonSize::Xs,
                    Some(&ic::TRASH2),
                    None,
                    None,
                    move |st: &mut WatchmanState| st.phones_relay_remove(id_rm.clone()),
                ));
            relay_rows.push(settings_row(
                t,
                ph.name.clone(),
                Some(status_desc.as_str()),
                actions,
            ));
        }
    }

    if let Some(err) = &s.sys.relay_error {
        relay_rows.push(
            el().px(16.0).py(10.0).child(
                text(err.clone()).font(typo::small()).color(t.danger),
            ),
        );
    }

    // ── 2. Cloud Box (Incord Gateway `/me/cloud-box`) ─────────────────────
    let cb_state = s
        .sys
        .cloud_box
        .as_ref()
        .map(|b| b.state.as_str())
        .unwrap_or("none");
    let cb_text = match &s.sys.cloud_box {
        None => {
            if s.sys.cloud_box_error.is_some() {
                "Sign in to your Incord Cloud account to manage your cloud box.".to_string()
            } else {
                "Checking your cloud box…".to_string()
            }
        }
        Some(b) => match b.state.as_str() {
            "ready" => "Your cloud box is ready. Pair your phone to reach agents while this PC is off.".into(),
            "creating" => "Setting up your cloud box. This takes a few minutes.".into(),
            "failed" => {
                if b.detail.is_empty() {
                    "Your cloud box couldn't be set up.".into()
                } else {
                    format!("Cloud box setup failed: {}", b.detail)
                }
            }
            _ => "You don't have a cloud box yet. It runs Watchman & memory on a server so your phone reaches them anytime.".into(),
        },
    };

    let cb_action = match cb_state {
        "ready" => button(
            t,
            "phones-cb-pair-btn",
            "Pair a phone with it",
            ButtonKind::Primary,
            ButtonSize::Xs,
            Some(&ic::SMARTPHONE),
            None,
            None,
            |st: &mut WatchmanState| st.phones_cloud_box_pair(),
        ),
        "creating" => badge(t, "Creating…", t.accent),
        _ => button(
            t,
            "phones-cb-create-btn",
            if cb_state == "failed" {
                "Try again"
            } else {
                "Create my cloud box"
            },
            ButtonKind::Secondary,
            ButtonSize::Xs,
            Some(&ic::CLOUD_UPLOAD),
            None,
            None,
            |st: &mut WatchmanState| st.phones_cloud_box_create(),
        ),
    };

    let mut cb_rows = vec![settings_row(
        t,
        "Cloud box status",
        Some(cb_text.as_str()),
        row()
            .center_y()
            .gap(8.0)
            .child(badge(
                t,
                cb_state,
                if cb_state == "ready" {
                    t.sage
                } else {
                    t.content_faint
                },
            ))
            .child(cb_action),
    )];

    if let Some(pair) = &s.sys.cloud_box_pairing {
        let url_cp = pair.url.clone();
        cb_rows.push(
            row()
                .key("phones-cb-pair-box")
                .w_full()
                .px(16.0)
                .py(14.0)
                .center_y()
                .gap(16.0)
                .fill(t.card_hover_bg)
                .child(qr_matrix_canvas("phones-cb-qr", &pair.url, t))
                .child(
                    col()
                        .grow(1.0)
                        .gap(6.0)
                        .child(
                            text(format!("Cloud Box pairing code: {}", pair.code))
                                .font(typo::title())
                                .color(t.content),
                        )
                        .child(
                            text(pair.url.clone())
                                .font(typo::mono())
                                .color(t.content_secondary),
                        )
                        .child(
                            row()
                                .gap(8.0)
                                .child(button(
                                    t,
                                    "phones-cb-copy-link",
                                    "Copy link",
                                    ButtonKind::Primary,
                                    ButtonSize::Xs,
                                    Some(&ic::COPY),
                                    None,
                                    None,
                                    move |st: &mut WatchmanState| {
                                        let _ = watchman_engine::copy_to_clipboard(&url_cp);
                                        st.push_notice(
                                            watchman_kit::NoticeKind::Info,
                                            "Cloud box pairing link copied",
                                            None,
                                            Some("phones"),
                                        );
                                    },
                                ))
                                .child(button(
                                    t,
                                    "phones-cb-done-pair",
                                    "Done",
                                    ButtonKind::Ghost,
                                    ButtonSize::Xs,
                                    None,
                                    None,
                                    None,
                                    |st: &mut WatchmanState| st.sys.cloud_box_pairing = None,
                                )),
                        ),
                ),
        );
    }

    if cb_state == "ready" {
        if s.sys.cloud_box_phones.is_empty() {
            cb_rows.push(
                el().px(16.0).py(12.0).child(
                    text("No phones paired with your cloud box yet.")
                        .font(typo::small())
                        .color(t.content_muted),
                ),
            );
        } else {
            for ph in &s.sys.cloud_box_phones {
                let id_r = ph.device_id.clone();
                let id_f = ph.device_id.clone();
                let id_d = ph.device_id.clone();
                let acc_desc = match ph.access.as_deref() {
                    Some("full") => "Full access",
                    Some("read") => "Read only",
                    _ => "Paired, not let in yet",
                };
                let mut actions = row().center_y().gap(6.0);
                if ph.access.is_none() {
                    actions = actions
                        .child(button(
                            t,
                            format!("phones-cb-read-{}", ph.device_id),
                            "Let in, read only",
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            None,
                            None,
                            None,
                            move |st: &mut WatchmanState| {
                                st.phones_cloud_box_allow(id_r.clone(), "read")
                            },
                        ))
                        .child(button(
                            t,
                            format!("phones-cb-full-{}", ph.device_id),
                            "Let in, full",
                            ButtonKind::Primary,
                            ButtonSize::Xs,
                            None,
                            None,
                            None,
                            move |st: &mut WatchmanState| {
                                st.phones_cloud_box_allow(id_f.clone(), "full")
                            },
                        ));
                }
                actions = actions.child(button(
                    t,
                    format!("phones-cb-rm-{}", ph.device_id),
                    "Remove",
                    ButtonKind::Danger,
                    ButtonSize::Xs,
                    Some(&ic::TRASH2),
                    None,
                    None,
                    move |st: &mut WatchmanState| st.phones_cloud_box_remove(id_d.clone()),
                ));
                cb_rows.push(settings_row(t, ph.name.clone(), Some(acc_desc), actions));
            }
        }
    }

    if let Some(err) = &s.sys.cloud_box_error {
        cb_rows.push(
            el().px(16.0).py(10.0).child(
                text(err.clone()).font(typo::small()).color(t.danger),
            ),
        );
    }

    col()
        .key("phones-panel-remote")
        .w_full()
        .gap(16.0)
        .child(settings_group(t, Some("Away from home"), relay_rows))
        .child(settings_group(t, Some("Cloud box"), cb_rows))
}

fn local_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let pair = &s.sys.phone_pair;
    let lan_url_copy = pair.lan_url.clone();
    let ws_url_copy = pair.ws_url.clone();
    let port_desc = format!(
        "Port number ({MIN_PHONE_PORT}–{MAX_PHONE_PORT}). Change only if another program uses it."
    );

    let access_group = settings_group(
        t,
        Some("Phone access (same Wi-Fi network)"),
        vec![
            settings_row(
                t,
                "Let phones on this network connect",
                Some("Phones sign in with a device token from Devices below. Use on a trusted home Wi-Fi."),
                toggle(
                    t,
                    "phones-local-enable-sw",
                    "Let phones on this network connect",
                    s.sys.phone_access.enabled,
                    |st: &mut WatchmanState, _tx: &mut rune::Tx| {
                        let next = !st.sys.phone_access.enabled;
                        st.phones_toggle_local_access(next);
                    },
                ),
            ),
            settings_row(
                t,
                "Port",
                Some(port_desc.as_str()),
                row()
                    .center_y()
                    .gap(8.0)
                    .child(
                        el().w(96.0).child(glass_input(
                            t,
                            kit,
                            "phones-port-input",
                            &s.sys.phone_port_input,
                            "9185",
                            None,
                            |st: &mut WatchmanState| &mut st.sys.phone_port_input,
                        )),
                    )
                    .child(button(
                        t,
                        "phones-port-apply",
                        "Apply",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.phones_apply_local_port(),
                    )),
            ),
            row()
                .key("phones-lan-qr-row")
                .w_full()
                .px(16.0)
                .py(14.0)
                .center_y()
                .gap(16.0)
                .child(qr_matrix_canvas("phones-qr-canvas", &pair.ws_url, t))
                .child(
                    col()
                        .grow(1.0)
                        .gap(6.0)
                        .child(
                            text("Open on your phone")
                                .font(typo::title())
                                .color(t.content),
                        )
                        .child(
                            text(format!("HTTP RPC: {}", pair.lan_url))
                                .font(typo::mono())
                                .color(t.accent),
                        )
                        .child(
                            text(format!("WebSocket: {}", pair.ws_url))
                                .font(typo::mono())
                                .color(t.content_secondary),
                        )
                        .child(
                            row()
                                .gap(8.0)
                                .child(button(
                                    t,
                                    "phones-copy-lan",
                                    "Copy LAN URL",
                                    ButtonKind::Primary,
                                    ButtonSize::Xs,
                                    Some(&ic::COPY),
                                    None,
                                    None,
                                    move |st: &mut WatchmanState| {
                                        let _ = watchman_engine::copy_to_clipboard(&lan_url_copy);
                                        st.push_notice(
                                            watchman_kit::NoticeKind::Info,
                                            "LAN URL copied",
                                            Some(lan_url_copy.clone()),
                                            Some("phones"),
                                        );
                                    },
                                ))
                                .child(button(
                                    t,
                                    "phones-copy-ws",
                                    "Copy WS URL",
                                    ButtonKind::Secondary,
                                    ButtonSize::Xs,
                                    Some(&ic::COPY),
                                    None,
                                    None,
                                    move |st: &mut WatchmanState| {
                                        let _ = watchman_engine::copy_to_clipboard(&ws_url_copy);
                                        st.push_notice(
                                            watchman_kit::NoticeKind::Info,
                                            "WebSocket URL copied",
                                            None,
                                            Some("phones"),
                                        );
                                    },
                                )),
                        ),
                ),
        ],
    );

    // ── Local Paired Devices + One-Time Token Reveal ──────────────────────
    let add_form = form_surface(
        t,
        Some("Add device"),
        col()
            .w_full()
            .gap(10.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .gap(8.0)
                    .child(
                        el().grow(1.0).child(glass_input(
                            t,
                            kit,
                            "phones-dev-name-in",
                            &s.sys.device_name_input,
                            "Name, such as My phone",
                            None,
                            |st: &mut WatchmanState| &mut st.sys.device_name_input,
                        )),
                    )
                    .child(button(
                        t,
                        "phones-dev-acc-full",
                        "Full",
                        if s.sys.device_access == DeviceAccess::Full {
                            ButtonKind::Primary
                        } else {
                            ButtonKind::Secondary
                        },
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.sys.device_access = DeviceAccess::Full,
                    ))
                    .child(button(
                        t,
                        "phones-dev-acc-read",
                        "Read only",
                        if s.sys.device_access == DeviceAccess::Read {
                            ButtonKind::Primary
                        } else {
                            ButtonKind::Secondary
                        },
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.sys.device_access = DeviceAccess::Read,
                    ))
                    .child(button(
                        t,
                        "phones-dev-add-btn",
                        "Add device",
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        Some(&ic::PLUS),
                        None,
                        None,
                        |st: &mut WatchmanState| st.phones_add_local_device(),
                    )),
            )
            .child(
                text("Full lets the phone edit notes and use terminals on this PC. Read only lets it inspect sessions and notes.")
                    .font(typo::small())
                    .color(t.content_muted),
            ),
    );

    let mut device_rows: Vec<El> = Vec::new();
    if let Some((dev_name, token)) = &s.sys.last_device_token {
        let tok_cp = token.clone();
        device_rows.push(
            col()
                .key("phones-new-token-box")
                .w_full()
                .px(16.0)
                .py(12.0)
                .gap(8.0)
                .fill(t.card_hover_bg)
                .child(
                    text(format!("One-time token for {dev_name}"))
                        .font(typo::title())
                        .color(t.content),
                )
                .child(
                    text("Paste this on the phone's sign-in page. Watchman stores only its digest and won't show it again.")
                        .font(typo::small())
                        .color(t.content_secondary),
                )
                .child(
                    row()
                        .center_y()
                        .gap(8.0)
                        .child(
                            el().grow(1.0)
                                .px(10.0)
                                .py(6.0)
                                .radius(dim::RADIUS_CHIP)
                                .fill(t.base)
                                .border(1.0, t.stroke_strong)
                                .child(text(token.clone()).font(typo::mono()).color(t.accent)),
                        )
                        .child(button(
                            t,
                            "phones-token-copy",
                            "Copy",
                            ButtonKind::Primary,
                            ButtonSize::Xs,
                            Some(&ic::COPY),
                            None,
                            None,
                            move |st: &mut WatchmanState| {
                                let _ = watchman_engine::copy_to_clipboard(&tok_cp);
                                st.push_notice(
                                    watchman_kit::NoticeKind::Info,
                                    "Device token copied",
                                    None,
                                    Some("phones"),
                                );
                            },
                        ))
                        .child(button(
                            t,
                            "phones-token-done",
                            "Done",
                            ButtonKind::Ghost,
                            ButtonSize::Xs,
                            None,
                            None,
                            None,
                            |st: &mut WatchmanState| st.sys.last_device_token = None,
                        )),
                ),
        );
    }

    if s.sys.local_devices.is_empty() {
        device_rows.push(
            el().px(16.0).py(12.0).child(
                text("No local devices paired yet.")
                    .font(typo::small())
                    .color(t.content_muted),
            ),
        );
    } else {
        for dev in &s.sys.local_devices {
            let id_rev = dev.id.clone();
            let sub = match dev.access {
                DeviceAccess::Full => "Full access",
                DeviceAccess::Read => "Read only",
            };
            device_rows.push(settings_row(
                t,
                dev.name.clone(),
                Some(sub),
                button(
                    t,
                    format!("phones-dev-revoke-{}", dev.id),
                    "Revoke",
                    ButtonKind::Danger,
                    ButtonSize::Xs,
                    Some(&ic::TRASH2),
                    None,
                    None,
                    move |st: &mut WatchmanState| st.phones_revoke_local_device(id_rev.clone()),
                ),
            ));
        }
    }

    if let Some(err) = &s.sys.local_error {
        device_rows.push(
            el().px(16.0).py(10.0).child(
                text(err.clone()).font(typo::small()).color(t.danger),
            ),
        );
    }

    col()
        .key("phones-panel-local")
        .w_full()
        .gap(16.0)
        .child(access_group)
        .child(add_form)
        .child(settings_group(t, Some("Paired devices"), device_rows))
}

#[cfg(test)]
mod phones_remote_tests {
    use crate::state::{PhonesTab, SettingsSection, WatchmanState};
    use rune::{Env, Runtime};
    use watchman_engine::RelayPhoneRecord;

    /// Verifies Settings › Phones › Remote renders Allow Read / Allow Full controls for relay-paired phones.
    /// Topic: tests
    #[test]
    fn remote_tab_renders_allow_controls_for_relay_paired_phones() {
        let mut st = WatchmanState {
            settings_open: true,
            settings_section: SettingsSection::Phones,
            ..WatchmanState::default()
        };
        st.sys.phones_tab = PhonesTab::Remote;
        st.sys.relay_phones = vec![RelayPhoneRecord {
            device_id: "phone-test-01".into(),
            name: "Test iPhone".into(),
            created_at: 1,
            last_seen: None,
        }];
        let mut rt = Runtime::new(st, crate::shell::view, (1100.0, 780.0), Env::new(true, 1.0));
        rt.frame(0.0);
        assert!(rt.find("phones-relay-allow-read-phone-test-01").is_some());
        assert!(rt.find("phones-relay-allow-full-phone-test-01").is_some());
    }
}
