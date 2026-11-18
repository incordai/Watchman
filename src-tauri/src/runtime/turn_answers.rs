// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! A device answering what a turn running in the desktop window waits on.
//!
//! The window runs its agents' turns itself (`src/integrations/harness`): a
//! tool call that needs the owner's approval waits there, in the window's
//! JavaScript, on the window's own request id. A phone sees that request as the
//! window streams the turn (`src/app/mobile/sessionStream.ts`) and shows it as
//! an Approval card (`src/features/sessions/ui/ApprovalToasts.tsx`), but the
//! phone's tab does not hold the turn, so its answer has to reach the window:
//! the web client sends it here (`src/platform/web/bridge.ts` ROUTES
//! `session_answer_approval`, called from `src/app/hooks/useTurnControls.ts`
//! onApproval) and this hands it to the window as APPROVAL_ANSWER, which the
//! window's `useTurnControls.ts` answers with its own onApproval, as if the
//! owner had pressed Allow or Deny there. A turn the phone started itself is
//! answered in the phone's tab and never comes here.
//!
//! Approving a tool call changes what the agent does, so a device needs full
//! access (`write_method`, `rpc.rs` dispatch). Siblings: `agents.rs` (running a
//! device's own agents), `session_writes.rs` (a device saving its sessions).
//! Registered in `runtime/mod.rs` `all_methods`.

use serde::{Deserialize, Serialize};
use tauri::Emitter;

use super::actions::app;
use super::rpc::{write_method, ErrorCode, Host, Method, RpcError};
use crate::session_store::validate_id;

/// The window event carrying a device's answer (`useTurnControls.ts` listens).
pub const APPROVAL_ANSWER: &str = "watchman:approval-answer";

pub fn all() -> Vec<Method> {
    vec![write_method(
        "sessions.answerApproval",
        "Answer the tool approval {requestId} that session {sessionId}'s turn in the window waits on: {decision} is allow or deny.",
        sessions_answer_approval,
    )]
}

/// The window's own `ApprovalDecision` (`integrations/harness/core/types.ts`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Decision {
    Allow,
    Deny,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ApprovalAnswer {
    session_id: String,
    /// The window's request id, as the streamed block carries it (`Block.approval.requestId`).
    request_id: u32,
    decision: Decision,
}

fn sessions_answer_approval(host: &dyn Host, params: ApprovalAnswer) -> Result<(), RpcError> {
    validate_id(&params.session_id, "session")
        .map_err(|error| RpcError::new(ErrorCode::InvalidParams, error))?;
    app(host)?
        .emit(APPROVAL_ANSWER, &params)
        .map_err(|error| RpcError::new(ErrorCode::Internal, error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::super::rpc::tests::TestHost;
    use super::super::rpc::Registry;
    use super::*;
    use serde_json::{json, Value};

    fn call(host: &TestHost, params: Value) -> Result<Value, RpcError> {
        Registry::new(all())
            .unwrap()
            .call(host, "sessions.answerApproval", params)
    }

    #[test]
    fn answering_a_turn_needs_full_access() {
        assert!(all().iter().all(|m| m.writes));
    }

    #[test]
    fn checks_the_answer_before_handing_it_to_the_window() {
        let host = TestHost::new();
        let bad = [
            json!({"sessionId": "../s", "requestId": 1, "decision": "allow"}),
            json!({"sessionId": "s-1", "requestId": 1, "decision": "always"}),
            json!({"sessionId": "s-1", "requestId": -1, "decision": "deny"}),
            json!({"sessionId": "s-1", "requestId": 1, "decision": "allow", "extra": true}),
        ];
        for params in bad {
            let error = call(&host, params.clone()).unwrap_err();
            assert_eq!(error.code, ErrorCode::InvalidParams, "{params}");
        }
        // A well-formed answer reaches for the window, which a test host has none of.
        let error = call(
            &host,
            json!({"sessionId": "s-1", "requestId": 7, "decision": "allow"}),
        )
        .unwrap_err();
        assert_eq!(error.code, ErrorCode::Unavailable);
    }

    #[test]
    fn the_window_gets_the_answer_in_its_own_words() {
        let answer: ApprovalAnswer =
            serde_json::from_value(json!({"sessionId": "s-1", "requestId": 7, "decision": "deny"}))
                .unwrap();
        assert_eq!(
            serde_json::to_value(&answer).unwrap(),
            json!({"sessionId": "s-1", "requestId": 7, "decision": "deny"})
        );
    }
}
