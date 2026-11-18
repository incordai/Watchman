// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The loopback transport: one JSON request line in, one response line out,
//! per connection. A bounded pool serves it; when the pool is full the client
//! is told `busy` rather than having its connection dropped without a word.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream};
use std::sync::mpsc::{self, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde_json::Value;

use super::rpc::{dispatch, response, ErrorCode, Host, Registry, RpcError, MAX_REQUEST_BYTES};

const WORKERS: usize = 8;
const QUEUE: usize = 32;
/// Connections waiting to be told `busy`; past this a flood is closed unanswered.
const REFUSE_QUEUE: usize = 32;
const IO_TIMEOUT: Duration = Duration::from_secs(5);
/// How long, and how much, the server keeps reading after its reply.
const LINGER: Duration = Duration::from_millis(250);
const LINGER_BYTES: u64 = 4 * 1024 * 1024;

pub struct Shared {
    pub registry: Registry,
    pub host: Box<dyn Host>,
    pub token: String,
    /// Live events; only the WebSocket can subscribe.
    pub events: Arc<super::events::Hub>,
    /// The web client, served on the WebSocket's port (`watchman serve`).
    pub web: Option<super::web::Web>,
}

/// Serves `listener` on background threads and returns its address.
pub fn serve(listener: TcpListener, shared: Arc<Shared>) -> std::io::Result<SocketAddr> {
    let addr = listener.local_addr()?;
    let (tx, rx) = mpsc::sync_channel::<TcpStream>(QUEUE);
    let rx = Arc::new(Mutex::new(rx));
    for _ in 0..WORKERS {
        let rx = rx.clone();
        let shared = shared.clone();
        thread::spawn(move || loop {
            let next = rx.lock().unwrap_or_else(|e| e.into_inner()).recv();
            let Ok(stream) = next else { return };
            handle(stream, &shared);
        });
    }
    // One thread tells overflow connections `busy`, so the acceptor never
    // waits on a client and a flood can't pile threads up.
    let (refuse_tx, refuse_rx) = mpsc::sync_channel::<TcpStream>(REFUSE_QUEUE);
    let runtime_id = shared.host.runtime().runtime_id.clone();
    thread::spawn(move || {
        for stream in refuse_rx {
            refuse_busy(stream, &runtime_id);
        }
    });
    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(stream) = stream else { continue };
            match tx.try_send(stream) {
                Ok(()) => {}
                Err(TrySendError::Full(stream)) => {
                    // Beyond the refusal queue too: closed unanswered.
                    let _ = refuse_tx.try_send(stream);
                }
                Err(TrySendError::Disconnected(_)) => return,
            }
        }
    });
    Ok(addr)
}

/// Reads the request briefly so the refusal carries its id, then says busy.
fn refuse_busy(stream: TcpStream, runtime_id: &str) {
    let _ = stream.set_read_timeout(Some(LINGER));
    let mut line = String::new();
    if let Ok(read_half) = stream.try_clone() {
        let _ = BufReader::new(read_half.take(MAX_REQUEST_BYTES as u64)).read_line(&mut line);
    }
    let id = serde_json::from_str::<Value>(&line)
        .ok()
        .and_then(|v| v.get("id").and_then(Value::as_str).map(str::to_string))
        .filter(|id| id.chars().count() <= super::rpc::MAX_ID_CHARS)
        .unwrap_or_default();
    let busy = RpcError::new(ErrorCode::Busy, "Watchman is busy; retry shortly");
    reply(stream, &response(&id, runtime_id, Err(busy)));
}

fn handle(stream: TcpStream, shared: &Shared) {
    let _ = stream.set_read_timeout(Some(IO_TIMEOUT));
    let _ = stream.set_write_timeout(Some(IO_TIMEOUT));
    let Ok(read_half) = stream.try_clone() else {
        return;
    };
    // One byte over the limit tells an oversized line from one at the limit.
    let mut reader = BufReader::new(read_half.take(MAX_REQUEST_BYTES as u64 + 1));
    let mut line = String::new();
    let reply_value = match reader.read_line(&mut line) {
        Ok(_) if line.len() > MAX_REQUEST_BYTES => {
            let error = RpcError::new(
                ErrorCode::TooLarge,
                format!("a request is at most {MAX_REQUEST_BYTES} bytes"),
            );
            response("", &shared.host.runtime().runtime_id, Err(error))
        }
        // Bound to loopback only, so the owner token is always accepted here.
        Ok(_) => dispatch(
            line.trim_end_matches(['\r', '\n']),
            Some(&shared.token),
            &shared.registry,
            shared.host.as_ref(),
        ),
        Err(e) => {
            let error = RpcError::new(
                ErrorCode::InvalidRequest,
                format!("couldn't read the request: {e}"),
            );
            response("", &shared.host.runtime().runtime_id, Err(error))
        }
    };
    reply(stream, &reply_value);
}

/// Best effort by nature: a client that hung up has no one left to tell.
///
/// Closing a socket that still holds unread input resets the connection
/// (Windows does so at once), and a reset can discard the reply before the
/// client reads it, as when a request is refused before it was read. So the
/// write side is shut first, and what the client still sends is read and
/// dropped, for a moment and up to a limit.
fn reply(mut stream: TcpStream, value: &Value) {
    let _ = stream.set_write_timeout(Some(IO_TIMEOUT));
    let _ = writeln!(stream, "{value}");
    let _ = stream.flush();
    let _ = stream.shutdown(Shutdown::Write);
    let _ = stream.set_read_timeout(Some(LINGER));
    let _ = std::io::copy(&mut (&stream).take(LINGER_BYTES), &mut std::io::sink());
}

#[cfg(test)]
mod tests {
    use super::super::rpc::tests::TestHost;
    use super::super::rpc::{method, NoParams};
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Barrier;

    fn start(methods: Vec<super::super::rpc::Method>) -> SocketAddr {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let shared = Arc::new(Shared {
            registry: Registry::new(methods).unwrap(),
            host: Box::new(TestHost::new()),
            token: "secret".into(),
            events: Arc::default(),
            web: None,
        });
        serve(listener, shared).unwrap()
    }

    fn send(addr: SocketAddr, line: &str) -> Value {
        let mut stream = TcpStream::connect(addr).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        stream.write_all(line.as_bytes()).unwrap();
        stream.write_all(b"\n").unwrap();
        let mut reply = String::new();
        BufReader::new(stream).read_line(&mut reply).unwrap();
        serde_json::from_str(&reply).unwrap()
    }

    #[test]
    fn answers_a_request_over_loopback() {
        let addr = start(vec![]);
        assert!(addr.ip().is_loopback());
        let reply = send(
            addr,
            r#"{"id":"a","token":"secret","method":"runtime.methods"}"#,
        );
        assert_eq!(reply["ok"], true);
        assert_eq!(reply["meta"]["runtimeId"], "rt-test");
        let reply = send(
            addr,
            r#"{"id":"b","token":"wrong","method":"runtime.methods"}"#,
        );
        assert_eq!(reply["error"]["code"], "unauthorized");
    }

    #[test]
    fn refuses_an_oversized_line_without_reading_on() {
        let addr = start(vec![]);
        let big = "x".repeat(MAX_REQUEST_BYTES + 10);
        let mut stream = TcpStream::connect(addr).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        // The server stops reading at the limit, so the rest may be refused.
        let _ = stream.write_all(big.as_bytes());
        let mut reply = String::new();
        BufReader::new(stream).read_line(&mut reply).unwrap();
        let reply: Value = serde_json::from_str(&reply).unwrap();
        assert_eq!(reply["error"]["code"], "too_large");
    }

    #[test]
    fn a_silent_client_is_dropped_after_the_timeout_not_held_forever() {
        let addr = start(vec![]);
        let stream = TcpStream::connect(addr).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(15)))
            .unwrap();
        let mut reply = String::new();
        let started = std::time::Instant::now();
        BufReader::new(stream).read_line(&mut reply).unwrap();
        assert!(started.elapsed() < Duration::from_secs(12));
        let reply: Value = serde_json::from_str(&reply).unwrap();
        assert_eq!(reply["error"]["code"], "invalid_request");
    }

    #[test]
    fn says_busy_when_every_worker_and_queue_slot_is_taken() {
        // Each held call parks a worker until released, so the pool and the
        // queue fill and the next connection is answered at once.
        static HELD: AtomicUsize = AtomicUsize::new(0);
        static GATE: std::sync::OnceLock<Arc<Barrier>> = std::sync::OnceLock::new();
        let gate = GATE
            .get_or_init(|| Arc::new(Barrier::new(WORKERS + 1)))
            .clone();
        let addr = start(vec![method("test.hold", "", |_, _: NoParams| {
            HELD.fetch_add(1, Ordering::SeqCst);
            GATE.get().unwrap().wait();
            Ok(())
        })]);
        let line = r#"{"id":"h","token":"secret","method":"test.hold"}"#;
        let mut held = Vec::new();
        for _ in 0..WORKERS {
            let mut s = TcpStream::connect(addr).unwrap();
            writeln!(s, "{line}").unwrap();
            held.push(s);
        }
        while HELD.load(Ordering::SeqCst) < WORKERS {
            thread::sleep(Duration::from_millis(10));
        }
        let mut queued = Vec::new();
        for _ in 0..QUEUE {
            queued.push(TcpStream::connect(addr).unwrap());
        }
        // The acceptor works through the backlog in order; give it a moment.
        thread::sleep(Duration::from_millis(300));
        // Several refused in a row: each reads its busy reply, with its id,
        // never a reset.
        for n in 0..5 {
            let request = json!({"id": format!("b{n}"), "token": "secret", "method": "test.hold"});
            let reply = send(addr, &request.to_string());
            assert_eq!(reply["error"]["code"], "busy");
            assert_eq!(reply["id"], format!("b{n}"));
        }
        gate.wait();
        drop(queued);
        for s in held {
            let mut reply = String::new();
            s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
            BufReader::new(s).read_line(&mut reply).unwrap();
            assert!(reply.contains(r#""ok":true"#), "{reply}");
        }
    }
}
