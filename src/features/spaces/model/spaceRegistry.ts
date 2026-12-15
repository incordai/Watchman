// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { fetchEngine, list, record } from "../../memory/model/memoryEngine";
import { isMemoryId, type SpaceSelection, type SpacesState } from "./spaces";

/*
 * The engine ids of Watchman's agents, companies and departments.
 *
 * In memory each is a project of its own, which the engine registers and
 * names with an id it mints (`POST /v1/memory/registry/spaces`, engine
 * `api/projects_api.rs` `add_space`). A turn or a search naming any other id
 * never reaches that store, so Watchman registers each item the first time
 * its memory is used and keeps the id (`memoryId`).
 *
 * Names are unique among live siblings, so registering a name the engine
 * already holds (a second window, or a list restored from before) is answered
 * with that space's id rather than a second space.
 */

/** `chat`: a Chat window group (Office, Family, …), its memory apart from Personal (`chat/model/chatGroups.ts`). */
export type SpaceKind = "company" | "department" | "agent" | "chat";

export type RegisteredSpace = { id: string; name: string; kind: string; parentId: string | null };

export class SpaceRegistryError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "SpaceRegistryError";
  }
}

async function call(path: string, json?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetchEngine(path, {
    method: json === undefined ? "GET" : "POST",
    ...(json === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(json) }),
  });
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { status: response.status, body: record(body) };
}

const said = (body: Record<string, unknown>, status: number) =>
  typeof body.error === "string" && body.error ? body.error : `memory engine answered ${status}`;

function toSpace(raw: unknown): RegisteredSpace | null {
  const s = record(raw);
  if (!isMemoryId(s.id) || typeof s.name !== "string" || typeof s.kind !== "string") return null;
  return { id: s.id, name: s.name, kind: s.kind, parentId: isMemoryId(s.parent_id) ? s.parent_id : null };
}

/** Every live company, department and agent the engine holds. */
export async function listSpaces(): Promise<RegisteredSpace[]> {
  const { status, body } = await call(ENGINE_API.registry.spaces);
  if (status < 200 || status >= 300) throw new SpaceRegistryError(said(body, status), status);
  return list(body.spaces)
    .map(toSpace)
    .filter((s): s is RegisteredSpace => s !== null);
}

/** The engine's id for `name`: newly registered, or the live one of that kind and parent already there. */
export async function registerSpace(name: string, kind: SpaceKind, parent?: string): Promise<string> {
  const { status, body } = await call(ENGINE_API.registry.spaces, {
    name,
    kind,
    ...(parent ? { parent } : {}),
  });
  if (status >= 200 && status < 300) {
    const space = toSpace(body.space);
    if (space) return space.id;
    throw new SpaceRegistryError("the memory engine registered it but sent back no id", status);
  }
  if (status === 404 && !body.error) {
    throw new SpaceRegistryError("this memory engine has no registry for agents and companies yet", status);
  }
  const wanted = name.trim().toLocaleLowerCase();
  const existing = (await listSpaces().catch(() => [])).find(
    (s) => s.kind === kind && s.parentId === (parent ?? null) && s.name.trim().toLocaleLowerCase() === wanted,
  );
  if (existing) return existing.id;
  throw new SpaceRegistryError(said(body, status), status);
}

/**
 * `PATCH /v1/memory/registry/spaces/{id}` — renames the space; its id, and so
 * its memory, stays. Kept in step with the name shown, because a later
 * register of the OLD name would otherwise be answered with this space's id
 * (`registerSpace` above). Called by `chat/model/chatGroups.ts`.
 */
export async function renameSpace(id: string, name: string): Promise<void> {
  const response = await fetchEngine(`${ENGINE_API.registry.spaces}/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
  if (response.ok) return;
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  throw new SpaceRegistryError(said(record(body), response.status), response.status);
}

type Register = (name: string, kind: SpaceKind, parent?: string) => Promise<string>;

/** Engine ids minted, by Watchman's own id of the agent, company or department. */
export type MintedIds = ReadonlyMap<string, string>;

/**
 * Registers whatever `selection` saves to or reads that has no engine id yet:
 * the agent; or the company and the department chosen, or every department
 * for the company as a whole. A department's parent is its company, so the
 * company goes first. Empty when nothing was missing.
 */
export async function ensureSelectionIds(
  state: SpacesState,
  selection: SpaceSelection,
  register: Register = registerSpace,
): Promise<MintedIds> {
  const minted = new Map<string, string>();
  if (selection.kind === "agents-studio" || selection.kind === "company-studio") return minted;
  if (selection.kind === "agent") {
    const agent = state.agents.find((a) => a.id === selection.agentId);
    if (agent && !agent.memoryId) minted.set(agent.id, await register(agent.name, "agent"));
    return minted;
  }
  const company = state.companies.find((c) => c.id === selection.companyId);
  if (!company) return minted;
  const wanted = selection.departmentId
    ? company.departments.filter((d) => d.id === selection.departmentId)
    : company.departments;
  if (company.memoryId && wanted.every((d) => d.memoryId)) return minted;
  let companyId = company.memoryId;
  if (!companyId) {
    companyId = await register(company.name, "company");
    minted.set(company.id, companyId);
  }
  for (const department of wanted) {
    if (!department.memoryId) minted.set(department.id, await register(department.name, "department", companyId));
  }
  return minted;
}

/**
 * The ids put on `state` as it is NOW: registering takes a while, and the
 * lists may have changed meanwhile. Only an item still there and still without
 * an id takes one; the same object back when none does.
 */
export function withMintedIds(state: SpacesState, minted: MintedIds): SpacesState {
  if (minted.size === 0) return state;
  let changed = false;
  const take = <T extends { id: string; memoryId?: string }>(item: T): T => {
    const memoryId = minted.get(item.id);
    if (!memoryId || item.memoryId) return item;
    changed = true;
    return { ...item, memoryId };
  };
  const next: SpacesState = {
    agents: state.agents.map(take),
    companies: state.companies.map((c) => ({ ...take(c), departments: c.departments.map(take) })),
  };
  return changed ? next : state;
}
