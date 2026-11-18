// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * What a compaction keeps and what it drops, shared by every agent Watchman
 * can steer. A summary is for the agent that carries on: it needs the user's
 * intent, the decisions and where things stand — not the raw output of tools
 * whose conclusions are already in it.
 *
 * One line: Claude takes it as `/compact <instructions>`, on top of its own
 * summary prompt.
 */
export const COMPACT_KEEP_DROP =
  "Keep: what the user asked for and their constraints and preferences, decisions made and why, " +
  "files changed, the current state, what was verified and what was not, what is still to do, " +
  "and exact details the next step needs " +
  "(paths, ids, error messages). Drop: tool calls and their raw output, file contents already read, " +
  "command and test logs, search results, and attempts that were superseded — keep only the " +
  "conclusions they led to.";

/**
 * Codex's `compact_prompt` replaces its built-in summary prompt outright
 * (codex-rs core/src/compact.rs), so this keeps that prompt's frame and adds
 * what to drop, which the built-in one never says.
 */
export const CODEX_COMPACT_PROMPT =
  "You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM " +
  "that will resume the task.\n\n" +
  `${COMPACT_KEEP_DROP}\n\n` +
  "Be concise, structured, and focused on helping the next LLM seamlessly continue the work.";
