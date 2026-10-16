import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
const flags = { on: true };
vi.mock("../../settings/model/settings", () => ({ loadSessionInteractive: () => flags.on }));

const { sessionInteractiveRules, sessionInteractiveRulesFile, resetSessionInteractiveForTests } = await import(
  "./sessionInteractive"
);

const HOUR = 60 * 60 * 1000;

beforeEach(() => {
  resetSessionInteractiveForTests();
  flags.on = true;
  invoke.mockReset();
  invoke.mockImplementation(() => Promise.resolve(`C:/tmp/rules-${invoke.mock.calls.length}.md`));
});
afterEach(() => resetSessionInteractiveForTests());

describe("session interactive-reply rules", () => {
  it("are the drawable pieces' rules, and nothing when switched off", () => {
    expect(sessionInteractiveRules()).toContain("```openui-lang");
    expect(sessionInteractiveRules()).toContain("Choices");
    flags.on = false;
    expect(sessionInteractiveRules()).toBeNull();
  });

  it("are written to a file once, reused, and written again after an hour", async () => {
    const first = await sessionInteractiveRulesFile(0);
    expect(await sessionInteractiveRulesFile(HOUR / 2)).toBe(first);
    expect(invoke).toHaveBeenCalledTimes(1);
    const [command, args] = invoke.mock.calls[0] as [string, { name: string; data: string }];
    expect(command).toBe("write_attachment");
    // The file holds the rules themselves, as UTF-8 (they have an en dash).
    const bytes = Uint8Array.from(atob(args.data), (c) => c.charCodeAt(0));
    expect(new TextDecoder().decode(bytes)).toBe(sessionInteractiveRules());

    const later = await sessionInteractiveRulesFile(HOUR + 1);
    expect(later).not.toBe(first);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("start the session without them when the file can't be written, and try again next time", async () => {
    invoke.mockRejectedValueOnce(new Error("disk full"));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await sessionInteractiveRulesFile(0)).toBeNull();
    expect(await sessionInteractiveRulesFile(1)).toMatch(/rules-2\.md$/);
  });

  it("write no file when switched off", async () => {
    flags.on = false;
    expect(await sessionInteractiveRulesFile(0)).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });
});
