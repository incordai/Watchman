import { describe, expect, it, vi } from "vitest";

vi.mock("../../core/child", () => ({
  killChild: vi.fn(),
  resolveClaudeBinary: vi.fn(),
  spawnChild: vi.fn(),
  unwatchChild: vi.fn(),
  watchChild: vi.fn(),
  writeChild: vi.fn(),
}));

import { textSettings } from "./claudeText";

describe("textSettings", () => {
  it("keeps a read-only side question in plan mode with no turn limit, so it can read before answering", () => {
    const settings = textSettings("claude-haiku-4-5", undefined, "plan");
    expect(settings.permissionMode).toBe("plan");
    // One turn ended it before any tool's answer came back (upstream #555).
    expect(settings.maxTurns).toBeUndefined();
    expect(settings.allowedTools).toBeUndefined();
  });

  it("gives Watchman's own helpers (titles, commit messages) no tools at all", () => {
    const settings = textSettings("claude-haiku-4-5", undefined, undefined, false, true);
    expect(settings.tools).toEqual([]);
    expect(settings.allowedTools).toBeUndefined();
    expect(settings.key).not.toBe(textSettings("claude-haiku-4-5").key);
    // A plain call without the flag is unchanged.
    expect(textSettings("claude-haiku-4-5").tools).toBeUndefined();
  });

  it("gives a research reply room to search and read, with the web tools as its only tools", () => {
    const settings = textSettings("claude-haiku-4-5", undefined, "plan", true);
    expect(settings.maxTurns).toBe(8);
    // Read-only by construction: nothing but the two web tools exists.
    expect(settings.tools).toEqual(["WebSearch", "WebFetch"]);
    expect(settings.allowedTools).toEqual(["WebSearch", "WebFetch"]);
    // Plan mode's instructions made Claude refuse to search at all.
    expect(settings.permissionMode).toBeUndefined();
  });

  it("starts a new process when research is switched on or off", () => {
    expect(textSettings("m", undefined, "plan", true).key).not.toBe(textSettings("m", undefined, "plan").key);
  });
});
