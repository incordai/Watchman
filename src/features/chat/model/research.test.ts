import { beforeEach, describe, expect, it, vi } from "vitest";

const run = vi.fn();
vi.mock("../../../integrations/harness/core/registry", () => ({
  runHarnessTextPrompt: (input: unknown) => run(input),
}));

const catalog: Record<string, unknown[]> = {};
vi.mock("../../sessions/model/models", () => ({
  modelsFor: (harness: string) => catalog[harness] ?? [],
  nativeModelId: (id: string) => id.replace(/^[a-z]+:/, ""),
  modelEffortSetting: (model: { settings?: { id: string; kind: string }[] }) =>
    model.settings?.find((s) => s.id === "effort" && s.kind === "select"),
}));

const recallKnown = vi.fn();
const topicContext = vi.fn();
const saveFinding = vi.fn();
vi.mock("./researchMemory", () => ({
  recallKnown: (...args: unknown[]) => recallKnown(...args),
  topicContext: (...args: unknown[]) => topicContext(...args),
  saveFinding: (...args: unknown[]) => saveFinding(...args),
}));
vi.mock("./chatWorkspace", () => ({ chatWorkspaceDir: async () => "C:/data/chat-workspace" }));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { findingsBlock, parsePlan, parseTasks, research, workerModel, MAX_RESEARCH_TASKS } from "./research";
import { DEFAULT_RESEARCH_SETTINGS } from "./research/researchSettings";

const NONE = { web: false, reddit: false, hackernews: false, youtube: false, polymarket: false, github: false };

const effort = (values: string[]) => ({
  id: "effort",
  label: "Effort",
  kind: "select",
  value: values[0],
  options: values.map((value) => ({ value, label: value })),
});

beforeEach(() => {
  run.mockReset();
  recallKnown.mockReset().mockResolvedValue([]);
  topicContext.mockReset().mockResolvedValue([]);
  saveFinding.mockReset().mockResolvedValue(undefined);
  catalog.claude = [
    { id: "claude:opus-5", name: "Claude Opus 5", harness: "claude" },
    { id: "claude:haiku-4.5", name: "Claude Haiku 4.5", harness: "claude", settings: [effort(["high", "low"])] },
  ];
  catalog.antigravity = [
    { id: "antigravity:gemini-3.8-flash", name: "Gemini 3.8 Flash", harness: "antigravity", settings: [effort(["high", "medium", "low"])] },
  ];
  catalog.codex = [{ id: "codex:gpt-5.5", name: "GPT-5.5", harness: "codex" }];
});

describe("workerModel", () => {
  it("picks the provider's small model at its lowest effort", () => {
    expect(workerModel("claude", "claude:opus-5")).toEqual({
      model: "claude:haiku-4.5",
      name: "Claude Haiku 4.5",
      modelSettings: { effort: "low" },
      small: true,
    });
    expect(workerModel("antigravity", "antigravity:gemini-3.8-flash").modelSettings).toEqual({ effort: "low" });
  });

  it("uses the picked model, and says so, when the provider lists no small one", () => {
    expect(workerModel("codex", "codex:gpt-5.5")).toMatchObject({ model: "codex:gpt-5.5", small: false });
  });
});

describe("parseTasks", () => {
  it("reads the plan, trims and de-duplicates it, and keeps at most the cap", () => {
    const tasks = Array.from({ length: 6 }, (_, i) => `task ${i}`);
    expect(parseTasks(`Here: {"tasks": ${JSON.stringify(["  a  ", "A", "b", ...tasks])}}`)).toHaveLength(MAX_RESEARCH_TASKS);
    expect(parseTasks('{"tasks": ["  flights  ", "Flights", "hotels", 3]}')).toEqual(["flights", "hotels"]);
  });

  it("tells an empty plan (nothing to look up) from an unreadable one", () => {
    expect(parseTasks('{"tasks": []}')).toEqual([]);
    expect(parseTasks("no json here")).toBeNull();
    expect(parseTasks('{"tasks": "flights"}')).toBeNull();
  });

  it("reads the planner's topic for the last-30-days stage; a plan without one still reads", () => {
    expect(parsePlan('{"tasks": ["a"], "topic": "  Tauri   2 review "}')).toEqual({ tasks: ["a"], topic: "Tauri 2 review" });
    expect(parsePlan('{"tasks": ["a"]}')).toEqual({ tasks: ["a"], topic: null });
    expect(parsePlan('{"tasks": ["a"], "topic": 7}')).toEqual({ tasks: ["a"], topic: null });
  });
});

describe("research", () => {
  const base = {
    harness: "claude" as const,
    pickedModel: "claude:opus-5",
    question: "Plan a 3-day trip to Kyoto",
    context: "",
    cwd: "C:/data/chat-workspace",
    memory: { kind: "chat" as const, scope: { userChat: true as const } },
    sessionId: "wchat-1",
    timeoutMs: 1000,
    onMemoryError: () => {},
  };

  it("hands the planner what memory already knows, and saves every finding as it arrives", async () => {
    recallKnown.mockResolvedValue(["- Kyoto trip budget is mid-range (saved earlier)"]);
    run
      .mockResolvedValueOnce('{"tasks": ["hotels", "sights"]}')
      .mockResolvedValueOnce("hotel facts")
      .mockRejectedValueOnce(new Error("timed out"));
    const out = await research({ ...base, signal: new AbortController().signal, onProgress: () => {} });

    expect(run.mock.calls[0]![0].prompt).toContain("Already known from memory");
    expect(run.mock.calls[0]![0].prompt).toContain("Kyoto trip budget is mid-range");
    expect(out.known).toEqual(["- Kyoto trip budget is mid-range (saved earlier)"]);
    // Only the task that came back is saved, under the chat's memory, signed
    // by the worker that found it: the first of this run, in this chat.
    expect(saveFinding).toHaveBeenCalledTimes(1);
    expect(saveFinding).toHaveBeenCalledWith(
      { task: "hotels", text: "hotel facts" },
      base.question,
      { kind: "chat", scope: { userChat: true } },
      expect.objectContaining({ agentId: "watchman/research/1", sessionId: "wchat-1" }),
    );
    const author = saveFinding.mock.calls[0]![3] as { taskId: string };
    expect(author.taskId).toMatch(/^[0-9a-f-]{36}\/1$/);
    // A chat has no project, so no topics are read.
    expect(topicContext).not.toHaveBeenCalled();
  });

  it("reads the project's topics for a coding turn", async () => {
    topicContext.mockResolvedValue(["Topic t_042: {...}"]);
    run.mockResolvedValueOnce('{"tasks": []}');
    const out = await research({
      ...base,
      memory: { kind: "project", cwd: "D:/proj" },
      signal: new AbortController().signal,
      onProgress: () => {},
    });
    expect(topicContext).toHaveBeenCalledWith(base.question, "D:/proj", expect.anything());
    expect(out.known).toEqual(["Topic t_042: {...}"]);
  });

  it("says when memory can't be read or saved, and keeps researching", async () => {
    recallKnown.mockRejectedValue(new Error("engine down"));
    saveFinding.mockRejectedValue(new Error("remember requires 'kind' and 'text'"));
    run.mockResolvedValueOnce('{"tasks": ["a"]}').mockResolvedValueOnce("facts");
    const problems: string[] = [];
    const out = await research({
      ...base,
      signal: new AbortController().signal,
      onProgress: () => {},
      onMemoryError: (m) => problems.push(m),
    });
    expect(out.findings).toEqual([{ task: "a", text: "facts" }]);
    expect(problems).toEqual([
      "Couldn't read memory before researching: engine down",
      `Couldn't save a finding to memory ("a"): remember requires 'kind' and 'text'`,
    ]);
  });

  it("plans with the small model, researches each task with web tools, and reports progress", async () => {
    run.mockImplementation(async (input: { research?: boolean; prompt: string }) =>
      input.research ? `found for: ${input.prompt.match(/Research task: (.*)/)![1]}` : '{"tasks": ["hotels", "sights"]}',
    );
    const progress: unknown[] = [];
    const out = await research({ ...base, signal: new AbortController().signal, onProgress: (p) => progress.push(p) });

    expect(out.findings).toEqual([
      { task: "hotels", text: "found for: hotels" },
      { task: "sights", text: "found for: sights" },
    ]);
    for (const [input] of run.mock.calls) {
      expect(input).toMatchObject({ harness: "claude", model: "haiku-4.5", intent: "plan", cwd: base.cwd });
    }
    // The planner has no web tools; only the workers do.
    expect(run.mock.calls.map(([input]) => input.research)).toEqual([false, true, true]);
    // Memory is read before anything is planned.
    expect(progress[0]).toEqual({ stage: "remembering" });
    expect(progress[1]).toEqual({ stage: "planning", worker: "Claude Haiku 4.5" });
    expect(progress.at(-1)).toMatchObject({ stage: "researching", done: 2 });
  });

  it("hands each task to this machine's web reader instead of a web-tool model, when there is one", async () => {
    run.mockResolvedValueOnce('{"tasks": ["hotels", "sights"]}');
    const searched: string[] = [];
    const reader = {
      search: async (query: string) => {
        searched.push(query);
        return {
          engine: "DuckDuckGo",
          results: [{ title: `Guide to ${query}`, url: `https://${query}.example/`, snippet: "s" }],
        };
      },
      page: async () => `All about this topic, written out in a long enough paragraph of prose.`,
    };
    const progress: unknown[] = [];
    const out = await research({
      ...base,
      signal: new AbortController().signal,
      onProgress: (p) => progress.push(p),
      reader,
    });
    // The model only planned: no worker model read the web.
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0].research).toBe(false);
    expect(searched).toEqual(["hotels", "sights"]);
    expect(out.findings.map((f) => f.text.split("\n").find((line) => line.startsWith("Source:")))).toEqual([
      "Source: Guide to hotels (https://hotels.example/)",
      "Source: Guide to sights (https://sights.example/)",
    ]);
    expect(saveFinding).toHaveBeenCalledTimes(2);
    expect(progress.at(-1)).toMatchObject({ stage: "researching", worker: "the local web reader", done: 2 });
  });

  it("skips the workers when the plan says nothing needs looking up", async () => {
    run.mockResolvedValueOnce('{"tasks": []}');
    const out = await research({ ...base, signal: new AbortController().signal, onProgress: () => {} });
    expect(out.findings).toEqual([]);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("researches the question as asked when the plan is unreadable", async () => {
    run.mockResolvedValueOnce("sorry, no plan").mockResolvedValueOnce("facts");
    const out = await research({ ...base, signal: new AbortController().signal, onProgress: () => {} });
    expect(out.findings).toEqual([{ task: base.question, text: "facts" }]);
  });

  it("keeps the findings that came back and names the task that failed", async () => {
    run
      .mockResolvedValueOnce('{"tasks": ["a", "b"]}')
      .mockResolvedValueOnce("facts for a")
      .mockRejectedValueOnce(new Error("timed out"));
    const out = await research({ ...base, signal: new AbortController().signal, onProgress: () => {} });
    expect(out.findings).toEqual([
      { task: "a", text: "facts for a" },
      { task: "b", text: "timed out", failed: true },
    ]);
    expect(findingsBlock(out.findings)).toContain("could not be researched: timed out");
  });

  it("adds the last-30-days stage beside the planned tasks: its findings saved after theirs, by the planned topic", async () => {
    run.mockResolvedValueOnce('{"tasks": ["hotels"], "topic": "Tauri"}');
    const asked: string[] = [];
    const reader = {
      search: async () => ({ engine: "DuckDuckGo", results: [{ title: "Tauri", url: "https://tauri.app/", snippet: "s" }] }),
      page: async () => "Tauri builds small desktop apps with a web front end and a Rust core.",
    };
    const progress: { stage: string; tasks?: string[] }[] = [];
    const out = await research({
      ...base,
      signal: new AbortController().signal,
      onProgress: (p) => progress.push(p),
      reader,
      community: {
        settings: { ...DEFAULT_RESEARCH_SETTINGS, sources: { ...NONE, hackernews: true } },
        fetchRaw: async (url) => {
          asked.push(url);
          return readFileSync(join(__dirname, "research", "__fixtures__", "hackernews-search.json"), "utf8");
        },
        now: Date.parse("2026-11-02T18:00:00Z"),
      },
    });
    // The planner's topic is what the community sources were asked for.
    expect(new URL(asked[0]!).searchParams.get("query")).toBe("Tauri");
    expect(out.findings[0]!.task).toBe("hotels");
    const community = out.findings.slice(1);
    expect(community.at(-1)!.task).toBe("Last 30 days · what was searched");
    expect(community[0]!.text).toMatch(/\nSource: https:\/\/news\.ycombinator\.com\/item\?id=\d+ \(Hacker News, 2026-10-/);
    // Every finding saved, the stage's numbered after the planned tasks.
    expect(saveFinding).toHaveBeenCalledTimes(out.findings.length);
    const authors = saveFinding.mock.calls.map((call) => (call[3] as { agentId: string }).agentId).sort();
    expect(authors).toContain("watchman/research/1");
    expect(authors).toContain("watchman/research/2");
    expect(progress.at(-1)).toMatchObject({ stage: "researching", tasks: ["hotels", "Last 30 days on Hacker News"] });
  });

  it("names the last-30-days stage as not searched when this machine has no web reader", async () => {
    run.mockResolvedValueOnce('{"tasks": ["a"]}').mockResolvedValueOnce("facts");
    const out = await research({
      ...base,
      signal: new AbortController().signal,
      onProgress: () => {},
      community: { settings: DEFAULT_RESEARCH_SETTINGS },
    });
    expect(out.findings).toEqual([
      { task: "a", text: "facts" },
      {
        task: "Last 30 days on Web, Reddit, Hacker News, YouTube, Polymarket, GitHub",
        text: "Not searched: this needs this machine's web reader, which is not installed.",
        failed: true,
      },
    ]);
    expect(saveFinding).toHaveBeenCalledTimes(1);
  });

  it("plans and reads with the model Settings › Research names, when the provider lists it", async () => {
    run.mockResolvedValueOnce('{"tasks": []}');
    await research({
      ...base,
      signal: new AbortController().signal,
      onProgress: () => {},
      community: { settings: { ...DEFAULT_RESEARCH_SETTINGS, models: { claude: "claude:opus-5" } } },
    });
    expect(run.mock.calls[0]![0].model).toBe("opus-5");
    expect(workerModel("claude", "claude:opus-5", "claude:gone")).toMatchObject({ model: "claude:haiku-4.5" });
  });

  it("fails the reply when every task failed", async () => {
    run.mockResolvedValueOnce('{"tasks": ["a"]}').mockRejectedValueOnce(new Error("no web"));
    await expect(
      research({ ...base, signal: new AbortController().signal, onProgress: () => {} }),
    ).rejects.toThrow("Research failed: no web");
  });
});
