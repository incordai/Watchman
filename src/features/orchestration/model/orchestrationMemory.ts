import { ENGINE_API } from "../../../config/engineApi";
import { recallKnown, topicContext } from "../../chat/model/researchMemory";
import { fetchEngine, record } from "../../memory/model/memoryEngine";
import { fetchFindings, OPEN_FINDING_STATUSES, type Finding } from "../../memory/model/ownerConsole";
import { fetchProxyConfig, sameProject, type ProxyBrief } from "../../memory/model/proxy";
import { engineKnowsFolder } from "../../projects/model/engineProjects";

/*
 * What the Orchestrator's lead knows before it splits the work: the project as
 * Incord remembers it. Memory is where a project's decisions live, so no plan
 * is made without it:
 *
 *   - the last saved session (Incord's own handoff, not an agent's raw log),
 *   - what memory holds on the request, and its topics when the engine has them,
 *   - the owner's brief for the project (about, goals, PRD synopsis, roadmap),
 *   - the auditor's open findings.
 *
 * Each part is read on its own; one that fails is named in `problems` and the
 * rest still go in.
 */

const HANDOFF_CHARS = 4_000;
const BRIEF_FIELD_CHARS = 1_500;
const FINDINGS_SHOWN = 10;
const FINDING_TEXT_CHARS = 300;

/**
 * `notInProject`: the folder is in no project the engine knows, so memory has
 * nothing for it and nothing was read. One plain reason in place of five
 * reads that each fail or come back empty in their own way.
 */
export type ProjectMemory = { text: string; problems: string[]; notInProject: boolean };

async function lastHandoff(cwd: string): Promise<string> {
  const response = await fetchEngine(ENGINE_API.memory.handoff(cwd));
  if (!response.ok) throw new Error(`memory engine answered ${response.status}`);
  const handoff = record(record(await response.json()).handoff);
  return typeof handoff.text === "string" ? handoff.text.trim().slice(0, HANDOFF_CHARS) : "";
}

export function briefSection(brief: ProxyBrief, mode: string): string {
  const cut = (s: string) => s.trim().slice(0, BRIEF_FIELD_CHARS);
  const open = brief.roadmap.filter((item) => item.status !== "done");
  return [
    brief.about.trim() ? `About: ${cut(brief.about)}` : "",
    brief.goals.trim() ? `Goals: ${cut(brief.goals)}` : "",
    brief.synopsis.trim() ? `Product (PRD synopsis): ${cut(brief.synopsis)}` : "",
    open.length ? `Roadmap, not done:\n${open.map((i) => `- [${i.status}] ${i.title}${i.note ? ` — ${i.note}` : ""}`).join("\n")}` : "",
    `The owner's proxy is set to "${mode}" for decisions.`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function findingsSection(findings: Finding[]): string {
  return findings
    .filter((f) => OPEN_FINDING_STATUSES.includes(f.status))
    .sort((a, b) => b.severity - a.severity)
    .slice(0, FINDINGS_SHOWN)
    .map((f) => {
      const latest = f.rounds[f.rounds.length - 1];
      const said = latest?.text.replace(/\s+/g, " ").trim().slice(0, FINDING_TEXT_CHARS) ?? "";
      return `- [${f.status}, severity ${f.severity}] ${f.file}${f.symbol ? ` ${f.symbol}` : ""} (${f.category})${said ? `: ${said}` : ""}`;
    })
    .join("\n");
}

/** The project's memory for a request, as one block for the lead's planning prompt. */
export async function projectMemoryForPlan(request: string, cwd: string): Promise<ProjectMemory> {
  // A folder in no project has no memory: say so once, rather than read five
  // parts that answer "unknown scope", nothing, or (before the engine fixed
  // it) another project's handoff. If the check itself fails, read anyway;
  // each part then names its own failure.
  const registered = await engineKnowsFolder(cwd).catch(() => true);
  if (!registered) return { text: "", problems: [], notInProject: true };
  // Each part settles on its own; problems are listed in this fixed order.
  const failed: (string | undefined)[] = [];
  const read = <T,>(slot: number, what: string, job: Promise<T>, empty: T) =>
    job.catch((e: unknown) => {
      failed[slot] = `${what}: ${e instanceof Error ? e.message : String(e)}`;
      return empty;
    });

  const [handoff, known, topics, proxy, findings] = await Promise.all([
    read(0, "the last saved session", lastHandoff(cwd), ""),
    read(1, "memory", recallKnown(request, { kind: "project", cwd }), [] as string[]),
    read(2, "topics", topicContext(request, cwd), [] as string[]),
    read(3, "the owner's brief", fetchProxyConfig(), null),
    read(4, "the auditor's findings", fetchFindings(cwd), [] as Finding[]),
  ]);
  const problems = failed.filter((p): p is string => p !== undefined);
  const brief = proxy?.briefs.find((b) => sameProject(b.project, cwd));
  const auditor = findingsSection(findings);

  const sections = [
    handoff ? `## Last saved session (Incord's handoff)\n${handoff}` : "",
    known.length || topics.length ? `## What memory holds on this request\n${[...topics, ...known].join("\n")}` : "",
    brief && proxy ? `## The owner's brief for this project\n${briefSection(brief, proxy.mode)}` : "",
    auditor ? `## The auditor's open findings\n${auditor}` : "",
  ].filter(Boolean);
  return { text: sections.join("\n\n"), problems, notInProject: false };
}
