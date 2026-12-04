// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The plain `text` of an event, for each agent's classifier: a prompt's text, a reply's or a
//! delta's, a tool call as its name and input, a tool result's text, an error's message. The
//! payload stays the whole line. Lines are made up, never copied from a real conversation.

use super::*;
use serde_json::{json, Value};

fn run(agent: &str, direction: Direction, value: Value, marks: &[PromptPart]) -> Vec<EventDraft> {
    let raw = value.to_string();
    let mut state = LineState::default();
    match agent {
        "claude" => crate::session_events_claude::classify(direction, &raw, 1, marks),
        "codex" => crate::session_events_codex::classify(direction, &raw, 1, marks, &mut state),
        "acp" => crate::session_events_acp::classify(direction, &raw, 1, marks, &mut state),
        "agy" => crate::session_events_agy::classify(direction, &raw, 1, marks, &mut state),
        "opencode" => {
            crate::session_events_opencode::classify(direction, &raw, 1, marks, &mut state)
        }
        _ => crate::session_events_pi::classify(direction, &raw, 1, marks, &mut state),
    }
}

fn texts(agent: &str, direction: Direction, value: Value) -> Vec<Option<String>> {
    run(agent, direction, value, &[])
        .into_iter()
        .map(|draft| draft.text)
        .collect()
}

fn said(agent: &str, value: Value) -> Option<String> {
    texts(agent, Direction::In, value).remove(0)
}

fn owner() -> Vec<PromptPart> {
    vec![PromptPart {
        origin: "owner".to_string(),
        text: None,
    }]
}

fn some(text: &str) -> Option<String> {
    Some(text.to_string())
}

/// FAILS if a Claude reply, tool call, tool result, prompt or closing answer has no text, or its
/// payload is not the line.
#[test]
fn claude_text() {
    let reply = json!({ "type": "assistant", "message": { "id": "m", "content": [
        { "type": "thinking", "thinking": "hm" }, { "type": "text", "text": "Done." },
        { "type": "tool_use", "id": "t1", "name": "Bash", "input": { "command": "ls" } } ] } });
    assert_eq!(
        said("claude", reply),
        some("hm\nDone.\nBash {\"command\":\"ls\"}")
    );
    let result = json!({ "type": "user", "message": { "content": [{ "type": "tool_result", "tool_use_id": "t1", "content": "a.txt" }] } });
    assert_eq!(said("claude", result), some("a.txt"));
    assert_eq!(
        said(
            "claude",
            json!({ "type": "result", "subtype": "success", "result": "all done" })
        ),
        some("all done")
    );
    assert_eq!(
        said("claude", json!({ "type": "system", "subtype": "init" })),
        None
    );
    let replay = json!({ "type": "assistant", "isReplay": true, "message": { "content": [{ "type": "text", "text": "old" }] } });
    assert_eq!(
        said("claude", replay),
        None,
        "history sent again is not new text"
    );

    let prompt = json!({ "type": "user", "message": { "role": "user", "content": [{ "type": "text", "text": "fix it" }] } });
    let sent = run("claude", Direction::Out, prompt, &owner());
    assert_eq!(sent[0].text, some("fix it"));
    let big = "z".repeat(200_000);
    let long = json!({ "type": "user", "message": { "content": [{ "type": "tool_result", "tool_use_id": "t", "content": big }] } });
    let draft = run("claude", Direction::In, long.clone(), &[]).remove(0);
    assert_eq!(
        draft.text.as_ref().map(String::len),
        Some(200_000),
        "a result's text is not cut"
    );
    assert_eq!(draft.payload, long.to_string());
}

/// FAILS if a Codex delta, finished reply, command call or its output, a prompt or an error has
/// no text.
#[test]
fn codex_text() {
    let delta = json!({ "method": "item/agentMessage/delta", "params": { "itemId": "m1", "delta": "Hel" } });
    assert_eq!(said("codex", delta), some("Hel"));
    let done = json!({ "method": "item/completed", "params": { "item": { "type": "agentMessage", "id": "m1", "text": "Hello" } } });
    assert_eq!(said("codex", done), some("Hello"));
    let call = json!({ "method": "item/started", "params": { "item": { "type": "commandExecution", "id": "c1", "command": "ls -l" } } });
    assert_eq!(said("codex", call), some("shell ls -l"));
    let out = json!({ "method": "item/completed", "params": { "item": { "type": "commandExecution", "id": "c1", "aggregatedOutput": "a.txt" } } });
    assert_eq!(said("codex", out), some("a.txt"));
    let reasoning = json!({ "method": "item/completed", "params": { "item": { "type": "reasoning", "id": "r1", "summary": ["one", "two"] } } });
    assert_eq!(said("codex", reasoning), some("one\ntwo"));
    assert_eq!(
        said(
            "codex",
            json!({ "method": "error", "params": { "error": { "message": "boom" } } })
        ),
        some("boom")
    );
    let echo = json!({ "method": "item/completed", "params": { "item": { "type": "userMessage", "id": "u" } } });
    assert_eq!(said("codex", echo), None);

    let turn = json!({ "id": 1, "method": "turn/start", "params": { "threadId": "t", "input": [{ "type": "text", "text": "summarize" }] } });
    assert_eq!(
        run("codex", Direction::Out, turn, &owner())[0].text,
        some("summarize")
    );
}

/// FAILS if an ACP chunk, tool call, tool result, prompt or error has no text, or a replayed chunk
/// has some.
#[test]
fn acp_text() {
    let chunk = json!({ "method": "session/update", "params": { "sessionId": "s", "update": {
        "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "Hi" } } } });
    assert_eq!(said("acp", chunk), some("Hi"));
    let call = json!({ "method": "session/update", "params": { "update": {
        "sessionUpdate": "tool_call", "toolCallId": "t", "title": "Run ls", "rawInput": { "command": "ls" } } } });
    assert_eq!(said("acp", call), some("Run ls {\"command\":\"ls\"}"));
    let result = json!({ "method": "session/update", "params": { "update": {
        "sessionUpdate": "tool_call_update", "toolCallId": "t", "status": "completed",
        "content": [{ "type": "content", "content": { "type": "text", "text": "a.txt" } }] } } });
    assert_eq!(said("acp", result), some("a.txt"));
    assert_eq!(
        said("acp", json!({ "id": 3, "error": { "message": "no" } })),
        some("no")
    );
    let prompt = json!({ "id": 4, "method": "session/prompt", "params": { "sessionId": "s", "prompt": [{ "type": "text", "text": "fix" }] } });
    assert_eq!(
        run("acp", Direction::Out, prompt, &owner())[0].text,
        some("fix")
    );
}

/// FAILS if an agy fragment, tool call or output, whole reply or prompt has no text.
#[test]
fn agy_text() {
    let fragment = json!({ "event": "step_update", "step_update": { "step_type": "agent_response", "text_delta": "po" } });
    assert_eq!(said("agy", fragment), some("po"));
    let call = json!({ "event": "step_update", "step_update": { "step_index": 1, "state": "ACTIVE", "step_type": "tool",
        "tool_info": { "name": "run_command", "parameters": { "CommandLine": "ls" } } } });
    assert_eq!(
        said("agy", call),
        some("run_command {\"CommandLine\":\"ls\"}")
    );
    let output = json!({ "event": "step_update", "step_update": { "step_index": 1, "state": "DONE", "step_type": "tool",
        "tool_info": { "name": "run_command", "output": "a.txt" } } });
    assert_eq!(said("agy", output), some("a.txt"));
    assert_eq!(
        said(
            "agy",
            json!({ "event": "result", "result": { "status": "SUCCESS", "response": "pong" } })
        ),
        some("pong")
    );
    let prompt = json!({ "event": "user", "message": { "content": "ping" } });
    assert_eq!(
        run("agy", Direction::Out, prompt, &owner())[0].text,
        some("ping")
    );
}

/// FAILS if an OpenCode delta, finished part, tool call or output, error or prompt has no text.
#[test]
fn opencode_text() {
    let delta =
        json!({ "type": "message.part.delta", "properties": { "partID": "p", "delta": "Do" } });
    assert_eq!(said("opencode", delta), some("Do"));
    let part = json!({ "type": "message.part.updated", "properties": { "part": { "id": "p", "type": "text", "text": "Done" } } });
    assert_eq!(said("opencode", part), some("Done"));
    let call = json!({ "type": "message.part.updated", "properties": { "part": { "id": "c", "callID": "c", "type": "tool", "tool": "bash",
        "state": { "status": "running", "input": { "command": "ls" } } } } });
    assert_eq!(said("opencode", call), some("bash {\"command\":\"ls\"}"));
    let output = json!({ "type": "message.part.updated", "properties": { "part": { "id": "c", "callID": "c", "type": "tool", "tool": "bash",
        "state": { "status": "completed", "output": "a.txt" } } } });
    assert_eq!(said("opencode", output), some("a.txt"));
    let failure = json!({ "type": "session.error", "properties": { "error": { "name": "ApiError", "data": { "message": "quota" } } } });
    assert_eq!(said("opencode", failure), some("quota"));

    let request = crate::session_events_opencode::http_line(
        "POST",
        "http://127.0.0.1:4096/session/s/prompt_async",
        Some(r#"{"parts":[{"type":"text","text":"fix it"}]}"#),
    );
    let sent = crate::session_events_opencode::classify(
        Direction::Out,
        &request,
        1,
        &owner(),
        &mut LineState::default(),
    );
    assert_eq!(sent[0].text, some("fix it"));
}

/// FAILS if a Pi message, tool call, tool result, error or prompt has no text.
#[test]
fn pi_text() {
    let reply = json!({ "type": "message_end", "message": { "role": "assistant", "content": [
        { "type": "text", "text": "Done." },
        { "type": "toolCall", "id": "c", "name": "bash", "arguments": { "command": "ls" } } ] } });
    assert_eq!(said("pi", reply), some("Done.\nbash {\"command\":\"ls\"}"));
    let thought = json!({ "type": "message_end", "message": { "role": "assistant", "content": [{ "type": "thinking", "thinking": "hm" }] } });
    assert_eq!(said("pi", thought), some("hm"));
    let result = json!({ "type": "tool_execution_end", "toolCallId": "c", "result": { "content": [{ "type": "text", "text": "a.txt" }] } });
    assert_eq!(said("pi", result), some("a.txt"));
    let failed = json!({ "type": "message_end", "message": { "role": "assistant", "content": [], "stopReason": "error", "errorMessage": "quota" } });
    assert_eq!(said("pi", failed), some("quota"));
    let prompt = json!({ "type": "prompt", "id": "x", "message": "fix it" });
    assert_eq!(
        run("pi", Direction::Out, prompt, &owner())[0].text,
        some("fix it")
    );
}

/// A prompt split by origin gives each part its own text; a long tool input is cut in the summary
/// and whole in the payload.
/// FAILS if a part carries the other's text, or the payload is cut.
#[test]
fn split_prompts_and_long_inputs() {
    let marks = vec![
        PromptPart {
            origin: "automated:memory_packet".to_string(),
            text: Some("<memory/>".to_string()),
        },
        PromptPart {
            origin: "owner".to_string(),
            text: Some("fix it".to_string()),
        },
    ];
    let line = json!({ "type": "prompt", "message": "<memory/>fix it" });
    let drafts = run("pi", Direction::Out, line, &marks);
    assert_eq!(
        (drafts[0].text.clone(), drafts[1].text.clone()),
        (some("<memory/>"), some("fix it"))
    );

    let input = json!({ "blob": "q".repeat(10_000) });
    let call = json!({ "type": "assistant", "message": { "content": [{ "type": "tool_use", "id": "t", "name": "Write", "input": input }] } });
    let draft = run("claude", Direction::In, call.clone(), &[]).remove(0);
    assert!(draft.text.unwrap().len() <= 4_000);
    assert_eq!(draft.payload, call.to_string());
}
