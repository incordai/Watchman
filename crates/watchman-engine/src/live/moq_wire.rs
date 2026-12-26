//! Native Rust `moq-lite-07` protocol framing, QUIC varint codec, and catalog/track
//! announcement structures for `live.incord.ai` WebTransport/MoQ interoperability (`BLK-03`).
//!
//! Implements RFC-9000 variable-length integer encoding, `moq-lite-07` setup/announce/subscribe
//! control frames, and the `@moq/hang` JSON catalog format used by `live.incord.ai` web guests,
//! so desktop Watchman and web-guest MoQ endpoints share wire-compatible session negotiation.

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};

pub const MOQ_LITE_DRAFT_VERSION: u64 = 0xff00_0007;
pub const MOQ_LITE_ALPN: &str = "moq-00";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MoqTrackSpec {
    pub name: String,
    pub codec: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub sample_rate: Option<u32>,
    pub channels: Option<u8>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MoqBroadcastCatalog {
    pub broadcast: String,
    #[serde(default)]
    pub video: Vec<MoqTrackSpec>,
    #[serde(default)]
    pub audio: Vec<MoqTrackSpec>,
    #[serde(default)]
    pub chat_track: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MoqControlFrame {
    ClientSetup {
        versions: Vec<u64>,
        path: String,
    },
    ServerSetup {
        version: u64,
    },
    Announce {
        namespace: Vec<String>,
    },
    Unannounce {
        namespace: Vec<String>,
    },
    Subscribe {
        id: u64,
        namespace: Vec<String>,
        track: String,
    },
    SubscribeOk {
        id: u64,
    },
    Unsubscribe {
        id: u64,
    },
}

/// Encodes a QUIC RFC-9000 variable-length integer (up to 2^62 - 1).
pub fn encode_quic_varint(val: u64, out: &mut Vec<u8>) -> Result<(), String> {
    if val < (1 << 6) {
        out.push(val as u8);
    } else if val < (1 << 14) {
        out.extend_from_slice(&((val as u16) | 0x4000).to_be_bytes());
    } else if val < (1 << 30) {
        out.extend_from_slice(&((val as u32) | 0x8000_0000).to_be_bytes());
    } else if val < (1 << 62) {
        out.extend_from_slice(&(val | 0xC000_0000_0000_0000).to_be_bytes());
    } else {
        return Err("QUIC varint overflow (>= 2^62)".into());
    }
    Ok(())
}

/// Decodes a QUIC RFC-9000 variable-length integer, returning `(value, bytes_consumed)`.
pub fn decode_quic_varint(input: &[u8]) -> Result<(u64, usize), String> {
    let first = *input.first().ok_or("Truncated QUIC varint")?;
    let tag = first >> 6;
    let len = 1usize << tag;
    if input.len() < len {
        return Err("Truncated QUIC varint payload".into());
    }
    let mut val = u64::from(first & 0x3f);
    for &b in &input[1..len] {
        val = (val << 8) | u64::from(b);
    }
    Ok((val, len))
}

fn encode_str(s: &str, out: &mut Vec<u8>) -> Result<(), String> {
    encode_quic_varint(s.len() as u64, out)?;
    out.extend_from_slice(s.as_bytes());
    Ok(())
}

fn decode_str(input: &[u8]) -> Result<(String, usize), String> {
    let (len, n) = decode_quic_varint(input)?;
    let len = usize::try_from(len).map_err(|_| "MoQ string length overflow".to_string())?;
    let end = n
        .checked_add(len)
        .ok_or_else(|| "MoQ string length overflow".to_string())?;
    if input.len() < end {
        return Err("Truncated MoQ string".into());
    }
    let s = String::from_utf8(input[n..end].to_vec())
        .map_err(|_| "Invalid UTF-8 in MoQ string".to_string())?;
    Ok((s, end))
}

fn encode_tuple(parts: &[String], out: &mut Vec<u8>) -> Result<(), String> {
    encode_quic_varint(parts.len() as u64, out)?;
    for p in parts {
        encode_str(p, out)?;
    }
    Ok(())
}

fn decode_tuple(input: &[u8]) -> Result<(Vec<String>, usize), String> {
    let (count, mut off) = decode_quic_varint(input)?;
    if count > 64 {
        return Err(format!("MoQ tuple element count {count} exceeds limit (64)"));
    }
    let count = count as usize;
    let mut parts = Vec::with_capacity(count);
    for _ in 0..count {
        let (s, n) = decode_str(&input[off..])?;
        parts.push(s);
        off = off
            .checked_add(n)
            .ok_or_else(|| "MoQ tuple offset overflow".to_string())?;
    }
    Ok((parts, off))
}

/// Serializes a `moq-lite-07` control frame (`type || length || payload`).
pub fn encode_moq_frame(frame: &MoqControlFrame) -> Result<Vec<u8>, String> {
    let mut payload = Vec::new();
    let kind: u64 = match frame {
        MoqControlFrame::ClientSetup { versions, path } => {
            encode_quic_varint(versions.len() as u64, &mut payload)?;
            for &v in versions {
                encode_quic_varint(v, &mut payload)?;
            }
            encode_str(path, &mut payload)?;
            0x40
        }
        MoqControlFrame::ServerSetup { version } => {
            encode_quic_varint(*version, &mut payload)?;
            0x41
        }
        MoqControlFrame::Announce { namespace } => {
            encode_tuple(namespace, &mut payload)?;
            0x06
        }
        MoqControlFrame::Unannounce { namespace } => {
            encode_tuple(namespace, &mut payload)?;
            0x09
        }
        MoqControlFrame::Subscribe {
            id,
            namespace,
            track,
        } => {
            encode_quic_varint(*id, &mut payload)?;
            encode_tuple(namespace, &mut payload)?;
            encode_str(track, &mut payload)?;
            0x03
        }
        MoqControlFrame::SubscribeOk { id } => {
            encode_quic_varint(*id, &mut payload)?;
            0x04
        }
        MoqControlFrame::Unsubscribe { id } => {
            encode_quic_varint(*id, &mut payload)?;
            0x0a
        }
    };
    let mut wire = Vec::with_capacity(payload.len() + 8);
    encode_quic_varint(kind, &mut wire)?;
    encode_quic_varint(payload.len() as u64, &mut wire)?;
    wire.extend_from_slice(&payload);
    Ok(wire)
}

/// Decodes a `moq-lite-07` control frame, returning `(frame, bytes_consumed)`.
pub fn decode_moq_frame(input: &[u8]) -> Result<(MoqControlFrame, usize), String> {
    let (kind, k_len) = decode_quic_varint(input)?;
    let (body_len, b_len) = decode_quic_varint(&input[k_len..])?;
    let body_len =
        usize::try_from(body_len).map_err(|_| "MoQ control frame length overflow".to_string())?;
    let body_start = k_len
        .checked_add(b_len)
        .ok_or_else(|| "MoQ control frame offset overflow".to_string())?;
    let body_end = body_start
        .checked_add(body_len)
        .ok_or_else(|| "MoQ control frame length overflow".to_string())?;
    if input.len() < body_end {
        return Err("Truncated MoQ control frame".into());
    }
    let body = &input[body_start..body_end];
    let frame = match kind {
        0x40 => {
            let (count, mut off) = decode_quic_varint(body)?;
            if count > 32 {
                return Err(format!(
                    "ClientSetup version count {count} exceeds limit (32)"
                ));
            }
            let count = count as usize;
            let mut versions = Vec::with_capacity(count);
            for _ in 0..count {
                let (v, n) = decode_quic_varint(&body[off..])?;
                versions.push(v);
                off = off
                    .checked_add(n)
                    .ok_or_else(|| "ClientSetup offset overflow".to_string())?;
            }
            let (path, _) = decode_str(&body[off..])?;
            MoqControlFrame::ClientSetup { versions, path }
        }
        0x41 => {
            let (version, _) = decode_quic_varint(body)?;
            MoqControlFrame::ServerSetup { version }
        }
        0x06 => {
            let (namespace, _) = decode_tuple(body)?;
            MoqControlFrame::Announce { namespace }
        }
        0x09 => {
            let (namespace, _) = decode_tuple(body)?;
            MoqControlFrame::Unannounce { namespace }
        }
        0x03 => {
            let (id, off1) = decode_quic_varint(body)?;
            let (namespace, off2) = decode_tuple(&body[off1..])?;
            let (track, _) = decode_str(&body[off1 + off2..])?;
            MoqControlFrame::Subscribe {
                id,
                namespace,
                track,
            }
        }
        0x04 => {
            let (id, _) = decode_quic_varint(body)?;
            MoqControlFrame::SubscribeOk { id }
        }
        0x0a => {
            let (id, _) = decode_quic_varint(body)?;
            MoqControlFrame::Unsubscribe { id }
        }
        other => return Err(format!("Unknown MoQ control frame type 0x{other:x}")),
    };
    Ok((frame, body_end))
}

/// Builds the canonical `live.incord.ai` WebTransport MoQ endpoint URL (`https://<host>/<room>?jwt=<tok>`).
pub fn build_moq_webtransport_url(relay_url: &str, room_id: &str, token: &str) -> Result<String, String> {
    let base = relay_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("MoQ relay URL is empty".into());
    }
    let https_base = if let Some(rest) = base.strip_prefix("wss://") {
        format!("https://{rest}")
    } else if let Some(rest) = base.strip_prefix("ws://") {
        format!("http://{rest}")
    } else if base.starts_with("https://") || base.starts_with("http://") {
        base.to_string()
    } else {
        return Err(format!("Unsupported MoQ relay URL: {base}"));
    };
    Ok(format!(
        "{https_base}/{}?jwt={}",
        crate::url_encode(room_id.trim()),
        crate::url_encode(token.trim())
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrips_quic_varints_and_moq_lite_control_frames() {
        for sample in [0u64, 63, 64, 16_383, 16_384, 1_073_741_823, MOQ_LITE_DRAFT_VERSION] {
            let mut buf = Vec::new();
            encode_quic_varint(sample, &mut buf).unwrap();
            let (decoded, used) = decode_quic_varint(&buf).unwrap();
            assert_eq!(decoded, sample);
            assert_eq!(used, buf.len());
        }

        let frames = vec![
            MoqControlFrame::ClientSetup {
                versions: vec![MOQ_LITE_DRAFT_VERSION],
                path: "/room/team-1".into(),
            },
            MoqControlFrame::ServerSetup {
                version: MOQ_LITE_DRAFT_VERSION,
            },
            MoqControlFrame::Announce {
                namespace: vec!["live".into(), "team-1".into(), "uma".into()],
            },
            MoqControlFrame::Subscribe {
                id: 7,
                namespace: vec!["live".into(), "team-1".into()],
                track: "catalog.json".into(),
            },
            MoqControlFrame::SubscribeOk { id: 7 },
        ];
        for f in frames {
            let wire = encode_moq_frame(&f).unwrap();
            let (out, n) = decode_moq_frame(&wire).unwrap();
            assert_eq!(out, f);
            assert_eq!(n, wire.len());
        }
        let url = build_moq_webtransport_url("https://live.incord.ai/moq", "team-1", "jwt123").unwrap();
        assert_eq!(url, "https://live.incord.ai/moq/team-1?jwt=jwt123");

        // Regression: oversized ClientSetup version count (>32) and tuple (>64) must return Err
        let mut bad_setup = Vec::new();
        encode_quic_varint(0x40, &mut bad_setup).unwrap();
        let mut bad_body = Vec::new();
        encode_quic_varint(33, &mut bad_body).unwrap();
        for i in 0..33u64 {
            encode_quic_varint(i, &mut bad_body).unwrap();
        }
        encode_str("/x", &mut bad_body).unwrap();
        encode_quic_varint(bad_body.len() as u64, &mut bad_setup).unwrap();
        bad_setup.extend_from_slice(&bad_body);
        assert!(decode_moq_frame(&bad_setup).is_err());

        let mut bad_tuple = Vec::new();
        encode_quic_varint(65, &mut bad_tuple).unwrap();
        assert!(decode_tuple(&bad_tuple).is_err());
    }
}
