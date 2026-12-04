// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! `local_models.rs`: the choice written into the override file, and read back
//! through the settings the engine is given.

use super::*;
use crate::test_dir::TestDir;
use serde_json::json;

fn machine() -> Machine {
    Machine {
        home: "/home/ada".into(),
        user: "ada".into(),
        incord_home: None,
        agent_config_dir: None,
    }
}

fn saved(dir: &Path) -> Value {
    let text =
        std::fs::read_to_string(dir.join(OVERRIDE_FILE)).expect("the override file was written");
    serde_json::from_str(&text).expect("the override file is JSON")
}

fn put(dir: &Path, text: &str) {
    std::fs::write(dir.join(OVERRIDE_FILE), text).unwrap();
}

/// Spec change (2026-11-10, q4 only): speech is the one choice there is.
#[test]
fn nothing_chosen_reads_as_fast_for_speech() {
    let dir = TestDir::new("local-models-default");
    let cfg = EngineConfig::load(Some(&dir), &machine()).unwrap();
    assert_eq!(
        effective(&cfg.setup_sources),
        Choices {
            speech: "fast".into()
        }
    );
}

/// Spec change (2026-11-10): the embedder and reranker and the Mini LLM ship at q4 only (the owner:
/// "make only q4 model install on download, no q8 model from embedder, reranker or llm will be
/// downloaded"), so no version of them is a choice any more, and asking writes nothing.
#[test]
fn the_q4_only_models_have_no_version_to_choose_and_nothing_is_written() {
    let dir = TestDir::new("local-models-q4-only");
    for model in ["search", "language"] {
        for value in ["auto", "q4", "q8"] {
            let e = choose(&dir, &machine(), model, value).unwrap_err();
            assert!(e.contains("Only the q4 version"), "{model}={value}: {e}");
        }
    }
    assert!(!dir.join(OVERRIDE_FILE).exists());
}

#[test]
fn a_speech_choice_keeps_the_rest_of_the_owners_file() {
    let dir = TestDir::new("local-models-keep");
    put(&dir, r#"{"address": "127.0.0.1:9999"}"#);
    let cfg = choose(&dir, &machine(), "speech", "small").unwrap();
    assert_eq!(
        saved(&dir),
        json!({"address": "127.0.0.1:9999", "speech_model": "small"})
    );
    // The rest of the owner's file is kept, and still laid over the shipped one.
    assert_eq!(cfg.address, "127.0.0.1:9999");
}

/// Speech is a word of its own, and an old precision word an older Watchman wrote into the
/// owner's file is left there as it is: never read, never sent on (spec change, 2026-11-10).
#[test]
fn speech_is_a_word_of_its_own_and_an_old_precision_word_is_left_alone() {
    let dir = TestDir::new("local-models-speech");
    put(&dir, r#"{"model_precision": "q8"}"#);
    let cfg = choose(&dir, &machine(), "speech", "both").unwrap();
    assert_eq!(
        saved(&dir),
        json!({"model_precision": "q8", "speech_model": "both"})
    );
    assert_eq!(effective(&cfg.setup_sources).speech, "both");
    assert!(
        cfg.setup_sources.get("model_precision").is_none(),
        "not passed to the engine"
    );
}

#[test]
fn a_bad_model_or_value_is_refused_and_writes_nothing() {
    let dir = TestDir::new("local-models-bad");
    for (model, value) in [
        ("voice", "q4"),
        ("text", "auto"),
        ("", "auto"),
        ("search", "q5"),
        ("search", "fast"),
        ("search", ""),
        ("language", "both"),
        ("speech", "q4"),
        ("speech", "auto"),
        ("speech", "Fast"),
    ] {
        assert!(
            choose(&dir, &machine(), model, value).is_err(),
            "{model}={value} was accepted"
        );
    }
    assert!(!dir.join(OVERRIDE_FILE).exists());
}

#[test]
fn an_override_that_is_not_an_object_or_not_json_is_left_as_it_is() {
    let dir = TestDir::new("local-models-broken");
    for text in ["[1, 2]", "{ not json"] {
        put(&dir, text);
        // Spec change (2026-11-10): a speech choice, the one switch left, meets the broken file.
        assert!(choose(&dir, &machine(), "speech", "small").is_err());
        assert_eq!(
            std::fs::read_to_string(dir.join(OVERRIDE_FILE)).unwrap(),
            text
        );
    }
}

#[test]
fn the_file_is_written_through_a_temporary_file_that_does_not_stay() {
    let dir = TestDir::new("local-models-atomic");
    // Spec change (2026-11-10): speech is the one switch left, so it is chosen twice.
    put(&dir, r#"{"speech_model": "small"}"#);
    choose(&dir, &machine(), "speech", "both").unwrap();
    choose(&dir, &machine(), "speech", "fast").unwrap();
    let mut names: Vec<String> = std::fs::read_dir(&*dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    assert_eq!(
        names,
        vec![OVERRIDE_FILE.to_string()],
        "only the file itself is left"
    );
    assert_eq!(saved(&dir), json!({"speech_model": "fast"}));
}

#[test]
fn a_choice_reaches_the_engines_setup_file_through_the_one_writer() {
    let dir = TestDir::new("local-models-setup");
    // Spec change (2026-11-10): speech is the one switch left.
    let cfg = choose(&dir, &machine(), "speech", "small").unwrap();
    // `setup_file` is under the machine's home; the writer is given a copy that is under the test folder.
    let cfg = EngineConfig {
        setup_file: dir.join("setup-sources.json"),
        ..cfg
    };
    crate::memory_engine::write_setup_sources(&cfg).unwrap();
    let written: Value =
        serde_json::from_str(&std::fs::read_to_string(&cfg.setup_file).unwrap()).unwrap();
    assert_eq!(written["speech_model"], json!("small"));
    assert!(
        written.get("model_precision").is_none(),
        "no precision is written for the engine"
    );
}
