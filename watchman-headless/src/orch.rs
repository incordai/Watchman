// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Topic: Watchman headless multi-worker Orchestrator CLI (`/v1/orch/*`)
//!
//! Exposes `watchman orch <list|status|start|approve|action>` directly against
//! `inmem`'s `/v1/orch/*` orchestration state machine over compact JSON so
//! headless Linux and CLI workflows have full parity with desktop Watchman.

use crate::connectors::http_json_local;
use serde_json::{json, Value};
use std::env;
use std::process::ExitCode;

fn inmem_base_url() -> String {
    env::var("INCORD_MEMORY_URL")
        .unwrap_or_else(|_| "http://127.0.0.1:9180".to_string())
        .trim_end_matches('/')
        .to_string()
}

fn admin_token() -> Option<String> {
    env::var("MEMORY_ADMIN_TOKEN")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn print_orch_help() {
    println!(
        "watchman orch — Headless multi-worker Orchestrator (/v1/orch/*)\n\n\
         USAGE:\n  \
           watchman orch list [--cwd <DIR>]\n  \
           watchman orch status <RUN_ID> [--cwd <DIR>]\n  \
           watchman orch start --prompt <TEXT> [--cwd <DIR>]\n  \
           watchman orch approve <RUN_ID> [--cwd <DIR>]\n  \
           watchman orch action <RUN_ID> --json <PAYLOAD> [--token <RUN_TOKEN>]"
    );
}

pub fn cmd_orch(args: &[String]) -> ExitCode {
    if args.is_empty() || matches!(args[0].as_str(), "--help" | "-h" | "help") {
        print_orch_help();
        return ExitCode::SUCCESS;
    }

    let base = inmem_base_url();
    let tok = admin_token();
    let sub = args[0].as_str();
    let rest = &args[1..];

    let flag_val = |name: &str| -> Option<String> {
        rest.windows(2).find(|w| w[0] == name).map(|w| w[1].clone())
    };
    let cwd = flag_val("--cwd")
        .or_else(|| env::current_dir().ok().map(|p| p.display().to_string()))
        .unwrap_or_else(|| ".".to_string());

    let res = match sub {
        "list" => {
            let path = format!("/v1/orch/runs?cwd={}", url_encode(&cwd));
            http_json_local(&base, "GET", &path, None, tok.as_deref())
        }
        "status" => {
            let Some(run_id) = rest.first().filter(|s| !s.starts_with('-')) else {
                eprintln!("[watchman orch] error: missing <RUN_ID>");
                return ExitCode::from(2);
            };
            let path = format!(
                "/v1/orch/runs/{}?cwd={}",
                url_encode(run_id),
                url_encode(&cwd)
            );
            http_json_local(&base, "GET", &path, None, tok.as_deref())
        }
        "start" => {
            let Some(prompt) = flag_val("--prompt").or_else(|| flag_val("-p")) else {
                eprintln!("[watchman orch] error: --prompt <TEXT> is required");
                return ExitCode::from(2);
            };
            let body = json!({ "cwd": cwd, "prompt": prompt });
            http_json_local(&base, "POST", "/v1/orch/runs", Some(&body), tok.as_deref())
        }
        "approve" => {
            let Some(run_id) = rest.first().filter(|s| !s.starts_with('-')) else {
                eprintln!("[watchman orch] error: missing <RUN_ID>");
                return ExitCode::from(2);
            };
            let path = format!("/v1/orch/runs/{}/approve", url_encode(run_id));
            let body = json!({ "cwd": cwd });
            http_json_local(&base, "POST", &path, Some(&body), tok.as_deref())
        }
        "action" => {
            let Some(run_id) = rest.first().filter(|s| !s.starts_with('-')) else {
                eprintln!("[watchman orch] error: missing <RUN_ID>");
                return ExitCode::from(2);
            };
            let Some(raw_json) = flag_val("--json") else {
                eprintln!("[watchman orch] error: --json '<PAYLOAD>' is required");
                return ExitCode::from(2);
            };
            let Ok(mut body) = serde_json::from_str::<Value>(&raw_json) else {
                eprintln!("[watchman orch] error: invalid JSON in --json");
                return ExitCode::from(2);
            };
            if let Some(run_tok) = flag_val("--token") {
                if let Some(obj) = body.as_object_mut() {
                    obj.insert("token".into(), Value::String(run_tok));
                }
            }
            let path = format!("/v1/orch/runs/{}/action", url_encode(run_id));
            http_json_local(&base, "POST", &path, Some(&body), tok.as_deref())
        }
        other => {
            eprintln!("[watchman orch] unknown subcommand: {other}");
            print_orch_help();
            return ExitCode::from(2);
        }
    };

    match res {
        Ok((status, body)) => {
            println!(
                "{}",
                serde_json::to_string_pretty(&body).unwrap_or_else(|_| body.to_string())
            );
            if (200..300).contains(&status) {
                ExitCode::SUCCESS
            } else {
                ExitCode::from(1)
            }
        }
        Err(err) => {
            eprintln!("[watchman orch] error: {err}");
            ExitCode::from(1)
        }
    }
}

pub fn url_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => {
                out.push_str(&format!("%{b:02X}"));
            }
        }
    }
    out
}
