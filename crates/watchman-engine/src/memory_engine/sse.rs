//! Pure-Rust background SSE listener for `owner/stream` and `memory/notifications/sse`
//! (zero extra dependencies, zero `unsafe`, automatic backoff reconnect).

#![deny(unsafe_code)]

use std::io::{BufRead, BufReader};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use crate::{client_with_timeout, engine_api, read_owner_token};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SseMessage {
    pub event: String,
    pub data: String,
}

/// Parses a single SSE stream block (`event:` / `data:` lines separated by blank line).
pub fn parse_sse_block(block: &str) -> Option<SseMessage> {
    let mut event = String::from("message");
    let mut data_lines = Vec::new();
    for line in block.lines() {
        if line.starts_with(':') {
            continue;
        }
        if let Some(rest) = line.strip_prefix("event:") {
            let trimmed = rest.trim();
            if !trimmed.is_empty() {
                event = trimmed.to_string();
            }
        } else if let Some(rest) = line.strip_prefix("data:") {
            data_lines.push(rest.trim_start().to_string());
        }
    }
    if data_lines.is_empty() {
        return None;
    }
    Some(SseMessage {
        event,
        data: data_lines.join("\n"),
    })
}

pub struct SseHandle {
    stop: Arc<AtomicBool>,
}

impl SseHandle {
    pub fn stop(&self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

impl Drop for SseHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

fn spawn_sse_stream(
    name: &'static str,
    url_fn: fn() -> String,
    mut on_msg: impl FnMut(SseMessage) + Send + 'static,
) -> SseHandle {
    let stop = Arc::new(AtomicBool::new(false));
    let flag = stop.clone();
    let _ = thread::Builder::new().name(name.into()).spawn(move || {
        let mut backoff_ms = 500u64;
        while !flag.load(Ordering::Relaxed) {
            let client = client_with_timeout(60_000);
            let url = url_fn();
            let tok = read_owner_token();
            let mut req = client.get(&url).header("Accept", "text/event-stream");
            if let Some(ref t) = tok {
                req = req.header("Authorization", &format!("Bearer {t}"));
            }
            match req.call() {
                Ok(mut resp) if resp.status().as_u16() < 400 => {
                    backoff_ms = 500;
                    let reader = BufReader::new(resp.body_mut().as_reader());
                    let mut block = String::new();
                    for line in reader.lines().map_while(Result::ok) {
                        if flag.load(Ordering::Relaxed) {
                            return;
                        }
                        if line.is_empty() {
                            if let Some(msg) = parse_sse_block(&block) {
                                on_msg(msg);
                            }
                            block.clear();
                        } else {
                            block.push_str(&line);
                            block.push('\n');
                        }
                    }
                }
                _ => {}
            }
            if flag.load(Ordering::Relaxed) {
                return;
            }
            thread::sleep(Duration::from_millis(backoff_ms));
            backoff_ms = (backoff_ms * 2).min(15_000);
        }
    });
    SseHandle { stop }
}

/// Subscribes to `inmem`'s live owner approval/team/agent stream (`GET /v1/owner/stream`).
pub fn start_owner_stream(on_msg: impl FnMut(SseMessage) + Send + 'static) -> SseHandle {
    spawn_sse_stream("watchman-sse-owner", engine_api::owner::stream, on_msg)
}

/// Subscribes to `inmem`'s notification bus (`GET /v1/memory/notifications/sse`).
pub fn start_notifications_stream(on_msg: impl FnMut(SseMessage) + Send + 'static) -> SseHandle {
    spawn_sse_stream(
        "watchman-sse-notify",
        engine_api::owner::notifications,
        on_msg,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_sse_event_and_multiline_data_and_skips_comments() {
        let block = ": keepalive\nevent: notification\ndata: {\"id\":1}\ndata: second\n";
        let msg = parse_sse_block(block).unwrap();
        assert_eq!(msg.event, "notification");
        assert_eq!(msg.data, "{\"id\":1}\nsecond");
        assert!(parse_sse_block(": ping only\n").is_none());
    }
}
