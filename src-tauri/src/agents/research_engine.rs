// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! RESEARCH'S KEYS AND ACCESS, KEPT IN THE ENGINE (the owner, 2026-11-17: the memory engine serves research to
//! Insi, every agent and Watchman, even with Watchman closed, so it cannot ask Watchman's credential store; owner
//! decision B: X is read through the X connector's access kept in the engine). Settings › Research saves keys and
//! picks connectors here as before (`provider_keys.rs`, `connectors.rs`, `social_login.rs`); this command copies
//! them into the engine (`POST /v1/memory/research/keys`, Inmem `agents/research/keys.rs`), which keeps them the way
//! plugin keys are kept: never answered, logged or synced, and each sent only to its own service.
//!
//! What it sends, every name each time (a value, or null to remove the engine's copy): the research keys
//! (Semantic Scholar, OpenAlex), each paid web search's key and Google's engine id, the GitHub sign-in of the
//! GitHub connector Settings › Research picked (else the first GitHub token connector), and the X connector's
//! access: an API connector's bearer token, or a "My account" connector's few session cookies (`auth_token`,
//! `ct0`). A value that cannot be read now (the credential store locked, an X log-in to redo) is left out, so the
//! engine keeps what it had, and the reason is said without the value. Values go from the store into the request
//! body only: never back to the frontend, into a log or into an error.

use serde::Serialize;
use serde_json::{json, Map, Value};
use tauri::AppHandle;

use crate::connectors::{self, Record};
use crate::social_login::SessionCookie;

/// Each research key the engine keeps: its name there, the `provider_keys.rs` store Settings saves it under, and
/// the variable it is saved as. Paid web search stores are `search-<id>`, research sources' `research-<id>`.
pub(crate) const SAVED_KEYS: [(&str, &str, &str); 10] = [
    (
        "semantic_scholar",
        "research-semantic-scholar",
        "SEMANTIC_SCHOLAR_API_KEY",
    ),
    ("openalex", "research-openalex", "OPENALEX_API_KEY"),
    ("perplexity", "search-perplexity", "PERPLEXITY_API_KEY"),
    ("exa", "search-exa", "EXA_API_KEY"),
    ("google", "search-google", "GOOGLE_SEARCH_API_KEY"),
    (
        "google_engine_id",
        "search-google",
        "GOOGLE_SEARCH_ENGINE_ID",
    ),
    ("brave", "search-brave", "BRAVE_SEARCH_API_KEY"),
    ("tavily", "search-tavily", "TAVILY_API_KEY"),
    ("serpapi", "search-serpapi", "SERPAPI_API_KEY"),
    ("jina", "search-jina", "JINA_API_KEY"),
];

/// The variables a `research-*` or `search-*` store takes (`provider_keys.rs` key_names), or None for a store
/// research does not keep.
pub(crate) fn store_names(store: &str) -> Option<Vec<&'static str>> {
    let names: Vec<&'static str> = SAVED_KEYS
        .iter()
        .filter(|(_, saved_in, _)| *saved_in == store)
        .map(|(_, _, name)| *name)
        .collect();
    (!names.is_empty()).then_some(names)
}

const KEYS_PATH: &str = "/v1/memory/research/keys";
const POST_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

/// The connector-held access, read for one sync: each a value, `None` (nothing saved: remove it from the
/// engine), or `Err` (unreadable now: leave the engine's copy).
pub(crate) struct Access {
    pub github_token: Result<Option<String>, String>,
    pub x_bearer_token: Result<Option<String>, String>,
    pub x_session: Result<Option<Vec<SessionCookie>>, String>,
}

/// What one sync did, in words with no value in them.
#[derive(Debug, Default, Serialize, PartialEq)]
pub struct SyncReport {
    /// The names sent with a value.
    pub saved: Vec<String>,
    /// The names sent as removed.
    pub removed: Vec<String>,
    /// What could not be read, and so was left as the engine had it.
    pub left: Vec<String>,
}

fn cookie_json(c: &SessionCookie) -> Value {
    json!({ "name": c.name, "value": c.value, "domain": c.domain, "path": c.path, "secure": c.secure, "httpOnly": c.http_only })
}

/// Reads one saved API key for `(store, var)` from the OS credential store.
pub(crate) type KeyLookup<'a> = &'a dyn Fn(&str, &str) -> Result<Option<String>, String>;

/// The body for the engine and what it says, from `saved` (a store and a variable → the saved value) and the
/// connectors' `access`. Pure, so the test can hold it.
pub(crate) fn body(
    saved: KeyLookup<'_>,
    access: Access,
) -> (Map<String, Value>, SyncReport) {
    let mut out = Map::new();
    let mut report = SyncReport::default();
    let mut put = |name: &str, value: Result<Option<Value>, String>| match value {
        Ok(Some(v)) => {
            out.insert(name.to_string(), v);
            report.saved.push(name.to_string());
        }
        Ok(None) => {
            out.insert(name.to_string(), Value::Null);
            report.removed.push(name.to_string());
        }
        Err(why) => report.left.push(format!("{name}: {why}")),
    };
    for (name, store, variable) in SAVED_KEYS {
        let value =
            saved(store, variable).map(|v| v.filter(|s| !s.trim().is_empty()).map(Value::String));
        put(name, value);
    }
    put(
        "github_token",
        access.github_token.map(|v| v.map(Value::String)),
    );
    put(
        "x_bearer_token",
        access.x_bearer_token.map(|v| v.map(Value::String)),
    );
    put(
        "x_session",
        access.x_session.map(|v| {
            v.filter(|c| !c.is_empty())
                .map(|c| Value::Array(c.iter().map(cookie_json).collect()))
        }),
    );
    (out, report)
}

/// The GitHub connector research signs in with: the one picked, else the first GitHub token connector.
fn github_connector(all: &[Record], picked: Option<&str>) -> Option<Record> {
    let tokens: Vec<&Record> = all
        .iter()
        .filter(|c| c.kind == "github" && c.auth == "token")
        .collect();
    tokens
        .iter()
        .find(|c| Some(c.id.as_str()) == picked)
        .or_else(|| tokens.first())
        .map(|c| (*c).clone())
}

/// The X connector picked, if it is still one.
fn x_connector(all: &[Record], picked: Option<&str>) -> Option<Record> {
    let picked = picked?;
    all.iter()
        .find(|c| c.id == picked && c.kind == "x")
        .cloned()
}

/// Reads the connectors' access now.
async fn access(app: &AppHandle, github_id: Option<&str>, x_id: Option<&str>) -> Access {
    let all = match connectors::all(app) {
        Ok(all) => all,
        Err(why) => {
            return Access {
                github_token: Err(why.clone()),
                x_bearer_token: Err(why.clone()),
                x_session: Err(why),
            }
        }
    };
    let github_token = match github_connector(&all, github_id) {
        Some(record) => connectors::secret(&record.id, "GITHUB_TOKEN").map(Some),
        None => Ok(None),
    };
    let (x_bearer_token, x_session) = match x_connector(&all, x_id) {
        Some(record) if record.auth == "api" => (
            connectors::secret(&record.id, "X_BEARER_TOKEN").map(Some),
            Ok(None),
        ),
        Some(record) if record.auth == "login-window" => (
            Ok(None),
            crate::social_login::research_session_cookies(app, &record.kind, &record.profile)
                .await
                .map(Some),
        ),
        _ => (Ok(None), Ok(None)),
    };
    Access {
        github_token,
        x_bearer_token,
        x_session,
    }
}

/// Sends `body` to the engine; an error names the status or the kind of failure, never the body.
fn post(body: &Map<String, Value>) -> Result<(), String> {
    post_secret_body(KEYS_PATH, &Value::Object(body.clone()), "research's keys")
}

/// The header the owner app's key travels in (engine `api/baseline_api.rs` OWNER_KEY_HEADER).
const OWNER_KEY_HEADER: &str = "x-incord-owner-key";

/// Sends a body holding secrets to the engine at `path`, with the engine's key and the owner app's (the engine sets a
/// project's secrets for Watchman alone, never for an agent's own call: engine `api/secrets_api.rs`); an error names `what`,
/// the status or the kind of failure, never the body. The one way Watchman hands the engine a secret: research's keys
/// ([`post`]) and a project's secrets for the engine's redaction (`project_secrets.rs` share).
pub(crate) fn post_secret_body(path: &str, body: &Value, what: &str) -> Result<(), String> {
    let url = format!("{}{path}", crate::runtime::engine::default_origin());
    let mut request = ureq::post(&url)
        .timeout(POST_TIMEOUT)
        .set("content-type", "application/json");
    // An engine that has not written the key yet refuses the call, and the caller logs it.
    if let Ok(key) = crate::memory_engine::engine_owner_key() {
        request = request.set(OWNER_KEY_HEADER, &key);
    }
    match crate::runtime::engine::with_key(request, crate::runtime::engine::engine_key())
        .send_string(&body.to_string())
    {
        Ok(_) => Ok(()),
        Err(ureq::Error::Status(status, _)) => Err(format!(
            "the memory engine refused {what} ({status})"
        )),
        Err(ureq::Error::Transport(t)) => {
            Err(format!("couldn't reach the memory engine ({})", t.kind()))
        }
    }
}

/// Copies research's keys and the picked connectors' access into the engine (Settings › Research calls it when
/// they change, and Watchman once at start). What was sent, removed or left, by name only.
#[tauri::command]
pub async fn research_engine_sync(
    app: AppHandle,
    github_connector_id: Option<String>,
    x_connector_id: Option<String>,
) -> Result<SyncReport, String> {
    let access = access(
        &app,
        github_connector_id.as_deref(),
        x_connector_id.as_deref(),
    )
    .await;
    tauri::async_runtime::spawn_blocking(move || {
        let (body, report) = body(
            &|store, name| crate::provider_keys::saved_key(store, name),
            access,
        );
        post(&body)?;
        Ok(report)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "saved-key-123456";
    const COOKIE: &str = "cookie-value-abcdef";

    fn cookie() -> SessionCookie {
        SessionCookie {
            name: "auth_token".into(),
            value: COOKIE.into(),
            domain: ".x.com".into(),
            path: "/".into(),
            secure: true,
            http_only: true,
        }
    }

    /// The owner, 2026-11-17. Fails if a saved key or the X access does not reach the engine under its name, a
    /// key that is gone is not removed there, or one that can't be read now is removed instead of left.
    #[test]
    fn sends_every_name_with_its_value_or_null_and_leaves_what_cannot_be_read() {
        let saved = |store: &str, name: &str| -> Result<Option<String>, String> {
            match (store, name) {
                ("search-brave", "BRAVE_SEARCH_API_KEY") => Ok(Some(KEY.into())),
                ("research-openalex", _) => {
                    Err("The system credential store could not be read.".into())
                }
                _ => Ok(None),
            }
        };
        let (body, report) = body(
            &saved,
            Access {
                github_token: Ok(Some("gh-token-123456".into())),
                x_bearer_token: Ok(None),
                x_session: Ok(Some(vec![cookie()])),
            },
        );
        assert_eq!(body["brave"], KEY);
        assert_eq!(body["github_token"], "gh-token-123456");
        assert_eq!(body["semantic_scholar"], Value::Null);
        assert_eq!(body["x_bearer_token"], Value::Null);
        assert_eq!(body["x_session"][0]["name"], "auth_token");
        assert_eq!(body["x_session"][0]["httpOnly"], true);
        assert!(
            !body.contains_key("openalex"),
            "an unreadable key is left as the engine has it"
        );
        assert!(report.left[0].starts_with("openalex: "));
        assert!(
            report.saved.contains(&"brave".to_string())
                && report.removed.contains(&"jina".to_string())
        );
        // Every name the engine takes is sent or said.
        assert_eq!(body.len() + report.left.len(), SAVED_KEYS.len() + 3);
    }

    /// Fails if a value can reach what the frontend is given.
    #[test]
    fn the_report_names_keys_never_values() {
        let saved = |_: &str, _: &str| -> Result<Option<String>, String> { Ok(Some(KEY.into())) };
        let (_, report) = body(
            &saved,
            Access {
                github_token: Err(
                    "This connector's saved sign-in is missing. Remove it and add it again.".into(),
                ),
                x_bearer_token: Ok(Some(KEY.into())),
                x_session: Ok(None),
            },
        );
        let said = serde_json::to_string(&report).unwrap();
        assert!(!said.contains(KEY) && !said.contains(COOKIE), "{said}");
    }

    #[test]
    fn keeps_each_store_to_its_own_variables() {
        assert_eq!(store_names("search-exa").unwrap(), ["EXA_API_KEY"]);
        assert_eq!(
            store_names("search-google").unwrap(),
            ["GOOGLE_SEARCH_API_KEY", "GOOGLE_SEARCH_ENGINE_ID"]
        );
        assert_eq!(
            store_names("research-semantic-scholar").unwrap(),
            ["SEMANTIC_SCHOLAR_API_KEY"]
        );
        for none in ["search-nope", "research-arxiv", "research-npm", "grok"] {
            assert!(store_names(none).is_none(), "{none}");
        }
    }

    #[test]
    fn signs_in_to_github_with_the_picked_connector_else_the_first_token_one() {
        let record = |id: &str, kind: &str, auth: &str| Record {
            id: id.into(),
            kind: kind.into(),
            label: id.into(),
            auth: auth.into(),
            profile: String::new(),
            config: Default::default(),
            created_at: 0,
        };
        let all = vec![
            record("x1", "x", "api"),
            record("g1", "github", "token"),
            record("g2", "github", "token"),
        ];
        assert_eq!(github_connector(&all, Some("g2")).unwrap().id, "g2");
        assert_eq!(github_connector(&all, None).unwrap().id, "g1");
        assert_eq!(x_connector(&all, Some("x1")).unwrap().id, "x1");
        assert!(x_connector(&all, Some("g1")).is_none());
        assert!(x_connector(&all, None).is_none());
    }
}
