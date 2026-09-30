import { afterEach, describe, expect, it, vi } from "vitest";
import { findingMemory, recallKnown, saveFinding, topicContext } from "./researchMemory";

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => fetchMock.mockReset());

describe("findingMemory", () => {
  const finding = { task: "hotels in Kyoto", text: "Ryokan X, ~$120/night (https://example.com)" };

  it("files a coding turn's finding under its project, and a chat's as the user", () => {
    expect(findingMemory(finding, "Plan a trip", { kind: "project", cwd: "D:/proj" })).toMatchObject({
      kind: "fact",
      subject: "Research: hotels in Kyoto",
      cwd: "D:/proj",
    });
    expect(findingMemory(finding, "Plan a trip", { kind: "chat" })).not.toHaveProperty("cwd");
    expect(findingMemory(finding, "Plan a trip", { kind: "chat" }).text).toContain("Ryokan X");
  });
});

describe("saveFinding", () => {
  it("never saves a failed task", async () => {
    await saveFinding({ task: "a", text: "timed out", failed: true }, "q", { kind: "chat" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("posts to remember and surfaces the engine's own error", async () => {
    fetchMock.mockResolvedValueOnce(json({ error: "remember requires 'kind' and 'text'" }, 400));
    await expect(saveFinding({ task: "a", text: "facts" }, "q", { kind: "chat" })).rejects.toThrow(
      "remember requires 'kind' and 'text'",
    );
    expect(String(fetchMock.mock.calls[0]![0])).toMatch(/\/v1\/memory\/remember$/);
  });
});

describe("recallKnown", () => {
  it("searches the chat space for a chat and the project for a coding turn", async () => {
    // A Response body reads once: a fresh one per call.
    fetchMock.mockImplementation(async () => json({ matches: [{ content: "  known   fact " }, { content: "" }] }));
    expect(await recallKnown("q", { kind: "chat" })).toEqual(["- known fact"]);
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toMatchObject({ space: "chat", space_kind: "chat" });
    await recallKnown("q", { kind: "project", cwd: "D:/proj" });
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toMatchObject({ cwd: "D:/proj" });
  });
});

describe("topicContext", () => {
  it("is empty, not an error, on an engine without topic routes", async () => {
    fetchMock.mockResolvedValueOnce(new Response("", { status: 404 }));
    expect(await topicContext("q", "D:/proj")).toEqual([]);
  });

  it("reads the top topics' linked items in one call each", async () => {
    fetchMock
      .mockResolvedValueOnce(json({ topics: [{ topic_id: "t_042" }, { topic_id: "t_7" }, { topic_id: "t_9" }] }))
      .mockImplementation(async () => json({ topic: { name: "config loading", items: ["fix"] } }));
    const out = await topicContext("q", "D:/proj");
    expect(out).toHaveLength(2);
    expect(out[0]).toContain("Topic t_042");
    expect(String(fetchMock.mock.calls[1]![0])).toContain("/v1/memory/topics/t_042?cwd=");
  });
});
