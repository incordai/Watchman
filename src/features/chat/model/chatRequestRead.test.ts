// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// The request reader on the Chat page (chatRequestRead.ts): the owner, 2026-11-19, "the prompt reader needs to work
// in chat too", read in the chat's own folder, never a made-up project name.
import { afterEach, describe, expect, it, vi } from "vitest";

const engineJson = vi.fn();
vi.mock("../../memory/model/memoryEngine", () => ({ engineJson: (...args: unknown[]) => engineJson(...args) }));

const { chatRequestBlock, renderRequestRead, skippedWhy } = await import("./chatRequestRead");

afterEach(() => engineJson.mockReset());

// The chat logs why a message went without its reading (the Mac, 2026-11-20: every read was missed, silently).
describe("skippedWhy", () => {
  it("names the engine's reason, or says there was no reading", () => {
    expect(skippedWhy({ skipped: "slow" })).toBe("slow");
    expect(skippedWhy({ skipped: "" })).toBe("no reading");
    expect(skippedWhy(null)).toBe("no reading");
    expect(skippedWhy("text")).toBe("no reading");
  });
});

describe("the Chat page's request reader", () => {
  it("renders the engine's reading as the prompt hook does", () => {
    const block = renderRequestRead({ topic: "voice cpu", request: "Why does voice use so much CPU?", related: [{ id: "t-1", label: "voice" }] });
    expect(block).toContain("Topic: voice cpu");
    expect(block).toContain("Request: Why does voice use so much CPU?");
    expect(block).toContain("`t-1` voice");
    expect(renderRequestRead({ skipped: "short" })).toBe("");
  });

  // Where the chat saves (chatMemory.ts): the user chat in the engine's fixed home `personal`, a group in its space.
  it("asks where the chat saves, and adds nothing when skipped, down, or unsaved", async () => {
    engineJson.mockResolvedValueOnce({ topic: "plans", request: "Plan the trip." });
    expect(await chatRequestBlock("plan the trip", { userChat: true })).toContain("Topic: plans");
    expect(engineJson.mock.calls[0]![1]).toMatchObject({ json: { project: "personal", prompt: "plan the trip" } });
    engineJson.mockResolvedValueOnce({ skipped: "short" });
    expect(await chatRequestBlock("plan it", { space: "chat-ab12cd" })).toBe("");
    expect(engineJson.mock.calls[1]![1]).toMatchObject({ json: { project: "chat-ab12cd" } });
    engineJson.mockRejectedValueOnce(new Error("engine down"));
    expect(await chatRequestBlock("plan the trip", { userChat: true })).toBe("");
    expect(await chatRequestBlock("plan the trip", null)).toBe("");
  });
});
