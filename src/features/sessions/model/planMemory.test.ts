// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

import { planDecisionLesson, savePlanDecision } from "./planMemory";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const PLAN = "# Add search\n\n1. Index titles.\n2. Add the search box.";

beforeEach(() => {
  fetchMock.mockReset().mockImplementation(async () => json({ id: "item-1", stored: true }));
});

describe("savePlanDecision", () => {
  it("saves the approved plan as the project's decision, attributed to the plan card", async () => {
    await savePlanDecision(PLAN, "D:\\Projects\\watchman", "session-1", "plan-block-1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toMatch(/\/v1\/memory\/lesson_write$/);
    expect(init.method).toBe("POST");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({
      kind: "decision",
      record: { decision: PLAN, why: expect.stringContaining("approved it to be built") },
      agent_id: "watchman/plan",
      session_id: "session-1",
      task_id: "plan-block-1",
      cwd: "D:\\Projects\\watchman",
    });
    expect(body.write_key).toMatch(/^wplan:plan-block-1:[0-9a-f]{32}$/);
  });

  it("keys the same plan built twice as one decision, and an edited plan as another", async () => {
    const once = await planDecisionLesson(PLAN, "/repo", "s", "p1");
    const again = await planDecisionLesson(`${PLAN}\n`, "/repo", "s", "p1");
    const edited = await planDecisionLesson(`${PLAN}\n3. Rank results.`, "/repo", "s", "p1");
    expect(again.write_key).toBe(once.write_key);
    expect(edited.write_key).not.toBe(once.write_key);
  });

  it("leaves long code out and keeps within the engine's field limit", async () => {
    const code = ["```ts", "a();", "b();", "c();", "d();", "```"].join("\n");
    const lesson = await planDecisionLesson(`# Plan\n${code}\n${"x".repeat(5_000)}`, "/repo", "s", "p1");
    expect(lesson.record.decision).toContain("[code omitted: 4 lines]");
    expect(lesson.record.decision).not.toContain("a();");
    expect(lesson.record.decision.length).toBeLessThanOrEqual(4_000);
  });

  it("saves nothing for a folder in no project, and names any other refusal", async () => {
    fetchMock.mockImplementationOnce(async () =>
      json({ error: "not_in_project: D:\\elsewhere — register it with `incord project add <folder>`" }, 404),
    );
    await expect(savePlanDecision(PLAN, "D:\\elsewhere", "s", "p1")).resolves.toBeUndefined();
    fetchMock.mockImplementationOnce(async () => json({ error: "the store is read-only" }, 500));
    await expect(savePlanDecision(PLAN, "/repo", "s", "p1")).rejects.toThrow("the store is read-only");
  });

  it("does not save an empty plan", async () => {
    await savePlanDecision("  \n", "/repo", "s", "p1");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
