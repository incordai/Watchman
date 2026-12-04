// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! A PROJECT'S SECRETS: AGENTS USE THEM, NEVER SEE THEM (the owner, 2026-11-23, binding). A password, key or token
//! hard-coded in a project is moved out of the code by the `secret.hide` tool ([`hide`]): its value goes into the OS
//! credential store (Keychain, Credential Manager, the Secret Service: `provider_keys::credential`, the store every key
//! Watchman keeps is in), never a plain file and never Incord memory; the line reads it from the environment the stack's own
//! way ([`rewrite`]); `.env.example` names it with no value, and `.gitignore` holds the env files.
//!
//! WHAT AN AGENT GETS: the name, the kind and where it is read ([`list`], `secret.list`), never a value. No tool answers
//! one. The Watchman terminal in the project gets every secret in its environment by name, at that moment ([`inject`],
//! `pty.rs`), and what Watchman shows of its output is redacted for each value in every form a command prints it ([`redact`]).
//! An agent CLI's own environment gets none (`harness.rs` prepare_child): its shell prints straight to the model.
//! The owner sees and sets the values in Settings › Secrets ([`project_secret_set`]); the UI is told only whether one is set.
//!
//! The names live in the project's `.incord/secrets.json` ([`INDEX_FILE`]): no value, so it may be committed, and the
//! engine's guard reads it to refuse a command that would print one. Called by `agentTools.ts` (`secret.hide`,
//! `secret.list`), `pty.rs` (the environment), Settings (`settingsSecrets.ts`).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// Where a project keeps its secrets' names (never a value), below its root.
pub(crate) const INDEX_FILE: &str = ".incord/secrets.json";

/// The credential store's service for project secrets; all project secrets share one JSON bundle item
/// (`BUNDLE_USER`) so a single macOS Keychain Allow covers every secret across updates and reinstalls.
/// Legacy per-secret entries (`<project key>:<NAME>`) are migrated into the bundle automatically on read.
const SERVICE: &str = "watchman-project-secrets";
const BUNDLE_USER: &str = "all-project-secrets";
const VAULT_NS: &str = "project_secrets";

fn secret_slot(root: &Path, name: &str) -> String {
    format!("{}:{name}", project_key(root))
}

fn load_bundle() -> Result<std::collections::BTreeMap<String, String>, String> {
    let _ = crate::vault::migrate_legacy_json_bundle_once(VAULT_NS, SERVICE, BUNDLE_USER);
    crate::vault::list_namespace(VAULT_NS)
}

fn write_bundle(map: std::collections::BTreeMap<String, String>) -> Result<(), String> {
    crate::vault::replace_namespace(VAULT_NS, map)
}

/// The shortest value taken for a secret: shorter is a word, not a key (the engine's reader, `redact.rs` secret_value).
const MIN_VALUE: usize = 6;

/// A project secret as an agent sees it: never its value.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Secret {
    /// The environment variable it is read from.
    pub(crate) name: String,
    /// `api_key`, `password`, `token`, `private_key`, `secret` or `credential`.
    pub(crate) kind: String,
    /// Where the code reads it, relative to the project.
    pub(crate) file: String,
    pub(crate) line: usize,
}

/// What `secret.request` answers: the normalized env var name, its kind, and whether
/// the owner already saved a value for it in Settings › Secrets (never the value itself).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct Requested {
    pub(crate) name: String,
    pub(crate) kind: String,
    pub(crate) already_set: bool,
}

/// What `secret.hide` answers: the secret, and whether it is in git history (moving it out of the code does not remove it
/// there: rotate it at its provider).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct Hidden {
    pub(crate) name: String,
    pub(crate) kind: String,
    pub(crate) file: String,
    pub(crate) line: usize,
    pub(crate) rotate: bool,
}

/// Where the values are kept. The app's is the OS credential store ([`Keychain`]); a test's is [`MemoryStore`].
pub(crate) trait Store {
    fn set(&self, root: &Path, name: &str, value: &str) -> Result<(), String>;
    fn get(&self, root: &Path, name: &str) -> Result<Option<String>, String>;
    fn delete(&self, root: &Path, name: &str) -> Result<(), String>;
}

/// The project's key in the store: a hash of its MAIN checkout's root as the file system names it, so a worker's git worktree
/// and the main checkout share one project's secrets (git's common dir is the main checkout's `.git`); a folder that is no
/// repository is its own project. Worked out once per folder: every terminal and every redaction asks it.
fn project_key(root: &Path) -> String {
    static KEYS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<PathBuf, String>>> =
        std::sync::LazyLock::new(Default::default);
    if let Some(key) = KEYS.lock().unwrap_or_else(|e| e.into_inner()).get(root) {
        return key.clone();
    }
    let key = key_of(root);
    KEYS.lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(root.to_path_buf(), key.clone());
    key
}

/// [`project_key`] worked out: git's common dir, canonical, lower-cased, hashed.
fn key_of(root: &Path) -> String {
    use sha2::{Digest, Sha256};
    let common = std::process::Command::new("git")
        .arg("-C")
        .arg(root)
        .args(["rev-parse", "--path-format=absolute", "--git-common-dir"])
        .output();
    let main = match common {
        Ok(o) if o.status.success() => {
            let dir = PathBuf::from(String::from_utf8_lossy(&o.stdout).trim());
            if dir.file_name().is_some_and(|n| n == ".git") {
                dir.parent().map(Path::to_path_buf).unwrap_or(dir)
            } else {
                dir
            }
        }
        _ => root.to_path_buf(),
    };
    let real = std::fs::canonicalize(&main).unwrap_or(main);
    let text = real.to_string_lossy().replace('\\', "/").to_lowercase();
    Sha256::digest(text.as_bytes())
        .iter()
        .take(12)
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// The OS credential store, through `provider_keys` (its one setup, its lock, its confirmed save),
/// packed into a single Keychain item (`all-project-secrets`) with transparent legacy migration.
pub(crate) struct Keychain;

impl Store for Keychain {
    fn set(&self, root: &Path, name: &str, value: &str) -> Result<(), String> {
        let slot = secret_slot(root, name);
        let mut map = load_bundle()?;
        map.insert(slot.clone(), value.to_string());
        write_bundle(map)?;
        Ok(())
    }

    fn get(&self, root: &Path, name: &str) -> Result<Option<String>, String> {
        let slot = secret_slot(root, name);
        let _ = crate::vault::migrate_legacy_json_bundle_once(VAULT_NS, SERVICE, BUNDLE_USER);
        crate::vault::get_or_migrate(VAULT_NS, &slot, SERVICE, &slot)
    }

    fn delete(&self, root: &Path, name: &str) -> Result<(), String> {
        let slot = secret_slot(root, name);
        crate::vault::delete_with_legacy(VAULT_NS, &slot, SERVICE, &slot)
    }
}

/// A store in memory, for tests.
#[cfg(test)]
#[derive(Default)]
pub(crate) struct MemoryStore(
    std::sync::Mutex<std::collections::BTreeMap<(String, String), String>>,
);

#[cfg(test)]
impl Store for MemoryStore {
    fn set(&self, root: &Path, name: &str, value: &str) -> Result<(), String> {
        self.0
            .lock()
            .unwrap()
            .insert((project_key(root), name.to_string()), value.to_string());
        Ok(())
    }
    fn get(&self, root: &Path, name: &str) -> Result<Option<String>, String> {
        Ok(self
            .0
            .lock()
            .unwrap()
            .get(&(project_key(root), name.to_string()))
            .cloned())
    }
    fn delete(&self, root: &Path, name: &str) -> Result<(), String> {
        self.0
            .lock()
            .unwrap()
            .remove(&(project_key(root), name.to_string()));
        Ok(())
    }
}

/// One line rewritten to read its secret from the environment ([`rewrite`]). `line` is empty for an env file's line, which is
/// moved out whole.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Rewritten {
    pub(crate) line: String,
    pub(crate) name: String,
    pub(crate) kind: String,
    pub(crate) value: String,
}

/// `ident` as an environment variable's name: `apiKey` is `API_KEY`, `client_secret` is `CLIENT_SECRET`.
pub(crate) fn secret_name(ident: &str) -> String {
    let mut out = String::new();
    let mut prev_lower = false;
    for c in ident.chars() {
        if c.is_ascii_uppercase() && prev_lower {
            out.push('_');
        }
        prev_lower = c.is_ascii_lowercase() || c.is_ascii_digit();
        out.push(if c.is_ascii_alphanumeric() {
            c.to_ascii_uppercase()
        } else {
            '_'
        });
    }
    out.trim_matches('_').to_string()
}

/// The kind of a secret by what it is called (the engine's intake names it the same way, `intake.rs` secret_kind).
fn kind_of(name: &str) -> &'static str {
    let low = name.to_ascii_lowercase();
    if low.contains("private_key") {
        "private_key"
    } else if ["api_key", "apikey", "apitoken"]
        .iter()
        .any(|n| low.contains(n))
    {
        "api_key"
    } else if ["password", "passwd"].iter().any(|n| low.contains(n)) {
        "password"
    } else if low.contains("token") {
        "token"
    } else if low.contains("secret") {
        "secret"
    } else {
        "credential"
    }
}

/// How the stack of `file` reads `name` from the environment, or `None` for a file that cannot.
fn env_read(file: &str, name: &str) -> Option<String> {
    let ext = file.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    Some(match ext.as_str() {
        "js" | "mjs" | "cjs" | "jsx" | "ts" | "tsx" | "mts" | "cts" => {
            format!("process.env.{name}")
        }
        "py" => format!("os.environ[\"{name}\"]"),
        "rb" => format!("ENV[\"{name}\"]"),
        "php" => format!("getenv('{name}')"),
        "sh" | "bash" | "zsh" => format!("\"${{{name}}}\""),
        _ => return None,
    })
}

/// Whether `file` is an env file (`.env`, `.env.production`, `prod.env`), whose lines are moved out whole.
fn is_env_file(file: &str) -> bool {
    let base = file
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(file)
        .to_ascii_lowercase();
    base == ".env" || base.starts_with(".env.") && base != ".env.example" || base.ends_with(".env")
}

/// ONE LINE THAT ASSIGNS A SECRET, REWRITTEN TO READ IT FROM THE ENVIRONMENT, with the name, kind and value it held. The
/// assignment is `<name> = <value>` or `<name>: <value>` (an `export`, `const`, `let`, `var`, `$` or type before the name is
/// kept); the value is a quoted string, or, unquoted, the rest of the line. `Err` (the line is left as it is, the owner
/// decides) for a line with no such value, a value too short to be a secret, or a file whose kind cannot read the
/// environment (a YAML or JSON config). Pure.
pub(crate) fn rewrite(file: &str, line: &str) -> Result<Rewritten, String> {
    // `=` assigns where there is one (a `: string` type before it is no assignment); else `key: value`.
    let at = line
        .find('=')
        .or_else(|| line.find(':'))
        .ok_or_else(|| "no secret is assigned on that line".to_string())?;
    let (lhs, rhs) = (&line[..at], &line[at + 1..]);
    let named = if line.as_bytes()[at] == b'=' {
        lhs.split(':').next().unwrap_or(lhs)
    } else {
        lhs
    };
    let ident: String = {
        let trimmed = named.trim_end();
        let tail: String = trimmed
            .chars()
            .rev()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
            .collect();
        tail.chars().rev().collect()
    };
    if ident.is_empty() {
        return Err("no secret is assigned on that line".into());
    }
    let name = secret_name(&ident);
    let body = rhs.trim_start();
    let lead = &rhs[..rhs.len() - body.len()];
    let (value, literal_len) = match body.chars().next() {
        Some(q @ ('"' | '\'' | '`')) => {
            let end = body[1..]
                .find(q)
                .ok_or_else(|| "the value's quote is not closed on that line".to_string())?;
            (body[1..1 + end].to_string(), end + 2)
        }
        Some(_) => {
            let end = body.find([' ', '\t', ';', ',', '#']).unwrap_or(body.len());
            (body[..end].to_string(), end)
        }
        None => return Err("no secret is assigned on that line".into()),
    };
    if value.len() < MIN_VALUE
        || value.starts_with('$')
        || value.contains("process.env")
        || value.contains("environ")
    {
        return Err("no secret value is on that line".into());
    }
    let kind = kind_of(&ident).to_string();
    if is_env_file(file) {
        return Ok(Rewritten {
            line: String::new(),
            name,
            kind,
            value,
        });
    }
    let read = env_read(file, &name).ok_or_else(|| {
        format!("{file} cannot read the environment, so its secret is left for the owner to decide")
    })?;
    let rest = &body[literal_len..];
    Ok(Rewritten {
        line: format!("{}{}{lead}{read}{rest}", &line[..at], &line[at..=at]),
        name,
        kind,
        value,
    })
}

/// The project's secrets' names, as its index holds them; none for a project with no index.
pub(crate) fn list(root: &Path) -> Vec<Secret> {
    std::fs::read_to_string(root.join(INDEX_FILE))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn write_index(root: &Path, secrets: &[Secret]) -> Result<(), String> {
    let path = root.join(INDEX_FILE);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("The secrets index could not be written: {e}"))?;
    }
    let text = serde_json::to_string_pretty(secrets).map_err(|e| e.to_string())?;
    std::fs::write(&path, format!("{text}\n"))
        .map_err(|e| format!("The secrets index could not be written: {e}"))
}

/// Add `line` to the text file at `path` unless one of its lines already is it.
fn ensure_line(path: &Path, line: &str) -> Result<(), String> {
    let mut text = std::fs::read_to_string(path).unwrap_or_default();
    if text.lines().any(|l| l.trim() == line) {
        return Ok(());
    }
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    text.push_str(line);
    text.push('\n');
    std::fs::write(path, text).map_err(|e| format!("{} could not be written: {e}", path.display()))
}

/// Whether line `number` of `file` is in a commit (`git blame`).
fn committed(root: &Path, file: &str, number: usize) -> bool {
    let range = format!("{number},{number}");
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(root)
        .args(["blame", "--porcelain", "-L", &range, "--", file])
        .output();
    out.is_ok_and(|o| {
        o.status.success()
            && String::from_utf8_lossy(&o.stdout)
                .split_whitespace()
                .next()
                .is_some_and(|h| !h.chars().all(|c| c == '0'))
    })
}

/// `secret.hide {file, line}`: the secret on line `number` (1-based) of `file` (relative to `root`) moved into `store`, the
/// line rewritten to read it ([`rewrite`]; a Python file gets `import os` when it has none), the name in `.env.example` with no
/// value, `.env` and `.env.local` in `.gitignore`, the name in the index. The store is written FIRST and the index next: a
/// value is never lost from the code before it is kept, and the code never reads a name nothing injects. Answers no value.
/// `Err` says why the code was not changed.
pub(crate) fn hide(
    store: &dyn Store,
    root: &Path,
    file: &str,
    number: usize,
) -> Result<Hidden, String> {
    let rel = file.replace('\\', "/");
    if rel.split('/').any(|p| p == "..") || Path::new(&rel).is_absolute() {
        return Err("the file must be inside the project".into());
    }
    let path = root.join(&rel);
    let text =
        std::fs::read_to_string(&path).map_err(|e| format!("{rel} could not be read: {e}"))?;
    let lines: Vec<&str> = text.split_inclusive('\n').collect();
    let at = number
        .checked_sub(1)
        .filter(|i| *i < lines.len())
        .ok_or_else(|| format!("{rel} has no line {number}"))?;
    let raw = lines[at];
    let ending = &raw[raw.trim_end_matches(['\r', '\n']).len()..];
    let done = rewrite(&rel, raw.trim_end_matches(['\r', '\n']))?;
    let rotate = committed(root, &rel, number);
    store.set(root, &done.name, &done.value)?;
    let needs_os = rel.ends_with(".py") && !text.lines().any(|l| l.trim() == "import os");
    let line = if needs_os { number + 1 } else { number };
    let mut index = list(root);
    index.retain(|s| s.name != done.name);
    index.push(Secret {
        name: done.name.clone(),
        kind: done.kind.clone(),
        file: rel.clone(),
        line,
    });
    write_index(root, &index)?;
    let mut out: Vec<String> = lines.iter().map(|l| l.to_string()).collect();
    out[at] = if done.line.is_empty() {
        String::new()
    } else {
        format!("{}{ending}", done.line)
    };
    let mut new_text = out.concat();
    if needs_os {
        new_text = format!("import os\n{new_text}");
    }
    std::fs::write(&path, new_text).map_err(|e| format!("{rel} could not be written: {e}"))?;
    ensure_line(&root.join(".env.example"), &format!("{}=", done.name))?;
    for ignored in [".env", ".env.local"] {
        ensure_line(&root.join(".gitignore"), ignored)?;
    }
    Ok(Hidden {
        name: done.name,
        kind: done.kind,
        file: rel,
        line,
        rotate,
    })
}

/// The project's secrets with their values, from `store`, for a command's environment and for redaction. Never handed to an
/// agent: read only by [`inject`] and [`redact`].
fn values(store: &dyn Store, root: &Path) -> Vec<(String, String)> {
    list(root)
        .into_iter()
        .filter_map(|s| store.get(root, &s.name).ok().flatten().map(|v| (s.name, v)))
        .collect()
}

/// Each of the project's secrets handed to `set` as (name, value), for a command's environment. Answers what it set, for
/// [`share_soon`]. One loop for both kinds of command: a `std::process::Command` and a Windows terminal's portable-pty one.
fn inject_with(
    store: &dyn Store,
    root: &Path,
    mut set: impl FnMut(&str, &str),
) -> Vec<(String, String)> {
    let found = values(store, root);
    for (name, value) in &found {
        set(name, value);
    }
    found
}

/// A command Watchman starts in the project at `root` gets each of its secrets as an environment variable, by name, set now.
#[cfg(any(unix, test))]
pub(crate) fn inject(
    store: &dyn Store,
    cmd: &mut std::process::Command,
    root: &Path,
) -> Vec<(String, String)> {
    inject_with(store, root, |name, value| {
        cmd.env(name, value);
    })
}

/// The app's own for a macOS or Linux terminal (`pty.rs` spawn_unix): [`inject`] from the OS credential store, and the engine
/// told the values (at most every [`RESYNC`], off this thread) so it redacts what the terminal's output puts in front of an
/// agent or into memory.
#[cfg(unix)]
pub(crate) fn inject_project(cmd: &mut std::process::Command, root: &Path) {
    let found = inject(&Keychain, cmd, root);
    share_soon(root, found);
}

/// [`inject_project`] for a Windows terminal's command (`pty.rs` spawn_windows, through portable-pty, a Windows-only dependency).
#[cfg(windows)]
pub(crate) fn inject_project_pty(cmd: &mut portable_pty::CommandBuilder, root: &Path) {
    let found = inject_with(&Keychain, root, |name, value| cmd.env(name, value));
    share_soon(root, found);
}

/// The engine's route that keeps a project's secrets for its redaction, in its memory only (Inmem `guard/redact.rs`).
const ENGINE_VALUES_PATH: &str = "/v1/memory/secrets/values";

/// How long the engine is trusted to still hold what it was told (it forgets on a restart).
const RESYNC: std::time::Duration = std::time::Duration::from_secs(300);

/// When each project's values were last told to the engine, by project key.
static SHARED: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>>,
> = std::sync::LazyLock::new(Default::default);

/// Tell the engine `found` for `root` on a thread of its own, unless it was told within [`RESYNC`]. Nothing for a project with
/// no secrets.
fn share_soon(root: &Path, found: Vec<(String, String)>) {
    if found.is_empty() {
        return;
    }
    let key = project_key(root);
    {
        let mut shared = SHARED.lock().unwrap_or_else(|e| e.into_inner());
        if shared.get(&key).is_some_and(|at| at.elapsed() < RESYNC) {
            return;
        }
        shared.insert(key.clone(), std::time::Instant::now());
    }
    std::thread::spawn(move || {
        if let Err(e) = share(&key, &found) {
            crate::app_log::line(
                "secrets",
                &format!("the engine was not told the project's secrets for redaction: {e}"),
            );
            SHARED
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&key);
        }
    });
}

/// Tell the engine a project's secrets (every value, or none to clear them), for its redaction. The values go into the body
/// only (`research_engine::post_secret_body`), never into a log or an error.
fn share(key: &str, found: &[(String, String)]) -> Result<(), String> {
    let values: Vec<serde_json::Value> = found
        .iter()
        .map(|(name, value)| serde_json::json!({ "name": name, "value": value }))
        .collect();
    crate::research_engine::post_secret_body(
        ENGINE_VALUES_PATH,
        &serde_json::json!({ "project": key, "values": values }),
        "the project's secrets",
    )
}

/// After the owner or an agent changed a project's secrets: the engine told the new set now.
fn share_now(root: &Path) -> Result<(), String> {
    let key = project_key(root);
    let found = values(&Keychain, root);
    share(&key, &found)?;
    SHARED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(key, std::time::Instant::now());
    Ok(())
}

/// EVERY FORM A COMMAND PRINTS A VALUE IN, so encoding it does not read it past [`redact`]: as it is; base64, standard and
/// URL-safe, at each of the three byte offsets it can sit at inside a longer encoding (only the characters made of the
/// value's own bits, never those mixed with a neighbour's); hex in both cases; percent-encoded. Longest first, so a form is
/// replaced whole before a shorter one could cut it. Pure.
fn printed_forms(value: &str) -> Vec<String> {
    use base64::engine::general_purpose::{STANDARD_NO_PAD, URL_SAFE_NO_PAD};
    use base64::Engine;
    let bytes = value.as_bytes();
    let mut forms = vec![value.to_string()];
    for engine in [&STANDARD_NO_PAD, &URL_SAFE_NO_PAD] {
        for offset in 0..3usize {
            let mut shifted = vec![0u8; offset];
            shifted.extend_from_slice(bytes);
            let text = engine.encode(&shifted);
            // Character i holds bits 6i..6i+6: its own only from the first past the offset's bits to the last whole one.
            let (start, end) = ((offset * 8).div_ceil(6), shifted.len() * 8 / 6);
            if end >= start + MIN_VALUE {
                forms.push(text[start..end].to_string());
            }
        }
    }
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    forms.push(hex.to_ascii_uppercase());
    forms.push(hex);
    forms.push(
        bytes
            .iter()
            .map(|&b| {
                if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
                    (b as char).to_string()
                } else {
                    format!("%{b:02X}")
                }
            })
            .collect(),
    );
    forms.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));
    forms.dedup();
    forms
}

/// `text` with each of `values`, in every form a command prints it ([`printed_forms`]), replaced by `[secret:<NAME>]`. Pure.
pub(crate) fn redact_values(text: &str, values: &[(String, String)]) -> String {
    let mut out = text.to_string();
    for (name, value) in values.iter().filter(|(_, v)| v.len() >= MIN_VALUE) {
        for form in printed_forms(value) {
            if out.contains(form.as_str()) {
                out = out.replace(form.as_str(), &format!("[secret:{name}]"));
            }
        }
    }
    out
}

/// What Watchman shows an agent of the project at `root` (a terminal read, a tool's answer): redacted for its secrets.
#[cfg(test)]
pub(crate) fn redact(store: &dyn Store, root: &Path, text: &str) -> String {
    redact_values(text, &values(store, root))
}

/// The project folder a command runs in: the git top of `cwd`, or `cwd` itself.
pub(crate) fn project_root(cwd: &Path) -> PathBuf {
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(cwd)
        .args(["rev-parse", "--show-toplevel"])
        .output();
    match out {
        Ok(o) if o.status.success() => PathBuf::from(String::from_utf8_lossy(&o.stdout).trim()),
        _ => cwd.to_path_buf(),
    }
}

/// One secret line the engine's scan found (`POST /v1/memory/guard/commit-scan`, its `found`), and what became of it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct FoundLine {
    pub(crate) file: String,
    pub(crate) line: usize,
    /// The secret's name in the store once hidden; `None` when it could not be.
    #[serde(default)]
    pub(crate) name: Option<String>,
    /// Why it could not be hidden (a file that cannot read the environment): the owner decides it.
    #[serde(default)]
    pub(crate) left: Option<String>,
}

/// THE BASELINE'S ROUTINE CASE (the owner, 2026-11-23: a secret is a fix, never a block): every secret line the engine's scan
/// found in what an orchestration's first commit would hold is hidden ([`hide`]) BEFORE that commit, so the key never enters
/// git history. Each file's lines go from the last up, so a line above keeps its number; a Python file's added `import os`
/// moves the rest down by one. Answers each line's outcome, by name only.
pub(crate) fn hide_found(store: &dyn Store, root: &Path, found: &[FoundLine]) -> Vec<FoundLine> {
    let mut by_file: std::collections::BTreeMap<&str, Vec<usize>> =
        std::collections::BTreeMap::new();
    for f in found {
        by_file.entry(f.file.as_str()).or_default().push(f.line);
    }
    let mut out = Vec::new();
    for (file, mut lines) in by_file {
        lines.sort_unstable_by(|a, b| b.cmp(a));
        lines.dedup();
        let mut shift = 0;
        for line in lines {
            match hide(store, root, file, line + shift) {
                Ok(hidden) => {
                    shift += hidden.line - (line + shift);
                    out.push(FoundLine {
                        file: file.to_string(),
                        line,
                        name: Some(hidden.name),
                        left: None,
                    });
                }
                Err(why) => out.push(FoundLine {
                    file: file.to_string(),
                    line,
                    name: None,
                    left: Some(why),
                }),
            }
        }
    }
    out
}

/// [`hide_found`] for the baseline before an orchestration's Go (`projectRepository.ts`), then the engine told the new values.
#[tauri::command]
pub async fn project_secrets_hide_found(
    cwd: String,
    found: Vec<FoundLine>,
) -> Result<Vec<FoundLine>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = project_root(Path::new(&cwd));
        let done = hide_found(&Keychain, &root, &found);
        if done.iter().any(|f| f.name.is_some()) {
            if let Err(e) = share_now(&root) {
                crate::app_log::line(
                    "secrets",
                    &format!("the engine was not told the hidden secrets for redaction: {e}"),
                );
            }
        }
        Ok(done)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// `secret.request {name, kind?, file?, line?, reason?}`: declare a secret the project needs
/// (registered in `.incord/secrets.json` + `.env.example` with no value, `.env`/`.env.local` in
/// `.gitignore`) and report whether the owner has already set it in Settings › Secrets.
/// Never returns a secret value.
pub(crate) fn request(
    store: &dyn Store,
    root: &Path,
    raw_name: &str,
    kind: Option<&str>,
    file: Option<&str>,
    line: Option<usize>,
) -> Result<Requested, String> {
    let name = secret_name(raw_name);
    if name.is_empty() {
        return Err(
            "secret.request needs a valid environment variable name (e.g. STRIPE_API_KEY)".into(),
        );
    }
    let resolved_kind = kind
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| kind_of(&name).to_string());
    let rel_file = file
        .map(|f| f.replace('\\', "/").trim().to_string())
        .filter(|f| {
            !f.is_empty() && !f.split('/').any(|p| p == "..") && !Path::new(f).is_absolute()
        })
        .unwrap_or_default();
    let line_no = if rel_file.is_empty() {
        0
    } else {
        line.unwrap_or(0)
    };

    let mut index = list(root);
    if !index.iter().any(|s| s.name == name) {
        index.push(Secret {
            name: name.clone(),
            kind: resolved_kind.clone(),
            file: rel_file,
            line: line_no,
        });
        write_index(root, &index)?;
    }
    let _ = ensure_line(&root.join(".env.example"), &format!("{name}="));
    let _ = ensure_line(&root.join(".gitignore"), ".env");
    let _ = ensure_line(&root.join(".gitignore"), ".env.local");
    let already_set = store.get(root, &name)?.is_some();
    Ok(Requested {
        name,
        kind: resolved_kind,
        already_set,
    })
}

/// `secret.request` from an agent (`agentTools.ts`): registers the secret name in
/// `.incord/secrets.json` + `.env.example` (never a value) and returns whether the owner
/// already saved it in Settings › Secrets.
#[tauri::command]
pub async fn project_secret_request(
    cwd: String,
    name: String,
    kind: Option<String>,
    file: Option<String>,
    line: Option<usize>,
    reason: Option<String>,
) -> Result<Requested, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = project_root(Path::new(&cwd));
        let req = request(
            &Keychain,
            &root,
            &name,
            kind.as_deref(),
            file.as_deref(),
            line,
        )?;
        if !req.already_set {
            let why = reason
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("required by the project");
            crate::app_log::line(
                "secrets",
                &format!(
                    "agent requested secret {} for {} ({}) — add in Settings > Secrets",
                    req.name,
                    root.display(),
                    why
                ),
            );
        }
        Ok(req)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// `secret.hide` from an agent (`agentTools.ts`): see [`hide`].
#[tauri::command]
pub async fn project_secret_hide(cwd: String, file: String, line: usize) -> Result<Hidden, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = project_root(Path::new(&cwd));
        let hidden = hide(&Keychain, &root, &file, line)?;
        // The engine redacts the new value from now on; a failure to tell it is logged, the value is kept all the same.
        if let Err(e) = share_now(&root) {
            crate::app_log::line(
                "secrets",
                &format!("the engine was not told the new secret for redaction: {e}"),
            );
        }
        Ok(hidden)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Every tool answer an agent gets, redacted for the project's secrets (`agentTools.ts` handleAgentTool): `text` is the
/// answer as JSON, so each value is replaced both as it is and as JSON writes it (a quote or backslash escaped).
#[tauri::command]
pub async fn project_secrets_redact(cwd: String, text: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = project_root(Path::new(&cwd));
        let mut known = values(&Keychain, &root);
        let escaped: Vec<(String, String)> = known
            .iter()
            .filter_map(|(name, value)| {
                let json = serde_json::to_string(value).ok()?;
                let inner = json[1..json.len() - 1].to_string();
                (inner != *value).then(|| (name.clone(), inner))
            })
            .collect();
        known.extend(escaped);
        redact_values(&text, &known)
    })
    .await
    .map_err(|e| e.to_string())
}

/// `secret.list` from an agent, and the Settings list: names, kinds and where each is read; never a value.
#[tauri::command]
pub async fn project_secrets_list(cwd: String) -> Result<Vec<Secret>, String> {
    Ok(list(&project_root(Path::new(&cwd))))
}

/// Settings › Secrets: the owner sets a secret's value (a new name is added to the index). Write-only: nothing reads it back.
#[tauri::command]
pub async fn project_secret_set(cwd: String, name: String, value: String) -> Result<(), String> {
    let name = secret_name(&name);
    if name.is_empty() || value.len() < MIN_VALUE {
        return Err(format!(
            "A secret needs a name and a value of at least {MIN_VALUE} characters."
        ));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let root = project_root(Path::new(&cwd));
        Keychain.set(&root, &name, &value)?;
        let mut index = list(&root);
        if !index.iter().any(|s| s.name == name) {
            index.push(Secret {
                name: name.clone(),
                kind: kind_of(&name).to_string(),
                file: String::new(),
                line: 0,
            });
            write_index(&root, &index)?;
        }
        if let Err(e) = share_now(&root) {
            crate::app_log::line(
                "secrets",
                &format!("the engine was not told the changed secret for redaction: {e}"),
            );
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Settings › Secrets: the owner removes a secret, its value and its name.
#[tauri::command]
pub async fn project_secret_delete(cwd: String, name: String) -> Result<(), String> {
    // The name as `project_secret_set` saved it, however it is written here.
    let name = secret_name(&name);
    tauri::async_runtime::spawn_blocking(move || {
        let root = project_root(Path::new(&cwd));
        Keychain.delete(&root, &name)?;
        let mut index = list(&root);
        index.retain(|s| s.name != name);
        write_index(&root, &index)?;
        if let Err(e) = share_now(&root) {
            crate::app_log::line(
                "secrets",
                &format!("the engine was not told the removed secret: {e}"),
            );
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
#[path = "project_secrets_tests.rs"]
mod tests;
