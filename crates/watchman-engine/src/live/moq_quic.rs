//! Native Rust QUIC (`quinn` + `rustls` TLS 1.3) `moq-lite-07` dialer and session runner
//! for `live.incord.ai` WebTransport/MoQ interoperability (`BLK-03`).
//!
//! Uses `moq_wire.rs` RFC-9000 varint & `moq-lite-07` control frames over a QUIC bidirectional
//! control stream (`ALPN: moq-00`, `h3`) and unidirectional QUIC streams for media/chat/presence
//! payloads, with bounded timeouts, `stop`-cancellable connect/handshake/IO, and automatic
//! fallback to `tungstenite` TLS WebSocket in `transport.rs`. Zero `unsafe`, zero WebView.

#![deny(unsafe_code)]

use std::future::Future;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, mpsc};
use std::time::Duration;

use serde_json::json;
use tokio::time::Instant;

use super::moq_wire::{
    MOQ_LITE_ALPN, MOQ_LITE_DRAFT_VERSION, MoqControlFrame, build_moq_webtransport_url,
    decode_moq_frame, encode_moq_frame,
};
use super::transport::{LiveTransportEvent, LiveTransportOutbound, parse_inbound_live_json};

const QUIC_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const MOQ_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(4);
const MOQ_STREAM_IO_TIMEOUT: Duration = Duration::from_secs(2);
const MOQ_SHUTDOWN_TIMEOUT: Duration = Duration::from_millis(250);
const MAX_MOQ_CONTROL_FRAME_BYTES: usize = 16 * 1024;
const MAX_MOQ_INBOUND_STREAM_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MoqQuicTarget {
    pub host: String,
    pub port: u16,
    pub path_and_query: String,
    pub display_url: String,
}

async fn wait_for_stop(stop: &AtomicBool) {
    while !stop.load(Ordering::Relaxed) {
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

async fn run_bounded<T, F: Future<Output = T>>(
    stop: &AtomicBool,
    deadline: Instant,
    fut: F,
    timeout_msg: &str,
) -> Result<T, String> {
    if stop.load(Ordering::Relaxed) {
        return Err("Cancelled".into());
    }
    tokio::select! {
        biased;
        _ = wait_for_stop(stop) => Err("Cancelled".into()),
        res = tokio::time::timeout_at(deadline, fut) => {
            res.map_err(|_| timeout_msg.to_string())
        }
    }
}

/// Parses a `live.incord.ai` MoQ relay URL (`https://`, `moq://`, `wss://`) + room + JWT
/// into a validated QUIC dial target `(host, port, path_and_query)`.
pub fn parse_moq_quic_endpoint(
    relay_url: &str,
    room_id: &str,
    token: &str,
) -> Result<MoqQuicTarget, String> {
    let trimmed = relay_url.trim();
    if trimmed.is_empty() {
        return Err("MoQ relay URL is empty".into());
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("MoQ relay URL contains invalid control or whitespace characters".into());
    }
    let normalized = if trimmed.len() >= 6 && trimmed[..6].eq_ignore_ascii_case("moq://") {
        format!("https://{}", &trimmed[6..])
    } else if trimmed.len() >= 8 && trimmed[..8].eq_ignore_ascii_case("https://") {
        format!("https://{}", &trimmed[8..])
    } else if trimmed.len() >= 7 && trimmed[..7].eq_ignore_ascii_case("http://") {
        format!("http://{}", &trimmed[7..])
    } else if trimmed.len() >= 6 && trimmed[..6].eq_ignore_ascii_case("wss://") {
        format!("wss://{}", &trimmed[6..])
    } else if trimmed.len() >= 5 && trimmed[..5].eq_ignore_ascii_case("ws://") {
        format!("ws://{}", &trimmed[5..])
    } else {
        trimmed.to_string()
    };
    let full = build_moq_webtransport_url(&normalized, room_id, token)?;
    let rest = full
        .strip_prefix("https://")
        .or_else(|| full.strip_prefix("http://"))
        .ok_or_else(|| format!("Unsupported MoQ QUIC URL scheme: {full}"))?;

    let (authority, path_and_query) = match rest.find(['/', '?']) {
        Some(idx) => {
            let tail = &rest[idx..];
            let pq = if tail.starts_with('/') {
                tail.to_string()
            } else {
                format!("/{tail}")
            };
            (&rest[..idx], pq)
        }
        None => (rest, "/".to_string()),
    };

    if authority.is_empty() || authority.contains('@') {
        return Err("Invalid MoQ QUIC authority".into());
    }

    let (host, port) = if let Some(bracketed) = authority.strip_prefix('[') {
        let end = bracketed
            .find(']')
            .ok_or_else(|| "Unclosed IPv6 host bracket in MoQ URL".to_string())?;
        let h = &bracketed[..end];
        let after = &bracketed[end + 1..];
        let p = if after.is_empty() {
            443
        } else if let Some(p_str) = after.strip_prefix(':') {
            let parsed: u16 = p_str
                .parse()
                .map_err(|_| format!("Invalid MoQ port: {p_str}"))?;
            if parsed == 0 {
                return Err("MoQ port must be non-zero".into());
            }
            parsed
        } else {
            return Err("Invalid IPv6 authority suffix in MoQ URL".into());
        };
        (h.to_string(), p)
    } else if let Some((h, p_str)) = authority.rsplit_once(':') {
        if h.contains(':') {
            return Err("Unbracketed IPv6 or multi-colon authority in MoQ URL".into());
        }
        let parsed: u16 = p_str
            .parse()
            .map_err(|_| format!("Invalid MoQ port: {p_str}"))?;
        if parsed == 0 {
            return Err("MoQ port must be non-zero".into());
        }
        (h.to_string(), parsed)
    } else {
        (authority.to_string(), 443)
    };

    if host.is_empty() {
        return Err("Missing host in MoQ relay URL".into());
    }

    Ok(MoqQuicTarget {
        host,
        port,
        path_and_query,
        display_url: full,
    })
}

/// Builds a TLS 1.3 `quinn::ClientConfig` pinned to `webpki-roots` with `moq-00` and `h3` ALPN.
pub fn build_moq_quic_client_config() -> Result<quinn::ClientConfig, String> {
    let roots = rustls::RootCertStore {
        roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
    };
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut tls = rustls::ClientConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13])
        .map_err(|e| format!("QUIC TLS 1.3 unavailable: {e}"))?
        .with_root_certificates(roots)
        .with_no_client_auth();
    tls.alpn_protocols = vec![MOQ_LITE_ALPN.as_bytes().to_vec(), b"h3".to_vec()];
    let quic_crypto = quinn::crypto::rustls::QuicClientConfig::try_from(tls)
        .map_err(|e| format!("Failed initializing QUIC crypto config: {e}"))?;
    Ok(quinn::ClientConfig::new(Arc::new(quic_crypto)))
}

/// Attempts a native UDP/QUIC `moq-lite-07` session. Returns `Err` only if the initial QUIC
/// connect or `ClientSetup`/`ServerSetup`/`Announce` handshake fails (allowing caller to fall
/// back to TLS WebSocket). Once connected, runs until `stop` is set or the remote peer closes.
pub(crate) fn try_run_moq_quic_session(
    relay_url: &str,
    room_id: &str,
    token: &str,
    display_name: &str,
    stop: &Arc<AtomicBool>,
    out_rx: &mpsc::Receiver<LiveTransportOutbound>,
    in_tx: &mpsc::Sender<LiveTransportEvent>,
) -> Result<(), String> {
    let target = parse_moq_quic_endpoint(relay_url, room_id, token)?;
    let client_cfg = build_moq_quic_client_config()?;
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| format!("Failed building QUIC runtime: {e}"))?;

    let res = rt.block_on(async move {
        let connect_deadline = Instant::now() + QUIC_CONNECT_TIMEOUT;
        let addr_spec = format!("{}:{}", target.host, target.port);
        let remote_addr = run_bounded(
            stop,
            connect_deadline,
            tokio::net::lookup_host(addr_spec.as_str()),
            "Timed out resolving MoQ host",
        )
        .await?
        .map_err(|e| format!("DNS lookup failed for {}: {e}", target.host))?
        .next()
        .ok_or_else(|| format!("No socket address resolved for {}", target.host))?;

        let bind_addr = match remote_addr {
            SocketAddr::V4(_) => SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), 0),
            SocketAddr::V6(_) => SocketAddr::new(IpAddr::V6(Ipv6Addr::UNSPECIFIED), 0),
        };
        let mut endpoint = quinn::Endpoint::client(bind_addr)
            .map_err(|e| format!("QUIC UDP bind failed: {e}"))?;
        endpoint.set_default_client_config(client_cfg);

        let connecting = endpoint
            .connect(remote_addr, &target.host)
            .map_err(|e| format!("QUIC dial error: {e}"))?;
        let conn = run_bounded(stop, connect_deadline, connecting, "QUIC handshake timed out")
            .await?
            .map_err(|e| format!("QUIC handshake failed: {e}"))?;

        let handshake_deadline = Instant::now() + MOQ_HANDSHAKE_TIMEOUT;
        let (mut ctrl_send, mut ctrl_recv) =
            run_bounded(stop, handshake_deadline, conn.open_bi(), "MoQ control stream timed out")
                .await?
                .map_err(|e| format!("MoQ control stream open failed: {e}"))?;

        let setup_wire = encode_moq_frame(&MoqControlFrame::ClientSetup {
            versions: vec![MOQ_LITE_DRAFT_VERSION],
            path: target.path_and_query.clone(),
        })?;
        run_bounded(
            stop,
            handshake_deadline,
            ctrl_send.write_all(&setup_wire),
            "MoQ ClientSetup write timed out",
        )
        .await?
        .map_err(|e| format!("MoQ ClientSetup write failed: {e}"))?;

        let mut hdr_buf = vec![0u8; MAX_MOQ_CONTROL_FRAME_BYTES];
        let mut filled = 0usize;
        let server_version = loop {
            if filled >= hdr_buf.len() {
                return Err("MoQ ServerSetup frame exceeded maximum size".into());
            }
            let n = run_bounded(
                stop,
                handshake_deadline,
                ctrl_recv.read(&mut hdr_buf[filled..]),
                "MoQ ServerSetup read timed out",
            )
            .await?
            .map_err(|e| format!("MoQ ServerSetup read failed: {e}"))?
            .ok_or_else(|| "MoQ relay closed before ServerSetup".to_string())?;
            filled += n;
            match decode_moq_frame(&hdr_buf[..filled]) {
                Ok((MoqControlFrame::ServerSetup { version }, _)) => break version,
                Ok((other, _)) => {
                    return Err(format!("Unexpected MoQ handshake frame: {other:?}"));
                }
                Err(e) if e.contains("Truncated") => continue,
                Err(e) => return Err(e),
            }
        };
        if server_version != MOQ_LITE_DRAFT_VERSION {
            return Err(format!(
                "Unsupported MoQ server version 0x{server_version:x}"
            ));
        }

        let namespace = vec![
            "live".to_string(),
            room_id.to_string(),
            display_name.to_string(),
        ];
        let ann = encode_moq_frame(&MoqControlFrame::Announce {
            namespace: namespace.clone(),
        })?;
        run_bounded(
            stop,
            handshake_deadline,
            ctrl_send.write_all(&ann),
            "MoQ Announce write timed out",
        )
        .await?
        .map_err(|e| format!("MoQ Announce write failed: {e}"))?;

        let _ = in_tx.send(LiveTransportEvent::Connected {
            url: target.display_url.clone(),
        });

        'session: while !stop.load(Ordering::Relaxed) {
            while !stop.load(Ordering::Relaxed)
                && let Ok(msg) = out_rx.try_recv()
            {
                let payload = match msg {
                    LiveTransportOutbound::Chat { text } => {
                        json!({ "type": "chat", "text": text })
                    }
                    LiveTransportOutbound::VideoJpegBase64 { b64, width, height } => {
                        json!({ "type": "video", "jpeg": b64, "w": width, "h": height })
                    }
                    LiveTransportOutbound::AudioPcmBase64 { b64, sample_rate } => {
                        json!({ "type": "audio", "pcm16": b64, "rate": sample_rate })
                    }
                    LiveTransportOutbound::Presence {
                        speaking,
                        muted,
                        camera,
                        screen,
                    } => {
                        json!({
                            "type": "presence",
                            "speaking": speaking,
                            "muted": muted,
                            "camera": camera,
                            "screen": screen,
                        })
                    }
                };
                let io_deadline = Instant::now() + MOQ_STREAM_IO_TIMEOUT;
                let Ok(Ok(mut uni)) =
                    run_bounded(stop, io_deadline, conn.open_uni(), "MoQ open_uni timed out").await
                else {
                    if !stop.load(Ordering::Relaxed) {
                        let _ = in_tx.send(LiveTransportEvent::Disconnected {
                            reason: "MoQ QUIC connection closed".into(),
                        });
                    }
                    break 'session;
                };
                let bytes = payload.to_string().into_bytes();
                let write_ok = run_bounded(
                    stop,
                    io_deadline,
                    uni.write_all(&bytes),
                    "MoQ write timed out",
                )
                .await
                .is_ok_and(|r| r.is_ok());
                if !write_ok {
                    if !stop.load(Ordering::Relaxed) {
                        let _ = in_tx.send(LiveTransportEvent::Disconnected {
                            reason: "MoQ QUIC write failed or timed out".into(),
                        });
                    }
                    break 'session;
                }
                let _ = uni.finish();
            }

            if stop.load(Ordering::Relaxed) {
                break;
            }

            match tokio::time::timeout(Duration::from_millis(25), conn.accept_uni()).await {
                Ok(Ok(mut recv)) => {
                    let read_deadline = Instant::now() + MOQ_STREAM_IO_TIMEOUT;
                    if let Ok(Ok(bytes)) = run_bounded(
                        stop,
                        read_deadline,
                        recv.read_to_end(MAX_MOQ_INBOUND_STREAM_BYTES),
                        "MoQ inbound stream timed out",
                    )
                    .await
                        && let Ok(txt) = std::str::from_utf8(&bytes)
                        && let Some(ev) = parse_inbound_live_json(txt)
                    {
                        let _ = in_tx.send(ev);
                    }
                }
                Ok(Err(_)) => {
                    let _ = in_tx.send(LiveTransportEvent::Disconnected {
                        reason: "MoQ QUIC peer closed connection".into(),
                    });
                    return Ok(());
                }
                Err(_) => {}
            }
        }

        if let Ok(unann) = encode_moq_frame(&MoqControlFrame::Unannounce { namespace }) {
            let _ = tokio::time::timeout(MOQ_SHUTDOWN_TIMEOUT, ctrl_send.write_all(&unann)).await;
        }
        let _ = ctrl_send.finish();
        conn.close(0u32.into(), b"bye");
        let _ = tokio::time::timeout(MOQ_SHUTDOWN_TIMEOUT, endpoint.wait_idle()).await;
        Ok(())
    });
    rt.shutdown_background();
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_moq_quic_endpoint_handles_https_moq_ports_and_ipv6() {
        let t1 = parse_moq_quic_endpoint("HTTPS://live.incord.ai/moq", "team-1", "jwt1").unwrap();
        assert_eq!(t1.host, "live.incord.ai");
        assert_eq!(t1.port, 443);
        assert_eq!(t1.path_and_query, "/moq/team-1?jwt=jwt1");

        let t2 = parse_moq_quic_endpoint("MOQ://relay.example:4443/live", "r2", "tok").unwrap();
        assert_eq!(t2.host, "relay.example");
        assert_eq!(t2.port, 4443);
        assert_eq!(t2.path_and_query, "/live/r2?jwt=tok");

        let t3 = parse_moq_quic_endpoint("https://[::1]:8443/moq", "r3", "tok").unwrap();
        assert_eq!(t3.host, "::1");
        assert_eq!(t3.port, 8443);
    }

    #[test]
    fn moq_quic_rejects_control_chars_unbracketed_ipv6_and_invalid_ports() {
        assert!(parse_moq_quic_endpoint("https://live.incord.ai\r\n/moq", "r1", "t").is_err());
        assert!(parse_moq_quic_endpoint("https://live.incord.ai:0/moq", "r1", "t").is_err());
        assert!(parse_moq_quic_endpoint("https://user@live.incord.ai/moq", "r1", "t").is_err());
        assert!(parse_moq_quic_endpoint("https://::1/moq", "r1", "t").is_err());
        assert!(parse_moq_quic_endpoint("https://host:8443:9000/moq", "r1", "t").is_err());
        assert!(parse_moq_quic_endpoint("", "r1", "t").is_err());
    }

    #[test]
    fn build_moq_quic_client_config_succeeds_with_moq_and_h3_alpn() {
        let cfg = build_moq_quic_client_config();
        assert!(cfg.is_ok());
    }
}
