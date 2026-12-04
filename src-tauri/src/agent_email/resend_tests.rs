// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use super::super::testing::{reply, reply_with_headers, FakeClock, ScriptedHttp};
use super::super::Filter;
use super::*;

fn key() -> String {
    ["re", "sample", "for", "tests"].join("_")
}

fn api(script: &Arc<ScriptedHttp>, clock: &Arc<FakeClock>, account: &str) -> Api {
    Api {
        http: script.clone(),
        clock: clock.clone(),
        settings: Arc::new(ResendSettings {
            key: key(),
            domain: "abc123.resend.example".into(),
            base: "https://resend.example".into(),
            account_email: account.into(),
            test_sender: "onboarding@sender.example".into(),
        }),
        next_call_ms: Arc::new(Mutex::new(0)),
    }
}

#[test]
fn an_inbox_is_an_address_on_the_receiving_domain_and_reads_by_polling() {
    let script = ScriptedHttp::new(vec![
        reply(
            200,
            json!({ "object": "list", "data": [
            { "id": "a39999a6-88e3-48b1-888b-beaabcde1b33", "from": "no-reply@app.example", "subject": "Your code", "created_at": "2026-11-22T10:00:00.000Z" },
            { "id": "../../etc", "from": "x@evil.example", "subject": "bad id", "created_at": "" }
        ] }),
        ),
        reply(
            200,
            json!({ "object": "email", "id": "a39999a6-88e3-48b1-888b-beaabcde1b33", "from": "no-reply@app.example",
            "headers": { "from": "App <no-reply@app.example>" }, "subject": "Your code", "text": null, "html": "<p>Your code is <b>482913</b></p>" }),
        ),
    ]);
    let clock = FakeClock::new();
    let mut inbox = ResendInbox::open(api(&script, &clock, "")).unwrap();
    assert!(
        inbox.address().starts_with("wm-") && inbox.address().ends_with("@abc123.resend.example")
    );
    let found = inbox
        .look(
            &Filter::new(None, Some("code".into())),
            clock.now_ms() + 10_000,
        )
        .unwrap()
        .expect("found");
    assert_eq!(found.from, "App <no-reply@app.example>");
    assert!(found.text.is_empty() && found.html.contains("482913"));
    let calls = script.calls();
    assert!(
        calls[0].starts_with("GET https://resend.example/emails/receiving?to=wm-"),
        "{}",
        calls[0]
    );
    assert!(
        calls[0].contains("%40abc123.resend.example&limit=50 [signed in]"),
        "{}",
        calls[0]
    );
    assert!(calls[1].starts_with("GET https://resend.example/emails/receiving/a39999a6-"));
    assert_eq!(
        calls.len(),
        2,
        "the message with a bad id is never asked for"
    );
    // Resend cannot delete received mail: the inbox is only forgotten, with no call.
    inbox.delete(0).unwrap();
    assert_eq!(script.calls().len(), 2);
}

#[test]
fn a_429_is_waited_out_by_its_retry_after_and_calls_are_paced() {
    let script = ScriptedHttp::new(vec![
        reply_with_headers(429, Some("2"), None, json!({})),
        reply(200, json!({ "data": [] })),
        reply(200, json!({ "data": [] })),
    ]);
    let clock = FakeClock::new();
    let api = api(&script, &clock, "");
    assert!(api.list_to("a@abc123.resend.example").unwrap().is_empty());
    assert!(
        clock.slept.lock().unwrap().contains(&2_000),
        "waited the 2 s Resend asked for"
    );
    api.list_to("a@abc123.resend.example").unwrap();
    assert!(
        clock
            .slept
            .lock()
            .unwrap()
            .iter()
            .any(|&ms| ms > 0 && ms <= CALL_GAP_MS),
        "two calls never closer than the gap"
    );
}

#[test]
fn the_test_says_in_plain_words_what_kind_of_key_it_is() {
    let cases = [
        (
            reply(
                401,
                json!({ "statusCode": 401, "name": "restricted_api_key", "message": "This API key is restricted to only send emails." }),
            ),
            "can send but not read mail",
        ),
        (
            reply(
                400,
                json!({ "name": "validation_error", "message": "API key is invalid" }),
            ),
            "did not accept this key",
        ),
        (
            reply(
                403,
                json!({ "name": "validation_error", "message": "API key is not active" }),
            ),
            "not active",
        ),
        (
            reply(
                500,
                json!({ "error": { "name": "internal", "message": "oops" } }),
            ),
            "internal: oops",
        ),
    ];
    for (answer, words) in cases {
        let script = ScriptedHttp::new(vec![answer]);
        let error = api(&script, &FakeClock::new(), "").test().unwrap_err();
        assert!(error.contains(words), "{error}");
        assert!(!error.contains(&key()), "never the key: {error}");
    }
}

#[test]
fn a_full_key_passes_and_a_test_message_goes_to_the_accounts_own_email_with_the_quota_said() {
    let script = ScriptedHttp::new(vec![
        reply_with_headers(200, None, Some("12"), json!({ "data": [] })),
        reply(200, json!({ "id": "sent-1" })),
    ]);
    let words = api(&script, &FakeClock::new(), "owner@mail.example")
        .test()
        .unwrap();
    assert!(
        words.contains("can read mail")
            && words.contains("owner@mail.example")
            && words.contains("12"),
        "{words}"
    );
    let calls = script.calls();
    assert_eq!(calls[0], "GET https://resend.example/domains [signed in]");
    assert!(
        calls[1].starts_with("POST https://resend.example/emails "),
        "{}",
        calls[1]
    );
    assert!(
        calls[1].contains("\"to\":[\"owner@mail.example\"]")
            && calls[1].contains("Watchman <onboarding@sender.example>")
    );
    assert!(
        !calls.iter().any(|c| c.contains(&key())),
        "the key goes in the header only, never in a recorded body"
    );
}

#[test]
fn a_refused_send_names_resends_reason_and_an_odd_body_still_reads() {
    let script = ScriptedHttp::new(vec![reply(
        403,
        json!({ "name": "validation_error", "message": "You can only send testing emails to your own email address" }),
    )]);
    let error = api(&script, &FakeClock::new(), "")
        .send("info@mail.example", "Info", "x@other.example", "s", "t")
        .unwrap_err();
    assert!(
        error.contains("own email address") && error.contains("403"),
        "{error}"
    );
    let odd = Reply {
        status: 502,
        body: "<html>bad gateway</html>".into(),
        ..Reply::default()
    };
    assert_eq!(refusal("send", &odd), "Resend refused to send (HTTP 502)");
}
