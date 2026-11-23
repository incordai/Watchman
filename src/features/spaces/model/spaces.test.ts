// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  addAgent,
  addCompany,
  AGENT_BASES,
  agentBase,
  agentInstructions,
  addDepartment,
  normalizeSpaces,
  removeDepartment,
  renameCompany,
  renameDepartment,
  selectionChatPrefix,
  selectionMemory,
  selectionStoreKey,
  updateAgent,
  type SpacesState,
} from "./spaces";
import { CONNECTOR_KINDS, USABLE_KINDS } from "./connectors";
import { withMintedIds } from "./spaceRegistry";

const empty: SpacesState = { agents: [], companies: [] };

/** Everything given an engine id, as spaceRegistry does on first use: `m-<Watchman id>`. */
function registered(state: SpacesState): SpacesState {
  const ids = new Map<string, string>();
  const mint = (id: string) => ids.set(id, `m-${id.replace(/[^a-z0-9-]/g, "").slice(0, 40)}`);
  state.agents.forEach((a) => mint(a.id));
  state.companies.forEach((c) => {
    mint(c.id);
    c.departments.forEach((d) => mint(d.id));
  });
  return withMintedIds(state, ids);
}

describe("agents", () => {
  it("gives every agent its own memory, the engine project its id names, so a rename keeps it", () => {
    const [s1, a] = addAgent(empty, { name: "  Research   bot ", base: "email", instructions: " Be brief. " })!;
    const [s2, b] = addAgent(s1, { name: "Writer", base: "x" })!;
    expect(a.name).toBe("Research bot");
    expect(a.base).toBe("email");
    expect(a.instructions).toBe("Be brief.");
    const state = registered(s2);
    const memoryId = state.agents[0]!.memoryId!;
    const memA = selectionMemory(state, { kind: "agent", agentId: a.id })!;
    const memB = selectionMemory(state, { kind: "agent", agentId: b.id })!;
    expect(memA.save).toEqual({ space: memoryId });
    expect(memA.recall).toEqual([memA.save]);
    expect(memA.save).not.toEqual(memB.save);

    const renamed = updateAgent(state, a.id, { name: "Scout" });
    expect(selectionMemory(renamed, { kind: "agent", agentId: a.id })!.save).toEqual(memA.save);
  });

  it("has no memory to save to until the engine has registered it", () => {
    const [s, a] = addAgent(empty, { name: "New", base: "email" })!;
    expect(selectionMemory(s, { kind: "agent", agentId: a.id })).toEqual({ save: null, recall: [] });
  });

  it("keeps the engine's id across a restart, and drops one that isn't an engine id", () => {
    const kept = normalizeSpaces({ agents: [{ id: "agent-1", name: "A", base: "email", memoryId: "a-x7k2p9" }] });
    expect(kept.agents[0]!.memoryId).toBe("a-x7k2p9");
    const bad = normalizeSpaces({ agents: [{ id: "agent-1", name: "A", base: "email", memoryId: "../Personal" }] });
    expect(bad.agents[0]!.memoryId).toBeUndefined();
  });

  // Settings › DNA shows when an agent's base and instructions were set (the owner, 2026-11-23); fails if a change is not
  // stamped, an unchanged field is re-stamped, or a stored time is lost on a restart.
  it("keeps when its base and its instructions were last set", () => {
    const [s, a] = addAgent(empty, { name: "Inbox", base: "email", instructions: "Be brief." }, 100)!;
    expect([a.baseAt, a.instructionsAt]).toEqual([100, 100]);
    const edited = updateAgent(s, a.id, { instructions: "Be brief and kind.", base: "email" }, 200).agents[0]!;
    expect([edited.baseAt, edited.instructionsAt]).toEqual([100, 200]);
    const moved = updateAgent({ ...s, agents: [edited] }, a.id, { base: "github", instructions: " Be brief and kind. " }, 300).agents[0]!;
    expect([moved.baseAt, moved.instructionsAt]).toEqual([300, 200]);
    const stored = normalizeSpaces(JSON.parse(JSON.stringify({ agents: [moved] }))).agents[0]!;
    expect([stored.baseAt, stored.instructionsAt]).toEqual([300, 200]);
    // An agent saved before the times were kept has none: the date is unknown, not its creation.
    expect(normalizeSpaces({ agents: [{ id: "agent-1", name: "Old", base: "email", createdAt: 5 }] }).agents[0]!.baseAt).toBeUndefined();
  });

  it("ignores a blank rename", () => {
    const [s, a] = addAgent(empty, { name: "Keep", base: "github" })!;
    expect(updateAgent(s, a.id, { name: "   " }).agents[0]!.name).toBe("Keep");
  });

  it("will not create an agent without a base or a name", () => {
    expect(addAgent(empty, { name: "Mailer", base: "nope" as never })).toBeNull();
    expect(addAgent(empty, { name: "  ", base: "email" })).toBeNull();
  });

  it("tells replies the base's role, then the agent's own instructions", () => {
    const [s, a] = addAgent(empty, { name: "Inbox", base: "email", instructions: "Sign as Ravi." })!;
    const text = agentInstructions(a);
    expect(text.startsWith(agentBase("email")!.role)).toBe(true);
    expect(text.endsWith("Sign as Ravi.")).toBe(true);
    const moved = updateAgent(s, a.id, { base: "github" }).agents[0]!;
    expect(agentInstructions(moved)).toContain(agentBase("github")!.role);
  });

  it("offers exactly the connector kinds as bases, so agents and companies share one list", () => {
    // SPEC CHANGED (the owner, 2026-11-22, agent email): every connector kind but "Email for agents" is a base. That mail is
    // Watchman's own agents', opened to them address by address in its own switches (`agentMail.ts`), never an agent's base.
    expect(AGENT_BASES.map((b) => b.id)).toEqual(USABLE_KINDS.map((k) => k.id));
    expect(CONNECTOR_KINDS.map((k) => k.id).filter((id) => !AGENT_BASES.some((b) => b.id === id))).toEqual(["agent_mail"]);
    // An agent saved on a base that is no longer a connector kind is asked for one again.
    expect(normalizeSpaces({ agents: [{ id: "agent-1", name: "Old", base: "trading" }] }).agents[0]!.base).toBeNull();
    expect(agentInstructions({ base: null, instructions: "" })).toBe("");
  });
});

describe("companies and departments", () => {
  const setup = () => {
    const [s1, co] = addCompany(empty, "Acme")!;
    const [s2, eng] = addDepartment(s1, co.id, "Engineering")!;
    const [s3, ops] = addDepartment(s2, co.id, "Ops")!;
    return { state: registered(s3), co, eng, ops };
  };

  it("keeps each department's memory apart, a project of its own", () => {
    const { state, co, eng, ops } = setup();
    const e = selectionMemory(state, { kind: "company", companyId: co.id, departmentId: eng.id })!;
    const o = selectionMemory(state, { kind: "company", companyId: co.id, departmentId: ops.id })!;
    expect(e.save).toEqual({ space: state.companies[0]!.departments[0]!.memoryId });
    expect(e.save!.space).not.toBe(o.save!.space);
    expect(e.recall).toEqual([e.save]);
  });

  it("lets the company as a whole read itself and every department, while saving to its own part", () => {
    const { state, co } = setup();
    const all = selectionMemory(state, { kind: "company", companyId: co.id, departmentId: null })!;
    // Keyed by the engine's id for the company, never by its name.
    expect(all.save).toEqual({ space: state.companies[0]!.memoryId });
    expect(all.recall).toHaveLength(3);
    expect(all.recall[0]).toEqual(all.save);
  });

  it("reads nothing for the company as a whole while any department has no engine id", () => {
    const [s1, co] = addCompany(registered(empty), "Acme")!;
    const [s2] = addDepartment(registered(s1), co.id, "New")!;
    expect(selectionMemory(s2, { kind: "company", companyId: co.id, departmentId: null })).toEqual({
      save: null,
      recall: [],
    });
  });

  it("keys a department by id, so renaming it keeps its memory", () => {
    const { state, co, eng } = setup();
    const before = selectionMemory(state, { kind: "company", companyId: co.id, departmentId: eng.id })!.save;
    const renamed = renameDepartment(state, co.id, eng.id, "Platform");
    expect(renamed.companies[0]!.departments[0]!.name).toBe("Platform");
    expect(selectionMemory(renamed, { kind: "company", companyId: co.id, departmentId: eng.id })!.save).toEqual(before);
  });

  it("keeps a company's memory when it is renamed, and refuses a name another company has", () => {
    const { state, co, eng } = setup();
    const before = selectionMemory(state, { kind: "company", companyId: co.id, departmentId: eng.id })!.save;
    const renamed = renameCompany(state, co.id, "Acme Holdings");
    expect(renamed.companies[0]!.name).toBe("Acme Holdings");
    expect(selectionMemory(renamed, { kind: "company", companyId: co.id, departmentId: eng.id })!.save).toEqual(before);
    const [withTwo] = addCompany(renamed, "Globex")!;
    expect(renameCompany(withTwo, co.id, " globex ").companies[0]!.name).toBe("Acme Holdings");
  });

  it("refuses a second company or department with the same name", () => {
    const { state, co } = setup();
    expect(addCompany(state, " acme ")).toBeNull();
    expect(addDepartment(state, co.id, "engineering")).toBeNull();
    expect(addDepartment(state, co.id, "   ")).toBeNull();
  });

  it("forgets a removed department's part, and a missing selection has no memory", () => {
    const { state, co, eng } = setup();
    const next = removeDepartment(state, co.id, eng.id);
    expect(selectionMemory(next, { kind: "company", companyId: co.id, departmentId: eng.id })).toBeNull();
    expect(selectionMemory(next, { kind: "agent", agentId: "gone" })).toBeNull();
  });
});

describe("local chat lists", () => {
  it("keeps a separate chat list and id prefix per agent, company and department", () => {
    const a = { kind: "agent", agentId: "agent-1" } as const;
    const co = { kind: "company", companyId: "co-1", departmentId: null } as const;
    const dep = { kind: "company", companyId: "co-1", departmentId: "dep-1" } as const;
    const keys = new Set([selectionStoreKey(a), selectionStoreKey(co), selectionStoreKey(dep)]);
    const prefixes = new Set([selectionChatPrefix(a), selectionChatPrefix(co), selectionChatPrefix(dep)]);
    expect(keys.size).toBe(3);
    expect(prefixes.size).toBe(3);
    expect(selectionStoreKey(a)).not.toBe("watchman.chat.v1");
  });
});

describe("stored lists", () => {
  it("repairs a damaged store row by row", () => {
    const state = normalizeSpaces({
      agents: [{ id: "agent-1", name: "Ok" }, { id: "agent-2", name: "Mail", base: "email" }, { name: "no id" }, null],
      companies: [{ id: "co-1", name: "Acme", departments: [{ id: "dep-1", name: "Ops" }, { id: "" }] }, "junk"],
    });
    expect(state.agents.map((a) => a.id)).toEqual(["agent-1", "agent-2"]);
    // An agent saved before bases existed keeps its place and is asked for one.
    expect(state.agents.map((a) => a.base)).toEqual([null, "email"]);
    expect(state.companies[0]!.departments.map((d) => d.id)).toEqual(["dep-1"]);
    expect(normalizeSpaces(null)).toEqual({ agents: [], companies: [] });
  });
});
