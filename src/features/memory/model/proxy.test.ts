import { describe, expect, it } from "vitest";
import {
  forwardAllOn,
  nextRoadmapId,
  parseProxyConfig,
  pausedProxyProjects,
  proxyConfigBody,
  proxyOnFor,
  proxyPerProject,
  removals,
  sameProject,
  withProjectProxy,
} from "./proxy";

// Shape captured from the running engine; each brief carries engine bookkeeping.
const response = {
  agent: "claude",
  auto_max_severity: 5,
  effort: "low",
  mode: "decide",
  model: "haiku",
  source: "cli",
  briefs: [
    {
      project: "incode",
      about: "An autonomous coding harness.",
      goals: "Ship the agent loop.",
      handoff: true,
      watch_agent: false,
      blocked_at: 0,
      blocked_why: "",
      doc_reads: [{ at: 1, id: "a", stamp: "s" }],
      prd: "# PRD",
      synopsis: "An agent loop.",
      prd_at: 1,
      roadmap: [{ id: "r1", title: "Loop", status: "doing", note: "", at: 1 }],
    },
    {
      project: "D:/Projects/app",
      about: "",
      goals: "",
      handoff: false,
      watch_agent: true,
      prd: "",
      synopsis: "",
      prd_at: 0,
      roadmap: [],
    },
  ],
  rules: ["Never push to main."],
};

describe("proxy config", () => {
  it("saves back every field the engine sent, bookkeeping included", () => {
    expect(proxyConfigBody(parseProxyConfig(response))).toEqual(response);
  });

  it("reads the owner-facing fields", () => {
    const config = parseProxyConfig(response);
    expect(config.mode).toBe("decide");
    expect(config.autoMaxSeverity).toBe(5);
    expect(config.briefs[0]).toMatchObject({ project: "incode", handoff: true, watchAgent: false });
    expect(config.briefs[1].watchAgent).toBe(true);
  });

  it("reads the product document apart from the engine's bookkeeping", () => {
    const brief = parseProxyConfig(response).briefs[0];
    expect(brief).toMatchObject({ prd: "# PRD", synopsis: "An agent loop.", prdAt: 1 });
    expect(brief.roadmap).toEqual([{ id: "r1", title: "Loop", status: "doing", note: "", at: 1 }]);
    expect(Object.keys(brief.extra).sort()).toEqual(["blocked_at", "blocked_why", "doc_reads"]);
  });
});

describe("removals", () => {
  const saved = parseProxyConfig(response);

  it("names nothing for an ordinary edit", () => {
    const next = { ...saved, rules: [...saved.rules, "Ask before deploying."] };
    expect(removals(saved, next)).toEqual([]);
  });

  it("names a project the edit stopped watching", () => {
    const next = { ...saved, briefs: saved.briefs.slice(0, 1) };
    expect(removals(saved, next)).toEqual(["D:/Projects/app"]);
  });

  it("names the rules only when the last one goes", () => {
    expect(removals(saved, { ...saved, rules: [] })).toEqual(["rules"]);
    const none = { ...saved, rules: [] };
    expect(removals(none, none)).toEqual([]);
  });
});

describe("severity ceiling", () => {
  it("reads an unset ceiling as the engine's default of 4", () => {
    expect(parseProxyConfig({ mode: "decide" }).autoMaxSeverity).toBe(4);
    expect(parseProxyConfig({ auto_max_severity: 0 }).autoMaxSeverity).toBe(4);
  });

  it("keeps a stored ceiling within 1 to 5", () => {
    expect(parseProxyConfig({ auto_max_severity: 1 }).autoMaxSeverity).toBe(1);
    expect(parseProxyConfig({ auto_max_severity: 9 }).autoMaxSeverity).toBe(5);
  });
});

describe("nextRoadmapId", () => {
  const item = (id: string) => ({ id, title: "", status: "todo", note: "", at: 0 });

  it("counts on from the highest id, not from the length", () => {
    expect(nextRoadmapId([])).toBe("r1");
    expect(nextRoadmapId([item("r1"), item("r7")])).toBe("r8");
  });

  it("ignores ids it did not issue", () => {
    expect(nextRoadmapId([item("custom"), item("r2")])).toBe("r3");
  });
});

describe("sameProject", () => {
  it("matches a name against its folder path", () => {
    expect(sameProject("incord-code", "C:\\Projects\\incord-code")).toBe(true);
    expect(sameProject("D:/Projects/App/", "d:\\projects\\app")).toBe(true);
  });

  it("does not match different projects or empty names", () => {
    expect(sameProject("app", "D:/Projects/other")).toBe(false);
    expect(sameProject("", "app")).toBe(false);
  });
});

describe("forwardAllOn", () => {
  const projects = [
    { name: "app", folders: ["D:\\Projects\\app"], on: true },
    { name: "site", folders: ["D:\\Projects\\site"], on: false },
  ];

  it("finds a project by name or by any of its folders", () => {
    expect(forwardAllOn(projects, "app")).toBe(true);
    expect(forwardAllOn(projects, "D:/Projects/app")).toBe(true);
  });

  it("is off for a project whose flag is off or that is not registered", () => {
    expect(forwardAllOn(projects, "site")).toBe(false);
    expect(forwardAllOn(projects, "unknown")).toBe(false);
  });
});

describe("switching the proxy for one project", () => {
  // An engine with the per-project switch sends `paused` on every brief.
  const perProject = parseProxyConfig({
    ...response,
    mode: "recommend",
    briefs: response.briefs.map((b) => ({ ...b, paused: false })),
  });

  it("knows whether the engine can switch per project, and keeps its flag on save", () => {
    expect(proxyPerProject(parseProxyConfig(response))).toBe(false);
    expect(proxyPerProject(perProject)).toBe(true);
    expect(proxyConfigBody(perProject).briefs).toEqual(
      response.briefs.map((b) => ({ ...b, paused: false })),
    );
  });

  it("turns off ONE project and leaves the other running", () => {
    const next = withProjectProxy(perProject, "incode", false)!;
    expect(next.mode).toBe("recommend");
    expect(proxyOnFor(next, "incode")).toBe(false);
    expect(proxyOnFor(next, "D:/Projects/app")).toBe(true);
    expect(pausedProxyProjects(next)).toEqual(["incode"]);
  });

  it("turns one project on from off everywhere without waking the others", () => {
    const allOff = { ...perProject, mode: "off" };
    const next = withProjectProxy(allOff, "D:/Projects/app", true)!;
    expect(next.mode).toBe("recommend");
    expect(proxyOnFor(next, "D:/Projects/app")).toBe(true);
    expect(proxyOnFor(next, "incode")).toBe(false);
  });

  it("refuses rather than switch every project on an engine without the switch", () => {
    expect(withProjectProxy(parseProxyConfig(response), "incode", false)).toBeNull();
    expect(withProjectProxy(perProject, "not-watched", false)).toBeNull();
  });
});
