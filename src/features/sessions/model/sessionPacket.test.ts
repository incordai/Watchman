// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";

const engine = vi.hoisted(() => ({ calls: [] as string[], answers: [] as unknown[] }));
vi.mock("../../memory/model/memoryEngine", async (actual) => ({
  ...(await actual<typeof import("../../memory/model/memoryEngine")>()),
  engineJson: vi.fn(async (path: string) => {
    engine.calls.push(path);
    const next = engine.answers.shift();
    if (next instanceof Error) throw next;
    return next;
  }),
}));

import { ENGINE_API } from "../../../config/engineApi";
import {
  packetSessionId,
  parseSessionPacket,
  readSessionMemory,
  readSessionPacket,
  SESSION_PACKET_TOKENS,
  sessionPacketSection,
} from "./sessionPacket";

afterEach(() => {
  engine.calls = [];
  engine.answers = [];
});

const cwd = "D:\\Projects\\watchman";

describe("whose memory a session's packet is", () => {
  it("is the agent session it runs, else the newest its link names, never Watchman's own conversation", () => {
    expect(packetSessionId({ providerSessionId: "claude-2", memoryLink: { sessions: ["claude-1"] } })).toBe("claude-2");
    expect(packetSessionId({ memoryLink: { sessions: ["claude-1", "codex-1", "wsession-abc"] } })).toBe("codex-1");
    expect(packetSessionId({ memoryLink: { sessions: ["wsession-abc"] } })).toBeUndefined();
    expect(packetSessionId({})).toBeUndefined();
  });
});

describe("the packet as the engine sends it (GET /v1/memory/session/packet)", () => {
  it("reads the engine's answer, and an empty packet is none", () => {
    expect(
      parseSessionPacket({ packet: " ## Session record\n- open ", session_id: "claude-1", project: "watchman-4chw2e", record: true, handoff: false }),
    ).toEqual({ text: "## Session record\n- open", project: "watchman-4chw2e", sessionId: "claude-1", record: true, handoff: false });
    expect(parseSessionPacket({ packet: "x", session_id: null, project: "p" })).toEqual({ text: "x", project: "p", record: false, handoff: false });
    expect(parseSessionPacket({ packet: "  " })).toBeNull();
  });

  it("asks by the session, and takes the folder's only when memory holds nothing of that session's", async () => {
    engine.answers.push({ packet: "own", session_id: "claude-1", project: "p", record: true, handoff: false });
    await expect(readSessionPacket({ cwd, sessionId: "claude-1" })).resolves.toMatchObject({ text: "own", sessionId: "claude-1" });
    expect(engine.calls).toEqual([ENGINE_API.memory.sessionPacket({ sessionId: "claude-1", cwd }, SESSION_PACKET_TOKENS)]);

    engine.calls = [];
    engine.answers.push(
      { packet: "## Session record — nothing recorded for session `codex-1` yet", session_id: "codex-1", project: "p", record: false, handoff: false },
      { packet: "the project's newest", session_id: null, project: "p", record: true, handoff: true },
    );
    await expect(readSessionPacket({ cwd, sessionId: "codex-1" })).resolves.toMatchObject({ text: "the project's newest" });
    expect(engine.calls[1]).toBe(ENGINE_API.memory.sessionPacket({ cwd }, SESSION_PACKET_TOKENS));
  });

  it("names the route with the session, the folder and the budget", () => {
    expect(ENGINE_API.memory.sessionPacket({ sessionId: "a b", cwd: "C:\\x" }, 900)).toBe(
      "/v1/memory/session/packet?session_id=a%20b&cwd=C%3A%5Cx&budget_tokens=900",
    );
    expect(ENGINE_API.memory.sessionPacket({ cwd: "/srv" }, 900)).toBe("/v1/memory/session/packet?cwd=%2Fsrv&budget_tokens=900");
  });
});

describe("a packet that cannot be read says so (never the chat window's text in its place)", () => {
  it("reports the failure and the section says memory could not be read", async () => {
    engine.answers.push(new Error("memory engine answered 500"));
    const memory = await readSessionMemory({ cwd, sessionId: "claude-1" });
    expect(memory).toEqual({ packet: null, problem: "memory engine answered 500" });
    expect(sessionPacketSection(memory)).toContain("could not be read");
    expect(sessionPacketSection({ packet: null })).toContain("holds nothing for this session yet");
  });
});
