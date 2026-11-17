import { OrchEngineError, orchEngine } from "../engine/orchEngine";
import { roadmapStatus, type RoadmapView } from "../../projects/model/roadmapFlow";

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
 */
export async function projectMemoryForPlan(request: string, cwd: string): Promise<ProjectMemory> {
  try {
    const [{ project, text, problems, sources }, roadmap] = await Promise.all([
      orchEngine.planContext({ cwd, request }),
      roadmapStatus(cwd),
    ]);
    const topics = sources?.topics?.filter((id) => typeof id === "string" && id) ?? [];
    // An engine whose plan context already carries the milestone (the same heading) is not repeated.
    const milestone = text.includes(MILESTONE_HEADING) ? "" : nextMilestoneBlock(roadmap);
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

/** The longest milestone text put in front of the lead. */
const MILESTONE_CHARS = 4_000;
/** The heading of the milestone block, by which one already in the engine's plan context is known. */
export const MILESTONE_HEADING = "## The next milestone (docs/ROADMAP.md)";

/**
 * THE NEXT MILESTONE, FOR "ORCHESTRATE THE NEXT MILESTONE" (orchestration-check.md 3.3: orchestration
 * read no roadmap). The milestone the engine names next in `docs/ROADMAP.md` (its roadmap view,
 * `features/projects/model/roadmapFlow.ts`), its text, its independent parts ([`milestonePartsOf`],
 * the engine's `milestone_split::parts_of`), and how to plan them as the orchestration card: what the
 * parts share first, one task per part in parallel, then one task with files ["."] for the checks.
 * "" when the project has no roadmap, it is finished, or the engine did not answer.
 */
export function nextMilestoneBlock(view: RoadmapView | null): string {
  if (!view?.registered || !view.next || view.finished) return "";
  const milestone = view.milestones.find((m) => m.id === view.next);
  if (!milestone) return "";
  const parts = milestonePartsOf(milestone.body);
  const plan = parts.length
    ? [
        `Its parts that do not depend on each other:\n${parts.map((part, i) => `${i + 1}. ${part}`).join("\n")}`,
        'When the request is to build this milestone, plan it as the card: first one task that writes what the parts share (the schema, the API types, the files more than one part reads), then one task per part, each depending on that first task and with files disjoint from the others so they run in parallel, then one last task with files ["."] that depends on every part and runs the project\'s checks and tests.',
      ]
    : [
        'It names no parts. When the request is to build this milestone, plan the tasks the work needs, and end with one task with files ["."] that depends on the others and runs the project\'s checks and tests.',
      ];
  const body = milestone.body.trim().slice(0, MILESTONE_CHARS);
  return [`${MILESTONE_HEADING}: ${milestone.id} ${milestone.title}`.trim(), body, ...plan].join("\n\n");
}

/**
 * The parts a milestone's section names, in order, as the engine reads them (`milestone_split::parts_of`):
 * a `Parts:` line (also `**Parts:**`, `### Parts`, `Independent parts:`) opens a list whose bullets are
 * parts until the first line that is no bullet, each named by what comes before its first `:` or ` - `;
 * a `- Part: name` (or `Part 2: name`) bullet anywhere is a part too. A name is kept once, any case.
 */
export function milestonePartsOf(section: string): string[] {
  const out: string[] = [];
  const push = (name: string) => {
    if (name && !out.some((n) => n.toLowerCase() === name.toLowerCase())) out.push(name);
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
      if (named) push(named);
      else if (inList) push(nameOf(bullet));
    } else if (line) inList = false;
  }
  return out;
}
