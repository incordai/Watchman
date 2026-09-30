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
  it("keeps a plain read-only reply to one turn and no tools", () => {
    const settings = textSettings("claude-haiku-4-5", undefined, "plan");
    expect(settings).toMatchObject({ permissionMode: "plan", maxTurns: 1 });
    expect(settings.allowedTools).toBeUndefined();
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
