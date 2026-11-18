// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * COMMITS MADE IN WATCHMAN ARE THE OWNER'S (the owner, 2026-10-27): their own git identity, no agent's
 * co-author trailer or "Generated with" line. Claude Code is told so at launch (`claudeProtocol.ts`
 * OWNER_ONLY_ATTRIBUTION). Codex 0.167 has no such switch: its `<git_attribution>` instruction (read from
 * its binary, 2026-11-17) tells the model to end every commit message it writes or edits with
 * `Co-authored-by: Codex <noreply@openai.com>`, and its PR text with a "Generated with" line. So the
 * messages Watchman writes and shows go through `withoutAgentAttribution`: `fs.ts` gitCommit and
 * gitHeadMessage, and `textHarness.ts` generateCommitMessage / generatePrContent. A commit an agent makes
 * itself keeps what it wrote; Watchman does not rewrite history.
 */

/** Whole lines that are an agent's credit, never a person's: each agent's exact noreply address or link. */
const AGENT_CREDIT_LINES: readonly RegExp[] = [
  /^Co-authored-by:\s*Codex\s*<noreply@openai\.com>$/i,
  /^Generated with \[Codex\]\(https:\/\/openai\.com\/codex\/?\)\.?$/i,
  /^Generated with Codex\.?$/i,
  /^Co-authored-by:\s*Claude\b[^<]*<noreply@anthropic\.com>$/i,
  /^(?:🤖\s*)?Generated with \[Claude Code\]\(https:\/\/claude\.(?:com|ai)\/claude-code\)\.?$/i,
];

/** `message` without any agent's credit line; the blank lines those leave at the end go too. */
export function withoutAgentAttribution(message: string): string {
  const lines = message.split(/\r?\n/);
  const kept = lines.filter((line) => !AGENT_CREDIT_LINES.some((credit) => credit.test(line.trim())));
  if (kept.length === lines.length) return message;
  return kept
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd();
}
