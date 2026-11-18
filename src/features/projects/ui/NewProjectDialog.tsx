// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState } from "react";
import { Modal } from "../../../shared/ui/Modal";
import { pickFolders } from "../../../platform/tauri/fs";
import { joinPath, prettyCwd } from "../../../shared/lib/paths";
import { INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON, ConfirmDialog } from "../../team/ui/parts";
import type { NewProjectChoice, NewProjectRequest, OpenProjectRequest } from "../../agent-app/model/agentTools";
import { projectNameProblem } from "../model/newProject";
import { refusedFolder } from "../model/refusedFolder";
import { refusedText } from "../model/startNotice";

/*
 * The owner's yes to a new project (`agentTools.ts` project.create). The agent
 * proposes the name and says what the project is; the owner can change the
 * name and the place, which is theirs from then on (`newProject.ts`). Nothing
 * is made until Create. Closing the card is a No.
 */

export function NewProjectDialog({
  request,
  onAnswer,
}: {
  request: NewProjectRequest;
  onAnswer: (choice: NewProjectChoice | null) => void;
}) {
  const [name, setName] = useState(request.name);
  const [place, setPlace] = useState(request.place);
  const [placeProblem, setPlaceProblem] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const nameProblem = projectNameProblem(name);

  const choosePlace = async () => {
    const [picked] = await pickFolders("Where should new projects go?");
    if (!picked) return;
    const refused = await refusedFolder(picked);
    if (refused) {
      setPlaceProblem(`${picked} is ${refused}. Pick a folder of its own for projects.`);
      return;
    }
    setPlaceProblem(null);
    setPlace(picked);
  };

  const create = async () => {
    setChecking(true);
    const refused = await refusedFolder(place);
    setChecking(false);
    if (refused) {
      setPlaceProblem(`${place} is ${refused}. Pick a folder of its own for projects.`);
      return;
    }
    onAnswer({ name: name.trim(), place });
  };

  return (
    <Modal title="Start a new project?" size="sm" onClose={() => onAnswer(null)}>
      <div className="space-y-3 px-5 pb-5">
        <p className="text-[12.5px] leading-relaxed text-content/65">
          {`The agent in "${request.sessionTitle}" suggests starting this project. If you agree, Watchman makes its folder, sets up version history (git) in it, adds it as a project, and this chat carries on there.`}
        </p>
        {request.summary ? (
          <blockquote className="whitespace-pre-wrap break-words border-l-2 border-content/20 pl-3 text-[12.5px] italic leading-relaxed text-content/80">
            {request.summary}
          </blockquote>
        ) : null}
        <label className="block space-y-1.5">
          <span className="text-[11.5px] text-content/50">Name</span>
          <input
            className={INPUT}
            autoFocus
            value={name}
            aria-invalid={nameProblem != null}
            onChange={(event) => setName(event.target.value)}
          />
          {nameProblem ? <span className="block text-[11.5px] text-red-400">{nameProblem}</span> : null}
        </label>
        <div className="space-y-1.5">
          <span className="text-[11.5px] text-content/50">Projects are kept in</span>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-md bg-content/5 px-2.5 py-1.5 text-[12px] text-content/85" title={place}>
              {prettyCwd(place)}
            </code>
            <button type="button" className={SECONDARY_BUTTON} onClick={() => void choosePlace()}>
              Change…
            </button>
          </div>
          {placeProblem ? (
            <span role="alert" className="block text-[11.5px] text-red-400">
              {placeProblem}
            </span>
          ) : null}
          {!nameProblem ? (
            <span className="block break-all text-[11.5px] text-content/45">
              {`It will be made at ${prettyCwd(joinPath(place, name.trim()))}`}
            </span>
          ) : null}
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className={SECONDARY_BUTTON} onClick={() => onAnswer(null)}>
            Not now
          </button>
          <button
            type="button"
            className={PRIMARY_BUTTON}
            disabled={nameProblem != null || checking}
            onClick={() => void create()}
          >
            Create project
          </button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * A picked folder that can never be added as a project (the Desktop, the home
 * folder, a drive's top): why, and the two ways on (the owner, 2026-11-12):
 * start a new project (a session there, which asks about it and confirms
 * where to work first), or open a project in a folder inside it (the picker
 * opens inside the folder; what is picked becomes the project).
 */
export function RefusedFolderDialog({
  folder,
  place,
  onStartHere,
  onPickSubfolder,
  onClose,
}: {
  folder: string;
  place: string;
  onStartHere: () => void;
  onPickSubfolder: () => void;
  onClose: () => void;
}) {
  return (
    <Modal title="That won't be a project" size="sm" onClose={onClose}>
      <div className="space-y-3 px-5 pb-5">
        <p className="text-[12.5px] leading-relaxed text-content/65">{refusedText(prettyCwd(folder), place)}</p>
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <button type="button" className={SECONDARY_BUTTON} onClick={onClose}>
            Close
          </button>
          <button type="button" className={SECONDARY_BUTTON} onClick={onPickSubfolder}>
            Open a project inside it
          </button>
          <button type="button" className={PRIMARY_BUTTON} onClick={onStartHere}>
            Start a new project
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** An agent says the project already exists in a folder inside where its session started. */
export function OpenProjectDialog({
  request,
  onAnswer,
}: {
  request: OpenProjectRequest;
  onAnswer: (yes: boolean) => void;
}) {
  return (
    <ConfirmDialog
      title="Use this folder as the project?"
      body={`The agent in "${request.sessionTitle}" says the project is already in ${prettyCwd(request.folder)}. If you agree, it is added as a project and this chat carries on there.`}
      confirmLabel="Use it"
      cancelLabel="Not now"
      onConfirm={() => onAnswer(true)}
      onCancel={() => onAnswer(false)}
    />
  );
}
