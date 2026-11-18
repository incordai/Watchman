// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

import { sessionTopicId } from "../../memory/model/topicMemory";
import { recallChatMemory } from "./chatMemory";
import { chatTopicMemory } from "./chatTopics";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const SEARCHED = "t-5d8f946fc905b378f5929b7b";

beforeEach(() => fetchMock.mockReset());

describe("a chat's memory, by topic", () => {
  it("names this chat's topic and groups what other chats hold under theirs", async () => {
    const found = await chatTopicMemory(
      [
        { convId: "wchat-now", role: "user", content: "this chat's own turn" },
        { convId: "wchat-tea", role: "user", content: "I  like\ngreen tea", score: 0.9 },
        { convId: "wchat-tea", role: "assistant", content: "Noted: green tea", score: 0.8 },
        { convId: "wchat-x", role: "user", content: "filed by search", score: 0.7, topicIds: [SEARCHED] },
      ].map((hit) => ({ score: 1, ...hit })),
      "wchat-now",
    );
    expect(found.topic).toBe(await sessionTopicId("wchat-now"));
    const tea = await sessionTopicId("wchat-tea");
    expect(found.lines).toEqual([
      `- Topic ${tea}:`,
      "  - (user) I like green tea",
      "  - (assistant) Noted: green tea",
      `- Topic ${SEARCHED}:`,
      "  - (user) filed by search",
    ]);
    // The user's own chat has no topic read: nothing was asked of the engine.
    expect(fetchMock).not.toHaveBeenCalled();
    // The owner, 2026-10-29: Incord Mini is handed the same turns as plain
    // lines; the topic headings made it answer an older question instead.
    expect(found.notes).toEqual(["I like green tea", "Noted: green tea", "filed by search"]);
  });

  it("names an agent's or company's topics by their label, and by id when it can't be read", async () => {
    const labelled = await sessionTopicId("wagent-a1-plan");
    fetchMock.mockImplementation(async (url: string) => {
      const path = String(url);
      if (path.includes(`/v1/memory/topics/${labelled}?project=agent-proj`))
        return json({ project: "agent-proj", topic: { topic: { id: labelled, label: "Session: Launch plan" }, stores: {} } });
      return json({ error: "no such topic" }, 404);
    });
    const found = await chatTopicMemory(
      [
        { convId: "wagent-a1-plan", role: "assistant", content: "launch on Friday", score: 1, space: "agent-proj" },
        { convId: "wagent-a1-old", role: "user", content: "older idea", score: 0.5, space: "agent-proj" },
      ],
      "wagent-a1-now",
    );
    expect(found.lines[0]).toBe(`- Topic ${labelled} (Session: Launch plan):`);
    expect(found.lines[2]).toBe(`- Topic ${await sessionTopicId("wagent-a1-old")}:`);
  });

  it("keeps within its budget", async () => {
    const hits = Array.from({ length: 6 }, (_, i) => ({ convId: `wchat-${i}`, role: "user", content: "x".repeat(600), score: 1 }));
    const found = await chatTopicMemory(hits, "wchat-now", 1_500);
    expect(found.lines.filter((line) => line.startsWith("  - "))).toHaveLength(2);
  });
});

describe("recall keeps what the engine filed a hit under", () => {
  it("takes the topic ids of a search hit, and the space it was found in", async () => {
    fetchMock.mockImplementation(async () =>
      json({ matches: [{ conv_id: "wagent-a1-plan", role: "user", content: "hello", score: 1, topic_ids: [SEARCHED, "not-a-topic"] }] }),
    );
    const [hit] = await recallChatMemory("hello", undefined, { space: "agent-proj" });
    expect(hit.topicIds).toEqual([SEARCHED]);
    expect(hit.space).toBe("agent-proj");
  });
});
