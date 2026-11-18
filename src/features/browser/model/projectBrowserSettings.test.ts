// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_UI_KINDS,
  loadProjectBrowserSettings,
  normalizeKind,
  parseKinds,
  projectDevUrl,
  uiFileKinds,
  updateProjectBrowserSettings,
} from "./projectBrowserSettings";

describe("a project's browser settings", () => {
  beforeEach(() => localStorage.clear());

  it("start empty: nothing chosen, which means on for a project with a dev tab, and the default kinds", () => {
    expect(loadProjectBrowserSettings("/work/project")).toEqual({});
    expect(loadProjectBrowserSettings(undefined)).toEqual({});
    expect(uiFileKinds({})).toEqual([...DEFAULT_UI_KINDS]);
    expect(DEFAULT_UI_KINDS).not.toContain("ts");
    expect(DEFAULT_UI_KINDS).toEqual(expect.arrayContaining(["tsx", "vue", "svelte", "css", "html"]));
  });

  it("keep what a project changed, apart from other projects, and store nothing that is empty", () => {
    updateProjectBrowserSettings("/work/a", (current) => ({ ...current, autoSnapshot: false }));
    updateProjectBrowserSettings("/work/b", (current) => ({ ...current, uiKinds: ["tsx", "mdx"], devUrl: " http://localhost:4000 " }));
    expect(loadProjectBrowserSettings("/work/a")).toEqual({ autoSnapshot: false });
    expect(loadProjectBrowserSettings("/work/b")).toEqual({ uiKinds: ["tsx", "mdx"], devUrl: "http://localhost:4000" });
    updateProjectBrowserSettings("/work/a", () => ({}));
    expect(loadProjectBrowserSettings("/work/a")).toEqual({});
    expect(Object.keys(JSON.parse(localStorage.getItem("watchman.projectBrowserSettings.v1") ?? "{}"))).toHaveLength(1);
  });

  it("can turn the snapshot back on after turning it off, which is a choice too", () => {
    updateProjectBrowserSettings("/work/a", (current) => ({ ...current, autoSnapshot: false }));
    updateProjectBrowserSettings("/work/a", (current) => ({ ...current, autoSnapshot: true }));
    expect(loadProjectBrowserSettings("/work/a").autoSnapshot).toBe(true);
  });

  it("read file kinds from what a person types, each once, bad ones left out", () => {
    expect(parseKinds("tsx, vue .css; *.html  TSX")).toEqual(["tsx", "vue", "css", "html"]);
    expect(parseKinds("a/b, ../x, , very-long-extension-name")).toEqual([]);
    expect(normalizeKind(".Scss")).toBe("scss");
    expect(normalizeKind("")).toBeNull();
    expect(normalizeKind("two words")).toBeNull();
  });

  it("use the project's own kinds when it has any, else the defaults", () => {
    expect(uiFileKinds({ uiKinds: ["mdx", ".Astro"] })).toEqual(["mdx", "astro"]);
    expect(uiFileKinds({ uiKinds: ["???"] })).toEqual([...DEFAULT_UI_KINDS]);
    expect(uiFileKinds({ uiKinds: [] })).toEqual([...DEFAULT_UI_KINDS]);
  });

  it("count a dev address only if it is an http or https one", () => {
    updateProjectBrowserSettings("/work/a", (current) => ({ ...current, devUrl: "http://192.168.1.5:5173" }));
    expect(projectDevUrl("/work/a")).toBe("http://192.168.1.5:5173");
    updateProjectBrowserSettings("/work/a", (current) => ({ ...current, devUrl: "javascript:alert(1)" }));
    expect(projectDevUrl("/work/a")).toBeUndefined();
    expect(projectDevUrl("/work/none")).toBeUndefined();
    expect(projectDevUrl(undefined)).toBeUndefined();
  });

  it("survive a store that is not what was written", () => {
    localStorage.setItem("watchman.projectBrowserSettings.v1", "not json");
    expect(loadProjectBrowserSettings("/work/a")).toEqual({});
    localStorage.setItem("watchman.projectBrowserSettings.v1", "[1,2]");
    expect(loadProjectBrowserSettings("/work/a")).toEqual({});
  });
});
