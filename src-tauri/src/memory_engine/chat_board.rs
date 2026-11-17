//! WATCHMAN WHITEBOARD ON THE CHAT PAGE (the owner, 2026-11-17: the board must work on the Chat page too).
//!
//! A Chat page reply runs Claude isolated (`--strict-mcp-config`, `claudeText.ts`): it has none of the servers
//! the engine wrote into Claude's own config, so not the board either. This gives it the board alone, as
//! every other agent has it: the engine's own `whiteboard` entry (Inmem `providers::whiteboard`, written with
//! `claude mcp add-json` into `.claude.json`: `<node> <script>` with `GRWB_DATA_DIR`), taken only when it runs
//! THIS install's board script ([`super::WHITEBOARD_SCRIPT`]), so nothing else in that file can ride in.
//! None when Watchman ships no board, the engine has not wired it yet, or Node was not found (the engine
//! then wrote no entry): the Chat page then has no board, as before.

use std::collections::BTreeMap;
use std::path::PathBuf;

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
    let entry = config.get("mcpServers")?.get(BOARD_SERVER)?;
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
    Some(BoardServer { kind: "stdio", command: command.to_string(), args, env })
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
        let (node, script, data) = (abs("tools/node"), abs("Watchman/whiteboard/mcp.js"), abs("home/.incord/whiteboard"));
        let config = json!({"mcpServers": {
            "memory": {"type": "http", "url": "http://127.0.0.1:9180/v1/memory/mcp"},
            "whiteboard": {"type": "stdio", "command": node, "args": [script], "env": {"GRWB_DATA_DIR": data}},
        }});
        let server = board_server_from(&config, &script).expect("the board");
        let as_json = serde_json::to_value(&server).unwrap();
        assert_eq!(as_json, json!({"type": "stdio", "command": node, "args": [script], "env": {"GRWB_DATA_DIR": data}}));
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
            ("another script", entry(json!({"command": node, "args": [abs("evil/mcp.js")]}))),
            ("extra arguments", entry(json!({"command": node, "args": [script, "--eval"]}))),
            ("no arguments", entry(json!({"command": node, "args": []}))),
            ("bare program", entry(json!({"command": "node", "args": [script]}))),
            ("relative program", entry(json!({"command": "bin/node", "args": [script]}))),
            ("http", entry(json!({"type": "http", "url": "http://127.0.0.1:1/"}))),
            ("env not text", entry(json!({"command": node, "args": [script], "env": {"X": 1}}))),
            ("no entry", json!({"mcpServers": {"memory": {"type": "http", "url": "http://x/"}}})),
            ("no servers", json!({})),
        ] {
            assert_eq!(board_server_from(&config, &script), None, "{why} was taken");
        }
        let fine = entry(json!({"command": node, "args": [script]}));
        assert_eq!(board_server_from(&fine, ""), None, "no board in this install");
    }
}
