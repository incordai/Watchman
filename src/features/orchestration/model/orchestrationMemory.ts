import { OrchEngineError, orchEngine } from "../engine/orchEngine";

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

/** The project's memory for a request, as one block for the lead's planning prompt. */
export async function projectMemoryForPlan(request: string, cwd: string): Promise<ProjectMemory> {
  try {
    const { project, text, problems, sources } = await orchEngine.planContext({ cwd, request });
    const topics = sources?.topics?.filter((id) => typeof id === "string" && id) ?? [];
    return { text: text.trim(), problems, notInProject: false, ...(project ? { found: { project, topics } } : {}) };
  } catch (error) {
    // The engine refuses a folder in no project; it files nothing under
    // `personal` for it, so there is no memory to plan from.
    if (error instanceof OrchEngineError && error.status === 404 && error.message.includes("not_in_project")) {
      return { text: "", problems: [], notInProject: true };
    }
    return { text: "", problems: [`memory: ${error instanceof Error ? error.message : String(error)}`], notInProject: false };
  }
}
