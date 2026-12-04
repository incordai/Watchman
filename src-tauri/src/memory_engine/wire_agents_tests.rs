// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! A session start has the engine wire agents installed since its last pass, FIRST
//! (the owner, 2026-11-05: "if the user has one on any start it should add
//! settings"): the ask is made before the agent is launched, carries the engine's
//! key, is shared by starts close together, and never fails or slows a start when
//! the engine is not there.

use super::*;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::mpsc;
use std::time::Instant;

/// An engine stand-in that answers the first request with `status` and hands the
/// request text back.
fn engine_answering(status: &'static str) -> (String, mpsc::Receiver<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let Ok((mut socket, _)) = listener.accept() else {
            return;
        };
        let mut seen = Vec::new();
        let mut chunk = [0u8; 1024];
        // The head, then as many body bytes as its Content-Length says.
        let wanted = |seen: &[u8]| {
            let at = seen.windows(4).position(|w| w == b"\r\n\r\n")?;
            let head = String::from_utf8_lossy(&seen[..at]).to_ascii_lowercase();
            let length = head
                .lines()
                .find_map(|l| l.strip_prefix("content-length:"))
                .and_then(|v| v.trim().parse::<usize>().ok())
                .unwrap_or(0);
            Some(at + 4 + length)
        };
        while !matches!(wanted(&seen), Some(end) if seen.len() >= end) {
            match socket.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => seen.extend_from_slice(&chunk[..n]),
            }
        }
        let _ = socket.write_all(
            format!("HTTP/1.1 {status}\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}")
                .as_bytes(),
        );
        let _ = tx.send(String::from_utf8_lossy(&seen).into_owned());
    });
    (origin, rx)
}

#[test]
fn the_ask_is_a_post_to_the_engines_heal_route_with_its_key() {
    let (origin, request) = engine_answering("200 OK");
    assert!(ask_engine_to_wire_agents(
        &origin,
        Some("k-engine"),
        Duration::from_secs(5),
        None
    ));
    let head = request.recv_timeout(Duration::from_secs(5)).unwrap();
    assert!(
        head.starts_with("POST /v1/memory/agents/heal HTTP/1.1"),
        "{head}"
    );
    assert!(
        head.to_ascii_lowercase()
            .contains("authorization: bearer k-engine"),
        "{head}"
    );
    assert!(
        head.ends_with("{}"),
        "an unnamed start sends an empty body: {head}"
    );
}

/// A named start carries the agent's id in the body, so the engine may make that
/// one agent's folder; the id is the only thing in it.
#[test]
fn a_named_start_carries_the_agents_id_in_the_body() {
    let (origin, request) = engine_answering("200 OK");
    assert!(ask_engine_to_wire_agents(
        &origin,
        Some("k-engine"),
        Duration::from_secs(5),
        Some("fx")
    ));
    let seen = request.recv_timeout(Duration::from_secs(5)).unwrap();
    let (_, body) = seen
        .split_once("\r\n\r\n")
        .expect("a request has a head and a body");
    let body: serde_json::Value =
        serde_json::from_str(body).unwrap_or_else(|e| panic!("body is JSON ({e}): {seen}"));
    assert_eq!(body, serde_json::json!({ "agent": "fx" }), "{seen}");
}

#[test]
fn an_engine_that_is_not_up_or_refuses_changes_nothing_and_is_quick() {
    // Nothing listening: the port was just released.
    let closed = {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        format!("http://{}", l.local_addr().unwrap())
    };
    let started = Instant::now();
    assert!(!ask_engine_to_wire_agents(
        &closed,
        None,
        Duration::from_secs(3),
        None
    ));
    assert!(
        started.elapsed() < Duration::from_secs(3),
        "a session start must not wait on an engine that is down"
    );
    // Up but refusing: still just `false`, no panic.
    let (origin, _request) = engine_answering("500 Internal Server Error");
    assert!(!ask_engine_to_wire_agents(
        &origin,
        None,
        Duration::from_secs(5),
        None
    ));
}

#[test]
fn starts_close_together_share_one_ask() {
    assert!(wire_agents_due(0, 1), "the first start asks");
    assert!(
        !wire_agents_due(1_000, 1_000 + WIRE_AGENTS_GAP_MS - 1),
        "a start right after one does not ask again"
    );
    assert!(
        wire_agents_due(1_000, 1_000 + WIRE_AGENTS_GAP_MS),
        "a later start does, so an agent installed meanwhile is found"
    );
    assert!(
        wire_agents_due(5_000, 1_000),
        "a clock that went back asks rather than never"
    );
}

/// THE ASK COMES BEFORE THE LAUNCH: the order is what makes an agent's first
/// session already have memory. The spawn's source says it in this order or this
/// fails.
#[test]
fn harness_spawn_asks_before_it_launches() {
    let src = include_str!("../harness/spawn.rs");
    let spawn = src
        .find("pub fn harness_spawn(")
        .expect("harness_spawn is there");
    let body = &src[spawn..];
    let ask = body
        .find("wire_agents_before_start(req.binary_provider.as_deref())")
        .expect("harness_spawn asks the engine to wire agents");
    let launch = body
        .find("spawn_managed(&mut cmd)")
        .expect("harness_spawn launches the agent");
    assert!(
        ask < launch,
        "the ask must come before the agent is launched"
    );
}
