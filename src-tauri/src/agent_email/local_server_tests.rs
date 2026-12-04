// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use super::super::testing::{reply, FakeClock, ScriptedHttp};
use super::*;
use serde_json::json;

fn doors() -> Doors {
    Doors {
        http_address: "http://127.0.0.1:8025".into(),
        smtp_address: "127.0.0.1:1025".into(),
    }
}

#[test]
fn starts_the_server_on_this_machine_only_with_no_call_to_the_internet() {
    assert_eq!(
        arguments(&doors()).unwrap(),
        vec![
            "--listen",
            "127.0.0.1:8025",
            "--smtp",
            "127.0.0.1:1025",
            "--disable-version-check"
        ]
    );
}

#[test]
fn refuses_a_setting_that_would_open_the_server_to_the_network() {
    for (http, smtp) in [
        ("http://0.0.0.0:8025", "127.0.0.1:1025"),
        ("http://127.0.0.1:8025", "0.0.0.0:1025"),
        ("http://mail.example:8025", "127.0.0.1:1025"),
        ("http://192.168.1.4:8025", "127.0.0.1:1025"),
        ("http://127.0.0.1", "127.0.0.1:1025"),
        ("http://127.0.0.1:8025", "127.0.0.1:smtp"),
        ("http://127.0.0.1:8025", "127.0.0.1"),
    ] {
        let doors = Doors {
            http_address: http.into(),
            smtp_address: smtp.into(),
        };
        assert!(arguments(&doors).is_err(), "{http} {smtp}");
    }
}

#[test]
fn finds_the_program_beside_watchman_unless_one_is_named() {
    let dir = std::env::temp_dir().join(format!(
        "wm-mailpit-locate-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let beside = dir.join(format!("mailpit{}", std::env::consts::EXE_SUFFIX));
    assert_eq!(
        locate(None, Some(&dir), "mailpit"),
        None,
        "nothing there yet"
    );
    std::fs::write(&beside, b"x").unwrap();
    assert_eq!(locate(None, Some(&dir), "mailpit"), Some(beside.clone()));
    let named = dir.join("mine");
    assert_eq!(
        locate(Some(named.clone()), Some(&dir), "mailpit"),
        None,
        "a named program that is not there is not replaced by another"
    );
    std::fs::write(&named, b"x").unwrap();
    assert_eq!(
        locate(Some(named.clone()), Some(&dir), "mailpit"),
        Some(named)
    );
    assert_eq!(locate(None, None, "mailpit"), None);
}

#[test]
fn uses_a_server_that_already_answers_and_starts_nothing() {
    let http: Arc<dyn Http> = ScriptedHttp::new(vec![reply(200, json!({}))]);
    let server = LocalServer::default();
    server
        .ensure(
            &http,
            FakeClock::new().as_ref(),
            &doors(),
            "no-such-program",
        )
        .unwrap();
    assert!(server.child.lock().unwrap().is_none());
}

#[test]
fn says_what_to_do_when_none_answers_and_no_program_is_installed() {
    let http: Arc<dyn Http> = ScriptedHttp::new(vec![Err("no answer".into())]);
    let error = LocalServer::default()
        .ensure(
            &http,
            FakeClock::new().as_ref(),
            &doors(),
            "no-such-program-here",
        )
        .unwrap_err();
    assert!(
        error.contains("Mailpit") && error.contains("internet"),
        "{error}"
    );
}

#[test]
fn refuses_to_start_on_an_address_that_is_not_this_machine() {
    let http: Arc<dyn Http> = ScriptedHttp::new(vec![Err("no answer".into())]);
    let open = Doors {
        http_address: "http://0.0.0.0:8025".into(),
        smtp_address: "127.0.0.1:1025".into(),
    };
    let error = LocalServer::default()
        .ensure(&http, FakeClock::new().as_ref(), &open, "x")
        .unwrap_err();
    assert!(error.contains("this machine only"), "{error}");
}

#[test]
fn stopping_a_server_it_never_started_does_nothing() {
    LocalServer::default().stop();
}
