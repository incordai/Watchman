import { afterEach, describe, expect, it, vi } from "vitest";

const engine = vi.hoisted(() => ({ calls: [] as { path: string; init?: { json?: unknown } }[], answers: [] as unknown[] }));
vi.mock("../../memory/model/memoryEngine", async (actual) => ({
  ...(await actual<typeof import("../../memory/model/memoryEngine")>()),
  engineJson: vi.fn(async (path: string, init?: { json?: unknown }) => {
    engine.calls.push({ path, init });
    return engine.answers.shift();
  }),
}));

import { ENGINE_API } from "../../../config/engineApi";
import {
  clearAtExpiry,
  MEMORY_HANDOFF_MIN_CHARS,
  memoryHandoffLanded,
  memoryHandoffMarker,
  memoryHandoffPrompt,
  memoryHandoffText,
  memorySpace,
  saveMemoryHandoff,
} from "./memoryHandoff";

afterEach(() => {
  engine.calls = [];
  engine.answers = [];
});

const body = "x".repeat(MEMORY_HANDOFF_MIN_CHARS);

describe("the handoff's marker, spelled as the engine reads it (hooks.rs space_from_cwd)", () => {
  it("names the folder itself, on every platform, with or without a trailing slash", () => {
    expect(memorySpace("D:\\Projects\\watchman")).toBe("watchman");
    expect(memorySpace("D:\\Projects\\watchman\\")).toBe("watchman");
    expect(memorySpace("/Users/ravi/Projects/Chat/")).toBe("Chat");
    expect(memorySpace("  /srv/app  ")).toBe("app");
    // A bare drive root has no folder name: the engine encodes the path.
    expect(memorySpace("C:\\")).toBe("C-");
    expect(memoryHandoffMarker("D:\\Projects\\watchman")).toBe("[handoff project=watchman]");
  });

  it("asks the agent to open with that marker and the engine's sections, without tools", () => {
    const prompt = memoryHandoffPrompt("D:\\Projects\\watchman");
    expect(prompt).toContain("\n[handoff project=watchman]\n");
    for (const section of ["WHERE THE WORK STANDS", "DONE AND VERIFIED", "NOT VERIFIED", "STILL OPEN", "FILES TOUCHED"]) {
      expect(prompt).toContain(section);
    }
    expect(prompt).toContain("do not call tools");
  });
});

describe("the agent's reply as a handoff memory can find", () => {
  const cwd = "D:\\Projects\\watchman";

  it("starts at the marker, whatever was said before it", () => {
    expect(memoryHandoffText(`Here it is:\n[HANDOFF project=watchman]\n${body}`, cwd)).toBe(`[HANDOFF project=watchman]\n${body}`);
  });

  it("is nothing without the marker, or below the engine's floor", () => {
    expect(memoryHandoffText(body, cwd)).toBeNull();
    expect(memoryHandoffText("[handoff project=other]\n" + body, cwd)).toBeNull();
    expect(memoryHandoffText("[handoff project=watchman]\nall done", cwd)).toBeNull();
  });
});

describe("a handoff counts as saved only when memory gives it back", () => {
  const text = `[handoff project=watchman]\n${body}`;
  const since = 1_800_000_000_500;

  it("matches the newest handoff's text, stored since the request (the engine answers seconds)", () => {
    expect(memoryHandoffLanded({ handoff: { at: 1_800_000_000, text: `${text}\n` } }, text, since)).toBe(true);
    expect(memoryHandoffLanded({ handoff: { at: 1_799_999_999, text } }, text, since)).toBe(false);
    expect(memoryHandoffLanded({ handoff: { at: 1_800_000_001, text: "[handoff project=watchman]\nsomeone else's" } }, text, since)).toBe(false);
    expect(memoryHandoffLanded({ handoff: null }, text, since)).toBe(false);
  });

  it("posts it to the project the folder belongs to, then reads it back", async () => {
    engine.answers.push({ ok: true, project: "watchman-4chw2e", kept: true }, { handoff: { at: 1_800_000_001, text } });
    await expect(saveMemoryHandoff({ cwd: "D:\\Projects\\watchman", text, sessionId: "agent-1", since })).resolves.toBe(true);
    expect(engine.calls[0]).toEqual({
      path: "/v1/memory/handoff",
      init: { json: { cwd: "D:\\Projects\\watchman", text, session_id: "agent-1" } },
    });
    expect(engine.calls[1]!.path).toBe("/v1/memory/handoff?cwd=D%3A%5CProjects%5Cwatchman");
  });

  it("uses the engine's own route for the write (engineApi.ts)", () => {
    expect(ENGINE_API.memory.handoffSave).toBe("/v1/memory/handoff");
  });

  it("is not saved when memory keeps a newer one, or gives back another", async () => {
    engine.answers.push({ ok: true, kept: false });
    await expect(saveMemoryHandoff({ cwd: "/srv/app", text, since })).resolves.toBe(false);
    expect(engine.calls).toHaveLength(1);
    engine.answers.push({ ok: true, kept: true }, { handoff: { at: 1, text } });
    await expect(saveMemoryHandoff({ cwd: "/srv/app", text, since })).resolves.toBe(false);
  });
});

describe("the handoff and clear before a cache expires", () => {
  const cwd = "D:\\Projects\\watchman";
  const reply = `[handoff project=watchman]\n${body}`;
  const run = (over: Partial<Parameters<typeof clearAtExpiry>[0]> = {}) => {
    const steps: string[] = [];
    const input = {
      cwd,
      providerSessionId: "agent-1",
      ask: vi.fn(async (prompt: string) => {
        steps.push("ask");
        expect(prompt).toBe(memoryHandoffPrompt(cwd));
        return reply;
      }),
      save: vi.fn(async (saved: { text: string; sessionId?: string; since: number }) => {
        steps.push("save");
        expect(saved).toMatchObject({ text: reply, sessionId: "agent-1", since: 42 });
        return true;
      }),
      forget: vi.fn(async () => {
        steps.push("forget");
      }),
      current: () => true,
      now: () => 42,
      ...over,
    };
    return { steps, input, outcome: clearAtExpiry(input) };
  };

  it("forgets the conversation only after memory holds its handoff", async () => {
    const { steps, outcome } = run();
    expect({ outcome: await outcome, steps }).toEqual({ outcome: "cleared", steps: ["ask", "save", "forget"] });
  });

  it("compacts instead, forgetting nothing, when the handoff did not land", async () => {
    for (const over of [
      { save: vi.fn(async () => false) },
      { save: vi.fn(async () => Promise.reject(new Error("memory engine answered 500"))) },
      { ask: vi.fn(async () => "Sure, here is a summary without the marker.") },
      { ask: vi.fn(async () => Promise.reject(new Error("agent gone"))) },
    ]) {
      const { input, outcome } = run(over);
      await expect(outcome).resolves.toBe("compact");
      expect(input.forget).not.toHaveBeenCalled();
    }
  });

  it("does nothing more when the owner acted on the session meanwhile", async () => {
    let live = true;
    const { input, outcome } = run({
      current: () => live,
      ask: vi.fn(async () => {
        live = false;
        return reply;
      }),
    });
    await expect(outcome).resolves.toBe("stale");
    expect(input.save).not.toHaveBeenCalled();
    expect(input.forget).not.toHaveBeenCalled();
  });
});
