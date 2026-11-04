import { useState } from "react";
import { prettyCwd } from "../../../shared/lib/paths";
import { Modal } from "../../../shared/ui/Modal";
import type { CloseConfirmation } from "../model/closeSession";

export type SessionDeleteChoice = {
  confirmed: boolean;
  deleteWorktree: boolean;
};

/** What the owner is told when the X asks first; the buttons are Keep and Stop and close. */
function CloseWarnings({ close }: { close: CloseConfirmation }) {
  return (
    <div className="flex flex-col gap-2">
      <p>“{close.title}” will be closed and removed from Watchman. Memory is not changed.</p>
      {close.agentWorking ? <p data-close-note="agent">Its agent is working. It will be stopped first.</p> : null}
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
        title="Close this chat?"
        size="sm"
        onClose={() => onClose({ confirmed: false, deleteWorktree: false })}
      >
        <div className="flex flex-col gap-4 p-4 text-[12px]">
          <CloseWarnings close={close} />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => onClose({ confirmed: false, deleteWorktree: false })}
              className="rounded-md px-3 py-1.5 hover:bg-content/8 active:scale-[0.97]"
            >
              Keep
            </button>
            <button
              type="button"
              onClick={() => onClose({ confirmed: true, deleteWorktree: false })}
              className="rounded-md bg-red-500/20 px-3 py-1.5 font-medium text-red-400 hover:bg-red-500/30 active:scale-[0.97]"
            >
              {close.agentWorking ? "Stop and close" : "Close chat"}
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
