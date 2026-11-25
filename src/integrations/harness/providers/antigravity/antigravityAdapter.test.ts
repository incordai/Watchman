// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SendTurnInput } from "../../core/types";

const state = vi.hoisted(() => ({ acp: true, cli: true, pool: false, sent: [] as string[] }));

vi.mock("../../core/sandboxPool", () => ({ sandboxPoolAvailable: async () => state.pool }));

vi.mock("../../core/child", () => ({
  resolveAntigravityBinary: async () => {
    if (!state.acp) throw new Error("Antigravity ACP server (agy_acp_server.par) not found.");
    return { path: "/bin/agy_acp_server.par", args: [] };
  },
  resolveAgyCliBinary: async () => {
    if (!state.cli) throw new Error("Antigravity CLI (agy) not found.");
    return { path: "C:\\agy\\agy.exe" };
  },
}));
vi.mock("./antigravity", () => ({
  sendAntigravityTurn: async () => void state.sent.push("acp"),
  steerAntigravityTurn: async () => undefined,
  cancelAntigravityTurn: async () => undefined,
  respondAntigravityApproval: () => undefined,
  stopAntigravitySession: async () => undefined,
  forgetAntigravitySession: async () => undefined,
  bindAntigravitySession: () => undefined,
}));
vi.mock("./antigravityCli", () => ({
  sendAgyCliTurn: async () => void state.sent.push("cli"),
  cancelAgyCliTurn: async () => undefined,
  stopAgyCliSession: async () => undefined,
  forgetAgyCliSession: async () => undefined,
  bindAgyCliSession: () => undefined,
}));
vi.mock("./antigravityCatalog", () => ({ refreshAntigravityCatalog: async () => undefined }));
vi.mock("./antigravityText", () => ({
  runAntigravityTextPrompt: async () => "",
  stopAntigravityTextPrompt: async () => undefined,
}));

const { antigravityAdapter } = await import("./antigravityAdapter");

const input = (sessionId: string): SendTurnInput => ({
  sessionId,
  cwd: "/proj",
  model: "antigravity:gemini-3.8-flash-high",
  runtimeMode: "supervised",
  text: "hi",
  onEvent: () => undefined,
});

beforeEach(() => {
  state.acp = true;
  state.cli = true;
  state.pool = false;
  state.sent.length = 0;
});

// The orchestrator's worker list (`orchestrationCatalog.ts`): on the agy CLI, a Supervised or Auto session takes agy as
// an editing worker only when our sandbox's run pool is here (the owner, 2026-11-25).
describe("Antigravity as an editing worker", () => {
  it("is refused on the CLI in supervised without the sandbox pool, and offered with it", async () => {
    state.acp = false;
    expect(await antigravityAdapter.workRefusal?.("supervised")).toMatch("cannot ask before it edits");
    state.pool = true;
    expect(await antigravityAdapter.workRefusal?.("supervised")).toBeNull();
    expect(await antigravityAdapter.workRefusal?.("auto")).toBeNull();
  });

  it("is never refused on its ACP server, which asks before every edit", async () => {
    expect(await antigravityAdapter.workRefusal?.("supervised")).toBeNull();
  });
});

describe("Antigravity backend choice", () => {
  it("keeps the ACP server where it exists", async () => {
    await antigravityAdapter.sendTurn(input("a"));
    expect(state.sent).toEqual(["acp"]);
  });

  it("falls back to the agy CLI without the ACP server (Windows)", async () => {
    state.acp = false;
    await antigravityAdapter.sendTurn(input("b"));
    expect(state.sent).toEqual(["cli"]);
  });

  it("keeps a session on the backend it started with until it is forgotten", async () => {
    state.acp = false;
    await antigravityAdapter.sendTurn(input("c"));
    state.acp = true;
    await antigravityAdapter.sendTurn(input("c"));
    expect(state.sent).toEqual(["cli", "cli"]);
    await antigravityAdapter.forgetSession("c");
    await antigravityAdapter.sendTurn(input("c"));
    expect(state.sent).toEqual(["cli", "cli", "acp"]);
  });

  it("names the agy CLI when neither backend is installed", async () => {
    state.acp = false;
    state.cli = false;
    await expect(antigravityAdapter.sendTurn(input("d"))).rejects.toThrow("Antigravity CLI (agy) not found.");
  });
});
