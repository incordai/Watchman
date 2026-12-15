// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { MemoryScope } from "../../chat/model/chatMemory";
import { USABLE_KINDS, type ConnectorKind } from "./connectors";

/*
 * Agents and companies, as the sidebar lists them under the projects.
 *
 * In memory, a company, each of its departments and each agent is a project
 * of its own: the engine registers it (`POST /v1/memory/registry/spaces`),
 * mints its id and gives it its own store, and a turn saved or a search made
 * with `space: <that id>` reaches that store alone, so nothing mixes. A
 * department's parent is its company. A company-level chat reads the company
 * AND every department; the engine's search takes one space per call, so that
 * recall asks each part (chatMemory `recallAcross`).
 *
 * That id is the item's `memoryId`, kept here once the engine has minted it
 * (spaceRegistry `ensureSelectionIds`). Until then the item has no memory to
 * save to: a turn is not saved rather than filed where its reads never look.
 *
 * Agents are made from the sidebar, each on a base (`AGENT_BASES`). Companies
 * and their departments are made in Settings › Companies; the sidebar only
 * lists them.
 *
 * Watchman's own ids (`agent-…`, `co-…`, `dep-…`) key its lists and chats;
 * names are labels. Memory is keyed by the engine's id, so renaming keeps it.
 */

/**
 * What an agent works through. Every agent is built on one connector kind —
 * the same list companies use (`CONNECTOR_KINDS`): an Email agent, a GitHub
 * agent, an X agent, and so on. Which accounts of that kind (and others) it
 * uses is chosen with the connector switches.
 */
export type AgentBaseId = ConnectorKind;

export interface AgentBase {
  id: AgentBaseId;
  label: string;
  description: string;
  /** Put ahead of the agent's own instructions in every reply. */
  role: string;
}

export const AGENT_BASES: readonly AgentBase[] = USABLE_KINDS.map((kind) => ({
  id: kind.id,
  label: kind.label,
  description: kind.description,
  role: `You are a ${kind.label} agent: you work through the ${kind.label} connector (${kind.description.replace(/\.$/, "")}).`,
}));

export const agentBase = (id: AgentBaseId | null | undefined): AgentBase | undefined =>
  AGENT_BASES.find((base) => base.id === id);

const isAgentBaseId = (value: unknown): value is AgentBaseId => AGENT_BASES.some((base) => base.id === value);

export interface Agent {
  id: string;
  name: string;
  /** Null only for an agent saved before bases existed; it is asked for one when opened. */
  base: AgentBaseId | null;
  /** Who the agent is and how it should answer; put ahead of every reply. */
  instructions: string;
  createdAt: number;
  /**
   * When the base and the instructions were last set (made or changed), for Settings › DNA's "when". Absent on an agent
   * saved before they were kept: that date is not known, and the page says so rather than guess.
   */
  baseAt?: number;
  instructionsAt?: number;
  /** The engine's id for the agent's memory, once registered. */
  memoryId?: string;
}

/** Everything an agent's replies are told: its base's role, then its own instructions. */
export function agentInstructions(agent: Pick<Agent, "base" | "instructions">): string {
  return [agentBase(agent.base)?.role, agent.instructions.trim()].filter(Boolean).join("\n\n");
}

export interface Department {
  id: string;
  name: string;
  createdAt: number;
  /** The engine's id for the department's memory, once registered. */
  memoryId?: string;
}

export interface Company {
  id: string;
  name: string;
  departments: Department[];
  createdAt: number;
  /** The engine's id for the company's memory, once registered. */
  memoryId?: string;
}

export interface SpacesState {
  agents: Agent[];
  companies: Company[];
}

/** What the main view shows: one agent, a company/department, or the full Agents / Company studio pages. */
export type SpaceSelection =
  | { kind: "agents-studio" }
  | { kind: "company-studio" }
  | { kind: "agent"; agentId: string }
  | { kind: "company"; companyId: string; departmentId: string | null };

const uid = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

export const newAgentId = () => `agent-${uid()}`;
export const newCompanyId = () => `co-${uid()}`;
export const newDepartmentId = () => `dep-${uid()}`;

/* ── Memory parts ─────────────────────────────────────────────────────────── */

/** An item's memory: the engine project its id names. `null` until registered. */
export const spaceScope = (item: { memoryId?: string }): MemoryScope | null =>
  item.memoryId ? { space: item.memoryId } : null;

/**
 * Where a chat is saved and what it reads, for a selection. `save` is null,
 * and `recall` empty, while any part of it has no engine id yet.
 */
export interface SelectionMemory {
  save: MemoryScope | null;
  /** A department reads itself; the company as a whole reads the company and every department. */
  recall: MemoryScope[];
}

export function selectionMemory(state: SpacesState, selection: SpaceSelection): SelectionMemory | null {
  if (selection.kind === "agents-studio" || selection.kind === "company-studio") return null;
  if (selection.kind === "agent") {
    const agent = state.agents.find((a) => a.id === selection.agentId);
    if (!agent) return null;
    return whole([spaceScope(agent)]);
  }
  const company = state.companies.find((c) => c.id === selection.companyId);
  if (!company) return null;
  if (selection.departmentId) {
    const department = company.departments.find((d) => d.id === selection.departmentId);
    if (!department) return null;
    return whole([spaceScope(department)]);
  }
  return whole([spaceScope(company), ...company.departments.map(spaceScope)]);
}

/** The first scope saves, all of them are read; none, while any is missing. */
function whole(scopes: (MemoryScope | null)[]): SelectionMemory {
  if (scopes.some((scope) => scope === null)) return { save: null, recall: [] };
  const ready = scopes as MemoryScope[];
  return { save: ready[0], recall: ready };
}

/** The local chat index a selection keeps its chats in, one per agent / company / department. */
export function selectionStoreKey(selection: SpaceSelection): string {
  if (selection.kind === "agents-studio") return "watchman.studio.agents.v1";
  if (selection.kind === "company-studio") return "watchman.studio.company.v1";
  return selection.kind === "agent"
    ? `watchman.chat.agent.${selection.agentId}.v1`
    : `watchman.chat.company.${selection.companyId}.${selection.departmentId ?? "all"}.v1`;
}

/**
 * The conversation id prefix of a selection's chats, so the chats memory holds
 * for it can be picked out of the engine's one list (chatMemory
 * `listMemoryChats`).
 */
export function selectionChatPrefix(selection: SpaceSelection): string {
  if (selection.kind === "agents-studio") return "wstudio-agents-";
  if (selection.kind === "company-studio") return "wstudio-company-";
  return selection.kind === "agent"
    ? `wagent-${selection.agentId}-`
    : `wco-${selection.companyId}-${selection.departmentId ?? "all"}-`;
}

/* ── Pure updates ─────────────────────────────────────────────────────────── */

const clean = (name: string) => name.trim().replace(/\s+/g, " ");

/** An agent needs a base and a name; without either there is nothing to create. */
export function addAgent(
  state: SpacesState,
  draft: { name: string; base: AgentBaseId; instructions?: string },
  now = Date.now(),
): [SpacesState, Agent] | null {
  const name = clean(draft.name);
  if (!name || !isAgentBaseId(draft.base)) return null;
  const agent: Agent = {
    id: newAgentId(),
    name,
    base: draft.base,
    instructions: (draft.instructions ?? "").trim(),
    createdAt: now,
    baseAt: now,
    instructionsAt: now,
  };
  return [{ ...state, agents: [...state.agents, agent] }, agent];
}

/** Each change stamps the time its own field was set; a patch that leaves a field as it was keeps its old time. */
export function updateAgent(
  state: SpacesState,
  id: string,
  patch: Partial<Pick<Agent, "name" | "instructions"> & { base: AgentBaseId }>,
  now = Date.now(),
): SpacesState {
  return {
    ...state,
    agents: state.agents.map((a) => {
      if (a.id !== id) return a;
      const base = patch.base !== undefined && isAgentBaseId(patch.base) ? patch.base : a.base;
      const instructions = patch.instructions !== undefined ? patch.instructions.trim() : a.instructions;
      return {
        ...a,
        ...(patch.name !== undefined && clean(patch.name) ? { name: clean(patch.name) } : {}),
        ...(base !== a.base ? { base, baseAt: now } : {}),
        ...(instructions !== a.instructions ? { instructions, instructionsAt: now } : {}),
      };
    }),
  };
}

export const removeAgent = (state: SpacesState, id: string): SpacesState => ({
  ...state,
  agents: state.agents.filter((a) => a.id !== id),
});

/** Two companies may not share a name, so the list never shows two alike. */
export function companyNameTaken(state: SpacesState, name: string): boolean {
  const wanted = clean(name).toLocaleLowerCase();
  return state.companies.some((c) => c.name.toLocaleLowerCase() === wanted);
}

export function addCompany(state: SpacesState, name: string, now = Date.now()): [SpacesState, Company] | null {
  const label = clean(name);
  if (!label || companyNameTaken(state, label)) return null;
  const company: Company = { id: newCompanyId(), name: label, departments: [], createdAt: now };
  return [{ ...state, companies: [...state.companies, company] }, company];
}

/** Memory is keyed by id, so a rename changes only the label. Refused when blank or taken by another company. */
export function renameCompany(state: SpacesState, id: string, name: string): SpacesState {
  const label = clean(name);
  const wanted = label.toLocaleLowerCase();
  if (!label || state.companies.some((c) => c.id !== id && c.name.toLocaleLowerCase() === wanted)) return state;
  return { ...state, companies: state.companies.map((c) => (c.id === id ? { ...c, name: label } : c)) };
}

export const removeCompany = (state: SpacesState, id: string): SpacesState => ({
  ...state,
  companies: state.companies.filter((c) => c.id !== id),
});

export function addDepartment(
  state: SpacesState,
  companyId: string,
  name: string,
  now = Date.now(),
): [SpacesState, Department] | null {
  const label = clean(name);
  const company = state.companies.find((c) => c.id === companyId);
  if (!label || !company) return null;
  if (company.departments.some((d) => d.name.toLocaleLowerCase() === label.toLocaleLowerCase())) return null;
  const department: Department = { id: newDepartmentId(), name: label, createdAt: now };
  return [
    {
      ...state,
      companies: state.companies.map((c) =>
        c.id === companyId ? { ...c, departments: [...c.departments, department] } : c,
      ),
    },
    department,
  ];
}

/** Departments are keyed by id in memory, so a rename changes only the label. */
export function renameDepartment(state: SpacesState, companyId: string, departmentId: string, name: string): SpacesState {
  const label = clean(name);
  if (!label) return state;
  return {
    ...state,
    companies: state.companies.map((c) =>
      c.id === companyId
        ? { ...c, departments: c.departments.map((d) => (d.id === departmentId ? { ...d, name: label } : d)) }
        : c,
    ),
  };
}

export const removeDepartment = (state: SpacesState, companyId: string, departmentId: string): SpacesState => ({
  ...state,
  companies: state.companies.map((c) =>
    c.id === companyId ? { ...c, departments: c.departments.filter((d) => d.id !== departmentId) } : c,
  ),
});

/** Repairs anything malformed rather than failing: a bad row is dropped, never the whole list. */
export function normalizeSpaces(raw: unknown): SpacesState {
  const r = raw && typeof raw === "object" ? (raw as Partial<Record<keyof SpacesState, unknown>>) : {};
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const rows = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object") : []);
  const memory = (v: unknown) => (isMemoryId(v) ? { memoryId: v } : {});
  const time = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
  return {
    agents: rows(r.agents)
      .filter((a) => str(a.id) && str(a.name))
      .map((a) => {
        const baseAt = time(a.baseAt);
        const instructionsAt = time(a.instructionsAt);
        return {
          id: str(a.id),
          name: str(a.name),
          base: isAgentBaseId(a.base) ? a.base : null,
          instructions: str(a.instructions),
          createdAt: num(a.createdAt),
          ...(baseAt !== null ? { baseAt } : {}),
          ...(instructionsAt !== null ? { instructionsAt } : {}),
          ...memory(a.memoryId),
        };
      }),
    companies: rows(r.companies)
      .filter((c) => str(c.id) && str(c.name))
      .map((c) => ({
        id: str(c.id),
        name: str(c.name),
        createdAt: num(c.createdAt),
        ...memory(c.memoryId),
        departments: rows(c.departments)
          .filter((d) => str(d.id) && str(d.name))
          .map((d) => ({ id: str(d.id), name: str(d.name), createdAt: num(d.createdAt), ...memory(d.memoryId) })),
      })),
  };
}

/** An id the engine mints: `[a-z0-9-]`, at most 64 characters (engine `layout/project_id.rs`). */
export const isMemoryId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z0-9-]{1,64}$/.test(value);

/* ── Persistence ──────────────────────────────────────────────────────────── */

const STORE_KEY = "watchman.spaces.v1";
const CHANGE_EVENT = "watchman:spaces";
let cache: SpacesState | null = null;

export function loadSpaces(): SpacesState {
  if (cache) return cache;
  let raw: unknown = null;
  try {
    const text = localStorage.getItem(STORE_KEY);
    raw = text ? JSON.parse(text) : null;
  } catch {
    raw = null;
  }
  cache = normalizeSpaces(raw);
  return cache;
}

/** Stores the lists; returns the reason when the browser refuses (full or blocked). */
export function saveSpaces(state: SpacesState): string | null {
  cache = state;
  let failure: string | null = null;
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(state));
  } catch (reason) {
    failure = reason instanceof Error ? reason.message : String(reason);
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CHANGE_EVENT));
  return failure;
}

export function subscribeSpaces(listener: () => void) {
  window.addEventListener(CHANGE_EVENT, listener);
  return () => window.removeEventListener(CHANGE_EVENT, listener);
}

/** Tests only: forget the in-memory copy. */
export function resetSpacesCache() {
  cache = null;
}
