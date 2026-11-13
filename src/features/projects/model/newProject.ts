/*
 * A NEW PROJECT'S START (the owner, 2026-11-12). With no project open there was
 * no way to start one: the memory engine never makes a project by itself (a
 * project exists only when its folder is added), so the start is the owner's.
 * The owner starts a session with no project (or picks a place that can never
 * be one: `projectPlaces.ts`); its agent asks the product questions and
 * proposes a name (`newProjectInstructions`); on the owner's OK
 * (`NewProjectDialog.tsx`) Watchman makes the folder in the owner's projects
 * place, runs `git init`, adds it as a project and the chat continues in it
 * (`agentTools.ts` project.create, `project_places.rs`). What the engine then
 * requires before code (documents, the principles starter, an approved
 * layout) is the engine's own gate, not this file's.
 */

const PLACE_KEY = "watchman.projectsPlace";

/** The most characters a project's folder name may have (`project_places.rs` NAME_MAX). */
export const PROJECT_NAME_MAX = 60;

const RESERVED = new Set([
  "con",
  "prn",
  "aux",
  "nul",
  ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`),
]);

/**
 * Why `name` can't be a new project's folder name, or null: one plain name
 * that is valid on Windows, macOS and Linux alike, which Rust checks again
 * (`project_places.rs` valid_project_name) before anything is made.
 */
export function projectNameProblem(name: string): string | null {
  const text = name.trim();
  if (!text) return "The project needs a name.";
  if ([...text].length > PROJECT_NAME_MAX) return `The name must be at most ${PROJECT_NAME_MAX} characters.`;
  const bad = [...text].find((char) => !/^[\p{L}\p{N} _.-]$/u.test(char));
  if (bad !== undefined)
    return `The name can hold letters, numbers, spaces, - _ and . only; ${JSON.stringify(bad)} is not allowed.`;
  if (/^[.-]/.test(text) || /[. ]$/.test(text)) return "The name can't start with . or - or end with . or a space.";
  const stem = text.split(".")[0].trimEnd().toLowerCase();
  if (RESERVED.has(stem)) return `${text} is a name Windows keeps for itself; pick another.`;
  return null;
}

/** The folder the owner picked for new projects, or null until they pick one. */
export function loadProjectsPlace(): string | null {
  try {
    const value = localStorage.getItem(PLACE_KEY);
    return value && value.trim() ? value : null;
  } catch {
    return null;
  }
}

export function saveProjectsPlace(place: string): void {
  try {
    localStorage.setItem(PLACE_KEY, place);
  } catch {
    // Storage unavailable: the owner is asked again next time, with the default.
  }
}

/**
 * What a session with no project folder is told, with Watchman's tools
 * (`useSubmitSession.ts`): to ask the product questions, propose a name, and
 * call project.create on the owner's agreement; and to write nothing before.
 * `cli` is the shell-ready `<watchman> app` prefix.
 */
export function newProjectInstructions(cli: string): string {
  return [
    "<new_project>",
    "This session started in a folder that is no project (the home folder, a drive, the Desktop or Downloads, say), so the work is new until you confirm where it will be done. Write no code or files in this folder. First find out what the owner wants:",
    "1. If a project already exists in a folder inside this one and the work belongs to it, run `" +
      `${cli} project.open {"folder":"<that folder>"}` +
      "`. Watchman asks the owner to agree, adds that folder as the project, and this chat continues there from your next turn.",
    "2. Otherwise it is a new project. Ask your product questions first, a few at a time: what it is for, who uses it, what it must do first, anything it must not do. Do not write code, files or run a build yet.",
    "3. Propose a short project name (letters, numbers, - and _) and say what the project is in one line.",
    "4. When the owner agrees to the name, first save what they told you (what it is for, who uses it, the first features, what it must not do, the name) to your Incord memory session record as decisions: the next turn is a fresh conversation in the project folder and reads memory, not this thread.",
    `5. Then run \`${cli} project.create {"name":"<name>","summary":"<one line>"}\`. Watchman asks the owner to confirm (they can change the name and where projects are kept), makes the folder, starts git in it and adds it as a project. This chat continues in that folder from your next turn; the answer gives its path. Nothing is made unless the owner says yes, and a refusal means ask what they want changed.`,
    "If the owner is not starting or continuing a project, help as usual, and write no files in this folder.",
    "</new_project>",
  ].join("\n");
}
