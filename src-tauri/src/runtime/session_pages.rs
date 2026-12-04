// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! A large session sent to a device a page at a time (issue 35).
//!
//! A device opened a session by reading it whole (`methods.rs` sessions.get).
//! A two-day session with its tool output ran to hundreds of megabytes, which
//! cannot cross the phone link: the desktop's handler went down mid-reply and
//! the phone, tapped, showed nothing. Now a device reads the newest blocks up to
//! a size (`sessions.getTail`), older ones on request (`sessions.getOlder`, the
//! phone's "Show older"), and any one string too large to send is cut, marked
//! with [`CLIPPED`].
//!
//! A device saves the session back (`session_writes.rs` sessions.upsert) holding
//! only what it was sent, so the save is completed here first
//! ([`complete_partial`]): the older blocks it was not sent are put back in
//! front, and a block it holds cut is replaced by the stored one with the same
//! id. A save from a device can never drop what the device never had.
//!
//! Read by `src/platform/web/bridge.ts` (session_get, session_get_older), shown
//! by `src/features/sessions/ui/OlderBlocks.tsx`. Registered in
//! `runtime/mod.rs` `all_methods`.

use serde::Deserialize;
use serde_json::{json, Value};

use super::rpc::{method, ErrorCode, Host, Method, RpcError};
use crate::session_store::{self, validate_id};

/// Ends a string cut for being too large to send.
pub const CLIPPED: &str =
    "\n… [cut: too large to send to this device; open the session on the computer to see it all]";
/// A page's size when the device does not ask: well under what the link carries.
const DEFAULT_PAGE_BYTES: usize = 2 * 1024 * 1024;
/// The most a device may ask for in one page.
const MAX_PAGE_BYTES: usize = 8 * 1024 * 1024;
/// A string longer than this inside a block is cut to its first [`KEPT_CHARS`].
const STRING_CAP_BYTES: usize = 256 * 1024;
const KEPT_CHARS: usize = 4096;

pub fn all() -> Vec<Method> {
    vec![
        method(
            "sessions.getTail",
            "One session with its newest blocks up to {maxBytes?} (2 MB): {sessionId}; olderBlocks says how many came before.",
            sessions_get_tail,
        ),
        method(
            "sessions.getOlder",
            "The blocks of session {sessionId} before block {before}, newest first up to {maxBytes?}; olderBlocks says how many remain.",
            sessions_get_older,
        ),
    ]
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Tail {
    session_id: String,
    #[serde(default)]
    max_bytes: Option<usize>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Older {
    session_id: String,
    before: usize,
    #[serde(default)]
    max_bytes: Option<usize>,
}

fn page_bytes(asked: Option<usize>) -> usize {
    asked
        .unwrap_or(DEFAULT_PAGE_BYTES)
        .clamp(64 * 1024, MAX_PAGE_BYTES)
}

/// Cuts every string in `value` longer than [`STRING_CAP_BYTES`].
fn clip(value: &mut Value) {
    match value {
        Value::String(text) if text.len() > STRING_CAP_BYTES => {
            let kept: String = text.chars().take(KEPT_CHARS).collect();
            *text = format!("{kept}{CLIPPED}");
        }
        Value::Array(items) => items.iter_mut().for_each(clip),
        Value::Object(fields) => fields.values_mut().for_each(clip),
        _ => {}
    }
}

/// The blocks before index `end`, newest first, until `max` bytes: always at
/// least one when there is one, so a page is never empty while blocks remain.
/// Returns the index of the first block taken and the blocks in order.
fn page(blocks: &[Value], end: usize, max: usize) -> (usize, Vec<Value>) {
    let end = end.min(blocks.len());
    let mut taken = Vec::new();
    let mut size = 0usize;
    let mut start = end;
    while start > 0 {
        let mut block = blocks[start - 1].clone();
        clip(&mut block);
        let bytes = serde_json::to_string(&block).map_or(0, |s| s.len());
        if !taken.is_empty() && size + bytes > max {
            break;
        }
        size += bytes;
        taken.push(block);
        start -= 1;
    }
    taken.reverse();
    (start, taken)
}

fn stored(host: &dyn Host, session_id: &str) -> Result<session_store::SessionRecord, RpcError> {
    validate_id(session_id, "session").map_err(|e| RpcError::new(ErrorCode::InvalidParams, e))?;
    let conn = host
        .session_store()?
        .lock_conn()
        .map_err(|e| RpcError::new(ErrorCode::Internal, e.to_string()))?;
    session_store::get_session(&conn, session_id)
        .map_err(|e| RpcError::new(ErrorCode::Internal, e.to_string()))?
        .ok_or_else(|| RpcError::new(ErrorCode::NotFound, format!("no session {session_id}")))
}

fn blocks_of(record: &session_store::SessionRecord) -> &[Value] {
    record.blocks.as_array().map_or(&[], Vec::as_slice)
}

fn sessions_get_tail(host: &dyn Host, params: Tail) -> Result<Value, RpcError> {
    let record = stored(host, &params.session_id)?;
    let (start, blocks) = page(blocks_of(&record), usize::MAX, page_bytes(params.max_bytes));
    let mut out = serde_json::to_value(&record)
        .map_err(|e| RpcError::new(ErrorCode::Internal, e.to_string()))?;
    out["blocks"] = Value::Array(blocks);
    out["olderBlocks"] = json!(start);
    Ok(out)
}

fn sessions_get_older(host: &dyn Host, params: Older) -> Result<Value, RpcError> {
    let record = stored(host, &params.session_id)?;
    let (start, blocks) = page(
        blocks_of(&record),
        params.before,
        page_bytes(params.max_bytes),
    );
    Ok(json!({ "blocks": blocks, "olderBlocks": start }))
}

fn holds_clipped(value: &Value) -> bool {
    match value {
        Value::String(text) => text.ends_with(CLIPPED),
        Value::Array(items) => items.iter().any(holds_clipped),
        Value::Object(fields) => fields.values().any(holds_clipped),
        _ => false,
    }
}

/// A device's save of a session it holds in part, made whole: the first
/// `older` stored blocks (the ones it was not sent) go back in front, and a
/// block it holds cut becomes the stored block with its id. Blocks the device
/// added are kept as it sent them.
pub fn complete_partial(stored: &[Value], incoming: Value, older: usize) -> Value {
    let incoming = match incoming {
        Value::Array(items) => items,
        other => return other,
    };
    let by_id = |id: &str| {
        stored
            .iter()
            .find(|b| b.get("id").and_then(Value::as_str) == Some(id))
    };
    let mut whole: Vec<Value> = stored.iter().take(older).cloned().collect();
    for block in incoming {
        let original = holds_clipped(&block)
            .then(|| block.get("id").and_then(Value::as_str).and_then(by_id))
            .flatten();
        whole.push(original.cloned().unwrap_or(block));
    }
    Value::Array(whole)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(id: &str, text: &str) -> Value {
        json!({ "id": id, "kind": "text", "text": text })
    }

    #[test]
    fn a_page_is_the_newest_blocks_that_fit_and_says_how_many_came_before() {
        let blocks: Vec<Value> = (0..10)
            .map(|i| block(&format!("b{i}"), &"x".repeat(100)))
            .collect();
        let one = serde_json::to_string(&blocks[0]).unwrap().len();
        let (start, page1) = page(&blocks, usize::MAX, one * 3);
        assert_eq!(start, 7);
        assert_eq!(
            page1
                .iter()
                .map(|b| b["id"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["b7", "b8", "b9"]
        );
        let (start, page2) = page(&blocks, start, one * 3);
        assert_eq!((start, page2[0]["id"].as_str().unwrap()), (4, "b4"));
        let (start, all) = page(&blocks, usize::MAX, usize::MAX);
        assert_eq!((start, all.len()), (0, 10), "a small session comes whole");
    }

    #[test]
    fn one_block_larger_than_a_page_is_still_sent_with_its_huge_text_cut() {
        let blocks = vec![
            block("small", "hi"),
            block("huge", &"y".repeat(STRING_CAP_BYTES * 4)),
        ];
        let (start, taken) = page(&blocks, usize::MAX, 1024);
        assert_eq!(
            start, 1,
            "a page never comes back empty while blocks remain"
        );
        let text = taken[0]["text"].as_str().unwrap();
        assert!(
            text.ends_with(CLIPPED) && text.len() < KEPT_CHARS + CLIPPED.len() + 8,
            "{}",
            text.len()
        );
        assert_eq!(
            blocks[1]["text"].as_str().unwrap().len(),
            STRING_CAP_BYTES * 4,
            "the stored block is untouched"
        );
    }

    #[test]
    fn a_partial_save_keeps_what_the_device_was_never_sent() {
        let huge = "z".repeat(STRING_CAP_BYTES * 2);
        // a and b are under the cut but too big for the page; c is cut to a few KB.
        let older_text = "o".repeat(100 * 1024);
        let stored = vec![
            block("a", &older_text),
            block("b", &older_text),
            block("c", &huge),
            block("d", "fourth"),
        ];
        // The device was sent c and d (c cut), then added e.
        let (older, mut held) = page(&stored, usize::MAX, 9000);
        assert_eq!(older, 2);
        held.push(block("e", "the device's new turn"));
        let whole = complete_partial(&stored, Value::Array(held), older);
        let ids: Vec<&str> = whole
            .as_array()
            .unwrap()
            .iter()
            .map(|b| b["id"].as_str().unwrap())
            .collect();
        assert_eq!(
            ids,
            ["a", "b", "c", "d", "e"],
            "older blocks back in front, the new one kept"
        );
        assert_eq!(
            whole[2]["text"].as_str().unwrap(),
            huge,
            "a block held cut is saved as stored, never cut"
        );
    }

    #[test]
    fn a_whole_save_passes_through_unchanged() {
        let stored = vec![block("a", "first")];
        let incoming = json!([block("a", "edited"), block("b", "new")]);
        assert_eq!(complete_partial(&stored, incoming.clone(), 0), incoming);
    }
}
