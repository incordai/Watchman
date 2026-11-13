import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type {
  AgentToolsHost,
  NewProjectChoice,
  NewProjectRequest,
} from "../../features/agent-app/model/agentTools";
import { loadProjectsPlace, saveProjectsPlace } from "../../features/projects/model/newProject";
import { registerEngineProject } from "../../features/projects/model/engineProjects";
import { createProjectFolder, defaultProjectsPlace } from "../../platform/tauri/fs";

/*
 * The window's side of project.create (`agentTools.ts`, the owner 2026-11-12):
 * the question to the owner, the folder with `git init`, the project added in
 * the memory engine, and the chat moved into it. Built for
 * `hooks/useOrchestrationHost.ts`, which holds the agent tools' host.
 */

/** The new project the owner is being asked about: the card in `NewProjectDialog.tsx`. */
export type NewProjectAsk = {
  request: NewProjectRequest;
  answer: (choice: NewProjectChoice | null) => void;
};

type Deps = {
  /** True while a card is up: a second request is refused, not queued behind a card the owner may not have seen. */
  pending: MutableRefObject<boolean>;
  setAsk: Dispatch<SetStateAction<NewProjectAsk | null>>;
  /** Moves the session into the new folder and puts it on the rail (`App.tsx` onProjectCreated). */
  onProjectCreated: (sessionId: string, path: string) => void;
};

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function newProjectHost({
  pending,
  setAsk,
  onProjectCreated,
}: Deps): Pick<AgentToolsHost, "projectsPlace" | "askNewProject" | "createProject" | "joinProject"> {
  return {
    projectsPlace: async () => loadProjectsPlace() ?? (await defaultProjectsPlace()),
    askNewProject: (request, signal) => {
      if (pending.current)
        return Promise.reject(
          new Error("The owner is already being asked about another new project; try again shortly."),
        );
      pending.current = true;
      return new Promise<NewProjectChoice | null>((resolve) => {
        let settled = false;
        const answer = (choice: NewProjectChoice | null) => {
          if (settled) return;
          settled = true;
          pending.current = false;
          setAsk(null);
          resolve(choice);
        };
        signal.addEventListener("abort", () => answer(null));
        setAsk({ request, answer });
      });
    },
    createProject: async (place, name) => {
      const path = await createProjectFolder(place, name);
      // The place the owner agreed to is theirs from now on, asked once.
      saveProjectsPlace(place);
      return path;
    },
    joinProject: async (sessionId, path) => {
      let memory: string;
      try {
        const outcome = await registerEngineProject(path);
        memory =
          outcome.kind === "registered"
            ? "Added to memory as a project."
            : "Memory has a project with this folder's git history and needs the owner to say whether this is it or a new one.";
      } catch (error) {
        memory = `Memory could not add it yet (${messageOf(error)}); it is added when the next turn starts.`;
      }
      onProjectCreated(sessionId, path);
      return { memory };
    },
  };
}
