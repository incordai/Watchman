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
import { setIncuTestDriver } from "./incuClient";
import { buildProactiveUmaTopicContext, normalizeUmaTopic } from "./umaLearning";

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

  it("drives Incu computer-use reads, social browser post prep, folder organization, and instant stop from Uma", async () => {
    const incuCalls: Array<{ tool: string; args: Record<string, unknown> }> = [];
    const stopSpy = vi.fn(async () => true);
    setIncuTestDriver(async (tool, args) => {
      incuCalls.push({ tool, args });
      return {
        ok: true,
        content: [{ type: "text", text: JSON.stringify({ ok: true, tool, echo: args }) }],
      };
    }, stopSpy);

    try {
      const readBlock = [
        "```watchman_tool",
        '{"tool":"computer_list_apps","query":"chrome"}',
        '{"tool":"computer_clipboard_get"}',
        '{"tool":"computer_file_list","path":"Downloads"}',
        "```",
      ].join("\n");
      const readRes = await runWatchmanLiveToolCalls(extractWatchmanLiveToolCalls(readBlock).calls);
      expect(readRes.failed).toEqual([]);
      expect(readRes.toolResultsBlock).toContain("Installed System Apps");
      expect(readRes.toolResultsBlock).toContain("System Clipboard");
      expect(readRes.toolResultsBlock).toContain("Folder Contents (Downloads)");

      const actionBlock = [
        "Opening Chrome and preparing your X post.",
        "```watchman",
        '{"tool":"computer_open_url","args":{"site":"google","query":"BTC price","browser":"Google Chrome"}}',
        '{"tool":"computer_social_post","args":{"platform":"x","text":"Watchman v1.1 is live!","image_path":"Desktop/demo.png","browser":"Google Chrome"}}',
        '{"tool":"computer_file_organize","args":{"mode":"sort_by_type","folder":"Downloads","dry_run":false}}',
        '{"tool":"computer_file_write","args":{"path":"Desktop/todo.md","content":"# Todo"}}',
        '{"tool":"computer_stop","args":{}}',
        "```",
      ].join("\n");
      const actionRes = await runWatchmanActionCalls(extractWatchmanActionCalls(actionBlock).calls);
      expect(actionRes.failed).toEqual([]);
      expect(actionRes.executed).toEqual([
        "watchman.computer_open_url",
        "watchman.computer_social_post",
        "watchman.computer_file_organize",
        "watchman.computer_file_write",
        "watchman.computer_stop",
      ]);
      expect(incuCalls.some((c) => c.tool === "open_url" && c.args.site === "x_post")).toBe(true);
      expect(incuCalls.some((c) => c.tool === "clipboard_set" && c.args.text === "Watchman v1.1 is live!")).toBe(true);
      expect(incuCalls.some((c) => c.tool === "file_open" && c.args.path === "Desktop/demo.png")).toBe(true);
      expect(incuCalls.some((c) => c.tool === "file_organize" && c.args.mode === "sort_by_type")).toBe(true);
      expect(stopSpy).toHaveBeenCalledTimes(1);
    } finally {
      setIncuTestDriver(null);
    }
  });

  it("reverses file moves, restores clipboard & overwritten files, and closes opened tabs via computer_undo", async () => {
    const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
    setIncuTestDriver(async (tool, args) => {
      calls.push({ tool, args });
      if (tool === "clipboard_get") {
        return { ok: true, content: [{ type: "text", text: JSON.stringify({ text: "OLD_CLIP" }) }] };
      }
      if (tool === "file_read") {
        return { ok: true, content: [{ type: "text", text: JSON.stringify({ content: "OLD_DOC" }) }] };
      }
      if (tool === "file_organize" && args.mode === "sort_by_type") {
        return {
          ok: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({
                ok: true,
                mode: "sort_by_type",
                folder: "/Users/me/Downloads",
                moves: [{ file: "a.pdf", to: "/Users/me/Downloads/Documents/a.pdf" }],
              }),
            },
          ],
        };
      }
      return { ok: true, content: [{ type: "text", text: JSON.stringify({ ok: true }) }] };
    });

    try {
      const doRes = await runWatchmanActionCalls(
        extractWatchmanActionCalls(
          [
            "```watchman",
            '{"tool":"computer_clipboard_set","args":{"text":"NEW_CLIP"}}',
            '{"tool":"computer_file_write","args":{"path":"Desktop/note.md","content":"NEW_DOC"}}',
            '{"tool":"computer_file_organize","args":{"mode":"sort_by_type","folder":"Downloads"}}',
            '{"tool":"computer_open_url","args":{"site":"x"}}',
            "```",
          ].join("\n"),
        ).calls,
      );
      expect(doRes.failed).toEqual([]);

      const undoRes = await runWatchmanActionCalls(
        extractWatchmanActionCalls('```watchman\n{"tool":"computer_undo","args":{"steps":4}}\n```').calls,
      );
      expect(undoRes.failed).toEqual([]);
      // 1. Closed opened browser tab
      expect(calls.some((c) => c.tool === "key")).toBe(true);
      // 2. Reinstated moved file back to Downloads
      expect(
        calls.some(
          (c) =>
            c.tool === "file_organize" &&
            c.args.mode === "move" &&
            c.args.source === "/Users/me/Downloads/Documents/a.pdf" &&
            c.args.destination === "/Users/me/Downloads/a.pdf",
        ),
      ).toBe(true);
      // 3. Restored prior file contents
      expect(calls.some((c) => c.tool === "file_write" && c.args.content === "OLD_DOC")).toBe(true);
      // 4. Restored prior clipboard text
      expect(calls.some((c) => c.tool === "clipboard_set" && c.args.text === "OLD_CLIP")).toBe(true);
    } finally {
      setIncuTestDriver(null);
    }
  });

  it("records topic-indexed mistakes, lessons, and calendar-synced todos into Agent DNA + AI KB + Personal DNA", async () => {
    const requests: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        requests.push({ url, method, body });
        if (url.includes("/v1/memory/dna/ai/refine")) {
          return json({
            exemplar: {
              id: String(body.id ?? "uma_topic_test"),
              category: String(body.category ?? "topic:general"),
            },
          });
        }
        return json({ ok: true });
      }),
    );

    const res = await runWatchmanActionCalls(
      extractWatchmanActionCalls(
        [
          "```watchman",
          '{"tool":"record_mistake","args":{"topic":"paint job","mistake":"Drew messy thick sketch lines","avoid_rule":"Never use thick default brush for sketches","correct_behavior":"Switch to thin pencil tool first"}}',
          '{"tool":"record_lesson","args":{"topic":"paint job","lesson":"Use canvas grid before sketching","do_rule":"Enable canvas grid before starting any paint sketch"}}',
          '{"tool":"record_todo","args":{"topic":"launch","title":"Call Raj about launch","due_iso":"2026-12-15T16:00:00Z","remind_minutes_before":15}}',
          "```",
        ].join("\n"),
      ).calls,
    );

    expect(res.failed).toEqual([]);
    expect(res.executed).toEqual([
      "watchman.record_mistake",
      "watchman.record_lesson",
      "watchman.record_todo",
    ]);

    // 1. Agent DNA exemplars grouped cleanly under `topic:paint-job`
    const refines = requests.filter((r) => r.url.includes("/v1/memory/dna/ai/refine"));
    expect(refines).toHaveLength(2);
    expect(refines[0]!.body.id).toBe("uma_topic_paint_job");
    expect(refines[0]!.body.category).toBe("topic:paint-job");
    expect(refines[0]!.body.add_avoid_rules).toEqual(["[paint job] Never use thick default brush for sketches"]);
    expect(refines[0]!.body.add_do_rules).toEqual(["[paint job] Switch to thin pencil tool first"]);
    expect(refines[1]!.body.id).toBe("uma_topic_paint_job");
    expect(refines[1]!.body.add_do_rules).toEqual(["[paint job] Enable canvas grid before starting any paint sketch"]);

    // 2. AI KB Tantivy topic index ingested for mistake, lesson, and todo
    const kbIngests = requests.filter((r) => r.url.includes("/v1/memory/dna/ai/kb/ingest"));
    expect(kbIngests).toHaveLength(3);
    const mistakeCard = (kbIngests[0]!.body.cards as Array<Record<string, unknown>>)[0]!;
    expect(mistakeCard.source).toBe("uma_mistake");
    expect(mistakeCard.topic).toBe("paint job");
    expect(mistakeCard.topic_links).toContain("paint job");

    // 3. Personal DNA topic-tagged todo entry
    const todoPut = requests.find((r) => r.url.includes("uma.todo%3Alaunch%3Acall-raj-about-launch"));
    expect(todoPut).toBeDefined();
    expect(String(todoPut!.body.value)).toContain("[topic:launch]");
    expect(String(todoPut!.body.value)).toContain("[TODO] Call Raj about launch");
    expect(String(todoPut!.body.value)).toContain("remind 15m before");
  });

  it("proactively pushes topic-matched mistakes, lessons & due-soon todos WITHOUT agent search", async () => {
    expect(normalizeUmaTopic("Paint Job")).toEqual({
      label: "paint job",
      slug: "paint-job",
      tokens: ["paint", "job"],
    });
    expect(normalizeUmaTopic(undefined, "Created a messy sketch in Paint").tokens).toContain("paint");

    const now = Date.parse("2026-12-15T12:00:00Z");
    const sampleIdentity = [
      {
        field_id: "uma.mistake:paint-job:thick-brush",
        group: "agent_mistakes",
        value: "[topic:paint job] Mistake: Used thick brush | Avoid: Never use thick default brush | Fix: Use thin pencil tool",
        confidence: 0.98,
        locked_by_owner: false,
        sources: [],
        created_at: "2026-12-15T10:00:00Z",
        updated_at: "2026-12-15T10:00:00Z",
      },
      {
        field_id: "uma.lesson:paint-job:enable-grid",
        group: "agent_lessons",
        value: "[topic:paint job] Lesson: Enable canvas grid before starting any paint sketch",
        confidence: 0.98,
        locked_by_owner: false,
        sources: [],
        created_at: "2026-12-15T10:05:00Z",
        updated_at: "2026-12-15T10:05:00Z",
      },
      {
        field_id: "uma.todo:launch:call-raj",
        group: "plans",
        value: "[topic:launch] [TODO] Call Raj about launch · Due: 2026-12-15T16:00:00Z (remind 15m before)",
        confidence: 0.98,
        locked_by_owner: false,
        sources: [],
        created_at: "2026-12-15T10:00:00Z",
        updated_at: "2026-12-15T10:00:00Z",
      },
      {
        field_id: "uma.todo:vacation:book-flight",
        group: "plans",
        value: "[topic:vacation] [TODO] Book flight to Tokyo · Due: 2027-02-01T10:00:00Z (remind 60m before)",
        confidence: 0.98,
        locked_by_owner: false,
        sources: [],
        created_at: "2026-12-15T10:00:00Z",
        updated_at: "2026-12-15T10:00:00Z",
      },
    ];

    // Next time user asks to sketch in paint -> paint job mistakes & lessons are GIVEN automatically
    const paintCtx = await buildProactiveUmaTopicContext("create a sketch on paint", undefined, {
      queryAiDna: async () => [
        {
          id: "uma_topic_paint_job",
          category: "topic:paint-job",
          situation: "Topic: paint job. Sketching in Paint app",
          mood_cue: "",
          relationship_tier: "",
          channel: "chat",
          persona_role: "assistant",
          do_rules: ["[paint job] Switch to thin pencil tool first"],
          avoid_rules: ["[paint job] Never use thick default brush for sketches"],
          example_responses: [],
          source: "owner_refined",
          version: 1,
          updated_at: "2026-12-15T10:00:00Z",
        },
      ],
      queryAiKb: async () => [],
      fetchDnaIdentity: async () => sampleIdentity,
      nowMs: () => now,
    });

    expect(paintCtx).toContain("TOPIC: paint job · MISTAKE — NEVER REPEAT");
    expect(paintCtx).toContain("Never use thick default brush");
    expect(paintCtx).toContain("TOPIC: paint job · LESSON — FOLLOW");
    expect(paintCtx).toContain("Enable canvas grid");
    // Due-soon launch todo (4h away) is surfaced, far-future vacation todo is NOT injected
    expect(paintCtx).toContain("DUE-SOON TODO");
    expect(paintCtx).toContain("Call Raj about launch");
    expect(paintCtx).not.toContain("Book flight to Tokyo");

    // Unrelated query with no due-soon todos returns empty string (zero prompt bloat)
    const unrelated = await buildProactiveUmaTopicContext("what is the quadratic formula?", undefined, {
      queryAiDna: async () => [],
      queryAiKb: async () => [],
      fetchDnaIdentity: async () => sampleIdentity.filter((r) => !r.field_id.includes("call-raj")),
      nowMs: () => now,
    });
    expect(unrelated).toBe("");
  });
});
