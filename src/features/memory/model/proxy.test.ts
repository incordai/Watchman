// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  authorityFromDecision,
  authorityToDecisionPatch,
  authorityToRuntimeMode,
  briefDecision,
  decisionFor,
  docsReadOf,
  forwardAllOn,
  mergeDecision,
  nextRoadmapId,
  notifyProjectAuthority,
  parseProxyConfig,
  proxyConfigBody,
  proxyOnFor,
  proxyPerProject,
  proxyWatches,
  removals,
  SAFE_DECISION,
  sameProject,
  subscribeProjectAuthority,
  withProjectProxy,
} from "./proxy";

// Shape captured from the running engine; each brief carries engine bookkeeping.
// The root's decision fields are the old install-wide setup, which decides nothing now.
const response = {
  agent: "claude",
  auto_max_severity: 5,
  effort: "low",
  mode: "decide",
  model: "haiku",
  source: "cli",
  rules: ["Never push to main."],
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
      decision: {
        mode: "decide",
        auto_max_severity: 3,
        source: "cli",
        agent: "codex",
        model: "gpt-5",
        effort: "high",
        rules: ["Ask before deploying."],
        set_at: 7,
      },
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
      decision: null,
    },
  ],
};

describe("proxy config", () => {
  it("saves back every field the engine sent, bookkeeping included", () => {
    expect(proxyConfigBody(parseProxyConfig(response))).toEqual(response);
  });

  // The owner's Mac, 2026-11-22: the proxy's row said Sonnet after a switch to Codex. Fails if what the engine says the proxy
  // runs on is not read, or is sent back on save as if it were a setting.
  it("reads what the proxy runs on per project, and never saves it back", () => {
    const config = parseProxyConfig({ ...response, resolved: { "D:/Projects/app": { agent: "codex", model: "gpt-6.2-sol" } } });
    expect(config.resolved).toEqual({ "D:/Projects/app": { agent: "codex", model: "gpt-6.2-sol" } });
    expect(proxyConfigBody(config)).not.toHaveProperty("resolved");
    expect(parseProxyConfig(response).resolved).toEqual({});
  });

  // The owner, 2026-11-23: with Codex picked, the proxy's web research and fact-checks run on Claude (the only agent that can
  // be kept from reading files), and the row must say so. Fails if the engine's `research` is dropped, if "no agent can run
  // them" (null) reads as absent, or if an older engine's answer grows a research entry it never sent.
  it("reads what the proxy's web research runs on, and that no agent can run it", () => {
    const config = parseProxyConfig({
      ...response,
      resolved: {
        "D:/Projects/app": { agent: "codex", model: "gpt-6.2-sol", research: { agent: "claude", model: "claude-model-a" } },
        "D:/Projects/solo": { agent: "codex", model: "gpt-6.2-sol", research: null },
        "D:/Projects/old": { agent: "codex", model: "gpt-6.2-sol" },
      },
    });
    expect(config.resolved["D:/Projects/app"]?.research).toEqual({ agent: "claude", model: "claude-model-a" });
    expect(config.resolved["D:/Projects/solo"]?.research).toBeNull();
    expect(config.resolved["D:/Projects/old"]).toEqual({ agent: "codex", model: "gpt-6.2-sol" });
  });

  it("reads the owner-facing fields", () => {
    const config = parseProxyConfig(response);
    expect(config.briefs[0]).toMatchObject({ project: "incode", handoff: true, watchAgent: false });
    expect(config.briefs[1].watchAgent).toBe(true);
  });

  it("reads each project's own decision, and none from the old install-wide fields", () => {
    const [incode, app] = parseProxyConfig(response).briefs;
    expect(incode.decision).toEqual({
      mode: "decide",
      autoMaxSeverity: 3,
      source: "cli",
      agent: "codex",
      model: "gpt-5",
      effort: "high",
      rules: ["Ask before deploying."],
      extra: { set_at: 7 },
    });
    expect(app.decision).toBeNull();
    // Never set: the safe start, not the root's "decide" or its rules.
    expect(briefDecision(app)).toEqual(SAFE_DECISION);
    // No agent: the proxy follows the active CLI (the owner, 2026-11-22). A `claude` here pinned every saved decision to Claude.
    expect(SAFE_DECISION).toMatchObject({ mode: "off", autoMaxSeverity: 4, source: "cli", agent: "", model: "", effort: "", rules: [] });
  });

  it("reads a brief without the field, as from an older engine, as never set", () => {
    const { decision: _unused, ...older } = response.briefs[1];
    expect(parseProxyConfig({ briefs: [older] }).briefs[0].decision).toBeNull();
  });

  it("reads a decision as the engine does: unknown mode off, ceiling 1 to 5, cli unless service, claude when blank", () => {
    const read = (decision: unknown) => parseProxyConfig({ briefs: [{ project: "p", decision }] }).briefs[0].decision;
    expect(read({ mode: "", auto_max_severity: 0, source: "x", agent: "" })).toMatchObject({
      mode: "off",
      autoMaxSeverity: 4,
      source: "cli",
      agent: "claude",
    });
    expect(read({ mode: "bogus", auto_max_severity: 9, source: "service" })).toMatchObject({
      mode: "off",
      autoMaxSeverity: 5,
      source: "service",
    });
    expect(read({ auto_max_severity: 1 })?.autoMaxSeverity).toBe(1);
    expect(read({ mode: " Decide " })?.mode).toBe("decide");
  });

  it("reads the product document apart from the engine's bookkeeping", () => {
    const brief = parseProxyConfig(response).briefs[0];
    expect(brief).toMatchObject({ prd: "# PRD", synopsis: "An agent loop.", prdAt: 1 });
    expect(brief.roadmap).toEqual([{ id: "r1", title: "Loop", status: "doing", note: "", at: 1 }]);
    expect(Object.keys(brief.extra).sort()).toEqual(["blocked_at", "blocked_why", "doc_reads"]);
  });

  // The owner, 2026-11-18: the proxy keeps beliefs, not copies; the card names the documents it drew them from.
  it("names each document the belief was drawn from once, from the engine's part stamps", () => {
    expect(docsReadOf([{ id: "docs/PRD.md#1" }, { id: "docs/PRD.md#2" }, { id: "README.md" }, { id: "" }, "x"])).toEqual([
      "docs/PRD.md",
      "README.md",
    ]);
    expect(docsReadOf(undefined)).toEqual([]);
  });
});

describe("removals", () => {
  const saved = parseProxyConfig(response);

  it("names nothing for an ordinary edit", () => {
    const next = { ...saved, briefs: saved.briefs.map((b) => ({ ...b, about: "Edited." })) };
    expect(removals(saved, next)).toEqual([]);
  });

  it("names a project the edit stopped watching", () => {
    const next = { ...saved, briefs: saved.briefs.slice(0, 1) };
    expect(removals(saved, next)).toEqual(["D:/Projects/app"]);
  });
});

describe("the decision a save writes", () => {
  const shown = {
    mode: "recommend",
    autoMaxSeverity: 2,
    source: "cli",
    agent: "claude",
    model: "sonnet",
    effort: "",
    rules: ["Keep it small."],
  };
  const saved = parseProxyConfig(response).briefs[0].decision!;

  it("writes only the parts changed on screen over the engine's copy", () => {
    const next = mergeDecision(saved, shown, (part) => part === "mode");
    expect(next).toEqual({ ...saved, mode: "recommend" });
    const model = mergeDecision(saved, shown, (part) => part === "model");
    expect(model).toMatchObject({ mode: "decide", agent: "claude", model: "sonnet", effort: "", extra: { set_at: 7 } });
  });

  it("writes everything shown for a project never set, from the safe start", () => {
    expect(mergeDecision(null, shown, () => false)).toEqual({ ...shown, extra: {} });
  });

  it("goes back to the engine whole, as the brief's own decision", () => {
    const config = parseProxyConfig(response);
    const app = { ...config.briefs[1], decision: mergeDecision(null, shown, () => false) };
    const body = proxyConfigBody({ ...config, briefs: [config.briefs[0], app] });
    expect((body.briefs as Record<string, unknown>[])[1].decision).toEqual({
      mode: "recommend",
      auto_max_severity: 2,
      source: "cli",
      agent: "claude",
      model: "sonnet",
      effort: "",
      rules: ["Keep it small."],
    });
    // The old install-wide fields travel back as they came.
    expect(body).toMatchObject({ mode: "decide", auto_max_severity: 5, rules: ["Never push to main."] });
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
  // "incode" decides on its own setup; "D:/Projects/app" was never set.
  const perProject = parseProxyConfig({
    ...response,
    briefs: response.briefs.map((b) => ({ ...b, paused: false })),
  });
  const [incode, app] = perProject.briefs;

  it("knows whether the engine can switch per project, and keeps its flag on save", () => {
    expect(proxyPerProject(parseProxyConfig(response))).toBe(false);
    expect(proxyPerProject(perProject)).toBe(true);
    expect(proxyConfigBody(perProject).briefs).toEqual(
      response.briefs.map((b) => ({ ...b, paused: false })),
    );
  });

  it("is on in a project by its own mode, whatever the old install-wide mode says", () => {
    expect(proxyOnFor(perProject, "incode")).toBe(true);
    // Never set: off, though the root still says "decide".
    expect(proxyOnFor(perProject, "D:/Projects/app")).toBe(false);
    expect(proxyWatches(perProject, "D:\\Projects\\app")).toBe(false);
    expect(proxyOnFor(perProject, "not-watched")).toBe(false);
    expect(decisionFor(perProject, "D:/Projects/app")).toEqual(SAFE_DECISION);
    expect(decisionFor(perProject, "incode").mode).toBe("decide");
  });

  it("turns off ONE project, keeping its decision, and leaves the other as it was", () => {
    const next = withProjectProxy(perProject, "incode", false)!;
    expect(proxyOnFor(next, "incode")).toBe(false);
    expect(next.briefs[0].decision).toEqual(incode.decision);
    expect(next.briefs[1]).toBe(app);
    expect(next.extra).toEqual(perProject.extra);
  });

  it("turns one project on in its own mode without touching any other project", () => {
    const next = withProjectProxy(perProject, "D:/Projects/app", true)!;
    expect(proxyOnFor(next, "D:/Projects/app")).toBe(true);
    expect(next.briefs[1].decision).toEqual({ ...SAFE_DECISION, mode: "recommend" });
    expect(next.briefs[0]).toBe(incode);
    // The old install-wide fields are not how it was turned on.
    expect(proxyConfigBody(next)).toMatchObject({ mode: "decide", auto_max_severity: 5 });
  });

  it("turns a paused project back on in the mode it had", () => {
    const off = withProjectProxy(perProject, "incode", false)!;
    const back = withProjectProxy(off, "incode", true)!;
    expect(back.briefs[0]).toMatchObject({ paused: false, decision: incode.decision });
  });

  it("refuses rather than switch every project on an engine without the switch", () => {
    expect(withProjectProxy(parseProxyConfig(response), "incode", false)).toBeNull();
    expect(withProjectProxy(perProject, "not-watched", false)).toBeNull();
  });
});

describe("unified 0..=3 project authority", () => {
  it("maps decision mode/severity/paused cleanly onto levels 0..=3 and back", () => {
    expect(authorityFromDecision("off", 4, false)).toBe(0);
    expect(authorityFromDecision("decide", 5, true)).toBe(0);
    expect(authorityFromDecision("recommend", 4, false)).toBe(1);
    expect(authorityFromDecision("decide", 1, false)).toBe(1);
    expect(authorityFromDecision("decide", 4, false)).toBe(2);
    expect(authorityFromDecision("decide", 5, false)).toBe(3);

    expect(authorityToDecisionPatch(0)).toEqual({ mode: "off", autoMaxSeverity: 0, paused: true });
    expect(authorityToDecisionPatch(1)).toEqual({ mode: "decide", autoMaxSeverity: 1, paused: false });
    expect(authorityToDecisionPatch(2)).toEqual({ mode: "decide", autoMaxSeverity: 4, paused: false });
    expect(authorityToDecisionPatch(3)).toEqual({ mode: "decide", autoMaxSeverity: 5, paused: false });
  });

  it("derives CLI runtimeMode from authority level and notifies subscribers", () => {
    expect(authorityToRuntimeMode(0)).toBe("supervised");
    expect(authorityToRuntimeMode(1)).toBe("supervised");
    expect(authorityToRuntimeMode(2)).toBe("auto-accept-edits");
    expect(authorityToRuntimeMode(3)).toBe("full-access");

    const seen: Array<[string, number]> = [];
    const unsub = subscribeProjectAuthority((p, l) => seen.push([p, l]));
    notifyProjectAuthority("D:/Projects/inveda", 3);
    unsub();
    notifyProjectAuthority("D:/Projects/inveda", 0);
    expect(seen).toEqual([["D:/Projects/inveda", 3]]);
  });
});
