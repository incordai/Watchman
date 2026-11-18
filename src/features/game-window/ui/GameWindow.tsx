// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { IS_MAC } from "../../../platform/tauri/platform";
import { Gamepad, Minus, Pin, X } from "../../../shared/ui/icons";
import type { PlayingGame } from "../../terminal/arcade/arcadePlaying";
import { TerminalGridBackground } from "../../terminal/ui/TerminalGridBackground";
import { GAME_WINDOW_SHOW } from "../model/gameWindow";

const BAR_BUTTON =
  "flex h-full w-9 cursor-pointer items-center justify-center text-content/55 transition-colors hover:bg-content/10 hover:text-content";

/**
 * The game window (`src-tauri/src/game_window.rs`): a slim title bar over the
 * same board the empty-session strip shows, detached
 * (`terminal/ui/TerminalGridBackground.tsx`). Booted by `../main.tsx`.
 */
export function GameWindow({ initialGame }: { initialGame: string }) {
  /** The game asked for; `turn` remounts the board when it is asked again. */
  const [request, setRequest] = useState({ game: initialGame, turn: 0 });
  const [shown, setShown] = useState<PlayingGame | null>(null);
  const [onTop, setOnTop] = useState(false);
  /** Set as the window closes: the board unmounts, which saves the game. */
  const [closing, setClosing] = useState(false);

  // A detach from a tab while this window is open switches it to that game.
  useEffect(() => {
    let live = true;
    let unlisten: (() => void) | undefined;
    void listen<string>(GAME_WINDOW_SHOW, (event) => {
      setRequest((current) => ({ game: event.payload, turn: current.turn + 1 }));
    })
      .then((stop) => {
        if (live) unlisten = stop;
        else stop();
      })
      .catch(() => undefined);
    return () => {
      live = false;
      unlisten?.();
    };
  }, []);

  // However the window closes (the button, the keyboard, the taskbar), the
  // board unmounts first, synchronously, and its cleanup keeps the game.
  useEffect(() => {
    let live = true;
    let unlisten: (() => void) | undefined;
    void getCurrentWindow()
      .onCloseRequested(() => {
        flushSync(() => setClosing(true));
      })
      .then((stop) => {
        if (live) unlisten = stop;
        else stop();
      })
      .catch(() => undefined);
    return () => {
      live = false;
      unlisten?.();
    };
  }, []);

  const togglePin = () => {
    const next = !onTop;
    void getCurrentWindow()
      .setAlwaysOnTop(next)
      .then(() => setOnTop(next))
      .catch(() => undefined);
  };

  return (
    <div className="flex h-full flex-col bg-background-base text-content">
      <header
        data-tauri-drag-region
        className={`flex h-8 shrink-0 select-none items-center gap-2 border-b border-stroke ${IS_MAC ? "pl-20" : "pl-3"}`}
      >
        <Gamepad aria-hidden className="pointer-events-none size-3.5 shrink-0 text-content/60" />
        <span className="pointer-events-none min-w-0 flex-1 truncate font-mono text-[11px] tracking-[0.14em] text-content/70">
          {shown?.label ?? "games"}
        </span>
        <div className="flex h-full shrink-0 items-stretch" data-tauri-drag-region="false">
          <button
            type="button"
            tabIndex={-1}
            // Keeps the keys on the game rather than on the button.
            onMouseDown={(event) => event.preventDefault()}
            onClick={togglePin}
            aria-pressed={onTop}
            aria-label={onTop ? "Stop keeping on top" : "Keep on top"}
            title={onTop ? "Stop keeping on top" : "Keep on top of other windows"}
            // On top: the pin lit in the accent, on a highlight; off: a plain pin.
            className={`${BAR_BUTTON} ${onTop ? "bg-accent/15 text-accent hover:bg-accent/25" : ""}`}
          >
            <Pin aria-hidden className={`size-3.5 ${onTop ? "fill-current" : ""}`} />
          </button>
          {/* macOS keeps its own traffic lights over the bar's left end. */}
          {IS_MAC ? null : (
            <>
              <button
                type="button"
                tabIndex={-1}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => void getCurrentWindow().minimize().catch(() => undefined)}
                aria-label="Minimize window"
                title="Minimize"
                className={BAR_BUTTON}
              >
                <Minus aria-hidden className="size-3.5" />
              </button>
              <button
                type="button"
                tabIndex={-1}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => void getCurrentWindow().close().catch(() => undefined)}
                aria-label="Close window"
                title="Close"
                className={BAR_BUTTON}
              >
                <X aria-hidden className="size-3.5" />
              </button>
            </>
          )}
        </div>
      </header>
      <main className="relative min-h-0 flex-1">
        {closing ? null : (
          <TerminalGridBackground
            key={`${request.game}:${request.turn}`}
            detached={{ initialGame: request.game }}
            onGameShown={setShown}
          />
        )}
      </main>
    </div>
  );
}
