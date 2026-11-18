// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { appLog } from "../../../../shared/appLog";

/*
 * A SPENT AGY QUOTA (parity row 3, 2026-11-17). agy 1.5.10 reports a failed turn two ways: the `result`
 * event's error text, and an `AGY_ERROR: {...}` line on stderr naming the canonical status, the HTTP or
 * gRPC code and its kind, whether it is retryable, and an error id (agy's changelog; a live line read on
 * 2026-11-17 was `{"short_error":"PERMISSION_DENIED (code 403): ...","status":"PERMISSION_DENIED",
 * "error_code":403,"code_kind":"http","retryable":false,"error_id":"..."}`). agy's binary names a spent
 * quota `RESOURCE_EXHAUSTED`, "Usage limit reached" and "Quota exhausted"; no spent-quota line has been
 * read yet, so `noteAgyErrorLine` writes the first line of each status to watchman.log for a run that
 * spends one to confirm. Read by `antigravityCli.ts` and `antigravity.ts` (ACP).
 */

const ERROR_PREFIX = "AGY_ERROR:";
const HTTP_TOO_MANY_REQUESTS = 429;
/** gRPC's RESOURCE_EXHAUSTED. */
const GRPC_RESOURCE_EXHAUSTED = 8;
/**
 * agy's words for a spent quota. A tool's own quota ("image generation quota exceeded") fails that tool,
 * not the turn, so it is not one.
 */
const SPENT_WORDS = /RESOURCE_EXHAUSTED|\(code 429\)|usage limit reached|quota exhausted|resource has been exhausted/i;

export type AgyErrorLine = { status?: string; code?: number; codeKind?: string; shortError?: string };

/** The fields of an `AGY_ERROR: {...}` stderr line; null for any other line. */
export function parseAgyErrorLine(line: string): AgyErrorLine | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith(ERROR_PREFIX)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed.slice(ERROR_PREFIX.length));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const text = (key: string) => (typeof rec[key] === "string" ? (rec[key] as string) : undefined);
  return {
    status: text("status"),
    code: typeof rec.error_code === "number" ? rec.error_code : undefined,
    codeKind: text("code_kind"),
    shortError: text("short_error"),
  };
}

/** Whether agy's error (its stderr line's fields, or a message) says the quota is spent. */
export function agyUsageLimited(error: AgyErrorLine | string): boolean {
  if (typeof error === "string") return SPENT_WORDS.test(error);
  if (error.status?.toUpperCase() === "RESOURCE_EXHAUSTED") return true;
  if (error.codeKind === "http" && error.code === HTTP_TOO_MANY_REQUESTS) return true;
  if (error.codeKind === "grpc" && error.code === GRPC_RESOURCE_EXHAUSTED) return true;
  return error.shortError != null && SPENT_WORDS.test(error.shortError);
}

const noted = new Set<string>();
/** Distinct errors written in one run, so a failing loop cannot fill the log. */
const MAX_NOTED = 20;
/** How much of an error with no status names it. */
const KEY_CHARS = 80;

/**
 * Writes agy's error (a stderr `AGY_ERROR` line, or the ACP server's error message) to watchman.log the
 * first time its status, or its opening words when it has none, is seen in this run.
 */
export function noteAgyErrorLine(line: string): void {
  const trimmed = line.trim();
  const key = parseAgyErrorLine(trimmed)?.status ?? trimmed.slice(0, KEY_CHARS);
  if (noted.has(key) || noted.size >= MAX_NOTED) return;
  noted.add(key);
  appLog("agy.error_line", trimmed);
}

export function resetAgyErrorNotesForTests(): void {
  noted.clear();
}
