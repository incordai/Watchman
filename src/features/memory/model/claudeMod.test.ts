// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const sent: Array<{ path: string; init?: { json?: unknown } }> = [];
let answer: unknown = {};
vi.mock("./memoryEngine", async (actual) => ({
  ...(await actual<typeof import("./memoryEngine")>()),
  engineJson: vi.fn(async (path: string, init?: { json?: unknown }) => {
    sent.push({ path, init });
    return answer;
  }),
}));

import { parseClaudeMod, parseInstallSteps, setClaudeDelivery } from "./claudeMod";

beforeEach(() => {
  sent.length = 0;
  answer = {};
});

describe("the Claude Code connection", () => {
  it("reads the engine's status as it reports it", () => {
    expect(
      parseClaudeMod({
        delivery: "hooks",
        files: { current: true, dir: "C:/h/.incord/claude-plugin", version: "0.1.0+3fb8" },
        profiles: [{ current: false, dir: "C:/h/.claude", installed: false, profile: ".claude", version: null }],
      }),
    ).toEqual({
      delivery: "hooks",
      files: { dir: "C:/h/.incord/claude-plugin", version: "0.1.0+3fb8", current: true },
      profiles: [{ profile: ".claude", dir: "C:/h/.claude", installed: false, version: null, current: false }],
    });
  });

  it("reads a delivery it does not know as the default settings hooks", () => {
    expect(parseClaudeMod({ delivery: "something-new" }).delivery).toBe("hooks");
    expect(parseClaudeMod(null).files).toEqual({ dir: "", version: null, current: false });
  });

  it("never reads an unknown step status as success", () => {
    const steps = parseInstallSteps({
      steps: [
        { id: "a", label: "Mod files", status: "ok", detail: "written" },
        { id: "b", label: "Settings hooks", status: "skipped", detail: "none there" },
        { id: "c", label: "Profile", status: "weird", detail: "?" },
      ],
    });
    expect(steps.map((s) => s.status)).toEqual(["ok", "skipped", "failed"]);
  });

  it("switches by posting the delivery, and shows the engine's status after it", async () => {
    answer = { ok: true, delivery: "mod", files: {}, profiles: [], steps: [{ id: "x", label: "Hooks removed", status: "ok", detail: "" }] };
    const result = await setClaudeDelivery("mod");
    expect(sent[0]).toEqual({ path: "/v1/memory/claude-mod", init: { json: { delivery: "mod" } } });
    expect(result.status.delivery).toBe("mod");
    expect(result.steps).toEqual([{ id: "x", label: "Hooks removed", status: "ok", detail: "" }]);
  });
});
