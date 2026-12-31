//! Git read/write RPC handlers for the hosted `watchman.incord.ai` PWA.
//! Extracted from `pwa_agents_git.rs` to keep module fan-out and function complexity low.

#![deny(unsafe_code)]

use std::path::Path;
use std::process::{Command, Stdio};

use serde_json::{Value, json};

use super::pwa_files::{ensure_outside_data_dir, expand_user_path};

/// Executes one local `git` command inside `cwd` after checking it is outside Watchman's data dir.
/// Topic: pwa phone link
fn run_git_cmd(cwd: &str, args: &[&str]) -> Result<String, (&'static str, String)> {
    let dir = expand_user_path(cwd);
    ensure_outside_data_dir(&dir)?;
    let mut cmd = Command::new("git");
    cmd.args(args).current_dir(&dir).stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().map_err(|e| ("internal", e.to_string()))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err((
            "internal",
            if err.is_empty() {
                "git command failed".into()
            } else {
                err
            },
        ))
    }
}

/// Handles read-only and full-access `git.*` methods expected by `watchman.incord.ai`.
/// Topic: pwa phone link
pub fn rpc_git_compat(
    method: &str,
    params: &Value,
    full: bool,
) -> Result<Value, (&'static str, String)> {
    let cwd = params.get("cwd").and_then(Value::as_str).unwrap_or("");
    if cwd.trim().is_empty() {
        return Err(("invalid_params", "Missing `cwd`.".into()));
    }
    if let Some(res) = rpc_git_read(method, cwd, params) {
        return res;
    }
    if !full {
        return Err((
            "unauthorized",
            "Full device access required for Git write actions.".into(),
        ));
    }
    rpc_git_write(method, cwd, params)
}

/// Handles read-only `git.*` diff, branch, and commit-history queries for the PWA.
/// Topic: pwa phone link
fn rpc_git_read(
    method: &str,
    cwd: &str,
    params: &Value,
) -> Option<Result<Value, (&'static str, String)>> {
    match method {
        "git.diffStats" => {
            let (_, _, changes) = crate::memory_engine::inspect_git(cwd);
            let additions: u32 = changes.iter().map(|c| c.additions).sum();
            let deletions: u32 = changes.iter().map(|c| c.deletions).sum();
            Some(Ok(json!({
                "additions": additions,
                "deletions": deletions,
                "files": changes.len()
            })))
        }
        "git.diffIndex" => {
            let (branch, _, changes) = crate::memory_engine::inspect_git(cwd);
            let files: Vec<Value> = changes
                .into_iter()
                .map(|c| {
                    json!({
                        "path": c.path,
                        "status": c.status,
                        "additions": c.additions,
                        "deletions": c.deletions
                    })
                })
                .collect();
            Some(Ok(json!({
                "branch": branch,
                "files": files,
                "ahead": 0,
                "behind": 0
            })))
        }
        "git.diffFiles" => {
            let (_, _, changes) = crate::memory_engine::inspect_git(cwd);
            let files: Vec<Value> = changes
                .into_iter()
                .map(|c| {
                    json!({
                        "path": c.path,
                        "status": c.status,
                        "additions": c.additions,
                        "deletions": c.deletions
                    })
                })
                .collect();
            Some(Ok(Value::Array(files)))
        }
        "git.fileDiff" => Some(rpc_git_file_diff(cwd, params)),
        "git.branches" => {
            let (current, local, _) = crate::memory_engine::inspect_git(cwd);
            Some(Ok(json!({ "current": current, "local": local, "remote": [] })))
        }
        "git.headMessage" => {
            let msg = run_git_cmd(cwd, &["log", "-1", "--pretty=%B"]).unwrap_or_default();
            Some(Ok(Value::String(msg.trim().to_string())))
        }
        "git.history" => Some(rpc_git_history(cwd, params)),
        _ => None,
    }
}

/// Returns original and modified file contents for `git.fileDiff`.
/// Topic: pwa phone link
fn rpc_git_file_diff(cwd: &str, params: &Value) -> Result<Value, (&'static str, String)> {
    let rel = params.get("relative").and_then(Value::as_str).unwrap_or("");
    let staged = params
        .get("staged")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let base_ref = if staged {
        format!("HEAD:{rel}")
    } else {
        format!(":{rel}")
    };
    let original = run_git_cmd(cwd, &["show", &base_ref]).unwrap_or_default();
    let modified = if staged {
        run_git_cmd(cwd, &["show", &format!(":{rel}")]).unwrap_or_default()
    } else {
        std::fs::read_to_string(Path::new(cwd).join(rel)).unwrap_or_default()
    };
    Ok(json!({ "original": original, "modified": modified, "relative": rel }))
}

/// Returns recent commit metadata for `git.history`.
/// Topic: pwa phone link
fn rpc_git_history(cwd: &str, params: &Value) -> Result<Value, (&'static str, String)> {
    let limit = params
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(25)
        .clamp(1, 100);
    let lim_arg = format!("-n{limit}");
    let raw = run_git_cmd(
        cwd,
        &["log", &lim_arg, "--pretty=format:%H%x1f%s%x1f%an%x1f%ct"],
    )?;
    let commits: Vec<Value> = raw
        .lines()
        .filter_map(|line| {
            let parts: Vec<&str> = line.split('\x1f').collect();
            (parts.len() >= 4).then(|| {
                json!({
                    "sha": parts[0],
                    "message": parts[1],
                    "author": parts[2],
                    "timestamp": parts[3].parse::<i64>().unwrap_or(0),
                })
            })
        })
        .collect();
    Ok(json!({ "commits": commits }))
}

/// Executes full-access Git write commands (`stage`, `commit`, `push`, `pull`, `checkout`, branch).
/// Topic: pwa phone link
fn rpc_git_write(method: &str, cwd: &str, params: &Value) -> Result<Value, (&'static str, String)> {
    if let Some(res) = rpc_git_stage_or_commit(method, cwd, params) {
        return res;
    }
    match method {
        "git.push" => {
            run_git_cmd(cwd, &["push"])?;
        }
        "git.pull" => {
            run_git_cmd(cwd, &["pull"])?;
        }
        "git.checkout" => {
            let branch = params.get("branch").and_then(Value::as_str).unwrap_or("");
            run_git_cmd(cwd, &["checkout", branch])?;
        }
        "git.createBranch" => {
            let branch = params.get("branch").and_then(Value::as_str).unwrap_or("");
            run_git_cmd(cwd, &["checkout", "-b", branch])?;
        }
        _ => return Err(("not_found", format!("no method {method}"))),
    }
    Ok(json!({ "ok": true }))
}

/// Executes Git staging, unstaging, and commit commands for `rpc_git_write`.
/// Topic: pwa phone link
fn rpc_git_stage_or_commit(
    method: &str,
    cwd: &str,
    params: &Value,
) -> Option<Result<Value, (&'static str, String)>> {
    let res = match method {
        "git.stageFile" => {
            let rel = params.get("relative").and_then(Value::as_str).unwrap_or("");
            run_git_cmd(cwd, &["add", "--", rel])
        }
        "git.unstageFile" => {
            let rel = params.get("relative").and_then(Value::as_str).unwrap_or("");
            run_git_cmd(cwd, &["reset", "HEAD", "--", rel])
        }
        "git.stageAll" => run_git_cmd(cwd, &["add", "-A"]),
        "git.unstageAll" => run_git_cmd(cwd, &["reset", "HEAD"]),
        "git.commit" => {
            let msg = params
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if msg.is_empty() {
                return Some(Err((
                    "invalid_params",
                    "Commit message is required.".into(),
                )));
            }
            run_git_cmd(cwd, &["commit", "-m", msg])
        }
        _ => return None,
    };
    Some(res.map(|_| json!({ "ok": true })))
}

#[cfg(test)]
mod pwa_git_tests {
    use super::*;

    /// Verifies `pwa_git` requires `cwd`, blocks read-only write calls, and validates commit messages.
    /// Topic: tests
    #[test]
    fn pwa_git_validates_cwd_access_tier_and_commit_message() {
        let cwd_err = rpc_git_compat("git.branches", &json!({}), false).unwrap_err();
        assert_eq!(cwd_err.0, "invalid_params");
        let auth_err =
            rpc_git_compat("git.commit", &json!({ "cwd": ".", "message": "x" }), false)
                .unwrap_err();
        assert_eq!(auth_err.0, "unauthorized");
        let msg_err =
            rpc_git_compat("git.commit", &json!({ "cwd": ".", "message": "   " }), true)
                .unwrap_err();
        assert_eq!(msg_err.0, "invalid_params");
    }
}
