import { type ReactNode, useSyncExternalStore } from "react";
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
import {
  closeGameWindow,
  isGameWindowOpen,
  subscribeGameWindow,
} from "../../game-window/model/gameWindow";

type Props = {
  cwd: string;
  /** The session shown; its tab names the game while one is played here. */
  sessionId?: string;
  composer?: ReactNode;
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

export function EmptySession({ cwd, sessionId, composer, hasChatBackground }: Props) {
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
      {composer ? (
        // Same box as the docked composer (max-w-4xl, p-1.5), so the input
        // keeps its width when the first message docks it. The spacers center
        // it when there's room. Once the pane is narrower than the composer
        // (or too short), the bottom spacer gives way so the input sits where
        // it will dock, and the title drops so it reads as the docked composer.
        <div className="pointer-events-none relative z-10 mx-auto flex w-full max-w-4xl flex-1 flex-col px-1.5 pt-6 pb-1.5">
          <div aria-hidden className="flex-[1_1_0px]" />
          <div className="pointer-events-auto mb-4 shrink-0 px-2.5 @max-4xl:hidden">
            <h1
              className="truncate text-lg text-content"
              title={project ? cwd : undefined}
            >
              {title}
            </h1>
          </div>

          <div className="pointer-events-auto w-full shrink-0">{composer}</div>
          <div aria-hidden className="flex-[1_1_1.125rem] @max-4xl:hidden" />
        </div>
      ) : null}
    </div>
  );
}
