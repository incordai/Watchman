// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! THE ONE WAY AN AGENT'S MAILBOX CALLS A SERVICE, and the clock it waits by: a small trait each backend takes, so the unit
//! tests give them a scripted service and a clock that does not sleep.
//!
//! Called by `agent_email/internet.rs` (the internet mailbox service) and `agent_email/local.rs` (the Mailpit on this machine);
//! the real [`UreqHttp`] calls `ureq`, as `azure_devops.rs` and `attachment_read.rs` do (no other HTTP client is in this crate).

use serde_json::Value;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

/// How long one call may take before it is given up, in seconds.
const CALL_TIMEOUT_SECS: u64 = 20;
/// The name every call goes out under (a generic one: nothing about the owner).
const USER_AGENT: &str = "Watchman";
/// The most of an answer that is read, in bytes: a mail is read, not archived.
const REPLY_MAX_BYTES: u64 = 2_000_000;

/// One call of a service.
pub(crate) struct Request {
    pub(crate) method: &'static str,
    pub(crate) url: String,
    /// A bearer token, kept out of this type's `Debug` and out of every error.
    pub(crate) bearer: Option<String>,
    pub(crate) json: Option<Value>,
}

impl std::fmt::Debug for Request {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Request")
            .field("method", &self.method)
            .field("url", &self.url)
            .field("authorized", &self.bearer.is_some())
            .finish()
    }
}

/// What a service answered: its status (a 4xx or 5xx is an answer, not an error), its `ratelimit-policy` header if any, its body,
/// and the two headers Resend's pacing and quota are read from (`retry-after`, `x-resend-daily-quota`).
#[derive(Default)]
pub(crate) struct Reply {
    pub(crate) status: u16,
    pub(crate) rate_limit_policy: Option<String>,
    pub(crate) body: String,
    pub(crate) retry_after: Option<String>,
    pub(crate) daily_quota: Option<String>,
}

impl Reply {
    /// The body as JSON; `Null` when it is empty or not JSON.
    pub(crate) fn json(&self) -> Value {
        serde_json::from_str(&self.body).unwrap_or(Value::Null)
    }
}

pub(crate) trait Http: Send + Sync {
    /// `Err` only when no answer came at all (no connection, a timeout).
    fn send(&self, request: &Request) -> Result<Reply, String>;
}

/// The real thing: `ureq`.
pub(crate) struct UreqHttp;

impl Http for UreqHttp {
    fn send(&self, request: &Request) -> Result<Reply, String> {
        // A User-Agent always: Resend refuses a call without one (403, code 1010).
        let mut call = ureq::request(request.method, &request.url)
            .timeout(Duration::from_secs(CALL_TIMEOUT_SECS))
            .set("accept", "application/json")
            .set("user-agent", USER_AGENT);
        if let Some(token) = &request.bearer {
            call = call.set("authorization", &format!("Bearer {token}"));
        }
        let result = match &request.json {
            Some(body) => call
                .set("content-type", "application/json")
                .send_string(&body.to_string()),
            None => call.call(),
        };
        let response = match result {
            Ok(response) | Err(ureq::Error::Status(_, response)) => response,
            Err(ureq::Error::Transport(error)) => {
                return Err(format!(
                    "no answer from the mailbox service: {}",
                    error.kind()
                ))
            }
        };
        let status = response.status();
        let rate_limit_policy = response.header("ratelimit-policy").map(str::to_string);
        let retry_after = response.header("retry-after").map(str::to_string);
        let daily_quota = response.header("x-resend-daily-quota").map(str::to_string);
        let mut body = String::new();
        std::io::Read::read_to_string(
            &mut std::io::Read::take(response.into_reader(), REPLY_MAX_BYTES),
            &mut body,
        )
        .map_err(|error| {
            format!(
                "the mailbox service's answer could not be read: {}",
                error.kind()
            )
        })?;
        Ok(Reply {
            status,
            rate_limit_policy,
            body,
            retry_after,
            daily_quota,
        })
    }
}

/// Time, and waiting, in milliseconds.
pub(crate) trait Clock: Send + Sync {
    fn now_ms(&self) -> u64;
    fn sleep_ms(&self, ms: u64);
}

/// The real clock: milliseconds since the first time it was asked.
pub(crate) struct SystemClock;

impl Clock for SystemClock {
    fn now_ms(&self) -> u64 {
        static START: OnceLock<Instant> = OnceLock::new();
        u64::try_from(START.get_or_init(Instant::now).elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    fn sleep_ms(&self, ms: u64) {
        std::thread::sleep(Duration::from_millis(ms));
    }
}
