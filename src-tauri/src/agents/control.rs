// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Authenticated loopback transport. App windows own execution; callers never
//! receive arbitrary Tauri command access or direct database write access.
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};

const APP_TURN_INACTIVE: &str = "Watchman app access is inactive. Use /operator once in this thread to enable it, then call the CLI during an active agent turn. Retrying this request now will not enable access.";
/// Persistent Watchman Operator grant identity for the supervised `incu` desktop agent.
pub const INCU_OPERATOR_SESSION_ID: &str = "__incu_operator__";
/// The agent tools (`control_cli.rs` TOOL_ACTIONS) need no /operator, only a
/// turn of this session that is running now.
const TOOL_TURN_INACTIVE: &str = "Watchman's terminal and browser work only during an active agent turn of a Watchman session. Retrying this request now will not enable access.";
/// How long a request waits for the window's answer. Finding 10, 2026-10-24:
/// an agent tool's answer can take the guard's whole limit plus what follows
/// it, and a reply cut off sooner reads to the agent as a timeout it retries
/// while the first call still types or runs. So each waits longer than its
/// own steps: terminal.open the guard and the shell's start, terminal.send
/// the guard and the typing pauses, run_admin the guard, the owner's 2
/// minutes and the 2-minute run. `control_cli.rs` read_timeout waits longer still.
/// The longest a `research` call takes in the window: `agentResearch.ts`
/// RESEARCH_TIMEOUT_MS (a wait for the source's turn and its requests).
pub(crate) const RESEARCH_WORST: Duration = Duration::from_secs(40);

pub(crate) fn reply_timeout(namespace: &str, action: &str) -> Duration {
    use crate::agent_tools::{
        ADMIN_RUN_TIMEOUT, GUARD_TIMEOUT, OWNER_ASK_WAIT, TERMINAL_START_WAIT, TOOL_STEP_MARGIN,
    };
    let plain = Duration::from_secs(35);
    if namespace != "app" {
        return plain;
    }
    match action {
        "terminal.run_admin" => {
            GUARD_TIMEOUT + OWNER_ASK_WAIT + ADMIN_RUN_TIMEOUT + TOOL_STEP_MARGIN * 2
        }
        // The owner's yes, then the folder and `git init`.
        "project.create" | "project.open" => OWNER_ASK_WAIT + TOOL_STEP_MARGIN * 2,
        "terminal.open" => GUARD_TIMEOUT + TERMINAL_START_WAIT + TOOL_STEP_MARGIN,
        // The guard, then up to `wait` seconds for the command to finish (`agentTools.ts` TERMINAL_WAIT_MAX_S).
        "terminal.send" => GUARD_TIMEOUT + Duration::from_secs(20) + TOOL_STEP_MARGIN,
        // A look is a wait and up to four pictures (`browser/look.rs`), after the
        // tab it opens is known (`OPEN_TAB_KNOWN_MS`, 3 s): more than a plain reply.
        "browser.look" => {
            crate::browser::look::LOOK_WORST + Duration::from_secs(5) + TOOL_STEP_MARGIN
        }
        // A view change waits for the tab's turn, then reopens the page.
        "browser.view" => crate::browser::tabs::TURN_WAIT + TOOL_STEP_MARGIN,
        // A research call waits its source's turn, then reads (`agentResearch.ts`
        // RESEARCH_TIMEOUT_MS bounds both).
        "research" => RESEARCH_WORST + TOOL_STEP_MARGIN,
        // An inbox is made, waited on or removed through paced calls of a mailbox service (`agent_email`).
        "email.new" => crate::agent_email::NEW_WORST + TOOL_STEP_MARGIN,
        "email.wait" => crate::agent_email::WAIT_WORST + TOOL_STEP_MARGIN,
        "email.delete" => crate::agent_email::DELETE_WORST + TOOL_STEP_MARGIN,
        // An owner address is read by one IMAP sign-in or two Resend calls; a draft is only kept.
        "email.read" | "email.draft_reply" => crate::agent_email::DELETE_WORST + TOOL_STEP_MARGIN,
        // Pictures over time: the tab's turn, a drag with its hold (at most 5 s + 5 s), then the
        // watch (`browser/snapshot.rs` WATCH_WORST).
        "browser.watch" | "browser.pointer" => {
            crate::browser::agent::ACT_TURN_WAIT
                + Duration::from_secs(10)
                + crate::browser::snapshot::WATCH_WORST
                + TOOL_STEP_MARGIN
        }
        _ => plain,
    }
}

#[derive(Clone)]
struct Grant {
    window: String,
    session: String,
    cwd: String,
    token: String,
}
struct Pending {
    window: String,
    reply: mpsc::Sender<Value>,
}
struct ActiveTurn {
    window: String,
    cwd: String,
    app_allowed: bool,
}
#[derive(Clone)]
struct WagGrantEnv {
    token: String,
    issuer: String,
    jwks_url: String,
    token_endpoint: String,
}
#[derive(Default)]
struct Inner {
    grants: HashMap<String, Grant>,
    app_grants: HashMap<String, Grant>,
    wag_grants: HashMap<String, WagGrantEnv>,
    pending: HashMap<String, Pending>,
    workers: HashMap<String, String>,
    scratch: HashMap<String, PathBuf>,
    active: HashMap<String, ActiveTurn>,
}
impl Inner {
    // Provider processes can stay alive between turns, so install the token
    // before their first spawn. request_grant still requires an opted-in turn.
    // Workers never receive Watchman app credentials; lead sessions keep theirs.
    fn prepare_app_grant(&mut self, session: &str, window: &str, cwd: &str) -> bool {
        if self.workers.contains_key(session) {
            return false;
        }
        let token = self
            .app_grants
            .get(session)
            .map(|grant| grant.token.clone())
            .unwrap_or_else(|| {
                format!(
                    "{}{}",
                    uuid::Uuid::new_v4().simple(),
                    uuid::Uuid::new_v4().simple()
                )
            });
        self.app_grants.insert(
            session.to_string(),
            Grant {
                window: window.to_string(),
                session: session.to_string(),
                cwd: cwd.to_string(),
                token,
            },
        );
        true
    }

    fn window_sessions(&self, label: &str) -> Vec<String> {
        let leads: Vec<String> = self
            .grants
            .values()
            .filter(|grant| grant.window == label)
            .map(|grant| grant.session.clone())
            .collect();
        let mut ids = leads.clone();
        ids.extend(
            self.app_grants
                .values()
                .filter(|grant| grant.window == label)
                .map(|grant| grant.session.clone()),
        );
        ids.extend(
            self.workers
                .iter()
                .filter(|(_, lead)| leads.contains(lead))
                .map(|(id, _)| id.clone()),
        );
        ids.extend(
            self.active
                .iter()
                .filter(|(_, turn)| turn.window == label)
                .map(|(id, _)| id.clone()),
        );
        ids.sort();
        ids.dedup();
        ids
    }
    fn close_window(&mut self, label: &str) -> Vec<String> {
        let ids = self.window_sessions(label);
        self.grants.retain(|id, _| !ids.contains(id));
        self.app_grants.retain(|id, _| !ids.contains(id));
        self.workers.retain(|id, _| !ids.contains(id));
        self.scratch.retain(|id, _| !ids.contains(id));
        self.active.retain(|id, _| !ids.contains(id));
        self.pending.retain(|_, pending| {
            if pending.window != label {
                return true;
            }
            let _ = pending
                .reply
                .send(json!({"ok":false,"error":"Watchman window closed"}));
            false
        });
        ids
    }
}
pub struct ControlHost {
    endpoint: String,
    inner: Arc<Mutex<Inner>>,
}

fn paths_overlap(a: &str, b: &str) -> bool {
    a == b || a.starts_with(&format!("{b}/")) || b.starts_with(&format!("{a}/"))
}

/** Windows paths compare case-insensitively; POSIX paths must retain case. */
fn comparison_path(path: &Path) -> String {
    let value = path.to_string_lossy().replace('\\', "/");
    if cfg!(windows) {
        value.to_lowercase()
    } else {
        value
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    token: String,
    namespace: String,
    action: String,
    input: Value,
    request_id: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Event {
    id: String,
    namespace: String,
    session_id: String,
    request_id: String,
    action: String,
    input: Value,
}

/// The grant behind `token`, if it may make `action` now. An app action needs
/// a /operator turn (`app_allowed`); an agent tool (terminal.*, browser.open)
/// is every Watchman-run agent's (owner Ravi, 2026-10-24), so it needs only an
/// active turn of the same session in the same window. Orchestration workers
/// get neither (`useOrchestrationHost.ts` agrees); leads keep app tool access.
fn request_grant(
    host: &Inner,
    namespace: &str,
    token: &str,
    action: &str,
) -> Result<Grant, String> {
    let grant = match namespace {
        "control" => host.grants.values().find(|grant| grant.token == token),
        "app" => host.app_grants.values().find(|grant| grant.token == token),
        _ => return Err("Unknown control namespace".into()),
    }
    .cloned()
    .ok_or("Connection revoked or unauthorized")?;
    if namespace == "app" {
        if grant.session == INCU_OPERATOR_SESSION_ID {
            return Ok(grant);
        }
        let tool = crate::control_cli::TOOL_ACTIONS.contains(&action);
        let worker = host.workers.contains_key(&grant.session);
        let turn = host
            .active
            .get(&grant.session)
            .filter(|turn| turn.window == grant.window);
        if tool && (worker || turn.is_none()) {
            return Err(TOOL_TURN_INACTIVE.into());
        }
        if !tool && (worker || !turn.is_some_and(|turn| turn.app_allowed)) {
            return Err(APP_TURN_INACTIVE.into());
        }
    }
    Ok(grant)
}

pub fn init(app: &AppHandle) -> Result<(), String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let endpoint = listener
        .local_addr()
        .map_err(|e| e.to_string())?
        .to_string();
    let inner = Arc::new(Mutex::new(Inner::default()));
    app.manage(ControlHost {
        endpoint,
        inner: inner.clone(),
    });
    let app = app.clone();
    let init_handle = app.clone();
    std::thread::spawn(move || {
        // Limit concurrent readers, including unauthenticated sockets.
        let (tx, rx) = mpsc::sync_channel::<TcpStream>(32);
        let rx = Arc::new(Mutex::new(rx));
        for _ in 0..8 {
            let rx = rx.clone();
            let app = app.clone();
            let inner = inner.clone();
            std::thread::spawn(move || loop {
                let stream = match rx.lock() {
                    Ok(rx) => rx.recv(),
                    Err(_) => return,
                };
                let Ok(stream) = stream else { return };
                serve(stream, &app, &inner);
            });
        }
        for stream in listener.incoming().flatten() {
            let _ = tx.try_send(stream);
        }
    });
    let _ = issue_incu_operator_grant(&init_handle);
    Ok(())
}

fn incu_operator_bridge_file() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(|h| {
            PathBuf::from(h)
                .join(".incord")
                .join("watchman-operator.json")
        })
}

fn write_incu_operator_bridge_file(endpoint: &str, token: &str) {
    let Some(path) = incu_operator_bridge_file() else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let payload = json!({
        "endpoint": endpoint,
        "token": token,
        "pid": std::process::id(),
    });
    if let Ok(text) = serde_json::to_string_pretty(&payload) {
        let _ = std::fs::write(&path, text);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
        }
    }
}

/// Issue (or reuse) a persistent loopback Watchman Operator grant for `incu`
/// and publish it to `~/.incord/watchman-operator.json` (0600 on Unix) so both
/// supervised `incu http` and external `incu serve` can operate Watchman natively.
pub fn issue_incu_operator_grant(app: &AppHandle) -> Option<(String, String)> {
    let host = app.try_state::<ControlHost>()?;
    let window_label = app
        .webview_windows()
        .keys()
        .next()
        .cloned()
        .unwrap_or_else(|| "main".to_string());
    let mut inner = host.inner.lock().ok()?;
    inner.prepare_app_grant(INCU_OPERATOR_SESSION_ID, &window_label, "");
    let token = inner
        .app_grants
        .get(INCU_OPERATOR_SESSION_ID)
        .map(|g| g.token.clone())?;
    let endpoint = host.endpoint.clone();
    drop(inner);
    write_incu_operator_bridge_file(&endpoint, &token);
    Some((endpoint, token))
}

fn serve(mut stream: TcpStream, app: &AppHandle, inner: &Arc<Mutex<Inner>>) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));
    let result = (|| -> Result<Value, String> {
        let mut raw = String::new();
        BufReader::new(&mut stream)
            .take(262_145)
            .read_line(&mut raw)
            .map_err(|e| e.to_string())?;
        if raw.len() > 262_144 {
            return Err("Request exceeds 256 KiB".into());
        }
        let request: Request = serde_json::from_str(&raw).map_err(|_| "Invalid control request")?;
        if !request.input.is_object()
            || request.request_id.is_empty()
            || request.request_id.len() > 128
        {
            return Err("Invalid input or request ID".into());
        }
        let id = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = mpsc::channel();
        let grant = {
            let mut host = inner.lock().map_err(|_| "Control service unavailable")?;
            let grant = request_grant(&host, &request.namespace, &request.token, &request.action)?;
            if host.pending.len() >= 24 {
                return Err("Too many pending control requests".into());
            }
            host.pending.insert(
                id.clone(),
                Pending {
                    window: grant.window.clone(),
                    reply: tx,
                },
            );
            grant
        };
        let reply_timeout = reply_timeout(&request.namespace, &request.action);
        let event = Event {
            id: id.clone(),
            namespace: request.namespace,
            session_id: grant.session,
            request_id: request.request_id,
            action: request.action,
            input: request.input,
        };
        let delivered = app.emit_to(grant.window.as_str(), "watchman-control-request", event);
        let result = if delivered.is_err() {
            Err("Watchman executor is unavailable".into())
        } else {
            rx.recv_timeout(reply_timeout)
                .map_err(|_| "Control request timed out. Retry with the same request ID.".into())
        };
        if let Ok(mut host) = inner.lock() {
            host.pending.remove(&id);
        }
        result
    })();
    let response = result.unwrap_or_else(|error| {
        if error == APP_TURN_INACTIVE || error == TOOL_TURN_INACTIVE {
            json!({"ok": false, "error": error, "retryable": false})
        } else {
            json!({"ok": false, "error": error})
        }
    });
    let _ = writeln!(stream, "{response}");
}

#[tauri::command]
pub fn control_enable(
    window: tauri::Window,
    host: State<'_, ControlHost>,
    session_id: String,
    cwd: String,
    replace_session_id: Option<String>,
) -> Result<String, String> {
    let cwd = std::fs::canonicalize(crate::fs::expand_home(&cwd)).map_err(|e| e.to_string())?;
    if !cwd.is_dir() {
        return Err("Choose a project folder first".into());
    }
    let cwd = comparison_path(&cwd);
    let mut inner = host
        .inner
        .lock()
        .map_err(|_| "Control service unavailable")?;
    let replacing = replace_session_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty() && *id != session_id);
    if let Some((id, _)) = inner.active.iter().find(|(id, turn)| {
        *id != &session_id && Some(id.as_str()) != replacing && paths_overlap(&turn.cwd, &cwd)
    }) {
        return Err(format!(
            "Another session ({id}) is running in this checkout. Stop it before enabling orchestration."
        ));
    }
    let mut inherited_token: Option<String> = None;
    if let Some(old_id) = replacing {
        if inner
            .grants
            .get(old_id)
            .is_some_and(|g| g.window == window.label())
        {
            inherited_token = inner.grants.remove(old_id).map(|g| g.token);
        }
        for parent in inner.workers.values_mut() {
            if parent == old_id {
                *parent = session_id.clone();
            }
        }
    }
    if inner.grants.values().any(|g| {
        paths_overlap(&g.cwd, &cwd) && (g.session != session_id || g.window != window.label())
    }) {
        return Err("This checkout already has an orchestrator in another session".into());
    }
    // A lead may return to ordinary chat or resume mid-turn without respawning
    // its provider: keep both its app token and any existing control token stable.
    inner.prepare_app_grant(&session_id, window.label(), &cwd);
    let token = inherited_token
        .or_else(|| {
            inner
                .grants
                .get(&session_id)
                .filter(|grant| grant.window == window.label())
                .map(|grant| grant.token.clone())
        })
        .unwrap_or_else(|| {
            format!(
                "{}{}",
                uuid::Uuid::new_v4().simple(),
                uuid::Uuid::new_v4().simple()
            )
        });
    inner.grants.insert(
        session_id.clone(),
        Grant {
            window: window.label().into(),
            session: session_id.clone(),
            cwd,
            token,
        },
    );
    let executable = std::env::current_exe().map_err(|e| e.to_string())?;
    Ok(executable.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn control_disable(
    window: tauri::Window,
    host: State<'_, ControlHost>,
    session_id: String,
) -> Result<(), String> {
    let mut inner = host
        .inner
        .lock()
        .map_err(|_| "Control service unavailable")?;
    if inner
        .grants
        .get(&session_id)
        .is_some_and(|g| g.window == window.label())
    {
        inner.grants.remove(&session_id);
        inner.workers.retain(|_, parent| parent != &session_id);
        let workers = inner.workers.clone();
        inner.scratch.retain(|id, _| workers.contains_key(id));
    }
    Ok(())
}

#[tauri::command]
pub fn control_attach_worker(
    window: tauri::Window,
    host: State<'_, ControlHost>,
    lead_id: String,
    session_id: String,
) -> Result<String, String> {
    let mut inner = host
        .inner
        .lock()
        .map_err(|_| "Control service unavailable")?;
    if !inner
        .grants
        .get(&lead_id)
        .is_some_and(|grant| grant.window == window.label())
    {
        return Err("Lead connection is inactive".into());
    }
    let scratch = match inner.scratch.get(&session_id) {
        Some(path) if path.is_dir() => path.clone(),
        _ => create_worker_scratch()?,
    };
    inner.workers.insert(session_id.clone(), lead_id);
    inner.app_grants.remove(&session_id);
    inner.scratch.insert(session_id, scratch.clone());
    Ok(scratch.to_string_lossy().into_owned())
}

fn create_worker_scratch() -> Result<PathBuf, String> {
    let path = std::env::temp_dir().join(format!("watchman-worker-{}", uuid::Uuid::new_v4()));
    let builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    let builder = {
        use std::os::unix::fs::DirBuilderExt;
        let mut builder = builder;
        builder.mode(0o700);
        builder
    };
    builder.create(&path).map_err(|e| e.to_string())?;
    std::fs::canonicalize(path).map_err(|e| e.to_string())
}

fn configure_worker_scratch(cmd: &mut Command, path: &Path) {
    // Native temp-file helpers and shell mktemp use the same private scope
    // that is named in the worker's assignment prompt.
    cmd.env("TMPDIR", path).env("TMP", path).env("TEMP", path);
}

/// The turn's working folder, resolved, or an error that names it. Without the
/// name a folder deleted outside the app failed every turn with a bare "No such
/// file or directory (os error 2)". A removed worktree is caught earlier, by
/// `worktree_present` (`worktrees.rs`) before the turn in `src/app/App.tsx`;
/// this covers any other working folder that has gone.
fn turn_workdir(cwd: &str) -> Result<PathBuf, String> {
    let workdir = crate::fs::expand_home(cwd);
    std::fs::canonicalize(&workdir)
        .map_err(|e| format!("Working directory {}: {e}", workdir.display()))
}

/// Called before every local turn by `src/integrations/harness/core/registry.ts`.
#[tauri::command]
pub fn control_authorize_turn(
    // A `Window`: one holding a browser tab is not a `WebviewWindow`, and every
    // turn started there failed (`window::app_window`).
    window: tauri::Window,
    host: State<'_, ControlHost>,
    session_id: String,
    cwd: String,
    app_access: bool,
) -> Result<(), String> {
    let cwd = turn_workdir(&cwd)?;
    let cwd = comparison_path(&cwd);
    let mut inner = host
        .inner
        .lock()
        .map_err(|_| "Control service unavailable")?;
    if let Some(lead) = inner
        .grants
        .values()
        .find(|grant| paths_overlap(&grant.cwd, &cwd))
    {
        if lead.window != window.label()
            || (lead.session != session_id && inner.workers.get(&session_id) != Some(&lead.session))
        {
            return Err("This checkout is controlled by an orchestrator. Stop that run before starting independent work.".into());
        }
    }
    let eligible = inner.prepare_app_grant(&session_id, window.label(), &cwd);
    let app_allowed = app_access && eligible;
    inner.active.insert(
        session_id,
        ActiveTurn {
            window: window.label().to_string(),
            cwd,
            app_allowed,
        },
    );
    Ok(())
}

#[tauri::command]
pub fn control_turn_finished(host: State<'_, ControlHost>, session_id: String) {
    if let Ok(mut inner) = host.inner.lock() {
        inner.active.remove(&session_id);
    }
}

pub fn window_closed(app: &AppHandle, label: &str) {
    let host = app.state::<ControlHost>();
    let ids = {
        let Ok(inner) = host.inner.lock() else { return };
        inner.window_sessions(label)
    };
    for id in &ids {
        let _ = crate::harness::harness_kill(app.state(), id.clone());
        // The inboxes the session's agent made (`agent_email`) go with its window.
        if let Some(email) = app.try_state::<crate::agent_email::AgentEmail>() {
            email.end_session(id);
        }
    }
    if let Ok(mut inner) = host.inner.lock() {
        inner.close_window(label);
    };
}

/// Strip generation-scoped child suffixes (e.g. `<session>#agy0`, `<session>#0`) so
/// orchestration control grants and worker scratch folders always resolve to the
/// Watchman session id.
pub(crate) fn canonical_session_id(session_id: &str) -> &str {
    session_id.split('#').next().unwrap_or(session_id)
}

pub fn configure_child(app: &AppHandle, session_id: &str, cmd: &mut Command) {
    cmd.env_remove("WATCHMAN_CONTROL_ENDPOINT")
        .env_remove("WATCHMAN_CONTROL_TOKEN")
        .env_remove("WATCHMAN_APP_ENDPOINT")
        .env_remove("WATCHMAN_APP_TOKEN")
        .env_remove("WATCHMAN_WAG_TOKEN")
        .env_remove("WATCHMAN_WAG_ISSUER")
        .env_remove("WATCHMAN_WAG_JWKS_URL")
        .env_remove("WATCHMAN_WAG_TOKEN_ENDPOINT");
    let Some(host) = app.try_state::<ControlHost>() else {
        return;
    };
    let key = canonical_session_id(session_id);
    if let Ok(inner) = host.inner.lock() {
        if let Some(grant) = inner.grants.get(key) {
            cmd.env("WATCHMAN_CONTROL_ENDPOINT", &host.endpoint)
                .env("WATCHMAN_CONTROL_TOKEN", &grant.token);
        }
        if let Some(grant) = inner.app_grants.get(key) {
            cmd.env("WATCHMAN_APP_ENDPOINT", &host.endpoint)
                .env("WATCHMAN_APP_TOKEN", &grant.token);
        }
        if let Some(wag) = inner.wag_grants.get(key) {
            cmd.env("WATCHMAN_WAG_TOKEN", &wag.token)
                .env("WATCHMAN_WAG_ISSUER", &wag.issuer)
                .env("WATCHMAN_WAG_JWKS_URL", &wag.jwks_url)
                .env("WATCHMAN_WAG_TOKEN_ENDPOINT", &wag.token_endpoint);
        }
        if let Some(scratch) = inner.scratch.get(key) {
            configure_worker_scratch(cmd, scratch);
        }
    };
}

/// Whether `session_id` currently holds an orchestration control grant (`WATCHMAN_CONTROL_TOKEN`).
///
/// Topic: control
pub(crate) fn has_control_grant(app: &AppHandle, session_id: &str) -> bool {
    let key = canonical_session_id(session_id);
    app.try_state::<ControlHost>()
        .and_then(|host| {
            host.inner
                .lock()
                .ok()
                .map(|inner| inner.grants.contains_key(key))
        })
        .unwrap_or(false)
}

/// Current per-session Watchman grants (`WATCHMAN_CONTROL_*`, `WATCHMAN_APP_*`,
/// worker `TMPDIR`/`TMP`/`TEMP`) so long-lived `incode --acp` processes receive
/// newly enabled orchestration credentials before each turn without respawning.
#[tauri::command]
pub fn control_session_env(
    host: State<'_, ControlHost>,
    session_id: String,
) -> Result<serde_json::Map<String, Value>, String> {
    let inner = host
        .inner
        .lock()
        .map_err(|_| "Control service unavailable")?;
    let key = canonical_session_id(&session_id);
    let mut env = serde_json::Map::new();
    match inner.grants.get(key) {
        Some(grant) => {
            env.insert(
                "WATCHMAN_CONTROL_ENDPOINT".into(),
                Value::String(host.endpoint.clone()),
            );
            env.insert(
                "WATCHMAN_CONTROL_TOKEN".into(),
                Value::String(grant.token.clone()),
            );
        }
        None => {
            env.insert("WATCHMAN_CONTROL_ENDPOINT".into(), Value::Null);
            env.insert("WATCHMAN_CONTROL_TOKEN".into(), Value::Null);
        }
    }
    match inner.app_grants.get(key) {
        Some(grant) => {
            env.insert(
                "WATCHMAN_APP_ENDPOINT".into(),
                Value::String(host.endpoint.clone()),
            );
            env.insert(
                "WATCHMAN_APP_TOKEN".into(),
                Value::String(grant.token.clone()),
            );
        }
        None => {
            env.insert("WATCHMAN_APP_ENDPOINT".into(), Value::Null);
            env.insert("WATCHMAN_APP_TOKEN".into(), Value::Null);
        }
    }
    match inner.wag_grants.get(key) {
        Some(wag) => {
            env.insert(
                "WATCHMAN_WAG_TOKEN".into(),
                Value::String(wag.token.clone()),
            );
            env.insert(
                "WATCHMAN_WAG_ISSUER".into(),
                Value::String(wag.issuer.clone()),
            );
            env.insert(
                "WATCHMAN_WAG_JWKS_URL".into(),
                Value::String(wag.jwks_url.clone()),
            );
            env.insert(
                "WATCHMAN_WAG_TOKEN_ENDPOINT".into(),
                Value::String(wag.token_endpoint.clone()),
            );
        }
        None => {
            env.insert("WATCHMAN_WAG_TOKEN".into(), Value::Null);
            env.insert("WATCHMAN_WAG_ISSUER".into(), Value::Null);
            env.insert("WATCHMAN_WAG_JWKS_URL".into(), Value::Null);
            env.insert("WATCHMAN_WAG_TOKEN_ENDPOINT".into(), Value::Null);
        }
    }
    match inner.scratch.get(&session_id) {
        Some(scratch) => {
            let path = scratch.to_string_lossy().into_owned();
            env.insert("TMPDIR".into(), Value::String(path.clone()));
            env.insert("TMP".into(), Value::String(path.clone()));
            env.insert("TEMP".into(), Value::String(path));
        }
        None => {
            env.insert("TMPDIR".into(), Value::Null);
            env.insert("TMP".into(), Value::Null);
            env.insert("TEMP".into(), Value::Null);
        }
    }
    Ok(env)
}

#[tauri::command]
pub fn control_wag_set(
    host: State<'_, ControlHost>,
    session_id: String,
    token: String,
    issuer: String,
    jwks_url: String,
    token_endpoint: String,
) -> Result<(), String> {
    let mut inner = host
        .inner
        .lock()
        .map_err(|_| "Control service unavailable")?;
    let key = canonical_session_id(&session_id).to_string();
    inner.wag_grants.insert(
        key,
        WagGrantEnv {
            token,
            issuer,
            jwks_url,
            token_endpoint,
        },
    );
    Ok(())
}

#[tauri::command]
pub fn control_wag_clear(host: State<'_, ControlHost>, session_id: String) -> Result<(), String> {
    let mut inner = host
        .inner
        .lock()
        .map_err(|_| "Control service unavailable")?;
    let key = canonical_session_id(&session_id);
    inner.wag_grants.remove(key);
    Ok(())
}

#[tauri::command]
pub fn app_cli_path() -> Result<String, String> {
    std::env::current_exe()
        .map(|path| path.to_string_lossy().into_owned())
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn control_reply(
    window: tauri::Window,
    host: State<'_, ControlHost>,
    id: String,
    response: Value,
) -> Result<(), String> {
    let mut inner = host
        .inner
        .lock()
        .map_err(|_| "Control service unavailable")?;
    if inner
        .pending
        .get(&id)
        .is_some_and(|p| p.window == window.label())
    {
        if let Some(pending) = inner.pending.remove(&id) {
            let _ = pending.reply.send(response);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn control_save(
    store: State<'_, crate::session_store::SessionStore>,
    lead_id: String,
    state: String,
) -> Result<(), String> {
    if state.len() > 8_000_000 {
        return Err("Orchestration history is too large".into());
    }
    let run: Value = serde_json::from_str(&state).map_err(|_| "Invalid run state")?;
    let conn = store.lock_conn()?;
    crate::session_store::save_orchestration(&conn, &lead_id, &run).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn control_load(
    store: State<'_, crate::session_store::SessionStore>,
    lead_id: String,
) -> Result<Option<String>, String> {
    let conn = store.lock_conn()?;
    load_state(&conn, &lead_id)
}

/// Leads whose saved run was left mid-flight, for `Orchestrator.recoverUnfinished`
/// (`orchestration.ts`) to reload and pause at startup instead of waiting for
/// each lead's pane to open.
#[tauri::command]
pub fn control_unfinished(
    store: State<'_, crate::session_store::SessionStore>,
) -> Result<Vec<String>, String> {
    let conn = store.lock_conn()?;
    crate::session_store::unfinished_orchestrations(&conn).map_err(|e| e.to_string())
}

/// The saved run of lead session `lead_id`, as JSON. Read by `control_load`
/// and by a device (`runtime/desk.rs` `orchestration.load`).
pub(crate) fn load_state(
    conn: &rusqlite::Connection,
    lead_id: &str,
) -> Result<Option<String>, String> {
    use rusqlite::OptionalExtension;
    conn.query_row(
        "SELECT state FROM orchestration_runs WHERE lead_id=?1",
        [lead_id],
        |r| r.get(0),
    )
    .optional()
    .map_err(|e| e.to_string())
}

fn resolve_scope(root: &Path, value: &str) -> Result<String, String> {
    let path = Path::new(value);
    if value.is_empty()
        || path.is_absolute()
        || path
            .components()
            .any(|c| matches!(c, Component::ParentDir | Component::Prefix(_)))
    {
        return Err("Write scopes must be project-relative paths without '..'".into());
    }
    let root = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
    let mut existing = root.join(path);
    let mut missing = Vec::new();
    while !existing.exists() {
        missing.push(existing.file_name().ok_or("Invalid scope")?.to_os_string());
        if !existing.pop() {
            return Err("Invalid scope".into());
        }
    }
    existing = std::fs::canonicalize(existing).map_err(|e| e.to_string())?;
    if !existing.starts_with(&root) {
        return Err("Write scope points outside the project".into());
    }
    for part in missing.into_iter().rev() {
        existing.push(part);
    }
    Ok(comparison_path(&existing))
}

/// Resolve reported writes as well as scopes: aliases and symlinks must not
/// turn a private scratch directory into an exemption for another worker's files.
#[tauri::command]
pub fn control_write_path(path: String) -> Result<String, String> {
    let path = Path::new(&path);
    if !path.is_absolute() {
        return Err("Reported write paths must be absolute".into());
    }
    let mut existing = path;
    let mut missing = Vec::new();
    while !existing.exists() {
        // A dangling symlink cannot be treated as a new ordinary file.
        if std::fs::symlink_metadata(existing).is_ok() {
            return Err("Reported write path contains a dangling symlink".into());
        }
        missing.push(
            existing
                .file_name()
                .ok_or("Invalid write path")?
                .to_os_string(),
        );
        existing = existing.parent().ok_or("Invalid write path")?;
    }
    let mut resolved = std::fs::canonicalize(existing).map_err(|e| e.to_string())?;
    for part in missing.into_iter().rev() {
        resolved.push(part);
    }
    Ok(resolved.to_string_lossy().replace('\\', "/"))
}

#[tauri::command]
pub fn control_scopes(cwd: String, files: Vec<String>) -> Result<Vec<String>, String> {
    if files.len() > 64 {
        return Err("At most 64 write scopes per task".into());
    }
    files
        .iter()
        .map(|file| {
            resolve_scope(&crate::fs::expand_home(&cwd), file)
                .map_err(|error| format!("Invalid write scope \"{file}\": {error}"))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_missing_turn_folder_is_named_in_the_error() {
        let gone =
            std::env::temp_dir().join(format!("watchman-gone-worktree-{}", std::process::id()));
        let gone_text = gone.to_string_lossy().into_owned();
        let error = turn_workdir(&gone_text).unwrap_err();
        assert!(error.starts_with("Working directory "), "{error}");
        assert!(error.contains(&gone_text), "{error}");
        assert!(turn_workdir(&std::env::temp_dir().to_string_lossy()).is_ok());
    }
    #[test]
    fn app_tokens_are_bound_to_active_turns_and_cannot_control_orchestration() {
        let mut inner = Inner::default();
        inner.app_grants.insert(
            "ordinary".into(),
            Grant {
                window: "main".into(),
                session: "ordinary".into(),
                cwd: "/repo".into(),
                token: "app-token".into(),
            },
        );
        assert!(matches!(
            request_grant(&inner, "app", "app-token", "sessions.list"),
            Err(error) if error == APP_TURN_INACTIVE
        ));
        inner.active.insert(
            "ordinary".into(),
            ActiveTurn {
                window: "main".into(),
                cwd: "/repo".into(),
                app_allowed: true,
            },
        );
        assert!(request_grant(&inner, "app", "app-token", "sessions.list").is_ok());
        assert!(request_grant(&inner, "control", "app-token", "list").is_err());
        inner.active.get_mut("ordinary").unwrap().app_allowed = false;
        assert!(request_grant(&inner, "app", "app-token", "sessions.list").is_err());
        inner.active.remove("ordinary");
        assert!(request_grant(&inner, "app", "app-token", "sessions.list").is_err());
    }
    /// Owner Ravi, 2026-10-24: the terminal and browser are every agent's, so
    /// they need an active turn but no /operator; the 13 app actions still do.
    /// Fails if `request_grant` stops telling tool actions apart.
    #[test]
    fn agent_tools_need_an_active_turn_but_not_operator() {
        let mut inner = Inner::default();
        assert!(inner.prepare_app_grant("ordinary", "main", "/repo"));
        let token = inner.app_grants["ordinary"].token.clone();
        // No turn running: nothing, tools included.
        assert!(matches!(
            request_grant(&inner, "app", &token, "terminal.send"),
            Err(error) if error == TOOL_TURN_INACTIVE
        ));
        inner.active.insert(
            "ordinary".into(),
            ActiveTurn {
                window: "main".into(),
                cwd: "/repo".into(),
                app_allowed: false,
            },
        );
        for action in crate::control_cli::TOOL_ACTIONS {
            assert!(
                request_grant(&inner, "app", &token, action).is_ok(),
                "{action}"
            );
        }
        for action in ["sessions.start", "notes.write", "models.list"] {
            assert!(matches!(
                request_grant(&inner, "app", &token, action),
                Err(error) if error == APP_TURN_INACTIVE
            ));
        }
        // A turn in another window is not this one.
        inner.active.get_mut("ordinary").unwrap().window = "other".into();
        assert!(request_grant(&inner, "app", &token, "browser.open").is_err());
        // An orchestration's agents keep to the run's controls.
        inner.active.get_mut("ordinary").unwrap().window = "main".into();
        inner.workers.insert("ordinary".into(), "lead".into());
        assert!(request_grant(&inner, "app", &token, "terminal.open").is_err());
    }
    #[test]
    fn app_token_survives_normal_turns_but_only_works_when_opted_in() {
        let mut inner = Inner::default();
        assert!(inner.prepare_app_grant("ordinary", "main", "/repo"));
        let token = inner.app_grants["ordinary"].token.clone();
        inner.active.insert(
            "ordinary".into(),
            ActiveTurn {
                window: "main".into(),
                cwd: "/repo".into(),
                app_allowed: false,
            },
        );
        assert!(request_grant(&inner, "app", &token, "sessions.list").is_err());
        assert!(inner.prepare_app_grant("ordinary", "main", "/repo"));
        assert_eq!(inner.app_grants["ordinary"].token, token);
        inner.grants.insert(
            "ordinary".into(),
            Grant {
                window: "main".into(),
                session: "ordinary".into(),
                cwd: "/repo".into(),
                token: "control-token".into(),
            },
        );
        // A lead keeps its app token and tool access while workers remain blocked.
        assert!(inner.prepare_app_grant("ordinary", "main", "/repo"));
        assert_eq!(inner.app_grants["ordinary"].token, token);
        assert!(request_grant(&inner, "app", &token, "orchestration.propose").is_ok());
        assert!(request_grant(&inner, "app", &token, "sessions.list").is_err());
        inner.active.get_mut("ordinary").unwrap().app_allowed = true;
        assert!(request_grant(&inner, "app", &token, "sessions.list").is_ok());
        inner.workers.insert("ordinary".into(), "lead".into());
        assert!(!inner.prepare_app_grant("ordinary", "main", "/repo"));
        assert!(request_grant(&inner, "app", &token, "orchestration.propose").is_err());
        assert!(request_grant(&inner, "app", &token, "sessions.list").is_err());
        inner.workers.remove("ordinary");
        inner.grants.remove("ordinary");
        assert!(inner.prepare_app_grant("ordinary", "main", "/repo"));
        assert_eq!(inner.app_grants["ordinary"].token, token);
        inner.active.get_mut("ordinary").unwrap().app_allowed = true;
        assert!(request_grant(&inner, "app", &token, "sessions.list").is_ok());
        inner.active.remove("ordinary");
        assert!(request_grant(&inner, "app", &token, "sessions.list").is_err());
    }
    #[cfg(not(windows))]
    #[test]
    fn comparison_keys_preserve_posix_case() {
        assert_eq!(comparison_path(Path::new("/tmp/Foo")), "/tmp/Foo");
        assert_ne!(
            comparison_path(Path::new("/tmp/Foo")),
            comparison_path(Path::new("/tmp/foo"))
        );
    }

    #[test]
    fn workers_get_distinct_private_scratch_and_matching_temp_environment() {
        let first = create_worker_scratch().unwrap();
        let second = create_worker_scratch().unwrap();
        assert_ne!(first, second);
        assert!(first.is_absolute());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&first).unwrap().permissions().mode() & 0o777,
                0o700
            );
        }
        let mut cmd = Command::new("unused");
        configure_worker_scratch(&mut cmd, &first);
        for key in ["TMPDIR", "TMP", "TEMP"] {
            assert!(cmd
                .get_envs()
                .any(|(name, value)| name == key && value == Some(first.as_os_str())));
        }
        let new_file = first.join("new/helper.py");
        assert_eq!(
            control_write_path(new_file.to_string_lossy().into_owned()).unwrap(),
            new_file.to_string_lossy().replace('\\', "/")
        );
        assert!(control_write_path("relative.py".into()).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&second, first.join("escape")).unwrap();
            let resolved = control_write_path(
                first
                    .join("escape/helper.py")
                    .to_string_lossy()
                    .into_owned(),
            )
            .unwrap();
            assert_eq!(resolved, second.join("helper.py").to_string_lossy());
            std::os::unix::fs::symlink(first.join("missing"), first.join("dangling")).unwrap();
            assert!(control_write_path(
                first
                    .join("dangling/helper.py")
                    .to_string_lossy()
                    .into_owned()
            )
            .is_err());
        }
        std::fs::remove_dir_all(first).unwrap();
        std::fs::remove_dir_all(second).unwrap();
    }

    #[test]
    fn closing_a_window_releases_ordinary_turns_and_owned_orchestration() {
        let mut inner = Inner::default();
        for (id, window) in [
            ("ordinary", "closing"),
            ("lead", "closing"),
            ("other", "open"),
        ] {
            inner.active.insert(
                id.into(),
                ActiveTurn {
                    window: window.into(),
                    cwd: format!("/{id}"),
                    app_allowed: false,
                },
            );
        }
        for (id, window) in [("lead", "closing"), ("other", "open")] {
            inner.grants.insert(
                id.into(),
                Grant {
                    window: window.into(),
                    session: id.into(),
                    cwd: format!("/{id}"),
                    token: id.into(),
                },
            );
        }
        inner.workers.insert("worker".into(), "lead".into());
        inner.workers.insert("other-worker".into(), "other".into());
        let (reply, response) = mpsc::channel();
        inner.pending.insert(
            "pending".into(),
            Pending {
                window: "closing".into(),
                reply,
            },
        );
        let (reply, other_response) = mpsc::channel();
        inner.pending.insert(
            "other-pending".into(),
            Pending {
                window: "open".into(),
                reply,
            },
        );

        assert_eq!(
            inner.close_window("closing"),
            ["lead", "ordinary", "worker"]
        );
        assert_eq!(inner.active.len(), 1);
        assert_eq!(inner.active["other"].window, "open");
        assert_eq!(inner.grants.len(), 1);
        assert!(inner.grants.contains_key("other"));
        assert_eq!(inner.workers.len(), 1);
        assert_eq!(inner.workers["other-worker"], "other");
        assert_eq!(response.try_recv().unwrap()["ok"], false);
        assert!(other_response.try_recv().is_err());
        assert!(inner.pending.contains_key("other-pending"));
        assert!(inner.close_window("closing").is_empty());
    }

    #[test]
    fn scopes_reject_escape_and_resolve_new_files() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(&root).unwrap();
        assert!(resolve_scope(&root, "../escape").is_err());
        assert!(resolve_scope(&root, "/absolute").is_err());
        assert!(control_scopes(
            root.to_string_lossy().into_owned(),
            vec!["../escape".into()]
        )
        .unwrap_err()
        .contains("Invalid write scope \"../escape\""));
        assert!(resolve_scope(&root, "src/new.ts")
            .unwrap()
            .ends_with("/src/new.ts"));
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(std::env::temp_dir(), root.join("outside")).unwrap();
            assert!(resolve_scope(&root, "outside/file").is_err());
        }
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn checkout_reservations_include_nested_folders() {
        assert!(paths_overlap("/repo", "/repo/src"));
        assert!(paths_overlap("/repo/src", "/repo"));
        assert!(!paths_overlap("/repo", "/repo2"));
    }

    #[test]
    fn canonical_session_id_strips_generation_suffixes() {
        assert_eq!(
            canonical_session_id("6e672e35-b91e-4596-bccd-0b1c41ffc66f#agy0"),
            "6e672e35-b91e-4596-bccd-0b1c41ffc66f"
        );
        assert_eq!(canonical_session_id("lead-1#0"), "lead-1");
        assert_eq!(canonical_session_id("plain-session"), "plain-session");
    }
}
