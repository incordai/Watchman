// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, fetchEngine, list, MEMORY_ENGINE_ORIGIN, record } from "../../memory/model/memoryEngine";
// Every folder that becomes a project is made a repository with a first commit, by itself (`projectRepository.ts`).
import "./projectRepository";
import { refusedFolder } from "./refusedFolder";
import {
  loadRecents,
  looksLikeProject,
  normalizeProjectPath,
  onProjectRemembered,
  sameProjectPath,
  type RecentProject,
} from "./recents";

/*
 * Every project the Incord engine knows, for the sidebar's project list.
 *
 * The list used to be only what this machine opened in Watchman (`recents.ts`,
 * capped at 20, and separate per webview origin), so projects the engine
 * captures from any agent never showed. `GET /v1/memory/settings/projects`
 * answers the registry's live code projects as `{id, name, folders[]}`
 * (`projects_view.rs` `read`), the same list the engine files captured work by.
 *
 * The last answer is kept on this machine so the list is whole the moment the
 * app opens: the rail drops a pinned project that is not in the list, and a
 * pin on an engine project must not be lost while the engine is still being
 * asked.
 */

const CACHE_KEY = "watchman.engineProjects.v1";

/**
 * The folder a project is opened by. The sidebar keys a project by one folder;
 * a project with several (a repo and its parent, say) is listed by its first,
 * in the engine's order. Two projects sharing a folder are one entry.
 */
export function engineProjectFolders(projects: readonly { folders: readonly string[] }[]): string[] {
  const out: string[] = [];
  for (const project of projects) {
    const folder = project.folders.map((f) => f.trim()).find(Boolean);
    if (!folder || !looksLikeProject(folder)) continue;
    const path = normalizeProjectPath(folder);
    if (!out.some((seen) => sameProjectPath(seen, path))) out.push(path);
  }
  return out;
}

/**
 * The sidebar's projects: what this machine opened, most recent first, then
 * every engine project it has not, unless the owner archived it here. Engine
 * projects carry `openedAt: 0`, so any opened project stays ahead of them.
 */
export function mergeEngineProjects(
  recents: readonly RecentProject[],
  engineFolders: readonly string[],
  archivedPaths: readonly string[],
): RecentProject[] {
  const merged = [...recents];
  for (const path of engineFolders) {
    if (merged.some((r) => sameProjectPath(r.path, path))) continue;
    if (archivedPaths.some((a) => sameProjectPath(a, path))) continue;
    merged.push({ path, openedAt: 0 });
  }
  return merged;
}

export function loadCachedEngineFolders(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === "string") : [];
  } catch {
    return [];
  }
}

function cacheEngineFolders(folders: readonly string[]) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(folders));
  } catch {
    // Storage unavailable: the list is fetched again next time.
  }
}

/**
 * Whether `cwd` lies in a project the engine knows, by the engine's own rule
 * (`GET /v1/memory/registry/resolve`: the deepest registered root, a git
 * checkout's marker, case-insensitive paths), never a copy of it here. The
 * engine refuses everything else (`not_in_project`) and files nothing under
 * `personal` for it, so a folder outside every project has no memory at all.
 * Asked by `engineProposal.ts` requireEnginePlanning before the engine plans.
 */
export async function engineKnowsFolder(cwd: string): Promise<boolean> {
  return (await resolveFolder(cwd)) !== null;
}

/**
 * The id of the engine project `cwd` lies in, by the same lookup as
 * `engineKnowsFolder`, or null when the engine has it in none. It is the
 * project a session in `cwd` saves its turns to (`sessionMemory.ts`
 * saveSessionTurn, `{ space: link.project }`). Asked by `notes/noteMemory.ts`
 * for a note kept in its project's memory.
 */
export async function engineProjectOf(cwd: string): Promise<string | null> {
  const body = await resolveFolder(cwd);
  if (body === null) return null;
  const id = record(body.binding).project_id;
  if (typeof id === "string" && id) return id;
  throw new Error(`the memory engine answered no project for ${cwd}: ${JSON.stringify(body).slice(0, 200)}`);
}

/**
 * `GET /v1/memory/registry/resolve` for `cwd`: the engine's answer, or null
 * for `not_in_project`; any other failure throws. Read by `engineKnowsFolder`
 * and `engineProjectOf`.
 */
async function resolveFolder(cwd: string): Promise<Record<string, unknown> | null> {
  const response = await fetchEngine(ENGINE_API.registry.resolve(cwd));
  const said = await response.text().catch(() => "");
  if (response.ok) {
    try {
      return record(said ? JSON.parse(said) : null);
    } catch {
      return {};
    }
  }
  if (response.status === 404 && said.includes("not_in_project")) return null;
  throw new Error(`memory engine answered ${response.status}${said ? `: ${said.slice(0, 300)}` : ""}`);
}

/** What registering a folder with the engine came to. */
export type EngineRegistration =
  /** The folder is a project's root now: a new project, or a checkout of one. */
  | { kind: "registered"; project: string; created: boolean }
  /**
   * Not registered: a registered project shares the folder's git history (its
   * root commit). Whether it is that project or a new one is the owner's call,
   * so nothing is chosen for them.
   */
  | { kind: "choose"; candidates: string[] };

/**
 * Make `folder` a project of the engine's (`POST /v1/memory/registry/projects`,
 * what `incord project add` does), so what its sessions do is filed under it
 * and not refused. Called by `sessionMemory.ts` when the engine answers
 * `not_in_project` for a session's folder. The engine names the project after
 * the folder and, for a git checkout, writes its id into the repository's git
 * folder so a second checkout of it joins the same project.
 */
export async function registerEngineProject(folder: string): Promise<EngineRegistration> {
  // Never a project (the owner, 2026-11-12): a drive's top, the home folder,
  // the Desktop, Downloads, Documents and the like (`refusedFolder.ts`).
  const place = await refusedFolder(folder);
  if (place) throw new Error(`${folder} is ${place}, which can't be a project folder`);
  let raw: unknown;
  try {
    raw = await engineJson(ENGINE_API.registry.projects, { json: { folder } });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const already = /already a root of project\s+([A-Za-z0-9_-]+)/i.exec(message);
    if (already?.[1]) {
      return { kind: "registered", project: already[1], created: false };
    }
    throw error;
  }
  const body = record(raw);
  switch (body.outcome) {
    case "created": {
      const id = record(body.project).id;
      if (typeof id === "string" && id) return { kind: "registered", project: id, created: true };
      break;
    }
    case "attached":
      if (typeof body.project_id === "string" && body.project_id)
        return { kind: "registered", project: body.project_id, created: false };
      break;
    case "same_root_commit":
      return {
        kind: "choose",
        candidates: list(body.candidates).filter((id): id is string => typeof id === "string" && id !== ""),
      };
  }
  throw new Error(`the memory engine answered an unknown registration: ${JSON.stringify(body).slice(0, 200)}`);
}

/** Folders registered with the engine this run, so opening a project again sends nothing. */
const registeredThisRun = new Set<string>();
/** Folders actively being removed so concurrent polls never resurrect them. */
const removedThisRun = new Set<string>();
/** Listeners notified immediately when a project is removed so React sidebar lists drop it at once. */
const removedListeners = new Set<(folder: string) => void>();

export function subscribeEngineProjectRemoved(listener: (folder: string) => void): () => void {
  removedListeners.add(listener);
  return () => {
    removedListeners.delete(listener);
  };
}

/**
 * EVERY PROJECT ADDED IN WATCHMAN IS THE ENGINE'S TOO (the Mac, 2026-11-20: table-pool was added in Watchman, the
 * engine knew no project, so the auditor and the proxy were never added for it). Each folder added or opened as a
 * project (`recents.ts` rememberProject) is registered once a run; the engine then adds it to the auditor and the
 * proxy, switched off (Inmem `watch_projects.rs`). A folder that shares another project's git history is left for the
 * owner to choose ("choose"); a failed call is tried again the next time the project is opened.
 */
function registerRemembered(folder: string): void {
  const key = normalizeProjectPath(folder);
  removedThisRun.delete(key);
  if (registeredThisRun.has(key) || !looksLikeProject(folder)) return;
  registeredThisRun.add(key);
  registerEngineProject(folder).catch((error: unknown) => {
    registeredThisRun.delete(key);
    console.debug("[watchman] could not register the project with the memory engine", folder, error);
  });
}
onProjectRemembered(registerRemembered);

/**
 * Strip a project's Proxy brief & Auditor folder in Inmem WITHOUT deleting its archived memory DB
 * (used when the owner archives/removes a project from the sidebar so automations stop immediately).
 */
export async function removeEngineProjectAutomations(folder: string): Promise<void> {
  const normalized = normalizeProjectPath(folder);
  try {
    await engineJson(ENGINE_API.registry.removeProject, {
      json: { path: normalized, automations_only: true },
    });
  } catch {
    // Engine offline or older build — local builtin setups are still cleaned.
  }
}

/**
 * Permanently remove a project from the local Inmem engine by folder path:
 * retires it from the registry, releases all open DB locks, writes a max-compression
 * `.tar.zst` backup in `<data>/backups/removed-projects/`, and deletes its data folder
 * so it is never locked on disk and never auto-reappears in the sidebar.
 */
export async function removeEngineProject(folder: string): Promise<void> {
  const normalized = normalizeProjectPath(folder);
  registeredThisRun.delete(normalized);
  removedThisRun.add(normalized);
  cacheEngineFolders(
    loadCachedEngineFolders().filter((cached) => !sameProjectPath(cached, normalized)),
  );
  for (const listener of removedListeners) {
    try {
      listener(normalized);
    } catch {
      // Ignore subscriber errors so engine cleanup always runs.
    }
  }
  try {
    await engineJson(ENGINE_API.registry.removeProject, { json: { path: normalized } });
    return;
  } catch {
    // Fallback for older inmem builds without /registry/projects/remove:
    // drop the matching project via generation-checked POST /v1/memory/settings/projects.
  }
  try {
    const raw = record(await engineJson(ENGINE_API.settings.projects));
    const generation = typeof raw.generation === "string" ? raw.generation : "";
    const projects = list(record(raw.settings).projects);
    const filtered = projects.filter((entry) => {
      const folders = list(record(entry).folders).filter((f): f is string => typeof f === "string");
      return !folders.some((f) => sameProjectPath(f, normalized));
    });
    if (generation && filtered.length < projects.length) {
      await engineJson(ENGINE_API.settings.projects, {
        json: { projects: filtered, generation },
      });
    }
  } catch {
    // Engine offline — local Watchman state is already cleaned.
  }
}

/** The engine's project folders, kept for the next start. */
export async function fetchEngineProjectFolders(): Promise<string[]> {
  const body = record(await engineJson(ENGINE_API.settings.projects));
  const projects = list(record(body.settings).projects).map((raw) => {
    const p = record(raw);
    return { folders: list(p.folders).filter((f): f is string => typeof f === "string") };
  });
  const folders = engineProjectFolders(projects).filter(
    (folder) => ![...removedThisRun].some((removed) => sameProjectPath(folder, removed)),
  );
  cacheEngineFolders(folders);
  // A project this machine lists that the engine does not know (added before Watchman registered what it adds) is
  // registered now, so the engine adds it to the auditor and the proxy too (the listener above).
  for (const recent of loadRecents()) {
    if (looksLikeProject(recent.path) && !folders.some((folder) => sameProjectPath(folder, recent.path))) {
      registerRemembered(recent.path);
    }
  }
  return folders;
}

/** The owner-stream event the engine announces a newly registered project with (engine `resolve.rs` PROJECT_EVENT). */
export const ENGINE_PROJECT_EVENT = "project";

/**
 * Calls `onAdded` with the project's folder each time the engine registers a new project, however it came (an
 * agent's first write in a new folder, a setup, another window), so the sidebar lists it at once rather than at
 * the next start (the live test, 2026-11-18). The stream reconnects by itself when the engine restarts. Returns
 * the unsubscribe; nothing is listened to where the window has no EventSource.
 */
export function subscribeEngineProjects(onAdded: (folder: string) => void): () => void {
  if (typeof EventSource === "undefined") return () => undefined;
  const stream = new EventSource(`${MEMORY_ENGINE_ORIGIN}${ENGINE_API.owner.stream}`);
  const listener = (event: Event) => {
    const data = (event as MessageEvent<string>).data;
    try {
      const folder = record(JSON.parse(data)).folder;
      if (typeof folder === "string" && folder.trim()) onAdded(folder);
    } catch {
      // Not this event's shape: nothing to add.
    }
  };
  stream.addEventListener(ENGINE_PROJECT_EVENT, listener);
  return () => {
    stream.removeEventListener(ENGINE_PROJECT_EVENT, listener);
    stream.close();
  };
}
