// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! WATCHMAN WHITEBOARD ON THE CHAT PAGE (the owner, 2026-11-17: the board must work on the Chat page too).
//!
//! A Chat page reply runs Claude isolated (`--strict-mcp-config`, `claudeText.ts`): it has none of the servers
//! the engine wrote into Claude's own config, so not the board either. This gives it the board alone, as
//! every other agent has it: the engine's own `whiteboard` entry (Inmem `providers::whiteboard`, written with
//! `claude mcp add-json` into `.claude.json`: `<node> <script>` with `GRWB_DATA_DIR`), taken only when it runs
//! THIS install's board script ([`super::WHITEBOARD_SCRIPT`]), so nothing else in that file can ride in.
//! None when Watchman ships no board, the engine has not wired it yet, or Node was not found (the engine
//! then wrote no entry): the Chat page then has no board, as before.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

/// The board's server name in every agent (Inmem `providers::whiteboard::NAME`); its tools are `mcp__whiteboard__*`.
pub const BOARD_SERVER: &str = "whiteboard";

/// The board's stdio server as Claude's `--mcp-config` takes it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BoardServer {
    #[serde(rename = "type")]
    kind: &'static str,
    command: String,
    args: Vec<String>,
    env: BTreeMap<String, String>,
}

/// The engine's board entry in Claude's config `config`, when it runs `script` (this install's board) by an
/// absolute program path; its environment as plain text only.
pub(crate) fn board_server_from(config: &Value, script: &str) -> Option<BoardServer> {
    board_entry(config.get("mcpServers")?.get(BOARD_SERVER)?, script)
}

/// One agent's board entry (`{type?, command, args, env?}`: Claude's and agy's, and Codex's `transport`), when it
/// runs `script` by an absolute program path.
fn board_entry(entry: &Value, script: &str) -> Option<BoardServer> {
    if entry.get("type").is_some_and(|t| t != "stdio") {
        return None;
    }
    let command = entry.get("command")?.as_str()?.trim();
    if command.is_empty() || !std::path::Path::new(command).is_absolute() {
        return None;
    }
    let args: Vec<String> = entry
        .get("args")?
        .as_array()?
        .iter()
        .map(|a| a.as_str().map(String::from))
        .collect::<Option<_>>()?;
    if script.is_empty() || args != [script.to_string()] {
        return None;
    }
    let mut env = BTreeMap::new();
    if let Some(vars) = entry.get("env").and_then(Value::as_object) {
        for (key, value) in vars {
            env.insert(key.clone(), value.as_str()?.to_string());
        }
    }
    Some(BoardServer {
        kind: "stdio",
        command: command.to_string(),
        args,
        env,
    })
}

/// Claude Code's user config: `CLAUDE_CONFIG_DIR/.claude.json`, else `~/.claude.json` (account_identity.rs).
fn claude_config_file() -> Option<PathBuf> {
    match std::env::var_os("CLAUDE_CONFIG_DIR").filter(|d| !d.is_empty()) {
        Some(dir) => Some(PathBuf::from(dir).join(".claude.json")),
        None => crate::dirs_home().map(|home| PathBuf::from(home).join(".claude.json")),
    }
}

/// The board for a Chat page Claude reply (`claudeText.ts` chatBoardServer), or None (see the module).
#[tauri::command]
pub fn chat_whiteboard_server() -> Option<BoardServer> {
    let script = super::WHITEBOARD_SCRIPT.get()?;
    let text = std::fs::read_to_string(claude_config_file()?).ok()?;
    board_server_from(&serde_json::from_str(&text).ok()?, script)
}

/// What a Chat page Codex reply keeps of Codex's own setup (`harness.rs` chat_codex_servers): the servers switched
/// on, by name, and whether `whiteboard` is this install's board. `codexChat.ts` switches the others off.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexChatServers {
    servers: Vec<String>,
    board: bool,
}

/// Names of `[mcp_servers.<name>]` tables explicitly defined in Codex's `config.toml`.
///
/// Codex 0.167+ bundled plugins (e.g. `computer-use@openai-bundled`) inject runtime-only
/// MCP servers such as `cua_repl` into `codex mcp list --json` even though they have NO
/// `[mcp_servers.<name>]` table in `config.toml`. Passing `-c mcp_servers.cua_repl.enabled=false`
/// creates a transportless table and crashes Codex immediately (`Error: invalid transport in mcp_servers.cua_repl`).
/// Filtering `codex mcp list --json` against the actual `[mcp_servers.<name>]` keys in `config.toml`
/// prevents Watchman from ever emitting broken `-c` overrides for plugin-injected servers.
pub(crate) fn codex_configured_mcp_names_from_toml(toml_text: &str) -> HashSet<String> {
    let mut names = HashSet::new();
    for raw_line in toml_text.lines() {
        let line = raw_line.trim();
        if !line.starts_with('[') || line.starts_with("[[") {
            continue;
        }
        let Some(end) = line.find(']') else {
            continue;
        };
        let header = line[1..end].trim();
        let Some(rest) = header.strip_prefix("mcp_servers.") else {
            continue;
        };
        // Take the first segment after `mcp_servers.` (handles `[mcp_servers.foo]` and `[mcp_servers.foo.env]`,
        // plus quoted keys like `[mcp_servers."foo-bar"]`).
        let first = if let Some(quoted) = rest.strip_prefix('"') {
            quoted.split('"').next().unwrap_or("")
        } else if let Some(quoted) = rest.strip_prefix('\'') {
            quoted.split('\'').next().unwrap_or("")
        } else {
            rest.split('.').next().unwrap_or("")
        }
        .trim();
        if !first.is_empty() {
            names.insert(first.to_string());
        }
    }
    names
}

pub(crate) fn codex_configured_mcp_names(codex_home: &Path) -> Option<HashSet<String>> {
    let path = codex_home.join("config.toml");
    let text = std::fs::read_to_string(path).ok()?;
    Some(codex_configured_mcp_names_from_toml(&text))
}

/// [`CodexChatServers`] from `codex mcp list --json`, filtered to servers defined in `codex_home/config.toml`
/// so plugin-injected servers (e.g. `cua_repl`) are never disabled via invalid `-c mcp_servers.<name>.enabled=false`.
pub(crate) fn codex_chat_servers_for_home(list: &Value, codex_home: Option<&Path>) -> CodexChatServers {
    let configured = codex_home.and_then(codex_configured_mcp_names);
    codex_chat_servers_with_config(
        list,
        super::WHITEBOARD_SCRIPT
            .get()
            .map(String::as_str)
            .unwrap_or(""),
        configured.as_ref(),
    )
}

#[cfg(test)]
fn codex_chat_servers_with(list: &Value, script: &str) -> CodexChatServers {
    codex_chat_servers_with_config(list, script, None)
}

fn codex_chat_servers_with_config(
    list: &Value,
    script: &str,
    configured: Option<&HashSet<String>>,
) -> CodexChatServers {
    let entries = list.as_array().map(Vec::as_slice).unwrap_or(&[]);
    let on = |e: &&Value| e.get("enabled").and_then(Value::as_bool).unwrap_or(true);
    let servers = entries
        .iter()
        .filter(on)
        .filter_map(|e| e.get("name").and_then(Value::as_str))
        .filter(|name| match configured {
            Some(set) => set.contains(*name),
            None => true,
        })
        .map(String::from)
        .collect();
    let board = entries
        .iter()
        .filter(on)
        .find(|e| e.get("name").and_then(Value::as_str) == Some(BOARD_SERVER))
        .and_then(|e| e.get("transport"))
        .and_then(|t| board_entry(t, script))
        .is_some();
    CodexChatServers { servers, board }
}

/// The most servers a Chat page agent is given besides the board (memory and the news sources).
const MAX_CHAT_SERVERS: usize = 32;

/// The servers a Chat page agy reply has, as agy's `mcp_config.json`: each of `http` (name → address: the engine's
/// memory and the enabled news sources, from `chatServers.ts`) and the board from agy's own config `real` when it is
/// this install's, with `data_dir` (Watchman's app data, where `runtime.json` is) as WATCHMAN_DATA_DIR: the chat's
/// agy runs with its own home, and the board would look for Watchman under it (macOS). Err for a name or address
/// that is not plain. The bool: the board is in.
pub(crate) fn agy_chat_config(
    real: &Value,
    script: &str,
    http: &BTreeMap<String, String>,
    data_dir: &str,
) -> Result<(Value, bool), String> {
    if http.len() > MAX_CHAT_SERVERS {
        return Err("too many servers for a chat".into());
    }
    let mut servers = serde_json::Map::new();
    for (name, url) in http {
        let plain_name = !name.is_empty()
            && name.len() <= 64
            && name != BOARD_SERVER
            && name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
        if !plain_name {
            return Err(format!("{name:?} is not a server name"));
        }
        let parsed = tauri::Url::parse(url).map_err(|e| format!("{name}: {e}"))?;
        let plain_url = matches!(parsed.scheme(), "http" | "https")
            && parsed.username().is_empty()
            && parsed.password().is_none();
        if !plain_url {
            return Err(format!("{name}: only an http(s) address without a login"));
        }
        servers.insert(name.clone(), serde_json::json!({ "serverUrl": url }));
    }
    // ZERO INTERNAL MCP FOR CHAT PAGE AGENTS:
    // Watchman Whiteboard runs over `inmem`'s pooled HTTP `incord_call` API (`whiteboardApi.ts`),
    // so agy's Chat page config mounts ONLY user-enabled external HTTP MCP sources (never stdio whiteboard).
    let _ = (real, script, data_dir);
    Ok((serde_json::json!({ "mcpServers": servers }), false))
}

/// The home a Chat page agy reply runs in (`harness.rs` harness_spawn, `chatHome`): its
/// `.gemini/config/mcp_config.json` holds the chat's servers alone. agy signs in without its home (tried with
/// agy 1.5.10 on Windows: `agy models` answers from an empty one).
pub(crate) fn agy_chat_home(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("chat-agents")
        .join("agy"))
}

/// Per-account Chat page home for a named Antigravity account: keeps the chat's
/// isolated `.gemini/config/mcp_config.json` while wiring `.gemini/antigravity-cli`
/// to that account's isolated CLI folder so its OAuth token and settings are used.
pub(crate) fn agy_account_chat_home(
    app: &tauri::AppHandle,
    account_id: &str,
) -> Result<PathBuf, String> {
    use tauri::Manager;
    crate::harness::validate_provider_account("antigravity", account_id)?;
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("chat-agents")
        .join("agy-accounts")
        .join(account_id))
}

/// Prepare `<acct_chat_home>` for a named Antigravity account's Chat page reply.
pub(crate) fn prepare_agy_account_chat_home(
    app: &tauri::AppHandle,
    account_id: &str,
    profile_dir: &Path,
) -> Result<PathBuf, String> {
    let base = agy_chat_home(app)?;
    let acct_home = agy_account_chat_home(app, account_id)?;
    prepare_agy_account_chat_home_in(&base, &acct_home, profile_dir)?;
    Ok(acct_home)
}

fn prepare_agy_account_chat_home_in(
    base_chat_home: &Path,
    acct_chat_home: &Path,
    profile_dir: &Path,
) -> Result<(), String> {
    let acct_config_dir = acct_chat_home.join(".gemini").join("config");
    std::fs::create_dir_all(&acct_config_dir)
        .map_err(|e| format!("{}: {e}", acct_config_dir.display()))?;

    // Mirror the latest chat-scoped MCP config into this account's chat home.
    let base_mcp = base_chat_home
        .join(".gemini")
        .join("config")
        .join("mcp_config.json");
    let acct_mcp = acct_config_dir.join("mcp_config.json");
    if base_mcp.is_file() {
        let tmp = acct_config_dir.join(format!("mcp_config.json.tmp-{}", std::process::id()));
        std::fs::copy(&base_mcp, &tmp).map_err(|e| format!("{}: {e}", tmp.display()))?;
        std::fs::rename(&tmp, &acct_mcp).map_err(|e| format!("{}: {e}", acct_mcp.display()))?;
    }

    // Point `.gemini/antigravity-cli` at the account profile's isolated CLI dir so
    // agy reads (and refreshes) that account's token and MCP allow-list directly.
    let profile_cli = profile_dir.join(".gemini").join("antigravity-cli");
    let acct_cli = acct_chat_home.join(".gemini").join("antigravity-cli");
    if profile_cli.is_dir()
        && !crate::harness::account_id::path_exists_no_follow(&acct_cli)
        && crate::harness::account_id::link_shared_dir(&acct_cli, &profile_cli).is_err()
    {
        // Fallback: copy token + settings into a real dir if linking is unavailable.
        std::fs::create_dir_all(&acct_cli).map_err(|e| format!("{}: {e}", acct_cli.display()))?;
        for name in ["antigravity-oauth-token", "settings.json"] {
            let src = profile_cli.join(name);
            if src.is_file() {
                let _ = std::fs::copy(&src, acct_cli.join(name));
            }
        }
    }
    Ok(())
}

/// Writes the Chat page agy home's MCP config ([`agy_chat_config`]) whole; answers whether the board is in.
#[tauri::command]
pub fn chat_agy_home(
    app: tauri::AppHandle,
    http: BTreeMap<String, String>,
) -> Result<bool, String> {
    use tauri::Manager;
    let real = crate::dirs_home()
        .map(|home| {
            PathBuf::from(home)
                .join(".gemini")
                .join("config")
                .join("mcp_config.json")
        })
        .and_then(|file| std::fs::read_to_string(file).ok())
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .unwrap_or(Value::Null);
    let script = super::WHITEBOARD_SCRIPT
        .get()
        .map(String::as_str)
        .unwrap_or("");
    let data_dir = app
        .path()
        .app_data_dir()
        .map(|d| d.to_string_lossy().into_owned())
        .unwrap_or_default();
    let (config, board) = agy_chat_config(&real, script, &http, &data_dir)?;
    let dir = agy_chat_home(&app)?.join(".gemini").join("config");
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let text = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
    let file = dir.join("mcp_config.json");
    let tmp = dir.join("mcp_config.json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("{}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, &file).map_err(|e| format!("{}: {e}", file.display()))?;
    Ok(board)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn abs(p: &str) -> String {
        if cfg!(windows) {
            format!("C:\\{}", p.replace('/', "\\"))
        } else {
            format!("/{p}")
        }
    }

    /// THE OWNER, 2026-11-17: the board on the Chat page. FAILS if the engine's board entry is not passed on
    /// whole (program, script, data folder) or comes out in a shape Claude's --mcp-config does not take.
    #[test]
    fn the_chat_gets_the_engines_board_entry_as_a_stdio_server() {
        let (node, script, data) = (
            abs("tools/node"),
            abs("Watchman/whiteboard/mcp.js"),
            abs("home/.incord/whiteboard"),
        );
        let config = json!({"mcpServers": {
            "memory": {"type": "http", "url": "http://127.0.0.1:9180/v1/memory/mcp"},
            "whiteboard": {"type": "stdio", "command": node, "args": [script], "env": {"GRWB_DATA_DIR": data}},
        }});
        let server = board_server_from(&config, &script).expect("the board");
        let as_json = serde_json::to_value(&server).unwrap();
        assert_eq!(
            as_json,
            json!({"type": "stdio", "command": node, "args": [script], "env": {"GRWB_DATA_DIR": data}})
        );
        // No `type` (an older writer): a program is stdio.
        let untyped = json!({"mcpServers": {"whiteboard": {"command": node, "args": [script]}}});
        assert!(board_server_from(&untyped, &script).is_some());
    }

    /// FAILS if anything but this install's board, run by an absolute program, gets into the isolated chat:
    /// another script, extra arguments, a bare or relative program, an http entry, odd env values, no entry.
    #[test]
    fn only_this_installs_board_script_is_taken() {
        let (node, script) = (abs("tools/node"), abs("Watchman/whiteboard/mcp.js"));
        let entry = |e: Value| json!({"mcpServers": {"whiteboard": e}});
        for (why, config) in [
            (
                "another script",
                entry(json!({"command": node, "args": [abs("evil/mcp.js")]})),
            ),
            (
                "extra arguments",
                entry(json!({"command": node, "args": [script, "--eval"]})),
            ),
            ("no arguments", entry(json!({"command": node, "args": []}))),
            (
                "bare program",
                entry(json!({"command": "node", "args": [script]})),
            ),
            (
                "relative program",
                entry(json!({"command": "bin/node", "args": [script]})),
            ),
            (
                "http",
                entry(json!({"type": "http", "url": "http://127.0.0.1:1/"})),
            ),
            (
                "env not text",
                entry(json!({"command": node, "args": [script], "env": {"X": 1}})),
            ),
            (
                "no entry",
                json!({"mcpServers": {"memory": {"type": "http", "url": "http://x/"}}}),
            ),
            ("no servers", json!({})),
        ] {
            assert_eq!(board_server_from(&config, &script), None, "{why} was taken");
        }
        let fine = entry(json!({"command": node, "args": [script]}));
        assert_eq!(
            board_server_from(&fine, ""),
            None,
            "no board in this install"
        );
    }

    /// THE OWNER, 2026-11-17: every Chat page agent gets the same set. FAILS if Codex's servers switched on are
    /// not all named (each one not in the set must be switched off), or its board is taken when it is not this
    /// install's (or is switched off).
    #[test]
    fn codex_names_every_server_it_has_on_and_whether_its_board_is_ours() {
        let (node, script) = (abs("tools/node"), abs("Watchman/whiteboard/mcp.js"));
        let list = json!([
            {"name": "memory", "enabled": true, "transport": {"type": "streamable_http", "url": "http://127.0.0.1:9180/v1/memory/mcp"}},
            {"name": "github", "enabled": true, "transport": {"type": "stdio", "command": "gh", "args": []}},
            {"name": "old", "enabled": false, "transport": {"type": "streamable_http", "url": "http://x/"}},
            {"name": "whiteboard", "enabled": true, "transport": {"type": "stdio", "command": node, "args": [script], "env": {"GRWB_DATA_DIR": "d"}}},
        ]);
        let found = serde_json::to_value(codex_chat_servers_with(&list, &script)).unwrap();
        assert_eq!(
            found,
            json!({"servers": ["memory", "github", "whiteboard"], "board": true})
        );
        let other =
            serde_json::to_value(codex_chat_servers_with(&list, &abs("elsewhere/mcp.js"))).unwrap();
        assert_eq!(other["board"], false, "another install's board");
        let off = json!([{"name": "whiteboard", "enabled": false, "transport": {"type": "stdio", "command": node, "args": [script]}}]);
        assert_eq!(
            serde_json::to_value(codex_chat_servers_with(&off, &script)).unwrap(),
            json!({"servers": [], "board": false})
        );
        assert_eq!(
            serde_json::to_value(codex_chat_servers_with(&json!(null), &script)).unwrap(),
            json!({"servers": [], "board": false})
        );
    }

    #[test]
    fn codex_skips_plugin_injected_servers_missing_from_config_toml() {
        let toml = r#"
model = "gpt-6.1-sol"

[mcp_servers.node_repl]
command = "/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node_repl"

[mcp_servers.node_repl.env]
CODEX_HOME = "/Users/ravikash/.codex"

[mcp_servers."trendkia"]
url = "https://trendkia.com/mcp"
"#;
        let configured = codex_configured_mcp_names_from_toml(toml);
        assert!(configured.contains("node_repl"));
        assert!(configured.contains("trendkia"));
        assert!(!configured.contains("cua_repl"));

        let list = json!([
            {"name": "node_repl", "enabled": true, "transport": {"type": "stdio", "command": "/bin/node_repl", "args": []}},
            {"name": "cua_repl", "enabled": true, "transport": {"type": "stdio", "command": "/bin/cua_repl", "args": []}},
            {"name": "trendkia", "enabled": true, "transport": {"type": "streamable_http", "url": "https://trendkia.com/mcp"}},
        ]);
        let found = serde_json::to_value(codex_chat_servers_with_config(
            &list,
            "",
            Some(&configured),
        ))
        .unwrap();
        assert_eq!(
            found,
            json!({"servers": ["node_repl", "trendkia"], "board": false})
        );
    }

    /// FAILS if the Chat page agy's own config holds anything but the given addresses and this install's board,
    /// the board loses its data folder or the way back to Watchman (its home is not the owner's), or a name or
    /// address that is not plain gets in.
    #[test]
    fn agy_chat_config_holds_exactly_the_chat_set() {
        let (node, script, data) = (
            abs("tools/node"),
            abs("Watchman/whiteboard/mcp.js"),
            abs("home/.incord/whiteboard"),
        );
        let real = json!({"mcpServers": {
            "memory": {"serverUrl": "http://127.0.0.1:9180/v1/memory/mcp"},
            "github": {"command": "gh", "args": []},
            "whiteboard": {"command": node, "args": [script], "env": {"GRWB_DATA_DIR": data}},
        }});
        let http: BTreeMap<String, String> = [
            (
                "memory".to_string(),
                "http://127.0.0.1:9180/v1/memory/mcp".to_string(),
            ),
            (
                "trendkia".to_string(),
                "https://mcp.example/mcp".to_string(),
            ),
        ]
        .into();
        let watchman = abs("AppData/ai.incord.watchman");
        let (config, board) = agy_chat_config(&real, &script, &http, &watchman).unwrap();
        assert!(!board);
        assert_eq!(
            config,
            json!({"mcpServers": {
                "memory": {"serverUrl": "http://127.0.0.1:9180/v1/memory/mcp"},
                "trendkia": {"serverUrl": "https://mcp.example/mcp"},
            }})
        );
        // No board of this install's: the rest still, and no board.
        let (without, board) =
            agy_chat_config(&real, &abs("elsewhere/mcp.js"), &http, &watchman).unwrap();
        assert!(!board);
        assert!(without["mcpServers"].get("whiteboard").is_none());
        for (name, url) in [
            ("bad name", "http://x/"),
            ("a.b", "http://x/"),
            ("whiteboard", "http://x/"),
            ("files", "file:///etc/passwd"),
            ("login", "http://user:pass@x/"),
            ("broken", "not a url"),
        ] {
            let one: BTreeMap<String, String> = [(name.to_string(), url.to_string())].into();
            assert!(
                agy_chat_config(&real, &script, &one, &watchman).is_err(),
                "{name} {url} was taken"
            );
        }
    }

    #[test]
    fn named_antigravity_account_chat_home_keeps_chat_mcp_and_account_token() {
        let root =
            std::env::temp_dir().join(format!("watchman-agy-chat-home-{}", uuid::Uuid::new_v4()));
        let base_chat = root.join("chat-agents").join("agy");
        let acct_chat = root.join("chat-agents").join("agy-accounts").join("acct-2");
        let profile = root
            .join("provider-accounts")
            .join("antigravity")
            .join("acct-2");

        std::fs::create_dir_all(base_chat.join(".gemini").join("config")).unwrap();
        std::fs::write(
            base_chat
                .join(".gemini")
                .join("config")
                .join("mcp_config.json"),
            r#"{"mcpServers":{"memory":{"serverUrl":"http://127.0.0.1:9180/v1/memory/mcp"}}}"#,
        )
        .unwrap();
        std::fs::create_dir_all(profile.join(".gemini").join("antigravity-cli")).unwrap();
        std::fs::write(
            profile
                .join(".gemini")
                .join("antigravity-cli")
                .join("antigravity-oauth-token"),
            r#"{"id_token_email":"second@example.com"}"#,
        )
        .unwrap();

        prepare_agy_account_chat_home_in(&base_chat, &acct_chat, &profile).unwrap();

        assert_eq!(
            std::fs::read_to_string(
                acct_chat
                    .join(".gemini")
                    .join("config")
                    .join("mcp_config.json")
            )
            .unwrap(),
            r#"{"mcpServers":{"memory":{"serverUrl":"http://127.0.0.1:9180/v1/memory/mcp"}}}"#
        );
        assert_eq!(
            std::fs::read_to_string(
                acct_chat
                    .join(".gemini")
                    .join("antigravity-cli")
                    .join("antigravity-oauth-token")
            )
            .unwrap(),
            r#"{"id_token_email":"second@example.com"}"#
        );
        assert!(
            !base_chat.join(".gemini").join("antigravity-cli").exists(),
            "default chat home must remain untouched"
        );

        crate::harness::accounts::remove_profile_dir("antigravity", &acct_chat).unwrap();
        assert!(
            profile
                .join(".gemini")
                .join("antigravity-cli")
                .join("antigravity-oauth-token")
                .is_file(),
            "removing account chat home must not delete profile token"
        );
        let _ = std::fs::remove_dir_all(&root);
    }
}
