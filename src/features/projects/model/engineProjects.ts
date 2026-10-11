import { ENGINE_API } from "../../../config/engineApi";
import { pathKey } from "../../../shared/lib/paths";
import { engineJson, list, record } from "../../memory/model/memoryEngine";
import { looksLikeProject, normalizeProjectPath, sameProjectPath, type RecentProject } from "./recents";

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
 * Whether `cwd` lies in a project the engine knows: one of a project's
 * folders, or a folder under one. The engine refuses everything else
 * (`not_in_project`, topics' "unknown scope") and files nothing under
 * `personal` for it, so a folder outside every project has no memory at all.
 * Asked by `orchestrationMemory.ts` projectMemoryForPlan before it reads.
 */
export async function engineKnowsFolder(cwd: string): Promise<boolean> {
  const body = record(await engineJson(ENGINE_API.settings.projects));
  const key = pathKey(cwd);
  return list(record(body.settings).projects).some((raw) =>
    list(record(raw).folders).some((folder) => {
      if (typeof folder !== "string" || !folder.trim()) return false;
      const root = pathKey(folder);
      return key === root || key.startsWith(root.endsWith("/") ? root : `${root}/`);
    }),
  );
}

/** The engine's project folders, kept for the next start. */
export async function fetchEngineProjectFolders(): Promise<string[]> {
  const body = record(await engineJson(ENGINE_API.settings.projects));
  const projects = list(record(body.settings).projects).map((raw) => {
    const p = record(raw);
    return { folders: list(p.folders).filter((f): f is string => typeof f === "string") };
  });
  const folders = engineProjectFolders(projects);
  cacheEngineFolders(folders);
  return folders;
}
