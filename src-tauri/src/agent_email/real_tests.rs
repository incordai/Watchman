// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! THE REAL SERVICES, run by hand (`cargo test --lib agent_email::real_tests -- --ignored --nocapture --test-threads=1`): they reach
//! the internet mailbox service and start the pinned Mailpit, so they are not part of the ordinary suite. The first needs the network;
//! the second needs `WATCHMAN_MAILPIT` to name the staged Mailpit (`src-tauri/binaries/mailpit-<triple>`, `npm run stage:mailpit`).
//! The mail service answers at most about ten calls a minute (`mailbox_rate_limit.rs`), which these tests keep to like the app does.

use super::http::{Clock, Http, Reply, Request, SystemClock, UreqHttp};
use super::internet::Internet;
use super::local::Local;
use super::local_server::LocalServer;
use super::mailbox_rate_limit::MailboxRateLimit;
use super::{wait_for_message, Filter, Mailbox};
use std::io::{BufRead, BufReader, Write};
use std::net::TcpStream;
use std::sync::{Arc, Mutex};

/// The real service, with each call logged: method, path (never a token or password), status, the policy header and how long it took.
struct Logged(UreqHttp);

impl Http for Logged {
    fn send(&self, request: &Request) -> Result<Reply, String> {
        let started = std::time::Instant::now();
        let path = request.url.split_once("://").and_then(|(_, rest)| rest.split_once('/')).map_or("", |(_, path)| path);
        let reply = self.0.send(request);
        match &reply {
            Ok(reply) => println!("  {} /{path} -> {} policy={:?} in {} ms", request.method, reply.status, reply.rate_limit_policy, started.elapsed().as_millis()),
            Err(error) => println!("  {} /{path} -> no answer: {error}", request.method),
        }
        reply
    }
}

/// One plain message over SMTP, no TLS and no login, as an app under test sends it to the local server.
fn send_by_smtp(smtp: &str, to: &str, subject: &str, body: &str) -> Result<(), String> {
    let stream = TcpStream::connect(smtp).map_err(|e| e.to_string())?;
    stream.set_read_timeout(Some(std::time::Duration::from_secs(10))).map_err(|e| e.to_string())?;
    let mut reader = BufReader::new(stream.try_clone().map_err(|e| e.to_string())?);
    let mut writer = stream;
    let mut answer = |expect: &str| -> Result<(), String> {
        loop {
            let mut line = String::new();
            reader.read_line(&mut line).map_err(|e| e.to_string())?;
            if line.len() >= 4 && line.as_bytes()[3] == b'-' {
                continue;
            }
            return if line.starts_with(expect) { Ok(()) } else { Err(format!("expected {expect}, the server said {line:?}")) };
        }
    };
    answer("220")?;
    for (line, expect) in [
        ("EHLO app.example".to_string(), "250"),
        ("MAIL FROM:<no-reply@app.example>".to_string(), "250"),
        (format!("RCPT TO:<{to}>"), "250"),
        ("DATA".to_string(), "354"),
    ] {
        writer.write_all(format!("{line}\r\n").as_bytes()).map_err(|e| e.to_string())?;
        answer(expect)?;
    }
    let message = format!("From: App Under Test <no-reply@app.example>\r\nTo: {to}\r\nSubject: {subject}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n{body}\r\n.\r\n");
    writer.write_all(message.as_bytes()).map_err(|e| e.to_string())?;
    answer("250")?;
    writer.write_all(b"QUIT\r\n").map_err(|e| e.to_string())?;
    Ok(())
}

/// Makes a real inbox on the internet mailbox service, waits on it (nothing is sent: this PC's outbound mail ports are closed, so
/// no message can reach it from here), and removes it, checking the service no longer knows the account.
#[test]
#[ignore = "reaches the internet mailbox service"]
fn real_internet_inbox_is_made_waited_on_and_removed() {
    let http: Arc<dyn Http> = Arc::new(Logged(UreqHttp));
    let clock: Arc<dyn Clock> = Arc::new(SystemClock);
    let limit = Arc::new(Mutex::new(MailboxRateLimit::default()));
    let opening = clock.now_ms();
    let mut inbox = Internet::open(http, clock.clone(), limit).expect("a real inbox is made");
    println!("made {} in {} ms", inbox.address(), clock.now_ms() - opening);
    assert!(inbox.address().starts_with("wm-") && inbox.address().contains('@'));

    let started = clock.now_ms();
    let got = wait_for_message(&mut inbox, &Filter::new(None, Some("anything".into())), 12, clock.as_ref()).expect("an empty wait is not an error");
    let took = clock.now_ms() - started;
    println!("waited {took} ms, found {got:?}");
    assert!(got.is_none());
    assert!(took >= 4_000 && took <= 20_000, "paced looks inside the cap: {took} ms");

    let deleting = clock.now_ms();
    inbox.delete(clock.now_ms() + 60_000).expect("the inbox is removed");
    println!("removed in {} ms", clock.now_ms() - deleting);
    let checking = clock.now_ms();
    let after = inbox.look(&Filter::default(), clock.now_ms() + 60_000);
    println!("checked in {} ms: {}", clock.now_ms() - checking, if after.is_err() { "gone" } else { "STILL THERE" });
    assert!(after.is_err(), "the removed account can no longer be read: {after:?}");
}

/// The local round trip: the pinned Mailpit is started on this machine only, an app sends one message to the inbox's address through its
/// SMTP door, `wait_for_message` receives it with its code and link, and deleting the inbox removes it.
#[test]
#[ignore = "starts the staged Mailpit (WATCHMAN_MAILPIT)"]
fn real_local_round_trip_through_mailpit() {
    let http: Arc<dyn Http> = Arc::new(UreqHttp);
    let clock: Arc<dyn Clock> = Arc::new(SystemClock);
    let server = LocalServer::default();
    let mut inbox = Local::open(http.clone(), clock.clone(), &server).expect("the local inbox is made, and Mailpit started");
    let smtp = inbox.smtp_address().expect("a local inbox says where to send").to_string();
    println!("inbox {} smtp {smtp}", inbox.address());

    send_by_smtp(&smtp, inbox.address(), "Verify your email", "Your verification code is 482913. Open https://app.example/verify?t=1 to confirm.").expect("the app sends its mail");
    let got = wait_for_message(&mut inbox, &Filter::new(Some("app.example".into()), Some("verify".into())), 20, clock.as_ref())
        .expect("the wait works")
        .expect("the message arrived");
    println!("received {got:?}");
    assert_eq!(got.subject, "Verify your email");
    assert_eq!(got.from, "App Under Test <no-reply@app.example>");
    assert_eq!(got.codes, vec!["482913"]);
    assert_eq!(got.links, vec!["https://app.example/verify?t=1"]);

    inbox.delete(clock.now_ms() + 10_000).expect("the inbox is removed");
    let again = inbox.look(&Filter::default(), clock.now_ms()).expect("a look after the delete works");
    assert!(again.is_none(), "nothing is left in the removed inbox");
    server.stop();
}
