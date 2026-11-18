// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useRef, useState, useSyncExternalStore } from "react";
import { ChevronDown } from "../../../shared/ui/icons";
import { loadChatState, subscribeChatState } from "../../chat/model/chatStore";
import { looksLikeProject, projectRailItems, type RecentProject } from "../../projects/model/recents";
import { Popover } from "../../../shared/ui/Popover";
import { projectName } from "../../../shared/lib/paths";
import { notePlace } from "../notePlace";

type Tab = "personal" | "projects";

/**
 * The projects a note can move to, in the project rail's own order
 * (`projectRailItems`: pinned, then the rest, and the open folder), with the
 * note's own project first; each once.
 */
export function placeProjects(recents: RecentProject[], activeCwd?: string, current?: string): string[] {
  const rail = projectRailItems(recents, activeCwd && looksLikeProject(activeCwd) ? activeCwd : "").map((r) => r.path);
  const paths = [...(current ? [current] : []), ...rail];
  return paths.filter((path, i) => paths.findIndex((p) => p.toLowerCase() === path.toLowerCase()) === i);
}

/**
 * Where the note is kept in memory (`notePlace.ts`), and moving it: ONE
 * picker with two tabs (the owner, 2026-11-03: "add tabs on the dropdown,
 * Personal and Project … so the user cannot select both"). Personal lists the
 * Chat window's groups (Personal, Work, …); Projects lists the projects. A
 * note is in exactly one place, so choosing one leaves the other. The groups
 * are read live from the Chat window's index. Called by `NoteEditorHeader`
 * (NoteEditorHeader.tsx); calls `onMoveToGroup` / `onMoveToProject` (the note
 * editor's `useNoteSave` moveToGroup / moveToProject).
 */
export function NotePlacePicker({
  sourceCwd,
  chatGroup,
  recents,
  activeCwd,
  onMoveToGroup,
  onMoveToProject,
}: {
  sourceCwd?: string;
  chatGroup?: string;
  recents: RecentProject[];
  activeCwd?: string;
  onMoveToGroup: (group: string) => void;
  onMoveToProject: (path: string) => void;
}) {
  const chat = useSyncExternalStore(subscribeChatState, loadChatState);
  const place = notePlace({ sourceCwd, chatGroup }, chat);
  const groupId = place.kind === "group" ? place.id : place.kind === "personal" ? (chat.workspaces[0]?.id ?? "") : null;
  const label =
    place.kind === "project"
      ? projectName(place.cwd)
      : (chat.workspaces.find((w) => w.id === groupId)?.name ?? "Personal");
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>(place.kind === "project" ? "projects" : "personal");
  const [filter, setFilter] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const projects = placeProjects(recents, activeCwd, place.kind === "project" ? place.cwd : undefined).filter((path) =>
    projectName(path).toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const close = () => {
    setOpen(false);
    setFilter("");
  };
  const tabButton = (id: Tab, text: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === id}
      className={`h-6 flex-1 rounded px-2 text-[12px] ${tab === id ? "bg-content/10 text-content" : "text-content/55 hover:bg-content/5"}`}
      onClick={() => setTab(id)}
    >
      {text}
    </button>
  );
  const item = (key: string, text: string, chosen: boolean, title: string, choose: () => void) => (
    <button
      key={key}
      type="button"
      role="option"
      aria-selected={chosen}
      title={title}
      className={`flex h-7 w-full items-center truncate rounded px-2 text-left text-[12px] ${chosen ? "bg-selection text-content" : "text-content/75 hover:bg-content/8"}`}
      onClick={() => {
        close();
        if (!chosen) choose();
      }}
    >
      {text}
    </button>
  );
  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-label={`Move note to project or chat group (${label})`}
        title="Which memory keeps this note: a chat group or a project"
        aria-haspopup="listbox"
        aria-expanded={open}
        className="flex h-6.5 max-w-48 items-center gap-1 rounded-md px-1.5 text-[12px] text-content/60 hover:bg-content/5 hover:text-content"
        onClick={() => {
          setTab(place.kind === "project" ? "projects" : "personal");
          setOpen((was) => !was);
        }}
      >
        <span className="truncate">{label}</span>
        <ChevronDown className="size-3 shrink-0" strokeWidth={1.75} />
      </button>
      {open ? (
        <Popover anchor={trigger} side="bottom" align="start" width={240} onDismiss={close}>
          <div className="flex flex-col gap-1 p-1">
            <div role="tablist" aria-label="Note memory" className="flex gap-1">
              {tabButton("personal", "Personal")}
              {tabButton("projects", "Projects")}
            </div>
            {tab === "personal" ? (
              <div role="listbox" aria-label="Chat groups" className="flex flex-col">
                {chat.workspaces.map((group) =>
                  item(group.id, group.name, place.kind !== "project" && group.id === groupId, group.name, () =>
                    onMoveToGroup(group.id),
                  ),
                )}
              </div>
            ) : (
              <div aria-label="Project picker" className="flex flex-col gap-1">
                <input
                  type="search"
                  aria-label="Search projects"
                  placeholder="Search projects..."
                  autoFocus
                  spellCheck={false}
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                  className="h-7 rounded border border-content/10 bg-transparent px-2 text-[12px] text-content outline-none placeholder:text-content/35"
                />
                <div role="listbox" aria-label="Projects" className="flex max-h-64 flex-col overflow-y-auto">
                  {projects.map((path) =>
                    item(path, projectName(path), place.kind === "project" && place.cwd === path, path, () =>
                      onMoveToProject(path),
                    ),
                  )}
                  {projects.length === 0 ? <p className="px-2 py-1 text-[12px] text-content/40">No projects</p> : null}
                </div>
              </div>
            )}
          </div>
        </Popover>
      ) : null}
    </>
  );
}
