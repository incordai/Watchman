// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use std::process::{Command, Stdio};
use tauri::AppHandle;

use crate::fs::expand_home;

use super::accounts::apply_provider_account;
use super::env::prepare_child;
use super::exec::{exec_args_allowed, exec_capture, output_within, EXEC_TIMEOUT};
use super::resolve::is_resolved_harness_binary;
use super::HarnessAccount;

/// One-shot capture of stdout (used for `cursor-agent --list-models`).
#[tauri::command]
pub async fn harness_exec(
    command: String,
    args: Vec<String>,
    cwd: Option<String>,
    binary_provider: Option<String>,
    binary_path: Option<String>,
) -> Result<String, String> {
    if !exec_args_allowed(binary_provider.as_deref(), &args) {
        return Err("harness_exec: unsupported arguments".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        if !is_resolved_harness_binary(&command, binary_provider.as_deref(), binary_path.as_deref())
        {
            return Err("harness_exec: not a resolved harness CLI".to_string());
        }
        exec_capture(&command, &args, cwd.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// What a Chat page Codex reply may keep of Codex's own MCP setup (the owner, 2026-11-17: every Chat page agent
/// gets the same set, the board, memory and the enabled news sources, nothing else): the servers Codex has for this
/// account and folder, as `codex mcp list --json` reads them (its config, profile and project files), and whether
/// its `whiteboard` is this install's board (`chat_board.rs` codex_chat_servers). `codexChat.ts` turns that into
/// the `-c` overrides the reply's `codex app-server` starts with.
#[tauri::command]
pub async fn chat_codex_servers(
    app: AppHandle,
    command: String,
    binary_path: Option<String>,
    cwd: String,
    account: Option<HarnessAccount>,
) -> Result<crate::memory_engine::chat_board::CodexChatServers, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !is_resolved_harness_binary(&command, Some("codex"), binary_path.as_deref()) {
            return Err("chat_codex_servers: not a resolved Codex CLI".to_string());
        }
        let mut cmd = Command::new(&command);
        cmd.args(["mcp", "list", "--json"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        prepare_child(&mut cmd, &command);
        let workdir = expand_home(&cwd);
        if workdir.is_dir() {
            cmd.current_dir(workdir);
        }
        apply_provider_account(&app, &mut cmd, account.as_ref())?;
        let codex_home = cmd
            .get_envs()
            .find_map(|(k, v)| {
                if k == "CODEX_HOME" {
                    v.map(std::path::PathBuf::from)
                } else {
                    None
                }
            })
            .or_else(|| std::env::var_os("CODEX_HOME").map(std::path::PathBuf::from))
            .or_else(|| crate::dirs_home().map(|h| std::path::PathBuf::from(h).join(".codex")));
        let output = output_within(&mut cmd, &command, EXEC_TIMEOUT)?;
        if !output.status.success() {
            let said = String::from_utf8_lossy(&output.stderr);
            return Err(format!("codex mcp list failed: {}", said.trim()));
        }
        let list: serde_json::Value = serde_json::from_slice(&output.stdout)
            .map_err(|e| format!("codex mcp list --json was not JSON: {e}"))?;
        Ok(
            crate::memory_engine::chat_board::codex_chat_servers_for_home(
                &list,
                codex_home.as_deref(),
            ),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}
