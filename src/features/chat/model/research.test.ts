// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const run = vi.fn();
vi.mock("../../../integrations/harness/core/registry", () => ({
  runHarnessTextPrompt: (input: unknown) => run(input),
  // Every agent here has a text runner but "none" (an agent with no one-shot text at all).
  canRunHarnessTextPrompt: (harness: string) => harness !== "none",
}));

// This machine's web reader (webReader.ts), for an agent with no web search of its own (Copilot).
const readerInstalled = vi.fn();
const machineSearch = vi.fn();
vi.mock("./webReader", async (importOriginal) => {
  const real = await importOriginal<typeof import("./webReader")>();
  return {
    ...real,
    webReaderAvailable: () => readerInstalled(),
    localWebReader: {
      search: (query: string) => machineSearch(query),
      page: async () => "Kyoto hotels near Gion cost about 20,000 yen a night in spring, according to the city guide.",
    },
  };
});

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
import { findingsBlock, parsePlan, parseTasks, research, researchDefaultLabel, workerModel, MAX_RESEARCH_TASKS } from "./research";
import { DEFAULT_RESEARCH_SETTINGS } from "./research/researchSettings";
import { readOnlyDefault } from "../../providers/model/subagentPrefs";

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
  readerInstalled.mockReset().mockResolvedValue(false);
  machineSearch.mockReset();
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
  // SPEC CHANGED (owner 2026-11-20: every model setting has model and effort, and every background job defaults to the
  // LOWEST effort): research ran at the research tier's effort (`read_only` in the settings file, high, the owner
  // 2026-11-07); with no effort picked in Settings it now runs at the lowest the model offers. The tier keeps its high
  // for the read-only sub-agents.
  it("picks the provider's small model at the LOWEST effort it offers", () => {
    const tier = readOnlyDefault("claude");
    expect(tier.effort).toBe("high");
    expect(workerModel("claude", "claude:opus-5")).toEqual({
      model: "claude:haiku-4.5",
      name: "Claude Haiku 4.5",
      modelSettings: { effort: "low" },
      small: true,
    });
  });

  // Fails if research on an API model moves to another company's small model (the owner, 2026-11-27: the API services
  // answer in Chat; research stays on the service picked).
  it("keeps research on the API service picked: its own small model, never another service's", () => {
    catalog.api = [
      { id: "api:big::big-5", name: "Big 5", harness: "api" },
      { id: "api:other::other-flash", name: "Other Flash", harness: "api" },
      { id: "api:big::big-5-flash", name: "Big 5 Flash", harness: "api" },
    ];
    expect(workerModel("api", "api:big::big-5")).toMatchObject({ model: "api:big::big-5-flash", small: true });
    catalog.api = catalog.api.filter((m) => (m as { id: string }).id !== "api:big::big-5-flash");
    expect(workerModel("api", "api:big::big-5")).toMatchObject({ model: "api:big::big-5", small: false });
  });

  it("runs Local at low (no thinking) unless Settings picks one", () => {
    catalog.local = [{ id: "local:incord-mini", name: "Incord Mini", harness: "local" }];
    expect(workerModel("local", "local:incord-mini")).toMatchObject({ modelSettings: { effort: "low" } });
    expect(workerModel("local", "local:incord-mini", null, "high")).toMatchObject({ modelSettings: { effort: "high" } });
  });

  // SPEC CHANGED (the owner, 2026-11-23: research on Gemini 3.8 Flash): agy research runs on the settings file's research tier
  // (`subagent_defaults.read_only.antigravity`, the newest Flash) at the lowest effort. Only agy's own built-in helpers stay on
  // the session's model; research workers are Watchman's runs, started with a model. With no Flash listed, the session's own
  // model, as before; a model named in Settings › Research still wins.
  it("runs agy research on the newest Gemini Flash from the settings file, else the session's own model", () => {
    catalog.antigravity.push({ id: "antigravity:gemini-4-neon", nativeId: "gemini-4-neon", name: "Gemini 4 Neon", harness: "antigravity" });
    expect(workerModel("antigravity", "antigravity:gemini-4-neon")).toEqual({
      model: "antigravity:gemini-4-neon",
      name: "Gemini 4 Neon",
      modelSettings: {},
      small: false,
    });
    catalog.antigravity.push({
      id: "antigravity:gemini-3.8-flash-listed",
      nativeId: "gemini-3.8-flash",
      name: "Gemini 3.8 Flash",
      harness: "antigravity",
      settings: [effort(["high", "medium", "low"])],
    });
    expect(workerModel("antigravity", "antigravity:gemini-4-neon")).toMatchObject({
      model: "antigravity:gemini-3.8-flash-listed",
      modelSettings: { effort: "low" },
      small: true,
    });
    expect(workerModel("antigravity", "antigravity:gemini-4-neon", "antigravity:gemini-4-neon")).toMatchObject({
      model: "antigravity:gemini-4-neon",
    });
  });

  // Spec change, owner 2026-11-10: the research tier is the NEWEST of its family (Claude's `haiku`
  // alias, Codex's `newest:luna`, memory-engine.json `subagent_defaults.read_only`), no longer a fixed
  // id, so a Codex tier model exists only once Codex's list holds a Luna. These two tests read the
  // tier from the file and list a Luna for Codex first.
  it("names in Settings the default each provider really runs on", () => {
    const claude = readOnlyDefault("claude");
    // SPEC CHANGED (owner 2026-11-20): the default effort named is the lowest the model offers, no longer the tier's high.
    expect(researchDefaultLabel("claude")).toBe(claude.model);
    catalog.claude.push({ id: `claude:${claude.model}`, nativeId: claude.model, name: "Claude Research Tier", harness: "claude", settings: [effort(["high", "low"])] });
    expect(researchDefaultLabel("claude")).toBe("Claude Research Tier, low");
    // Codex's list holds no Luna yet: the tier has no model to name.
    expect(researchDefaultLabel("codex")).toBe("the provider's small, fast model");
    catalog.codex.push({ id: "codex:gpt-6-luna", nativeId: "gpt-6-luna", name: "GPT-6 Luna", harness: "codex", settings: [effort(["high", "medium", "low"])] });
    expect(readOnlyDefault("codex").model).toBe("gpt-6-luna");
    expect(researchDefaultLabel("codex")).toBe("GPT-6 Luna, low");
    // agy's tier is the newest Flash (the owner, 2026-11-23); with none listed by its native id, the session's own model.
    expect(researchDefaultLabel("antigravity")).toBe("the session's own model");
    catalog.antigravity.push({ id: "antigravity:gemini-3.8-flash-n", nativeId: "gemini-3.8-flash", name: "Gemini 3.8 Flash", harness: "antigravity", settings: [effort(["high", "low"])] });
    expect(researchDefaultLabel("antigravity")).toBe("Gemini 3.8 Flash, low");
  });

  it("takes the settings file's research model over a name match when the provider lists it", () => {
    const claude = readOnlyDefault("claude").model;
    catalog.claude.push({ id: `claude:${claude}`, nativeId: claude, name: "Research tier", harness: "claude", settings: [effort(["low", "high"])] });
    catalog.codex.push({ id: "codex:gpt-6-luna", nativeId: "gpt-6-luna", name: "Codex research tier", harness: "codex", settings: [effort(["low", "medium", "high"])] });
    // SPEC CHANGED (owner 2026-11-20): the default effort is the lowest the model offers, not the tier's high.
    expect(workerModel("claude", "claude:opus-5")).toMatchObject({ model: `claude:${claude}`, modelSettings: { effort: "low" }, small: true });
    expect(workerModel("codex", "codex:gpt-5.5")).toMatchObject({ model: "codex:gpt-6-luna", modelSettings: { effort: "low" }, small: true });
  });

  // The owner, 2026-11-19: every model choice with its effort beside it; Settings › Research's effort wins when the
  // model offers it, and one it does not offer is never sent.
  it("runs at the effort picked in Settings, when the model offers it", () => {
    catalog.codex.push({ id: "codex:gpt-6-luna", nativeId: "gpt-6-luna", name: "Codex research tier", harness: "codex", settings: [effort(["low", "medium", "high"])] });
    expect(workerModel("codex", "codex:gpt-5.5", null, "low")).toMatchObject({ modelSettings: { effort: "low" } });
    // One the model does not offer is never sent: the lowest it offers instead (SPEC CHANGED 2026-11-20, was the tier's high).
    expect(workerModel("codex", "codex:gpt-5.5", null, "max")).toMatchObject({ modelSettings: { effort: "low" } });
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
      .mockResolvedValueOnce('{"tasks": ["hotels", "sights"], "topic": "Kyoto trip"}')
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
      // The planner's subject: the topic the finding is filed under (the owner, 2026-11-19).
      "Kyoto trip",
    );
    const author = saveFinding.mock.calls[0]![3] as { taskId: string };
    expect(author.taskId).toMatch(/^[0-9a-f-]{36}\/1$/);
    // A chat has no project, so no topics are read.
    expect(topicContext).not.toHaveBeenCalled();
  });

  // The owner, 2026-11-20: "research should work with every agent". Copilot has no web search of its own (only
  // web_fetch), so it plans and this machine's web reader searches and reads each task: no model answers from memory.
  it("researches on an agent with no web search through this machine's reader, its model only planning", async () => {
    catalog.copilot = [{ id: "copilot:mai-code-2-flash", name: "MAI Code 2 Flash", harness: "copilot" }];
    readerInstalled.mockResolvedValue(true);
    machineSearch.mockResolvedValue({
      engine: "DuckDuckGo",
      results: [{ title: "Kyoto hotels", url: "https://example.com/kyoto-hotels", snippet: "Kyoto hotels near Gion" }],
    });
    run.mockResolvedValueOnce('{"tasks": ["hotels"], "topic": "Kyoto trip"}');
    const out = await research({
      ...base,
      harness: "copilot",
      pickedModel: "copilot:mai-code-2-flash",
      signal: new AbortController().signal,
      onProgress: () => {},
    });
    // One model call, the plan; the task went to the reader.
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0]).toMatchObject({ harness: "copilot", research: false });
    expect(machineSearch).toHaveBeenCalledTimes(1);
    expect(out.usage.byReader).toBe(true);
  });

  it("says so when an agent with no web search has no reader on this machine, never answering from memory", async () => {
    catalog.copilot = [{ id: "copilot:mai-code-2-flash", name: "MAI Code 2 Flash", harness: "copilot" }];
    readerInstalled.mockResolvedValue(false);
    run.mockResolvedValueOnce('{"tasks": ["hotels"]}');
    await expect(
      research({ ...base, harness: "copilot", pickedModel: "copilot:mai-code-2-flash", signal: new AbortController().signal, onProgress: () => {} }),
    ).rejects.toThrow("has no web search of its own");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("lets an agent that searches the web itself research with its own workers", async () => {
    readerInstalled.mockResolvedValue(true);
    run.mockResolvedValueOnce('{"tasks": ["hotels"]}').mockResolvedValueOnce("hotel facts");
    const out = await research({ ...base, signal: new AbortController().signal, onProgress: () => {} });
    expect(run.mock.calls[1]![0]).toMatchObject({ research: true });
    expect(machineSearch).not.toHaveBeenCalled();
    expect(out.usage.byReader).toBe(false);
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
    // SPEC CHANGED: the community sources are read by the memory engine; its recorded rows for Hacker News.
    const recorded = JSON.parse(readFileSync(join(__dirname, "research", "__fixtures__", "engine-answers.json"), "utf8"));
    const out = await research({
      ...base,
      signal: new AbortController().signal,
      onProgress: (p) => progress.push(p),
      reader,
      community: {
        settings: { ...DEFAULT_RESEARCH_SETTINGS, sources: { ...NONE, hackernews: true } },
        engine: async (request) => {
          asked.push(request.query);
          return { source: request.source, query: request.query, rows: recorded[request.source], note: "" };
        },
        now: Date.parse("2026-11-02T18:00:00Z"),
      },
    });
    // The planner's topic is what the community sources were asked for.
    expect(asked[0]).toBe("Tauri");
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

  // SPEC CHANGED: the stage no longer needs this machine's web reader (the engine reads every source); it is named
  // as not searched when the engine could read none, and that is never saved as if the window had been searched.
  it("names the last-30-days stage as not searched when the engine could read no source", async () => {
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
        text: "Not searched: unit tests never reach the running engine",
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
