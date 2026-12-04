// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Carry a `claude` or `codex` conversation to another account of the same
//! provider. Each account keeps its native transcripts under its own home, so
//! a usage limit on one account would otherwise strand the conversation there.
//! Both CLIs resume from the transcript on disk, so copying the exact files
//! keeps the provider context (thinking, tool history, subagents) byte for
//! byte.
//!
//! Entry point: `provider_session_transfer`, registered in lib.rs and invoked
//! by `transferProviderSession` (src/integrations/harness/core/child.ts),
//! which `transferHarnessSessionAccount` (core/registry.ts) calls when the
//! user picks another account on a usage-limited session (App.tsx,
//! `onUsageLimitAccountChange`). When this returns an error the app continues
//! the session from a handoff brief instead. Account homes come from
//! `harness::provider_account_dir`, the same resolver the harness spawn uses.

use std::path::{Path, PathBuf};

use tauri::AppHandle;

#[tauri::command(async)]
pub fn provider_session_transfer(
    app: AppHandle,
    provider: String,
    from_account_id: Option<String>,
    to_account_id: Option<String>,
    provider_session_id: String,
) -> Result<(), String> {
    validate_thread_id(&provider_session_id)
        .map_err(|_| "Invalid provider session id".to_string())?;
    let from = provider_home(&app, &provider, from_account_id.as_deref())?;
    let to = provider_home(&app, &provider, to_account_id.as_deref())?;
    if same_path(&from, &to) {
        return Ok(());
    }
    match provider.as_str() {
        "claude" => transfer_claude(&from, &to, &provider_session_id),
        "codex" => transfer_codex(&from, &to, &provider_session_id),
        _ => Err("Provider accounts are not supported for this provider".into()),
    }
}

/// The account's home, or the provider's own default home for the default
/// account (the same fallback the CLI applies when no override is set).
fn provider_home(
    app: &AppHandle,
    provider: &str,
    account_id: Option<&str>,
) -> Result<PathBuf, String> {
    if let Some(dir) = crate::harness::provider_account_dir(app, provider, account_id)? {
        return Ok(dir);
    }
    let (var, name) = match provider {
        "claude" => ("CLAUDE_CONFIG_DIR", ".claude"),
        "codex" => ("CODEX_HOME", ".codex"),
        _ => return Err("Provider accounts are not supported for this provider".into()),
    };
    std::env::var_os(var)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| crate::dirs_home().map(|home| PathBuf::from(home).join(name)))
        .ok_or_else(|| format!("Could not find the {provider} home directory"))
}

fn same_path(a: &Path, b: &Path) -> bool {
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => a == b,
    }
}

/// Session ids double as file names, so only plain id characters are allowed.
fn validate_thread_id(id: &str) -> Result<(), String> {
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("Invalid provider thread id".into());
    }
    Ok(())
}

/// Copy through a flushed temporary file, so a reader never sees a partial copy.
fn copy_durable(path: &Path, dest: &Path) -> std::io::Result<()> {
    let mut temp = dest.as_os_str().to_os_string();
    temp.push(format!(".{}.tmp", uuid::Uuid::new_v4()));
    let temp = PathBuf::from(temp);
    let result = std::fs::copy(path, &temp)
        .and_then(|_| {
            // Windows requires write access when flushing a file to disk.
            std::fs::File::options()
                .write(true)
                .open(&temp)
                .and_then(|f| f.sync_all())
        })
        .and_then(|()| std::fs::rename(&temp, dest));
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result
}

/// `claude` keeps `projects/<cwd>/<id>.jsonl`, with subagent transcripts and
/// large tool results in `projects/<cwd>/<id>/` and edit checkpoints in
/// `file-history/<id>/`. The transcript is copied last: it is what `--resume`
/// looks for, so a partial copy is never mistaken for a complete one.
fn transfer_claude(from: &Path, to: &Path, id: &str) -> Result<(), String> {
    let name = format!("{id}.jsonl");
    let project = std::fs::read_dir(from.join("projects"))
        .ok()
        .and_then(|projects| {
            projects
                .flatten()
                .map(|entry| entry.path())
                .find(|dir| dir.join(&name).is_file())
        })
        .ok_or("Could not find the conversation to carry over")?;
    let dest_project = to.join("projects").join(
        project
            .file_name()
            .ok_or("Invalid provider project directory")?,
    );
    std::fs::create_dir_all(&dest_project).map_err(|e| e.to_string())?;
    copy_tree(&project.join(id), &dest_project.join(id))?;
    copy_tree(
        &from.join("file-history").join(id),
        &to.join("file-history").join(id),
    )?;
    copy_durable(&project.join(&name), &dest_project.join(&name))
        .map_err(|e| format!("Could not carry the conversation over: {e}"))
}

fn copy_tree(source: &Path, dest: &Path) -> Result<(), String> {
    let entries = match std::fs::read_dir(source) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.to_string()),
    };
    std::fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let kind = entry.file_type().map_err(|e| e.to_string())?;
        let target = dest.join(entry.file_name());
        if kind.is_dir() {
            copy_tree(&entry.path(), &target)?;
        } else if kind.is_file() {
            copy_durable(&entry.path(), &target).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// `codex` resolves a thread id to its rollout file. Spawned agents and forked
/// history live in their own rollouts, so those are carried along, and the
/// root is copied last for the same reason as the transcript above.
fn transfer_codex(from: &Path, to: &Path, id: &str) -> Result<(), String> {
    let roots = [from.join("sessions"), from.join("archived_sessions")]
        .into_iter()
        .filter(|root| root.is_dir())
        .collect::<Vec<_>>();
    let find = |thread: &str| -> Result<Option<PathBuf>, String> {
        for root in &roots {
            if let Some(path) = find_thread(root, thread)? {
                return Ok(Some(path));
            }
        }
        Ok(None)
    };
    let root = find(id)?.ok_or("Could not find the conversation to carry over")?;
    let sqlite_home = std::env::var_os("CODEX_SQLITE_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| from.to_path_buf());

    let mut files = vec![root];
    let mut index = 0;
    let mut pending: Vec<String> = descendant_threads(&sqlite_home, id)?;
    loop {
        while index < files.len() {
            // Compressed rollouts can retain a plain JSONL append tail.
            let path = files[index].clone();
            let sibling = if path.extension().is_some_and(|ext| ext == "zst") {
                path.with_extension("")
            } else {
                let mut compressed = path.as_os_str().to_os_string();
                compressed.push(".zst");
                PathBuf::from(compressed)
            };
            if sibling.is_file() && !files.contains(&sibling) {
                files.push(sibling);
            }
            if let Some(base) = history_base(&path)? {
                validate_thread_id(&base)?;
                pending.push(base);
            }
            index += 1;
        }
        let Some(thread) = pending.pop() else { break };
        if files.iter().any(|path| rollout_matches(path, &thread)) {
            continue;
        }
        // A spawned agent that never wrote a rollout has nothing to resume.
        if let Some(path) = find(&thread)? {
            files.push(path);
        }
    }

    for path in files.iter().rev() {
        let dest = rollout_dest(to, path)?;
        copy_durable(path, &dest)
            .map_err(|e| format!("Could not carry the conversation over: {e}"))?;
    }
    // Closed agents are recorded only in SQLite. Without them, resuming would
    // treat finished subagents as still open.
    let edges = closed_agent_edges(&sqlite_home, id)?;
    if !edges.is_empty() {
        if let Some(db) = state_db(to)? {
            apply_agent_edges(&db, edges)?;
        }
    }
    Ok(())
}

fn rollout_matches(path: &Path, id: &str) -> bool {
    path.file_name().is_some_and(|name| {
        let name = name.to_string_lossy();
        name.ends_with(&format!("-{id}.jsonl")) || name.ends_with(&format!("-{id}.jsonl.zst"))
    })
}

fn find_thread(dir: &Path, id: &str) -> Result<Option<PathBuf>, String> {
    for entry in std::fs::read_dir(dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let kind = entry.file_type().map_err(|e| e.to_string())?;
        if kind.is_file() && rollout_matches(&entry.path(), id) {
            return Ok(Some(entry.path()));
        }
        if kind.is_dir() {
            if let Some(path) = find_thread(&entry.path(), id)? {
                return Ok(Some(path));
            }
        }
    }
    Ok(None)
}

/// The thread a rollout's history was forked from, read from its first line.
/// A compressed rollout cannot be read here (this build has no decompressor),
/// so it is refused rather than copied without its inherited history; the
/// caller then continues the session from a handoff brief.
fn history_base(path: &Path) -> Result<Option<String>, String> {
    use std::io::BufRead;
    if path.extension().is_some_and(|ext| ext == "zst") {
        return Err("This conversation is stored compressed and cannot be carried over".into());
    }
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut reader = std::io::BufReader::new(file);
    let mut first = String::new();
    reader.read_line(&mut first).map_err(|e| e.to_string())?;
    if first.trim().is_empty() {
        return Ok(None);
    }
    let meta: serde_json::Value = serde_json::from_str(&first)
        .map_err(|_| "Could not read the conversation's context metadata")?;
    Ok(meta
        .pointer("/payload/history_base/thread_id")
        .and_then(|v| v.as_str())
        .map(str::to_owned))
}

/// Where a rollout lives in another home: `sessions/YYYY/MM/DD/<same name>`.
fn rollout_dest(home: &Path, path: &Path) -> Result<PathBuf, String> {
    let file_name = path.file_name().ok_or("Missing rollout filename")?;
    let name = file_name.to_string_lossy();
    if !path.is_file()
        || !name.starts_with("rollout-")
        || !(name.ends_with(".jsonl") || name.ends_with(".jsonl.zst"))
    {
        return Err("Not a saved rollout file".into());
    }
    let date = name
        .get(8..18)
        .filter(|date| {
            date.bytes().enumerate().all(|(i, b)| {
                if i == 4 || i == 7 {
                    b == b'-'
                } else {
                    b.is_ascii_digit()
                }
            })
        })
        .ok_or("Missing rollout date")?;
    let dir = home
        .join("sessions")
        .join(&date[..4])
        .join(&date[5..7])
        .join(&date[8..10]);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(file_name))
}

/// A closed spawned-agent edge from the provider's SQLite index.
struct AgentEdge {
    parent: String,
    child: String,
    status: String,
}

/// The newest `state_<version>.sqlite` index in a provider home, if any.
fn state_db(home: &Path) -> Result<Option<PathBuf>, String> {
    let entries = match std::fs::read_dir(home) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    let mut databases = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if let Some(version) = name
            .strip_prefix("state_")
            .and_then(|n| n.strip_suffix(".sqlite"))
            .and_then(|n| n.parse::<u32>().ok())
        {
            if entry.file_type().map_err(|e| e.to_string())?.is_file() {
                databases.push((version, entry.path()));
            }
        }
    }
    Ok(databases
        .into_iter()
        .max_by_key(|(version, _)| *version)
        .map(|(_, path)| path))
}

fn open_index(path: &Path, flags: rusqlite::OpenFlags) -> Result<rusqlite::Connection, String> {
    let db = rusqlite::Connection::open_with_flags(path, flags).map_err(|e| e.to_string())?;
    db.busy_timeout(std::time::Duration::from_secs(5))
        .map_err(|e| e.to_string())?;
    Ok(db)
}

fn has_spawn_edges(db: &rusqlite::Connection) -> Result<bool, String> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='thread_spawn_edges')",
        [],
        |row| row.get(0),
    )
    .map_err(|e| e.to_string())
}

const SUBTREE: &str = "WITH RECURSIVE subtree(child) AS (SELECT child_thread_id FROM thread_spawn_edges WHERE parent_thread_id = ?1 UNION SELECT edge.child_thread_id FROM thread_spawn_edges edge JOIN subtree ON edge.parent_thread_id = subtree.child)";

/// Every agent thread spawned under `id`, directly or through other agents.
fn descendant_threads(sqlite_home: &Path, id: &str) -> Result<Vec<String>, String> {
    let Some(path) = state_db(sqlite_home)? else {
        return Ok(Vec::new());
    };
    let db = open_index(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    if !has_spawn_edges(&db)? {
        return Ok(Vec::new());
    }
    let mut statement = db
        .prepare(&format!("{SUBTREE} SELECT child FROM subtree"))
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map([id], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut threads = Vec::new();
    for row in rows {
        let thread = row.map_err(|e| e.to_string())?;
        if validate_thread_id(&thread).is_ok() {
            threads.push(thread);
        }
    }
    Ok(threads)
}

/// The closed edges in `thread_id`'s agent subtree; open ones are rebuilt
/// from the rollouts when the thread resumes.
fn closed_agent_edges(home: &Path, thread_id: &str) -> Result<Vec<AgentEdge>, String> {
    validate_thread_id(thread_id)?;
    let Some(path) = state_db(home)? else {
        return Ok(Vec::new());
    };
    let db = open_index(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    if !has_spawn_edges(&db)? {
        return Ok(Vec::new());
    }
    let mut statement = db
        .prepare(&format!("{SUBTREE} SELECT parent_thread_id, child_thread_id, status FROM thread_spawn_edges WHERE child_thread_id IN subtree AND status <> 'open'"))
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map([thread_id], |row| {
            Ok(AgentEdge {
                parent: row.get(0)?,
                child: row.get(1)?,
                status: row.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

fn apply_agent_edges(path: &Path, edges: Vec<AgentEdge>) -> Result<(), String> {
    let mut db = open_index(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    let tx = db.transaction().map_err(|e| e.to_string())?;
    for edge in edges {
        validate_thread_id(&edge.parent)?;
        validate_thread_id(&edge.child)?;
        tx.execute("INSERT INTO thread_spawn_edges(parent_thread_id, child_thread_id, status) VALUES (?1, ?2, ?3) ON CONFLICT(child_thread_id) DO UPDATE SET status=excluded.status WHERE parent_thread_id=excluded.parent_thread_id", rusqlite::params![edge.parent, edge.child, edge.status]).map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!(
                "watchman-session-transfer-{}",
                uuid::Uuid::new_v4()
            ));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        fn from(&self) -> PathBuf {
            self.0.join("from")
        }
        fn to(&self) -> PathBuf {
            self.0.join("to")
        }
        fn rollout(&self, dir: &str, id: &str, base: Option<&str>) -> PathBuf {
            let dir = self.from().join(dir).join("2026").join("10").join("08");
            std::fs::create_dir_all(&dir).unwrap();
            let meta = serde_json::json!({"type":"session_meta","payload":{"id":id,"history_base":base.map(|id| serde_json::json!({"thread_id":id}))}});
            let path = dir.join(format!("rollout-2026-10-08T10-00-00-{id}.jsonl"));
            std::fs::write(&path, format!("{meta}\n")).unwrap();
            path
        }
        fn day(&self) -> PathBuf {
            self.to()
                .join("sessions")
                .join("2026")
                .join("10")
                .join("08")
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn carries_a_claude_transcript_with_its_subagents_and_checkpoints() {
        let fixture = Fixture::new();
        let project = fixture.from().join("projects").join("-Users-me-app");
        std::fs::create_dir_all(project.join("abc").join("subagents")).unwrap();
        std::fs::write(project.join("abc.jsonl"), "{\"turn\":2}\n").unwrap();
        std::fs::write(
            project.join("abc").join("subagents").join("agent-1.jsonl"),
            "x",
        )
        .unwrap();
        std::fs::create_dir_all(fixture.from().join("file-history").join("abc")).unwrap();
        std::fs::write(
            fixture.from().join("file-history").join("abc").join("v1"),
            "y",
        )
        .unwrap();
        std::fs::write(project.join("other.jsonl"), "unrelated").unwrap();
        // An older copy from an earlier switch is replaced by the newer one.
        let dest = fixture.to().join("projects").join("-Users-me-app");
        std::fs::create_dir_all(&dest).unwrap();
        std::fs::write(dest.join("abc.jsonl"), "{\"turn\":1}\n").unwrap();

        transfer_claude(&fixture.from(), &fixture.to(), "abc").unwrap();

        assert_eq!(
            std::fs::read_to_string(dest.join("abc.jsonl")).unwrap(),
            "{\"turn\":2}\n"
        );
        assert!(dest
            .join("abc")
            .join("subagents")
            .join("agent-1.jsonl")
            .is_file());
        assert!(fixture
            .to()
            .join("file-history")
            .join("abc")
            .join("v1")
            .is_file());
        assert!(!dest.join("other.jsonl").exists());
    }

    #[test]
    fn reports_a_missing_claude_transcript() {
        let fixture = Fixture::new();
        std::fs::create_dir_all(fixture.from().join("projects")).unwrap();
        assert!(transfer_claude(&fixture.from(), &fixture.to(), "missing").is_err());
    }

    #[test]
    fn carries_a_codex_rollout_and_its_inherited_history() {
        let fixture = Fixture::new();
        fixture.rollout("sessions", "root-1", Some("base-1"));
        fixture.rollout("archived_sessions", "base-1", None);
        fixture.rollout("sessions", "unrelated-1", None);

        transfer_codex(&fixture.from(), &fixture.to(), "root-1").unwrap();

        let day = fixture.day();
        assert!(day
            .join("rollout-2026-10-08T10-00-00-root-1.jsonl")
            .is_file());
        assert!(day
            .join("rollout-2026-10-08T10-00-00-base-1.jsonl")
            .is_file());
        assert!(!day
            .join("rollout-2026-10-08T10-00-00-unrelated-1.jsonl")
            .exists());
    }

    #[test]
    fn carries_spawned_agents_and_their_closed_state() {
        let fixture = Fixture::new();
        fixture.rollout("sessions", "root-1", None);
        fixture.rollout("sessions", "agent-1", None);
        let schema = "CREATE TABLE thread_spawn_edges(parent_thread_id TEXT NOT NULL, child_thread_id TEXT NOT NULL PRIMARY KEY, status TEXT NOT NULL)";
        let source = rusqlite::Connection::open(fixture.from().join("state_2.sqlite")).unwrap();
        source.execute(schema, []).unwrap();
        source
            .execute(
                "INSERT INTO thread_spawn_edges VALUES ('root-1', 'agent-1', 'closed')",
                [],
            )
            .unwrap();
        drop(source);
        std::fs::create_dir_all(fixture.to()).unwrap();
        let target = rusqlite::Connection::open(fixture.to().join("state_2.sqlite")).unwrap();
        target.execute(schema, []).unwrap();
        drop(target);

        transfer_codex(&fixture.from(), &fixture.to(), "root-1").unwrap();

        assert!(fixture
            .day()
            .join("rollout-2026-10-08T10-00-00-agent-1.jsonl")
            .is_file());
        let target = rusqlite::Connection::open(fixture.to().join("state_2.sqlite")).unwrap();
        let status: String = target
            .query_row(
                "SELECT status FROM thread_spawn_edges WHERE child_thread_id = 'agent-1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(status, "closed");
    }

    #[test]
    fn refuses_a_compressed_rollout_without_copying_anything() {
        let fixture = Fixture::new();
        let root = fixture.rollout("sessions", "root-1", None);
        let mut compressed = root.as_os_str().to_os_string();
        compressed.push(".zst");
        std::fs::write(PathBuf::from(compressed), b"compressed").unwrap();

        let error = transfer_codex(&fixture.from(), &fixture.to(), "root-1").unwrap_err();
        assert!(error.contains("stored compressed"), "{error}");
        assert!(!fixture.to().join("sessions").exists());
    }
}
