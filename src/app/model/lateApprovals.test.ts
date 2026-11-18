// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import { parseCard, type OwnerCard } from "../../features/memory/model/ownerConsole";
import type { Session } from "../../features/sessions/model/session";
import {
  approvedAction,
  awaitingApprovals,
  createLateApprovalResumer,
  lateApprovalPrompt,
  lateApprovalRequestId,
  type LateApprovalDeps,
} from "./lateApprovals";

const NOW = 2_000_000;

/** A card as GET /v1/owner/history sends it (engine f707d1f1). */
function card(over: Record<string, unknown> = {}): OwnerCard {
  return parseCard({
    token: "tok1",
    title: "Run `npm publish`",
    source: "guard",
    verb: "approve",
    delivery: "awaiting",
    wait_until: NOW - 60,
    session_id: "cli-123",
    cwd: "D:\\Projects\\X",
    decided_at: NOW - 30,
    ...over,
  });
}

describe("lateApprovalPrompt", () => {
  // The owner was told "the owner approved it" for a card the proxy decided.
  it("names who approved, as the card records it", () => {
    expect(lateApprovalPrompt(card({ decided_by: "proxy" }))).toMatch(/^Your proxy approved it after you stopped waiting: Run `npm publish`\./);
    expect(lateApprovalPrompt(card({ decided_by: "owner" }))).toMatch(/^The owner approved it after/);
    expect(lateApprovalPrompt(card({ decided_by: "" }))).toMatch(/^It was approved after/);
  });

  // The live test, 2026-11-18: a fresh thread got "Guard blocked (Rule 12) ... do it now" and had to ask the owner
  // which package. The approved action itself is handed over, without the engine's own lines.
  it("hands over the approved action itself, and lets an action already done be left", () => {
    const detail =
      "project: /Users/me/Projects/table-pool\nsession: 582f600d\ncommand: Edit file: /Users/me/Projects/table-pool/package.json\n\n" +
      'change:\n--- replaces\n  "type": "module",\n+++ with\n  "type": "module",\n  "engines": { "node": ">=22.12.0" },\n\n' +
      "Approve = allow it (releases the waiting command, or arms ONE retry). Dismiss = keep it blocked.";
    const prompt = lateApprovalPrompt(card({ decided_by: "owner", title: "Guard blocked (Rule 12)", detail }));
    expect(prompt).toContain("command: Edit file: /Users/me/Projects/table-pool/package.json");
    expect(prompt).toContain('"engines": { "node": ">=22.12.0" }');
    expect(prompt).toContain("already done another way");
    expect(prompt).not.toMatch(/project: |session: |Approve = /);
    expect(approvedAction("x".repeat(2_500)).endsWith("[cut]")).toBe(true);
  });
});

function session(over: Partial<Session> = {}): Session {
  return { id: "w1", cwd: "D:/Projects/X", blocks: [], providerSessionId: "cli-123", ...over } as Session;
}

function setup(over: Partial<LateApprovalDeps> = {}, open: Session | null = session()) {
  const sent: { id: string; prompt: string; requestId: string }[] = [];
  const claims: string[] = [];
  const reports: string[] = [];
  const marks: string[] = [];
  const deps: LateApprovalDeps = {
    fetchDecided: async () => [card()],
    findSession: async (c) => (c.sessionId === "cli-123" ? "w1" : null),
    openSession: async () => open,
    claim: async (token) => {
      claims.push(token);
      return true;
    },
    submit: (id, prompt, requestId, mark) => {
      sent.push({ id, prompt, requestId });
      marks.push(mark.origin);
      return true;
    },
    report: (problem) => reports.push(problem),
    nowSecs: () => NOW,
    ...over,
  };
  return { run: createLateApprovalResumer(deps), sent, claims, reports, marks };
}

describe("awaitingApprovals", () => {
  it("takes only approved guard cards armed here whose agent stopped waiting", () => {
    const keep = [card(), card({ token: "s", source: "standing" })];
    const drop = [
      card({ token: "r", verb: "dismiss" }),
      card({ token: "w", wait_until: NOW + 30 }),
      card({ token: "d", delivery: "delivered" }),
      card({ token: "p", delivery: "spent" }),
      card({ token: "x", delivery: "remote" }),
      card({ token: "n", session_id: "" }),
      card({ token: "a", source: "audit" }),
      card({ token: "o", wait_until: undefined }),
    ];
    expect(awaitingApprovals([...keep, ...drop], NOW).map((c) => c.token)).toEqual(["tok1", "s"]);
  });
});

describe("who an approval is marked as", () => {
  /**
   * The proxy approves as the owner and memory counts both, by their own marks.
   * FAILS if the proxy's approval is marked as the owner's or as Watchman's, or an approval
   * nobody is named for is taken for either.
   */
  it.each([
    ["owner", "owner"],
    ["proxy", "proxy"],
    ["", "automated:approval"],
  ])("marks a card decided by %j as %s", async (decidedBy, origin) => {
    const { run, marks } = setup({ fetchDecided: async () => [card({ decided_by: decidedBy })] });
    await run();
    expect(marks).toEqual([origin]);
  });
});

describe("resuming a late approval", () => {
  it("claims the delivery, then tells the stopped agent to go ahead, once", async () => {
    const { run, sent, claims } = setup();
    expect(await run()).toEqual(["tok1"]);
    expect(claims).toEqual(["tok1"]);
    expect(sent).toEqual([
      { id: "w1", prompt: lateApprovalPrompt(card()), requestId: lateApprovalRequestId("tok1") },
    ]);
    expect(sent[0]!.prompt).toContain("Run `npm publish`");

    // The engine still lists it until its next read: a second pass sends nothing.
    expect(await run()).toEqual([]);
    expect(claims).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  it("claims before it sends, and sends nothing when the agent's own prompt won the claim", async () => {
    const order: string[] = [];
    const { run, sent } = setup({
      claim: async () => {
        order.push("claim");
        return false;
      },
    });
    expect(await run()).toEqual([]);
    expect(order).toEqual(["claim"]);
    expect(sent).toEqual([]);
  });

  it("waits while the agent is still working, and resumes once it stops", async () => {
    let open = session({ busy: true });
    const { run, sent, claims } = setup({ openSession: async () => open });
    expect(await run()).toEqual([]);
    expect(claims).toEqual([]);

    open = session();
    expect(await run()).toEqual(["tok1"]);
    expect(sent).toHaveLength(1);
  });

  it("leaves a session alone while it holds an unsent draft", async () => {
    const draft = { id: "b1", role: "user", text: "half-typed", draft: true } as Session["blocks"][number];
    const { run, sent, claims } = setup({}, session({ blocks: [draft] }));
    expect(await run()).toEqual([]);
    expect(claims).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("sends nothing for a refusal", async () => {
    const { run, sent, claims } = setup({ fetchDecided: async () => [card({ verb: "dismiss" })] });
    expect(await run()).toEqual([]);
    expect(claims).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("leaves an agent Watchman does not run to the engine's own delivery", async () => {
    const { run, sent, claims } = setup({ fetchDecided: async () => [card({ session_id: "elsewhere" })] });
    expect(await run()).toEqual([]);
    expect(claims).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("does not claim again for a resume already sent under this card", async () => {
    const earlier = {
      id: "b1",
      role: "user",
      text: "go",
      appRequestId: lateApprovalRequestId("tok1"),
    } as Session["blocks"][number];
    const { run, sent, claims } = setup({}, session({ blocks: [earlier] }));
    expect(await run()).toEqual([]);
    expect(claims).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("tells the owner when a won claim could not be sent, instead of losing it silently", async () => {
    const { run, reports } = setup({ submit: () => false });
    expect(await run()).toEqual([]);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toContain("Run `npm publish`");
  });

  it("tries again on the next pass when the engine could not be reached", async () => {
    const claim = vi.fn().mockRejectedValueOnce(new Error("engine down")).mockResolvedValue(true);
    const { run, sent } = setup({ claim });
    await expect(run()).rejects.toThrow("engine down");
    expect(await run()).toEqual(["tok1"]);
    expect(sent).toHaveLength(1);
  });

  it("skips a pass that starts while another is still running", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let claimed = 0;
    const { run, sent } = setup({
      claim: async () => {
        claimed += 1;
        await gate;
        return true;
      },
    });
    const first = run();
    expect(await run()).toEqual([]);
    release();
    expect(await first).toEqual(["tok1"]);
    expect(claimed).toBe(1);
    expect(sent).toHaveLength(1);
  });
});
