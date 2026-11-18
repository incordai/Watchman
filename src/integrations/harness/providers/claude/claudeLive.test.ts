// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyHarnessEvent } from "../../core/apply";
import { newSession } from "../../../../features/sessions/model/session";
import { contextRatio } from "../../../../features/sessions/model/contextUsage";
import {
  foldableWork,
  foldedBlocks,
  groupTurnItems,
  workSummaryLine,
} from "../../../../features/sessions/model/transcriptActivity";

const sent: string[] = [];
const spawned: string[][] = [];
let onLine: ((line: string) => void) | undefined;
let onExit: ((code?: number | null) => void) | undefined;
let onStderr: ((line: string) => void) | undefined;
const writeChild = vi.fn(async (_id: string, line: string) => {
  sent.push(line);
});

/** Lets a test hold a startup inside one of its awaits and inject a stop. */
let spawnGate: Promise<void> | undefined;
const killChild = vi.fn(async () => undefined);

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

const { appLog } = vi.hoisted(() => ({ appLog: vi.fn() }));
vi.mock("../../../../shared/appLog", () => ({ appLog }));

vi.mock("../../core/child", () => ({
  resolveClaudeBinary: async () => ({ path: "/fake/claude" }),
  spawnChild: async (_id: string, _path: string, args: string[]) => {
    spawned.push(args);
    if (spawnGate) await spawnGate;
  },
  killChild,
  // The real predicate, not a stand-in: it matches on the same literal string
  // `harness.rs` sends, so a test asserting against that string still means
  // something.
  spawnWasCancelled: (error: unknown) =>
    (error instanceof Error ? error.message : String(error)).includes(
      "Harness start was cancelled",
    ),
  unwatchChild: () => undefined,
  watchChild: (
    _id: string,
    line: (l: string) => void,
    exit: (code?: number | null) => void,
    stderr?: (l: string) => void,
  ) => {
    onLine = line;
    onExit = exit;
    onStderr = stderr;
  },
  writeChild,
}));

const {
  bindClaudeSession,
  cancelClaudeTurn,
  COMPACT_CONFIRM_MS,
  __setClaudeCompactWaitForTests,
  compactClaudeContext,
  respondClaudeApproval,
  respondClaudeQuestion,
  restoreClaudeTaskLists,
  sendClaudeTurn,
  setClaudeBinaryResolver,
  stopClaudeSession,
  stopClaudeTask,
  __claudeTestReset,
} = await import("./claude");
import type { HarnessEvent } from "../../core/types";
import { COMPACT_KEEP_DROP } from "../../core/compactPrompt";
import type {
  RuntimeMode,
  TurnIntent,
} from "../../../../features/sessions/model/session";

function parse() {
  return sent.map((line) => JSON.parse(line) as Record<string, unknown>);
}

function emit(rec: Record<string, unknown>) {
  onLine!(JSON.stringify(rec));
}

/** Lets the startup run on past the released await, so "nothing happened" means it. */
const settle = () => new Promise((r) => setTimeout(r, 20));

const waitFor = async (pred: () => boolean, label: string) => {
  for (let i = 0; i < 200; i++) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(
    `timed out waiting for ${label}; sent=${JSON.stringify(parse())}`,
  );
};

async function startTurn(
  sessionId: string,
  options: {
    runtimeMode?: RuntimeMode;
    intent?: TurnIntent;
    providerAccountId?: string;
  } = {},
) {
  const events: HarnessEvent[] = [];
  const turn = sendClaudeTurn({
    sessionId,
    cwd: "/repo",
    model: "claude:claude-sonnet-5",
    modelSettings: {},
    runtimeMode: options.runtimeMode ?? "supervised",
    intent: options.intent,
    providerAccountId: options.providerAccountId,
    text: "explore the codebase",
    attachments: [],
    onEvent: (event) => events.push(event),
  });

  await waitFor(
    () =>
      parse().some((m) => {
        const request = m.request as Record<string, unknown> | undefined;
        return request?.subtype === "initialize";
      }),
    "initialize",
  );
  emit({ type: "system", subtype: "init", session_id: "sess_1" });
  emit({
    type: "control_response",
    response: { subtype: "success", request_id: "watchman_1" },
  });
  await waitFor(() => parse().some((m) => m.type === "user"), "user prompt");
  return { events, turn };
}

/**
 * One assistant message reporting the window occupancy of the request behind it.
 *
 * Shape captured from `claude --output-format stream-json --verbose`.
 */
function reading(cacheRead: number) {
  return {
    type: "assistant",
    session_id: "sess_1",
    message: {
      content: [{ type: "text", text: "still working" }],
      usage: { input_tokens: 5, cache_read_input_tokens: cacheRead, output_tokens: 2 },
    },
  };
}

/** A turn result whose last iteration is the request the meter should read. */
function resultReading(cacheRead: number, contextWindow: number) {
  const usage = {
    input_tokens: 5,
    cache_read_input_tokens: cacheRead,
    output_tokens: 2,
  };
  return {
    type: "result",
    subtype: "success",
    session_id: "sess_1",
    usage: { ...usage, iterations: [{ type: "message", ...usage }] },
    modelUsage: { "claude-sonnet-5": { contextWindow } },
  };
}

/**
 * A turn result whose ledger holds more than one model, as it does whenever a
 * Task subagent ran on a different one.
 */
function multiModelResult(
  cacheRead: number,
  modelUsage: Record<string, number>,
) {
  return {
    ...resultReading(cacheRead, 0),
    modelUsage: Object.fromEntries(
      Object.entries(modelUsage).map(([model, contextWindow]) => [
        model,
        { contextWindow },
      ]),
    ),
  };
}

const readingEvents = (events: HarnessEvent[]) =>
  events.filter((event) => event.type === "context");

/** What Claude streams when a finished task wakes it for another turn. */
function emitFollowUpTurn(text: string) {
  emit({ type: "system", subtype: "init", session_id: "sess_1" });
  emit({
    type: "stream_event",
    session_id: "sess_1",
    event: {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text },
    },
  });
  emit({
    type: "assistant",
    session_id: "sess_1",
    message: { content: [{ type: "text", text }] },
  });
  emit({ type: "result", subtype: "success", session_id: "sess_1" });
}

/** A subagent Claude ran inline: its report comes back on the parent's stream. */
function emitInlineSubagent(taskId = "t1") {
  emit({
    type: "assistant",
    session_id: "sess_1",
    message: {
      content: [
        {
          type: "tool_use",
          id: "toolu_agent",
          name: "Task",
          input: {
            description: "Explore the auth module",
            subagent_type: "explore",
          },
        },
      ],
    },
  });
  emit({
    type: "system",
    subtype: "task_started",
    task_id: taskId,
    tool_use_id: "toolu_agent",
    description: "Explore the auth module",
    task_type: "local_agent",
  });
  emit({
    type: "user",
    session_id: "sess_1",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_agent",
          content: "Auth lives in src/auth.",
        },
      ],
    },
  });
}

function emitBackgroundBash(taskId = "b1") {
  emit({
    type: "assistant",
    session_id: "sess_1",
    message: {
      content: [
        {
          type: "tool_use",
          id: "toolu_bash",
          name: "Bash",
          input: { command: "sleep 30 && echo done", run_in_background: true },
        },
      ],
    },
  });
  emit({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: [
      {
        task_id: taskId,
        task_type: "local_bash",
        description: "Wait 30 seconds then print done",
      },
    ],
  });
  emit({
    type: "system",
    subtype: "task_started",
    task_id: taskId,
    tool_use_id: "toolu_bash",
    description: "Wait 30 seconds then print done",
    task_type: "local_bash",
  });
  emit({
    type: "user",
    session_id: "sess_1",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_bash",
          content: `Command running in background with ID: ${taskId}`,
        },
      ],
    },
  });
  emit({
    type: "stream_event",
    session_id: "sess_1",
    event: {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "waiting" },
    },
  });
  emit({
    type: "assistant",
    session_id: "sess_1",
    message: { content: [{ type: "text", text: "waiting" }] },
  });
  emit({ type: "result", subtype: "success", session_id: "sess_1" });
}

function emitBashFinished(taskId = "b1") {
  emit({ type: "system", subtype: "background_tasks_changed", tasks: [] });
  emit({
    type: "system",
    subtype: "task_updated",
    task_id: taskId,
    patch: { status: "completed" },
  });
  emit({
    type: "system",
    subtype: "task_notification",
    task_id: taskId,
    tool_use_id: "toolu_bash",
    status: "completed",
    summary:
      'Background command "sleep 30 && echo done" completed (exit code 0)',
  });
}

function backgroundUpdates(events: HarnessEvent[]): string[][] {
  return events.flatMap((event) =>
    event.type === "background.updated" ? [event.tasks] : [],
  );
}

beforeEach(() => {
  sent.length = 0;
  spawned.length = 0;
  onLine = undefined;
  onExit = undefined;
  onStderr = undefined;
  writeChild.mockClear();
  killChild.mockClear();
  spawnGate = undefined;
  setClaudeBinaryResolver(async () => ({ path: "/fake/claude" }));
  __claudeTestReset();
});

afterEach(async () => {
  await stopClaudeSession("s1");
  __claudeTestReset();
});

describe("claude streamed tool inputs", () => {
  it("replaces an empty Shell row with the complete assistant tool input", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "stream_event",
      session_id: "sess_1",
      event: {
        type: "content_block_start",
        index: 0,
        content_block: {
          type: "tool_use",
          id: "toolu_shell",
          name: "Bash",
          input: {},
        },
      },
    });
    emit({
      type: "stream_event",
      session_id: "sess_1",
      event: {
        type: "content_block_delta",
        index: 0,
        delta: {
          type: "input_json_delta",
          partial_json: '{"command":"git status',
        },
      },
    });
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_shell",
            name: "Bash",
            input: {
              command: "git status --short",
              description: "Check changes",
            },
          },
        ],
      },
    });
    emit({
      type: "user",
      session_id: "sess_1",
      message: {
        content: [
          { type: "tool_result", tool_use_id: "toolu_shell", content: "clean" },
        ],
      },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool.updated",
        callId: "toolu_shell",
        title: "git status --short",
        status: "pending",
      }),
    );
    const session = events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
    const tool = session.blocks.find(
      (block) => block.tool?.callId === "toolu_shell",
    );
    expect(tool?.text).toBe("git status --short");
    expect(tool?.tool?.status).toBe("completed");
  });

  // THE EXPLAIN TOOL IN A CLAUDE CODE SESSION (the owner, 2026-11-17): fails if the sentences of a streamed call
  // to the engine's explain tool do not reach its block, where the card plays them.
  it("carries an explain call's sentences to its block", async () => {
    const { events, turn } = await startTurn("s1");
    const start = { type: "tool_use", id: "toolu_explain", name: "mcp__memory__explain", input: {} };
    emit({ type: "stream_event", session_id: "sess_1", event: { type: "content_block_start", index: 0, content_block: start } });
    emit({
      type: "stream_event",
      session_id: "sess_1",
      event: { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"sentences":["One.","Two."]}' } },
    });
    emit({ type: "user", session_id: "sess_1", message: { content: [{ type: "tool_result", tool_use_id: "toolu_explain", content: "shown" }] } });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    const session = events.reduce(applyHarnessEvent, newSession("claude", "/repo"));
    expect(session.blocks.find((block) => block.tool?.callId === "toolu_explain")?.explain).toEqual({ sentences: ["One.", "Two."] });
  });
});

describe("claude task tools", () => {
  function emitTaskTool(
    id: string,
    name: string,
    input: Record<string, unknown>,
    result: string,
    providerSessionId = "sess_1",
  ) {
    emit({
      type: "assistant",
      session_id: providerSessionId,
      message: { content: [{ type: "tool_use", id, name, input }] },
    });
    emit({
      type: "user",
      session_id: providerSessionId,
      message: {
        content: [{ type: "tool_result", tool_use_id: id, content: result }],
      },
    });
  }

  it("builds the task list from TaskCreate and TaskUpdate, not subagent rows", async () => {
    const { events, turn } = await startTurn("s1");
    emitTaskTool(
      "toolu_c1",
      "TaskCreate",
      { subject: "Write tests", description: "Cover the parser" },
      "Task #1 created successfully: Write tests",
    );
    emitTaskTool(
      "toolu_c2",
      "TaskCreate",
      { subject: "Ship it", description: "Open the PR" },
      "Task #2 created successfully: Ship it",
    );
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", status: "in_progress" },
      "Updated task #1 status",
    );
    emitTaskTool(
      "toolu_u2",
      "TaskUpdate",
      { taskId: "1", status: "completed" },
      "Updated task #1 status",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    const session = events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
    const lists = session.blocks.filter((block) => block.role === "tasks");
    expect(lists).toHaveLength(1);
    expect(lists[0].taskList?.items).toEqual([
      { id: "1", text: "Write tests", status: "completed" },
      { id: "2", text: "Ship it", status: "pending" },
    ]);
    expect(
      session.blocks.some(
        (block) => block.tool?.kind === "agent" || block.agent !== undefined,
      ),
    ).toBe(false);
  });

  it("keeps earlier tasks updatable after a restart resumes the conversation", async () => {
    const first = await startTurn("s1");
    emitTaskTool(
      "toolu_c1",
      "TaskCreate",
      { subject: "Write tests", description: "Cover the parser" },
      "Task #1 created successfully: Write tests",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;

    const events: HarnessEvent[] = [...first.events];
    const userCount = parse().filter(
      (message) => message.type === "user",
    ).length;
    const second = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:opus-5",
      modelSettings: {},
      runtimeMode: "supervised",
      text: "finish it",
      attachments: [],
      onEvent: (event) => events.push(event),
    });
    await waitFor(() => spawned.length === 2, "replacement Claude process");
    expect(spawned[1]).toEqual(expect.arrayContaining(["--resume", "sess_1"]));
    emit({ type: "system", subtype: "init", session_id: "sess_1" });
    await waitFor(
      () =>
        parse().filter((message) => message.type === "user").length > userCount,
      "follow-up prompt",
    );
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", status: "completed" },
      "Updated task #1 status",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await second;

    const session = events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
    const lists = session.blocks.filter((block) => block.role === "tasks");
    expect(lists.at(-1)?.taskList?.items).toEqual([
      { id: "1", text: "Write tests", status: "completed" },
    ]);
  });

  /** A later turn that must launch a new Claude process. */
  async function restartedTurn(
    events: HarnessEvent[],
    options: {
      intent?: TurnIntent;
      providerAccountId?: string;
      providerSessionId?: string;
    } = {},
  ) {
    const spawnCount = spawned.length;
    const userCount = parse().filter(
      (message) => message.type === "user",
    ).length;
    const turn = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      intent: options.intent,
      providerAccountId: options.providerAccountId,
      text: "finish it",
      attachments: [],
      onEvent: (event) => events.push(event),
    });
    await waitFor(
      () => spawned.length === spawnCount + 1,
      "replacement Claude process",
    );
    emit({
      type: "system",
      subtype: "init",
      session_id: options.providerSessionId ?? "sess_1",
    });
    await waitFor(
      () =>
        parse().filter((message) => message.type === "user").length > userCount,
      "follow-up prompt",
    );
    return { turn };
  }

  function lastTaskItems(events: HarnessEvent[]) {
    const session = events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
    return session.blocks.filter((block) => block.role === "tasks").at(-1)
      ?.taskList?.items;
  }

  it("shows a TaskUpdate subject rename in the panel", async () => {
    const { events, turn } = await startTurn("s1");
    emitTaskTool(
      "toolu_c1",
      "TaskCreate",
      { subject: "Write tests", description: "Cover the parser" },
      "Task #1 created successfully: Write tests",
    );
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", subject: "Write parser tests", status: "in_progress" },
      "Updated task #1 subject, status",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    expect(lastTaskItems(events)).toEqual([
      { id: "1", text: "Write parser tests", status: "in_progress" },
    ]);
  });

  it("keeps earlier tasks across a plan to build restart", async () => {
    const first = await startTurn("s1", { intent: "plan" });
    emitTaskTool(
      "toolu_c1",
      "TaskCreate",
      { subject: "Write tests" },
      "Task #1 created successfully: Write tests",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;

    const events: HarnessEvent[] = [...first.events];
    const { turn: second } = await restartedTurn(events, { intent: "build" });
    expect(spawned[1]).toEqual(expect.arrayContaining(["--resume", "sess_1"]));
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", status: "completed" },
      "Updated task #1 status",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await second;

    expect(lastTaskItems(events)).toEqual([
      { id: "1", text: "Write tests", status: "completed" },
    ]);
  });

  it("keeps earlier tasks after the Claude child exits", async () => {
    const first = await startTurn("s1");
    emitTaskTool(
      "toolu_c1",
      "TaskCreate",
      { subject: "Write tests" },
      "Task #1 created successfully: Write tests",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;
    onExit!(1);

    const events: HarnessEvent[] = [...first.events];
    const { turn: second } = await restartedTurn(events);
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", status: "completed" },
      "Updated task #1 status",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await second;

    expect(lastTaskItems(events)).toEqual([
      { id: "1", text: "Write tests", status: "completed" },
    ]);
  });

  it("rehydrates tasks from the persisted panel after an app restart", async () => {
    const first = await startTurn("s1");
    emitTaskTool(
      "toolu_c1",
      "TaskCreate",
      { subject: "Write tests" },
      "Task #1 created successfully: Write tests",
    );
    emitTaskTool(
      "toolu_c2",
      "TaskCreate",
      { subject: "Ship it" },
      "Task #2 created successfully: Ship it",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;
    const restored = first.events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );

    // App restart: all module state is gone; only the saved transcript remains.
    await stopClaudeSession("s1");
    __claudeTestReset();
    bindClaudeSession("s1", "sess_1", "/repo");
    restoreClaudeTaskLists(
      "s1",
      restored.blocks.flatMap((block) =>
        block.taskList ? [block.taskList] : [],
      ),
    );

    const events: HarnessEvent[] = [...first.events];
    const { turn: second } = await restartedTurn(events);
    expect(spawned.at(-1)).toEqual(
      expect.arrayContaining(["--resume", "sess_1"]),
    );
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", status: "completed" },
      "Updated task #1 status",
    );
    emitTaskTool(
      "toolu_c3",
      "TaskCreate",
      { subject: "Tag release" },
      "Task #3 created successfully: Tag release",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await second;

    expect(lastTaskItems(events)).toEqual([
      { id: "1", text: "Write tests", status: "completed" },
      { id: "2", text: "Ship it", status: "pending" },
      { id: "3", text: "Tag release", status: "pending" },
    ]);
  });

  /** Conversation A: tasks #1 and #2 in sess_1, reduced like the saved transcript. */
  async function conversationWithTasks() {
    const first = await startTurn("s1");
    emitTaskTool(
      "toolu_c1",
      "TaskCreate",
      { subject: "Write tests" },
      "Task #1 created successfully: Write tests",
    );
    emitTaskTool(
      "toolu_c2",
      "TaskCreate",
      { subject: "Ship it" },
      "Task #2 created successfully: Ship it",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;
    return first.events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
  }

  /** Conversation B updates A's #1, then creates its own #1. */
  function emitConversationB() {
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", status: "completed" },
      "Updated task #1 status",
      "sess_2",
    );
    emitTaskTool(
      "toolu_c3",
      "TaskCreate",
      { subject: "Fresh task" },
      "Task #1 created successfully: Fresh task",
      "sess_2",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_2" });
  }

  it("rehydrates the bound conversation's panel past a later conversation's panel", async () => {
    const restored = await conversationWithTasks();
    const lists = [
      ...restored.blocks.flatMap((block) =>
        block.taskList ? [block.taskList] : [],
      ),
      {
        key: "claude-tasks",
        providerSessionId: "sess_2",
        items: [{ id: "1", text: "Other conversation", status: "pending" as const }],
      },
    ];

    await stopClaudeSession("s1");
    __claudeTestReset();
    bindClaudeSession("s1", "sess_1", "/repo");
    restoreClaudeTaskLists("s1", lists);

    const events: HarnessEvent[] = [];
    const { turn } = await restartedTurn(events);
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "2", status: "completed" },
      "Updated task #2 status",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    expect(lastTaskItems(events)).toEqual([
      { id: "1", text: "Write tests", status: "pending" },
      { id: "2", text: "Ship it", status: "completed" },
    ]);
  });

  it("does not carry tasks to another conversation bound to the same thread", async () => {
    const restored = await conversationWithTasks();
    expect(
      restored.blocks.find((block) => block.role === "tasks")?.taskList
        ?.providerSessionId,
    ).toBe("sess_1");

    await stopClaudeSession("s1");
    bindClaudeSession("s1", "sess_2", "/repo");
    restoreClaudeTaskLists(
      "s1",
      restored.blocks.flatMap((block) =>
        block.taskList ? [block.taskList] : [],
      ),
    );

    const events: HarnessEvent[] = [];
    const { turn } = await restartedTurn(events, { providerSessionId: "sess_2" });
    expect(spawned.at(-1)).toEqual(
      expect.arrayContaining(["--resume", "sess_2"]),
    );
    emitConversationB();
    await turn;

    const updates = events.filter((event) => event.type === "tasks.updated");
    expect(updates).toEqual([
      expect.objectContaining({
        providerSessionId: "sess_2",
        items: [{ id: "1", text: "Fresh task", status: "pending" }],
      }),
    ]);
  });

  it("starts a clean task map when Claude reports a different conversation", async () => {
    await conversationWithTasks();

    const events: HarnessEvent[] = [];
    const turn = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      text: "keep going",
      attachments: [],
      onEvent: (event) => events.push(event),
    });
    await waitFor(
      () => parse().filter((message) => message.type === "user").length > 1,
      "follow-up prompt",
    );
    emitConversationB();
    await turn;

    expect(
      events.filter((event) => event.type === "tasks.updated").at(-1),
    ).toEqual(
      expect.objectContaining({
        providerSessionId: "sess_2",
        items: [{ id: "1", text: "Fresh task", status: "pending" }],
      }),
    );
  });

  it("drops the task map when the conversation cannot resume", async () => {
    const first = await startTurn("s1", { providerAccountId: "work" });
    emitTaskTool(
      "toolu_c1",
      "TaskCreate",
      { subject: "Write tests" },
      "Task #1 created successfully: Write tests",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;

    const events: HarnessEvent[] = [];
    const { turn: second } = await restartedTurn(events, { providerAccountId: "home" });
    expect(spawned.at(-1)).not.toContain("--resume");
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", status: "completed" },
      "Updated task #1 status",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await second;

    expect(events.some((event) => event.type === "tasks.updated")).toBe(false);
  });
});

describe("claude assistant message boundaries", () => {
  it("keeps a follow-up paragraph separate and does not replay its snapshot", async () => {
    const { events, turn } = await startTurn("s1");
    const progress = "- update the notes and commit";
    const update =
      "Connect returned an empty file for one image on one post. The catch-up skips it and carries on, and I'll include it in the final tally.";
    for (const text of [progress, update]) {
      emit({
        type: "stream_event",
        session_id: "sess_1",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text },
        },
      });
      emit({
        type: "assistant",
        session_id: "sess_1",
        message: { content: [{ type: "text", text }] },
      });
    }
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    const session = events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
    expect(session.blocks.map((block) => block.text)).toEqual([
      progress,
      update,
    ]);
    expect(events.filter((event) => event.type === "message.delta")).toEqual([
      { type: "message.delta", text: progress },
      { type: "message.delta", text: update },
    ]);
  });
});

describe("claude context window", () => {
  it("reports the parent's window when a subagent ran a wider model", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        model: "claude-opus-5",
        content: [{ type: "text", text: "on it" }],
        usage: {
          input_tokens: 5,
          cache_read_input_tokens: 16_652,
          output_tokens: 2,
        },
      },
    });
    // The child's own window is wider, and its usage is deliberately skipped,
    // so taking the widest entry would report the session at a fifth of the
    // occupancy it actually has.
    emit({
      type: "assistant",
      session_id: "sess_child",
      parent_tool_use_id: "toolu_agent",
      message: {
        model: "claude-sonnet-5",
        content: [{ type: "text", text: "child thinking" }],
        usage: {
          input_tokens: 900_000,
          cache_read_input_tokens: 0,
          output_tokens: 4,
        },
      },
    });
    emit(
      multiModelResult(16_652, {
        "claude-opus-5": 200_000,
        "claude-sonnet-5": 1_000_000,
      }),
    );
    await turn;

    expect(readingEvents(events)).toEqual([
      { type: "context", used: 16_659 },
      { type: "context", used: 16_659, window: 200_000 },
    ]);
  });

  it("trusts the window of a model Claude fell back to", async () => {
    // A refused window can still fall back to another model, and whatever
    // served the turn is the window that filled up — not what we asked for.
    const { events, turn } = await startTurn("s1");
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        model: "claude-haiku-4-5",
        content: [{ type: "text", text: "falling back" }],
        usage: {
          input_tokens: 5,
          cache_read_input_tokens: 90_000,
          output_tokens: 2,
        },
      },
    });
    emit(
      multiModelResult(90_000, {
        "claude-opus-5": 1_000_000,
        "claude-haiku-4-5": 200_000,
      }),
    );
    await turn;

    expect(readingEvents(events)).toEqual([
      { type: "context", used: 90_007 },
      { type: "context", used: 90_007, window: 200_000 },
    ]);
  });

  // A level with no window hides the composer's ring; the log names what
  // decided it (2026-10-25: an Opus session showed no ring and nothing said why).
  it("logs a turn whose level has no window, with the main loop's model and the ledger", async () => {
    appLog.mockClear();
    const { events, turn } = await startTurn("s1");
    emit(multiModelResult(40_000, { "claude-x-1": 200_000, "claude-y-2": 1_000_000 }));
    await turn;

    const reading = readingEvents(events).at(-1);
    expect(reading).toMatchObject({ type: "context" });
    expect(reading && "window" in reading ? reading.window : undefined).toBeUndefined();
    const logged = appLog.mock.calls.filter(([event]) => event === "claude.context_window_unknown");
    expect(logged).toHaveLength(1);
    expect(logged[0][1]).toContain('ledger=["claude-x-1","claude-y-2"]');
    expect(logged[0][1]).toContain("used=");
  });

  it("logs nothing when the window is known", async () => {
    appLog.mockClear();
    const { turn } = await startTurn("s1");
    emit(multiModelResult(40_000, { "claude-sonnet-5": 1_000_000 }));
    await turn;
    expect(appLog.mock.calls.filter(([event]) => event === "claude.context_window_unknown")).toEqual([]);
  });
});

describe("claude model switching", () => {
  it("restarts a named account with the new model while resuming the provider conversation", async () => {
    const first = await startTurn("s1", {
      providerAccountId: "account-work",
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;

    const userCount = parse().filter(
      (message) => message.type === "user",
    ).length;
    const second = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:opus-5",
      modelSettings: {},
      runtimeMode: "supervised",
      providerAccountId: "account-work",
      text: "what did I ask before?",
      attachments: [],
      onEvent: () => undefined,
    });

    await waitFor(() => spawned.length === 2, "replacement Claude process");
    expect(spawned[1]).toEqual(
      expect.arrayContaining([
        "--model",
        "claude-opus-5",
        "--resume",
        "sess_1",
      ]),
    );
    expect(spawned[1]).not.toContain("--session-id");

    emit({ type: "system", subtype: "init", session_id: "sess_1" });
    await waitFor(
      () =>
        parse().filter((message) => message.type === "user").length > userCount,
      "follow-up prompt",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await second;
  });
});

describe("claude legacy account resume", () => {
  it("resumes a legacy thread when the missing account resolves to default", async () => {
    bindClaudeSession("s1", "legacy-session", "/repo");
    const { turn } = await startTurn("s1", {
      providerAccountId: "default",
    });
    expect(spawned[0]).toEqual(
      expect.arrayContaining(["--resume", "legacy-session"]),
    );
    expect(spawned[0]).not.toContain("--session-id");
    emit({ type: "result", subtype: "success", session_id: "legacy-session" });
    await turn;
  });

  it("does not resume a legacy default thread under a named account", async () => {
    bindClaudeSession("s1", "legacy-session", "/repo");
    const { turn } = await startTurn("s1", {
      providerAccountId: "account-work",
    });
    expect(spawned[0]).not.toContain("--resume");
    expect(spawned[0]).toContain("--session-id");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });
});

describe("claude stop timing", () => {
  it("does not send the prompt when a stop lands right after Claude initializes", async () => {
    const events: HarnessEvent[] = [];
    const turn = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      text: "explore the codebase",
      attachments: [],
      onEvent: (event) => events.push(event),
    });

    await waitFor(() => spawned.length === 1, "spawn");
    // Both calls are synchronous up to their first await, so the stop's epoch
    // bump lands before ensureLive's continuation — queued by this same line —
    // ever gets to run.
    emit({ type: "system", subtype: "init", session_id: "sess_1" });
    void stopClaudeSession("s1");
    await turn;

    expect(parse().some((m) => m.type === "user")).toBe(false);
    expect(events.some((event) => event.type === "session.started")).toBe(
      false,
    );
  });

  it("does not surface a stop-cancelled spawn as a startup failure", async () => {
    const events: HarnessEvent[] = [];
    // The host's own refusal, reproduced verbatim: `harness_spawn` in
    // src-tauri/src/harness.rs declines to register a child whose session was
    // torn down while it was forking. Nothing distinguishes why the session
    // went away, only that it did — a stop looks identical to any other cause.
    let rejectSpawn!: (error: Error) => void;
    spawnGate = new Promise<void>((_resolve, reject) => {
      rejectSpawn = reject;
    });
    const turn = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      text: "explore the codebase",
      attachments: [],
      onEvent: (event) => events.push(event),
    });

    await waitFor(() => spawned.length === 1, "spawn");
    await stopClaudeSession("s1");
    rejectSpawn(new Error("Harness start was cancelled"));
    spawnGate = undefined;

    // Before the fix this rejected with the raw "Harness start was cancelled"
    // error — a stop the user asked for, reported back to them as a failure.
    await expect(turn).resolves.toBeUndefined();
    expect(events).toHaveLength(0);
  });

  it("does not tear down a newer turn when an older, superseded startup times out", async () => {
    const events1: HarnessEvent[] = [];
    const events2: HarnessEvent[] = [];
    let turn1Settled = false;
    let turn2Settled = false;

    // Parked at the point `writeJson(initialize)` is called, before this
    // attempt has anywhere to register `initDone` — a teardown landing here
    // must not be able to wake it early.
    const held = deferred();
    writeChild.mockImplementationOnce(async (_id: string, line: string) => {
      sent.push(line);
      await held.promise;
    });

    const turn1 = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      text: "the first, doomed attempt",
      attachments: [],
      onEvent: (event) => events1.push(event),
    });
    void turn1.then(
      () => (turn1Settled = true),
      () => (turn1Settled = true),
    );
    await waitFor(() => spawned.length === 1, "attempt 1 spawn");
    // Past the point `liveByThread.set` runs for attempt 1: everything up to
    // its parked `writeJson` is synchronous once `spawnChild` resolves, and
    // `waitFor`'s real polling ticks are far more than that needs.
    await settle();

    // A different runtime mode is what makes this a genuinely new startup:
    // `settingsKeyFor` includes it, so the mismatch tears attempt 1 out of
    // `liveByThread` rather than reusing it.
    const turn2 = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "auto",
      text: "a fresh, unrelated turn",
      attachments: [],
      onEvent: (event) => events2.push(event),
    });
    void turn2.then(
      () => (turn2Settled = true),
      () => (turn2Settled = true),
    );

    await waitFor(() => spawned.length === 2, "attempt 2 spawn");
    emit({ type: "system", subtype: "init", session_id: "sess_2" });
    emit({
      type: "control_response",
      response: { subtype: "success", request_id: "watchman_1" },
    });
    await waitFor(
      () => events2.some((event) => event.type === "session.started"),
      "attempt 2 started",
    );
    await waitFor(() => parse().some((m) => m.type === "user"), "turn 2 sent");

    killChild.mockClear();

    // Fake timers before releasing, not after: attempt 1's own `setTimeout`
    // for `waitForInit` is registered moments after the release, and a real
    // one started before the switch would never be reached by the advance.
    vi.useFakeTimers();
    try {
      // Attempt 1 resumes, registers itself as `initDone`-able for the first
      // time, and then goes nowhere: `onLine` now belongs to attempt 2, so
      // nothing will ever mark it initialized — it only ever times out.
      held.release();
      await vi.advanceTimersByTimeAsync(8_000);
    } finally {
      vi.useRealTimers();
    }

    expect(turn1Settled).toBe(true);
    // The turn this test exists for: attempt 1's failure must not reach past
    // its own wreckage. Before the fix, its unconditional teardown found
    // whatever `liveByThread` currently held — attempt 2 — muted it, resolved
    // its turn early with no error, and killed its real child. That reads as
    // silent, premature success on a conversation that never actually replied.
    expect(turn2Settled).toBe(false);
    expect(killChild).not.toHaveBeenCalled();

    // Turn 2 is still exactly as reachable as it was — finishing it here is
    // the proof, not just an absence of damage.
    emit({ type: "result", subtype: "success", session_id: "sess_2" });
    await turn2;
    expect(turn2Settled).toBe(true);
  });

  it("keeps a slow child that still owns the thread instead of failing the turn", async () => {
    const events: HarnessEvent[] = [];
    // Parked at `writeJson(initialize)` so the init wait's timer is registered
    // under fake timers, like the test above.
    const held = deferred();
    writeChild.mockImplementationOnce(async (_id: string, line: string) => {
      sent.push(line);
      await held.promise;
    });

    const turn = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      text: "a cold start",
      attachments: [],
      onEvent: (event) => events.push(event),
    });
    await waitFor(() => spawned.length === 1, "spawn");
    await settle();

    vi.useFakeTimers();
    try {
      // The child never answers `initialize` within the wait, but it is alive
      // and nothing else has taken the thread: a cold npm shim, say.
      held.release();
      await vi.advanceTimersByTimeAsync(8_000);
    } finally {
      vi.useRealTimers();
    }

    await waitFor(() => parse().some((m) => m.type === "user"), "prompt sent");
    expect(events.some((event) => event.type === "session.started")).toBe(true);
    expect(killChild).not.toHaveBeenCalled();
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });
});

describe("claude poisoned resume", () => {
  it("starts a fresh conversation when Claude no longer has the resumed session", async () => {
    bindClaudeSession("s1", "dead-session", "/repo");
    const events: HarnessEvent[] = [];
    const turn = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      text: "explore the codebase",
      attachments: [],
      onEvent: (event) => events.push(event),
    });

    await waitFor(() => spawned.length === 1, "resume attempt");
    expect(spawned[0]).toEqual(
      expect.arrayContaining(["--resume", "dead-session"]),
    );

    // Claude rejects the unknown id on stderr and exits immediately.
    onStderr!("No conversation found with session ID: dead-session");
    onExit!(1);

    await waitFor(() => spawned.length === 2, "respawn without resume");
    expect(spawned[1]).not.toContain("--resume");
    expect(spawned[1]).toContain("--session-id");

    await waitFor(
      () =>
        parse().filter((m) => {
          const request = m.request as Record<string, unknown> | undefined;
          return request?.subtype === "initialize";
        }).length === 2,
      "second initialize",
    );
    emit({ type: "system", subtype: "init", session_id: "sess_1" });
    emit({
      type: "control_response",
      response: { subtype: "success", request_id: "watchman_1" },
    });
    await waitFor(() => parse().some((m) => m.type === "user"), "user prompt");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    // The transcript still shows the old conversation, so the user is told
    // Claude starts over without it.
    expect(
      events.some(
        (event) =>
          event.type === "status" && /no longer has this conversation/.test(event.text),
      ),
    ).toBe(true);
  });

  it.each([
    ["while the doomed child is up", false],
    ["before the child is spawned", true],
  ])("drops the prompt when the turn was stopped %s", async (_label, early) => {
    bindClaudeSession("s1", "dead-session", "/repo");
    if (early) await cancelClaudeTurn("s1");
    const events: HarnessEvent[] = [];
    const turn = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      text: "explore the codebase",
      attachments: [],
      onEvent: (event) => events.push(event),
    });

    await waitFor(() => spawned.length === 1, "resume attempt");
    if (!early) await cancelClaudeTurn("s1");

    onStderr!("No conversation found with session ID: dead-session");
    onExit!(1);

    await waitFor(() => spawned.length === 2, "respawn without resume");
    await waitFor(
      () =>
        parse().filter((m) => {
          const request = m.request as Record<string, unknown> | undefined;
          return request?.subtype === "initialize";
        }).length === 2,
      "second initialize",
    );
    emit({ type: "system", subtype: "init", session_id: "sess_1" });
    emit({
      type: "control_response",
      response: { subtype: "success", request_id: "watchman_1" },
    });

    await turn;
    // The stop was aimed at this turn, so the fresh conversation must not be
    // handed the prompt the user already called off.
    expect(parse().some((m) => m.type === "user")).toBe(false);
  });
});

describe("claude session stop during the retry", () => {
  /** Drives the retry to the point where it is parked inside `await`. */
  async function retryParkedAt(gate: "resolve" | "spawn") {
    bindClaudeSession("s1", "dead-session", "/repo");
    const held = deferred();
    if (gate === "resolve") {
      let calls = 0;
      setClaudeBinaryResolver(async () => {
        calls += 1;
        if (calls > 1) await held.promise;
        return { path: "/fake/claude" };
      });
    }
    const turn = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      text: "explore the codebase",
      attachments: [],
      onEvent: () => undefined,
    });

    await waitFor(() => spawned.length === 1, "resume attempt");
    if (gate === "spawn") spawnGate = held.promise;
    onStderr!("No conversation found with session ID: dead-session");
    onExit!(1);
    // The retry is now inside the await the stop is going to race.
    await waitFor(
      () => spawned.length === (gate === "spawn" ? 2 : 1),
      "retry parked",
    );
    return { turn, release: held.release };
  }

  it("does not spawn a replacement after a session stop", async () => {
    const { turn, release } = await retryParkedAt("resolve");

    // An archive or a project close, not a turn cancel: this goes through
    // stopClaudeSession, which finds no live child to kill.
    await stopClaudeSession("s1");
    release();
    await settle();

    expect(spawned).toHaveLength(1);
    expect(parse().some((m) => m.type === "user")).toBe(false);
    await turn;
  });

  it("kills a replacement that was already forking when the session stopped", async () => {
    const { turn, release } = await retryParkedAt("spawn");

    await stopClaudeSession("s1");
    killChild.mockClear();
    release();
    await settle();

    // The stop ran its teardown before this child existed, so the startup has
    // to kill it rather than leave an orphan behind.
    expect(killChild).toHaveBeenCalled();
    expect(parse().some((m) => m.type === "user")).toBe(false);
    await turn;
  });
});

describe("claude failed startup", () => {
  it("fails the turn instead of handing back a session that never initialized", async () => {
    const events: HarnessEvent[] = [];
    const turn = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      text: "explore the codebase",
      attachments: [],
      onEvent: (event) => events.push(event),
    });

    await waitFor(() => spawned.length === 1, "spawn");
    // A startup failure with nothing recognisable on stderr: bad auth, a
    // crash, a flag the CLI rejects. The child simply never initializes.
    onStderr!("something the CLI has never said before");
    onExit!(1);

    await expect(turn).rejects.toThrow();
    // Returning a live handle here is what produced "Harness process is not
    // running" on the next write, so the session must never look started.
    expect(events.some((event) => event.type === "session.started")).toBe(
      false,
    );
    expect(spawned).toHaveLength(1);
  });
});

describe("claude subagents", () => {
  it.each(["allow", "deny"] as const)(
    "routes a child permission decision: %s",
    async (decision) => {
      const { events, turn } = await startTurn("s1");
      emit({
        type: "control_request",
        request_id: "child_permission",
        session_id: "sess_child",
        parent_tool_use_id: "toolu_agent",
        request: {
          subtype: "can_use_tool",
          tool_name: "Read",
          tool_use_id: "child_read",
          input: { file_path: "/home/user/.gitconfig" },
        },
      });
      const approval = events.find(
        (event) => event.type === "approval.requested",
      )!;
      expect(approval).toMatchObject({ callId: "child_read" });
      respondClaudeApproval("s1", approval.requestId, decision);
      await waitFor(
        () =>
          parse().some(
            (message) =>
              (message.response as Record<string, unknown>)?.request_id ===
              "child_permission",
          ),
        "child decision",
      );
      expect(
        parse().find(
          (message) =>
            (message.response as Record<string, unknown>)?.request_id ===
            "child_permission",
        ),
      ).toMatchObject({
        type: "control_response",
        response: { response: { behavior: decision } },
      });
      expect(
        events.filter((event) => event.type === "session.providerBound").at(-1),
      ).toMatchObject({ providerSessionId: "sess_1" });
      emit({ type: "result", subtype: "success", session_id: "sess_1" });
      await turn;
    },
  );

  it("keeps simultaneous child questions reachable in the single-question UI", async () => {
    const { events, turn } = await startTurn("s1");
    for (const id of ["child_a", "child_b"]) {
      emit({
        type: "control_request",
        request_id: id,
        parent_tool_use_id: `agent_${id}`,
        request: {
          subtype: "can_use_tool",
          tool_name: "AskUserQuestion",
          input: {
            questions: [
              {
                question: `Question from ${id}`,
                options: [{ label: "Proceed" }],
              },
            ],
          },
        },
      });
    }
    expect(
      events.filter((event) => event.type === "question.asked"),
    ).toHaveLength(1);
    for (const id of ["child_a", "child_b"]) {
      const session = events.reduce(
        applyHarnessEvent,
        newSession("claude", "/repo"),
      );
      const request = session.pendingQuestion!;
      expect(request.questions[0].prompt).toBe(`Question from ${id}`);
      respondClaudeQuestion(
        "s1",
        request.requestId,
        id === "child_a"
          ? {
              kind: "answered",
              answers: {
                [request.questions[0].id]: [request.questions[0].options[0].id],
              },
            }
          : { kind: "skipped" },
      );
      await waitFor(
        () =>
          parse().some(
            (message) =>
              (message.response as Record<string, unknown>)?.request_id === id,
          ),
        "question response",
      );
      expect(
        parse().find(
          (message) =>
            (message.response as Record<string, unknown>)?.request_id === id,
        ),
      ).toMatchObject({
        response: {
          response: { behavior: id === "child_a" ? "allow" : "deny" },
        },
      });
    }
    expect(
      events.reduce(applyHarnessEvent, newSession("claude", "/repo"))
        .pendingQuestion,
    ).toBeUndefined();
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });

  it.each(["child_a", "child_b"])(
    "preserves the remaining question when %s is cancelled by the server",
    async (cancelled) => {
      const { events, turn } = await startTurn("s1");
      for (const id of ["child_a", "child_b"]) {
        emit({
          type: "control_request",
          request_id: id,
          parent_tool_use_id: `agent_${id}`,
          request: {
            subtype: "can_use_tool",
            tool_name: "AskUserQuestion",
            input: {
              questions: [{ question: id, options: [{ label: "Proceed" }] }],
            },
          },
        });
      }
      emit({ type: "control_cancel_request", request_id: cancelled });
      await waitFor(
        () => events.some((event) => event.type === "question.resolved"),
        "cancelled question",
      );
      const session = events.reduce(
        applyHarnessEvent,
        newSession("claude", "/repo"),
      );
      const remaining = cancelled === "child_a" ? "child_b" : "child_a";
      expect(session.pendingQuestion?.questions[0].prompt).toBe(remaining);
      respondClaudeQuestion("s1", session.pendingQuestion!.requestId, {
        kind: "skipped",
      });
      await waitFor(
        () =>
          parse().some(
            (message) =>
              (message.response as Record<string, unknown>)?.request_id ===
              remaining,
          ),
        "remaining question response",
      );
      expect(
        parse().some(
          (message) =>
            (message.response as Record<string, unknown>)?.request_id ===
            cancelled,
        ),
      ).toBe(false);
      emit({ type: "result", subtype: "success", session_id: "sess_1" });
      await turn;
    },
  );

  it("fails the active turn if a child permission reply cannot be delivered", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "control_request",
      request_id: "child_permission",
      parent_tool_use_id: "toolu_agent",
      request: {
        subtype: "can_use_tool",
        tool_name: "Read",
        input: { file_path: "/home/user/.gitconfig" },
      },
    });
    const approval = events.find(
      (event) => event.type === "approval.requested",
    )!;
    let outcome: unknown;
    void turn.catch((error) => {
      outcome = error;
    });
    writeChild.mockRejectedValueOnce(new Error("Broken pipe"));
    respondClaudeApproval("s1", approval.requestId, "allow");
    await waitFor(() => outcome instanceof Error, "failed permission delivery");
    expect(outcome).toMatchObject({ message: "Broken pipe" });
    expect(events).toContainEqual({
      type: "session.error",
      message: "Broken pipe",
    });
  });

  it.each([
    {
      scenario: "different descriptions",
      descriptions: ["Explore the auth module", "Review the tests"],
    },
    {
      scenario: "identical descriptions",
      descriptions: ["Explore the auth module", "Explore the auth module"],
    },
  ])(
    "shows one row per background subagent when the task list comes first ($scenario)",
    async ({ descriptions }) => {
      const { events, turn } = await startTurn("s1");
      const agents = [
        { id: "toolu_a", task: "t1", description: descriptions[0] },
        { id: "toolu_b", task: "t2", description: descriptions[1] },
      ];

      emit({
        type: "assistant",
        session_id: "sess_1",
        message: {
          content: agents.map((agent) => ({
            type: "tool_use",
            id: agent.id,
            name: "Agent",
            input: {
              description: agent.description,
              subagent_type: "explore",
              run_in_background: true,
            },
          })),
        },
      });
      // Claude lists the tasks, with no tool_use_id, before it announces them.
      emit({
        type: "system",
        subtype: "background_tasks_changed",
        tasks: agents.map((agent) => ({
          task_id: agent.task,
          task_type: "local_agent",
          description: agent.description,
        })),
      });
      // Each listed task must claim a different call, even before task_started
      // supplies the authoritative IDs for agents with identical descriptions.
      expect(
        new Set(
          events.flatMap((event) =>
            event.type === "tool.updated" ? [event.callId] : [],
          ),
        ),
      ).toEqual(new Set(["toolu_a", "toolu_b"]));
      for (const agent of agents) {
        emit({
          type: "system",
          subtype: "task_started",
          task_id: agent.task,
          tool_use_id: agent.id,
          description: agent.description,
          task_type: "local_agent",
          is_backgrounded: true,
        });
      }

      await waitFor(
        () =>
          events.filter(
            (event) =>
              event.type === "tool.updated" && event.callId === "toolu_b",
          ).length > 0,
        "second task started",
      );
      const rows = events.flatMap((event) =>
        event.type === "tool.started" && event.kind === "agent"
          ? [event.callId]
          : [],
      );
      expect(rows).toEqual(["toolu_a", "toolu_b"]);

      emit({
        type: "system",
        subtype: "task_notification",
        task_id: "t1",
        tool_use_id: "toolu_a",
        status: "completed",
        summary: "First agent finished",
      });
      const session = events.reduce(
        applyHarnessEvent,
        newSession("claude", "/repo"),
      );
      expect(
        session.blocks.find((block) => block.tool?.callId === "toolu_a")?.tool,
      ).toMatchObject({ status: "completed", detail: "First agent finished" });
      expect(
        session.blocks.find((block) => block.tool?.callId === "toolu_b")?.tool,
      ).toMatchObject({ status: "in_progress" });
      emit({
        type: "system",
        subtype: "task_notification",
        task_id: "t2",
        tool_use_id: "toolu_b",
        status: "completed",
        summary: "Second agent finished",
      });
      emit({ type: "result", subtype: "success", session_id: "sess_1" });
      await turn;
    },
  );

  it("keeps an unmatched background subagent visible until it finishes", async () => {
    const { events, turn } = await startTurn("s1");
    const description = "Explore the auth module";
    const task = {
      task_id: "t1",
      task_type: "local_agent",
      description,
    };
    // A task can be listed without an Agent call in the parent transcript.
    for (let i = 0; i < 2; i++) {
      emit({
        type: "system",
        subtype: "background_tasks_changed",
        tasks: [task],
      });
    }
    emit({
      type: "system",
      subtype: "task_progress",
      task_id: "t1",
      description,
      summary: "Reading the auth module",
    });
    const session = events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
    expect(
      session.blocks.filter((block) => block.tool?.kind === "agent"),
    ).toHaveLength(1);
    expect(
      session.blocks.find(
        (block) => block.tool?.callId === `agent:${description}`,
      )?.tool,
    ).toMatchObject({
      status: "in_progress",
      detail: "Reading the auth module",
    });

    emit({
      type: "system",
      subtype: "task_notification",
      task_id: "t1",
      status: "completed",
      summary: "Found the auth entry points",
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    const finished = events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
    expect(
      finished.blocks.filter((block) => block.tool?.kind === "agent"),
    ).toHaveLength(1);
    expect(
      finished.blocks.find(
        (block) => block.tool?.callId === `agent:${description}`,
      )?.tool,
    ).toMatchObject({
      status: "completed",
      detail: "Found the auth entry points",
    });
  });

  it("stays busy after a parent result while a background subagent is running", async () => {
    const { events, turn } = await startTurn("s1");
    let settled = false;
    void turn.then(() => {
      settled = true;
    });

    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_agent",
            name: "Agent",
            input: {
              description: "Explore the auth module",
              subagent_type: "explore",
            },
          },
        ],
      },
    });
    emit({
      type: "system",
      subtype: "task_started",
      task_id: "t1",
      tool_use_id: "toolu_agent",
      description: "Explore the auth module",
      task_type: "local_agent",
      is_backgrounded: true,
    });
    emit({
      type: "user",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_agent",
            content: "Backgrounded",
          },
        ],
      },
    });
    emit({
      type: "result",
      subtype: "success",
      session_id: "sess_1",
    });

    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);
    expect(
      events.some(
        (event) =>
          event.type === "tool.started" &&
          event.kind === "agent" &&
          event.title === "Explore the auth module",
      ),
    ).toBe(true);
    expect(events.some((event) => event.type === "message.completed")).toBe(
      false,
    );

    emit({
      type: "system",
      subtype: "task_notification",
      task_id: "t1",
      tool_use_id: "toolu_agent",
      status: "completed",
      summary: "Found the tokens",
    });
    // The notification wakes Claude for a follow-up turn; that turn's result
    // is what ends the Watchman turn.
    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);
    emitFollowUpTurn("The explorer found the tokens.");
    await turn;
    expect(settled).toBe(true);
    expect(events.some((event) => event.type === "message.completed")).toBe(
      true,
    );
  });

  it("ignores the empty result a resume emits for a replayed background task", async () => {
    const { events, turn } = await startTurn("s1");
    let settled = false;
    void turn.then(() => {
      settled = true;
    });

    // After a resume, the CLI re-reports a background task the session had
    // started and answers it with an empty zero-turn result before the real
    // turn runs.
    emit({
      type: "system",
      subtype: "task_notification",
      task_id: "bash_1",
      status: "stopped",
      summary:
        "Background shell command didn't finish before the previous session ended",
      session_id: "sess_1",
    });
    emit({ type: "system", subtype: "init", session_id: "sess_1" });
    emit({
      type: "result",
      subtype: "success",
      session_id: "sess_1",
      num_turns: 0,
      result: "",
      origin: { kind: "task-notification" },
    });

    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);
    expect(events.some((event) => event.type === "message.completed")).toBe(
      false,
    );

    emitFollowUpTurn("hello");
    await turn;
    expect(settled).toBe(true);
  });

  it("drops a usage limit reported for a replayed background task", async () => {
    const { events, turn } = await startTurn("s1");

    emit({ type: "system", subtype: "init", session_id: "sess_1" });
    emit({
      type: "rate_limit_event",
      session_id: "sess_1",
      rate_limit_info: { status: "rejected", resetsAt: 1 },
    });
    emit({
      type: "result",
      subtype: "success",
      session_id: "sess_1",
      num_turns: 0,
      result: "",
      origin: { kind: "task-notification" },
    });
    emit({
      type: "result",
      subtype: "error_during_execution",
      session_id: "sess_1",
      is_error: true,
      num_turns: 1,
      result: "Something else went wrong",
    });

    await turn.catch(() => {});
    expect(events.some((event) => event.type === "usage.limited")).toBe(false);
  });

  it("does not end the turn on a subagent result", async () => {
    const { events, turn } = await startTurn("s1");
    let settled = false;
    void turn.then(() => {
      settled = true;
    });

    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_agent",
            name: "Agent",
            input: { description: "Explore", subagent_type: "explore" },
          },
        ],
      },
    });
    emit({
      type: "result",
      subtype: "success",
      session_id: "sess_sub",
      parent_tool_use_id: "toolu_agent",
    });

    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);
    expect(events.some((event) => event.type === "message.completed")).toBe(
      false,
    );

    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    expect(settled).toBe(true);
  });

  it("does not dump subagent assistant text into the parent transcript", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_agent",
            name: "Agent",
            input: { description: "Explore", subagent_type: "explore" },
          },
        ],
      },
    });
    emit({
      type: "assistant",
      parent_tool_use_id: "toolu_agent",
      message: { content: [{ type: "text", text: "I will grep for tokens" }] },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    expect(
      events.some(
        (event) =>
          event.type === "message.delta" &&
          event.text.includes("I will grep for tokens"),
      ),
    ).toBe(false);
  });

  it("mirrors a subagent's tools, thinking and prose onto its own row", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_agent",
            name: "Agent",
            input: {
              description: "Correctness review",
              subagent_type: "explore",
            },
          },
        ],
      },
    });
    emit({
      type: "assistant",
      parent_tool_use_id: "toolu_agent",
      message: {
        id: "msg_sub_1",
        model: "claude-haiku-4-5",
        content: [
          { type: "thinking", thinking: "Start with the reducer." },
          { type: "text", text: "I will grep for tokens" },
          {
            type: "tool_use",
            id: "toolu_sub_read",
            name: "Read",
            input: { file_path: "/repo/src/App.tsx" },
          },
        ],
      },
    });
    emit({
      type: "user",
      parent_tool_use_id: "toolu_agent",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_sub_read",
            content: "export function App() {}",
          },
        ],
      },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    expect(
      events
        .reduce(applyHarnessEvent, newSession("claude", "/repo"))
        .blocks.find((block) => block.tool?.callId === "toolu_agent")?.agentRun
        ?.model,
    ).toBe("claude-haiku-4-5");
    const steps = events.filter((event) => event.type === "agent.step");
    expect(steps.every((step) => step.callId === "toolu_agent")).toBe(true);
    expect(
      steps.map((step) => [step.stepId, step.kind, step.text, step.status]),
    ).toEqual([
      ["msg_sub_1:thinking", "reasoning", "Start with the reducer.", undefined],
      ["msg_sub_1:text", "message", "I will grep for tokens", undefined],
      ["toolu_sub_read", "tool", "Read /repo/src/App.tsx", "in_progress"],
      ["toolu_sub_read", "tool", "", "completed"],
    ]);
  });

  it("keeps a failed subagent tool result on its tool row", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_agent",
            name: "Agent",
            input: { description: "Run tests" },
          },
        ],
      },
    });
    emit({
      type: "assistant",
      parent_tool_use_id: "toolu_agent",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_sub_bash",
            name: "Bash",
            input: { command: "npm test" },
          },
        ],
      },
    });
    emit({
      type: "user",
      parent_tool_use_id: "toolu_agent",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_sub_bash",
            is_error: true,
            content: [{ type: "text", text: "Tests failed: assertion error" }],
          },
        ],
      },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    const session = events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
    expect(
      session.blocks.find((block) => block.tool?.callId === "toolu_agent")
        ?.agentRun?.steps,
    ).toMatchObject([
      {
        id: "toolu_sub_bash",
        kind: "tool",
        text: "npm test",
        toolKind: "execute",
        status: "failed",
        detail: "Tests failed: assertion error",
      },
    ]);
  });

  it("does not mirror a subagent result onto the parent tool row", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_agent",
            name: "Agent",
            input: { description: "Correctness review" },
          },
        ],
      },
    });
    emit({
      type: "user",
      parent_tool_use_id: "toolu_agent",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_sub_read",
            content: "export function App() {}",
          },
        ],
      },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    // The parent stays in flight: only the subagent's own row settles.
    expect(
      events.some(
        (event) =>
          event.type === "tool.updated" &&
          event.callId === "toolu_agent" &&
          event.status === "completed",
      ),
    ).toBe(false);
  });

  it("ends the turn once a subagent has reported back inline", async () => {
    const { turn } = await startTurn("s1");
    let settled = false;
    void turn.then(() => {
      settled = true;
    });

    emitInlineSubagent();
    emit({ type: "result", subtype: "success", session_id: "sess_1" });

    await turn;
    expect(settled).toBe(true);
  });

  it("routes an unexpected provider exit to the turn that is actually running", async () => {
    const first = await startTurn("s1");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;

    const secondEvents: HarnessEvent[] = [];
    const userMessages = parse().filter(
      (message) => message.type === "user",
    ).length;
    const second = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      runtimeMode: "supervised",
      text: "try again",
      attachments: [],
      onEvent: (event) => secondEvents.push(event),
    });
    await waitFor(
      () =>
        parse().filter((message) => message.type === "user").length >
        userMessages,
      "second user prompt",
    );

    onExit?.(1);
    await expect(second).rejects.toThrow("Claude Code exited");
    expect(first.events.some((event) => event.type === "session.ended")).toBe(
      false,
    );
    expect(secondEvents).toContainEqual({ type: "session.ended", code: 1 });
    expect(secondEvents).toContainEqual({
      type: "session.error",
      message: "Claude Code exited",
    });
  });
});

describe("claude background tasks", () => {
  it("keeps the turn working through a background command and Claude's follow-up", async () => {
    const { events, turn } = await startTurn("s1");
    let settled = false;
    void turn.then(() => {
      settled = true;
    });

    emitBackgroundBash();
    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);
    expect(events.some((event) => event.type === "message.completed")).toBe(
      false,
    );
    expect(backgroundUpdates(events)).toEqual([
      ["Wait 30 seconds then print done"],
    ]);

    emitBashFinished();
    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);

    emitFollowUpTurn("It finished and printed done.");
    await turn;
    expect(backgroundUpdates(events)).toEqual([
      ["Wait 30 seconds then print done"],
      [],
    ]);
    // The command waited on sits under the message Claude left off with as
    // a row of its own, and the reply is a new message after it, once.
    const session = events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
    const turn1 = session.blocks.slice(1);
    const background = turn1.find((block) => block.tool?.background);
    expect(background?.tool).toMatchObject({
      callId: "background:b1",
      status: "completed",
      detail:
        'Background command "sleep 30 && echo done" completed (exit code 0)',
    });
    expect(background?.text).toContain("sleep 30");
    expect(
      turn1
        .filter((block) => block.role === "assistant" || block.tool?.background)
        .map((block) => (block.tool?.background ? "[background]" : block.text)),
    ).toEqual(["waiting", "[background]", "It finished and printed done."]);
    const items = groupTurnItems(turn1, { settled: true });
    const fold = foldableWork(items);
    const answer = items.at(-1);
    expect(answer?.type === "block" && answer.block.text).toBe(
      "It finished and printed done.",
    );
    // What Claude yielded with is its answer; the follow-up does not fold it.
    expect(
      (fold ? foldedBlocks(items, fold) : []).map((block) => block.text),
    ).not.toContain("waiting");
  });

  it("shows the waited-on command as a live row under Claude's last message", async () => {
    const { events } = await startTurn("s1");
    emitBackgroundBash();
    await new Promise((r) => setTimeout(r, 10));

    const session = events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
    const last = session.blocks.at(-1);
    expect(session.blocks.at(-2)?.text).toBe("waiting");
    expect(last?.tool).toMatchObject({
      background: true,
      status: "in_progress",
      kind: "execute",
    });
    const items = groupTurnItems(session.blocks.slice(1));
    const group = items.at(-1);
    expect(
      group?.type === "activity" && workSummaryLine(group.blocks, true),
    ).toBe("Running in background");
  });

  it("lets the turn go if a finished task never wakes Claude", async () => {
    const { turn } = await startTurn("s1");
    let settled = false;
    void turn.then(() => {
      settled = true;
    });
    emitBackgroundBash();

    vi.useFakeTimers();
    try {
      emitBashFinished();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops background commands when the turn is stopped", async () => {
    const { events, turn } = await startTurn("s1");
    emitBackgroundBash("b7");

    await cancelClaudeTurn("s1");
    await turn;
    const requests = parse().flatMap((m) => {
      const request = m.request as Record<string, unknown> | undefined;
      return request ? [request] : [];
    });
    expect(requests).toContainEqual({ subtype: "stop_task", task_id: "b7" });
    expect(requests.at(-1)).toEqual({ subtype: "interrupt" });
    expect(events.some((event) => event.type === "message.completed")).toBe(
      true,
    );
  });

  // The Stop choice (`workingAgents.ts`): one subagent stopped alone. Fails if the
  // stop names the wrong task, also stops the sibling, or interrupts the lead's turn.
  it("stops one subagent by its own call and leaves its sibling and the turn running", async () => {
    const { turn } = await startTurn("s1");
    for (const [taskId, callId] of [
      ["t1", "call-1"],
      ["t2", "call-2"],
    ]) {
      emit({
        type: "system",
        subtype: "task_started",
        task_id: taskId,
        tool_use_id: callId,
        description: `Review ${taskId}`,
        task_type: "local_agent",
      });
    }
    const requests = () =>
      parse().flatMap((m) => {
        const request = m.request as Record<string, unknown> | undefined;
        return request ? [request] : [];
      });

    // The CLI answers the control request with the id we sent.
    const answer = (subtype: "success" | "error", extra: Record<string, unknown> = {}) => {
      const request = parse().filter((m) => m.type === "control_request").at(-1)!;
      emit({
        type: "control_response",
        response: { subtype, request_id: request.request_id, ...extra },
      });
    };
    const stopsSent = () => requests().filter((request) => request.subtype === "stop_task").length;

    // Stopped only once the CLI says success.
    const accepted = stopClaudeTask("s1", "call-2");
    await waitFor(() => stopsSent() === 1, "the stop request");
    answer("success", { response: {} });
    expect(await accepted).toEqual({ stopped: true });
    expect(requests()).toContainEqual({ subtype: "stop_task", task_id: "t2" });
    expect(requests().some((request) => request.task_id === "t1")).toBe(false);
    expect(requests().some((request) => request.subtype === "interrupt")).toBe(false);

    // The CLI refusing it is said plainly, with its own words, and is not "stopped".
    const refused = stopClaudeTask("s1", "call-1");
    await waitFor(() => stopsSent() === 2, "the second stop request");
    answer("error", { error: "task is not stoppable" });
    expect(await refused).toEqual({
      stopped: false,
      reason: "Claude Code refused to stop it: task is not stoppable",
    });

    // No answer at all is not "stopped" either.
    const silent = await stopClaudeTask("s1", "call-1", 30);
    expect(silent).toEqual({ stopped: false, reason: "Claude Code did not answer the request to stop it." });

    // A call with no running subagent sends nothing and says so.
    const before = requests().length;
    expect(await stopClaudeTask("s1", "call-unknown")).toEqual({
      stopped: false,
      reason: "That agent is not running any more.",
    });
    expect(await stopClaudeTask("no-such-chat", "call-1")).toMatchObject({ stopped: false });
    expect(requests().length).toBe(before);

    for (const taskId of ["t1", "t2"]) {
      emit({ type: "system", subtype: "task_notification", task_id: taskId, status: "completed", summary: "done" });
    }
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });
});

describe("claude plan permissions", () => {
  it("refuses a control request it does not know instead of approving it", async () => {
    const { turn } = await startTurn("s1", { runtimeMode: "auto" });

    emit({
      type: "control_request",
      request_id: "hook_1",
      request: { subtype: "hook_callback", callback_id: "c1" },
    });

    await waitFor(
      () => parse().some((message) => message.type === "control_response"),
      "unknown control response",
    );
    const response = parse().find(
      (message) => message.type === "control_response",
    )?.response as Record<string, unknown>;
    expect(response).toMatchObject({
      subtype: "error",
      request_id: "hook_1",
      error: "Unsupported control request: hook_callback",
    });

    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });

  it("answers residual plan-mode permissions without prompting the user", async () => {
    const { events, turn } = await startTurn("s1", {
      runtimeMode: "auto",
      intent: "plan",
    });

    emit({
      type: "control_request",
      request_id: "read_1",
      request: {
        subtype: "can_use_tool",
        tool_name: "Read",
        input: { file_path: "/repo/src/App.tsx" },
      },
    });
    emit({
      type: "control_request",
      request_id: "write_1",
      request: {
        subtype: "can_use_tool",
        tool_name: "Write",
        input: { file_path: "/repo/src/new.ts" },
      },
    });

    await waitFor(
      () =>
        parse().filter((message) => message.type === "control_response")
          .length >= 2,
      "plan permission responses",
    );
    const responses = parse().filter(
      (message) => message.type === "control_response",
    );
    const read = responses.find(
      (message) =>
        (message.response as Record<string, unknown>)?.request_id === "read_1",
    );
    const write = responses.find(
      (message) =>
        (message.response as Record<string, unknown>)?.request_id === "write_1",
    );
    expect(
      (
        (read?.response as Record<string, unknown>)?.response as Record<
          string,
          unknown
        >
      )?.behavior,
    ).toBe("allow");
    expect(
      (
        (write?.response as Record<string, unknown>)?.response as Record<
          string,
          unknown
        >
      )?.behavior,
    ).toBe("deny");
    expect(events.some((event) => event.type === "approval.requested")).toBe(
      false,
    );

    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });

  it("leaves the captured plan ready to build after a subagent explored for it", async () => {
    const { events, turn } = await startTurn("s1", { intent: "plan" });
    let settled = false;
    void turn.then(() => {
      settled = true;
    });

    emitInlineSubagent();
    emit({
      type: "control_request",
      request_id: "exit_1",
      request: {
        subtype: "can_use_tool",
        tool_name: "ExitPlanMode",
        tool_use_id: "toolu_exit",
        input: { plan: "# Plan\n\nRewrite the auth module." },
      },
    });
    await waitFor(
      () =>
        parse().some(
          (message) =>
            (message.response as Record<string, unknown>)?.request_id ===
            "exit_1",
        ),
      "exit plan mode response",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });

    // The turn must end for the session to stop being busy; until it does, the
    // plan's Build control stays disabled however the plan block itself reads.
    await turn;
    expect(settled).toBe(true);

    let session = newSession("claude", "/repo");
    for (const event of events) session = applyHarnessEvent(session, event);
    const plan = session.blocks.find((block) => block.role === "plan");
    expect(plan?.text).toContain("Rewrite the auth module.");
    expect(plan?.streaming).toBeFalsy();
    expect(plan?.plan?.status).toBe("ready");
  });
});

describe("claude manual compaction", () => {
  it("runs the built-in command and requires a compact boundary", async () => {
    const { turn } = await startTurn("s1");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    sent.length = 0;

    const events: HarnessEvent[] = [];
    const compact = compactClaudeContext({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      runtimeMode: "supervised",
      onEvent: (event) => events.push(event),
    });
    await waitFor(
      () => parse().some((message) => message.type === "user"),
      "compact command",
    );
    expect(parse().find((message) => message.type === "user")).toMatchObject({
      message: {
        content: [{ type: "text", text: `/compact ${COMPACT_KEEP_DROP}` }],
      },
    });

    emit({
      type: "assistant",
      session_id: "sess_1",
      message: { content: [{ type: "text", text: "not transcript output" }] },
    });
    emit({
      type: "system",
      subtype: "compact_boundary",
      session_id: "sess_1",
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await compact;

    expect(events).toContainEqual({
      type: "status",
      text: "Compacted context",
    });
    expect(events.some((event) => event.type === "message.delta")).toBe(false);
  });

  it("retires the level the summary replaced", async () => {
    const { turn } = await startTurn("s1");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    sent.length = 0;

    const events: HarnessEvent[] = [];
    const compact = compactClaudeContext({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      runtimeMode: "supervised",
      onEvent: (event) => events.push(event),
    });
    await waitFor(
      () => parse().some((message) => message.type === "user"),
      "compact command",
    );
    emit({ type: "system", subtype: "compact_boundary", session_id: "sess_1" });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await compact;

    // Nothing sizes the rebuilt conversation, so the ring is told to stop
    // showing the height it was at before the summary.
    expect(events).toContainEqual({ type: "context", compacted: true });
    expect(
      events.filter((event) => event.type === "context" && event.used != null),
    ).toEqual([]);
  });

  it("reports the surviving size when the CLI sends one", async () => {
    const { turn } = await startTurn("s1");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    sent.length = 0;

    const events: HarnessEvent[] = [];
    const compact = compactClaudeContext({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      runtimeMode: "supervised",
      onEvent: (event) => events.push(event),
    });
    await waitFor(
      () => parse().some((message) => message.type === "user"),
      "compact command",
    );
    emit({
      type: "system",
      subtype: "compact_boundary",
      session_id: "sess_1",
      compact_metadata: {
        trigger: "manual",
        pre_tokens: 180_007,
        post_tokens: 31_000,
      },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await compact;

    // Clicking "Compact now" moves the ring immediately, rather than leaving
    // it blank until the next message.
    expect(readingEvents(events)).toEqual([{ type: "context", used: 31_000 }]);
  });

  it("confirms a compaction whose boundary comes after the turn that was running ended", async () => {
    // The Mac, 2026-11-11: "did not confirm" at 20:22:03, Claude compacted at 20:23:04.
    const { turn } = await startTurn("s1");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    sent.length = 0;

    const compact = compactClaudeContext({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      runtimeMode: "supervised",
      onEvent: () => undefined,
    });
    await waitFor(
      () => parse().some((message) => message.type === "user"),
      "compact command",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await new Promise((resolve) => setTimeout(resolve, 600));
    emit({
      type: "system",
      subtype: "compact_boundary",
      session_id: "sess_1",
      compact_metadata: { trigger: "manual", pre_tokens: 142_064, post_tokens: 23_387 },
    });
    await expect(compact).resolves.toBeUndefined();
  });

  it("still fails a compaction the CLI never confirmed, once its wait is over", async () => {
    const { turn } = await startTurn("s1");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    sent.length = 0;

    const compact = compactClaudeContext({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      runtimeMode: "supervised",
      onEvent: () => undefined,
    });
    await waitFor(
      () => parse().some((message) => message.type === "user"),
      "compact command",
    );
    // SPEC CHANGED (the owner, 2026-11-11): it fails only after waiting for a boundary that may
    // come after the turn's end (COMPACT_CONFIRM_MS, 3 minutes; here 300 ms); it failed at once.
    expect(COMPACT_CONFIRM_MS).toBe(180_000);
    __setClaudeCompactWaitForTests(300);
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await expect(compact).rejects.toThrow("did not confirm context compaction");
  });
});

describe("claude auto compaction", () => {
  it("lands the ring on the size the summary left behind", async () => {
    const { events, turn } = await startTurn("s1");
    emit(reading(190_000));
    emit({
      type: "system",
      subtype: "compact_boundary",
      session_id: "sess_1",
      compact_metadata: {
        trigger: "auto",
        pre_tokens: 190_007,
        post_tokens: 24_000,
      },
    });
    emit(resultReading(190_007, 200_000));
    await turn;

    // The boundary is the only place that says what survived, so the ring drops
    // to the real figure rather than going blank.
    expect(readingEvents(events)).toEqual([
      { type: "context", used: 190_007 },
      { type: "context", used: 24_000 },
      { type: "context", window: 200_000 },
    ]);
    // Replaying these through the reducer is what proves the ring ends up
    // showing 12% of a 200K window rather than 95% or nothing at all.
    const session = events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
    expect(contextRatio(session.context)).toBeCloseTo(0.12, 5);
  });

  it("retires the level when the summary ends the turn", async () => {
    const { events, turn } = await startTurn("s1");
    emit(reading(190_000));
    emit({
      type: "system",
      subtype: "compact_boundary",
      session_id: "sess_1",
      compact_metadata: { trigger: "auto", pre_tokens: 190_007 },
    });
    // The turn's last main-loop request was made against the conversation the
    // summary then replaced, so its result is not a reading of the window.
    emit(resultReading(190_007, 200_000));
    await turn;

    expect(readingEvents(events)).toEqual([
      { type: "context", used: 190_007 },
      { type: "context", compacted: true },
      // The window still holds: a summary does not change the model.
      { type: "context", window: 200_000 },
    ]);
  });

  it("trusts a request the summary was followed by", async () => {
    const { events, turn } = await startTurn("s1");
    emit(reading(190_000));
    emit({
      type: "system",
      subtype: "compact_boundary",
      session_id: "sess_1",
      compact_metadata: { trigger: "auto", pre_tokens: 190_007 },
    });
    emit(reading(24_000));
    emit(resultReading(24_000, 200_000));
    await turn;

    expect(readingEvents(events)).toEqual([
      { type: "context", used: 190_007 },
      { type: "context", compacted: true },
      { type: "context", used: 24_007 },
      { type: "context", used: 24_007, window: 200_000 },
    ]);
  });

  it("does not carry the distrust into the next turn", async () => {
    const { turn } = await startTurn("s1");
    emit(reading(190_000));
    emit({
      type: "system",
      subtype: "compact_boundary",
      session_id: "sess_1",
      compact_metadata: { trigger: "auto", pre_tokens: 190_007 },
    });
    emit(resultReading(190_007, 200_000));
    await turn;

    const next = await startTurn("s1");
    emit(reading(31_000));
    emit(resultReading(31_000, 200_000));
    await next.turn;

    expect(readingEvents(next.events)).toEqual([
      { type: "context", used: 31_007 },
      { type: "context", used: 31_007, window: 200_000 },
    ]);
  });
});
