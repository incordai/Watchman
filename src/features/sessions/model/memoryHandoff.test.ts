// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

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
  FRESH_THREAD_HANDOFF_HEADING,
  freshThreadHandoff,
  MEMORY_HANDOFF_MIN_CHARS,
  memoryHandoffLanded,
  memoryHandoffMarker,
  memoryHandoffPrompt,
  memoryHandoffText,
  memorySpace,
  saveMemoryHandoff,
  writeMemoryHandoff,
} from "./memoryHandoff";
import { SESSION_PACKET_TOKENS } from "./sessionPacket";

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
    for (const section of ["WHERE THE WORK STANDS", "DONE AND VERIFIED", "NOT VERIFIED", "STILL OPEN", "FILES TOUCHED", "TOPICS"]) {
      expect(prompt).toContain(section);
    }
    // Each part names its topic, so the engine files the handoff there and never guesses (the owner, 2026-11-19).
    expect(prompt).toContain("`Topic: <the subject, in a few words>`");
    expect(prompt).toContain("do not call tools");
  });

  it("says why it is asked now, the same handoff for every occasion", () => {
    expect(memoryHandoffPrompt("D:\\Projects\\watchman", "switch")).toContain("another agent");
    expect(memoryHandoffPrompt("D:\\Projects\\watchman", "compact")).toContain("compacted");
    for (const occasion of ["clear", "switch", "session", "compact"] as const) {
      expect(memoryHandoffPrompt("D:\\Projects\\watchman", occasion)).toContain("\n[handoff project=watchman]\n");
    }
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

  it("says why a handoff did not land, for every caller to show (switch, new session, compact)", async () => {
    const ask = async () => reply;
    await expect(writeMemoryHandoff({ cwd, ask, save: async () => true })).resolves.toEqual({ saved: true });
    await expect(writeMemoryHandoff({ cwd, ask: async () => "no marker", save: async () => true })).resolves.toEqual({
      saved: false,
      reason: expect.stringContaining("[handoff project=watchman]"),
    });
    await expect(
      writeMemoryHandoff({ cwd, ask, save: async () => Promise.reject(new Error("memory engine answered 500")) }),
    ).resolves.toEqual({ saved: false, reason: "memory engine answered 500" });
    const save = vi.fn(async () => true);
    await expect(writeMemoryHandoff({ cwd, ask, save, current: () => false })).resolves.toMatchObject({ saved: false });
    expect(save).not.toHaveBeenCalled();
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

describe("a fresh thread gets THE SESSION'S packet from memory (the owner, 2026-10-25: engine packet only)", () => {
  const cwd = "D:\\Projects\\watchman";
  const packet = "## Session record\nOPEN: wire the sidebar mark\n\nHANDOFF (written just now):\n[handoff project=watchman] the route is in";

  it("reads the session's own packet by its engine session, and carries only the owner's unanswered messages", async () => {
    engine.answers.push({ packet, session_id: "claude-1", project: "watchman-4chw2e", record: true, handoff: true });
    const handed = await freshThreadHandoff({ cwd, sessionId: "claude-1", from: "Claude Code", earlier: ["and the footer too"] });
    expect(engine.calls.map((call) => call.path)).toEqual([
      ENGINE_API.memory.sessionPacket({ sessionId: "claude-1", cwd }, SESSION_PACKET_TOKENS),
    ]);
    expect(handed.problem).toBeUndefined();
    expect(handed.text.startsWith(FRESH_THREAD_HANDOFF_HEADING)).toBe(true);
    expect(handed.text).toContain(packet);
    expect(handed.text).toContain("engine session claude-1");
    expect(handed.text).toContain("from Claude Code");
    // The owner's own message after the switch, quoted as it was sent: the only message it carries.
    expect(handed.text).toContain("and the footer too");
    expect(handed.text).not.toContain("project's newest");
  });

  it("reads the folder's packet when the session has no engine session, and says it is the project's", async () => {
    engine.answers.push({ packet, session_id: null, project: "watchman-4chw2e", record: true, handoff: true });
    const handed = await freshThreadHandoff({ cwd, note: "The previous working copy was deleted." });
    expect(engine.calls.map((call) => call.path)).toEqual([ENGINE_API.memory.sessionPacket({ cwd }, SESSION_PACKET_TOKENS)]);
    expect(handed.text).toContain("project's newest");
    expect(handed.text).toContain("The previous working copy was deleted.");
  });

  it("says plainly when memory could not be read, and holds no other text in its place", async () => {
    const unread = await freshThreadHandoff({
      cwd,
      sessionId: "claude-1",
      earlier: ["only this"],
      read: async () => Promise.reject(new Error("the memory engine didn't answer within 15 s")),
    });
    expect(unread.problem).toBe("the memory engine didn't answer within 15 s");
    expect(unread.text).toContain("could not be read");
    expect(unread.text).not.toContain("holds nothing");
    // The facts and the owner's own message, nothing else.
    expect(unread.text.split("\n\n")).toEqual([FRESH_THREAD_HANDOFF_HEADING, expect.stringContaining("could not be read"), expect.stringContaining("only this")]);
  });
});
