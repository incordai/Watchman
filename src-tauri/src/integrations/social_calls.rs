// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Settings › Connectors › Test for a research connector's API way: whether
//! the saved credentials work, said in words naming the connector
//! (`connectors.rs` connector_test).
//!
//! The social searches themselves are the memory engine's now (the owner,
//! 2026-11-17: one research for Insi, every agent and Watchman, even with
//! Watchman closed): it reads X through Inbrowse's `social_search` with the X
//! connector's access `research_engine.rs` copies into it, and Reddit and
//! GitHub on their public routes (GitHub with the connector's token). The
//! per-call Inbrowse MCP client that searched from here went with that move.
//!
//! The credentials are read here at call time and go only into the check's
//! request: never back to the frontend, into a log or into an error (errors
//! are built from the HTTP status and the transport error's kind alone).

use std::time::Duration;

use crate::connectors::{self, Record};

const HTTP_TIMEOUT: Duration = Duration::from_secs(15);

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
