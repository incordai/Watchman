// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! A device's Chat window conversation, pushed live to every other device:
//! the web client (`src/platform/web/bridge.ts` ROUTES) carries the window's
//! `chat_stream_push` here as `chats.push`, and this announces it exactly as
//! the window's own command does (`chats_live.rs` push), so the desktop window
//! and every phone subscribed to topic "chats" see it.
//!
//! It changes what other devices show, so a device needs full access
//! (`rpc.rs` `dispatch`). Registered with the others in `runtime/mod.rs`.

use serde::Deserialize;
use serde_json::Value;

use super::actions::app;
use super::rpc::{write_method, ErrorCode, Host, Method, RpcError};

pub fn all() -> Vec<Method> {
    vec![write_method(
        "chats.push",
        "Show a Chat conversation live on every device: {chat, origin}, as the window's chat_stream_push.",
        chats_push,
    )]
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Push {
    chat: Value,
    origin: String,
}

fn chats_push(host: &dyn Host, params: Push) -> Result<(), RpcError> {
    crate::chats_live::checked(&params.chat, &params.origin)
        .map_err(|e| RpcError::new(ErrorCode::InvalidParams, e))?;
    crate::chats_live::push(app(host)?, &params.chat, &params.origin)
        .map_err(|e| RpcError::new(ErrorCode::Unavailable, e))
}
