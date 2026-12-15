// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { expect, it, vi } from "vitest";
import { createBridge, type SocketLike } from "./bridge";

/** A socket that records what was sent and lets a test answer. */
function fakeSocket() {
  const sent: Record<string, unknown>[] = [];
  const socket: SocketLike & {
    sent: typeof sent;
    open(): void;
    reply(message: unknown): void;
  } = {
    readyState: 0,
    sent,
    send: (data) => sent.push(JSON.parse(data)),
    close: () => socket.onclose?.({ code: 1000, reason: "" }),
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    open() {
      socket.readyState = 1;
      socket.onopen?.({});
    },
    reply(message) {
      socket.onmessage?.({ data: JSON.stringify(message) });
    },
  };
  return socket;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

it("carries a mapped command as its API method, with the token, once open", async () => {
  const socket = fakeSocket();
  const bridge = createBridge({ connect: () => socket, token: "wmd_t" });
  const notes = bridge.internals.invoke("notes_list");
  await flush();
  expect(socket.sent).toEqual([], "nothing goes before the socket is open");
  socket.open();
  expect(socket.sent).toEqual([
    { id: "w1", method: "notes.list", params: {}, token: "wmd_t" },
  ]);
  socket.reply({ id: "w1", ok: true, result: [{ id: "n1" }] });
  await expect(notes).resolves.toEqual([{ id: "n1" }]);
});

it("passes each command's arguments as its method's params", async () => {
  const socket = fakeSocket();
  const { internals } = createBridge({ connect: () => socket, token: "t" });
  await flush();
  socket.open();
  void internals.invoke("pty_spawn", { id: "t1", cwd: "/w", cols: 80, rows: 24, agent: null });
  void internals.invoke("notes_upsert", { note: { id: "n", title: "x", body: "y" } });
  void internals.invoke("git_worktree_remove", { cwd: "/r", path: "/r-wt", force: false });
  void internals.invoke("session_get", { sessionId: "s1" });
  void internals.invoke("git_worktrees_stamp", { cwd: "/r" });
  void internals.invoke("git_worktree_merge_review", { cwd: "/r", path: "/r-wt" });
  void internals.invoke("git_worktree_merge", { cwd: "/r", path: "/r-wt", expectedHead: "abc" });
  void internals.invoke("git_worktree_merge", { cwd: "/r", path: "/r-wt" });
  expect(socket.sent.map(({ method, params }) => [method, params])).toEqual([
    ["terminals.open", { id: "t1", cwd: "/w", cols: 80, rows: 24 }],
    ["notes.upsert", { id: "n", title: "x", body: "y" }],
    ["worktrees.remove", { cwd: "/r", path: "/r-wt", force: false, keepSessions: null }],
    // The newest part only, small enough for one frame of the link (issue 35).
    ["sessions.getTail", { sessionId: "s1", maxBytes: 256 * 1024 }],
    ["worktrees.stamp", { cwd: "/r" }],
    ["worktrees.mergeReview", { cwd: "/r", path: "/r-wt" }],
    ["worktrees.merge", { cwd: "/r", path: "/r-wt", expectedHead: "abc" }],
    ["worktrees.merge", { cwd: "/r", path: "/r-wt", expectedHead: null }],
  ]);
});

it("sends Allow or Deny on the window's turn with the window's own session id", async () => {
  const socket = fakeSocket();
  const { internals } = createBridge({ connect: () => socket, token: "t" });
  await flush();
  socket.open();
  // Even a fixed id, which a tab's own agent commands map: the turn is the window's.
  void internals.invoke("session_answer_approval", { sessionId: "watchman-claude-text", requestId: 7, decision: "deny" });
  expect(socket.sent.map(({ method, params }) => [method, params])).toEqual([
    ["sessions.answerApproval", { sessionId: "watchman-claude-text", requestId: 7, decision: "deny" }],
  ]);
});

it("answers null where the window would, and rejects with the message otherwise", async () => {
  const socket = fakeSocket();
  const { internals } = createBridge({ connect: () => socket, token: "t" });
  await flush();
  socket.open();
  const missing = internals.invoke("notes_get", { id: "gone" });
  const failed = internals.invoke("notes_delete", { id: "../x" });
  socket.reply({ id: "w1", ok: false, error: { code: "not_found", message: "no note gone" } });
  socket.reply({ id: "w2", ok: false, error: { code: "invalid_params", message: "Invalid note id" } });
  await expect(missing).resolves.toBeNull();
  await expect(failed).rejects.toBe("Invalid note id");
});

it("reads a whole session from a desktop too old to send its newest part", async () => {
  const socket = fakeSocket();
  const { internals } = createBridge({ connect: () => socket, token: "t" });
  await flush();
  socket.open();
  const read = internals.invoke("session_get", { sessionId: "s1" });
  await flush();
  expect(socket.sent.map((m) => m.method)).toEqual(["sessions.getTail"]);
  socket.reply({ id: "w1", ok: false, error: { code: "method_not_found", message: "no method sessions.getTail" } });
  await flush();
  // The old method takes only the id: it refuses any field it does not know.
  expect(socket.sent.map((m) => [m.method, m.params])).toEqual([
    ["sessions.getTail", { sessionId: "s1", maxBytes: 256 * 1024 }],
    ["sessions.get", { sessionId: "s1" }],
  ]);
  socket.reply({ id: "w2", ok: true, result: { id: "s1", blocks: [] } });
  await expect(read).resolves.toEqual({ id: "s1", blocks: [] });

  // Any other failure is the answer: no second read.
  const failed = internals.invoke("session_get", { sessionId: "s2" });
  await flush();
  socket.reply({ id: "w3", ok: false, error: { code: "internal", message: "store locked" } });
  await expect(failed).rejects.toBe("store locked");
  expect(socket.sent).toHaveLength(3);
});

// The user-made automations were removed (2026-11-20): none of their commands is carried any more.
it("no longer carries the removed automation commands", async () => {
  const socket = fakeSocket();
  const onUnsupported = vi.fn();
  const { internals } = createBridge({ connect: () => socket, token: "t", onUnsupported });
  await flush();
  socket.open();
  const gone = [
    "automations_list",
    "automations_upsert",
    "automations_delete",
    "automation_runs_list",
    "automation_run_now",
    "automation_run_update",
    "automation_runs_recover",
    "automations_claim_due",
    "automations_claim_event",
  ];
  for (const command of gone) {
    await expect(internals.invoke(command, {})).rejects.toMatch(/isn't available in the web client/);
  }
  expect(onUnsupported).toHaveBeenCalledTimes(gone.length);
  expect(socket.sent).toHaveLength(0);
});

it("refuses a command it can't carry, and says so", async () => {
  const socket = fakeSocket();
  const onUnsupported = vi.fn();
  const { internals } = createBridge({ connect: () => socket, token: "t", onUnsupported });
  await flush();
  socket.open();
  await expect(internals.invoke("reveal_path", {})).rejects.toMatch(
    /"reveal_path" isn't available in the web client yet/,
  );
  await expect(
    internals.invoke("pty_spawn", { id: "a", cwd: "/", cols: 80, rows: 24, agent: "aider" }),
  ).rejects.toMatch(/agent in a terminal tab/);
  expect(onUnsupported.mock.calls).toEqual([["reveal_path"], ["pty_spawn"]]);
  expect(socket.sent).toEqual([], "nothing was sent for either");
});

it("carries newly bridged mobile parity commands (git_commit, mcp_source_latest, inmetric_snapshot, control_enable)", async () => {
  const socket = fakeSocket();
  const onUnsupported = vi.fn();
  const { internals } = createBridge({ connect: () => socket, token: "t", onUnsupported });
  await flush();
  socket.open();
  void internals.invoke("git_commit", { cwd: "/repo", message: "fix", amend: false });
  void internals.invoke("mcp_source_latest", { url: "https://trendkia.com/mcp", limit: 5 });
  void internals.invoke("inmetric_snapshot");
  void internals.invoke("control_enable", { sessionId: "s1", cwd: "/repo" });
  void internals.invoke("incu_status");
  void internals.invoke("incu_ensure");
  void internals.invoke("incu_call", { tool: "list_windows", arguments: {} });
  void internals.invoke("incu_stop");
  await flush();
  const methods = socket.sent.map((frame) => (frame as { method?: string }).method);
  expect(methods).toEqual([
    "git.commit",
    "mcp.sourceLatest",
    "inmetric.snapshot",
    "orchestration.enable",
    "incu.status",
    "incu.ensure",
    "incu.call",
    "incu.stop",
  ]);
  expect(onUnsupported).not.toHaveBeenCalled();
});

it("answers a desktop window's own chrome itself, sending and reporting nothing", async () => {
  const socket = fakeSocket();
  const onUnsupported = vi.fn();
  const { internals } = createBridge({ connect: () => socket, token: "t", onUnsupported });
  await flush();
  socket.open();
  await expect(internals.invoke("set_window_background_blur", { radius: 12 })).resolves.toBeNull();
  await expect(internals.invoke("take_window_transfer")).resolves.toBeNull();
  await expect(internals.invoke("harness_update_check_claim")).resolves.toBe(false);
  await expect(internals.invoke("plugin:window|is_maximized", { label: "main" })).resolves.toBe(false);
  await expect(internals.invoke("session_list_in_flight")).resolves.toEqual([]);
  await expect(internals.invoke("github_watchman_star_status")).resolves.toBe("unavailable");
  // Zoom is turned down so the caller zooms the page itself, but not reported.
  await expect(internals.invoke("plugin:webview|set_webview_zoom", { value: 1.2 })).rejects.toMatch(
    /set_webview_zoom/,
  );
  expect(onUnsupported).not.toHaveBeenCalled();
  expect(socket.sent).toEqual([], "none of it reached the desktop");
});

it("hands a file's bytes over as the ArrayBuffer the window gets", async () => {
  const socket = fakeSocket();
  const { internals } = createBridge({ connect: () => socket, token: "t" });
  await flush();
  socket.open();
  const read = internals.invoke("read_binary_file", { path: "/r/logo.bin" });
  expect(socket.sent[0]).toMatchObject({ method: "files.readBinary", params: { path: "/r/logo.bin" } });
  socket.reply({ id: "w1", ok: true, result: { base64: "AJ+Slg==" } });
  const buffer = (await read) as ArrayBuffer;
  expect(buffer).toBeInstanceOf(ArrayBuffer);
  expect([...new Uint8Array(buffer)]).toEqual([0, 159, 146, 150]);
});

it("asks the desktop where its agents are, and never hands it the tab's paths", async () => {
  const socket = fakeSocket();
  const onUnsupported = vi.fn();
  const { internals } = createBridge({ connect: () => socket, token: "t", onUnsupported });
  await flush();
  socket.open();
  void internals.invoke("harness_resolve_claude");
  void internals.invoke("harness_resolve_agy");
  void internals.invoke("harness_runtime_binary_paths", { paths: { codex: "/phone/codex" } });
  void internals.invoke("control_load", { leadId: "s1" });
  expect(socket.sent.map(({ method, params }) => [method, params])).toEqual([
    ["agents.locate", { agent: "claude" }],
    ["agents.locate", { agent: "agy" }],
    ["agents.binaryPaths", {}],
    ["orchestration.load", { leadId: "s1" }],
  ]);
  // The tab is the desktop's page: no update of its own, and nothing sent.
  await expect(internals.invoke("plugin:updater|check", {})).resolves.toBeNull();
  await expect(internals.invoke("reminder_configure", { preferences: {} })).resolves.toBeNull();
  // Letting phones in stays with the owner at the computer.
  await expect(internals.invoke("phone_devices_list")).rejects.toMatch(/managed on the computer/);
  // A phone never names a program to run on the desktop: a spawn that isn't
  // an agent's is refused here, and nothing is sent.
  await expect(
    internals.invoke("harness_spawn", { sessionId: "s", command: "/bin/sh", args: ["-c", "x"], cwd: "/r" }),
  ).rejects.toMatch(/isn't an agent/);
  await expect(
    internals.invoke("harness_exec", { command: "/bin/sh", args: ["--version"] }),
  ).rejects.toMatch(/isn't an agent/);
  expect(socket.sent).toHaveLength(4);
});

// A sandboxed agy worker started from a phone must reach the desktop marked sandboxed, or it would start unconfined.
it("carries a sandboxed spawn to the desktop, and leaves an ordinary one unmarked", async () => {
  const socket = fakeSocket();
  const { internals } = createBridge({ connect: () => socket, token: "t" });
  await flush();
  socket.open();
  const base = { command: "C:/agy.exe", args: ["--mode", "accept-edits"], cwd: "/r", binaryProvider: "agy" };
  void internals.invoke("harness_spawn", { ...base, sessionId: "worker", sandboxed: true });
  void internals.invoke("harness_spawn", { ...base, sessionId: "owner" });
  await flush();
  const spawns = socket.sent.filter(({ method }) => method === "agents.spawn").map(({ params }) => params);
  expect(spawns[0]).toMatchObject({ sessionId: "worker", agent: "agy", sandboxed: true });
  expect(spawns[1]).not.toHaveProperty("sandboxed");
});

it("keeps a tab's helper agents apart from the window's, both ways", async () => {
  const socket = fakeSocket();
  const { internals } = createBridge({ connect: () => socket, token: "t" });
  await flush();
  socket.open();
  const seen: unknown[] = [];
  const listening = internals.transformCallback((data) => seen.push(data));
  void internals.invoke("plugin:event|listen", { event: "harness-stdout", handler: listening });
  await flush();
  void internals.invoke("harness_spawn", {
    sessionId: "watchman-claude-text",
    command: "/x/claude",
    args: ["-p"],
    cwd: "/r",
    binaryProvider: "claude",
  });
  void internals.invoke("harness_spawn", {
    sessionId: "3f1c0e7a-real",
    command: "/x/claude",
    args: ["-p"],
    cwd: "/r",
    binaryProvider: "claude",
  });
  void internals.invoke("harness_http", { url: "http://127.0.0.1:4123/event", method: "GET" });
  await flush();
  const spawns = socket.sent.filter(({ method }) => method === "agents.spawn");
  const helper = (spawns[0].params as { sessionId: string }).sessionId;
  // The fixed id goes out with this tab's suffix; a real session keeps its id.
  expect(helper).toMatch(/^watchman-claude-text-tab[a-z0-9]+$/);
  expect((spawns[1].params as { sessionId: string }).sessionId).toBe("3f1c0e7a-real");
  expect(socket.sent.find(({ method }) => method === "agents.http")?.params).toEqual({
    url: "http://127.0.0.1:4123/event",
    method: "GET",
    headers: undefined,
    body: undefined,
    timeoutMs: undefined,
  });
  const out = (sessionId: string) =>
    socket.reply({ subscription: "s", seq: 1, topic: "agents", event: "harness-stdout", payload: { sessionId, line: sessionId } });
  out(helper);
  // The window's own helper, and another tab's, are not this tab's to see.
  out("watchman-claude-text");
  out("watchman-claude-text-tabother1");
  out("3f1c0e7a-real");
  expect(seen.map((data) => (data as { payload: { sessionId: string } }).payload.sessionId)).toEqual([
    "watchman-claude-text",
    "3f1c0e7a-real",
  ]);
});

it("runs a phone's turn by naming the agent, never the program, and stops only its own", async () => {
  const socket = fakeSocket();
  const { internals } = createBridge({ connect: () => socket, token: "t" });
  await flush();
  socket.open();
  const spawned = internals.invoke("harness_spawn", {
    sessionId: "s1",
    command: "/somewhere/claude",
    args: ["-p", "--output-format", "stream-json"],
    cwd: "/r",
    account: undefined,
    binaryProvider: "claude",
    binaryPath: "/phone/claude",
  });
  await flush();
  const [spawn] = socket.sent;
  expect([spawn.method, spawn.params]).toEqual([
    "agents.spawn",
    { sessionId: "s1", agent: "claude", args: ["-p", "--output-format", "stream-json"], cwd: "/r", account: null },
  ]);
  // The program the window would name never leaves the phone.
  expect(JSON.stringify(spawn)).not.toMatch(/somewhere|phone\/claude/);
  socket.reply({ id: spawn.id, ok: true, result: 4242 });
  await expect(spawned).resolves.toBe(4242);

  void internals.invoke("harness_write", { sessionId: "s1", line: "{\"type\":\"user\"}" });
  void internals.invoke("session_upsert", { session: { id: "s1", cwd: "/r" } });
  void internals.invoke("session_checkpoint_ensure", { sessionId: "s1", cwd: "/r" });
  await expect(internals.invoke("session_set_in_flight", { sessions: [] })).resolves.toBeNull();
  await expect(internals.invoke("memory_engine_status")).resolves.toBeNull();
  // Closing the tab stops the agents it started, and only those.
  void internals.invoke("harness_kill_all");
  await flush();
  expect(socket.sent.slice(1).map(({ method, params }) => [method, params])).toEqual([
    ["agents.write", { sessionId: "s1", line: "{\"type\":\"user\"}" }],
    ["sessions.upsert", { id: "s1", cwd: "/r" }],
    ["checkpoints.ensure", { sessionId: "s1", cwd: "/r" }],
    ["agents.kill", { sessionId: "s1" }],
  ]);
});

it("reads the cloud account as a read, and sends a change as one", async () => {
  const socket = fakeSocket();
  const { internals } = createBridge({ connect: () => socket, token: "t" });
  await flush();
  socket.open();
  const base = "https://gateway.example";
  void internals.invoke("cloud_call", { base, path: "/v1/teams", method: null, body: null });
  void internals.invoke("cloud_call", { base, path: "/v1/teams", method: "GET", body: null });
  void internals.invoke("cloud_call", { base, path: "/v1/teams", method: null, body: { name: "x" } });
  void internals.invoke("cloud_call", { base, path: "/v1/teams/1", method: "DELETE", body: null });
  expect(socket.sent.map(({ method, params }) => [method, params])).toEqual([
    ["cloud.get", { base, path: "/v1/teams" }],
    ["cloud.get", { base, path: "/v1/teams" }],
    ["cloud.call", { base, path: "/v1/teams", method: null, body: { name: "x" } }],
    ["cloud.call", { base, path: "/v1/teams/1", method: "DELETE", body: null }],
  ]);
});

it("gives the desktop's version as the app's", async () => {
  const socket = fakeSocket();
  const { internals } = createBridge({ connect: () => socket, token: "t" });
  await flush();
  socket.open();
  const version = internals.invoke("plugin:app|version");
  expect(socket.sent[0]?.method).toBe("runtime.status");
  socket.reply({ id: "w1", ok: true, result: { runtimeId: "rt", pid: 1, version: "1.4.2", startedAt: 0 } });
  await expect(version).resolves.toBe("1.4.2");
});

it("delivers subscribed events to listeners, subscribing once per topic", async () => {
  const socket = fakeSocket();
  const { internals, eventInternals } = createBridge({ connect: () => socket, token: "t" });
  await flush();
  socket.open();
  const data = vi.fn();
  const exit = vi.fn();
  const onData = internals.transformCallback(data);
  const onExit = internals.transformCallback(exit);
  const listening = Promise.all([
    internals.invoke("plugin:event|listen", { event: "pty-data", handler: onData }),
    internals.invoke("plugin:event|listen", { event: "pty-exit", handler: onExit }),
  ]);
  expect(socket.sent).toEqual([
    { id: "w1", method: "events.subscribe", params: { topics: ["terminal"] }, token: "t" },
  ]);
  socket.reply({ id: "w1", ok: true, result: { subscription: "s1" } });
  await expect(listening).resolves.toEqual([onData, onExit]);
  socket.reply({ subscription: "s1", seq: 1, topic: "terminal", event: "pty-data", payload: { id: "t1", data: "aGk=" } });
  expect(data).toHaveBeenCalledWith({ event: "pty-data", id: onData, payload: { id: "t1", data: "aGk=" } });
  expect(exit).not.toHaveBeenCalled();
  eventInternals.unregisterListener("pty-data", onData);
  socket.reply({ subscription: "s1", seq: 2, topic: "terminal", event: "pty-data", payload: {} });
  expect(data).toHaveBeenCalledTimes(1);
});

it("waits for the token before connecting, and reports a refused one", async () => {
  let give!: (token: string) => void;
  const socket = fakeSocket();
  const connect = vi.fn(() => socket);
  const onUnauthorized = vi.fn();
  const { internals } = createBridge({
    connect,
    token: new Promise((resolve) => (give = resolve)),
    onUnauthorized,
  });
  const status = internals.invoke("notes_list");
  await flush();
  expect(connect).not.toHaveBeenCalled();
  give("wmd_late");
  await flush();
  socket.open();
  expect(socket.sent[0].token).toBe("wmd_late");
  socket.reply({ id: "w1", ok: false, error: { code: "unauthorized", message: "unknown or missing token" } });
  await expect(status).rejects.toBe("unknown or missing token");
  expect(onUnauthorized).toHaveBeenCalledOnce();
});

it("fails what is pending when the connection closes, and everything after", async () => {
  const socket = fakeSocket();
  const onClosed = vi.fn();
  const { internals } = createBridge({ connect: () => socket, token: "t", onClosed });
  await flush();
  socket.open();
  const pending = internals.invoke("notes_list");
  socket.onclose?.({ code: 4001, reason: "device revoked" });
  await expect(pending).rejects.toBe("device revoked");
  await expect(internals.invoke("notes_list")).rejects.toBe("device revoked");
  expect(onClosed).toHaveBeenCalledWith("device revoked");
});
