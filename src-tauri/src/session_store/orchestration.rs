// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

use super::common::{optional_json, validate_id};

pub(super) fn ensure_orchestration_history(conn: &Connection) -> rusqlite::Result<()> {
    let indexed: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name = 'orchestration_sidebar')",
        [],
        |row| row.get(0),
    )?;
    let tx = conn.unchecked_transaction()?;
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS orchestration_runs (lead_id TEXT PRIMARY KEY, state TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS orchestration_sidebar (lead_id TEXT PRIMARY KEY, summary TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS orchestration_workers (session_id TEXT PRIMARY KEY, lead_id TEXT NOT NULL);",
    )?;
    if !indexed {
        // One-time compatibility pass for the preview that listed workers as
        // separate chats. Normal sidebar reads never scan transcripts/run blobs.
        backfill_orchestration_runs(&tx)?;
        backfill_orchestration_workers(&tx)?;
    }
    tx.commit()
}

fn backfill_orchestration_runs(tx: &Connection) -> rusqlite::Result<()> {
    let runs = tx
        .prepare("SELECT lead_id, state FROM orchestration_runs")?
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (lead, state) in runs {
        if let Ok(run) = serde_json::from_str::<Value>(&state) {
            index_orchestration(tx, &lead, &run)?;
        }
    }
    Ok(())
}

fn backfill_orchestration_workers(tx: &Connection) -> rusqlite::Result<()> {
    let workers = tx
        .prepare(
            "SELECT id, blocks_json FROM sessions WHERE blocks_json LIKE '%orchestrationLeadId%'",
        )?
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (id, blocks) in workers {
        if let Ok(blocks) = serde_json::from_str::<Value>(&blocks) {
            remember_worker_from_blocks(tx, &id, &blocks)?;
        }
    }
    Ok(())
}

pub(super) fn remember_worker(conn: &Connection, id: &str, lead: &str) -> rusqlite::Result<()> {
    if id != lead && validate_id(id, "Worker").is_ok() && validate_id(lead, "Lead").is_ok() {
        // Keep earlier workers indexed when a lead starts a subsequent run.
        conn.execute(
            "INSERT OR IGNORE INTO orchestration_workers(session_id, lead_id) VALUES (?1, ?2)",
            params![id, lead],
        )?;
    }
    Ok(())
}

pub(super) fn remember_worker_from_blocks(
    conn: &Connection,
    id: &str,
    blocks: &Value,
) -> rusqlite::Result<()> {
    if let Some(blocks) = blocks.as_array() {
        for block in blocks {
            if block["role"] == "user" {
                if let Some(lead) = block["orchestrationLeadId"].as_str() {
                    remember_worker(conn, id, lead)?;
                    break;
                }
            }
        }
    }
    Ok(())
}

pub(super) fn index_orchestration(
    conn: &Connection,
    lead: &str,
    run: &Value,
) -> rusqlite::Result<()> {
    let Some(tasks) = run["tasks"].as_array() else {
        return Ok(());
    };
    let mut summaries = Vec::new();
    for task in tasks {
        let Some(id) = task["sessionId"].as_str() else {
            continue;
        };
        remember_worker(conn, id, lead)?;
        summaries.push(json!({
            "sessionId": id,
            "title": task["title"],
            "harness": task["harness"],
            "model": task["model"],
            "status": task["status"],
        }));
    }
    let summary = json!({ "status": run["status"], "tasks": summaries });
    conn.execute(
        "INSERT INTO orchestration_sidebar(lead_id, summary) VALUES (?1, ?2)
         ON CONFLICT(lead_id) DO UPDATE SET summary = excluded.summary",
        params![lead, summary.to_string()],
    )?;
    Ok(())
}

pub(crate) fn save_orchestration(
    conn: &Connection,
    lead: &str,
    run: &Value,
) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT INTO orchestration_runs(lead_id, state) VALUES (?1, ?2)
         ON CONFLICT(lead_id) DO UPDATE SET state = excluded.state",
        params![lead, run.to_string()],
    )?;
    index_orchestration(&tx, lead, run)?;
    tx.commit()
}

pub(super) fn worker_parent(conn: &Connection, id: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT lead_id FROM orchestration_workers WHERE session_id = ?1",
        [id],
        |row| row.get(0),
    )
    .optional()
}

pub(super) fn orchestration_summary(
    conn: &Connection,
    id: &str,
) -> rusqlite::Result<Option<Value>> {
    Ok(optional_json(
        conn.query_row(
            "SELECT summary FROM orchestration_sidebar WHERE lead_id = ?1",
            [id],
            |row| row.get(0),
        )
        .optional()?,
    ))
}

/// Lead ids of saved runs left mid-flight: still `active`, or with a worker
/// `running` or `cancelling`. Only a run Watchman stopped before it could
/// pause is left this way (power cut, crash, renderer reload). Read from the
/// small sidebar summaries (`index_orchestration`), never the run blobs.
/// Called by `control.rs` `control_unfinished`, at desktop startup.
pub(crate) fn unfinished_orchestrations(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let rows = conn
        .prepare("SELECT lead_id, summary FROM orchestration_sidebar ORDER BY lead_id")?
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows
        .into_iter()
        .filter(|(_, summary)| is_unfinished_summary(summary))
        .map(|(lead, _)| lead)
        .collect())
}

fn is_unfinished_summary(raw: &str) -> bool {
    let Ok(summary) = serde_json::from_str::<Value>(raw) else {
        return false;
    };
    summary["status"] == "active"
        || summary["tasks"].as_array().is_some_and(|tasks| {
            tasks
                .iter()
                .any(|task| task["status"] == "running" || task["status"] == "cancelling")
        })
}

pub(super) fn cleanup_orchestration_for_deleted_session(
    tx: &Connection,
    session_id: &str,
) -> rusqlite::Result<()> {
    let parent = worker_parent(tx, session_id)?;
    detach_workers_of_lead(tx, session_id)?;
    tx.execute(
        "DELETE FROM orchestration_runs WHERE lead_id = ?1",
        [session_id],
    )?;
    tx.execute(
        "DELETE FROM orchestration_sidebar WHERE lead_id = ?1",
        [session_id],
    )?;
    if let Some(parent) = parent.filter(|id| id != session_id) {
        prune_worker_from_parent(tx, &parent, session_id)?;
    }
    tx.execute(
        "DELETE FROM orchestration_workers WHERE session_id = ?1 OR lead_id = ?1",
        [session_id],
    )?;
    Ok(())
}

fn detach_workers_of_lead(tx: &Connection, lead_id: &str) -> rusqlite::Result<()> {
    // Ownership is also carried in transcripts for older clients. Release
    // that metadata along with the index so reopening a worker stays detached.
    let workers = tx
        .prepare(
            "SELECT id, blocks_json FROM sessions
             WHERE id IN (SELECT session_id FROM orchestration_workers WHERE lead_id = ?1)",
        )?
        .query_map([lead_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (id, raw) in workers {
        let mut blocks: Value = serde_json::from_str(&raw).map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
        })?;
        strip_lead_from_blocks(&mut blocks, lead_id);
        tx.execute(
            "UPDATE sessions SET blocks_json = ?1 WHERE id = ?2",
            params![blocks.to_string(), id],
        )?;
    }
    Ok(())
}

fn strip_lead_from_blocks(blocks: &mut Value, lead_id: &str) {
    let Some(items) = blocks.as_array_mut() else {
        return;
    };
    for block in items {
        if block["orchestrationLeadId"] == lead_id {
            if let Some(obj) = block.as_object_mut() {
                obj.remove("orchestrationLeadId");
            }
        }
    }
}

fn prune_worker_from_parent(
    tx: &Connection,
    parent: &str,
    session_id: &str,
) -> rusqlite::Result<()> {
    let raw: Option<String> = tx
        .query_row(
            "SELECT state FROM orchestration_runs WHERE lead_id = ?1",
            [parent],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(raw) = raw {
        let mut run: Value = serde_json::from_str(&raw).map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
        })?;
        if prune_worker_from_run(&mut run, session_id) {
            tx.execute(
                "UPDATE orchestration_runs SET state = ?1 WHERE lead_id = ?2",
                params![run.to_string(), parent],
            )?;
            index_orchestration(tx, parent, &run)?;
        }
    }
    // Also handle summaries left by an older client without a run record.
    if let Some(mut summary) = orchestration_summary(tx, parent)? {
        if let Some(tasks) = summary["tasks"].as_array_mut() {
            tasks.retain(|task| task["sessionId"] != session_id);
        }
        tx.execute(
            "UPDATE orchestration_sidebar SET summary = ?1 WHERE lead_id = ?2",
            params![summary.to_string(), parent],
        )?;
    }
    Ok(())
}

fn prune_worker_from_run(run: &mut Value, session_id: &str) -> bool {
    let removed = if let Some(tasks) = run["tasks"].as_array_mut() {
        let ids: Vec<String> = tasks
            .iter()
            .filter(|task| task["sessionId"] == session_id)
            .filter_map(|task| task["id"].as_str().map(str::to_string))
            .collect();
        let before = tasks.len();
        tasks.retain(|task| task["sessionId"] != session_id);
        let did_remove = before != tasks.len();
        if did_remove {
            cancel_dependent_and_queued_tasks(tasks, &ids);
        }
        did_remove
    } else {
        false
    };
    if removed {
        if matches!(run["status"].as_str(), Some("active" | "paused")) {
            run["status"] = json!("stopped");
            run["error"] = json!("A worker conversation was deleted. Start a new run to continue.");
        }
        run["requests"] = json!({});
    }
    removed
}

fn cancel_dependent_and_queued_tasks(tasks: &mut [Value], removed_ids: &[String]) {
    for task in tasks {
        if let Some(deps) = task["dependsOn"].as_array_mut() {
            deps.retain(|dep| !removed_ids.iter().any(|id| dep == id));
        }
        // Removing a prerequisite must not release queued work.
        // The app stops the run before deleting any current member.
        if matches!(
            task["status"].as_str(),
            Some("queued" | "running" | "cancelling")
        ) {
            task["status"] = json!("cancelled");
            task["accepted"] = json!(false);
            task["delivered"] = json!(true);
        }
    }
}
