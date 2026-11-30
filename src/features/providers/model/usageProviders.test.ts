// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { usageAccountFor, usageProvidersFor } from "./usageProviders";

describe("usageProvidersFor", () => {
  it("shows a subscription CLI's own usage", () => {
    expect(usageProvidersFor("claude", "claude:opus")).toEqual(["claude"]);
    expect(usageProvidersFor("codex", "codex:gpt-5.6")).toEqual(["codex"]);
    expect(usageProvidersFor("opencode", undefined)).toEqual(["opencode"]);
    expect(usageProvidersFor("antigravity", "antigravity:gemini-3.8-flash")).toEqual(["antigravity"]);
  });

  // incode drives the same CLIs (incord-code `agent/registry.rs`): its agent
  // ids are `claude-code`, `codex` and `antigravity`.
  // The owner, 2026-11-27: Incode falls back across the CLIs, so its footer shows every installed one's limits
  // together, the serving one first; an entry names its agent before `::`.
  it("shows every installed CLI an Incord Code session can use, the one it runs on first", () => {
    const all = () => true;
    expect(usageProvidersFor("incode", "incode:claude-code", all)).toEqual(["claude", "codex", "antigravity"]);
    expect(usageProvidersFor("incode", "incode:codex::gpt-x", all)).toEqual(["codex", "claude", "antigravity"]);
    expect(usageProvidersFor("incode", "incode:antigravity::gemini-x-high", all)).toEqual(["antigravity", "claude", "codex"]);
    const noAgy = (cli: string) => cli !== "antigravity";
    expect(usageProvidersFor("incode", "incode:openrouter::free/m:free", noAgy)).toEqual(["claude", "codex"]);
    expect(usageProvidersFor("incode", undefined, () => false)).toEqual([]);
  });

  it("shows nothing for an agent with no subscription window", () => {
    expect(usageProvidersFor("local", "local:incord-mini")).toEqual([]);
    expect(usageProvidersFor("cursor", "cursor:auto")).toEqual([]);
  });
});

describe("usageAccountFor", () => {
  it("is the session's own account for that CLI's sessions, including Antigravity", () => {
    expect(usageAccountFor("claude", { harness: "claude", providerAccountId: "account-2" }, "picked")).toBe("account-2");
    expect(usageAccountFor("antigravity", { harness: "antigravity", providerAccountId: "account-agy" }, "picked")).toBe("account-agy");
    expect(usageAccountFor("opencode", { harness: "opencode", providerAccountId: "account-x" }, "picked")).toBe("default");
  });

  // incode starts its CLIs with no account folder (`incode.ts` spawnChild), so
  // they sign in with the default one, whatever the project picked.
  it("is the default account for an Incord Code session", () => {
    expect(usageAccountFor("claude", { harness: "incode" }, "picked")).toBe("default");
  });

  it("is the project's pick otherwise", () => {
    expect(usageAccountFor("codex", { harness: "claude" }, "picked")).toBe("picked");
    expect(usageAccountFor("codex", undefined, "picked")).toBe("picked");
  });
});
