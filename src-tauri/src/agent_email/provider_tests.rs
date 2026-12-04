// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};

fn config(value: Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap()
}

fn server_config() -> Value {
    json!({
        "address": "me@mail.example",
        "smtp_host": "smtp.mail.example", "smtp_port": 465, "smtp_security": "tls", "smtp_user": "me@mail.example",
        "imap_host": "imap.mail.example", "imap_port": "993", "imap_security": "tls", "imap_user": "me@mail.example",
        "addresses": [
            { "address": "info@mail.example", "name": "Info", "access": { "session": { "read": true, "reply": true } } },
            { "address": "support@mail.example", "name": "Support", "access": { "orchestrator": { "read": true } } }
        ]
    })
}

fn record(auth: &str, value: Value) -> Record {
    Record {
        id: "c1".into(),
        kind: "agent_mail".into(),
        label: "Mail".into(),
        auth: auth.into(),
        profile: String::new(),
        config: config(value),
        created_at: 0,
    }
}

#[test]
fn a_server_connection_is_checked_field_by_field() {
    assert_eq!(check_settings("server", &config(server_config())), Ok(()));
    let broken = |key: &str, value: Value| {
        let mut c = config(server_config());
        c.insert(key.into(), value);
        check_settings("server", &c).unwrap_err()
    };
    assert!(broken("smtp_host", json!("smtp.mail.example\r\nX")).contains("SMTP"));
    assert!(broken("smtp_host", json!("http://smtp.mail.example")).contains("SMTP"));
    assert!(broken("imap_port", json!(0)).contains("IMAP"));
    assert!(broken("imap_port", json!("993a")).contains("IMAP"));
    assert!(
        broken("smtp_security", json!("none")).contains("TLS or STARTTLS"),
        "a server off this machine is never plain"
    );
    assert!(broken("imap_user", json!("")).contains("IMAP user"));
    assert!(broken("address", json!("not an address")).contains("email address"));
    assert!(broken("folder", json!("IN\"BOX")).contains("folder"));
}

#[test]
fn each_address_is_on_the_connections_domain_once_with_known_roles() {
    let with = |addresses: Value| {
        let mut c = config(server_config());
        c.insert("addresses".into(), addresses);
        check_settings("server", &c)
    };
    assert!(with(json!([{ "address": "info@other.example" }]))
        .unwrap_err()
        .contains("not on this connection's domain"));
    assert!(
        with(json!([{ "address": "a@mail.example" }, { "address": "A@mail.example" }]))
            .unwrap_err()
            .contains("twice")
    );
    assert!(with(
        json!([{ "address": "a@mail.example", "access": { "everyone": { "read": true } } }])
    )
    .unwrap_err()
    .contains("not a kind"));
    assert!(
        with(json!([{ "address": "a@mail.example", "name": "Bad\nName" }]))
            .unwrap_err()
            .contains("one short line")
    );
    let many: Vec<Value> = (0..21)
        .map(|n| json!({ "address": format!("a{n}@mail.example") }))
        .collect();
    assert!(with(Value::Array(many)).unwrap_err().contains("at most"));
}

#[test]
fn a_resend_connection_needs_its_receiving_domain() {
    assert_eq!(
        check_settings(
            "resend",
            &config(
                json!({ "domain": "abc123.resend.example", "addresses": [{ "address": "info@abc123.resend.example" }] })
            )
        ),
        Ok(())
    );
    assert!(check_settings("resend", &config(json!({ "domain": "" })))
        .unwrap_err()
        .contains("receiving domain"));
    assert!(check_settings(
        "resend",
        &config(json!({ "domain": "abc.example", "account_email": "nope" }))
    )
    .unwrap_err()
    .contains("account's email"));
    assert!(check_settings("gmail", &config(json!({}))).is_err());
}

#[test]
fn every_switch_starts_off_and_a_refused_agent_learns_nothing() {
    let services = [record("server", server_config())];
    // Open to the session agents for reading and replying.
    assert!(may(&services, "INFO@mail.example", "session", Want::Read).is_ok());
    assert!(may(&services, "info@mail.example", "session", Want::Reply).is_ok());
    // Not named: off. Read-only: no reply.
    let not_open = may(&services, "info@mail.example", "proxy", Want::Read).unwrap_err();
    let unknown = may(&services, "ghost@mail.example", "proxy", Want::Read).unwrap_err();
    assert_eq!(
        not_open.replace("info@mail.example", "X"),
        unknown.replace("ghost@mail.example", "X"),
        "the same words whether it exists or not"
    );
    assert!(may(
        &services,
        "support@mail.example",
        "orchestrator",
        Want::Read
    )
    .is_ok());
    assert!(may(
        &services,
        "support@mail.example",
        "orchestrator",
        Want::Reply
    )
    .is_err());
    // A role the window does not know is refused the same way.
    assert!(may(&services, "info@mail.example", "admin", Want::Read).is_err());
}

fn draft_input(from: &str, to: &str, subject: &str, body: &str) -> DraftInput {
    DraftInput {
        from: from.into(),
        to: to.into(),
        subject: subject.into(),
        body: body.into(),
    }
}

#[test]
fn a_draft_is_kept_for_the_owner_and_nothing_is_sent_until_the_owner_says_send() {
    let services = [record("server", server_config())];
    let drafts = Drafts::default();
    // An agent without "can reply" cannot even make a draft.
    assert!(drafts
        .write(
            &services,
            "s1",
            "orchestrator",
            &draft_input(
                "support@mail.example",
                "x@client.example",
                "Re: hi",
                "Hello"
            )
        )
        .is_err());
    let draft = drafts
        .write(
            &services,
            "s1",
            "session",
            &draft_input(
                "info@mail.example",
                "x@client.example",
                "Re: your question",
                "Hello,\nthanks.",
            ),
        )
        .unwrap();
    assert_eq!(
        (
            draft.from.as_str(),
            draft.from_name.as_str(),
            draft.connector.as_str()
        ),
        ("info@mail.example", "Info", "c1")
    );
    assert_eq!(drafts.waiting().len(), 1);

    struct Counting(Arc<AtomicUsize>, bool);
    impl AddressMailSend for Counting {
        fn send(&self, _: &Draft) -> Result<(), String> {
            self.0.fetch_add(1, Ordering::SeqCst);
            if self.1 {
                Ok(())
            } else {
                Err("553 not owned by user".into())
            }
        }
    }
    let sent = Arc::new(AtomicUsize::new(0));
    let sender = |ok: bool| {
        let sent = Arc::clone(&sent);
        move |_: &Draft| Ok(Box::new(Counting(sent, ok)) as Box<dyn AddressMailSend>)
    };
    assert_eq!(
        sent.load(Ordering::SeqCst),
        0,
        "writing the draft sent nothing"
    );

    // A failed send puts the draft back for the owner.
    assert!(decide(
        &drafts,
        &draft.id,
        "send",
        DraftEdit::default(),
        sender(false)
    )
    .unwrap_err()
    .contains("553"));
    assert_eq!(drafts.waiting().len(), 1);
    // The owner edits and sends: exactly one send, with the edit.
    let edit = DraftEdit {
        subject: Some("Re: your question (edited)".into()),
        ..DraftEdit::default()
    };
    let (done, what) = decide(&drafts, &draft.id, "send", edit, sender(true)).unwrap();
    assert_eq!(
        (what, done.subject.as_str()),
        ("sent", "Re: your question (edited)")
    );
    assert_eq!(sent.load(Ordering::SeqCst), 2);
    assert!(drafts.waiting().is_empty());
    // A decided draft cannot be sent twice.
    assert!(decide(
        &drafts,
        &draft.id,
        "send",
        DraftEdit::default(),
        sender(true)
    )
    .is_err());

    // Discard sends nothing.
    let other = drafts
        .write(
            &services,
            "s1",
            "session",
            &draft_input("info@mail.example", "y@client.example", "Re: x", "Body"),
        )
        .unwrap();
    let before = sent.load(Ordering::SeqCst);
    assert_eq!(
        decide(
            &drafts,
            &other.id,
            "discard",
            DraftEdit::default(),
            sender(true)
        )
        .unwrap()
        .1,
        "discarded"
    );
    assert_eq!(sent.load(Ordering::SeqCst), before);
}

#[test]
fn a_draft_with_header_tricks_is_refused() {
    let services = [record("server", server_config())];
    let drafts = Drafts::default();
    assert!(drafts
        .write(
            &services,
            "s1",
            "session",
            &draft_input(
                "info@mail.example",
                "x@client.example\r\nBcc: all@client.example",
                "s",
                "b"
            )
        )
        .is_err());
    assert!(drafts
        .write(
            &services,
            "s1",
            "session",
            &draft_input(
                "info@mail.example",
                "x@client.example",
                "Hi\r\nBcc: all@client.example",
                "b"
            )
        )
        .is_err());
    assert!(drafts
        .write(
            &services,
            "s1",
            "session",
            &draft_input("info@mail.example", "x@client.example", "Hi", "  ")
        )
        .is_err());
}

#[test]
fn the_settings_list_never_holds_a_secret() {
    // The public config is all the card sees; the secrets are separate fields in the credential store.
    let shown = json!({ "config": record("server", server_config()).config })
        .to_string()
        .to_lowercase();
    for word in ["password", "secret", "token", "api_key"] {
        assert!(!shown.contains(word), "{word} in {shown}");
    }
    assert_eq!(
        crate::connectors::secret_fields("agent_mail", "server"),
        ["SMTP_PASSWORD", "IMAP_PASSWORD"]
    );
    assert_eq!(
        crate::connectors::secret_fields("agent_mail", "resend"),
        ["RESEND_API_KEY"]
    );
}
