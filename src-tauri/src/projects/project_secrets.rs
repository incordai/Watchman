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
/// Where a project keeps non-secret connection & deploy metadata (GitHub URL, live/dev URLs, commands,
/// and Server/SSH host/user/port/auth-type — NEVER passwords or private keys).
pub(crate) const PROFILE_FILE: &str = ".incord/project-profile.json";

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

/// Canonical secret environment scope: `default` (`.env` / shared fallback), `development`, `staging`, or `production`.
pub(crate) const DEFAULT_ENV: &str = "default";

fn default_env_string() -> String {
    DEFAULT_ENV.to_string()
}

fn is_default_env(env: &str) -> bool {
    env.is_empty() || env == DEFAULT_ENV
}

/// Normalize a caller-provided environment label into one of `default`, `development`, `staging`, or `production`
/// (or a safe lowercase alphanumeric/dash custom env slug). Empty/None becomes `default`.
pub(crate) fn normalize_env(raw: Option<&str>) -> String {
    let s = raw.unwrap_or("").trim().to_ascii_lowercase();
    match s.as_str() {
        "" | "default" | "base" | "shared" | "all" => DEFAULT_ENV.to_string(),
        "dev" | "development" | "local" => "development".to_string(),
        "stage" | "staging" | "preview" => "staging".to_string(),
        "prod" | "production" => "production".to_string(),
        other => {
            let clean: String = other
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
                .take(24)
                .collect();
            if clean.is_empty() {
                DEFAULT_ENV.to_string()
            } else {
                clean
            }
        }
    }
}

/// Scoped Vault key: `"default"` uses bare `NAME` (100% backwards-compatible with existing Vault entries),
/// while environment-specific overrides use `"<env>:<NAME>"`.
fn scoped_store_key(env: &str, name: &str) -> String {
    if is_default_env(env) {
        name.to_string()
    } else {
        format!("{env}:{name}")
    }
}

/// Map a `.env*` filename to its canonical environment scope.
fn env_scope_of_file(base_lower: &str) -> &'static str {
    if is_production_env_file(base_lower) {
        "production"
    } else if matches!(
        base_lower,
        ".env.staging" | ".env.stage" | ".env.staging.local" | "staging.env"
    ) || base_lower.starts_with(".env.staging.")
    {
        "staging"
    } else if matches!(
        base_lower,
        ".env.development"
            | ".env.dev"
            | ".env.local"
            | ".env.development.local"
            | ".env.dev.local"
            | "dev.env"
            | "development.env"
    ) || base_lower.starts_with(".env.dev.")
        || base_lower.starts_with(".env.development.")
    {
        "development"
    } else {
        DEFAULT_ENV
    }
}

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
    /// Environment scope (`default`, `development`, `staging`, `production`). Omitted when `default`.
    #[serde(default = "default_env_string", skip_serializing_if = "is_default_env")]
    pub(crate) env: String,
    /// Whether a value is currently saved in the OS credential store (NEVER the value itself).
    /// Omitted when writing `.incord/secrets.json` so the committed index stays machine-independent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) has_value: Option<bool>,
}

/// Summary of one `.env*` file discovered in a project (names only, never values).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct EnvFileSummary {
    pub(crate) file: String,
    pub(crate) env: String,
    pub(crate) keys: Vec<String>,
    pub(crate) production: bool,
}

/// What `project_secrets_scan_env` answers: discovered `.env*` files and their variable names (never values).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct EnvScanResult {
    pub(crate) files: Vec<EnvFileSummary>,
    pub(crate) production_files: Vec<String>,
}

/// What `project_secrets_import_env` and `secret.import_env` answer: names only, never values.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct EnvImportResult {
    pub(crate) files: Vec<String>,
    pub(crate) production_files: Vec<String>,
    pub(crate) imported: Vec<String>,
    pub(crate) already_in_vault: Vec<String>,
    pub(crate) stripped_files: Vec<String>,
}

fn default_ssh_port() -> u16 {
    22
}

fn default_ssh_auth() -> String {
    "password".to_string()
}

pub(crate) fn normalize_ssh_auth(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "ssh_key" | "key" | "private_key" | "ssh" | "pem" => "ssh_key",
        _ => "password",
    }
}

/// Canonical Vault secret name for a Server/SSH auth type.
pub(crate) fn server_secret_name(auth: &str) -> &'static str {
    if normalize_ssh_auth(auth) == "ssh_key" {
        "SERVER_SSH_KEY"
    } else {
        "SERVER_SSH_PASS"
    }
}

/// Non-secret Server/SSH connection metadata for one environment (`default`, `development`, `staging`, `production`).
/// The actual password or private key lives write-only in the OS Vault (`SERVER_SSH_PASS` or `SERVER_SSH_KEY`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct ServerConfig {
    #[serde(default = "default_env_string", skip_serializing_if = "is_default_env")]
    pub(crate) env: String,
    #[serde(default)]
    pub(crate) label: String,
    #[serde(default)]
    pub(crate) host: String,
    #[serde(default)]
    pub(crate) user: String,
    #[serde(default = "default_ssh_port")]
    pub(crate) port: u16,
    #[serde(default = "default_ssh_auth")]
    pub(crate) auth: String,
    #[serde(default)]
    pub(crate) remote_path: String,
    /// Populated on read ONLY (omitted when writing `.incord/project-profile.json`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) has_credential: Option<bool>,
}

/// Non-secret per-project links, key commands, and Server/SSH targets stored in `.incord/project-profile.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub(crate) struct ProjectProfile {
    #[serde(default)]
    pub(crate) github_url: String,
    #[serde(default)]
    pub(crate) live_url: String,
    #[serde(default)]
    pub(crate) staging_url: String,
    #[serde(default)]
    pub(crate) dev_url: String,
    #[serde(default)]
    pub(crate) build_cmd: String,
    #[serde(default)]
    pub(crate) test_cmd: String,
    #[serde(default)]
    pub(crate) deploy_cmd: String,
    #[serde(default)]
    pub(crate) servers: Vec<ServerConfig>,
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
    let clean: Vec<Secret> = secrets
        .iter()
        .map(|s| Secret {
            name: s.name.clone(),
            kind: s.kind.clone(),
            file: s.file.clone(),
            line: s.line,
            env: normalize_env(Some(&s.env)),
            has_value: None,
        })
        .collect();
    let text = serde_json::to_string_pretty(&clean).map_err(|e| e.to_string())?;
    std::fs::write(&path, format!("{text}\n"))
        .map_err(|e| format!("The secrets index could not be written: {e}"))
}

/// List a project's registered secrets annotated with whether each currently has a value in `store`
/// (never returning any secret value).
pub(crate) fn list_with_status(store: &dyn Store, root: &Path) -> Vec<Secret> {
    list(root)
        .into_iter()
        .map(|mut s| {
            let env = normalize_env(Some(&s.env));
            let key = scoped_store_key(&env, &s.name);
            s.env = env;
            s.has_value = Some(store.get(root, &key).ok().flatten().is_some());
            s
        })
        .collect()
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
    let env = if is_env_file(&rel) {
        let base = rel.rsplit('/').next().unwrap_or(&rel).to_ascii_lowercase();
        env_scope_of_file(&base).to_string()
    } else {
        DEFAULT_ENV.to_string()
    };
    let store_key = scoped_store_key(&env, &done.name);
    store.set(root, &store_key, &done.value)?;
    let needs_os = rel.ends_with(".py") && !text.lines().any(|l| l.trim() == "import os");
    let line = if needs_os { number + 1 } else { number };
    let mut index = list(root);
    index.retain(|s| !(s.name == done.name && normalize_env(Some(&s.env)) == env));
    index.push(Secret {
        name: done.name.clone(),
        kind: done.kind.clone(),
        file: rel.clone(),
        line,
        env,
        has_value: None,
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

/// The project's secrets across ALL environments (for redaction only — ensures even production
/// secrets are stripped from every tool output, terminal read, and engine log). Never handed to an agent.
fn values(store: &dyn Store, root: &Path) -> Vec<(String, String)> {
    list(root)
        .into_iter()
        .filter_map(|s| {
            let env = normalize_env(Some(&s.env));
            let key = scoped_store_key(&env, &s.name);
            store.get(root, &key).ok().flatten().map(|v| (s.name, v))
        })
        .collect()
}

/// Resolved environment variables for a local Watchman terminal in `root`: merges `default` first
/// and overlays `development` on top (`development` wins over `default`). `staging` and `production`
/// secrets are NEVER injected into local dev/test terminals automatically.
fn runtime_values(store: &dyn Store, root: &Path) -> Vec<(String, String)> {
    let mut merged: std::collections::BTreeMap<String, String> = std::collections::BTreeMap::new();
    let entries = list(root);
    for target_env in [DEFAULT_ENV, "development"] {
        for s in &entries {
            if normalize_env(Some(&s.env)) != target_env {
                continue;
            }
            let key = scoped_store_key(target_env, &s.name);
            if let Ok(Some(v)) = store.get(root, &key) {
                merged.insert(s.name.clone(), v);
            }
        }
    }
    // Also inject non-secret Server/SSH host info for `default` / `development` servers (never `production`).
    let profile = read_profile_raw(root);
    for target_env in [DEFAULT_ENV, "development"] {
        if let Some(srv) = profile
            .servers
            .iter()
            .find(|s| normalize_env(Some(&s.env)) == target_env && !s.host.trim().is_empty())
        {
            merged.insert("SERVER_HOST".into(), srv.host.trim().to_string());
            if !srv.user.trim().is_empty() {
                merged.insert("SERVER_USER".into(), srv.user.trim().to_string());
            }
            merged.insert("SERVER_PORT".into(), srv.port.to_string());
            merged.insert(
                "SERVER_AUTH".into(),
                normalize_ssh_auth(&srv.auth).to_string(),
            );
            if !srv.remote_path.trim().is_empty() {
                merged.insert(
                    "SERVER_REMOTE_PATH".into(),
                    srv.remote_path.trim().to_string(),
                );
            }
        }
    }
    merged.into_iter().collect()
}

/// Each of the project's local-runtime secrets (`default` + `development`) handed to `set` as (name, value),
/// while returning ALL environments' values for [`share_soon`] redaction so even `production` secrets stay redacted.
fn inject_with(
    store: &dyn Store,
    root: &Path,
    mut set: impl FnMut(&str, &str),
) -> Vec<(String, String)> {
    for (name, value) in runtime_values(store, root) {
        set(&name, &value);
    }
    values(store, root)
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
            env: DEFAULT_ENV.to_string(),
            has_value: None,
        });
        write_index(root, &index)?;
    }
    let _ = ensure_line(&root.join(".env.example"), &format!("{name}="));
    let _ = ensure_line(&root.join(".gitignore"), ".env");
    let _ = ensure_line(&root.join(".gitignore"), ".env.local");
    let already_set = store.get(root, &name)?.is_some()
        || store
            .get(root, &scoped_store_key("development", &name))?
            .is_some();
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

/// Whether a top-level file name is an env template that should never be imported as real secrets.
fn is_env_template(base_lower: &str) -> bool {
    matches!(
        base_lower,
        ".env.example" | ".env.sample" | ".env.template" | ".env.dist" | ".env.schema"
    ) || base_lower.ends_with(".env.example")
        || base_lower.ends_with(".env.sample")
        || base_lower.ends_with(".env.template")
}

/// Whether an env file is production-scoped (kept out of automatic dev/local import unless explicitly requested).
fn is_production_env_file(base_lower: &str) -> bool {
    matches!(
        base_lower,
        ".env.production"
            | ".env.prod"
            | ".env.production.local"
            | ".env.prod.local"
            | "prod.env"
            | "production.env"
    ) || base_lower.starts_with(".env.prod.")
        || base_lower.starts_with(".env.production.")
}

/// Dotenv precedence rank (lower = base, higher = more specific override).
fn env_file_priority(base_lower: &str) -> u8 {
    match base_lower {
        ".env" => 10,
        ".env.development" => 20,
        ".env.dev" => 25,
        "dev.env" | "development.env" => 28,
        ".env.local" => 30,
        ".env.development.local" => 35,
        ".env.dev.local" => 36,
        _ if is_production_env_file(base_lower) => 80,
        _ => 40,
    }
}

/// Whether an env value looks like a placeholder or trivial non-secret mode word rather than a real value.
fn is_env_placeholder(value: &str) -> bool {
    let trimmed = value.trim();
    if trimmed.len() < MIN_VALUE {
        return true;
    }
    let low = trimmed.to_ascii_lowercase();
    trimmed.starts_with('$')
        || (trimmed.starts_with('<') && trimmed.ends_with('>'))
        || low.starts_with("your_")
        || low.starts_with("your-")
        || low.starts_with("replace_")
        || low.starts_with("change_me")
        || low == "changeme"
        || low == "development"
        || low == "production"
        || low == "staging"
        || low == "localhost"
        || low == "127.0.0.1"
        || low.chars().all(|c| c == 'x' || c == '*')
}

/// Parse one `.env*` line into `(ENV_NAME, value)` if it holds a real value worth importing.
fn parse_env_assignment(line: &str) -> Option<(String, String)> {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return None;
    }
    let body = trimmed
        .strip_prefix("export ")
        .or_else(|| trimmed.strip_prefix("export\t"))
        .unwrap_or(trimmed)
        .trim_start();
    let eq = body.find('=')?;
    let raw_key = body[..eq].trim();
    if raw_key.is_empty()
        || !raw_key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_')
    {
        return None;
    }
    let name = secret_name(raw_key);
    if name.is_empty() {
        return None;
    }
    let rhs = body[eq + 1..].trim();
    let value = match rhs.chars().next() {
        Some(q @ ('"' | '\'')) => {
            let end = rhs[1..].find(q)?;
            rhs[1..1 + end].to_string()
        }
        Some(_) => rhs.split('#').next().unwrap_or(rhs).trim().to_string(),
        None => return None,
    };
    if is_env_placeholder(&value) {
        return None;
    }
    Some((name, value))
}

/// Discover top-level `.env*` files in `root` sorted in dotenv precedence order.
fn discover_env_files(root: &Path) -> Vec<(String, bool)> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let mut found: Vec<(u8, String, bool)> = Vec::new();
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else { continue };
        if !ft.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let low = name.to_ascii_lowercase();
        if !is_env_file(&low) || is_env_template(&low) {
            continue;
        }
        let prod = is_production_env_file(&low);
        found.push((env_file_priority(&low), name, prod));
    }
    found.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    found
        .into_iter()
        .map(|(_, name, prod)| (name, prod))
        .collect()
}

/// Scan top-level `.env*` files in `root` and return file/key names only (never values).
pub(crate) fn scan_env_files(root: &Path) -> EnvScanResult {
    let discovered = discover_env_files(root);
    let mut files = Vec::new();
    let mut production_files = Vec::new();
    for (file, prod) in discovered {
        if prod {
            production_files.push(file.clone());
        }
        let Ok(text) = std::fs::read_to_string(root.join(&file)) else {
            continue;
        };
        let mut keys = Vec::new();
        for line in text.lines() {
            if let Some((name, _)) = parse_env_assignment(line) {
                if !keys.contains(&name) {
                    keys.push(name);
                }
            }
        }
        if !keys.is_empty() {
            let env = env_scope_of_file(&file.to_ascii_lowercase()).to_string();
            files.push(EnvFileSummary {
                file,
                env,
                keys,
                production: prod,
            });
        }
    }
    EnvScanResult {
        files,
        production_files,
    }
}

/// Safely import `.env` (`default`), `.env.development`/`.env.dev`/`.env.local` (`development`),
/// `.env.staging` (`staging`), and `.env.production`/`.env.prod` (`production`) directly from disk
/// into separate environment-scoped Vault slots + `.incord/secrets.json` + `.env.example` + `.gitignore`
/// (NEVER exposing values to agents or UI). Existing values already in `store` for `(env, name)` ALWAYS
/// win (never overwritten). Production secrets are stored in their isolated `production` scope and are
/// NEVER injected into local dev terminals. Plaintext lines are removed from `.env*` files ONLY when
/// `strip_files` is explicitly true (after values are confirmed in `store`).
pub(crate) fn import_env_files(
    store: &dyn Store,
    root: &Path,
    strip_files: bool,
    include_production: bool,
) -> Result<EnvImportResult, String> {
    let discovered = discover_env_files(root);
    let mut files = Vec::new();
    let mut production_files = Vec::new();
    // Keyed by (env_scope, VAR_NAME) so dev and production values for the same var never collide!
    let mut merged: std::collections::BTreeMap<(String, String), (String, String, usize)> =
        std::collections::BTreeMap::new();
    let mut file_lines_to_strip: std::collections::BTreeMap<String, Vec<usize>> =
        std::collections::BTreeMap::new();

    for (file, prod) in discovered {
        if prod {
            production_files.push(file.clone());
            if !include_production {
                continue;
            }
        }
        let env = env_scope_of_file(&file.to_ascii_lowercase()).to_string();
        let Ok(text) = std::fs::read_to_string(root.join(&file)) else {
            continue;
        };
        let mut found_in_file = false;
        for (idx, line) in text.lines().enumerate() {
            if let Some((name, value)) = parse_env_assignment(line) {
                found_in_file = true;
                merged.insert((env.clone(), name), (value, file.clone(), idx + 1));
                file_lines_to_strip
                    .entry(file.clone())
                    .or_default()
                    .push(idx);
            }
        }
        if found_in_file {
            files.push(file);
        }
    }

    let mut imported = Vec::new();
    let mut already_in_vault = Vec::new();
    let mut index = list(root);
    let mut index_changed = false;

    for ((env, name), (value, file, line)) in &merged {
        let store_key = scoped_store_key(env, name);
        let label = if is_default_env(env) {
            name.clone()
        } else {
            format!("{name} ({env})")
        };
        let has_existing = store.get(root, &store_key)?.is_some();
        if has_existing {
            already_in_vault.push(label);
        } else {
            store.set(root, &store_key, value)?;
            imported.push(label);
        }
        if !index
            .iter()
            .any(|s| s.name == *name && normalize_env(Some(&s.env)) == *env)
        {
            index.push(Secret {
                name: name.clone(),
                kind: kind_of(name).to_string(),
                file: file.clone(),
                line: *line,
                env: env.clone(),
                has_value: None,
            });
            index_changed = true;
        }
        let _ = ensure_line(&root.join(".env.example"), &format!("{name}="));
    }

    if index_changed {
        write_index(root, &index)?;
    }
    if !files.is_empty() {
        let _ = ensure_line(&root.join(".gitignore"), ".env");
        let _ = ensure_line(&root.join(".gitignore"), ".env.local");
        for file in &files {
            let _ = ensure_line(&root.join(".gitignore"), file);
        }
    }

    let mut stripped_files = Vec::new();
    if strip_files {
        for (file, line_indices) in &file_lines_to_strip {
            let path = root.join(file);
            let Ok(text) = std::fs::read_to_string(&path) else {
                continue;
            };
            let drop_set: std::collections::HashSet<usize> = line_indices.iter().copied().collect();
            let kept: Vec<&str> = text
                .split_inclusive('\n')
                .enumerate()
                .filter(|(idx, _)| !drop_set.contains(idx))
                .map(|(_, line)| line)
                .collect();
            std::fs::write(&path, kept.concat())
                .map_err(|e| format!("{file} could not be cleaned: {e}"))?;
            stripped_files.push(file.clone());
        }
    }

    Ok(EnvImportResult {
        files,
        production_files,
        imported,
        already_in_vault,
        stripped_files,
    })
}

/// `secret.list` from an agent, and the Settings list: names, kinds, where each is read, and `has_value`; never a value.
#[tauri::command]
pub async fn project_secrets_list(cwd: String) -> Result<Vec<Secret>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = project_root(Path::new(&cwd));
        Ok(list_with_status(&Keychain, &root))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Settings › Secrets: discover `.env*` files in a project (names only, never values).
#[tauri::command]
pub async fn project_secrets_scan_env(cwd: String) -> Result<EnvScanResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = project_root(Path::new(&cwd));
        Ok(scan_env_files(&root))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Auto-sync on project open, Settings › Secrets button, or agent `secret.import_env`:
/// imports `.env*` values into the OS credential store + `.incord/secrets.json` + `.env.example` +
/// `.gitignore`, pushes them to `inmem` for immediate redaction, and never returns values.
#[tauri::command]
pub async fn project_secrets_import_env(
    cwd: String,
    strip_files: Option<bool>,
    include_production: Option<bool>,
) -> Result<EnvImportResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = project_root(Path::new(&cwd));
        let res = import_env_files(
            &Keychain,
            &root,
            strip_files.unwrap_or(false),
            include_production.unwrap_or(false),
        )?;
        if !res.imported.is_empty() || !res.already_in_vault.is_empty() {
            if let Err(e) = share_now(&root) {
                crate::app_log::line(
                    "secrets",
                    &format!("the engine was not told imported env secrets for redaction: {e}"),
                );
            }
        }
        Ok(res)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Settings › Secrets: the owner sets a secret's value for an environment scope (`default` if omitted).
/// Write-only: nothing reads it back.
#[tauri::command]
pub async fn project_secret_set(
    cwd: String,
    name: String,
    value: String,
    env: Option<String>,
) -> Result<(), String> {
    let name = secret_name(&name);
    let env = normalize_env(env.as_deref());
    if name.is_empty() || value.len() < MIN_VALUE {
        return Err(format!(
            "A secret needs a name and a value of at least {MIN_VALUE} characters."
        ));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let root = project_root(Path::new(&cwd));
        let store_key = scoped_store_key(&env, &name);
        Keychain.set(&root, &store_key, &value)?;
        let mut index = list(&root);
        if !index
            .iter()
            .any(|s| s.name == name && normalize_env(Some(&s.env)) == env)
        {
            index.push(Secret {
                name: name.clone(),
                kind: kind_of(&name).to_string(),
                file: String::new(),
                line: 0,
                env,
                has_value: None,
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

/// Settings › Secrets: the owner removes a secret (for `env`, or `default` if omitted), its value and its name.
#[tauri::command]
pub async fn project_secret_delete(
    cwd: String,
    name: String,
    env: Option<String>,
) -> Result<(), String> {
    // The name as `project_secret_set` saved it, however it is written here.
    let name = secret_name(&name);
    let env = normalize_env(env.as_deref());
    tauri::async_runtime::spawn_blocking(move || {
        let root = project_root(Path::new(&cwd));
        let store_key = scoped_store_key(&env, &name);
        Keychain.delete(&root, &store_key)?;
        let mut index = list(&root);
        index.retain(|s| !(s.name == name && normalize_env(Some(&s.env)) == env));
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

/// Convert SSH git remotes (`git@github.com:org/repo.git`) into clean HTTPS URLs.
fn normalize_git_remote_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("git@github.com:") {
        return format!("https://github.com/{}", rest.trim_end_matches(".git"));
    }
    if let Some(rest) = trimmed.strip_prefix("ssh://git@github.com/") {
        return format!("https://github.com/{}", rest.trim_end_matches(".git"));
    }
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        return trimmed.trim_end_matches(".git").to_string();
    }
    String::new()
}

fn detect_github_url(root: &Path) -> String {
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(root)
        .args(["remote", "get-url", "origin"])
        .output();
    match out {
        Ok(o) if o.status.success() => {
            normalize_git_remote_url(&String::from_utf8_lossy(&o.stdout))
        }
        _ => String::new(),
    }
}

fn read_profile_raw(root: &Path) -> ProjectProfile {
    std::fs::read_to_string(root.join(PROFILE_FILE))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn write_profile_raw(root: &Path, profile: &ProjectProfile) -> Result<(), String> {
    let path = root.join(PROFILE_FILE);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("The project profile could not be written: {e}"))?;
    }
    let clean = ProjectProfile {
        github_url: profile.github_url.trim().to_string(),
        live_url: profile.live_url.trim().to_string(),
        staging_url: profile.staging_url.trim().to_string(),
        dev_url: profile.dev_url.trim().to_string(),
        build_cmd: profile.build_cmd.trim().to_string(),
        test_cmd: profile.test_cmd.trim().to_string(),
        deploy_cmd: profile.deploy_cmd.trim().to_string(),
        servers: profile
            .servers
            .iter()
            .filter(|s| !s.host.trim().is_empty())
            .map(|s| ServerConfig {
                env: normalize_env(Some(&s.env)),
                label: s.label.trim().to_string(),
                host: s.host.trim().to_string(),
                user: s.user.trim().to_string(),
                port: if s.port == 0 { 22 } else { s.port },
                auth: normalize_ssh_auth(&s.auth).to_string(),
                remote_path: s.remote_path.trim().to_string(),
                has_credential: None,
            })
            .collect(),
    };
    let text = serde_json::to_string_pretty(&clean).map_err(|e| e.to_string())?;
    std::fs::write(&path, format!("{text}\n"))
        .map_err(|e| format!("The project profile could not be written: {e}"))
}

/// Read the project's links, commands, and Server/SSH configs (auto-filling `github_url` from git
/// origin if empty, and annotating each server's `has_credential` from `store` without ever returning secrets).
pub(crate) fn get_profile(store: &dyn Store, root: &Path) -> ProjectProfile {
    let mut profile = read_profile_raw(root);
    if profile.github_url.trim().is_empty() {
        profile.github_url = detect_github_url(root);
    }
    for srv in &mut profile.servers {
        let env = normalize_env(Some(&srv.env));
        srv.env = env.clone();
        srv.auth = normalize_ssh_auth(&srv.auth).to_string();
        if srv.port == 0 {
            srv.port = 22;
        }
        let secret_var = server_secret_name(&srv.auth);
        let key = scoped_store_key(&env, secret_var);
        srv.has_credential = Some(store.get(root, &key).ok().flatten().is_some());
    }
    profile
}

/// Save non-secret project links and commands (preserving existing `servers`).
#[allow(clippy::too_many_arguments)]
pub(crate) fn save_profile_links(
    root: &Path,
    github_url: String,
    live_url: String,
    staging_url: String,
    dev_url: String,
    build_cmd: String,
    test_cmd: String,
    deploy_cmd: String,
) -> Result<(), String> {
    let mut profile = read_profile_raw(root);
    profile.github_url = github_url;
    profile.live_url = live_url;
    profile.staging_url = staging_url;
    profile.dev_url = dev_url;
    profile.build_cmd = build_cmd;
    profile.test_cmd = test_cmd;
    profile.deploy_cmd = deploy_cmd;
    write_profile_raw(root, &profile)
}

/// Save or update one environment's Server/SSH config and (optionally) write its password or SSH private key
/// into the OS Vault (`SERVER_SSH_PASS` or `SERVER_SSH_KEY`) + `.incord/secrets.json`.
#[allow(clippy::too_many_arguments)]
pub(crate) fn save_server_config(
    store: &dyn Store,
    root: &Path,
    env: Option<&str>,
    label: String,
    host: String,
    user: String,
    port: u16,
    auth: String,
    remote_path: String,
    credential: Option<String>,
) -> Result<(), String> {
    let env = normalize_env(env);
    let host = host.trim().to_string();
    if host.is_empty() {
        return Err("Server host or IP is required.".into());
    }
    let auth = normalize_ssh_auth(&auth).to_string();
    let secret_var = server_secret_name(&auth);
    let secret_kind = if auth == "ssh_key" {
        "private_key"
    } else {
        "password"
    };

    if let Some(cred) = credential {
        if !cred.is_empty() {
            if cred.len() < MIN_VALUE {
                return Err(format!(
                    "The server credential must be at least {MIN_VALUE} characters."
                ));
            }
            let store_key = scoped_store_key(&env, secret_var);
            store.set(root, &store_key, &cred)?;
            let mut index = list(root);
            if !index
                .iter()
                .any(|s| s.name == secret_var && normalize_env(Some(&s.env)) == env)
            {
                index.push(Secret {
                    name: secret_var.to_string(),
                    kind: secret_kind.to_string(),
                    file: PROFILE_FILE.to_string(),
                    line: 0,
                    env: env.clone(),
                    has_value: None,
                });
                write_index(root, &index)?;
            }
        }
    }

    let mut profile = read_profile_raw(root);
    profile
        .servers
        .retain(|s| normalize_env(Some(&s.env)) != env);
    profile.servers.push(ServerConfig {
        env,
        label,
        host,
        user,
        port: if port == 0 { 22 } else { port },
        auth,
        remote_path,
        has_credential: None,
    });
    write_profile_raw(root, &profile)
}

/// Remove one environment's Server/SSH config and delete its Vault credentials (`SERVER_SSH_PASS` / `SERVER_SSH_KEY`).
pub(crate) fn delete_server_config(
    store: &dyn Store,
    root: &Path,
    env: Option<&str>,
) -> Result<(), String> {
    let env = normalize_env(env);
    let mut profile = read_profile_raw(root);
    profile
        .servers
        .retain(|s| normalize_env(Some(&s.env)) != env);
    write_profile_raw(root, &profile)?;
    for secret_var in ["SERVER_SSH_PASS", "SERVER_SSH_KEY"] {
        let store_key = scoped_store_key(&env, secret_var);
        let _ = store.delete(root, &store_key);
    }
    let mut index = list(root);
    let before = index.len();
    index.retain(|s| {
        !(normalize_env(Some(&s.env)) == env
            && (s.name == "SERVER_SSH_PASS" || s.name == "SERVER_SSH_KEY"))
    });
    if index.len() != before {
        write_index(root, &index)?;
    }
    Ok(())
}

/// Settings › Secrets: read the project's non-secret profile (links, commands, Server/SSH hosts + `has_credential`).
#[tauri::command]
pub async fn project_profile_get(cwd: String) -> Result<ProjectProfile, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = project_root(Path::new(&cwd));
        Ok(get_profile(&Keychain, &root))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Settings › Secrets: save the project's GitHub URL, site URLs, and key commands.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn project_profile_save_links(
    cwd: String,
    github_url: String,
    live_url: String,
    staging_url: String,
    dev_url: String,
    build_cmd: String,
    test_cmd: String,
    deploy_cmd: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = project_root(Path::new(&cwd));
        save_profile_links(
            &root,
            github_url,
            live_url,
            staging_url,
            dev_url,
            build_cmd,
            test_cmd,
            deploy_cmd,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Settings › Secrets: save/update Server/SSH host/user/port/auth and optional write-only Vault password/key.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn project_server_save(
    cwd: String,
    env: Option<String>,
    label: String,
    host: String,
    user: String,
    port: Option<u16>,
    auth: String,
    remote_path: String,
    credential: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = project_root(Path::new(&cwd));
        save_server_config(
            &Keychain,
            &root,
            env.as_deref(),
            label,
            host,
            user,
            port.unwrap_or(22),
            auth,
            remote_path,
            credential,
        )?;
        if let Err(e) = share_now(&root) {
            crate::app_log::line(
                "secrets",
                &format!("the engine was not told the server credential for redaction: {e}"),
            );
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Settings › Secrets: remove one environment's Server/SSH config and its Vault password/key.
#[tauri::command]
pub async fn project_server_delete(cwd: String, env: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = project_root(Path::new(&cwd));
        delete_server_config(&Keychain, &root, env.as_deref())?;
        if let Err(e) = share_now(&root) {
            crate::app_log::line(
                "secrets",
                &format!("the engine was not told the removed server credential: {e}"),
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
