// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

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
        PathBuf::from(sep("/home/ada/.incord/inmem.log"))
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

/// THE ENGINE IS `inmem`, AND THE NAMES IT HAD BEFORE ARE KEPT FOR MACHINES INSTALLED UNDER THEM: the
/// service has its own names, the old ones are listed apart (what the new service removes), and
/// nothing is shared between the two lists, or removing the old service would remove the new one.
#[test]
fn the_engine_is_inmem_and_the_old_names_are_listed_apart() {
    let cfg = EngineConfig::load(None, &machine()).unwrap();
    assert_eq!(cfg.binary, "inmem");
    assert_eq!(
        cfg.file_name(),
        if cfg!(windows) { "inmem.exe" } else { "inmem" }
    );
    assert_eq!(
        cfg.old_file_name(),
        if cfg!(windows) {
            "incord-memory-service.exe"
        } else {
            "incord-memory-service"
        }
    );
    assert_eq!(cfg.service_names(), vec!["inmem", "incord-memory-service"]);

    let (new, old) = (&cfg.supervisor, &cfg.old);
    assert_eq!(
        (new.windows_task.as_str(), old.windows_task.as_str()),
        ("Inmem", "Incord Memory")
    );
    assert_eq!(
        (new.macos_label.as_str(), old.macos_label.as_str()),
        ("ai.incord.inmem", "ai.incord.memory")
    );
    assert_eq!(
        (new.linux_unit.as_str(), old.linux_unit.as_str()),
        ("inmem.service", "incord-memory.service")
    );
    for (n, o) in [
        (&new.windows_launcher, &old.windows_launcher),
        (&new.windows_hidden_launcher, &old.windows_hidden_launcher),
        (&new.windows_task_xml, &old.windows_task_xml),
        (&new.macos_plist, &old.macos_plist),
        (&new.linux_unit_file, &old.linux_unit_file),
    ] {
        assert_ne!(n, o, "the new service writes to its own file");
        assert!(!o.as_os_str().is_empty(), "the old file is named");
    }

    // Settings that name no old binary leave only the engine's own name.
    let none = EngineConfig::load(None, &machine())
        .map(|c| EngineConfig {
            old: Default::default(),
            ..c
        })
        .unwrap();
    assert_eq!(none.service_names(), vec!["inmem"]);
    assert_eq!(none.old_file_name(), "");
}

/// EVERY DOWNLOAD COMES FROM THE ONE FILE (the owner, 2026-11-05): a model's
/// address is the file's one base and its archive's name, each with a whole hash
/// and real sizes, and the engine is handed the sources as the file lists them.
#[test]
fn the_shipped_file_holds_every_download_and_source() {
    let cfg = EngineConfig::load(None, &machine()).unwrap();
    let setup = &cfg.setup_sources;
    let base = setup["model_base_url"].as_str().unwrap();
    assert!(
        base.starts_with("https://") && base.ends_with('/'),
        "{base}"
    );
    assert!(
        cfg.models
            .iter()
            .all(|m| m.url.starts_with(base) && !m.url.contains('{')),
        "one base, resolved"
    );
    assert_eq!(
        cfg.setup_file,
        PathBuf::from(sep("/home/ada/.incord/setup-sources.json"))
    );

    let packs = setup["model_packs"].as_array().unwrap();
    let ids: Vec<&str> = packs.iter().map(|p| p["id"].as_str().unwrap()).collect();
    for id in ["speech", "voice"] {
        assert!(ids.contains(&id), "{id} in {ids:?}");
    }
    for p in packs {
        let id = p["id"].as_str().unwrap();
        let sha = p["sha256"].as_str().unwrap();
        assert!(
            sha.len() == 64
                && sha
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()),
            "{id}"
        );
        assert!(p["archive"].as_str().unwrap().ends_with(".tar.gz"), "{id}");
        let (packed, unpacked) = (
            p["archive_bytes"].as_u64().unwrap(),
            p["unpacked_bytes"].as_u64().unwrap(),
        );
        assert!(packed > 1_000_000 && unpacked >= packed, "{id}");
        assert!(!p["files"].as_array().unwrap().is_empty(), "{id}");
    }

    // Only q4 ships (the owner, 2026-11-10: "make only q4 model install on download, no q8 model
    // from embedder, reranker or llm will be downloaded"): one pack each, and it is the q4 one.
    for id in ["search", "language"] {
        let of: Vec<&Value> = packs.iter().filter(|p| p["id"] == id).collect();
        assert_eq!(of.len(), 1, "{id}: one pack, {of:?}");
        assert!(of[0]["archive"].as_str().unwrap().contains("-q4-"), "{id}");
    }
    assert!(
        packs
            .iter()
            .all(|p| !p["archive"].as_str().unwrap().contains("-q8-")),
        "no q8 pack"
    );
    // The engine reads each pack whole and refuses a key it does not know (`models::Pack`):
    // the old `precision` key is gone from every pack.
    assert!(
        packs.iter().all(|p| p.get("precision").is_none()),
        "no precision key"
    );

    let sources = setup["mcp_sources"].as_array().unwrap();
    assert!(sources
        .iter()
        .all(|s| s["url"].as_str().unwrap().starts_with("https://")));
    let retired = setup["retired_mcp_sources"].as_array().unwrap();
    for r in retired {
        assert!(
            sources.iter().all(|s| s["url"] != r["old"]),
            "a default is never a retired address: {r}"
        );
    }

    // The sub-agent defaults reach the engine as the file has them (the owner, 2026-11-07).
    let defaults = &setup["subagent_defaults"];
    assert_eq!(defaults, &cfg.watchman["subagent_defaults"]);
    for choice in [
        &defaults["claude"],
        &defaults["codex"],
        &defaults["read_only"]["claude"],
        &defaults["read_only"]["codex"],
    ] {
        assert!(
            !choice["model"].as_str().unwrap_or("").is_empty(),
            "{choice}"
        );
        assert!(
            !choice["effort"].as_str().unwrap_or("").is_empty(),
            "{choice}"
        );
    }
}

/// THE TITLE JOB'S MODEL REACHES THE ENGINE (the owner, 2026-11-10): the engine's own title job reads
/// the same `title_model_default` as Watchman's, as a top-level key of the setup file, unchanged. Every
/// model in it and in `subagent_defaults` is a plain STRING (a family alias, `newest:<family>` or a pinned
/// id): the engine reads them as `{ model: String, effort: String }` and refuses a whole settings file that
/// holds an object there, so no model downloads and no MCP sources would follow.
#[test]
fn the_title_models_reach_the_engine_unchanged_and_every_model_is_a_plain_string() {
    let cfg = EngineConfig::load(None, &machine()).unwrap();
    let title = &cfg.setup_sources["title_model_default"];
    assert_eq!(title, &cfg.watchman["title_model_default"]);
    assert!(!title["model"].as_str().unwrap_or("").is_empty(), "{title}");
    let fallback = title["fallback"].as_object().expect("the fallback map");
    for agent in ["claude", "codex", "antigravity"] {
        assert!(
            fallback[agent].as_str().is_some_and(|m| !m.is_empty()),
            "{agent}: {}",
            fallback[agent]
        );
    }
    let defaults = &cfg.setup_sources["subagent_defaults"];
    for choice in [
        &defaults["claude"],
        &defaults["codex"],
        &defaults["read_only"]["claude"],
        &defaults["read_only"]["codex"],
    ] {
        assert!(choice["model"].is_string(), "{choice}");
        assert!(choice["effort"].is_string(), "{choice}");
    }
    // The short-text tier (`subagent_defaults.text`, the owner, 2026-11-10: low effort) is laid out like
    // `read_only` and has plain strings too, so the engine may read it as the same shape.
    assert_eq!(defaults["text"]["codex"]["model"], "newest:luna");
    assert_eq!(defaults["text"]["codex"]["effort"], "low");
    assert_eq!(defaults["read_only"]["codex"]["effort"], "high");
}

/// THE DEFAULT PLUGINS REACH THE ENGINE (the owner, 2026-11-13): the plugins every machine gets, installed
/// and on at each engine setup, are the file's `watchman.default_plugins`, passed as a top-level key of the
/// setup file unchanged. Every one is `name@marketplace` of a marketplace the file says where to fetch.
#[test]
fn the_default_plugins_reach_the_engine_unchanged_and_each_names_its_marketplace() {
    let cfg = EngineConfig::load(None, &machine()).unwrap();
    let plugins = &cfg.setup_sources["default_plugins"];
    assert_eq!(plugins, &cfg.watchman["default_plugins"]);
    let marketplaces = plugins["marketplaces"]
        .as_object()
        .expect("where each marketplace comes from");
    let listed = plugins["plugins"].as_array().expect("the list");
    assert!(!listed.is_empty());
    for id in listed {
        let id = id.as_str().expect("a plain string");
        let (name, market) = id
            .split_once('@')
            .unwrap_or_else(|| panic!("{id} is not name@marketplace"));
        assert!(
            !name.is_empty() && marketplaces.contains_key(market),
            "{id}: its marketplace is not in the file"
        );
    }
    let mut sorted: Vec<&str> = listed.iter().filter_map(|v| v.as_str()).collect();
    sorted.sort_unstable();
    sorted.dedup();
    assert_eq!(sorted.len(), listed.len(), "no plugin is listed twice");
}

/// ACCOUNT-BOUND PLUGINS STAY OFF THE DEFAULT LIST (the owner, 2026-11-15; engine default_plugins.rs): a
/// plugin that signs in to an outside account is never installed on every machine. Superdesign's skill runs
/// its CLI's login and sends designs to its own site, so it is not a default. Fails if it comes back.
#[test]
fn an_account_bound_plugin_is_not_a_default() {
    let cfg = EngineConfig::load(None, &machine()).unwrap();
    let listed = cfg.watchman["default_plugins"]["plugins"]
        .as_array()
        .expect("the list");
    for id in listed.iter().filter_map(|v| v.as_str()) {
        let name = id.split('@').next().unwrap_or(id);
        assert_ne!(name, "superdesign", "{id} needs an outside account");
    }
}

/// WATCHMAN WHITEBOARD SHIPS WITH WATCHMAN (the owner, 2026-11-17: fork gr-whiteboard, name it Watchman
/// Whiteboard): agents explain a complex problem by drawing it on a board Watchman carries in its resources
/// (`resources/whiteboard/`), so no agent needs Claude Code's plugin system. Apache-2.0 asks that the copy keep
/// gr-whiteboard's LICENSE and NOTICE and say what changed (UPSTREAM); Watchman's NOTICE credits it. The
/// upstream plugin is not a default as well, or a machine would run two boards on the same ports.
#[test]
fn the_whiteboard_ships_with_watchman_with_its_license_and_credit() {
    let cfg = EngineConfig::load(None, &machine()).unwrap();
    let listed = cfg.watchman["default_plugins"]["plugins"]
        .as_array()
        .expect("the list");
    assert!(
        listed
            .iter()
            .filter_map(|v| v.as_str())
            .all(|id| !id.starts_with("gr-whiteboard@")),
        "no second board: {listed:?}"
    );
    assert!(include_str!("../../resources/whiteboard/LICENSE").contains("Apache License"));
    assert!(include_str!("../../resources/whiteboard/NOTICE").contains("GoodRelax"));
    assert!(
        include_str!("../../resources/whiteboard/UPSTREAM").contains("Changes made by Incord AI")
    );
    assert!(
        include_str!("../../../NOTICE").contains("https://github.com/GoodRelax/gr-whiteboard"),
        "Watchman's NOTICE credits it"
    );
}

/// THE ENGINE IS TOLD WHERE THE BOARD IS: the setup file carries `whiteboard.script` (Inmem
/// `providers::whiteboard` then gives every agent the board) when this install ships it, and nothing
/// when it does not; every other key stays as it was. The bundle puts the script where `init` looks.
#[test]
fn the_setup_file_names_the_board_script_when_the_install_ships_it() {
    let sources = serde_json::json!({ "mcp_sources": [], "speech_model": "fast" });
    let with = crate::memory_engine::with_whiteboard(
        &sources,
        Some("/Applications/Watchman.app/Contents/Resources/whiteboard/x/mcp.js"),
    );
    assert_eq!(
        with["whiteboard"]["script"],
        "/Applications/Watchman.app/Contents/Resources/whiteboard/x/mcp.js"
    );
    assert_eq!(with["speech_model"], "fast");
    assert_eq!(
        crate::memory_engine::with_whiteboard(&sources, None),
        sources,
        "no board: unchanged"
    );
    let conf: serde_json::Value =
        serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
    let resources = conf["bundle"]["resources"]
        .as_object()
        .expect("resources map");
    assert_eq!(
        resources
            .get("resources/whiteboard/skills/")
            .and_then(|v| v.as_str()),
        Some("whiteboard/skills/"),
        "{resources:?}"
    );
    assert!(std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("resources/whiteboard/skills/talk-on-board/scripts/mcp.js")
        .is_file());
}

/// A title default the owner overrides reaches the engine as the owner wrote it (laid over key by key).
#[test]
fn an_override_of_the_title_models_reaches_the_engine() {
    let dir = TestDir::new("engine-config-title");
    std::fs::write(
        dir.path().join(OVERRIDE_FILE),
        r#"{ "watchman": { "title_model_default": { "fallback": { "claude": "claude-haiku-5-5" } } } }"#,
    )
    .unwrap();
    let cfg = EngineConfig::load(Some(dir.path()), &machine()).unwrap();
    let title = &cfg.setup_sources["title_model_default"];
    assert_eq!(title["fallback"]["claude"], "claude-haiku-5-5");
    // Keys the override leaves out keep the shipped value.
    assert_eq!(
        title["fallback"]["codex"],
        cfg.watchman["title_model_default"]["fallback"]["codex"]
    );
    assert_eq!(title["harness"], "local");
}

/// INCORD'S OWN ADDRESSES ARE IN THE ONE FILE TOO (the owner, 2026-11-05): the
/// engine and the window read the same cloud, site, pairing page and trusted
/// console origins, and an override changes one without losing the others.
#[test]
fn the_shipped_file_holds_incords_own_addresses_and_an_override_changes_one() {
    let cfg = EngineConfig::load(None, &machine()).unwrap();
    let hosts = &cfg.setup_sources["hosts"];
    for key in ["cloud", "site", "pair_page"] {
        assert!(
            hosts[key]
                .as_str()
                .is_some_and(|h| h.starts_with("https://")),
            "hosts.{key}"
        );
    }
    // Inmem deserializes setup-sources.json `hosts` strictly (deny_unknown_fields):
    // any extra key here causes Inmem to reject setup-sources.json and return 503 on /v1/link/pair/start.
    let host_keys: Vec<&str> = hosts
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    for key in &host_keys {
        assert!(
            matches!(
                *key,
                "cloud" | "site" | "pair_page" | "trusted_origins" | "push_contact"
            ),
            "unknown key `{key}` in hosts breaks Inmem setup-sources.json (put Watchman-only URLs under `watchman`)"
        );
    }
    let contact = hosts["push_contact"].as_str().unwrap();
    assert!(
        contact.starts_with("mailto:") || contact.starts_with("https://"),
        "push is signed with a real contact: {contact}"
    );
    let page = hosts["pair_page"].as_str().unwrap().trim_end_matches('/');
    let trusted: Vec<&str> = hosts["trusted_origins"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| o.as_str().unwrap())
        .collect();
    assert!(
        trusted.contains(&page),
        "the pairing page's origin is trusted: {trusted:?}"
    );

    let dir = TestDir::new("hosts-override");
    std::fs::write(
        dir.path().join(OVERRIDE_FILE),
        r#"{ "hosts": { "cloud": "https://cloud.example.test" } }"#,
    )
    .unwrap();
    let over = EngineConfig::load(Some(dir.path()), &machine()).unwrap();
    assert_eq!(
        over.setup_sources["hosts"]["cloud"],
        "https://cloud.example.test"
    );
    assert_eq!(
        over.setup_sources["hosts"]["site"], hosts["site"],
        "the others stay"
    );
    assert_eq!(over.setup_sources["hosts"]["pair_page"], hosts["pair_page"]);
}

/// THE TOOLS THE ENGINE DOWNLOADS ARE ADDRESSED IN THE FILE, over https only.
#[test]
fn the_shipped_tools_are_https_addresses_with_the_files_the_engine_needs() {
    let cfg = EngineConfig::load(None, &machine()).unwrap();
    let tools = &cfg.setup_sources["tools"];
    let geo = tools["geolite"]["url"].as_str().unwrap();
    let releases = tools["inbrowse"]["releases_url"].as_str().unwrap();
    assert!(
        geo.starts_with("https://") && releases.starts_with("https://"),
        "{geo} {releases}"
    );
    let rules = tools["inbrowse"]["assets"].as_array().unwrap();
    assert!(
        !rules.is_empty()
            && rules
                .iter()
                .all(|r| r["name"].as_str().unwrap().contains("{arch}")),
        "one archive per machine"
    );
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
    for id in [
        "claude",
        "codex",
        "opencode",
        "cursor",
        "antigravity",
        "fx",
        "grok",
        "hermes",
        "incode",
        "omp",
        "pi",
    ] {
        assert!(ids.contains(&id), "{id} is listed: {ids:?}");
    }
    let mut seen = std::collections::BTreeSet::new();
    for a in agents {
        let id = a["id"].as_str().unwrap();
        assert!(seen.insert(id), "{id} listed twice");
        assert!(
            a["label"].as_str().is_some_and(|l| !l.is_empty()),
            "{id} has a label"
        );
        let home = a["home"].as_str().unwrap();
        assert!(
            !home.is_empty()
                && !home.starts_with('/')
                && !home.contains("..")
                && !home.contains(':'),
            "{id} home {home}"
        );
        let mut inside = vec![
            a["instructions"].as_str(),
            a["skills"].as_str(),
            a["mcp"]["file"].as_str(),
        ];
        inside.retain(|p| p.is_some());
        for p in inside.into_iter().flatten() {
            assert!(
                !p.is_empty() && !p.starts_with('/') && !p.contains("..") && !p.contains(':'),
                "{id} path {p}"
            );
        }
        if let Some(shape) = a["mcp"]["shape"].as_str() {
            // The shapes the engine writes (`providers/settings_agents.rs` shape_of). Copilot's, `mcp_servers_typed_http_all_tools`,
            // was in the file (3b96163d) and in the engine, but not in this list: the data is right, the list was behind.
            assert!(
                [
                    "mcp_servers_url",
                    "mcp_servers_typed_http",
                    "mcp_servers_typed_http_all_tools",
                    "yaml_mcp_servers"
                ]
                .contains(&shape),
                "{id} shape {shape}"
            );
        }
        assert!(
            a["note"].as_str().is_some_and(|n| !n.is_empty()),
            "{id} says what was verified and what was not"
        );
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
    assert!(
        said("grok").contains("curl -fsSL https://x.ai/cli/install.sh | bash")
            && said("grok").contains("`grok login`")
    );
    assert!(
        said("hermes").contains("https://hermes-agent.nousresearch.com")
            && said("hermes").contains("`hermes model`")
    );
    assert!(said("codex").starts_with(
        "Codex CLI not found. Install it from https://developers.openai.com/codex/cli"
    ));
    assert_eq!(
        said("nothing-listed"),
        "nothing-listed not found. Install it and authenticate, then retry."
    );
    // Every listed agent has a name, and nothing it shows is a placeholder.
    let cfg = EngineConfig::load(None, &machine()).unwrap();
    for (id, e) in cfg.watchman["agent_cli"].as_object().unwrap() {
        assert!(
            e["name"].as_str().is_some_and(|n| !n.is_empty()),
            "{id} has a name"
        );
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
    let (id, name, dir) = (
        p["id"].as_str().unwrap(),
        p["name"].as_str().unwrap(),
        p["resource_dir"].as_str().unwrap(),
    );

    let market: Value = serde_json::from_str(include_str!(
        "../../resources/inbrowse-marketplace/.claude-plugin/marketplace.json"
    ))
    .unwrap();
    let listed: Vec<&str> = market["plugins"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["name"].as_str().unwrap())
        .collect();
    assert!(
        listed.contains(&name),
        "the bundled marketplace lists {name}: {listed:?}"
    );
    assert_eq!(
        id,
        format!("{name}@{}", market["name"].as_str().unwrap()),
        "<plugin>@<marketplace>"
    );
    // The GitHub marketplace has the same name, so Claude Code holds one source under it at a time.
    assert_eq!(
        p["marketplace"].as_str().unwrap(),
        market["name"].as_str().unwrap(),
        "both sources share the marketplace's name"
    );
    assert!(
        p["github"].as_str().unwrap().contains('/'),
        "the repository is owner/repo"
    );

    // The bundled copy is the release the settings pin (`tools.inbrowse.bundled_tag`).
    let plugin: Value = serde_json::from_str(include_str!(
        "../../resources/inbrowse-marketplace/plugin/inbrowse/.claude-plugin/plugin.json"
    ))
    .unwrap();
    let pinned = cfg.setup_sources["tools"]["inbrowse"]["bundled_tag"]
        .as_str()
        .unwrap();
    assert_eq!(
        format!("v{}", plugin["version"].as_str().unwrap()),
        pinned,
        "the bundled plugin is the pinned release"
    );

    let conf: Value = serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
    let shipped = conf["bundle"]["resources"].as_object().unwrap();
    assert!(
        shipped
            .values()
            .any(|to| to.as_str() == Some(&format!("{dir}/"))),
        "tauri.conf.json bundles the marketplace as {dir}/"
    );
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
    assert!(
        cfg.models
            .iter()
            .all(|m| m.url.starts_with("https://mirror.example.test/")),
        "the base moves every model"
    );
    cfg.setup_file = dir.path().join("deep").join("setup-sources.json");

    crate::memory_engine::write_setup_sources(&cfg).unwrap();
    let written: Value =
        serde_json::from_str(&std::fs::read_to_string(&cfg.setup_file).unwrap()).unwrap();
    assert_eq!(written["model_base_url"], "https://mirror.example.test/");
    assert_eq!(
        written["mcp_sources"],
        serde_json::json!([]),
        "the owner's list won"
    );
    assert!(
        !cfg.setup_file.with_extension("json.part").exists(),
        "no half file stays"
    );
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
    assert_eq!(env(&cfg, "MEMORY_JOBS_INTERVAL_SECS"), "60");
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

/// Spec change (2026-11-10): the embedder and reranker and the Mini LLM ship at q4 only (the
/// owner: "remove all, we will use only q4"), so there is no precision setting. An owner's
/// override written by an older Watchman that still says `model_precision`, in any form, loads
/// as it did otherwise, and the word never reaches the engine. The speech choice stays a word.
#[test]
fn an_old_precision_in_the_override_is_passed_over_and_never_reaches_the_engine() {
    let dir = TestDir::new("engine-config-precision");
    let load = |text: &str| {
        std::fs::write(dir.path().join(OVERRIDE_FILE), text).unwrap();
        EngineConfig::load(Some(dir.path()), &machine())
    };
    assert!(
        EngineConfig::load(None, &machine())
            .unwrap()
            .setup_sources
            .get("model_precision")
            .is_none(),
        "the shipped file has none"
    );
    for old in [
        r#""q8""#,
        r#"{ "search": "q4", "language": "q8" }"#,
        "null",
        "7",
    ] {
        let cfg = load(&format!(
            r#"{{ "model_precision": {old}, "speech_model": "both" }}"#
        ))
        .unwrap_or_else(|e| panic!("{old}: {e}"));
        assert!(
            cfg.setup_sources.get("model_precision").is_none(),
            "{old}: not passed to the engine"
        );
        assert_eq!(
            cfg.setup_sources["speech_model"],
            serde_json::json!("both"),
            "{old}: the rest still loads"
        );
    }
}

/// THE AUDITOR'S AGENT AND MODEL REACH THE ENGINE (the owner, 2026-11-17: every agent equal, the strongest
/// available, never a hard-coded claude/opus). The engine reads `audit_defaults` as a top-level key of the setup
/// file (`providers::setup_sources::AuditDefaults`): `order`, the agents strongest first, and `models`, each agent's
/// model specs strongest first, every one a plain string. Fails if the block does not reach the engine as the file
/// has it, an agent is missing, or a spec is not a string.
#[test]
fn the_auditors_agent_order_and_models_reach_the_engine() {
    let cfg = EngineConfig::load(None, &machine()).unwrap();
    let audit = &cfg.setup_sources["audit_defaults"];
    assert_eq!(audit, &cfg.watchman["audit_defaults"]);
    let order: Vec<&str> = audit["order"]
        .as_array()
        .expect("an order")
        .iter()
        .filter_map(|a| a.as_str())
        .collect();
    assert_eq!(
        order,
        ["claude", "codex", "antigravity", "incode"],
        "{audit}"
    );
    for agent in ["claude", "codex", "antigravity"] {
        let specs = audit["models"][agent]
            .as_array()
            .unwrap_or_else(|| panic!("{agent}: {audit}"));
        assert!(
            !specs.is_empty()
                && specs
                    .iter()
                    .all(|s| s.as_str().is_some_and(|s| !s.is_empty())),
            "{agent}: {audit}"
        );
    }
}

/// WHAT A RUN DOES WHEN ITS AGENT CANNOT GO ON REACHES THE ENGINE (the owner, 2026-11-22: any reason an agent cannot go on falls to
/// the next model and the next agent, in the order Claude, Codex, Copilot, Antigravity, wrapping round). The engine reads
/// `agent_fallback` as a top-level key of the setup file (`providers::setup_sources::AgentFallback`): `order`, and `models`, each
/// agent's model specs in the order a limit tied to one model tries them. Fails if the block does not reach the engine as the
/// file has it, the order is not those four, or an agent has no model entry or one that is not a plain string.
#[test]
fn the_agent_fallback_order_and_model_lists_reach_the_engine() {
    let cfg = EngineConfig::load(None, &machine()).unwrap();
    let block = &cfg.setup_sources["agent_fallback"];
    assert_eq!(block, &cfg.watchman["agent_fallback"]);
    let order: Vec<&str> = block["order"]
        .as_array()
        .expect("an order")
        .iter()
        .filter_map(|a| a.as_str())
        .collect();
    // Then Incode, and the API services run through it (`@apis`, the owner, 2026-11-26: after every CLI, the APIs with a
    // key), which take their models from Incode's own settings, not from here.
    assert_eq!(
        order,
        [
            "claude",
            "codex",
            "copilot",
            "antigravity",
            "incode",
            "@apis"
        ],
        "{block}"
    );
    for agent in order
        .into_iter()
        .filter(|a| !matches!(*a, "incode" | "@apis"))
    {
        let specs = block["models"][agent]
            .as_array()
            .unwrap_or_else(|| panic!("{agent}: {block}"));
        assert!(
            !specs.is_empty()
                && specs
                    .iter()
                    .all(|s| s.as_str().is_some_and(|s| !s.is_empty())),
            "{agent}: {block}"
        );
    }
}

/// THE ORCHESTRATOR'S MODEL TABLE REACHES THE ENGINE WHOLE (the owner, 2026-11-23: every task to the cheapest model that can do
/// it, from free public sources only). The engine reads `model_ratings` and `model_prices` as top-level keys of the setup file
/// (`orchestration::model_table::Seed`). Fails if either block does not reach it as the file has it; the bars are not the
/// owner's 25 / 50 / 58; a public source (the benchmark, the price list) has no https address in `services`, or a key is
/// asked for (none is used); a seeded model has no agent, spec, model or slug; a rated model has no measured effort,
/// source or date, or no price in `model_prices` (the table takes the seed's prices from there, never from its rows); or a
/// family of a tiered fallback list (`agent_fallback.models`) is not seeded, so the planner could not rate it.
#[test]
fn the_orchestrators_model_table_reaches_the_engine_whole() {
    let cfg = EngineConfig::load(None, &machine()).unwrap();
    let ratings = &cfg.setup_sources["model_ratings"];
    let prices = &cfg.setup_sources["model_prices"];
    assert_eq!(ratings, &cfg.watchman["model_ratings"]);
    assert_eq!(prices, &cfg.watchman["model_prices"]);
    let bar = |k: &str| {
        ratings["bars"][k]
            .as_f64()
            .unwrap_or_else(|| panic!("bars.{k}"))
    };
    assert_eq!(
        (bar("simple"), bar("standard"), bar("hard")),
        (25.0, 50.0, 58.0),
        "the owner's bars"
    );
    for source in ["benchmark", "prices"] {
        let service = ratings[source]["service"]
            .as_str()
            .unwrap_or_else(|| panic!("{source}.service"));
        assert!(
            cfg.setup_sources["services"][service]
                .as_str()
                .is_some_and(|a| a.starts_with("https://")),
            "services.{service}"
        );
        assert!(
            ratings[source].get("key").is_none(),
            "{source}: free public sources only, no key"
        );
    }
    assert!(ratings
        .get("refresh_days")
        .and_then(|d| d.as_u64())
        .is_some_and(|d| d > 0));
    let rows = ratings["models"].as_array().expect("models");
    for row in rows {
        for k in ["agent", "spec", "model", "slug"] {
            assert!(row[k].as_str().is_some_and(|v| !v.is_empty()), "{k}: {row}");
        }
        let tier = row["tier"].as_str().unwrap_or("");
        assert!(["", "strong", "middle", "small"].contains(&tier), "{row}");
        let Some(efforts) = row["efforts"].as_object() else {
            continue;
        }; // unrated: no public source lists it yet
        assert!(
            !efforts.is_empty() && efforts.values().all(|i| i.as_f64().is_some()),
            "{row}"
        );
        for k in ["source", "date"] {
            assert!(row[k].as_str().is_some_and(|v| !v.is_empty()), "{k}: {row}");
        }
        let (agent, model) = (
            row["agent"].as_str().unwrap(),
            row["model"].as_str().unwrap(),
        );
        assert!(
            prices[agent]["models"][model]
                .as_array()
                .is_some_and(|p| !p.is_empty()),
            "no price for {agent} {model}"
        );
        assert!(
            prices[agent]["source"]
                .as_str()
                .is_some_and(|s| s.starts_with("https://"))
                && prices[agent]["read"].as_str().is_some(),
            "{agent}"
        );
    }
    for (agent, specs) in cfg.watchman["agent_fallback"]["models"]
        .as_object()
        .unwrap()
    {
        for spec in specs.as_array().unwrap().iter().filter_map(|s| s.as_str()) {
            // A family spec is seeded; a plain one (an agent's own automatic choice) is unrated by design.
            let family = spec.starts_with("newest:")
                || spec.starts_with("top:")
                || cfg.watchman["model_aliases"][agent]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|x| x == spec));
            if family {
                assert!(
                    rows.iter()
                        .any(|r| r["agent"] == *agent && r["spec"] == spec),
                    "{agent} {spec} is not seeded"
                );
            }
        }
    }
}

/// COPILOT'S OWN NAMED MODELS FIRST, ITS AUTO ONLY AS THE LAST RESORT (the owner, 2026-11-23): its fallback list and every
/// orchestrator role name Copilot's own families (`newest:<family>`, resolved against the account's live list), the stronger
/// first, with Auto last in the list and as each role's fallback. Fails if Auto is the first choice again, or a role has no
/// fallback for a free account (which refuses a named model).
#[test]
fn copilots_named_models_come_first_and_auto_last() {
    let cfg = EngineConfig::load(None, &machine()).unwrap();
    let list: Vec<&str> = cfg.watchman["agent_fallback"]["models"]["copilot"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|s| s.as_str())
        .collect();
    assert_eq!(list.len(), 3, "{list:?}");
    assert!(
        list[0].starts_with("newest:")
            && list[1].starts_with("newest:")
            && list[1].starts_with(list[0]),
        "the stronger family, then its lighter one: {list:?}"
    );
    assert_eq!(list[2], "auto", "Auto last: {list:?}");
    for role in ["planner", "builder", "reader"] {
        let row = &cfg.watchman["orchestrator_roles"]["copilot"][role];
        assert!(
            row["model"]
                .as_str()
                .is_some_and(|m| m.starts_with("newest:")),
            "{role}: {row}"
        );
        assert_eq!(row["fallback"], "auto", "{role}: {row}");
    }
    assert_eq!(
        cfg.watchman["orchestrator_roles"]["copilot"]["planner"]["model"], list[0],
        "the stronger plans"
    );
}

/// THE GITHUB APP'S PUBLIC IDS REACH THE ENGINE (the owner, 2026-11-18: a user who downloads the app only clicks
/// Connect GitHub). The engine reads `github` as a top-level key of the setup file
/// (`providers::setup_sources::GithubDefaults`): the app's client id and slug, as the file has them. Fails if the
/// block does not reach the engine, either value is empty, the id looks like anything but a client id, or the
/// block holds anything beyond the two public ids (a key or a secret never belongs in this file).
#[test]
fn the_github_apps_public_ids_reach_the_engine() {
    let cfg = EngineConfig::load(None, &machine()).unwrap();
    let github = &cfg.setup_sources["github"];
    assert_eq!(github, &cfg.watchman["github"]);
    let id = github["client_id"].as_str().unwrap_or("");
    assert!(
        id.starts_with("Iv") && id.len() < 40 && !id.contains(char::is_whitespace),
        "a client id: {github}"
    );
    assert!(
        github["app_slug"].as_str().is_some_and(|s| !s.is_empty()),
        "{github}"
    );
    let keys: Vec<&String> = github
        .as_object()
        .unwrap()
        .keys()
        .filter(|k| !k.starts_with('$'))
        .collect();
    assert_eq!(
        keys.len(),
        2,
        "only the two public ids, no secret: {keys:?}"
    );
}

/// The owner's own client id in the app config folder's file wins over the shipped one, and the slug stays.
#[test]
fn an_owners_github_client_id_wins_over_the_shipped_one() {
    let dir = TestDir::new("engine-config-github");
    std::fs::write(
        dir.path().join(OVERRIDE_FILE),
        r#"{ "watchman": { "github": { "client_id": "Iv-mine" } } }"#,
    )
    .unwrap();
    let cfg = EngineConfig::load(Some(dir.path()), &machine()).unwrap();
    assert_eq!(cfg.setup_sources["github"]["client_id"], "Iv-mine");
    assert_eq!(
        cfg.setup_sources["github"]["app_slug"],
        EngineConfig::load(None, &machine()).unwrap().setup_sources["github"]["app_slug"]
    );
}

/// THE PUBLIC SERVICES REACH THE ENGINE (the owner, 2026-11-05: no address written into the engine's code). The
/// engine reads `services` as a top-level key of the setup file (`providers::setup_sources::service`): a base
/// address per service id, with no closing slash. Fails if the block does not reach the engine as the file has it,
/// an id the engine's research and GitHub client read is missing, or an address is not https.
#[test]
fn the_public_services_reach_the_engine() {
    let cfg = EngineConfig::load(None, &machine()).unwrap();
    let services = cfg.setup_sources["services"].as_object().expect("services");
    for id in [
        "github_api",
        "github",
        "huggingface",
        "semantic_scholar_api",
        "semantic_scholar",
        "openalex",
        "arxiv",
        "crates_io",
        "npm_registry",
        "npm",
        "pypi",
        "perplexity",
        "exa",
        "google_search",
        "brave_search",
        "tavily",
        "serpapi",
        "jina_search",
        "reddit",
        "youtube",
        "hacker_news_search",
        "hacker_news",
        "polymarket_api",
        "polymarket",
        "duckduckgo",
        "bing",
        "mail_tm",
    ] {
        let address = services
            .get(id)
            .and_then(|a| a.as_str())
            .unwrap_or_else(|| panic!("services.{id}"));
        assert!(
            address.starts_with("https://") && !address.ends_with('/'),
            "services.{id}: {address}"
        );
    }
}

/// EVERY COMPANY'S FOUR MODEL TIERS REACH THE ENGINE (the owner, 2026-11-27 / 2026-11-28: on an API route in Incode,
/// auditor runs strong, proxy runs coder, titles run background — never all Opus 5.5). Without `model_tiers` in
/// `setup_sources`, `providers::incode::models::tier_model` read `Null` and fell back to the active session's model for
/// every job.
#[test]
fn the_model_tiers_reach_the_engine() {
    let cfg = EngineConfig::load(None, &machine()).unwrap();
    let tiers = &cfg.setup_sources["model_tiers"];
    assert_eq!(tiers, &cfg.watchman["model_tiers"]);
    assert_eq!(tiers["services"]["anthropic"], "anthropic");
    assert_eq!(tiers["companies"]["anthropic"]["auditor"], "newest:opus");
    assert_eq!(tiers["companies"]["anthropic"]["coder"], "newest:sonnet");
    assert_eq!(
        tiers["companies"]["anthropic"]["background"],
        "newest:haiku"
    );
}
