// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type {
  AgentToolsHost,
  NewProjectChoice,
  NewProjectRequest,
  OpenProjectRequest,
} from "../../features/agent-app/model/agentTools";
import { loadProjectsPlace, saveProjectsPlace } from "../../features/projects/model/newProject";
import { engineProjectOf, registerEngineProject } from "../../features/projects/model/engineProjects";
import { createProjectFolder, defaultProjectsPlace, resolveProjectSubfolder } from "../../platform/tauri/fs";

/*
 * The window's side of project.create and project.open (`agentTools.ts`, the
 * owner 2026-11-12): the question to the owner, the folder with `git init` (or
 * the existing subfolder), the project added in the memory engine, and the chat
 * moved into it. Built for `hooks/useOrchestrationHost.ts`, which holds the
 * agent tools' host.
 */

/** The question the owner is being asked: the card in `NewProjectDialog.tsx`. */
export type NewProjectAsk =
  | {
      kind: "new";
      request: NewProjectRequest;
      answer: (choice: NewProjectChoice | null) => void;
    }
  | {
      kind: "open";
      request: OpenProjectRequest;
      answer: (yes: boolean) => void;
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
}: Deps): Pick<
  AgentToolsHost,
  "projectsPlace" | "askNewProject" | "createProject" | "resolveSubfolder" | "askOpenProject" | "joinProject"
> {
  /** One card at a time, settled once; `abort` (the card dismissed) is the owner's no. */
  const ask = <Answer>(
    show: (answer: (value: Answer) => void) => NewProjectAsk,
    signal: AbortSignal,
    no: Answer,
  ): Promise<Answer> => {
    if (pending.current)
      return Promise.reject(
        new Error("The owner is already being asked about another project; try again shortly."),
      );
    pending.current = true;
    return new Promise<Answer>((resolve) => {
      let settled = false;
      const answer = (value: Answer) => {
        if (settled) return;
        settled = true;
        pending.current = false;
        setAsk(null);
        resolve(value);
      };
      signal.addEventListener("abort", () => answer(no));
      setAsk(show(answer));
    });
  };
  return {
    projectsPlace: async () => loadProjectsPlace() ?? (await defaultProjectsPlace()),
    askNewProject: (request, signal) =>
      ask<NewProjectChoice | null>((answer) => ({ kind: "new", request, answer }), signal, null),
    askOpenProject: (request, signal) =>
      ask<boolean>((answer) => ({ kind: "open", request, answer }), signal, false),
    createProject: async (place, name) => {
      const path = await createProjectFolder(place, name);
      // The place the owner agreed to is theirs from now on, asked once.
      saveProjectsPlace(place);
      return path;
    },
    resolveSubfolder: (start, folder) => resolveProjectSubfolder(start, folder),
    joinProject: async (sessionId, path) => {
      let memory: string;
      try {
        // A folder the engine already has (an agent's first write there registers it) is that project: registering
        // it again is refused by the engine, and that refusal is not a failure to report (the live test, 2026-11-18).
        const known = await engineProjectOf(path);
        const outcome = known ? null : await registerEngineProject(path);
        memory = known
          ? "Already a project in memory."
          : outcome?.kind === "registered"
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
