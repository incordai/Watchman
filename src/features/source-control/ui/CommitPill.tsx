// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useRef, useState } from "react";
import { Popover } from "../../../shared/ui/Popover";
import { Check, ChevronDown, CloudUpload, GitCommit, Plus } from "../../../shared/ui/icons";
import type { Block } from "../../sessions/model/session";
import { useSessionGitActions } from "../hooks/useSessionGitActions";
import {
  gitActionDescription,
  gitActionLabel,
  gitActionMessage,
  gitActionPrompt,
  gitOffers,
  loadLastGitAction,
  saveLastGitAction,
  type GitAction,
} from "../model/sessionGitActions";

const ICON: Record<GitAction, typeof GitCommit> = {
  stage: Plus,
  commit: GitCommit,
  "commit-push": CloudUpload,
  push: CloudUpload,
};

/**
 * The commit pill above a session's composer (`sessionGitActions.ts`): a
 * split button whose main half runs the next git step for the session's own
 * changes — the one picked last time when it still applies — and whose
 * chevron lists the others. Hidden while the session works, has messages
 * queued, or has nothing of its own to commit or push. Called by
 * `SessionPane.tsx`; calls `useSessionGitActions`, `gitOffers`, and `onRun`
 * with the short message the transcript shows and the full prompt the agent
 * receives (`gitActionMessage`, `gitActionPrompt`).
 */
export function CommitPill({
  blocks,
  cwd,
  enabled,
  onRun,
}: {
  blocks: readonly Block[];
  cwd: string;
  /** Idle, on screen, and able to take a turn now. */
  enabled: boolean;
  /** Starts the turn; false when the session turned it down. */
  onRun: (message: string, prompt: string) => boolean | void;
}) {
  const { state, paths } = useSessionGitActions(blocks, cwd, enabled);
  const [last, setLast] = useState<GitAction>(loadLastGitAction);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const offers = enabled ? gitOffers(state, last) : [];
  const current = offers[0];
  if (!current) return null;

  const run = (action: GitAction) => {
    setOpen(false);
    if (onRun(gitActionMessage(action), gitActionPrompt(action, paths)) === false) return;
    saveLastGitAction(action);
    if (action !== "push") setLast(action);
  };
  const Icon = ICON[current];

  return (
    <div className="mb-2 flex justify-end" data-commit-pill>
      <div
        ref={root}
        className="flex h-7 items-center overflow-hidden rounded-full border border-content/15 bg-background-base/80 text-[12px] text-content shadow-sm backdrop-blur"
      >
        <button
          type="button"
          title={gitActionDescription(current)}
          onClick={() => run(current)}
          className="flex h-full items-center gap-1.5 pl-2.5 pr-2 hover:bg-content/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          <Icon className="size-3.5" strokeWidth={1.75} />
          <span>{gitActionLabel(current)}</span>
        </button>
        {offers.length > 1 ? (
          <button
            type="button"
            aria-label="More git actions"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
            className="flex h-full items-center border-l border-content/15 px-1.5 hover:bg-content/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          >
            <ChevronDown className={`size-3 text-content/60 ${open ? "rotate-180" : ""}`} strokeWidth={1.75} />
          </button>
        ) : null}
      </div>
      {open ? (
        <Popover
          anchor={root}
          side="top"
          align="end"
          width={260}
          autoFocus
          onDismiss={() => setOpen(false)}
          role="menu"
          aria-label="Git actions"
          className="p-1"
        >
          {offers.map((action) => {
            const ActionIcon = ICON[action];
            return (
              <button
                key={action}
                type="button"
                role="menuitem"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => run(action)}
                className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left text-content hover:bg-content/5"
              >
                <ActionIcon className="mt-0.5 size-3.5 shrink-0 text-content/70" strokeWidth={1.75} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-medium leading-5">{gitActionLabel(action)}</span>
                  <span className="mt-0.5 block text-[11px] leading-4 text-content/50">
                    {gitActionDescription(action)}
                  </span>
                </span>
                {action === current ? <Check className="mt-1 size-3 shrink-0 text-content/60" strokeWidth={2} /> : null}
              </button>
            );
          })}
        </Popover>
      ) : null}
    </div>
  );
}
