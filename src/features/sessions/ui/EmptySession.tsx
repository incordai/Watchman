// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useSyncExternalStore } from "react";
import { basename } from "../../../platform/tauri/fs";
import { projectKey } from "../../../shared/lib/paths";
import { looksLikeProject } from "../../projects/model/recents";
import {
  loadTabGroupLabels,
  resolveTabGroupLabel,
  subscribeTabGroupLabels,
} from "../../workspace/model/tabGroups";
import {
  loadGridArcadeEnabled,
  subscribeGridArcadeEnabled,
} from "../../settings/model/settings";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { TerminalGridBackground } from "../../terminal/ui/TerminalGridBackground";
import { OrchestratorIntro } from "../../explain/ui/OrchestratorIntro";
import {
  closeGameWindow,
  isGameWindowOpen,
  subscribeGameWindow,
} from "../../game-window/model/gameWindow";

type Props = {
  cwd: string;
  /** The session shown; its tab names the game while one is played here. */
  sessionId?: string;
  hasChatBackground?: boolean;
};

/**
 * Stands where the strip was while the game window is open
 * (`game-window/model/gameWindow.ts`), so the same game never runs twice.
 */
function GameWindowNote() {
  return (
    <div
      data-game-window-note
      className="pointer-events-none absolute inset-x-0 top-0 z-0 flex h-16 items-center justify-center gap-2 font-mono text-[11px] tracking-[0.14em] text-content/40"
    >
      <span>playing in its own window</span>
      <span className="text-content/25">·</span>
      <button
        type="button"
        onClick={() => {
          void closeGameWindow().catch((error: unknown) => {
            console.warn("Could not close the game window", error);
          });
        }}
        title="Close the game window; the game is saved and comes back here"
        className="pointer-events-auto cursor-pointer text-content/60 underline-offset-4 hover:text-content hover:underline"
      >
        bring it back
      </button>
    </div>
  );
}

export function EmptySession({ cwd, sessionId, hasChatBackground }: Props) {
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  const arcadeEnabled = useSyncExternalStore(
    subscribeGridArcadeEnabled,
    loadGridArcadeEnabled,
    () => true,
  );
  const gameWindowOpen = useSyncExternalStore(
    subscribeGameWindow,
    isGameWindowOpen,
    () => false,
  );
  const getProjectLabel = () =>
    looksLikeProject(cwd)
      ? resolveTabGroupLabel(
          projectKey(cwd),
          loadTabGroupLabels(),
          basename(cwd),
        )
      : null;
  const project = useSyncExternalStore(
    subscribeTabGroupLabels,
    getProjectLabel,
    getProjectLabel,
  );
  const title = project
    ? `What should we work on in ${project}?`
    : "What should we work on?";

  return (
    <div
      ref={lockOverscroll}
      className="@container relative flex h-full min-h-0 overflow-y-auto overscroll-none"
    >
      {arcadeEnabled && !hasChatBackground ? (
        gameWindowOpen ? (
          <GameWindowNote />
        ) : (
          <TerminalGridBackground sessionId={sessionId} />
        )
      ) : null}
      {/*
        The greeting only: the composer is docked at the bottom of the pane
        (SessionPane.tsx), the same place as in a session with messages, so it
        never moves when the first one is sent. The greeting is centred in the
        space above it, in the composer's column (max-w-4xl). Under it, until the
        user starts the chat, the orchestrator intro plays as a small card in
        the bottom-right corner, above the message box, so it never covers the
        games behind the greeting (explain/ui/OrchestratorIntro.tsx; the owner,
        2026-11-23 and 2026-11-25).
      */}
      <div className="pointer-events-none relative z-10 mx-auto flex w-full max-w-4xl flex-1 flex-col items-stretch justify-center gap-4 px-4 py-6">
        <h1
          data-empty-session-greeting
          className="pointer-events-auto truncate text-center text-lg text-content"
          title={project ? cwd : undefined}
        >
          {title}
        </h1>
      </div>
      <OrchestratorIntro sessionId={sessionId} />
    </div>
  );
}
