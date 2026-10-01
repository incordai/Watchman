import { afterEach, describe, expect, it, vi } from "vitest";
import {
  findingLesson,
  recallKnown,
  RESEARCH_ID_PREFIX,
  saveFinding,
  topicContext,
  type FindingAuthor,
} from "./researchMemory";

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => fetchMock.mockReset());

const author: FindingAuthor = { agentId: "watchman/research/2", sessionId: "s-9", taskId: "run-1/2" };

describe("findingLesson", () => {
  const finding = { task: "hotels in Kyoto", text: "Ryokan X, ~$120/night (https://example.com)" };

  it("is a finding in the project, signed by the research worker that found it", () => {
    const lesson = findingLesson(finding, "Plan a trip", "D:/proj", author);
    expect(lesson).toMatchObject({
      kind: "finding",
      agent_id: "watchman/research/2",
      session_id: "s-9",
      task_id: "run-1/2",
      cwd: "D:/proj",
    });
    expect(lesson.record.issue).toContain("Ryokan X");
    expect(lesson.record.issue).toContain("hotels in Kyoto");
  });

  it("keeps each author field within what the engine takes", () => {
    const long = { agentId: "a".repeat(300), sessionId: "s".repeat(300), taskId: "t".repeat(300) };
    const lesson = findingLesson(finding, "q", "D:/proj", long);
    expect([lesson.agent_id, lesson.session_id, lesson.task_id].every((v) => v.length === 128)).toBe(true);
  });
});

describe("saveFinding", () => {
  it("never saves a failed task", async () => {
    await saveFinding({ task: "a", text: "timed out", failed: true }, "q", { kind: "chat" }, author);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("writes a coding turn's finding with lesson_write and surfaces the engine's own error", async () => {
    fetchMock.mockResolvedValueOnce(json({ error: "lesson_write requires `record`" }, 400));
    await expect(
      saveFinding({ task: "a", text: "facts" }, "q", { kind: "project", cwd: "D:/proj" }, author),
    ).rejects.toThrow("lesson_write requires `record`");
    expect(String(fetchMock.mock.calls[0]![0])).toMatch(/\/v1\/memory\/lesson_write$/);
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toMatchObject({ agent_id: "watchman/research/2", cwd: "D:/proj" });
  });

  it("puts a chat's finding in the user's chat memory, in a research conversation of its own", async () => {
    fetchMock.mockImplementation(async () => json({ stored: 1 }));
    await saveFinding({ task: "a", text: "facts" }, "q", { kind: "chat" }, author);
    expect(String(fetchMock.mock.calls[0]![0])).toMatch(/\/v1\/memory\/messages\/batch$/);
    const body = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(body).toMatchObject({ conv_id: `${RESEARCH_ID_PREFIX}run-1/2`, user_chat: true });
    expect(body).not.toHaveProperty("space");
    expect(body.messages[0].content).toContain("found by watchman/research/2");
  });
});

describe("recallKnown", () => {
  it("searches the user's own chat for a chat", async () => {
    fetchMock.mockResolvedValueOnce(json({ hits: [{ conv_id: "wchat-1", text: "  known   fact ", score: 1 }, { text: "" }] }));
    expect(await recallKnown("why x", { kind: "chat" })).toEqual(["- known fact"]);
    const url = String(fetchMock.mock.calls[0]![0]);
    expect(url).toMatch(/\/v1\/memory\/user_chat\/search\?q=why%20x&limit=6$/);
  });

  it("scopes a coding turn's search to the project its folder lies in", async () => {
    fetchMock.mockResolvedValueOnce(json({ matches: [{ content: "  known   fact " }, { content: "" }] }));
    expect(await recallKnown("q", { kind: "project", cwd: "D:/proj" })).toEqual(["- known fact"]);
    const body = JSON.parse(fetchMock.mock.calls[0]![1].body);
    // The engine's search reads `folder`, never `cwd`: a `cwd` would search every project.
    expect(body).toMatchObject({ folder: "D:/proj" });
    expect(body).not.toHaveProperty("cwd");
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
