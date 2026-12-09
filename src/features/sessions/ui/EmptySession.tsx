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
import { introDone, subscribeIntroDone } from "../../explain/model/orchestratorIntro";
import { isVoiceModeOpen, subscribeVoiceMode } from "../../voice/model/notificationSpeech";
import { WatchmanEmptyStage } from "../../../shared/ui/WatchmanEmptyStage";
import {
  closeGameWindow,
  isGameWindowOpen,
  subscribeGameWindow,
} from "../../game-window/model/gameWindow";

type Props = {
  cwd: string;
  /** The session shown; its tab names the game while one is played here. */
  sessionId?: string;
  harness?: string;
  model?: string;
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

/**
 * Where the greeting's column starts: below the games' slider when it shows (its height is
 * `TerminalGridBackground.tsx`'s strip, `h-[clamp(6rem,32%,24rem)]`, the same expression so the two never drift),
 * below the "playing in its own window" note when the game is out, else at the top. Pure.
 */
export function belowGames(games: boolean, gameWindowOpen: boolean): string {
  if (!games) return "top-0";
  return gameWindowOpen ? "top-16" : "top-[clamp(6rem,32%,24rem)]";
}

export function EmptySession({ cwd, sessionId, harness, model, hasChatBackground }: Props) {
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
  const introEnded = useSyncExternalStore(
    subscribeIntroDone,
    () => (sessionId ? introDone(sessionId) : true),
    () => true,
  );
  const handsFree = useSyncExternalStore(
    subscribeVoiceMode,
    isVoiceModeOpen,
    isVoiceModeOpen,
  );
  const showFirstLaunchIntro = Boolean(sessionId) && !introEnded && !handsFree;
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
        The greeting: the composer is docked at the bottom of the pane
        (SessionPane.tsx), the same place as in a session with messages, so it
        never moves when the first one is sent. The greeting and, below it, either
        the first-launch Orchestrator intro video (played once) or the lightweight
        dotted Watchman + active model particle logo fill the composer's column
        (max-w-4xl) FROM JUST BELOW THE GAMES' SLIDER DOWN TO THE MESSAGE BOX,
        never overlapping the top game strip or bottom text input.
      */}
      <div
        data-empty-session-column
        className={`pointer-events-none absolute inset-x-0 bottom-0 z-10 mx-auto flex w-full max-w-4xl flex-col items-stretch justify-center gap-2 overflow-hidden px-4 py-2 ${belowGames(arcadeEnabled && !hasChatBackground, gameWindowOpen)}`}
      >
        <h1
          data-empty-session-greeting
          className="pointer-events-auto truncate text-center text-lg text-content"
          title={project ? cwd : undefined}
        >
          {title}
        </h1>
        {showFirstLaunchIntro ? (
          <OrchestratorIntro sessionId={sessionId} />
        ) : !hasChatBackground ? (
          <WatchmanEmptyStage harness={harness} model={model} compact />
        ) : null}
      </div>
    </div>
  );
}
