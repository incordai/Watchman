// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useReducer, useRef, useState } from "react";
import type { LinkStatus, LinkStatusWatch } from "../../platform/link/linkStatus";
import { connectOtherDevice } from "../../platform/link/mobileConnection";

/**
 * The hosted phone app's loading screen while the link to the desktop comes
 * up: short status lines typed out like a terminal, and Retry once the desktop
 * can't be reached. Shown by `main.tsx` once the phone is paired, until the app
 * renders over it; `watch` is `platform/link/linkStatus.ts` LinkStatusWatch,
 * built by `installLink.ts`. Siblings: the pairing page before it
 * (`LinkSignIn.tsx`), and `installLink.ts`'s status strip once the app is up.
 */

/** What the screen says for each status, in the terminal's lower case. */
export function linkLines(status: LinkStatus): string[] {
  switch (status.phase) {
    case "connecting":
      return ["connecting to your desktop…"];
    case "reconnecting":
      return ["connection lost: reconnecting…"];
    case "connected":
      return ["connected", "loading your workspace…"];
    case "unreachable":
      switch (status.cause) {
        case "watchman":
          return ["watchman isn't running on your desktop: open it there", "retrying in the background…"];
        case "relay":
          return ["can't reach the link: check this phone's connection", "retrying in the background…"];
        default:
          return ["desktop not reachable: it may be off or asleep", "retrying in the background…"];
      }
  }
}

/** Lines kept on screen; older ones scroll off the top. */
const KEPT_LINES = 8;
/** Milliseconds per typed character. */
const TYPE_MS = 22;

type Line = { id: number; text: string };

/** The transcript: lines before `line` are whole, that one shows `chars` characters, later ones none yet. */
type Transcript = { lines: Line[]; nextId: number; line: number; chars: number };

/** `fresh` starts the transcript over: once connected, what went wrong before is no longer news. */
type TranscriptAction = { type: "add"; texts: string[]; fresh?: boolean } | { type: "tick" };

function transcript(state: Transcript, action: TranscriptAction): Transcript {
  if (action.type === "add") {
    const added = action.texts.map((text, index) => ({ id: state.nextId + index, text }));
    const lines = [...(action.fresh ? [] : state.lines), ...added].slice(-KEPT_LINES);
    // What was still typing is shown whole; the new lines type from their start.
    return { lines, nextId: state.nextId + added.length, line: lines.length - added.length, chars: 0 };
  }
  const typing = state.lines[state.line];
  if (!typing) return state;
  return state.chars + 1 >= typing.text.length
    ? { ...state, line: state.line + 1, chars: 0 }
    : { ...state, chars: state.chars + 1 };
}

const reducedMotion = () =>
  typeof window !== "undefined" && (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);

export function LinkConnecting({ watch }: { watch: LinkStatusWatch }) {
  const [status, setStatus] = useState(watch.current);
  const [typed, dispatch] = useReducer(transcript, watch.current, (first) =>
    transcript({ lines: [], nextId: 0, line: 0, chars: 0 }, { type: "add", texts: linkLines(first) }),
  );
  const [still] = useState(reducedMotion);
  const seen = useRef(watch.current);

  useEffect(() => {
    const take = (next: LinkStatus) => {
      if (next === seen.current) return;
      seen.current = next;
      setStatus(next);
      dispatch({ type: "add", texts: linkLines(next), fresh: next.phase === "connected" });
    };
    const stop = watch.subscribe(take);
    // A change between the first render and this subscription is not missed.
    take(watch.current);
    return stop;
  }, [watch]);

  const lines = typed.lines;
  const typing = !still && typed.line < lines.length;
  useEffect(() => {
    if (!typing) return;
    const timer = window.setTimeout(() => dispatch({ type: "tick" }), TYPE_MS);
    return () => window.clearTimeout(timer);
  }, [typing, typed]);

  const current = linkLines(status);
  return (
    <div
      data-link-connecting
      className="fixed inset-0 z-[2147483647] flex flex-col overflow-y-auto bg-background-base text-content"
      style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 px-6 py-10">
        <p className="font-mono text-[11px] tracking-[0.14em] text-content/50">WATCHMAN · PHONE LINK</p>
        {/* The typed lines are for the eye; a screen reader hears the whole status at once. */}
        <p role="status" aria-live="polite" className="sr-only">
          {current.join(". ")}
        </p>
        <ol aria-hidden className="flex min-w-0 flex-col gap-2 font-mono text-[12px] leading-5 tracking-[0.08em]">
          {lines.map((line, index) => {
            if (!still && index > typed.line) return null;
            const text = still || index < typed.line ? line.text : line.text.slice(0, typed.chars);
            const latest = index >= lines.length - current.length;
            const cursorHere = still ? index === lines.length - 1 : index === Math.min(typed.line, lines.length - 1);
            return (
              <li key={line.id} data-link-line className={`break-words ${latest ? "text-content/85" : "text-content/40"}`}>
                <span className="text-accent">&gt; </span>
                {text}
                {cursorHere ? (
                  <span className="ml-1 inline-block h-[0.9em] w-[0.55em] translate-y-[2px] bg-content/60 motion-safe:animate-pulse" />
                ) : null}
              </li>
            );
          })}
        </ol>
        {status.phase === "unreachable" ? (
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => watch.retry()}
              className="border border-accent/60 bg-accent/15 px-4 py-2.5 font-mono text-[12px] tracking-[0.12em] text-content hover:bg-accent/25 active:opacity-80"
            >
              [ retry now ]
            </button>
            <button
              type="button"
              data-link-connect-other="true"
              onClick={() => void connectOtherDevice()}
              className="border border-content/25 bg-background-base/80 px-4 py-2.5 font-mono text-[12px] tracking-[0.12em] text-content/85 hover:border-content/45 hover:bg-content/10 hover:text-content active:opacity-80"
            >
              [ connect other device ]
            </button>
          </div>
        ) : (
          <button
            type="button"
            data-link-connect-other="true"
            onClick={() => void connectOtherDevice()}
            className="self-start font-mono text-[11px] tracking-[0.1em] text-content/45 underline-offset-4 hover:text-content/80 hover:underline"
          >
            connect with another device
          </button>
        )}
      </main>
    </div>
  );
}
