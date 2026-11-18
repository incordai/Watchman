// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState } from "react";
import { prettyCwd } from "../../../shared/lib/paths";
import { Modal } from "../../../shared/ui/Modal";
import type { CloseConfirmation } from "../model/closeSession";

export type SessionDeleteChoice = {
  confirmed: boolean;
  deleteWorktree: boolean;
};

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What the owner reads before the X removes a chat: real numbers, what goes, what stays saved. */
function CloseNote({ close }: { close: CloseConfirmation }) {
  const { removal, stays, worktree } = close;
  const claude = stays.claudeFile
    ? {
        present: "In Claude: its own file for this chat is kept.",
        cleaned: "In Claude: its file was already cleaned after memory read it.",
        missing: "In Claude: there is no file for this chat.",
      }[stays.claudeFile]
    : null;
  const held = [
    stays.messages === undefined ? null : count(stays.messages, "message"),
    stays.toolRecords === undefined ? null : count(stays.toolRecords, "tool record"),
  ].filter((part): part is string => part !== null);
  return (
    <div className="flex flex-col gap-3">
      <div data-close-section="removed">
        <p className="font-medium">Will be removed from Watchman</p>
        <p className="mt-1 text-content/75">
          “{close.title}”: {count(removal.messages, "message")}, {count(removal.toolResults, "tool result")},{" "}
          {count(removal.pastedFiles, "pasted file")} and {count(removal.generatedImages, "generated image")}.
        </p>
        {worktree.kind === "clear" ? (
          <p className="mt-1 text-content/75" data-close-worktree="clear">
            Its worktree ({worktree.branch}) will be merged into {worktree.target}
            {worktree.changed ? ` (${count(worktree.changed, "changed file")})` : " (nothing new to merge)"} and
            cleared. Ignored files in it, such as build output or a .env file, are deleted with it.
          </p>
        ) : null}
        {worktree.kind === "leave" ? (
          <p className="mt-1 text-content/75" data-close-worktree="leave">
            Its worktree stays:{" "}
            {worktree.why === "shared"
              ? "another chat uses it."
              : "an agent did not make it, so Watchman does not merge or delete it."}
          </p>
        ) : null}
        {worktree.kind === "blocked" ? (
          <p className="mt-1 text-amber-400" data-close-worktree="blocked">
            {worktree.reason} Nothing can be removed until that is dealt with.
          </p>
        ) : null}
      </div>
      <div data-close-section="stays">
        <p className="font-medium">Stays saved</p>
        <p className="mt-1 text-content/75">
          {held.length ? `In Incord memory: ${held.join(" and ")}.` : "This chat is saved in Incord memory."}
        </p>
        {claude ? <p className="text-content/75">{claude}</p> : null}
      </div>
      <p className="text-content/75">Nothing is removed from Incord memory or from Claude.</p>
    </div>
  );
}

export function DeleteSessionDialog({
  title,
  unusedWorktree,
  close,
  onClose,
}: {
  title: string;
  /** A worktree only this session used, offered for deletion (the right-click Delete). */
  unusedWorktree?: string;
  /** The X's popup: set, the dialog is the close warning and `unusedWorktree` is ignored. */
  close?: CloseConfirmation;
  onClose: (choice: SessionDeleteChoice) => void;
}) {
  const [deleteWorktree, setDeleteWorktree] = useState(false);
  if (close) {
    return (
      <Modal
        title="Remove this chat from Watchman?"
        size="sm"
        // The dialog's own focus goes to its close button unless the header is
        // minimal; the owner's default is Keep.
        minimalHeader
        onClose={() => onClose({ confirmed: false, deleteWorktree: false })}
      >
        <div className="flex flex-col gap-4 p-4 text-[12px]">
          <h3 className="pr-8 text-sm font-semibold">Remove this chat from Watchman?</h3>
          <CloseNote close={close} />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              autoFocus
              onClick={() => onClose({ confirmed: false, deleteWorktree: false })}
              className="rounded-md px-3 py-1.5 hover:bg-content/8 active:scale-[0.97]"
            >
              Keep
            </button>
            <button
              type="button"
              disabled={close.worktree.kind === "blocked"}
              onClick={() => onClose({ confirmed: true, deleteWorktree: false })}
              className="rounded-md bg-red-500/20 px-3 py-1.5 font-medium text-red-400 hover:bg-red-500/30 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-40"
            >
              Remove from Watchman
            </button>
          </div>
        </div>
      </Modal>
    );
  }
  return (
    <Modal
      title="Delete session?"
      size="sm"
      onClose={() => onClose({ confirmed: false, deleteWorktree: false })}
    >
      <div className="flex flex-col gap-4 p-4 text-[12px]">
        <p>“{title}” will be permanently deleted.</p>
        {unusedWorktree ? (
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={deleteWorktree}
              onChange={(e) => setDeleteWorktree(e.target.checked)}
              className="mt-0.5 accent-accent"
            />
            <span>
              Also delete the unused worktree
              <span className="mt-1 block break-all text-[11px] text-content/45">
                {prettyCwd(unusedWorktree)}
              </span>
              <span className="mt-1 block text-[11px] text-content/45">
                The branch is kept. If files have uncommitted changes, the
                worktree stays.
              </span>
            </span>
          </label>
        ) : null}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => onClose({ confirmed: false, deleteWorktree: false })}
            className="rounded-md px-3 py-1.5 hover:bg-content/8 active:scale-[0.97]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onClose({ confirmed: true, deleteWorktree })}
            className="rounded-md bg-red-500/20 px-3 py-1.5 font-medium text-red-400 hover:bg-red-500/30 active:scale-[0.97]"
          >
            Delete session
          </button>
        </div>
      </div>
    </Modal>
  );
}
