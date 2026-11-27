// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { OrchEngineError, orchEngine } from "../engine/orchEngine";
import { roadmapStatus, type RoadmapView } from "../../projects/model/roadmapFlow";
import { projectFolderKind, type FolderKind } from "../../../platform/tauri/fs";

/*
 * What the Orchestrator's lead knows before it splits the work: the project as
 * Incord remembers it. Memory is where a project's decisions live, so no plan
 * is made without it. The engine reads it (`POST /v1/orch/plan/context`,
 * orch_api.rs `plan_context`), every part at once and each under its own
 * deadline:
 *
 *   - the last saved session (Incord's own handoff, not an agent's raw log),
 *   - what memory holds on the request, and its topics,
 *   - the owner's brief for the project (about, goals, PRD synopsis, roadmap),
 *   - the auditor's open findings,
 *   - the project's earlier orchestration runs.
 *
 * A part the engine could not read is named in `problems` and the rest still
 * go in. The same block is what the engine plans from when it runs the
 * Orchestrator itself (`engineProposal.ts`).
 */

/**
 * `notInProject`: the folder is in no project the engine knows, so memory has
 * nothing for it and nothing was read. One plain reason in place of an empty
 * block.
 */
export type ProjectMemory = {
  text: string;
  problems: string[];
  notInProject: boolean;
  /**
   * The project the memory was read under and the request's topics, when it
   * was read: App.tsx links the planning session to them (`Session.memoryLink`),
   * so the workers it starts carry the same topics (`sessionMemory.ts`
   * linkedTopicsMemory).
   */
  found?: { project: string; topics: string[] };
};

/**
 * The project's memory for a request, as one block for the lead's planning prompt, with the roadmap's
 * next milestone and its parts after it ([`nextMilestoneBlock`]), read from the engine at the same time.
 *
 * MEMORY ONLY FOR A PROJECT THAT HAS BEEN WORKED ON (the owner, 2026-11-27: "memory has no use until the folder is old
 * and had some code; plan mode does not need memory" for a new one): with no folder (empty, or `~`, the app's no-project
 * placeholder) or a new project's folder (no code of its own, `project_places.rs` is_blank, `kindOf`), nothing is asked
 * and the plan is made from the request alone. An older project is asked; one with nothing saved gets the engine's plain
 * "nothing recorded yet", never an error.
 */
export async function projectMemoryForPlan(
  request: string,
  cwd: string,
  kindOf: (path: string) => Promise<FolderKind> = projectFolderKind,
): Promise<ProjectMemory> {
  const folder = cwd.trim();
  if (!folder || folder === "~") return { text: "", problems: [], notInProject: false };
  // A folder that cannot be judged is asked about, as before: the engine says what it holds.
  const kind = await kindOf(folder).catch(() => null);
  if (kind && kind.kind !== "existing") return { text: "", problems: [], notInProject: false };
  try {
    const [{ project, text, problems, sources }, roadmap] = await Promise.all([
      orchEngine.planContext({ cwd, request }),
      roadmapStatus(cwd),
    ]);
    const topics = sources?.topics?.filter((id) => typeof id === "string" && id) ?? [];
    // ONE SOURCE OF TRUTH: an engine that reads the roadmap itself says so in `sources.milestone` (the next
    // milestone's id, or null when none is open; Inmem `api/orch_api.rs` plan_context, `roadmap_seed.rs`),
    // and its text is then the plan's whole say on it. Only an older engine, without the field, gets this
    // block, in the engine's own words.
    const engineReadsRoadmap = !!sources && Object.prototype.hasOwnProperty.call(sources, "milestone");
    const milestone = engineReadsRoadmap ? "" : nextMilestoneBlock(roadmap);
    const all = [text.trim(), milestone].filter(Boolean).join("\n\n");
    return { text: all, problems, notInProject: false, ...(project ? { found: { project, topics } } : {}) };
  } catch (error) {
    // The engine refuses a folder in no project; it files nothing under
    // `personal` for it, so there is no memory to plan from.
    if (error instanceof OrchEngineError && error.status === 404 && error.message.includes("not_in_project")) {
      return { text: "", problems: [], notInProject: true };
    }
    return { text: "", problems: [`memory: ${error instanceof Error ? error.message : String(error)}`], notInProject: false };
  }
}

/** The heading of the milestone section, the engine's own (Inmem `orchestration/roadmap_seed.rs` `milestone_section`). */
export const MILESTONE_HEADING = "## The roadmap's next milestone";

/**
 * THE NEXT MILESTONE, FOR "ORCHESTRATE THE NEXT MILESTONE" (orchestration-check.md 3.3: orchestration
 * read no roadmap), in the engine's words and format (`roadmap_seed.rs` `milestone_section`), so both
 * planners are told the same: the open roadmap's next milestone (its id, title, status and whole text,
 * from the engine's roadmap view, `features/projects/model/roadmapFlow.ts`), then one line per part with
 * the files it owns and the test it must pass ([`milestoneParts`], the engine's `parts_with_text`).
 * "" when no milestone is open: no roadmap, the setup not done, the roadmap finished, or no answer.
 */
export function nextMilestoneBlock(view: RoadmapView | null): string {
  if (!view?.registered || !view.setupDone || !view.milestones.length || view.finished || !view.next) return "";
  const next = view.milestones.find((m) => m.id === view.next);
  if (!next) return "";
  const named = next.title ? `${next.id} (${next.title})` : next.id;
  const parts = milestoneParts(next.body);
  let out = `${MILESTONE_HEADING}\n${named} [${next.status}]\n${next.body.trim()}\n`;
  if (!parts.length) {
    return `${out}\nIt names no parts: plan its tasks from its text, each with the test it must pass (from docs/VERIFICATION.md).`;
  }
  out +=
    "\nIts parts, one task per part, each owning its files, after one task for what the parts share and before one task that runs the project's checks. Each task carries its part's test; where none is named, write one from docs/VERIFICATION.md:\n";
  for (const part of parts) out += `- ${part.text}\n  test: ${part.test ?? "none named"}\n`;
  return out.trimEnd();
}

/** A milestone's part: its name, its whole bullet (the files it owns and more), and the test its bullet names. */
export type MilestonePart = { name: string; text: string; test: string | null };

/** The words that name a part's test in its bullet (the engine's `TEST_MARKS`), in the order looked for. */
const TEST_MARKS = ["tests:", "test:", "tested by"] as const;

/** The test a part's bullet names: what follows its first test mark, to the end of the bullet. */
function testOf(item: string): string | null {
  const lower = item.toLowerCase();
  let found: { at: number; mark: string } | null = null;
  for (const mark of TEST_MARKS) {
    const at = lower.indexOf(mark);
    if (at >= 0 && (!found || at < found.at)) found = { at, mark };
  }
  if (!found) return null;
  const test = item.slice(found.at + found.mark.length).trim().replace(/[.;]+$/, "").trim();
  return test || null;
}

/** The names of a milestone section's parts ([`milestoneParts`]), as the engine's `milestone_split::parts_of`. */
export function milestonePartsOf(section: string): string[] {
  return milestoneParts(section).map((part) => part.name);
}

/**
 * The parts a milestone's section names, in order, as the engine reads them (`milestone_split::parts_with_text`):
 * a `Parts:` line (also `**Parts:**`, `### Parts`, `Independent parts:`) opens a list whose bullets are
 * parts until the first line that is no bullet, each named by what comes before its first `:` or ` - `;
 * a `- Part: name` (or `Part 2: name`) bullet anywhere is a part too. A name is kept once, any case.
 */
export function milestoneParts(section: string): MilestonePart[] {
  const out: MilestonePart[] = [];
  const push = (name: string, item: string) => {
    if (name && !out.some((p) => p.name.toLowerCase() === name.toLowerCase())) out.push({ name, text: item, test: testOf(item) });
  };
  const nameOf = (item: string) => {
    const ends = [item.indexOf(":"), item.indexOf(" - ")].filter((at) => at >= 0);
    const end = ends.length ? Math.min(...ends) : item.length;
    return item.slice(0, end).trim().replace(/^[*`_]+|[*`_]+$/g, "").trim();
  };
  const partItem = (item: string): string | null => {
    if (item.slice(0, 4).toLowerCase() !== "part") return null;
    const rest = item.slice(4).replace(/^[\d ]+/, "");
    const after = rest.startsWith(":") || rest.startsWith("-") ? rest.slice(1) : null;
    if (after === null) return null;
    return nameOf(after.trim()) || null;
  };
  let inList = false;
  for (const raw of section.split(/\r?\n/)) {
    if (raw.startsWith("## ")) {
      inList = false;
      continue;
    }
    const line = raw.trim();
    const bare = line.replace(/^#+/, "").trim().replace(/^\*+|\*+$/g, "").trim();
    const label = bare.replace(/:+$/, "").trim().toLowerCase();
    if (label === "parts" || label === "independent parts" || label === "parts that do not depend on each other") {
      inList = true;
      continue;
    }
    const bullet = line.startsWith("- ") || line.startsWith("* ") ? line.slice(2).trim() : null;
    if (bullet !== null) {
      const named = partItem(bullet);
      if (named) push(named, bullet);
      else if (inList) push(nameOf(bullet), bullet);
    } else if (line) inList = false;
  }
  return out;
}
