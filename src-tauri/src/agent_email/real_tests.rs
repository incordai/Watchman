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
        let path = request
            .url
            .split_once("://")
            .and_then(|(_, rest)| rest.split_once('/'))
            .map_or("", |(_, path)| path);
        let reply = self.0.send(request);
        match &reply {
            Ok(reply) => println!(
                "  {} /{path} -> {} policy={:?} in {} ms",
                request.method,
                reply.status,
                reply.rate_limit_policy,
                started.elapsed().as_millis()
            ),
            Err(error) => println!("  {} /{path} -> no answer: {error}", request.method),
        }
        reply
    }
}

/// One plain message over SMTP, no TLS and no login, as an app under test sends it to the local server.
fn send_by_smtp(smtp: &str, to: &str, subject: &str, body: &str) -> Result<(), String> {
    let stream = TcpStream::connect(smtp).map_err(|e| e.to_string())?;
    stream
        .set_read_timeout(Some(std::time::Duration::from_secs(10)))
        .map_err(|e| e.to_string())?;
    let mut reader = BufReader::new(stream.try_clone().map_err(|e| e.to_string())?);
    let mut writer = stream;
    let mut answer = |expect: &str| -> Result<(), String> {
        loop {
            let mut line = String::new();
            reader.read_line(&mut line).map_err(|e| e.to_string())?;
            if line.len() >= 4 && line.as_bytes()[3] == b'-' {
                continue;
            }
            return if line.starts_with(expect) {
                Ok(())
            } else {
                Err(format!("expected {expect}, the server said {line:?}"))
            };
        }
    };
    answer("220")?;
    for (line, expect) in [
        ("EHLO app.example".to_string(), "250"),
        ("MAIL FROM:<no-reply@app.example>".to_string(), "250"),
        (format!("RCPT TO:<{to}>"), "250"),
        ("DATA".to_string(), "354"),
    ] {
        writer
            .write_all(format!("{line}\r\n").as_bytes())
            .map_err(|e| e.to_string())?;
        answer(expect)?;
    }
    let message = format!("From: App Under Test <no-reply@app.example>\r\nTo: {to}\r\nSubject: {subject}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n{body}\r\n.\r\n");
    writer
        .write_all(message.as_bytes())
        .map_err(|e| e.to_string())?;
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
    println!(
        "made {} in {} ms",
        inbox.address(),
        clock.now_ms() - opening
    );
    assert!(inbox.address().starts_with("wm-") && inbox.address().contains('@'));

    let started = clock.now_ms();
    let got = wait_for_message(
        &mut inbox,
        &Filter::new(None, Some("anything".into())),
        12,
        clock.as_ref(),
    )
    .expect("an empty wait is not an error");
    let took = clock.now_ms() - started;
    println!("waited {took} ms, found {got:?}");
    assert!(got.is_none());
    assert!(
        (4_000..=20_000).contains(&took),
        "paced looks inside the cap: {took} ms"
    );

    let deleting = clock.now_ms();
    inbox
        .delete(clock.now_ms() + 60_000)
        .expect("the inbox is removed");
    println!("removed in {} ms", clock.now_ms() - deleting);
    let checking = clock.now_ms();
    let after = inbox.look(&Filter::default(), clock.now_ms() + 60_000);
    println!(
        "checked in {} ms: {}",
        clock.now_ms() - checking,
        if after.is_err() {
            "gone"
        } else {
            "STILL THERE"
        }
    );
    assert!(
        after.is_err(),
        "the removed account can no longer be read: {after:?}"
    );
}

/// The local round trip: the pinned Mailpit is started on this machine only, an app sends one message to the inbox's address through its
/// SMTP door, `wait_for_message` receives it with its code and link, and deleting the inbox removes it.
#[test]
#[ignore = "starts the staged Mailpit (WATCHMAN_MAILPIT)"]
fn real_local_round_trip_through_mailpit() {
    let http: Arc<dyn Http> = Arc::new(UreqHttp);
    let clock: Arc<dyn Clock> = Arc::new(SystemClock);
    let server = LocalServer::default();
    let mut inbox = Local::open(http.clone(), clock.clone(), &server)
        .expect("the local inbox is made, and Mailpit started");
    let smtp = inbox
        .smtp_address()
        .expect("a local inbox says where to send")
        .to_string();
    println!("inbox {} smtp {smtp}", inbox.address());

    send_by_smtp(
        &smtp,
        inbox.address(),
        "Verify your email",
        "Your verification code is 482913. Open https://app.example/verify?t=1 to confirm.",
    )
    .expect("the app sends its mail");
    let got = wait_for_message(
        &mut inbox,
        &Filter::new(Some("app.example".into()), Some("verify".into())),
        20,
        clock.as_ref(),
    )
    .expect("the wait works")
    .expect("the message arrived");
    println!("received {got:?}");
    assert_eq!(got.subject, "Verify your email");
    assert_eq!(got.from, "App Under Test <no-reply@app.example>");
    assert_eq!(got.codes, vec!["482913"]);
    assert_eq!(got.links, vec!["https://app.example/verify?t=1"]);

    inbox
        .delete(clock.now_ms() + 10_000)
        .expect("the inbox is removed");
    let again = inbox
        .look(&Filter::default(), clock.now_ms())
        .expect("a look after the delete works");
    assert!(again.is_none(), "nothing is left in the removed inbox");
    server.stop();
}

/// The Settings Test button for mail.tm, as the app runs it (`provider.rs` test_mail_tm): a real inbox made and removed.
#[test]
#[ignore = "reaches the internet mailbox service"]
fn real_settings_test_of_mail_tm() {
    let clock: Arc<dyn Clock> = Arc::new(SystemClock);
    let words = super::provider::test_mail_tm(
        Arc::new(Logged(UreqHttp)),
        clock,
        Arc::new(Mutex::new(MailboxRateLimit::default())),
    )
    .expect("mail.tm works");
    println!("{words}");
    assert!(words.starts_with("mail.tm works"));
}

/// The Settings Test button for this machine's Mailpit (`provider.rs` test_local): a full round trip, SMTP in, HTTP out, removed.
#[test]
#[ignore = "starts the staged Mailpit (WATCHMAN_MAILPIT)"]
fn real_settings_test_of_local_mailpit() {
    let server = LocalServer::default();
    let words = super::provider::test_local(Arc::new(UreqHttp), Arc::new(SystemClock), &server);
    server.stop();
    let words = words.expect("the local round trip works");
    println!("{words}");
    assert!(words.contains("came back"));
}

/// The owner's value of `name`, or `None` (the test then says what to set and passes without running).
fn owner_env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.trim().is_empty())
}

/// The owner's mail server, end to end (`provider.rs` test_server): SMTP sends to a new "+" address, IMAP finds it, it is removed.
/// Run with the owner's account:
///   WATCHMAN_TEST_MAIL_ADDRESS=me@example.com WATCHMAN_TEST_SMTP=smtp.example.com:465:tls WATCHMAN_TEST_IMAP=imap.example.com:993:tls
///   WATCHMAN_TEST_MAIL_USER=me@example.com WATCHMAN_TEST_MAIL_PASSWORD=<app password>
///   cargo test --lib agent_email::real_tests::real_mail_server_round_trip -- --ignored --nocapture
#[test]
#[ignore = "needs the owner's mail server account (WATCHMAN_TEST_MAIL_*)"]
fn real_mail_server_round_trip() {
    let (Some(address), Some(smtp), Some(imap), Some(user), Some(password)) = (
        owner_env("WATCHMAN_TEST_MAIL_ADDRESS"),
        owner_env("WATCHMAN_TEST_SMTP"),
        owner_env("WATCHMAN_TEST_IMAP"),
        owner_env("WATCHMAN_TEST_MAIL_USER"),
        owner_env("WATCHMAN_TEST_MAIL_PASSWORD"),
    ) else {
        println!("set WATCHMAN_TEST_MAIL_ADDRESS, _SMTP, _IMAP (host:port:tls|starttls), _MAIL_USER and _MAIL_PASSWORD to run this");
        return;
    };
    let door = |spec: &str| {
        let mut parts = spec.split(':');
        super::wire::Door {
            host: parts.next().unwrap().to_string(),
            port: parts.next().unwrap().parse().unwrap(),
            security: super::wire::Security::parse(parts.next().unwrap_or("tls")).unwrap(),
        }
    };
    let login = || super::wire::Login {
        user: user.clone(),
        password: password.clone(),
    };
    let settings = Arc::new(super::server::ServerSettings {
        address,
        smtp: door(&smtp),
        smtp_login: login(),
        imap: door(&imap),
        imap_login: login(),
        folder: "INBOX".into(),
    });
    let words = super::provider::test_server(settings, &SystemClock).expect("the round trip works");
    println!("{words}");
    assert!(!words.contains(&password));
}

/// Resend with the owner's key (`resend.rs` Api::test, then a received-mail listing):
///   WATCHMAN_TEST_RESEND_KEY=re_... WATCHMAN_TEST_RESEND_DOMAIN=<id>.resend.app [WATCHMAN_TEST_RESEND_ACCOUNT=<the account's email>]
///   cargo test --lib agent_email::real_tests::real_resend_key_check -- --ignored --nocapture
/// The first run also shows Resend's real error body shape (printed), which `resend.rs` refusal reads defensively.
#[test]
#[ignore = "needs the owner's Resend key (WATCHMAN_TEST_RESEND_*)"]
fn real_resend_key_check() {
    let (Some(key), Some(domain)) = (
        owner_env("WATCHMAN_TEST_RESEND_KEY"),
        owner_env("WATCHMAN_TEST_RESEND_DOMAIN"),
    ) else {
        println!("set WATCHMAN_TEST_RESEND_KEY and WATCHMAN_TEST_RESEND_DOMAIN to run this");
        return;
    };
    let base = crate::memory_engine::settings()
        .setup_sources
        .get("services")
        .and_then(|s| s.get("resend"))
        .and_then(serde_json::Value::as_str)
        .expect("services.resend")
        .to_string();
    let test_sender = crate::memory_engine::settings()
        .watchman
        .get("agent_mail")
        .and_then(|m| m.get("resend_test_sender"))
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_string();
    let api = super::resend::Api {
        http: Arc::new(Logged(UreqHttp)),
        clock: Arc::new(SystemClock),
        settings: Arc::new(super::resend::ResendSettings {
            key: key.clone(),
            domain: domain.clone(),
            base,
            account_email: owner_env("WATCHMAN_TEST_RESEND_ACCOUNT").unwrap_or_default(),
            test_sender,
        }),
        next_call_ms: Arc::new(Mutex::new(0)),
    };
    let answer = api.test();
    println!("test: {answer:?}");
    assert!(!format!("{answer:?}").contains(&key));
    let listed = api.list_to(&format!("wm-check@{domain}"));
    println!("listing: {listed:?}");
    // A wrong key, to see Resend's real error body.
    let wrong = super::resend::Api {
        settings: Arc::new(super::resend::ResendSettings {
            key: "re_wrong".into(),
            domain,
            base: api.settings.base.clone(),
            account_email: String::new(),
            test_sender: String::new(),
        }),
        ..api.clone()
    };
    println!(
        "wrong key: {:?}",
        wrong
            .call("GET", "/domains", None)
            .map(|r| (r.status, r.body))
    );
}
