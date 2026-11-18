// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The client side: find the running Watchman and call one method.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};

use super::discovery::{self, Discovery};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);
const READ_TIMEOUT: Duration = Duration::from_secs(30);
/// Largest response read; a list of sessions can be long.
const MAX_RESPONSE_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Status {
    Running(Discovery),
    /// No runtime file: Watchman is not running, or never ran here.
    NotRunning,
    /// A runtime file whose process is gone: Watchman stopped without
    /// cleaning up (a crash, a kill).
    Stale(Discovery),
}

pub fn status(dir: &Path) -> Result<Status, String> {
    Ok(match discovery::read(dir)? {
        None => Status::NotRunning,
        Some(found) if discovery::pid_alive(found.pid) => Status::Running(found),
        Some(found) => Status::Stale(found),
    })
}

/// Calls `method` and returns the response envelope, whatever its `ok`.
/// An error here means no trustworthy response arrived.
pub fn call(
    found: &Discovery,
    request_id: &str,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    let addr: SocketAddr = found
        .endpoint
        .parse()
        .map_err(|e| format!("bad endpoint {}: {e}", found.endpoint))?;
    // The token never leaves this machine.
    if !addr.ip().is_loopback() {
        return Err(format!("refusing non-loopback endpoint {addr}"));
    }
    let mut stream = TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT)
        .map_err(|e| format!("couldn't reach Watchman at {addr}: {e}"))?;
    stream
        .set_write_timeout(Some(WRITE_TIMEOUT))
        .map_err(|e| e.to_string())?;
    stream
        .set_read_timeout(Some(READ_TIMEOUT))
        .map_err(|e| e.to_string())?;
    let request =
        json!({"id": request_id, "token": found.token, "method": method, "params": params});
    writeln!(stream, "{request}").map_err(|e| format!("couldn't send the request: {e}"))?;
    let mut line = String::new();
    BufReader::new(stream.take(MAX_RESPONSE_BYTES))
        .read_line(&mut line)
        .map_err(|e| format!("no response: {e}"))?;
    if line.trim().is_empty() {
        return Err("Watchman closed the connection without a response".into());
    }
    let reply: Value =
        serde_json::from_str(&line).map_err(|e| format!("unreadable response: {e}"))?;
    let runtime_id = reply
        .pointer("/meta/runtimeId")
        .and_then(Value::as_str)
        .unwrap_or("");
    if runtime_id != found.runtime_id {
        return Err(format!(
            "a different Watchman answered (runtime {runtime_id}, expected {}); it restarted",
            found.runtime_id
        ));
    }
    let id = reply.get("id").and_then(Value::as_str).unwrap_or("");
    // A busy refusal is sent before the request is read, so it has no id.
    let refused_unread = id.is_empty() && reply["ok"] == false;
    if id != request_id && !refused_unread {
        return Err(format!(
            "response {id} does not answer request {request_id}"
        ));
    }
    Ok(reply)
}
