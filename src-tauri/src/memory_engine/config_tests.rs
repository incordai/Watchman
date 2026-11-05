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

/// EVERY DOWNLOAD COMES FROM THE ONE FILE (the owner, 2026-11-05): a model's
/// address is the file's one base and its archive's name, each with a whole hash
/// and real sizes, and the engine is handed the sources as the file lists them.
#[test]
fn the_shipped_file_holds_every_download_and_source() {
    let cfg = EngineConfig::load(None, &machine()).unwrap();
    let setup = &cfg.setup_sources;
    let base = setup["model_base_url"].as_str().unwrap();
    assert!(base.starts_with("https://") && base.ends_with('/'), "{base}");
    assert!(cfg.models.iter().all(|m| m.url.starts_with(base) && !m.url.contains('{')), "one base, resolved");
    assert_eq!(cfg.setup_file, PathBuf::from(sep("/home/ada/.incord/setup-sources.json")));

    let packs = setup["model_packs"].as_array().unwrap();
    let ids: Vec<&str> = packs.iter().map(|p| p["id"].as_str().unwrap()).collect();
    for id in ["speech", "voice"] {
        assert!(ids.contains(&id), "{id} in {ids:?}");
    }
    for p in packs {
        let id = p["id"].as_str().unwrap();
        let sha = p["sha256"].as_str().unwrap();
        assert!(sha.len() == 64 && sha.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()), "{id}");
        assert!(p["archive"].as_str().unwrap().ends_with(".tar.gz"), "{id}");
        let (packed, unpacked) = (p["archive_bytes"].as_u64().unwrap(), p["unpacked_bytes"].as_u64().unwrap());
        assert!(packed > 1_000_000 && unpacked >= packed, "{id}");
        assert!(!p["files"].as_array().unwrap().is_empty(), "{id}");
    }

    let sources = setup["mcp_sources"].as_array().unwrap();
    assert!(sources.iter().all(|s| s["url"].as_str().unwrap().starts_with("https://")));
    let retired = setup["retired_mcp_sources"].as_array().unwrap();
    for r in retired {
        assert!(sources.iter().all(|s| s["url"] != r["old"]), "a default is never a retired address: {r}");
    }
}

/// INCORD'S OWN ADDRESSES ARE IN THE ONE FILE TOO (the owner, 2026-11-05): the
/// engine and the window read the same cloud, site, pairing page and trusted
/// console origins, and an override changes one without losing the others.
#[test]
fn the_shipped_file_holds_incords_own_addresses_and_an_override_changes_one() {
    let cfg = EngineConfig::load(None, &machine()).unwrap();
    let hosts = &cfg.setup_sources["hosts"];
    for key in ["cloud", "site", "pair_page"] {
        assert!(hosts[key].as_str().is_some_and(|h| h.starts_with("https://")), "hosts.{key}");
    }
    let contact = hosts["push_contact"].as_str().unwrap();
    assert!(contact.starts_with("mailto:") || contact.starts_with("https://"), "push is signed with a real contact: {contact}");
    let page = hosts["pair_page"].as_str().unwrap().trim_end_matches('/');
    let trusted: Vec<&str> = hosts["trusted_origins"].as_array().unwrap().iter().map(|o| o.as_str().unwrap()).collect();
    assert!(trusted.contains(&page), "the pairing page's origin is trusted: {trusted:?}");

    let dir = TestDir::new("hosts-override");
    std::fs::write(dir.path().join(OVERRIDE_FILE), r#"{ "hosts": { "cloud": "https://cloud.example.test" } }"#).unwrap();
    let over = EngineConfig::load(Some(dir.path()), &machine()).unwrap();
    assert_eq!(over.setup_sources["hosts"]["cloud"], "https://cloud.example.test");
    assert_eq!(over.setup_sources["hosts"]["site"], hosts["site"], "the others stay");
    assert_eq!(over.setup_sources["hosts"]["pair_page"], hosts["pair_page"]);
}

/// THE TOOLS THE ENGINE DOWNLOADS ARE ADDRESSED IN THE FILE, over https only.
#[test]
fn the_shipped_tools_are_https_addresses_with_the_files_the_engine_needs() {
    let cfg = EngineConfig::load(None, &machine()).unwrap();
    let tools = &cfg.setup_sources["tools"];
    let geo = tools["geolite"]["url"].as_str().unwrap();
    let releases = tools["inbrowse"]["releases_url"].as_str().unwrap();
    assert!(geo.starts_with("https://") && releases.starts_with("https://"), "{geo} {releases}");
    let rules = tools["inbrowse"]["assets"].as_array().unwrap();
    assert!(!rules.is_empty() && rules.iter().all(|r| r["name"].as_str().unwrap().contains("{arch}")), "one archive per machine");
    for os in ["linux", "macos", "windows"] {
        assert!(rules.iter().any(|r| r["os"] == os), "a build rule for {os}");
    }
}

/// EVERY AGENT THE ENGINE SETS UP IS LISTED WITH WHAT IT TAKES (the owner,
/// 2026-11-05: "all agents available should be set up automatically"): each has an
/// id, a label and a folder under the home, every path stays inside that folder, and
/// the MCP shape is one the engine writes (`providers/settings_agents.rs`).
#[test]
fn every_listed_agent_names_a_folder_and_only_paths_inside_it() {
    let cfg = EngineConfig::load(None, &machine()).unwrap();
    let agents = cfg.setup_sources["agents"].as_array().unwrap();
    let ids: Vec<&str> = agents.iter().map(|a| a["id"].as_str().unwrap()).collect();
    // Every agent Watchman can start and the engine wires has an entry, for the
    // folder the engine makes when Watchman names it as the one it is starting.
    for id in ["claude", "codex", "opencode", "cursor", "antigravity", "fx", "grok", "hermes", "incode", "omp", "pi"] {
        assert!(ids.contains(&id), "{id} is listed: {ids:?}");
    }
    let mut seen = std::collections::BTreeSet::new();
    for a in agents {
        let id = a["id"].as_str().unwrap();
        assert!(seen.insert(id), "{id} listed twice");
        assert!(a["label"].as_str().is_some_and(|l| !l.is_empty()), "{id} has a label");
        let home = a["home"].as_str().unwrap();
        assert!(!home.is_empty() && !home.starts_with('/') && !home.contains("..") && !home.contains(':'), "{id} home {home}");
        let mut inside = vec![a["instructions"].as_str(), a["skills"].as_str(), a["mcp"]["file"].as_str()];
        inside.retain(|p| p.is_some());
        for p in inside.into_iter().flatten() {
            assert!(!p.is_empty() && !p.starts_with('/') && !p.contains("..") && !p.contains(':'), "{id} path {p}");
        }
        if let Some(shape) = a["mcp"]["shape"].as_str() {
            assert!(["mcp_servers_url", "mcp_servers_typed_http", "yaml_mcp_servers"].contains(&shape), "{id} shape {shape}");
        }
        assert!(a["note"].as_str().is_some_and(|n| !n.is_empty()), "{id} says what was verified and what was not");
    }
}

/// WHERE TO GET EACH AGENT CLI IS IN THE FILE (the owner, 2026-11-05): the
/// "not found" sentence is built from the entry, so each says its own name, where
/// to get it and how to sign in, and an agent the file does not list is named by id.
#[test]
fn an_agent_that_is_not_found_is_told_where_to_get_it_from_the_settings() {
    use crate::harness::cli_not_found as said;
    assert_eq!(
        said("fx"),
        "fx CLI not found. Install it from https://fx.sh and run `fx login`, then retry."
    );
    assert_eq!(
        said("pi"),
        "Pi CLI not found. Install it with `npm install -g @earendil-works/pi-coding-agent` and authenticate, then retry."
    );
    assert!(said("grok").contains("curl -fsSL https://x.ai/cli/install.sh | bash") && said("grok").contains("`grok login`"));
    assert!(said("hermes").contains("https://hermes-agent.nousresearch.com") && said("hermes").contains("`hermes model`"));
    assert!(said("codex").starts_with("Codex CLI not found. Install it from https://developers.openai.com/codex/cli"));
    assert_eq!(said("nothing-listed"), "nothing-listed not found. Install it and authenticate, then retry.");
    // Every listed agent has a name, and nothing it shows is a placeholder.
    let cfg = EngineConfig::load(None, &machine()).unwrap();
    for (id, e) in cfg.watchman["agent_cli"].as_object().unwrap() {
        assert!(e["name"].as_str().is_some_and(|n| !n.is_empty()), "{id} has a name");
        assert!(!said(id).contains('{'), "{id}");
    }
}

/// THE INBROWSE PLUGIN'S NAMES ARE DATA, BUT THEY NAME FILES THAT SHIP WITH THE
/// APP: the marketplace's own `marketplace.json` and the bundle's resource path
/// in `tauri.conf.json`. The settings may change what Watchman asks Claude Code
/// for only together with those files, so this fails when they drift apart.
#[test]
fn the_inbrowse_plugin_names_in_the_settings_match_the_files_that_ship() {
    let cfg = EngineConfig::load(None, &machine()).unwrap();
    let p = &cfg.watchman["inbrowse_plugin"];
    let (id, name, dir) = (p["id"].as_str().unwrap(), p["name"].as_str().unwrap(), p["resource_dir"].as_str().unwrap());

    let market: Value = serde_json::from_str(include_str!("../../resources/inbrowse-marketplace/.claude-plugin/marketplace.json")).unwrap();
    let listed: Vec<&str> = market["plugins"].as_array().unwrap().iter().map(|x| x["name"].as_str().unwrap()).collect();
    assert!(listed.contains(&name), "the bundled marketplace lists {name}: {listed:?}");
    assert_eq!(id, format!("{name}@{}", market["name"].as_str().unwrap()), "<plugin>@<marketplace>");

    let conf: Value = serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
    let shipped = conf["bundle"]["resources"].as_object().unwrap();
    assert!(shipped.values().any(|to| to.as_str() == Some(&format!("{dir}/"))), "tauri.conf.json bundles the marketplace as {dir}/");
}

/// THE FILE THE ENGINE READS IS THE SETTINGS, OVERRIDE INCLUDED, written whole.
#[test]
fn the_engine_is_given_the_settings_with_the_override_laid_over_them() {
    let dir = TestDir::new("setup-sources");
    std::fs::write(
        dir.path().join(OVERRIDE_FILE),
        r#"{ "model_base_url": "https://mirror.example.test/", "mcp_sources": [] }"#,
    )
    .unwrap();
    let mut cfg = EngineConfig::load(Some(dir.path()), &machine()).unwrap();
    assert!(cfg.models.iter().all(|m| m.url.starts_with("https://mirror.example.test/")), "the base moves every model");
    cfg.setup_file = dir.path().join("deep").join("setup-sources.json");

    crate::memory_engine::write_setup_sources(&cfg).unwrap();
    let written: Value = serde_json::from_str(&std::fs::read_to_string(&cfg.setup_file).unwrap()).unwrap();
    assert_eq!(written["model_base_url"], "https://mirror.example.test/");
    assert_eq!(written["mcp_sources"], serde_json::json!([]), "the owner's list won");
    assert!(!cfg.setup_file.with_extension("json.part").exists(), "no half file stays");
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
