// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";

const engine = vi.hoisted(() => ({ calls: [] as { path: string; init?: { json?: unknown } }[] }));
vi.mock("./memoryEngine", async (actual) => ({
  ...(await actual<typeof import("./memoryEngine")>()),
  engineJson: vi.fn(async (path: string, init?: { json?: unknown }) => {
    engine.calls.push({ path, init });
    return { cleared: 2 };
  }),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string) => {
    if (command === "engine_owner_key") return "k".repeat(64);
    throw new Error(`Unexpected command: ${command}`);
  }),
}));

import { clearSolvedFindings, decideCard, findingTab, parseCard, parseFeed, parseFindings, projectMatches } from "./ownerConsole";

afterEach(() => {
  engine.calls = [];
});

/**
 * THE OWNER'S ANSWER CARRIES THE OWNER APP'S KEY (the engine's fourth review, 2026-11-24, A): the engine takes a commit-gate
 * card's answer only from the owner in person, and the desktop is that by its key. Fails if an answer goes out without it.
 */
describe("answering a card", () => {
  it("sends the owner app's key with the answer", async () => {
    engine.calls = [];
    await decideCard("t1", "approve").catch(() => undefined);
    const sent = engine.calls[0]?.init as { json?: unknown; headers?: Record<string, string> } | undefined;
    expect(sent?.json).toEqual({ token: "t1", verb: "approve", note: "", pin: "" });
    expect(sent?.headers?.["x-incord-owner-key"]).toBe("k".repeat(64));
  });
});

describe("the Audit page's tabs", () => {
  it("keeps solved findings apart from open ones and from those waiting on the owner", () => {
    expect(["open", "disputed", "reaffirmed", "approved"].map(findingTab)).toEqual(["open", "open", "open", "open"]);
    expect(findingTab("needs_human")).toBe("needs");
    expect(findingTab("resolved")).toBe("solved");
    expect(findingTab("withdrawn")).toBe("solved");
    // A status this build does not know yet stays in sight.
    expect(findingTab("reviewing")).toBe("open");
  });

  it("clears solved findings for one folder through their own route, never the clear-everything one", async () => {
    await expect(clearSolvedFindings("D:/Projects/app")).resolves.toBe(2);
    expect(engine.calls).toEqual([
      { path: "/v1/memory/audit/findings/clear_solved", init: { json: { cwd: "D:/Projects/app" } } },
    ]);
  });
});

describe("projectMatches", () => {
  it("matches a path, its name, or a shared last segment", () => {
    expect(projectMatches("D:/Projects/app", "d:\\projects\\app")).toBe(true);
    expect(projectMatches("app", "D:/Projects/app")).toBe(true);
    expect(projectMatches("C:/Old/app", "D:/New/app")).toBe(true);
  });

  it("keeps other projects and unassigned rows out", () => {
    expect(projectMatches("D:/Projects/app", "D:/Projects/site")).toBe(false);
    expect(projectMatches("app", "")).toBe(false);
    expect(projectMatches("", "anything")).toBe(true);
  });
});

describe("owner console shapes", () => {
  it("reads a feed post", () => {
    const [post] = parseFeed({
      posts: [{ id: "p1", at: 5, by: "proxy", kind: "status", project: "app", text: "Done.", reply_to: "a1" }],
    });
    expect(post).toEqual({ id: "p1", at: 5, by: "proxy", kind: "status", project: "app", text: "Done.", replyTo: "a1" });
  });

  it("reads a decision card", () => {
    const card = parseCard({
      token: "t", title: "Run", detail: "cargo test", severity: 3, source: "forward", project: "app",
      created_at: 9, pin_required: true, proxy_reviewed: true, proxy_note: "Escalated", round: 1,
    });
    expect(card).toMatchObject({ token: "t", severity: 3, pinRequired: true, proxyReviewed: true, round: 1 });
  });

  // Fails if an engine question's picture lines stay in its words, or a colour name is not drawn.
  it("reads a question option's picture from its description's lines", () => {
    const card = parseCard({
      token: "t",
      questions: [
        {
          question: "Which look?",
          options: [
            { label: "Ocean", description: "Calm.\nswatches: #0b1020 #1d4ed8\ntag: Cool" },
            { label: "Navy", description: "" },
            { label: "Plain", description: "Just words." },
          ],
        },
      ],
    });
    expect(card.questions[0]!.options).toEqual([
      { label: "Ocean", description: "Calm.", tag: "Cool", swatches: ["#0b1020", "#1d4ed8"] },
      { label: "Navy", description: "", swatches: ["#000080"] },
      { label: "Plain", description: "Just words." },
    ]);
  });

  it("reads a finding with its rounds", () => {
    const [finding] = parseFindings({
      findings: [{
        id: "f1", file: "src/a.rs", symbol: "run", category: "bug", severity: 4, status: "disputed",
        rounds: [{ author: "auditor", text: "Off by one", at: 1 }, { author: "coder", text: "Intended", at: 2 }],
        updated_at: 2,
      }],
    });
    expect(finding.rounds.map((r) => r.author)).toEqual(["auditor", "coder"]);
    expect(finding.status).toBe("disputed");
  });
});
