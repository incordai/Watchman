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
import { CONNECTOR_KINDS } from "./connectors";

const empty: SpacesState = { agents: [], companies: [] };

describe("agents", () => {
  it("gives every agent its own memory, keyed by id so a rename keeps it", () => {
    const [s1, a] = addAgent(empty, { name: "  Research   bot ", base: "email", instructions: " Be brief. " })!;
    const [s2, b] = addAgent(s1, { name: "Writer", base: "x" })!;
    expect(a.name).toBe("Research bot");
    expect(a.base).toBe("email");
    expect(a.instructions).toBe("Be brief.");
    const memA = selectionMemory(s2, { kind: "agent", agentId: a.id })!;
    const memB = selectionMemory(s2, { kind: "agent", agentId: b.id })!;
    expect(memA.save).toEqual({ space_kind: "agent", space: a.id });
    expect(memA.recall).toEqual([memA.save]);
    expect(memA.save).not.toEqual(memB.save);

    const renamed = updateAgent(s2, a.id, { name: "Scout" });
    expect(selectionMemory(renamed, { kind: "agent", agentId: a.id })!.save).toEqual(memA.save);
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
    expect(AGENT_BASES.map((b) => b.id)).toEqual(CONNECTOR_KINDS.map((k) => k.id));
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
    return { state: s3, co, eng, ops };
  };

  it("keeps each department's memory apart", () => {
    const { state, co, eng, ops } = setup();
    const e = selectionMemory(state, { kind: "company", companyId: co.id, departmentId: eng.id })!;
    const o = selectionMemory(state, { kind: "company", companyId: co.id, departmentId: ops.id })!;
    expect(e.save.space_kind).toBe("company");
    expect(e.save.space).not.toBe(o.save.space);
    expect(e.recall).toEqual([e.save]);
  });

  it("lets the company as a whole read itself and every department, while saving to its own part", () => {
    const { state, co } = setup();
    const all = selectionMemory(state, { kind: "company", companyId: co.id, departmentId: null })!;
    // Keyed by the company's id, like a project, never by its name.
    expect(all.save).toEqual({ space_kind: "company", space: co.id });
    expect(all.recall).toHaveLength(3);
    expect(all.recall[0]).toEqual(all.save);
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
