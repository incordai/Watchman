// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use super::super::testing::{reply, ScriptedHttp};
use super::*;
use serde_json::json;

const BASE: &str = "http://127.0.0.1:8025";

#[test]
fn makes_an_address_on_the_test_domain_once_the_server_answers() {
    let script = ScriptedHttp::new(vec![reply(200, json!({ "Version": "v1" }))]);
    let inbox =
        Local::open_at(script.clone(), BASE, "127.0.0.1:1025", "agent-mail.example").unwrap();
    assert!(
        inbox.address().starts_with("wm-") && inbox.address().ends_with("@agent-mail.example"),
        "{}",
        inbox.address()
    );
    assert_eq!(inbox.smtp_address(), Some("127.0.0.1:1025"));
    assert_eq!(
        script.calls(),
        vec!["GET http://127.0.0.1:8025/api/v1/info"]
    );
}

#[test]
fn says_plainly_when_no_local_server_is_running() {
    for answer in [Err("no answer".to_string()), reply(500, json!(null))] {
        let error = Local::open_at(
            ScriptedHttp::new(vec![answer]),
            BASE,
            "127.0.0.1:1025",
            "agent-mail.example",
        )
        .err()
        .unwrap();
        assert!(
            error.contains("not running") && error.contains("internet"),
            "{error}"
        );
    }
}

fn opened() -> (Local, Arc<ScriptedHttp>) {
    let mut inbox = Local::open_at(
        ScriptedHttp::new(vec![reply(200, json!({}))]),
        BASE,
        "127.0.0.1:1025",
        "agent-mail.example",
    )
    .unwrap();
    let script = ScriptedHttp::new(vec![]);
    inbox.http = script.clone();
    (inbox, script)
}

#[test]
fn searches_for_the_address_encoded_and_reads_the_message_that_matches() {
    let (mut inbox, _) = opened();
    let address = inbox.address().to_string();
    let script = ScriptedHttp::new(vec![
        reply(
            200,
            json!({ "messages": [
            { "ID": "id-2", "From": { "Name": "Billing", "Address": "billing@other.example" }, "Subject": "Receipt" },
            { "ID": "id-1", "From": { "Name": "App", "Address": "no-reply@app.example" }, "Subject": "Reset your password" }
        ] }),
        ),
        reply(
            200,
            json!({ "ID": "id-1", "From": { "Name": "App", "Address": "no-reply@app.example" }, "Subject": "Reset your password", "Text": "Reset: https://app.example/r/1", "HTML": "<p>Reset</p>" }),
        ),
    ]);
    inbox.http = script.clone();
    let got = inbox
        .look(&Filter::new(None, Some("reset".into())), 0)
        .unwrap()
        .expect("found");
    assert_eq!(got.from, "App <no-reply@app.example>");
    assert_eq!(got.text, "Reset: https://app.example/r/1");
    assert_eq!(got.html, "<p>Reset</p>");
    let calls = script.calls();
    let encoded = format!("query=to%3A{}", address.replace('@', "%40"));
    assert!(
        calls[0].starts_with("GET http://127.0.0.1:8025/api/v1/search?")
            && calls[0].contains(&encoded),
        "{}",
        calls[0]
    );
    assert_eq!(calls[1], "GET http://127.0.0.1:8025/api/v1/message/id-1");
}

#[test]
fn no_message_yet_is_not_an_error() {
    let (mut inbox, _) = opened();
    inbox.http = ScriptedHttp::new(vec![
        reply(200, json!({ "messages": [] })),
        reply(200, json!({})),
    ]);
    assert!(inbox.look(&Filter::default(), 0).unwrap().is_none());
    assert!(inbox.look(&Filter::default(), 0).unwrap().is_none());
}

#[test]
fn a_message_id_that_would_change_a_path_is_refused() {
    let (mut inbox, _) = opened();
    inbox.http = ScriptedHttp::new(vec![reply(
        200,
        json!({ "messages": [{ "ID": "../../x", "Subject": "s" }] }),
    )]);
    assert!(inbox
        .look(&Filter::default(), 0)
        .unwrap_err()
        .contains("id that cannot be used"));
}

#[test]
fn deletes_only_the_messages_sent_to_its_own_address() {
    let (mut inbox, _) = opened();
    let address = inbox.address().to_string();
    let script = ScriptedHttp::new(vec![reply(200, json!("ok"))]);
    inbox.http = script.clone();
    inbox.delete(0).unwrap();
    let calls = script.calls();
    assert_eq!(calls.len(), 1);
    assert!(
        calls[0].starts_with("DELETE http://127.0.0.1:8025/api/v1/search?query=to%3A"),
        "{}",
        calls[0]
    );
    assert!(
        calls[0].contains(&address.replace('@', "%40")),
        "{}",
        calls[0]
    );
}

#[test]
fn a_refused_delete_is_an_error() {
    let (mut inbox, _) = opened();
    inbox.http = ScriptedHttp::new(vec![reply(500, json!(null))]);
    assert!(inbox.delete(0).unwrap_err().contains("HTTP 500"));
}
