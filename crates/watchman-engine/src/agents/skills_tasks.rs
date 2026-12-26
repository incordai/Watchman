//! Real `inmem` Skills, Tasks, and MCP sources (`engine_api::memory`).

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{client_with_timeout, engine_api, get_json, read_owner_token};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillItem {
    pub name: String,
    pub description: String,
    pub path: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskItem {
    pub id: String,
    pub title: String,
    pub status: String,
    pub body: String,
}

/// Lists skills known to `inmem` for `cwd` (`GET /memory/skills`).
pub fn fetch_skills(cwd: &str) -> Result<Vec<SkillItem>, String> {
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    let v = get_json(&client, &engine_api::memory::skills(cwd), tok.as_deref())?;
    let arr = v
        .get("skills")
        .and_then(Value::as_array)
        .or_else(|| v.as_array());
    let mut out = Vec::new();
    if let Some(items) = arr {
        for item in items {
            let name = item.get("name").and_then(Value::as_str).unwrap_or("").to_string();
            if name.is_empty() {
                continue;
            }
            out.push(SkillItem {
                name,
                description: item
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                path: item.get("path").and_then(Value::as_str).unwrap_or("").to_string(),
            });
        }
    }
    Ok(out)
}

/// Lists tasks tracked by `inmem` for `cwd` (`GET /memory/tasks`).
pub fn fetch_tasks(cwd: &str) -> Result<Vec<TaskItem>, String> {
    if cwd.trim().is_empty() {
        return Ok(Vec::new());
    }
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    let v = get_json(&client, &engine_api::memory::tasks(cwd), tok.as_deref())?;
    let arr = v
        .get("tasks")
        .and_then(Value::as_array)
        .or_else(|| v.as_array());
    let mut out = Vec::new();
    if let Some(items) = arr {
        for item in items {
            let id = item.get("id").and_then(Value::as_str).unwrap_or("").to_string();
            if id.is_empty() {
                continue;
            }
            out.push(TaskItem {
                id,
                title: item.get("title").and_then(Value::as_str).unwrap_or("").to_string(),
                status: item.get("status").and_then(Value::as_str).unwrap_or("").to_string(),
                body: item
                    .get("body")
                    .or_else(|| item.get("description"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
            });
        }
    }
    Ok(out)
}

/// Fetches a single task detail (`GET /memory/tasks/{id}?cwd=...`).
pub fn fetch_task(id: &str, cwd: &str) -> Result<Value, String> {
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    get_json(&client, &engine_api::memory::task(id, cwd), tok.as_deref())
}

/// Fetches MCP configuration/sources from `inmem` (`GET /memory/mcp`).
pub fn fetch_mcp_sources() -> Result<Value, String> {
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    get_json(&client, &engine_api::memory::mcp(), tok.as_deref())
}

const MAX_SKILL_DOC_BYTES: usize = 512 * 1024;

fn validate_skill_doc_path(raw: &str) -> Result<std::path::PathBuf, String> {
    let clean = raw.trim();
    if clean.is_empty() {
        return Err("Skill file path is empty.".into());
    }
    let path = std::path::PathBuf::from(clean);
    if path
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("Skill file path must not contain parent traversal (`..`).".into());
    }
    let is_md = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("md"));
    if !is_md {
        return Err("Only Markdown (`.md`) skill files can be edited here.".into());
    }
    Ok(path)
}

/// Reads an existing `SKILL.md` file from disk (`GAP-P2-04`).
pub fn read_skill_document(path: &str) -> Result<String, String> {
    let p = validate_skill_doc_path(path)?;
    let meta = std::fs::metadata(&p).map_err(|e| format!("Could not stat {}: {e}", p.display()))?;
    if !meta.is_file() {
        return Err(format!("{} is not a regular file.", p.display()));
    }
    if meta.len() as usize > MAX_SKILL_DOC_BYTES {
        return Err("Skill document exceeds 512 KB limit.".into());
    }
    std::fs::read_to_string(&p).map_err(|e| format!("Could not read {}: {e}", p.display()))
}

/// Saves edited `SKILL.md` contents back to disk (`GAP-P2-04`).
pub fn write_skill_document(path: &str, content: &str) -> Result<(), String> {
    if content.len() > MAX_SKILL_DOC_BYTES {
        return Err("Skill document exceeds 512 KB limit.".into());
    }
    let p = validate_skill_doc_path(path)?;
    let meta = std::fs::metadata(&p)
        .map_err(|e| format!("Skill file does not exist ({}): {e}", p.display()))?;
    if !meta.is_file() {
        return Err(format!("{} is not a regular file.", p.display()));
    }
    std::fs::write(&p, content).map_err(|e| format!("Could not write {}: {e}", p.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_writes_and_validates_skill_markdown_files() {
        let dir = std::env::temp_dir().join(format!("wm-skill-doc-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let md = dir.join("SKILL.md");
        std::fs::write(&md, "# Demo Skill\nInitial body.\n").unwrap();

        let txt = read_skill_document(md.to_str().unwrap()).unwrap();
        assert!(txt.contains("Initial body."));

        write_skill_document(md.to_str().unwrap(), "# Demo Skill\nUpdated body.\n").unwrap();
        assert_eq!(
            read_skill_document(md.to_str().unwrap()).unwrap(),
            "# Demo Skill\nUpdated body.\n"
        );

        // Reject traversal and non-markdown files
        assert!(read_skill_document("../SKILL.md").is_err());
        assert!(write_skill_document(dir.join("evil.sh").to_str().unwrap(), "rm").is_err());
        assert!(read_skill_document("").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
