// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { prettySpace, spaceGraph } from "./graphModel";
import type { MemoryGraph } from "./memoryEngine";

const edge = (from: string, to: string) => ({ from, to, kind: "Mentions", weight: 1 });

const graph: MemoryGraph = {
  nodes: [
    { id: "c1", kind: "Conversation", title: "fix login", space: "big", space_kind: "project" },
    { id: "c2", kind: "Conversation", title: "add tests", space: "big", space_kind: "project" },
    { id: "c3", kind: "Conversation", title: "notes", space: "small", space_kind: "user" },
    { id: "f1", kind: "File", title: "src/login.ts" },
    { id: "db", kind: "File", title: "data/store.redb" },
    { id: "t1", kind: "Tag", title: "auth" },
  ],
  edges: [edge("c1", "f1"), edge("c2", "f1"), edge("c1", "db"), edge("c3", "t1")],
};

describe("spaceGraph", () => {
  it("lists every space, largest first, with the kind the engine stamped", () => {
    const { spaces } = spaceGraph(graph);
    expect(spaces).toEqual([
      { name: "big", count: 4, kind: "project" },
      { name: "small", count: 2, kind: "user" },
    ]);
  });

  it("opens on the largest space when none is chosen or the choice is gone", () => {
    expect(spaceGraph(graph).active).toBe("big");
    expect(spaceGraph(graph, "vanished").active).toBe("big");
  });

  it("models only the chosen space, without its database files", () => {
    const { active, model } = spaceGraph(graph, "small");
    expect(active).toBe("small");
    expect(model.nodes.map((n) => n.proj)).toEqual(["small", "small"]);
    expect(buildTitles(spaceGraph(graph, "big").model)).toEqual([
      "add tests",
      "fix login",
      "src/login.ts",
    ]);
  });

  it("carries the space kind onto every node that has one", () => {
    const { model } = spaceGraph(graph, "small");
    expect(model.nodes.find((n) => n.kind === "Conversation")?.skind).toBe("user");
  });

  it("returns an empty model for an empty graph", () => {
    expect(spaceGraph({ nodes: [], edges: [] })).toEqual({
      spaces: [],
      active: "",
      model: { nodes: [], edges: [] },
    });
  });
});

describe("prettySpace", () => {
  it("strips the drive encoding and turns dashes into slashes", () => {
    expect(prettySpace("D--Projects-Chat")).toBe("Projects/Chat");
    expect(prettySpace("(shared)")).toBe("shared");
    expect(prettySpace(undefined)).toBe("shared");
  });
});

function buildTitles(model: { nodes: { title: string }[] }) {
  return model.nodes.map((n) => n.title).sort();
}
