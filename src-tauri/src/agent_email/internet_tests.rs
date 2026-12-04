// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use super::super::mailbox_rate_limit::{REFUSALS_MAX, REFUSAL_WAIT_FIRST_MS};
use super::super::testing::{reply, reply_with_policy, FakeClock, ScriptedHttp};
use super::*;
use serde_json::json;

const BASE: &str = "https://mail.example";

fn limit() -> Arc<Mutex<MailboxRateLimit>> {
    Arc::new(Mutex::new(MailboxRateLimit::default()))
}

fn opening_replies() -> Vec<Result<super::super::http::Reply, String>> {
    vec![
        reply(
            200,
            json!({ "hydra:member": [{ "id": "d1", "domain": "inbox.example", "isActive": true, "isPrivate": false }] }),
        ),
        reply(201, json!({ "id": "acc-1", "address": "x" })),
        reply(200, json!({ "token": "jwt-secret-value", "id": "acc-1" })),
    ]
}

fn open(script: &Arc<ScriptedHttp>, clock: &Arc<FakeClock>) -> Internet {
    Internet::open_at(script.clone(), clock.clone(), limit(), BASE).expect("opens")
}

#[test]
fn makes_an_inbox_from_the_domain_account_and_token_calls() {
    let (script, clock) = (ScriptedHttp::new(opening_replies()), FakeClock::new());
    let inbox = open(&script, &clock);
    let calls = script.calls();
    assert_eq!(calls.len(), 3);
    assert_eq!(calls[0], "GET https://mail.example/domains");
    assert!(
        calls[1].starts_with("POST https://mail.example/accounts "),
        "{}",
        calls[1]
    );
    assert!(
        calls[2].starts_with("POST https://mail.example/token "),
        "{}",
        calls[2]
    );
    assert!(
        inbox.address().starts_with("wm-") && inbox.address().ends_with("@inbox.example"),
        "{}",
        inbox.address()
    );
    assert!(
        !calls[2].contains("signed in"),
        "the token call is the one that gets the token"
    );
}

#[test]
fn the_address_and_every_error_hold_no_password_or_token() {
    let (script, clock) = (ScriptedHttp::new(opening_replies()), FakeClock::new());
    let inbox = open(&script, &clock);
    let password = script.calls()[1]
        .split("\"password\":\"")
        .nth(1)
        .and_then(|rest| rest.split('"').next())
        .expect("the password was sent to the service")
        .to_string();
    assert!(password.len() >= 32);
    assert!(!inbox.address().contains(&password));

    let refused = ScriptedHttp::new(vec![
        opening_replies().remove(0),
        reply(
            422,
            json!({ "hydra:description": "address: This value is already used." }),
        ),
    ]);
    let error = Internet::open_at(refused.clone(), FakeClock::new(), limit(), BASE)
        .err()
        .expect("refused");
    let sent = refused.calls()[1].clone();
    let sent_password = sent
        .split("\"password\":\"")
        .nth(1)
        .and_then(|rest| rest.split('"').next())
        .unwrap()
        .to_string();
    assert!(!error.contains(&sent_password), "{error}");
    assert!(
        error.contains("HTTP 422") && error.contains("already used"),
        "{error}"
    );
}

#[test]
fn an_id_that_would_change_a_path_is_refused() {
    let script = ScriptedHttp::new(vec![
        opening_replies().remove(0),
        reply(201, json!({ "id": "../../accounts/other" })),
    ]);
    let error = Internet::open_at(script, FakeClock::new(), limit(), BASE)
        .err()
        .expect("refused");
    assert!(error.contains("id that cannot be used"), "{error}");
}

#[test]
fn uses_a_domain_that_is_active_and_not_private() {
    let script = ScriptedHttp::new(vec![
        reply(
            200,
            json!([{ "domain": "off.example", "isActive": false }, { "domain": "private.example", "isActive": true, "isPrivate": true }, { "domain": "good.example", "isActive": true }]),
        ),
        reply(201, json!({ "id": "a" })),
        reply(200, json!({ "token": "t" })),
    ]);
    assert!(Internet::open_at(script, FakeClock::new(), limit(), BASE)
        .unwrap()
        .address()
        .ends_with("@good.example"));
}

#[test]
fn says_so_when_the_service_has_no_domain() {
    let script = ScriptedHttp::new(vec![reply(200, json!({ "hydra:member": [] }))]);
    assert!(Internet::open_at(script, FakeClock::new(), limit(), BASE)
        .err()
        .unwrap()
        .contains("no domain"));
}

#[test]
fn finds_the_message_that_matches_and_reads_it_whole() {
    let (script, clock) = (ScriptedHttp::new(opening_replies()), FakeClock::new());
    let mut inbox = open(&script, &clock);
    let more = ScriptedHttp::new(vec![
        reply(
            200,
            json!({ "hydra:member": [
            { "id": "m2", "from": { "address": "news@other.example", "name": "News" }, "subject": "Weekly" },
            { "id": "m1", "from": { "address": "no-reply@app.example", "name": "App" }, "subject": "Verify your email" }
        ] }),
        ),
        reply(
            200,
            json!({ "id": "m1", "from": { "address": "no-reply@app.example", "name": "App" }, "subject": "Verify your email", "text": "Code: 246810", "html": ["<p>Code: 246810</p>"] }),
        ),
    ]);
    inbox.http = more.clone();
    let got = inbox
        .look(
            &Filter::new(Some("app.example".into()), Some("verify".into())),
            u64::MAX,
        )
        .unwrap()
        .expect("found");
    assert_eq!(got.subject, "Verify your email");
    assert_eq!(got.from, "App <no-reply@app.example>");
    assert_eq!(got.text, "Code: 246810");
    assert_eq!(got.html, "<p>Code: 246810</p>");
    let calls = more.calls();
    assert_eq!(calls[0], "GET https://mail.example/messages [signed in]");
    assert_eq!(calls[1], "GET https://mail.example/messages/m1 [signed in]");
}

#[test]
fn an_empty_inbox_or_no_match_is_nothing_yet_not_an_error() {
    let (script, clock) = (ScriptedHttp::new(opening_replies()), FakeClock::new());
    let mut inbox = open(&script, &clock);
    inbox.http = ScriptedHttp::new(vec![
        reply(200, json!({ "hydra:member": [] })),
        reply(
            200,
            json!({ "hydra:member": [{ "id": "m", "from": { "address": "a@x.example" }, "subject": "Hello" }] }),
        ),
    ]);
    assert!(inbox.look(&Filter::default(), u64::MAX).unwrap().is_none());
    assert!(inbox
        .look(&Filter::new(None, Some("reset".into())), u64::MAX)
        .unwrap()
        .is_none());
}

#[test]
fn waits_out_a_429_in_seconds_and_tries_again() {
    let (script, clock) = (ScriptedHttp::new(opening_replies()), FakeClock::new());
    let mut inbox = open(&script, &clock);
    let before = clock.total_slept();
    inbox.http = ScriptedHttp::new(vec![
        reply(429, json!(null)),
        reply(200, json!({ "hydra:member": [] })),
    ]);
    assert!(inbox.look(&Filter::default(), u64::MAX).unwrap().is_none());
    assert!(
        clock.total_slept() - before >= REFUSAL_WAIT_FIRST_MS,
        "waited {} ms",
        clock.total_slept() - before
    );
}

#[test]
fn gives_up_with_a_reason_after_four_refusals_in_a_row() {
    let (script, clock) = (ScriptedHttp::new(opening_replies()), FakeClock::new());
    let mut inbox = open(&script, &clock);
    let refusals = (0..REFUSALS_MAX).map(|_| reply(429, json!(null))).collect();
    let more = ScriptedHttp::new(refusals);
    inbox.http = more.clone();
    let error = inbox.look(&Filter::default(), u64::MAX).unwrap_err();
    assert!(
        error.contains("429") && error.contains("try again later"),
        "{error}"
    );
    assert_eq!(
        more.calls().len(),
        REFUSALS_MAX as usize,
        "no call after the last refusal"
    );
}

#[test]
fn does_not_call_when_the_rate_limit_would_push_the_call_past_the_wait() {
    let (script, clock) = (ScriptedHttp::new(opening_replies()), FakeClock::new());
    let mut inbox = open(&script, &clock);
    let more = ScriptedHttp::new(vec![]);
    inbox.http = more.clone();
    // The last call was just made, so the next is a gap away: a deadline of now cannot be met.
    let deadline = clock.now_ms();
    assert!(inbox.look(&Filter::default(), deadline).unwrap().is_none());
    assert!(more.calls().is_empty());
}

#[test]
fn reads_the_services_policy_header_without_failing_a_call() {
    let script = ScriptedHttp::new(vec![
        reply_with_policy(
            200,
            "10; w=60",
            json!({ "hydra:member": [{ "domain": "inbox.example" }] }),
        ),
        reply_with_policy(201, "not a policy", json!({ "id": "a" })),
        reply(200, json!({ "token": "t" })),
    ]);
    assert!(Internet::open_at(script, FakeClock::new(), limit(), BASE).is_ok());
}

#[test]
fn deletes_the_account_with_the_inbox_signed_in_and_counts_a_gone_account_as_deleted() {
    for status in [204u16, 404] {
        let (script, clock) = (ScriptedHttp::new(opening_replies()), FakeClock::new());
        let mut inbox = open(&script, &clock);
        let more = ScriptedHttp::new(vec![reply(status, json!(null))]);
        inbox.http = more.clone();
        inbox.delete(u64::MAX).unwrap();
        assert_eq!(
            more.calls(),
            vec!["DELETE https://mail.example/accounts/acc-1 [signed in]"]
        );
    }
}

#[test]
fn a_refused_delete_is_an_error_the_caller_can_report() {
    let (script, clock) = (ScriptedHttp::new(opening_replies()), FakeClock::new());
    let mut inbox = open(&script, &clock);
    inbox.http = ScriptedHttp::new(vec![reply(500, json!({ "message": "boom" }))]);
    let error = inbox.delete(u64::MAX).unwrap_err();
    assert!(error.contains("HTTP 500"), "{error}");
}

#[test]
fn a_dead_connection_is_said_without_the_address_of_the_inbox() {
    let (script, clock) = (ScriptedHttp::new(opening_replies()), FakeClock::new());
    let mut inbox = open(&script, &clock);
    inbox.http = ScriptedHttp::new(vec![Err(
        "no answer from the mailbox service: Dns Failed".into()
    )]);
    assert!(inbox
        .look(&Filter::default(), u64::MAX)
        .unwrap_err()
        .contains("no answer"));
}
