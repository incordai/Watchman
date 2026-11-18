// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ appLog: vi.fn() }));
vi.mock("../../../../shared/appLog", () => ({ appLog: mocks.appLog }));

const { agyUsageLimited, noteAgyErrorLine, parseAgyErrorLine, resetAgyErrorNotesForTests } = await import(
  "./antigravityUsageLimit"
);

/*
 * PARITY ROW 3 (2026-11-17): a spent agy quota becomes a usage limit. What agy prints when a turn fails,
 * agy 1.5.10: an `AGY_ERROR: {...}` line on stderr with the canonical status, the HTTP or gRPC code, its
 * kind, whether it is retryable and an error id (agy's changelog; the 403 below is a real line, read on
 * this PC on 2026-11-17), and the `result` event's error text. agy's binary names the quota cases
 * `RESOURCE_EXHAUSTED`, "Usage limit reached" and "Quota exhausted"; no spent-quota line has been seen yet,
 * so the first AGY_ERROR line of each status is written to watchman.log for the Mac run to confirm.
 */

const DENIED =
  'AGY_ERROR: {"short_error":"PERMISSION_DENIED (code 403): This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.","status":"PERMISSION_DENIED","error_code":403,"code_kind":"http","retryable":false,"error_id":"96362479-acb1-4966-a4f6-9569592316df-2"}';
const SPENT =
  'AGY_ERROR: {"short_error":"RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).","status":"RESOURCE_EXHAUSTED","error_code":429,"code_kind":"http","retryable":true,"error_id":"e1"}';

beforeEach(() => {
  mocks.appLog.mockClear();
  resetAgyErrorNotesForTests();
});

describe("agy's error line", () => {
  // Fails if the fields agy names are not read, or a line that is not agy's error line is.
  it("is read for its status, code and kind", () => {
    expect(parseAgyErrorLine(DENIED)).toMatchObject({ status: "PERMISSION_DENIED", code: 403, codeKind: "http" });
    expect(parseAgyErrorLine(SPENT)).toMatchObject({ status: "RESOURCE_EXHAUSTED", code: 429 });
    expect(parseAgyErrorLine("[agy] print timeout after 30m")).toBeNull();
    expect(parseAgyErrorLine("AGY_ERROR: not json")).toBeNull();
  });
});

describe("a spent agy quota", () => {
  // Fails if a quota error is missed, or another failure (signed out, banned, a tool's own quota) reads as one.
  it("is RESOURCE_EXHAUSTED, an HTTP 429 or gRPC 8, or agy's own words for it, and nothing else", () => {
    expect(agyUsageLimited(parseAgyErrorLine(SPENT)!)).toBe(true);
    expect(agyUsageLimited({ code: 429, codeKind: "http" })).toBe(true);
    expect(agyUsageLimited({ code: 8, codeKind: "grpc" })).toBe(true);
    expect(agyUsageLimited("Antigravity: RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).")).toBe(true);
    expect(agyUsageLimited("Usage limit reached. Your quota resets at 14:00.")).toBe(true);
    expect(agyUsageLimited("Quota exhausted")).toBe(true);

    expect(agyUsageLimited(parseAgyErrorLine(DENIED)!)).toBe(false);
    expect(agyUsageLimited({ code: 8, codeKind: "http" })).toBe(false);
    expect(agyUsageLimited("This service has been disabled in this account for violation of Terms of Service.")).toBe(false);
    expect(agyUsageLimited("image generation quota exceeded, try again later: busy")).toBe(false);
    expect(agyUsageLimited("Antigravity not signed in")).toBe(false);
  });

  // Fails if the raw line is not kept for the Mac run, or is written on every turn.
  it("writes the first error line of each status to the log, once", () => {
    noteAgyErrorLine(SPENT);
    noteAgyErrorLine(SPENT);
    noteAgyErrorLine(DENIED);
    expect(mocks.appLog).toHaveBeenCalledTimes(2);
    expect(mocks.appLog).toHaveBeenCalledWith("agy.error_line", SPENT);
    expect(mocks.appLog).toHaveBeenCalledWith("agy.error_line", DENIED);
  });
});
