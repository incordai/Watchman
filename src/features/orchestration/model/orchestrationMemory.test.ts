// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

import { milestoneParts, milestonePartsOf, nextMilestoneBlock, projectMemoryForPlan } from "./orchestrationMemory";
import { parseView } from "../../projects/model/roadmapFlow";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** The engine's answer to `POST /v1/orch/plan/context` (orch_api.rs post_plan_context). */
const context = {
  project: "proj-w",
  text: "## Last saved session (Incord's handoff)\nWHERE THE WORK STANDS: research shipped\n\n## Earlier orchestration runs\n- Port the dashboard: finished",
  problems: [] as string[],
  sources: { handoff: true, memory_hits: 0, topics: [], brief: false, findings: 0, prior_runs: 1 },
};

beforeEach(() => {
  fetchMock.mockReset().mockImplementation(async () => json(context));
});

describe("projectMemoryForPlan", () => {
  // The owner, 2026-11-27: memory only matters for a project that has been worked on; no folder, or a new project's
  // folder with no code yet, has none, so nothing is asked. Fails if plan mode asks the engine for either.
  it("asks nothing with no folder or for a new project's folder, and asks for an older project", async () => {
    const asked = () => (fetchMock.mock.calls as [string][]).filter(([url]) => /\/v1\/orch\/plan\/context$/.test(String(url))).length;
    const none = { text: "", problems: [], notInProject: false };
    expect(await projectMemoryForPlan("plan it", "", async () => ({ kind: "existing" }))).toEqual(none);
    expect(await projectMemoryForPlan("plan it", "~", async () => ({ kind: "existing" }))).toEqual(none);
    expect(await projectMemoryForPlan("plan it", "/work/fresh", async () => ({ kind: "new" }))).toEqual(none);
    expect(asked(), "no folder and a new project ask nothing").toBe(0);
    const old = await projectMemoryForPlan("plan it", "/work/old", async () => ({ kind: "existing" }));
    expect(old.text).toBe(context.text);
    expect(asked()).toBe(1);
  });

  it("asks the engine once for the planner's memory of this request and folder", async () => {
    const found = await projectMemoryForPlan("add memory to the orchestrator", "D:\\Projects\\watchman");
    // The project and the request's topics, for the planning session's link.
    expect(found).toEqual({ text: context.text, problems: [], notInProject: false, found: { project: "proj-w", topics: [] } });
    const calls = fetchMock.mock.calls as [string, RequestInit][];
    const memory = calls.filter(([url]) => /\/v1\/orch\/plan\/context$/.test(String(url)));
    expect(memory).toHaveLength(1);
    const [, init] = memory[0];
    expect(init.method).toBe("POST");
    // Exactly the engine's body: it refuses any other field.
    expect(JSON.parse(String(init.body))).toEqual({ cwd: "D:\\Projects\\watchman", request: "add memory to the orchestrator" });
  });

  it("passes on each part the engine could not read, with the rest of the block", async () => {
    fetchMock.mockImplementation(async () =>
      json({ ...context, problems: ["the auditor's findings: no answer within 5s"] }),
    );
    const found = await projectMemoryForPlan("x", "D:/Projects/watchman");
    expect(found.problems).toEqual(["the auditor's findings: no answer within 5s"]);
    expect(found.text).toContain("research shipped");
  });

  it("says once that a folder in no project has no memory", async () => {
    fetchMock.mockImplementation(async () =>
      json({ error: "not_in_project: D:\\Projects\\elsewhere — register it with `incord project add <folder>`" }, 404),
    );
    const found = await projectMemoryForPlan("x", "D:\\Projects\\elsewhere");
    expect(found).toEqual({ text: "", problems: [], notInProject: true });
  });

  it("names the failure when the engine can't give the memory, and plans without it", async () => {
    fetchMock.mockImplementation(async () => json({ error: "opening project proj-w: locked" }, 500));
    const found = await projectMemoryForPlan("x", "D:/Projects/watchman");
    expect(found.notInProject).toBe(false);
    expect(found.text).toBe("");
    expect(found.problems).toEqual(["memory: The memory engine answered 500: opening project proj-w: locked"]);
  });

  it("does not take any other 404 for a folder in no project", async () => {
    fetchMock.mockImplementation(async () => new Response("Not Found", { status: 404 }));
    const found = await projectMemoryForPlan("x", "D:/Projects/watchman");
    expect(found.notInProject).toBe(false);
    expect(found.problems).toEqual(["memory: The memory engine answered 404: Not Found"]);
  });
});

/** The engine's own milestone text (Inmem `roadmap_seed_tests.rs` BODY): a part with its test, one without. */
const BODY =
  "Build the poll server and its React client.\n\n**Parts:**\n- Server API: routes and the database, owns server/; test: a vote is counted once\n- React client: the screens, owns client/\n\nShared: schema.json\n";

/** The engine's roadmap view (`POST /v1/memory/project/roadmap` ask status), with m1 next. */
const roadmap = {
  registered: true,
  setup_done: true,
  milestones: [
    { id: "m0", title: "Setup", status: "committed", body: "" },
    { id: "m1", title: "Server and client", status: "in progress", body: BODY },
    { id: "m2", title: "Search", status: "pending", body: "Search the polls." },
  ],
  next: "m1",
  finished: false,
  stopped: false,
};
const routed = (view: unknown) =>
  fetchMock.mockImplementation(async (url: string) =>
    /\/v1\/memory\/project\/roadmap$/.test(String(url)) ? json(view) : json(context),
  );

// Orchestration read no roadmap (orchestration-check.md 3.3): "Orchestrate the next milestone" planned
// from prose alone. Both planners are now told the same, in the engine's words (Inmem `roadmap_seed.rs`
// `milestone_section`): the next milestone with each part, the files it owns and the test it must pass.
// Fails if the plan's memory lacks the milestone, a part or its test, or says it differently from the engine.
describe("the next milestone in the plan's memory", () => {
  it("adds the next milestone with each part and its test, in the engine's words", async () => {
    routed(roadmap);
    const found = await projectMemoryForPlan("Orchestrate the next milestone", "D:/Projects/app");
    expect(found.text.startsWith(context.text)).toBe(true);
    const block = found.text.slice(context.text.length + 2);
    expect(block.startsWith("## The roadmap's next milestone\nm1 (Server and client) [in progress]\nBuild the poll server")).toBe(true);
    expect(block).toContain("- Server API: routes and the database, owns server/; test: a vote is counted once\n  test: a vote is counted once");
    expect(block).toContain("- React client: the screens, owns client/\n  test: none named");
    expect(block).toContain(
      "Its parts, one task per part, each owning its files, after one task for what the parts share and before one task that runs the project's checks. Each task carries its part's test; where none is named, write one from docs/VERIFICATION.md:",
    );
    expect(block.endsWith("  test: none named")).toBe(true);
    expect(block).not.toContain("Search the polls");
    const asked = (fetchMock.mock.calls as [string, RequestInit][]).find(([url]) => /project\/roadmap$/.test(String(url)))!;
    expect(JSON.parse(String(asked[1].body))).toEqual({ cwd: "D:/Projects/app", ask: "status" });
  });

  // ONE SOURCE OF TRUTH (step A): an engine whose plan context reads the roadmap says so in a structured
  // field, `sources.milestone` (the next milestone's id, or null when none is open; Inmem
  // `api/orch_api.rs` plan_context). Then its text is the plan's whole say on the roadmap and Watchman
  // adds nothing, whatever the text's words; only an engine without the field gets Watchman's block.
  it("adds nothing when the engine reports the milestone itself, by its structured field", async () => {
    const engineSays = (milestone: string | null, text: string) =>
      fetchMock.mockImplementation(async (url: string) =>
        /project\/roadmap$/.test(String(url))
          ? json(roadmap)
          : json({ ...context, text, sources: { ...context.sources, first_commit_needed: false, milestone } }),
      );
    const withMilestone = `## The roadmap's next milestone\nm1 (Server and client) [in progress]\nworded otherwise\n\n${context.text}`;
    engineSays("m1", withMilestone);
    expect((await projectMemoryForPlan("x", "D:/Projects/app")).text).toBe(withMilestone);
    // The engine's milestone section reworded: still not repeated, the field decides.
    engineSays("m1", `## Next up\nm1 in other words\n\n${context.text}`);
    expect((await projectMemoryForPlan("x", "D:/Projects/app")).text).not.toContain("## The roadmap's next milestone");
    // The engine read the roadmap and found none open: none is added either.
    engineSays(null, context.text);
    expect((await projectMemoryForPlan("x", "D:/Projects/app")).text).toBe(context.text);
  });

  it("adds its own block only for an engine without the field", async () => {
    routed(roadmap);
    expect(context.sources).not.toHaveProperty("milestone");
    expect((await projectMemoryForPlan("x", "D:/Projects/app")).text).toContain("## The roadmap's next milestone");
  });

  it("says when the next milestone names no parts, in the engine's words", () => {
    const block = nextMilestoneBlock(parseView({ ...roadmap, next: "m2" }));
    expect(block).toBe(
      "## The roadmap's next milestone\nm2 (Search) [pending]\nSearch the polls.\n\nIt names no parts: plan its tasks from its text, each with the test it must pass (from docs/VERIFICATION.md).",
    );
  });

  it("adds nothing when no milestone is open: no roadmap, the setup not done, finished, or no answer", async () => {
    expect(nextMilestoneBlock(parseView({ ...roadmap, registered: false }))).toBe("");
    expect(nextMilestoneBlock(parseView({ ...roadmap, setup_done: false }))).toBe("");
    expect(nextMilestoneBlock(parseView({ ...roadmap, next: null, finished: true }))).toBe("");
    expect(nextMilestoneBlock(null)).toBe("");
    routed({ error: "no" });
    const found = await projectMemoryForPlan("x", "D:/Projects/app");
    expect(found.text).toBe(context.text);
  });

  it("reads parts as the engine does (milestone_split parts_of)", () => {
    expect(milestonePartsOf("Parts:\n- Server API: routes\n- Client - ui\nChecks: x\n- Not a part")).toEqual(["Server API", "Client"]);
    expect(milestonePartsOf("### Parts\n* `Store`\n* store: again")).toEqual(["Store"]);
    expect(milestonePartsOf("Text.\n- Part: Api\n- Part 2: Web - the site\n- note")).toEqual(["Api", "Web"]);
    expect(milestonePartsOf("Independent parts:\n\n- A\n- B")).toEqual(["A", "B"]);
    expect(milestonePartsOf("Just prose.\n- a bullet")).toEqual([]);
  });

  it("reads each part's test as the engine does (milestone_split parts_with_text)", () => {
    expect(milestoneParts("Parts:\n- Api: owns api/; Tests: npm test api.\n- Web: tested by the e2e run;\n- Docs")).toEqual([
      { name: "Api", text: "Api: owns api/; Tests: npm test api.", test: "npm test api" },
      { name: "Web", text: "Web: tested by the e2e run;", test: "the e2e run" },
      { name: "Docs", text: "Docs", test: null },
    ]);
  });
});
