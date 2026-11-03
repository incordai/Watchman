//! `EngineConfig::load`: the shipped file, an override over it, and the
//! placeholders resolved for a machine.

use super::*;
use crate::test_dir::TestDir;

fn machine() -> Machine {
    Machine {
        home: "/home/ada".into(),
        user: "ada".into(),
        incord_home: None,
        agent_config_dir: None,
    }
}

fn env<'a>(cfg: &'a EngineConfig, key: &str) -> &'a str {
    cfg.env
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
        .unwrap_or_else(|| panic!("no {key}"))
}

fn sep(p: &str) -> String {
    if cfg!(windows) {
        p.replace('/', "\\")
    } else {
        p.to_string()
    }
}

#[test]
fn the_shipped_file_resolves_for_a_machine() {
    let cfg = EngineConfig::load(None, &machine()).unwrap();
    assert_eq!(cfg.origin(), "http://127.0.0.1:9180");
    assert_eq!(cfg.incord_home, PathBuf::from(sep("/home/ada/.incord")));
    assert_eq!(
        cfg.log_file,
        PathBuf::from(sep("/home/ada/.incord/incord-memory-service.log"))
    );
    // The engine is told where its own log goes: the file Watchman names.
    assert_eq!(
        env(&cfg, "MEMORY_LOG_PATH"),
        cfg.log_file.display().to_string()
    );
    assert_eq!(
        cfg.console_log,
        PathBuf::from(sep("/home/ada/.incord/engine-service.log"))
    );
    // The engine's environment takes the address and the user from the same file.
    assert_eq!(env(&cfg, "MEMORY_BIND"), "127.0.0.1:9180");
    assert_eq!(env(&cfg, "MEMORY_LOCAL_USER"), "ada");
    assert_eq!(
        env(&cfg, "MEMORY_TRANSCRIPTS_DIR"),
        sep("/home/ada/.claude/projects")
    );
    assert_eq!(cfg.commands.stop, vec!["stop", "--wait-secs", "25"]);
    assert!(cfg
        .models
        .iter()
        .all(|m| m.url.starts_with("https://") && m.sha256.len() == 64));
    // The owner, 2026-11-02: one reranker, gte, which ships inside the
    // embedder's bundle (models/incord-rag/rerank.incord-q8); the MiniLM
    // bundle and its folder variable are no longer downloaded or set.
    assert!(cfg.models.iter().all(|m| !m.url.contains("minilm")));
    assert!(cfg.env.iter().all(|(k, _)| k != "MEMORY_RERANK_MODEL_DIR"));
}

#[test]
fn incord_home_and_the_agent_profile_follow_the_environment() {
    let m = Machine {
        incord_home: Some("/data/incord".into()),
        agent_config_dir: Some("/home/ada/.claude-b".into()),
        ..machine()
    };
    let cfg = EngineConfig::load(None, &m).unwrap();
    assert_eq!(
        cfg.stamp_file,
        PathBuf::from(sep("/data/incord/watchman-engine.json"))
    );
    assert_eq!(
        env(&cfg, "MEMORY_MODEL_DIR"),
        sep("/data/incord/models/incord-rag")
    );
    assert_eq!(env(&cfg, "CLAUDE_CONFIG_DIR"), sep("/home/ada/.claude-b"));
}

#[test]
fn an_override_is_laid_over_the_shipped_file_key_by_key() {
    let dir = TestDir::new("engine-config");
    std::fs::write(
        dir.path().join(OVERRIDE_FILE),
        r#"{ "address": "127.0.0.1:9280", "env": { "MEMORY_EMBED_THREADS": "8" }, "timeouts": { "start_secs": 5 } }"#,
    )
    .unwrap();
    let cfg = EngineConfig::load(Some(dir.path()), &machine()).unwrap();
    assert_eq!(cfg.origin(), "http://127.0.0.1:9280");
    // `{address}` in the engine's environment follows the override.
    assert_eq!(env(&cfg, "MEMORY_BIND"), "127.0.0.1:9280");
    assert_eq!(env(&cfg, "MEMORY_EMBED_THREADS"), "8");
    // Keys the override leaves out keep the shipped value.
    assert_eq!(env(&cfg, "MEMORY_JOBS_INTERVAL_SECS"), "600");
    assert_eq!(cfg.timeouts.start_secs, 5);
    assert_eq!(cfg.timeouts.stop_wait_secs, 25);
}

#[test]
fn a_broken_override_is_an_error_not_ignored() {
    let dir = TestDir::new("engine-config");
    std::fs::write(dir.path().join(OVERRIDE_FILE), "{ not json").unwrap();
    let err = EngineConfig::load(Some(dir.path()), &machine()).unwrap_err();
    assert!(err.contains(OVERRIDE_FILE), "{err}");
    // A value of the wrong type is refused too, naming the setting.
    std::fs::write(
        dir.path().join(OVERRIDE_FILE),
        r#"{ "timeouts": { "start_secs": "soon" } }"#,
    )
    .unwrap();
    assert!(EngineConfig::load(Some(dir.path()), &machine()).is_err());
}

#[test]
fn no_override_file_is_the_shipped_settings() {
    let dir = TestDir::new("engine-config");
    let cfg = EngineConfig::load(Some(dir.path()), &machine()).unwrap();
    assert_eq!(cfg.address, "127.0.0.1:9180");
}
