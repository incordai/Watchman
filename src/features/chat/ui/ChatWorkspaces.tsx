// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useRef, useState } from "react";
import { Popover } from "../../../shared/ui/Popover";
import { Check, ChevronDown, Pencil, Plus, Trash2 } from "../../../shared/ui/icons";
import type { Workspace } from "../model/chatStore";
import { InlineName, ROW_ACTION } from "./ChatSidebar";

/**
 * The Chat window's workspace picker ("Personal ▾"), in its top bar before
 * the chat tabs (the owner, 2026-10-28: the scope picker belongs on top, as
 * the session window keeps its group there). It was the chat list's first
 * row (`ChatSidebar.tsx`); the menu is the same: switch, rename, remove, add.
 * Drawn by `ChatPage.tsx` into the bar's slot (`chatTopBar.ts`), the Chat
 * window's only: an agent or company has no workspaces of its own.
 */
export function ChatWorkspaces({
  workspaces,
  activeWorkspaceId,
  onSelect,
  onAdd,
  onRename,
  onRemove,
}: {
  workspaces: Workspace[];
  activeWorkspaceId: string;
  onSelect: (id: string) => void;
  onAdd: (name: string) => void;
  onRename: (id: string, name: string) => void;
  onRemove: (id: string) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const active = workspaces.find((w) => w.id === activeWorkspaceId) ?? workspaces[0];

  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-label={`Workspace: ${active?.name ?? "Workspace"}`}
        onClick={() => setMenuOpen((open) => !open)}
        data-tauri-drag-region="false"
        className="ml-1 flex h-7 max-w-40 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[12px] font-medium text-content/85 hover:bg-content/5 hover:text-content"
      >
        <span className="min-w-0 truncate">{active?.name ?? "Workspace"}</span>
        <ChevronDown className="size-3.5 shrink-0 text-content/50" />
      </button>

      {menuOpen ? (
        <Popover
          anchor={anchor}
          side="bottom"
          align="start"
          gap={4}
          width={240}
          role="menu"
          aria-label="Workspaces"
          onDismiss={() => {
            setMenuOpen(false);
            setAdding(false);
            setRenaming(null);
          }}
          className="p-1"
        >
          {workspaces.map((w) => (
            <div key={w.id} className="group/ws flex items-center gap-1">
              {renaming === w.id ? (
                <div className="flex flex-1 p-0.5">
                  <InlineName
                    value={w.name}
                    onDone={(next) => {
                      setRenaming(null);
                      if (next !== null && next.trim()) onRename(w.id, next.trim());
                    }}
                  />
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={w.id === activeWorkspaceId}
                    onClick={() => {
                      onSelect(w.id);
                      setMenuOpen(false);
                    }}
                    className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left text-[12.5px] text-content/80 hover:bg-content/5 hover:text-content"
                  >
                    <span className="grid size-4 place-items-center">
                      {w.id === activeWorkspaceId ? <Check className="size-3.5" /> : null}
                    </span>
                    <span className="truncate">{w.name}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Rename workspace ${w.name}`}
                    onClick={() => setRenaming(w.id)}
                    className={`${ROW_ACTION} opacity-0 group-hover/ws:opacity-100 focus-visible:opacity-100`}
                  >
                    <Pencil className="size-3.5" />
                  </button>
                  {/* Personal, the first, is the owner's own chat memory: renamed, never removed. */}
                  {w.id !== workspaces[0]?.id ? (
                    <button
                      type="button"
                      aria-label={`Remove workspace ${w.name}`}
                      onClick={() => onRemove(w.id)}
                      className={`${ROW_ACTION} opacity-0 group-hover/ws:opacity-100 focus-visible:opacity-100`}
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  ) : null}
                </>
              )}
            </div>
          ))}
          <div className="my-1 border-t border-stroke" />
          {adding ? (
            <div className="flex p-0.5">
              <InlineName
                value=""
                onDone={(next) => {
                  setAdding(false);
                  if (next !== null && next.trim()) {
                    onAdd(next.trim());
                    setMenuOpen(false);
                  }
                }}
              />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setAdding(true)}
              className="flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[12.5px] text-content/70 hover:bg-content/5 hover:text-content"
            >
              <Plus className="size-3.5" />
              New workspace
            </button>
          )}
        </Popover>
      ) : null}
    </>
  );
}
