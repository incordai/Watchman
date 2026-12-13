// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildLiveCodingSnapshot,
  dispatchCodingMessageFromUma,
  isDestructiveCodingInstruction,
  registerCodingBridgeHost,
  type CodingSessionSummary,
} from "./codingBridge";
import {
  detectPersonalToolNeeds,
  extractWatchmanActionCalls,
  runWatchmanActionCalls,
} from "./personalTools";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function makeSession(overrides: Partial<CodingSessionSummary> = {}): CodingSessionSummary {
  return {
    id: "sess-watchman",
    title: "Chat Cards & Wake Word",
    cwd: "D:/Projects/watchman",
    project: "watchman",
    harness: "claude",
    model: "claude-sonnet-4-5",
    busy: true,
    queuedCount: 1,
    hasDraft: false,
    lastUserPrompt: "add ghost buttons to chat cards",
    lastAssistantSnippet: "Updated RadarChartBox and NewsBox with ghost buttons.",
    ...overrides,
  };
}

describe("Uma Coding Bridge + Shared Station RAM Memory (eval)", () => {
  beforeEach(() => {
    localStorage.clear();
    registerCodingBridgeHost(null);
  });

  afterEach(() => {
    registerCodingBridgeHost(null);
    vi.unstubAllGlobals();
  });

  it("merges open Watchman sessions + GET /v1/memory/intake/state + GET /v1/agents/live into one compact snapshot", async () => {
    registerCodingBridgeHost({
      listSessions: () => [makeSession()],
      readSession: async () => null,
      sendToSession: async () => ({ ok: true, detail: "ok" }),
      draftToSession: async () => ({ ok: true, detail: "ok" }),
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), "http://127.0.0.1:9180");
        if (url.pathname === "/v1/memory/intake/state") {
          return json({
            ok: true,
            sessions: [
              {
                session_id: "sess-watchman",
                cwd: "D:/Projects/watchman",
                project: "watchman",
                topic: "wake-word-uma",
                compact_state: "Wiring Hey Uma standby wake-word + coding bridge.",
                recent_files: ["src/features/voice/model/wakeWord.ts"],
                last_access_unix: 1_796_100_000,
              },
              {
                session_id: "sess-inmem",
                cwd: "D:/Projects/inmem",
                project: "inmem",
                topic: "station-ram",
                compact_state: "Exposing GET /v1/memory/intake/state to Proxy & Auditor.",
                recent_files: ["src/api/intake_api.rs"],
                last_access_unix: 1_796_100_005,
              },
            ],
          });
        }
        if (url.pathname === "/v1/agents/live") {
          return json({
            sessions: [
              {
                session: "cli-codex-9",
                cwd: "D:/Projects/inveda",
                last_ms: 1_796_100_009_000,
                items: [{ kind: "tool", text: "cargo test --lib" }],
              },
            ],
          });
        }
        return json({}, 404);
      }),
    );

    const snap = await buildLiveCodingSnapshot();
    expect(snap.sessions).toHaveLength(1);
    expect(snap.ramStates).toHaveLength(2);
    expect(snap.liveAgents).toHaveLength(1);
    expect(snap.text).toContain("[BUSY (1 queued)] watchman");
    expect(snap.text).toContain("wake-word-uma");
    expect(snap.text).toContain("add ghost buttons to chat cards");
    expect(snap.text).toContain("[RAM] inmem");
    expect(snap.text).toContain("[TERMINAL] inveda");
  });

  it("sends coding instructions directly via Smart Auto queue/steer when target is unambiguous", async () => {
    const sendSpy = vi.fn(async () => ({ ok: true, detail: "queued via smart auto" }));
    const draftSpy = vi.fn(async () => ({ ok: true, detail: "drafted" }));
    registerCodingBridgeHost({
      listSessions: () => [makeSession({ busy: true })],
      readSession: async () => null,
      sendToSession: sendSpy,
      draftToSession: draftSpy,
    });

    const res = await dispatchCodingMessageFromUma({
      project: "watchman",
      prompt: "Also add unit tests for dark mode contrast.",
    });

    expect(res.ok).toBe(true);
    expect(res.mode).toBe("sent");
    expect(res.detail).toContain("Smart Auto queue/steer");
    expect(sendSpy).toHaveBeenCalledWith(
      "sess-watchman",
      "[From Uma]: Also add unit tests for dark mode contrast.",
    );
    expect(draftSpy).not.toHaveBeenCalled();
  });

  it("routes destructive coding instructions to coding_draft for owner review instead of auto-sending", async () => {
    expect(isDestructiveCodingInstruction("run git push --force to main")).toBe(true);
    expect(isDestructiveCodingInstruction("rm -rf dist and deploy to production")).toBe(true);
    expect(isDestructiveCodingInstruction("add a unit test for wakeWord.ts")).toBe(false);

    const sendSpy = vi.fn(async () => ({ ok: true, detail: "sent" }));
    const draftSpy = vi.fn(async () => ({ ok: true, detail: "drafted" }));
    registerCodingBridgeHost({
      listSessions: () => [makeSession()],
      readSession: async () => null,
      sendToSession: sendSpy,
      draftToSession: draftSpy,
    });

    const res = await dispatchCodingMessageFromUma({
      project: "watchman",
      prompt: "run git push --force origin main right now",
    });

    expect(res.ok).toBe(true);
    expect(res.mode).toBe("drafted");
    expect(draftSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it("refuses to guess when 2+ distinct coding projects are open and target was not specified", async () => {
    const sendSpy = vi.fn(async () => ({ ok: true, detail: "sent" }));
    registerCodingBridgeHost({
      listSessions: () => [
        makeSession({ id: "s1", project: "watchman", cwd: "D:/Projects/watchman" }),
        makeSession({ id: "s2", project: "inmem", cwd: "D:/Projects/inmem", title: "RAM Store" }),
      ],
      readSession: async () => null,
      sendToSession: sendSpy,
      draftToSession: async () => ({ ok: true, detail: "drafted" }),
    });

    const res = await dispatchCodingMessageFromUma({
      prompt: "fix the build error",
    });

    expect(res.ok).toBe(false);
    expect(res.mode).toBe("ambiguous");
    expect(res.detail).toContain("watchman");
    expect(res.detail).toContain("inmem");
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it("falls back to POST /v1/agents/message for live external terminal CLI agents (like Proxy/Auditor)", async () => {
    let postedBody: Record<string, unknown> | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), "http://127.0.0.1:9180");
        if (url.pathname === "/v1/agents/live") {
          return json({
            sessions: [
              {
                session: "claude-term-42",
                cwd: "D:/Projects/inmem",
                last_ms: Date.now(),
                items: [{ kind: "prompt", text: "fix router" }],
              },
            ],
          });
        }
        if (url.pathname === "/v1/agents/message" && init?.method === "POST") {
          postedBody = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
          return json({ sent_to: "claude-term-42", live: true });
        }
        return json({}, 404);
      }),
    );

    const res = await dispatchCodingMessageFromUma({
      project: "inmem",
      prompt: "also add a test for GET /v1/memory/intake/state",
    });

    expect(res.ok).toBe(true);
    expect(res.mode).toBe("peer_sent");
    expect(postedBody).toMatchObject({
      to: "claude-term-42",
      cwd: "D:/Projects/inmem",
      from: "Uma",
    });
  });

  it("detects typo-tolerant coding prompts and executes watchman coding_send action fences", async () => {
    expect(detectPersonalToolNeeds("can u chek teh staturd of cosig work").coding).toBe(true);
    expect(detectPersonalToolNeeds("tell the coder to add wake word support").coding).toBe(true);
    expect(detectPersonalToolNeeds("what is the weather in austin?").coding).toBe(false);

    const sendSpy = vi.fn(async () => ({ ok: true, detail: "sent" }));
    registerCodingBridgeHost({
      listSessions: () => [makeSession()],
      readSession: async () => null,
      sendToSession: sendSpy,
      draftToSession: async () => ({ ok: true, detail: "drafted" }),
    });

    const reply = [
      "I've sent that straight to your Watchman coder via Smart Auto.",
      "```watchman",
      '{"tool":"coding_send","args":{"project":"watchman","prompt":"Add dark mode border polish"}}',
      "```",
    ].join("\n");

    const { calls, cleanText } = extractWatchmanActionCalls(reply);
    expect(cleanText).toBe("I've sent that straight to your Watchman coder via Smart Auto.");
    expect(calls).toHaveLength(1);

    const result = await runWatchmanActionCalls(calls);
    expect(result.executed).toEqual(["watchman.coding_send"]);
    expect(result.failed).toEqual([]);
    expect(sendSpy).toHaveBeenCalledWith(
      "sess-watchman",
      "[From Uma]: Add dark mode border polish",
    );
  });
});
