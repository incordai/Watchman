//! Pure-Rust Watchman Live Multi-User Room Media & Signaling Transport (`quinn` QUIC `moq-lite-07`
//! primary with `tungstenite` WebSocket fallback).
//! Connects to `LiveMoqJoinGrant.relay_url` (`https://`, `moq://`, `ws://`, `wss://`), negotiates
//! `moq-lite-07` control frames over QUIC when available (falling back seamlessly to WebSocket),
//! sends presence, chat messages, JPEG video keyframes, and PCM audio chunks, and yields remote
//! peer events to `WatchmanLiveState` via a bounded non-blocking channel. Zero `unsafe`, zero WebView.

#![deny(unsafe_code)]

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use base64::Engine as _;
use serde_json::{Value, json};
use tungstenite::Message;

use super::LiveFrameRgba;

#[derive(Clone, Debug)]
pub enum LiveTransportOutbound {
    Chat { text: String },
    VideoJpegBase64 { b64: String, width: u32, height: u32 },
    AudioPcmBase64 { b64: String, sample_rate: u32 },
    Presence { speaking: bool, muted: bool, camera: bool, screen: bool },
}

#[derive(Clone, Debug)]
pub enum LiveTransportEvent {
    Connected { url: String },
    PeerJoined { peer_id: String, name: String },
    PeerLeft { peer_id: String },
    PeerChat { peer_id: String, name: String, text: String },
    PeerFrame { peer_id: String, frame: LiveFrameRgba },
    Disconnected { reason: String },
}

pub struct LiveRoomTransportHandle {
    stop: Arc<AtomicBool>,
    out_tx: mpsc::SyncSender<LiveTransportOutbound>,
    in_rx: Mutex<mpsc::Receiver<LiveTransportEvent>>,
    thread: Option<JoinHandle<()>>,
}

impl LiveRoomTransportHandle {
    /// Connects to a live room WebSocket/MoQ relay URL (`ws://` or `wss://`) using the join token.
    pub fn connect(
        relay_url: &str,
        room_id: &str,
        token: &str,
        display_name: &str,
    ) -> Result<Self, String> {
        let ws_url = normalize_ws_relay_url(relay_url, room_id, token)?;
        let relay_trim = relay_url.trim();
        let try_quic = (relay_trim.len() >= 8 && relay_trim[..8].eq_ignore_ascii_case("https://"))
            || (relay_trim.len() >= 6 && relay_trim[..6].eq_ignore_ascii_case("moq://"));
        let relay_owned = relay_trim.to_string();
        let token_owned = token.to_string();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_bg = stop.clone();
        let (out_tx, out_rx) = mpsc::sync_channel::<LiveTransportOutbound>(32);
        let (in_tx, in_rx) = mpsc::channel::<LiveTransportEvent>();
        let room_owned = room_id.to_string();
        let name_owned = display_name.to_string();

        let thread = thread::Builder::new()
            .name("watchman-live-transport".into())
            .spawn(move || {
                if try_quic
                    && super::moq_quic::try_run_moq_quic_session(
                        &relay_owned,
                        &room_owned,
                        &token_owned,
                        &name_owned,
                        &stop_bg,
                        &out_rx,
                        &in_tx,
                    )
                    .is_ok()
                {
                    return;
                }
                if stop_bg.load(Ordering::Relaxed) {
                    return;
                }
                let Ok((mut socket, _resp)) = tungstenite::connect(&ws_url) else {
                    let _ = in_tx.send(LiveTransportEvent::Disconnected {
                        reason: format!("Could not connect to live relay ({ws_url})"),
                    });
                    return;
                };
                match socket.get_ref() {
                    tungstenite::stream::MaybeTlsStream::Plain(tcp) => {
                        let _ = tcp.set_write_timeout(Some(Duration::from_secs(3)));
                    }
                    tungstenite::stream::MaybeTlsStream::Rustls(tls) => {
                        let _ = tls.get_ref().set_write_timeout(Some(Duration::from_secs(3)));
                    }
                    _ => {}
                }
                let _ = in_tx.send(LiveTransportEvent::Connected { url: ws_url.clone() });
                let hello = json!({
                    "type": "join",
                    "room": room_owned,
                    "name": name_owned,
                });
                if socket.send(Message::Text(hello.to_string().into())).is_err() {
                    let _ = in_tx.send(LiveTransportEvent::Disconnected {
                        reason: "Live relay closed during join handshake".into(),
                    });
                    return;
                }
                match socket.get_ref() {
                    tungstenite::stream::MaybeTlsStream::Plain(tcp) => {
                        let _ = tcp.set_nonblocking(true);
                    }
                    tungstenite::stream::MaybeTlsStream::Rustls(tls) => {
                        let _ = tls.get_ref().set_nonblocking(true);
                    }
                    _ => {}
                }

                while !stop_bg.load(Ordering::Relaxed) {
                    // Flush any previously queued outbound frames before queuing more.
                    match socket.flush() {
                        Ok(()) => {}
                        Err(tungstenite::Error::Io(ref e))
                            if matches!(
                                e.kind(),
                                std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                            ) => {}
                        Err(_) => {
                            let _ = in_tx.send(LiveTransportEvent::Disconnected {
                                reason: "Live relay flush closed".into(),
                            });
                            return;
                        }
                    }

                    // Drain outbound messages (treating WouldBlock/TimedOut as transient backpressure).
                    while let Ok(msg) = out_rx.try_recv() {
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
                        match socket.write(Message::Text(payload.to_string().into())) {
                            Ok(()) => {
                                match socket.flush() {
                                    Ok(()) => {}
                                    Err(tungstenite::Error::Io(ref e))
                                        if matches!(
                                            e.kind(),
                                            std::io::ErrorKind::WouldBlock
                                                | std::io::ErrorKind::TimedOut
                                        ) =>
                                    {
                                        break;
                                    }
                                    Err(_) => {
                                        let _ = in_tx.send(LiveTransportEvent::Disconnected {
                                            reason: "Live relay write closed".into(),
                                        });
                                        return;
                                    }
                                }
                            }
                            Err(tungstenite::Error::Io(ref e))
                                if matches!(
                                    e.kind(),
                                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                                ) =>
                            {
                                break;
                            }
                            Err(_) => {
                                let _ = in_tx.send(LiveTransportEvent::Disconnected {
                                    reason: "Live relay write closed".into(),
                                });
                                return;
                            }
                        }
                    }

                    // Poll incoming messages
                    match socket.read() {
                        Ok(Message::Text(txt)) => {
                            if let Some(ev) = parse_inbound_live_json(&txt) {
                                let _ = in_tx.send(ev);
                            }
                        }
                        Ok(Message::Close(_)) => {
                            let _ = in_tx.send(LiveTransportEvent::Disconnected {
                                reason: "Live room closed by server".into(),
                            });
                            return;
                        }
                        Ok(_) => {}
                        Err(tungstenite::Error::Io(ref e))
                            if matches!(
                                e.kind(),
                                std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                            ) => {}
                        Err(_) => {
                            let _ = in_tx.send(LiveTransportEvent::Disconnected {
                                reason: "Live relay disconnected".into(),
                            });
                            return;
                        }
                    }
                    thread::sleep(Duration::from_millis(25));
                }
                let _ = socket.close(None);
            })
            .map_err(|e| format!("Failed starting live transport thread: {e}"))?;

        Ok(Self {
            stop,
            out_tx,
            in_rx: Mutex::new(in_rx),
            thread: Some(thread),
        })
    }

    pub fn send_video_frame(&self, frame: &LiveFrameRgba) {
        if let Ok(b64) = frame.to_jpeg_base64(480) {
            let _ = self.out_tx.try_send(LiveTransportOutbound::VideoJpegBase64 {
                b64,
                width: frame.width,
                height: frame.height,
            });
        }
    }

    pub fn send_chat(&self, text: String) {
        let _ = self.out_tx.try_send(LiveTransportOutbound::Chat { text });
    }

    pub fn send_presence(&self, speaking: bool, muted: bool, camera: bool, screen: bool) {
        let _ = self.out_tx.try_send(LiveTransportOutbound::Presence {
            speaking,
            muted,
            camera,
            screen,
        });
    }

    pub fn poll_events(&self) -> Vec<LiveTransportEvent> {
        let mut out = Vec::new();
        if let Ok(rx) = self.in_rx.lock() {
            while let Ok(ev) = rx.try_recv() {
                out.push(ev);
            }
        }
        out
    }

    pub fn disconnect(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(h) = self.thread.take() {
            let _ = h.join();
        }
    }
}

impl Drop for LiveRoomTransportHandle {
    fn drop(&mut self) {
        self.disconnect();
    }
}

pub fn normalize_ws_relay_url(relay_url: &str, room_id: &str, token: &str) -> Result<String, String> {
    let base = relay_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("Relay URL is empty.".into());
    }
    let ws_base = if base.len() >= 8 && base[..8].eq_ignore_ascii_case("https://") {
        format!("wss://{}", &base[8..])
    } else if base.len() >= 6 && base[..6].eq_ignore_ascii_case("moq://") {
        format!("wss://{}", &base[6..])
    } else if base.len() >= 7 && base[..7].eq_ignore_ascii_case("http://") {
        format!("ws://{}", &base[7..])
    } else if base.len() >= 6 && base[..6].eq_ignore_ascii_case("wss://") {
        format!("wss://{}", &base[6..])
    } else if base.len() >= 5 && base[..5].eq_ignore_ascii_case("ws://") {
        format!("ws://{}", &base[5..])
    } else {
        return Err(format!("Unsupported live relay scheme: {base}"));
    };
    let sep = if ws_base.contains('?') { '&' } else { '?' };
    Ok(format!(
        "{ws_base}{sep}room={}&token={}",
        crate::url_encode(room_id),
        crate::url_encode(token),
    ))
}

pub fn parse_inbound_live_json(raw: &str) -> Option<LiveTransportEvent> {
    let v: Value = serde_json::from_str(raw).ok()?;
    let ty = v.get("type").and_then(Value::as_str)?;
    let peer_id = v.get("peer_id").and_then(Value::as_str).unwrap_or("peer").to_string();
    match ty {
        "peer_joined" => Some(LiveTransportEvent::PeerJoined {
            peer_id,
            name: v.get("name").and_then(Value::as_str).unwrap_or("Guest").to_string(),
        }),
        "peer_left" => Some(LiveTransportEvent::PeerLeft { peer_id }),
        "chat" => Some(LiveTransportEvent::PeerChat {
            peer_id,
            name: v.get("name").and_then(Value::as_str).unwrap_or("Guest").to_string(),
            text: v.get("text").and_then(Value::as_str).unwrap_or("").to_string(),
        }),
        "video" => {
            let b64 = v.get("jpeg").and_then(Value::as_str)?;
            let bytes = base64::engine::general_purpose::STANDARD.decode(b64).ok()?;
            let img = image::load_from_memory(&bytes).ok()?.to_rgba8();
            Some(LiveTransportEvent::PeerFrame {
                peer_id,
                frame: LiveFrameRgba::from_rgba_image(img, 480),
            })
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_http_and_https_relay_urls_to_websocket() {
        let u = normalize_ws_relay_url("https://live.incord.ai/moq", "team-1", "tok123").unwrap();
        assert_eq!(u, "wss://live.incord.ai/moq?room=team-1&token=tok123");
        let u2 = normalize_ws_relay_url("http://127.0.0.1:9200/ws", "r1", "t").unwrap();
        assert_eq!(u2, "ws://127.0.0.1:9200/ws?room=r1&token=t");
    }
}
