// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! A Chat window conversation, live on every device, both ways.
//!
//! Each device keeps its own list of chats (`src/features/chat/model/chatStore.ts`)
//! and saves a chat to the memory engine only once a reply is done; another
//! device read that list only when its Chat page opened. So a chat sent from
//! the phone never showed on the desktop while it ran, nor the desktop's on
//! the phone. Now the page that sends a chat pushes it here as it changes, the
//! reply's text included while it streams (`src/features/chat/model/chatStream.ts`):
//! the desktop window with the command [`chat_stream_push`], a phone with the
//! runtime method `chats.push` (`runtime/chats.rs`). Both announce it as
//! [`STREAM`], which reaches the desktop window as an app event and every
//! device subscribed to runtime topic "chats" (`runtime/events.rs`); each page
//! merges it in and skips the ones it sent itself (`origin`).
//!
//! Sibling: `sessions_live.rs` `session_stream_push`, the same path for a
//! coding session's running turn (desktop to phone only).

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

/// Payload `{origin, chat}`: the page that sent it, and the chat as it stands.
pub const STREAM: &str = "watchman:chat-stream";

/// The largest chat announced, as JSON. The page sends only the newest turns
/// (`chatStream.ts` CHAT_STREAM_MAX_BYTES, kept below this), so a pushed chat
/// stays far under the phone link's frame limit.
pub const MAX_CHAT_BYTES: usize = 256 * 1024;

/// `chat` and `origin` as announced, or why they are refused.
pub fn checked(chat: &Value, origin: &str) -> Result<Value, String> {
    crate::session_store::validate_id(origin, "origin")?;
    let id = chat.get("id").and_then(Value::as_str).unwrap_or_default();
    crate::session_store::validate_id(id, "chat")?;
    if !chat.get("messages").is_some_and(Value::is_array) {
        return Err("a chat needs its messages as a list".into());
    }
    let size = serde_json::to_vec(chat)
        .map(|v| v.len())
        .unwrap_or(usize::MAX);
    if size > MAX_CHAT_BYTES {
        return Err(format!(
            "a pushed chat is at most {MAX_CHAT_BYTES} bytes, not {size}"
        ));
    }
    Ok(json!({ "origin": origin, "chat": chat }))
}

/// Announce `chat` as [`STREAM`].
pub fn push<R: tauri::Runtime>(
    app: &AppHandle<R>,
    chat: &Value,
    origin: &str,
) -> Result<(), String> {
    let payload = checked(chat, origin)?;
    app.emit(STREAM, payload).map_err(|e| e.to_string())
}

/// The desktop window pushes a chat it is running or just changed.
#[tauri::command]
pub fn chat_stream_push<R: tauri::Runtime>(
    app: AppHandle<R>,
    chat: Value,
    origin: String,
) -> Result<(), String> {
    push(&app, &chat, &origin)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_chat_is_announced_with_its_origin_and_a_bad_one_is_refused() {
        let chat = json!({ "id": "wchat-abc123", "messages": [{ "id": "m1", "role": "user", "text": "hi", "at": 1 }] });
        let payload = checked(&chat, "page-1").unwrap();
        assert_eq!(payload["origin"], "page-1");
        assert_eq!(payload["chat"]["id"], "wchat-abc123");
        assert!(
            checked(&json!({ "id": "../x", "messages": [] }), "page-1").is_err(),
            "an id that is not plain"
        );
        assert!(
            checked(&json!({ "id": "wchat-1" }), "page-1").is_err(),
            "no messages"
        );
        assert!(checked(&chat, "").is_err(), "no origin");
        let big = json!({ "id": "wchat-1", "messages": [{ "text": "x".repeat(MAX_CHAT_BYTES) }] });
        assert!(checked(&big, "page-1").is_err(), "over the size limit");
    }
}
