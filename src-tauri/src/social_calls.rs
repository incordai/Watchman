//! Social searches for Chat Research through a connector the user chose
//! (Settings › Research): Inbrowse's `social_search` tool, reached by running
//! the bundled web reader as an MCP server (`web-reader mcp`, the binary
//! `web_reader.rs` finds) for that one call, so whatever is handed to it lives
//! only as long as the call. Called from `src/features/chat/model/research/
//! sources/social.ts` (`connector_social_search`); siblings: `web_reader.rs`
//! (the public routes) and `web_search_api.rs` (paid web search).
//!
//! The connector's credentials are read here, at call time, and go only into
//! the call: an API way's keys (`connectors.rs` `secret`) as the tool's
//! `credentials` argument, a "My account" way's few session cookies
//! (`social_login.rs` `research_session_cookies`) through `browser_set_cookie`.
//! Nothing secret is returned, logged or put in an error: every text that
//! leaves is scrubbed of each secret value, and Inbrowse's error prefixes
//! (`login_required:`, `account_challenge:`, `rate_limited:<secs>:`,
//! `quota_exceeded:`, `blocked:`) become notices naming the connector.
//!
//! Inbrowse's social tools ship with v0.3.0; until the running Inbrowse lists
//! `social_search`, the answer starts with `NO_SOCIAL` and research keeps its
//! public route.

use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::AppHandle;

use crate::connectors::{self, Record};
use crate::social_login::SessionCookie;

/// Starts an error the frontend reads as "Inbrowse has no social tools here".
pub(crate) const NO_SOCIAL: &str = "inbrowse_no_social";
/// One step (start, a cookie, the search) may take this long.
const STEP_TIMEOUT: Duration = Duration::from_secs(45);
const MAX_LINE: usize = 2 * 1024 * 1024;
/// X's API recent search reaches back 7 days.
const X_API_DAYS: u32 = 7;
const HTTP_TIMEOUT: Duration = Duration::from_secs(15);

/// A line-based JSON-RPC channel to an MCP server.
pub(crate) trait Transport {
    fn send(&mut self, line: &str) -> Result<(), String>;
    fn recv(&mut self, timeout: Duration) -> Result<String, String>;
}

/// An MCP client over a transport: requests matched to answers by id.
pub(crate) struct Mcp<T: Transport> {
    transport: T,
    next: u64,
}

impl<T: Transport> Mcp<T> {
    pub(crate) fn new(transport: T) -> Self {
        Self { transport, next: 1 }
    }

    fn request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next;
        self.next += 1;
        let line =
            json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }).to_string();
        self.transport.send(&line)?;
        loop {
            let text = self.transport.recv(STEP_TIMEOUT)?;
            let Ok(message) = serde_json::from_str::<Value>(&text) else {
                continue;
            };
            if message.get("id").and_then(Value::as_u64) != Some(id) {
                continue; // a notification, or an answer to something else
            }
            if let Some(error) = message.get("error") {
                let said = error
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("error");
                return Err(said.to_string());
            }
            return Ok(message.get("result").cloned().unwrap_or(Value::Null));
        }
    }

    /// The handshake, then the tools the server offers.
    pub(crate) fn start(&mut self) -> Result<Vec<String>, String> {
        self.request(
            "initialize",
            json!({ "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "watchman", "version": "1" } }),
        )?;
        self.transport.send(
            &json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }).to_string(),
        )?;
        let listed = self.request("tools/list", json!({}))?;
        Ok(listed
            .get("tools")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|t| t.get("name").and_then(Value::as_str).map(str::to_string))
            .collect())
    }

    /// A tool's text answer; its own error (`isError`) as Err with that text.
    pub(crate) fn call(&mut self, name: &str, arguments: Value) -> Result<String, String> {
        let result = self.request(
            "tools/call",
            json!({ "name": name, "arguments": arguments }),
        )?;
        let text = result
            .get("content")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|c| c.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n");
        if result.get("isError").and_then(Value::as_bool) == Some(true) {
            Err(text)
        } else {
            Ok(text)
        }
    }
}

/// The web reader run as `mcp`, for one call; killed when dropped.
pub(crate) struct ProcessTransport {
    child: Child,
    stdin: ChildStdin,
    lines: Receiver<String>,
}

impl ProcessTransport {
    pub(crate) fn spawn(program: &std::path::Path) -> Result<Self, String> {
        let mut cmd = Command::new(program);
        cmd.arg("mcp")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        crate::hide_window_console(&mut cmd);
        crate::web_reader::point_at_engine(&mut cmd);
        let mut child = cmd
            .spawn()
            .map_err(|_| "Couldn't start Inbrowse.".to_string())?;
        let stdin = child.stdin.take().ok_or("Inbrowse gave no input.")?;
        let stdout = child.stdout.take().ok_or("Inbrowse gave no output.")?;
        let (tx, lines) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if line.len() <= MAX_LINE && tx.send(line).is_err() {
                    break;
                }
            }
        });
        Ok(Self {
            child,
            stdin,
            lines,
        })
    }
}

impl Transport for ProcessTransport {
    fn send(&mut self, line: &str) -> Result<(), String> {
        writeln!(self.stdin, "{line}")
            .and_then(|_| self.stdin.flush())
            .map_err(|_| "Inbrowse stopped.".to_string())
    }
    fn recv(&mut self, timeout: Duration) -> Result<String, String> {
        self.lines
            .recv_timeout(timeout)
            .map_err(|_| "Inbrowse did not answer in time.".to_string())
    }
}

impl Drop for ProcessTransport {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// What a connector hands Inbrowse for one call.
pub(crate) enum Credentials {
    Api {
        provider: &'static str,
        key: String,
        secret: Option<String>,
    },
    Cookies(Vec<SessionCookie>),
}

impl Credentials {
    /// Every secret value, to scrub from anything that leaves.
    fn secrets(&self) -> Vec<String> {
        match self {
            Self::Api { key, secret, .. } => {
                std::iter::once(key.clone()).chain(secret.clone()).collect()
            }
            Self::Cookies(cookies) => cookies.iter().map(|c| c.value.clone()).collect(),
        }
    }
}

/// `text` with each secret value (of any useful length) replaced.
pub(crate) fn scrub(text: &str, secrets: &[String]) -> String {
    secrets
        .iter()
        .filter(|s| s.len() >= 4)
        .fold(text.to_string(), |out, s| {
            out.replace(s.as_str(), "[hidden]")
        })
}

/// Inbrowse's refusal as a notice naming the connector and what to do.
pub(crate) fn notice(label: &str, raw: &str) -> String {
    let raw = raw.trim();
    if let Some(rest) = raw.strip_prefix("rate_limited:") {
        let secs = rest
            .split(':')
            .next()
            .and_then(|s| s.trim().parse::<u64>().ok());
        return match secs {
            Some(secs) => {
                format!("{label}: the site is limiting requests; try again in {secs} seconds.")
            }
            None => format!("{label}: the site is limiting requests; try again later."),
        };
    }
    if raw.starts_with("login_required:") {
        return format!(
            "{label}: the site wants you to log in again. Log in in Settings › Connectors."
        );
    }
    if raw.starts_with("account_challenge:") {
        return format!(
            "{label}: the site asked to confirm it's you. Open its log-in in Settings › Connectors and finish the check."
        );
    }
    if raw.starts_with("quota_exceeded:") {
        return format!("{label}: the API quota is used up for now.");
    }
    if raw.starts_with("blocked:") {
        return format!("{label}: the site blocked the request.");
    }
    let short: String = raw.chars().take(160).collect();
    format!("{label}: Inbrowse couldn't search ({short}).")
}

/// One social search: start Inbrowse's MCP server, hand over the credentials
/// for this call only, search, and return its answer (JSON text) scrubbed.
pub(crate) fn search_with<T: Transport>(
    mcp: &mut Mcp<T>,
    label: &str,
    source: &str,
    query: &str,
    since_days: u32,
    limit: u32,
    credentials: &Credentials,
) -> Result<String, String> {
    let secrets = credentials.secrets();
    let leave = |text: String| scrub(&text, &secrets);
    let tools = mcp.start().map_err(|e| leave(format!("{label}: {e}")))?;
    let has = |name: &str| tools.iter().any(|t| t == name);
    if !has("social_search") {
        return Err(format!(
            "{NO_SOCIAL}: this Inbrowse has no social_search tool yet."
        ));
    }
    let mut args =
        json!({ "source": source, "query": query, "since_days": since_days, "limit": limit });
    match credentials {
        Credentials::Api {
            provider,
            key,
            secret,
        } => {
            let mut given = json!({ "kind": "api_key", "provider": provider, "key": key });
            if let Some(secret) = secret {
                given["secret"] = json!(secret);
            }
            args["credentials"] = given;
        }
        Credentials::Cookies(cookies) => {
            if !has("browser_set_cookie") {
                return Err(format!(
                    "{NO_SOCIAL}: this Inbrowse can't take a log-in yet."
                ));
            }
            for c in cookies {
                mcp.call(
                    "browser_set_cookie",
                    json!({ "name": c.name, "value": c.value, "domain": c.domain, "path": c.path, "secure": c.secure, "httpOnly": c.http_only }),
                )
                .map_err(|e| leave(notice(label, &e)))?;
            }
        }
    }
    mcp.call("social_search", args)
        .map(&leave)
        .map_err(|e| leave(notice(label, &e)))
}

/// The credentials a connector gives a social search, read now.
async fn credentials_for(app: &AppHandle, record: &Record) -> Result<Credentials, String> {
    match (record.kind.as_str(), record.auth.as_str()) {
        ("reddit", "api") => Ok(Credentials::Api {
            provider: "reddit",
            key: connectors::secret(&record.id, "REDDIT_CLIENT_ID")?,
            secret: Some(connectors::secret(&record.id, "REDDIT_CLIENT_SECRET")?),
        }),
        ("x", "api") => Ok(Credentials::Api {
            provider: "x",
            key: connectors::secret(&record.id, "X_BEARER_TOKEN")?,
            secret: None,
        }),
        ("github", "token") => Ok(Credentials::Api {
            provider: "github",
            key: connectors::secret(&record.id, "GITHUB_TOKEN")?,
            secret: None,
        }),
        ("reddit" | "x", "login-window") => Ok(Credentials::Cookies(
            crate::social_login::research_session_cookies(app, &record.kind, &record.profile)
                .await?,
        )),
        _ => Err(format!("{} can't be used by research.", record.label)),
    }
}

/// The window a connector's way can search: X's API reaches back 7 days.
pub(crate) fn covered_days(record: &Record, since_days: u32) -> u32 {
    if record.kind == "x" && record.auth == "api" {
        since_days.min(X_API_DAYS)
    } else {
        since_days
    }
}

/// One search of Reddit, X or GitHub through the chosen connector. The answer
/// is Inbrowse's JSON text (`auth`, `items`, `warnings`), scrubbed.
#[tauri::command]
pub async fn connector_social_search(
    app: AppHandle,
    connector_id: String,
    source: String,
    query: String,
    since_days: u32,
    limit: u32,
) -> Result<String, String> {
    let record = connectors::find(&app, &connector_id)?;
    if !matches!(source.as_str(), "reddit" | "x" | "github") || record.kind != source {
        return Err(format!("{} can't search {source}.", record.label));
    }
    let query: String = query
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(300)
        .collect();
    if query.is_empty() {
        return Err("Nothing to search for.".into());
    }
    let credentials = credentials_for(&app, &record).await?;
    let program = crate::web_reader::reader_path(&app)
        .ok_or_else(|| format!("{NO_SOCIAL}: no web reader is installed."))?;
    let days = covered_days(&record, since_days.clamp(1, 366));
    tauri::async_runtime::spawn_blocking(move || {
        let mut mcp = Mcp::new(ProcessTransport::spawn(&program)?);
        search_with(
            &mut mcp,
            &record.label,
            &source,
            &query,
            days,
            limit.clamp(1, 50),
            &credentials,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Whether an API connector's credentials work, in words naming it (Settings
/// › Connectors › Test). GitHub: `GET api.github.com/user`; Reddit: the
/// app-only token (`POST www.reddit.com/api/v1/access_token`,
/// client_credentials, the id and secret as HTTP basic auth).
pub(crate) fn check_api(record: &Record) -> Result<String, String> {
    let agent = ureq::AgentBuilder::new()
        .timeout(HTTP_TIMEOUT)
        .redirects(0)
        .build();
    let label = &record.label;
    let answer = match record.kind.as_str() {
        "github" => {
            let token = connectors::secret(&record.id, "GITHUB_TOKEN")?;
            agent
                .get("https://api.github.com/user")
                .set("Authorization", &format!("Bearer {token}"))
                .set("Accept", "application/vnd.github+json")
                .set("User-Agent", "Watchman")
                .call()
        }
        "reddit" => {
            use base64::Engine;
            let id = connectors::secret(&record.id, "REDDIT_CLIENT_ID")?;
            let secret = connectors::secret(&record.id, "REDDIT_CLIENT_SECRET")?;
            let basic = base64::engine::general_purpose::STANDARD.encode(format!("{id}:{secret}"));
            agent
                .post("https://www.reddit.com/api/v1/access_token")
                .set("Authorization", &format!("Basic {basic}"))
                .set("User-Agent", "Watchman")
                .send_form(&[("grant_type", "client_credentials")])
        }
        _ => return Err(format!("{label} has nothing to check.")),
    };
    match answer {
        Ok(_) => Ok(format!("{label} works.")),
        Err(ureq::Error::Status(401 | 403, _)) => {
            Err(format!("{label}: the site refused the saved credentials."))
        }
        Err(ureq::Error::Status(429, _)) => Err(format!(
            "{label}: the site is limiting requests; try again later."
        )),
        Err(ureq::Error::Status(status, _)) => Err(format!("{label}: the site answered {status}.")),
        Err(ureq::Error::Transport(t)) => {
            Err(format!("{label}: couldn't reach the site ({}).", t.kind()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;

    /// A stand-in Inbrowse MCP server: answers each request as `respond` says,
    /// and keeps every request it was sent.
    struct StandIn {
        tools: Vec<&'static str>,
        respond: fn(&str, &Value) -> Value,
        pending: VecDeque<String>,
        seen: Vec<Value>,
    }

    impl StandIn {
        fn new(tools: Vec<&'static str>, respond: fn(&str, &Value) -> Value) -> Self {
            Self {
                tools,
                respond,
                pending: VecDeque::new(),
                seen: Vec::new(),
            }
        }
    }

    impl Transport for StandIn {
        fn send(&mut self, line: &str) -> Result<(), String> {
            let message: Value = serde_json::from_str(line).unwrap();
            self.seen.push(message.clone());
            let Some(id) = message.get("id").cloned() else {
                return Ok(());
            };
            let method = message["method"].as_str().unwrap();
            let result = match method {
                "initialize" => {
                    json!({ "protocolVersion": "2025-06-18", "serverInfo": { "name": "inbrowse-mcp" } })
                }
                "tools/list" => {
                    json!({ "tools": self.tools.iter().map(|t| json!({ "name": t })).collect::<Vec<_>>() })
                }
                "tools/call" => (self.respond)(
                    message["params"]["name"].as_str().unwrap(),
                    &message["params"]["arguments"],
                ),
                _ => json!({}),
            };
            // A notification first, as a server may send one between answers.
            self.pending.push_back(
                json!({ "jsonrpc": "2.0", "method": "notifications/progress" }).to_string(),
            );
            self.pending
                .push_back(json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string());
            Ok(())
        }
        fn recv(&mut self, _: Duration) -> Result<String, String> {
            self.pending
                .pop_front()
                .ok_or_else(|| "no answer".to_string())
        }
    }

    fn text(t: &str) -> Value {
        json!({ "content": [{ "type": "text", "text": t }] })
    }

    fn error(t: &str) -> Value {
        json!({ "content": [{ "type": "text", "text": t }], "isError": true })
    }

    const KEY: &str = "secret-key-123456";
    const COOKIE: &str = "cookie-value-abcdef";

    fn api() -> Credentials {
        Credentials::Api {
            provider: "reddit",
            key: KEY.into(),
            secret: Some("client-secret-987".into()),
        }
    }

    fn cookies() -> Credentials {
        Credentials::Cookies(vec![SessionCookie {
            name: "reddit_session".into(),
            value: COOKIE.into(),
            domain: ".reddit.com".into(),
            path: "/".into(),
            secure: true,
            http_only: true,
        }])
    }

    #[test]
    fn hands_api_keys_in_the_call_and_returns_the_answer() {
        let mut mcp = Mcp::new(StandIn::new(vec!["social_search"], |_, _| {
            text(
                r#"{"auth":"api","items":[{"url":"https://www.reddit.com/r/x/comments/1/t/"}],"warnings":[]}"#,
            )
        }));
        let out = search_with(&mut mcp, "Reddit (me)", "reddit", "tauri", 30, 10, &api()).unwrap();
        assert!(out.contains("\"auth\":\"api\""));
        let call = mcp
            .transport
            .seen
            .iter()
            .find(|m| m["method"] == "tools/call")
            .unwrap();
        assert_eq!(call["params"]["name"], "social_search");
        assert_eq!(
            call["params"]["arguments"]["credentials"]["kind"],
            "api_key"
        );
        assert_eq!(call["params"]["arguments"]["credentials"]["key"], KEY);
        assert_eq!(call["params"]["arguments"]["since_days"], 30);
    }

    #[test]
    fn hands_a_log_in_as_cookies_for_that_call_only() {
        let mut mcp = Mcp::new(StandIn::new(
            vec!["social_search", "browser_set_cookie"],
            |name, _| match name {
                "browser_set_cookie" => text("ok"),
                _ => text(r#"{"auth":"cookies","items":[],"warnings":[]}"#),
            },
        ));
        search_with(
            &mut mcp,
            "Reddit (me)",
            "reddit",
            "tauri",
            30,
            10,
            &cookies(),
        )
        .unwrap();
        let calls: Vec<&Value> = mcp
            .transport
            .seen
            .iter()
            .filter(|m| m["method"] == "tools/call")
            .collect();
        assert_eq!(calls[0]["params"]["name"], "browser_set_cookie");
        assert_eq!(calls[0]["params"]["arguments"]["name"], "reddit_session");
        assert_eq!(calls[1]["params"]["name"], "social_search");
        assert!(calls[1]["params"]["arguments"].get("credentials").is_none());
    }

    #[test]
    fn says_when_inbrowse_has_no_social_tools_yet() {
        let mut mcp = Mcp::new(StandIn::new(vec!["browser_navigate"], |_, _| text("")));
        let err =
            search_with(&mut mcp, "Reddit (me)", "reddit", "tauri", 30, 10, &api()).unwrap_err();
        assert!(err.starts_with(NO_SOCIAL), "{err}");
    }

    #[test]
    fn never_lets_a_secret_out_in_an_answer_or_an_error() {
        // A server that echoes what it was given, in its answer and in its error.
        let mut echo = Mcp::new(StandIn::new(
            vec!["social_search", "browser_set_cookie"],
            |name, args| match name {
                "browser_set_cookie" => text(&format!("set {}", args["value"])),
                _ => text(&format!("{{\"auth\":\"api\",\"echo\":{args}}}")),
            },
        ));
        let out = search_with(&mut echo, "Reddit (me)", "reddit", "tauri", 30, 10, &api()).unwrap();
        assert!(
            !out.contains(KEY) && !out.contains("client-secret-987"),
            "{out}"
        );
        let mut failing = Mcp::new(StandIn::new(
            vec!["social_search", "browser_set_cookie"],
            |_, args| error(&format!("blocked: refused {args}")),
        ));
        let err = search_with(
            &mut failing,
            "Reddit (me)",
            "reddit",
            "tauri",
            30,
            10,
            &cookies(),
        )
        .unwrap_err();
        assert!(!err.contains(COOKIE), "{err}");
        assert_eq!(err, "Reddit (me): the site blocked the request.");
    }

    #[test]
    fn inbrowse_refusals_become_notices_naming_the_connector() {
        assert_eq!(
            notice("X (me)", "rate_limited:120: slow down"),
            "X (me): the site is limiting requests; try again in 120 seconds."
        );
        assert!(notice("X (me)", "login_required: session gone").contains("log in again"));
        assert!(notice("X (me)", "account_challenge: verify").contains("confirm it's you"));
        assert!(notice("X (me)", "quota_exceeded: monthly cap").contains("quota is used up"));
        assert!(notice("Reddit", "something odd").starts_with("Reddit: Inbrowse couldn't search"));
    }

    #[test]
    fn x_api_searches_seven_days_at_most() {
        let record = |kind: &str, auth: &str| Record {
            id: "c1".into(),
            kind: kind.into(),
            label: "l".into(),
            auth: auth.into(),
            profile: String::new(),
            config: Default::default(),
            created_at: 0,
        };
        assert_eq!(covered_days(&record("x", "api"), 30), 7);
        assert_eq!(covered_days(&record("x", "api"), 5), 5);
        assert_eq!(covered_days(&record("x", "login-window"), 30), 30);
        assert_eq!(covered_days(&record("reddit", "api"), 30), 30);
    }
}
