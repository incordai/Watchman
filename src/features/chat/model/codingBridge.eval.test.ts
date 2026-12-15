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
  extractWatchmanLiveToolCalls,
  runWatchmanActionCalls,
  runWatchmanLiveToolCalls,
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

  it("exposes full Watchman Operator read tools to Uma by default (models, notes, worktrees, folders, session turns)", async () => {
    registerCodingBridgeHost({
      listSessions: () => [makeSession()],
      readSession: async (id) => ({
        id,
        title: "Chat Cards & Wake Word",
        cwd: "D:/Projects/watchman",
        project: "watchman",
        busy: false,
        turns: [{ role: "user", text: "Fix meters" }, { role: "assistant", text: "Done" }],
      }),
      sendToSession: async () => ({ ok: true, detail: "sent" }),
      draftToSession: async () => ({ ok: true, detail: "drafted" }),
      listProjects: () => [{ cwd: "D:/Projects/watchman", name: "watchman" }],
      listModels: () => [
        { harness: "codex", available: true, defaultModel: "codex:gpt-6.3-sol", models: [{ id: "codex:gpt-6.3-sol", name: "GPT-6.3 Sol" }] },
      ],
      listNotes: async () => [
        { id: "note-1", title: "Release Plan", preview: "Ship Mac build tonight", tags: ["release"] },
      ],
      readNote: async (id) =>
        id === "note-1"
          ? { id: "note-1", title: "Release Plan", body: "Ship Mac build tonight with Operator tools.", tags: ["release"] }
          : null,
      listWorktrees: async () => [{ path: "D:/Projects/watchman", branch: "main", isMain: true }],
      listFolders: () => [{ id: "f-1", name: "Sprint", sessionIds: ["sess-watchman"] }],
    });

    const toolBlock = [
      "```watchman_tool",
      '{"tool":"models_list"}',
      '{"tool":"notes_list","query":"Release"}',
      '{"tool":"notes_read","title":"Release Plan"}',
      '{"tool":"worktrees_list","project":"watchman"}',
      "```",
    ].join("\n");
    const { calls } = extractWatchmanLiveToolCalls(toolBlock);
    expect(calls.map((c) => c.tool)).toEqual(["models_list", "notes_list", "notes_read", "worktrees_list"]);

    const res = await runWatchmanLiveToolCalls(calls);
    expect(res.failed).toEqual([]);
    expect(res.toolResultsBlock).toContain("codex:gpt-6.3-sol");
    expect(res.toolResultsBlock).toContain("Release Plan");
    expect(res.toolResultsBlock).toContain("Ship Mac build tonight with Operator tools.");
    expect(res.toolResultsBlock).toContain("main → D:/Projects/watchman [main]");

    const secondBlock = [
      "```watchman_tool",
      '{"tool":"folders_list","project":"watchman"}',
      '{"tool":"coding_read_session","session_id":"sess-watchman"}',
      "```",
    ].join("\n");
    const res2 = await runWatchmanLiveToolCalls(extractWatchmanLiveToolCalls(secondBlock).calls);
    expect(res2.failed).toEqual([]);
    expect(res2.toolResultsBlock).toContain("Sprint");
    expect(res2.toolResultsBlock).toContain("Fix meters");
  });

  it("executes Uma Operator write actions (sessions_start with destructive draft guard, notes_write, worktrees_create, folders_move)", async () => {
    const startSpy = vi.fn(async (args) => ({
      ok: true,
      sessionId: "uma-1",
      mode: args.draft ? ("drafted" as const) : ("started" as const),
      detail: "ok",
    }));
    const saveNoteSpy = vi.fn(async (args) => ({ ok: true, id: "note-9", title: args.title || "Note", detail: "saved" }));
    const createWtSpy = vi.fn(async () => ({ ok: true, path: "D:/Projects/watchman-wt", branch: "feat/uma", detail: "created" }));
    const moveFolderSpy = vi.fn(() => ({ ok: true, folderId: "f-2", folderName: "Research", detail: "moved" }));

    registerCodingBridgeHost({
      listSessions: () => [makeSession()],
      readSession: async () => null,
      sendToSession: async () => ({ ok: true, detail: "sent" }),
      draftToSession: async () => ({ ok: true, detail: "drafted" }),
      listProjects: () => [{ cwd: "D:/Projects/watchman", name: "watchman" }],
      startSession: startSpy,
      saveNote: saveNoteSpy,
      createWorktree: createWtSpy,
      moveSessionToFolder: moveFolderSpy,
    });

    const actionBlock = [
      "Done!",
      "```watchman",
      '{"tool":"sessions_start","args":{"project":"watchman","prompt":"Audit chat accessibility","harness":"codex"}}',
      '{"tool":"sessions_start","args":{"project":"watchman","prompt":"Run git push --force to main"}}',
      '{"tool":"notes_write","args":{"title":"Uma Plan","body":"Ship v1.1","tags":["launch"],"project":"watchman"}}',
      '{"tool":"worktrees_create","args":{"project":"watchman","branch":"feat/uma","base":"HEAD"}}',
      '{"tool":"folders_move","args":{"project":"watchman","session_id":"sess-watchman","new_folder_name":"Research"}}',
      "```",
    ].join("\n");

    const { calls, cleanText } = extractWatchmanActionCalls(actionBlock);
    expect(cleanText).toBe("Done!");
    expect(calls).toHaveLength(5);

    const res = await runWatchmanActionCalls(calls);
    expect(res.failed).toEqual([]);
    expect(res.executed).toEqual([
      "watchman.sessions_start",
      "watchman.sessions_start",
      "watchman.notes_write",
      "watchman.worktrees_create",
      "watchman.folders_move",
    ]);
    // Safe task launches live; destructive task is automatically downgraded to draft!
    expect(startSpy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ cwd: "D:/Projects/watchman", draft: false, harness: "codex" }),
    );
    expect(startSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ cwd: "D:/Projects/watchman", draft: true }),
    );
    expect(saveNoteSpy).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Uma Plan", body: "Ship v1.1", sourceCwd: "D:/Projects/watchman" }),
    );
    expect(createWtSpy).toHaveBeenCalledWith("D:/Projects/watchman", "feat/uma", "HEAD", false);
    expect(moveFolderSpy).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: "D:/Projects/watchman", sessionId: "sess-watchman", newFolderName: "Research" }),
    );
  });
});
