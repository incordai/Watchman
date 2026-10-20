import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, list, record } from "../../memory/model/memoryEngine";

/*
 * The skills, from the engine's one store (engine `api/skills_api.rs`,
 * `skills/catalog.rs`; routes config/engineApi.ts `memory.skills`): the same
 * list for the composer's skill picker (./skills.ts `loadSkills`) and
 * Settings › Skills (../ui/SkillsPage.tsx), as the rules and guards come from
 * theirs. The catalog is every SKILL.md an agent loads for a project, the
 * engine's built-in skills included, with the ones the owner hid listed last
 * as disabled. Skills added here are the engine's own (`managed`): it writes
 * them to every agent.
 */

export type CatalogScope = "project" | "user" | "builtin";

export interface CatalogSkill {
  name: string;
  description: string;
  /** The SKILL.md, `/`-separated; `builtin:<name>` for a built-in skill. */
  path: string;
  scope: CatalogScope;
  /** Whose folder it came from: `agents`, `claude`, `cursor`, …, `incord` for a built-in. */
  source: string;
  enabled: boolean;
  /** A built-in skill's whole SKILL.md; it has no file to read. */
  body?: string;
}

/** A skill the engine keeps and writes to every agent. */
export interface ManagedSkill {
  slug: string;
  name: string;
  description: string;
  body: string;
  enabled: boolean;
}

export interface SkillStore {
  catalog: CatalogSkill[];
  managed: ManagedSkill[];
}

const str = (value: unknown) => (typeof value === "string" ? value : "");

function parseCatalogSkill(raw: Record<string, unknown>): CatalogSkill | null {
  const name = str(raw.name);
  const path = str(raw.path);
  if (!name || !path) return null;
  const scope: CatalogScope = raw.scope === "builtin" ? "builtin" : raw.scope === "user" ? "user" : "project";
  return {
    name,
    description: str(raw.description),
    path,
    scope,
    source: str(raw.source),
    // Only an explicit false hides a skill.
    enabled: raw.enabled !== false,
    ...(typeof raw.body === "string" ? { body: raw.body } : {}),
  };
}

/** The engine's answer, in its order; entries without a name or path are dropped. */
export function parseSkillStore(body: unknown): SkillStore {
  const raw = record(body);
  return {
    catalog: list(raw.catalog)
      .map(record)
      .map(parseCatalogSkill)
      .filter((s): s is CatalogSkill => s !== null),
    managed: list(raw.managed)
      .map(record)
      .filter((m) => str(m.slug))
      .map((m) => ({
        slug: str(m.slug),
        name: str(m.name) || str(m.slug),
        description: str(m.description),
        body: str(m.body),
        enabled: m.enabled !== false,
      })),
  };
}

/** The catalog for `cwd` (empty: no project) and the engine's own skills. */
export async function fetchSkillStore(cwd: string): Promise<SkillStore> {
  return parseSkillStore(await engineJson(ENGINE_API.memory.skills(cwd)));
}

/**
 * The managed skill a catalog entry is a copy of: the engine writes its skills
 * into the agents' personal folders under their slug.
 */
export function managedFor(skill: CatalogSkill, managed: ManagedSkill[]): ManagedSkill | null {
  if (skill.scope !== "user") return null;
  return managed.find((m) => m.slug === skill.name) ?? null;
}

/** Show or hide one catalog skill; only the engine's record changes. */
export async function setSkillEnabled(path: string, enabled: boolean): Promise<void> {
  await engineJson(ENGINE_API.memory.skillEnable, { json: { path, enabled } });
}

/** Add one engine skill, or replace the one with the same slug; answers its slug. */
export async function addSkill(skill: { name: string; description: string; body: string }): Promise<string> {
  const answer = record(await engineJson(ENGINE_API.memory.skillAdd, { json: skill }));
  return str(answer.slug) || skill.name;
}
