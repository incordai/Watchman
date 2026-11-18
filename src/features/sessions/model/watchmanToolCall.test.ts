// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import type { Block } from "./session";
import { watchmanToolCall, watchmanWorkSummary } from "./watchmanToolCall";

function shell(text: string): Block {
  return { id: text, role: "tool", text, tool: { kind: "shell" } };
}

describe("Watchman CLI tool calls", () => {
  it("recognizes app actions with absolute, quoted, or bare executables", () => {
    expect(
      watchmanToolCall(
        shell(
          "/repo/target/debug/Watchman.app/Contents/MacOS/watchman app notes.list --json '{}'",
        ),
      )?.label,
    ).toBe("List notes");
    expect(
      watchmanToolCall(
        shell(
          "'/Applications/Watchman App/watchman' app folders.move --input -",
        ),
      )?.label,
    ).toBe("Move a session");
    expect(
      watchmanToolCall(
        shell('"C:\\Program Files\\Watchman\\watchman.exe" app notes.list'),
      )?.label,
    ).toBe("List notes");
    expect(watchmanToolCall(shell("watchman app --help"))?.label).toBe(
      "View CLI commands",
    );
    expect(
      watchmanToolCall(shell("watchman app sessions.read --json '{}'"))?.label,
    ).toBe("Read a session");
    expect(
      watchmanToolCall(shell("watchman app sessions.send --json '{}'"))?.label,
    ).toBe("Continue a session");
    expect(
      watchmanToolCall(shell("watchman app sessions.draft --json '{}'"))?.label,
    ).toBe("Save a draft");
    expect(
      watchmanToolCall(shell("watchman app notes.write --input -"))?.label,
    ).toBe("Write a note");
    expect(
      watchmanToolCall({
        id: "generic",
        role: "tool",
        text: "Run command:",
        tool: { kind: "other", title: "watchman app sessions.start" },
      })?.label,
    ).toBe("Start a session");
    expect(
      watchmanToolCall({
        id: "codex-action",
        role: "tool",
        text: "List",
        tool: {
          kind: "execute",
          preview: { kind: "shell", title: "watchman app notes.list" },
        },
      })?.label,
    ).toBe("List notes");
  });

  it("does not restyle unrelated commands or text mentioning the CLI", () => {
    expect(
      watchmanToolCall(shell("echo watchman app notes.list")),
    ).toBeUndefined();
    expect(watchmanToolCall(shell("watchman control list"))).toBeUndefined();
    expect(
      watchmanToolCall({
        id: "prose",
        role: "assistant",
        text: "watchman app notes.list",
      }),
    ).toBeUndefined();
  });

  it("does not compact compound shell commands or hide a longer shell preview", () => {
    for (const command of [
      "watchman app notes.list && echo extra",
      "watchman app notes.list; echo extra",
      "watchman app notes.list | cat",
      "watchman app notes.list\necho extra",
      "watchman app notes.list --json \"$(echo extra)\"",
    ]) {
      expect(watchmanToolCall(shell(command))).toBeUndefined();
    }
    expect(
      watchmanToolCall({
        id: "short-title",
        role: "tool",
        text: "watchman app notes.list",
        tool: {
          kind: "shell",
          title: "watchman app notes.list",
          preview: {
            kind: "shell",
            title: "watchman app notes.list && echo extra",
          },
        },
      }),
    ).toBeUndefined();
    expect(
      watchmanToolCall(
        shell("watchman app sessions.send --json '{\"prompt\":\"a; b\"}'"),
      )?.command,
    ).toBe("watchman app sessions.send --json '{\"prompt\":\"a; b\"}'");
  });

  it("names a group only when all its tool calls use Watchman", () => {
    const calls = [
      shell("watchman app --help"),
      shell("watchman app notes.list"),
    ];
    expect(watchmanWorkSummary(calls, true)).toBe("Using Watchman");
    expect(watchmanWorkSummary(calls, false)).toBe("Used Watchman");
    expect(
      watchmanWorkSummary([...calls, shell("git status")], true),
    ).toBeUndefined();
  });
});
