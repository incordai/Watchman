//! Pure-Rust RFC 6455 WebSocket handshake & framing (`runtime/ws.rs`, zero extra deps, zero `unsafe`).
//! Powers `GET /ws` on `LocalRpcServer` for phones and live event subscribers (`events.subscribe`).

#![deny(unsafe_code)]

use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::Duration;

use serde_json::{Value, json};

use super::devices::DeviceAccess;
use super::events::{subscribe_runtime_events, unsubscribe_runtime_events};
use super::methods::dispatch_local_rpc_with_access;
use super::phone_link::verify_paired_device_token;
use crate::read_owner_token;

const WS_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/// Pure-Rust SHA-1 (RFC 3174) strictly for RFC 6455 `Sec-WebSocket-Accept` handshake.
fn sha1(input: &[u8]) -> [u8; 20] {
    let mut h: [u32; 5] = [
        0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0,
    ];
    let bit_len = (input.len() as u64) * 8;
    let mut msg = input.to_vec();
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in msg.as_chunks::<64>().0 {
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let [mut a, mut b, mut c, mut d, mut e] = h;
        for (i, &wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A827999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDCu32),
                _ => (b ^ c ^ d, 0xCA62C1D6u32),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
    }
    let mut out = [0u8; 20];
    for (i, &word) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

fn b64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

/// Computes the exact RFC 6455 `Sec-WebSocket-Accept` response header value.
pub fn compute_ws_accept(client_key: &str) -> String {
    let digest = sha1(format!("{}{WS_GUID}", client_key.trim()).as_bytes());
    b64_encode(&digest)
}

/// Encodes one unmasked server-to-client WebSocket text frame (opcode 0x1).
pub fn encode_ws_text_frame(payload: &str) -> Vec<u8> {
    let bytes = payload.as_bytes();
    let mut frame = Vec::with_capacity(bytes.len() + 10);
    frame.push(0x81);
    if bytes.len() < 126 {
        frame.push(bytes.len() as u8);
    } else if bytes.len() <= u16::MAX as usize {
        frame.push(126);
        frame.extend_from_slice(&(bytes.len() as u16).to_be_bytes());
    } else {
        frame.push(127);
        frame.extend_from_slice(&(bytes.len() as u64).to_be_bytes());
    }
    frame.extend_from_slice(bytes);
    frame
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WsFrame {
    Text(String),
    Ping(Vec<u8>),
    Close,
}

/// Reads one client WebSocket frame (max 256 KiB).
pub fn read_ws_frame(stream: &mut TcpStream) -> std::io::Result<WsFrame> {
    let mut hdr = [0u8; 2];
    stream.read_exact(&mut hdr)?;
    let opcode = hdr[0] & 0x0F;
    let masked = (hdr[1] & 0x80) != 0;
    let mut len = (hdr[1] & 0x7F) as usize;
    if len == 126 {
        let mut ext = [0u8; 2];
        stream.read_exact(&mut ext)?;
        len = u16::from_be_bytes(ext) as usize;
    } else if len == 127 {
        let mut ext = [0u8; 8];
        stream.read_exact(&mut ext)?;
        let raw_len = u64::from_be_bytes(ext);
        if raw_len > 262_144 {
            return Ok(WsFrame::Close);
        }
        len = raw_len as usize;
    }
    if len > 262_144 {
        return Ok(WsFrame::Close);
    }
    let mut mask = [0u8; 4];
    if masked {
        stream.read_exact(&mut mask)?;
    }
    let mut data = vec![0u8; len];
    if len > 0 {
        stream.read_exact(&mut data)?;
    }
    if masked {
        for (i, b) in data.iter_mut().enumerate() {
            *b ^= mask[i % 4];
        }
    }
    match opcode {
        0x1 => Ok(WsFrame::Text(String::from_utf8_lossy(&data).into_owned())),
        0x8 => Ok(WsFrame::Close),
        0x9 => Ok(WsFrame::Ping(data)),
        _ => Ok(WsFrame::Text(String::new())),
    }
}

/// Upgrades an HTTP connection to WebSocket and serves RPC + live event subscriptions.
/// Supports BOTH header-authenticated sessions (`is_owner` / `is_full`) AND LAN phone
/// clients that connect to `/` without headers and authenticate per-frame via `{token}`.
pub(crate) fn serve_ws_session(
    mut stream: TcpStream,
    ws_key: &str,
    header_authorized: bool,
    is_owner: bool,
    is_full_access: bool,
) -> std::io::Result<()> {
    let accept = compute_ws_accept(ws_key);
    let handshake = format!(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
    );
    stream.write_all(handshake.as_bytes())?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(80)));

    let mut active_sub: Option<(u64, std::sync::mpsc::Receiver<super::events::RuntimeEvent>)> = None;

    loop {
        if let Some((sub_id, ref rx)) = active_sub {
            let mut write_failed = false;
            while let Ok(ev) = rx.try_recv() {
                // Exact mobile wire format (`bridge.ts:965-979`): string `subscription`, `event`, `payload`.
                let msg = json!({
                    "subscription": sub_id.to_string(),
                    "event": ev.kind,
                    "topic": ev.topic,
                    "payload": ev.payload,
                })
                .to_string();
                if stream.write_all(&encode_ws_text_frame(&msg)).is_err() {
                    write_failed = true;
                    break;
                }
            }
            if write_failed {
                break;
            }
        }
        match read_ws_frame(&mut stream) {
            Ok(WsFrame::Close) => break,
            Ok(WsFrame::Ping(p)) => {
                let mut pong = vec![0x8A, p.len().min(125) as u8];
                pong.extend_from_slice(&p[..p.len().min(125)]);
                let _ = stream.write_all(&pong);
            }
            Ok(WsFrame::Text(txt)) if !txt.trim().is_empty() => {
                let reply = handle_ws_rpc_message(
                    &txt,
                    header_authorized,
                    is_owner,
                    is_full_access,
                    &mut active_sub,
                );
                if stream
                    .write_all(&encode_ws_text_frame(&reply.to_string()))
                    .is_err()
                {
                    break;
                }
            }
            Ok(WsFrame::Text(_)) => {}
            Err(ref e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) => {}
            Err(_) => break,
        }
    }

    if let Some((sub_id, _)) = active_sub {
        unsubscribe_runtime_events(sub_id);
    }
    Ok(())
}

/// Parses, authenticates, and dispatches one JSON-RPC or event-subscription WebSocket text frame.
/// Topic: pwa phone link
fn handle_ws_rpc_message(
    raw: &str,
    header_authorized: bool,
    header_owner: bool,
    header_full: bool,
    active_sub: &mut Option<(u64, std::sync::mpsc::Receiver<super::events::RuntimeEvent>)>,
) -> Value {
    let Ok(req) = serde_json::from_str::<Value>(raw) else {
        return json!({ "ok": false, "error": { "code": "invalid_params", "message": "Invalid JSON" } });
    };
    let id = req.get("id").cloned().unwrap_or(Value::Null);
    let method = req.get("method").and_then(Value::as_str).unwrap_or("");
    let params = req.get("params").unwrap_or(&Value::Null);

    let (authed, is_owner, is_full) = if header_authorized {
        (true, header_owner, header_full)
    } else if let Some(frame_tok) = req.get("token").and_then(Value::as_str) {
        if let Some(owner_tok) = read_owner_token()
            && super::devices::constant_time_eq(frame_tok.trim(), &owner_tok)
        {
            (true, true, true)
        } else if let Some(access) = verify_paired_device_token(frame_tok) {
            (true, false, matches!(access, DeviceAccess::Full))
        } else {
            (false, false, false)
        }
    } else {
        (false, false, false)
    };
    if !authed {
        return json!({
            "id": id,
            "ok": false,
            "error": { "code": "unauthorized", "message": "Valid device or owner token required." }
        });
    }

    if method == "events.subscribe" {
        if let Some((old_id, _)) = active_sub.take() {
            unsubscribe_runtime_events(old_id);
        }
        let topics: Vec<String> = params
            .get("topics")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .map(String::from)
                    .collect()
            })
            .unwrap_or_default();
        let (sub_id, rx) = subscribe_runtime_events(&topics);
        *active_sub = Some((sub_id, rx));
        // Return string subscription ID matching `bridge.ts` (`typeof message.subscription === "string"`).
        return json!({ "id": id, "ok": true, "result": { "subscription": sub_id.to_string(), "topics": topics } });
    }
    if method == "events.unsubscribe" {
        let removed = active_sub
            .take()
            .is_some_and(|(sid, _)| unsubscribe_runtime_events(sid));
        return json!({ "id": id, "ok": true, "result": { "unsubscribed": removed } });
    }
    match dispatch_local_rpc_with_access(method, params, is_owner, is_full) {
        Ok(result) => json!({ "id": id, "ok": true, "result": result }),
        Err((code, message)) => json!({
            "id": id,
            "ok": false,
            "error": { "code": code, "message": message }
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_rfc6455_test_vector_accept_key() {
        // Official RFC 6455 Section 1.3 test vector
        assert_eq!(
            compute_ws_accept("dGhlIHNhbXBsZSBub25jZQ=="),
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
        );
    }

    #[test]
    fn encodes_text_frames_correctly() {
        let f = encode_ws_text_frame("hello");
        assert_eq!(f[0], 0x81);
        assert_eq!(f[1], 5);
        assert_eq!(&f[2..], b"hello");
    }
}
