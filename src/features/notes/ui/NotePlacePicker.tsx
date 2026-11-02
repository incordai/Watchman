import { useSyncExternalStore } from "react";
import { loadChatState, subscribeChatState } from "../../chat/model/chatStore";
import { SearchableProjectPicker } from "../../projects/ui/SearchableProjectPicker";
import type { RecentProject } from "../../projects/model/recents";
import { notePlace } from "../notePlace";

const PROJECT = "project";

/**
 * Where the note is kept in memory (`notePlace.ts`), and moving it: a menu of
 * the Chat window's groups (Personal, Office, …) with "Project" while the
 * note is kept in its project, beside the project picker, which shows that
 * project and moves the note to another one (or, for a note in a chat group,
 * into a project). The groups are read live from the Chat window's index.
 * Called by `NoteEditorHeader` (NoteEditorHeader.tsx); calls `notePlace`,
 * `SearchableProjectPicker`, and `onMoveToGroup` / `onMoveToProject` (the
 * note editor's `useNoteSave` moveToGroup / moveToProject).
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
  const value =
    place.kind === "project" ? PROJECT : place.kind === "group" ? place.id : (chat.workspaces[0]?.id ?? "");
  return (
    <>
      <select
        aria-label="Note memory"
        title="Which memory keeps this note"
        value={value}
        onChange={(event) => {
          const next = event.target.value;
          if (next !== PROJECT && next !== value) onMoveToGroup(next);
        }}
        className="h-6.5 max-w-40 rounded-md border-0 bg-transparent px-1.5 text-[12px] text-content/50 outline-none hover:bg-content/5 hover:text-content"
      >
        {place.kind === "project" ? <option value={PROJECT}>Project</option> : null}
        {chat.workspaces.map((group) => (
          <option key={group.id} value={group.id}>
            {group.name}
          </option>
        ))}
      </select>
      <SearchableProjectPicker
        cwd={place.kind === "project" ? place.cwd : "~"}
        recents={recents}
        mode="move"
        railCwd={activeCwd}
        buttonClassName="px-1.5"
        onSelectProject={onMoveToProject}
      />
    </>
  );
}
