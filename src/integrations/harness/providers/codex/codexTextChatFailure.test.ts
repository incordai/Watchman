// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * A CHAT PAGE CODEX REPLY NEVER FAILS SILENTLY (the owner, 2026-11-20: Codex did nothing on the Chat page while
 * sessions worked, and the log held no line). The text runner starts `codex app-server` as a session does: the
 * chat's `-c` overrides come BEFORE the subcommand, a process that dies says what Codex wrote on stderr, and a spawn
 * that fails reaches the caller with its reason. Each case names what breaks it.
 */
const spawned: { args: string[]; command: string }[] = [];
const handlers: { exit?: (code: number | null) => void; stderr?: (line: string) => void } = {};
const spawnFailure = vi.hoisted(() => ({ error: null as Error | null }));

vi.mock("../../core/child", () => ({
  chatCodexServers: async () => ({ servers: ["github", "memory", "whiteboard"], board: true }),
  resolveCodexBinary: async () => ({ path: "/Applications/Codex.app/Contents/Resources/codex" }),
  spawnChild: async (_id: string, command: string, args: string[]) => {
    if (spawnFailure.error) throw spawnFailure.error;
    spawned.push({ command, args });
  },
  killChild: async () => undefined,
  unwatchChild: () => undefined,
  watchChild: (
    _id: string,
    _line: (line: string) => void,
    exit: (code: number | null) => void,
    stderr?: (line: string) => void,
  ) => {
    handlers.exit = exit;
    handlers.stderr = stderr;
  },
  writeChild: async () => undefined,
}));
vi.mock("../../../../features/plugins/model/mcpSources", () => ({
  loadMcpSources: () => [],
  mcpServerName: (id: string) => id,
}));
vi.mock("../../../../shared/appLog", () => ({ appLog: () => undefined }));

const { runCodexTextPrompt } = await import("./codexText");

beforeEach(() => {
  spawned.length = 0;
  handlers.exit = undefined;
  handlers.stderr = undefined;
  spawnFailure.error = null;
});

const chatTurn = () =>
  runCodexTextPrompt({ cwd: "/chat", prompt: "hello", model: "gpt-x", explain: true, timeoutMs: 5_000 });

describe("a Chat page Codex reply", () => {
  // Fails if the chat's overrides follow `app-server`, where a flag of the program itself is not accepted.
  it("starts `codex app-server` with the chat's overrides before the subcommand, as a session does", async () => {
    const turn = chatTurn().catch(() => undefined);
    try {
      await vi.waitFor(() => expect(spawned).toHaveLength(1));
      const { args, command } = spawned[0]!;
      expect(command).toBe("/Applications/Codex.app/Contents/Resources/codex");
      expect(args.at(-1)).toBe("app-server");
      expect(args.slice(0, -1)).toEqual([
        "-c",
        "mcp_servers.github.enabled=false",
        "-c",
        "mcp_servers.memory.enabled=false",
        "-c",
        "mcp_servers.whiteboard.enabled=false",
      ]);
    } finally {
      handlers.exit?.(1);
      await turn;
    }
  });

  // Fails if a Codex that starts and dies at once leaves the reply without its reason (stderr).
  it("says what Codex wrote on stderr when it exits before answering", async () => {
    const turn = chatTurn();
    await vi.waitFor(() => expect(handlers.exit).toBeDefined());
    await vi.waitFor(() => expect(spawned).toHaveLength(1));
    handlers.stderr?.("error: unexpected argument '-c' found");
    handlers.exit?.(2);
    await expect(turn).rejects.toThrow(/Codex exited \(2\) before it answered: error: unexpected argument '-c' found/);
  });

  // Fails if a spawn that is refused (a binary that cannot be started) is swallowed instead of thrown to the page.
  it("throws the spawn failure with its own reason", async () => {
    spawnFailure.error = new Error("Failed to start /x/codex: Permission denied (os error 13)");
    await expect(chatTurn()).rejects.toThrow(/Failed to start \/x\/codex: Permission denied/);
  });
});
