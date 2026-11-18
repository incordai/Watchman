// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { HARNESSES, type HarnessId } from "../../sessions/model/session";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import {
  CODE_LANGUAGES,
  CODE_PUZZLES,
  PUZZLE_CHEERS,
  PUZZLE_NUDGES,
  PUZZLE_OPENERS,
  isAnswer,
  pickLine,
  piecesFor,
  puzzlesFor,
  shuffled,
  splitAtGap,
  type CodePuzzle as Puzzle,
  type LanguageFilter,
} from "../arcade/codePuzzles";
import type { KaiAnimation } from "../arcade/spritePet";
import { FileTypeIcon } from "../../files/ui/FileTypeIcon";
import { ArrowLeft } from "../../../shared/ui/icons";
import { KaiSprite } from "./KaiSprite";
import { usePetSize } from "./usePet";

/**
 * The code puzzle slide of the empty-session game strip
 * (TerminalGridBackground.tsx renders it after the canvas games). Idle, it
 * shows a dim snippet with its gap; taken, it fills the pane: pick a
 * language, drag (or click, or Enter on) the piece that completes the code,
 * and once it fits, read what the piece is and when it is used.
 *
 * Dragging follows the pointer by hand rather than with HTML drag and drop,
 * which the window's native file drop takes over on Windows. Escape is handled
 * by the strip, which calls `onExit`.
 *
 * Kai (KaiSprite.tsx) is the buddy who talks the player through it in the
 * arcade games' speech-bubble voice: he waves as he says hello or cheers, thinks
 * over a wrong piece, and meditates in between. A solved puzzle hands over a
 * provider logo, like the logos the games chase.
 */

const FILTERS: readonly LanguageFilter[] = ["All", ...CODE_LANGUAGES];
/**
 * A file of each language, so its filter shows that language's icon from the
 * file explorer's icon pack (`files/ui/FileTypeIcon.tsx`) rather than its name
 * (the owner, 2026-10-28).
 */
const LANGUAGE_FILE: Record<Exclude<LanguageFilter, "All">, string> = {
  Python: "puzzle.py",
  TypeScript: "puzzle.ts",
  JavaScript: "puzzle.js",
  Rust: "puzzle.rs",
  Go: "puzzle.go",
  SQL: "puzzle.sql",
  Bash: "puzzle.sh",
};
/** Pointer travel, in px, before a press on a piece becomes a drag. */
const DRAG_THRESHOLD = 4;
/** Slack around the gap, in px, so a drop near it still lands. */
const DROP_SLACK = 14;

type Status = "open" | "wrong" | "solved";

type Drag = { piece: string; x: number; y: number; over: boolean };

type Press = {
  piece: string;
  startX: number;
  startY: number;
  moved: boolean;
};

/** How long, in ms, Kai acts out a new line before he settles again. */
const TALK_MS = 1200;
/** Kai's height, in px, beside his line at Normal pet size: the idle preview, and the puzzle in play. */
const KAI_SMALL = 20;
const KAI_LARGE = 32;

/** How Kai says a line: a wave to greet or cheer, a think over a wrong piece. */
type TalkPose = Extract<KaiAnimation, "wave" | "review">;

/** The provider logo this puzzle pays out when solved. */
type Buddy = { harness: HarnessId };

function deckFor(filter: LanguageFilter): Puzzle[] {
  return shuffled(puzzlesFor(filter));
}

function newBuddy(): Buddy {
  return {
    harness: HARNESSES[Math.floor(Math.random() * HARNESSES.length)]!,
  };
}

/** Kai, acting out his line while `talking` and meditating otherwise, with the line in a bubble. */
function PuzzleBuddy({
  buddy,
  line,
  talking,
  reward,
  small = false,
}: {
  buddy: Buddy;
  line: string;
  /** The pose he says the line in, or null once he has said it. */
  talking: TalkPose | null;
  /** Show the provider logo it just earned. */
  reward: boolean;
  small?: boolean;
}) {
  const petSize = usePetSize();
  return (
    <div className="flex items-center gap-2">
      <KaiSprite animation={talking ?? "idle"} size={Math.round((small ? KAI_SMALL : KAI_LARGE) * petSize.scale)} />
      <span
        data-buddy-line
        aria-live="polite"
        className={`relative border border-content/25 bg-background-base/80 px-2 py-0.5 font-mono tracking-[0.14em] text-content/80 ${
          small ? "text-[9px]" : "text-[10px]"
        }`}
      >
        {line}
      </span>
      {reward ? (
        <span className="flex items-center gap-1 font-mono text-[10px] text-accent">
          <HarnessIcon harness={buddy.harness} className="size-4" />
          +1
        </span>
      ) : null}
    </div>
  );
}

export function CodePuzzle({
  active,
  onExit,
}: {
  active: boolean;
  onExit: () => void;
}) {
  const [filter, setFilter] = useState<LanguageFilter>("All");
  const [deck, setDeck] = useState<Puzzle[]>(() => deckFor("All"));
  const [index, setIndex] = useState(0);
  const puzzle = deck[index] ?? CODE_PUZZLES[0]!;
  const [pieces, setPieces] = useState<string[]>(() => piecesFor(puzzle));
  const [status, setStatus] = useState<Status>("open");
  const [wrongPiece, setWrongPiece] = useState<string | null>(null);
  const [solved, setSolved] = useState(0);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [buddy, setBuddy] = useState<Buddy>(newBuddy);
  const [line, setLine] = useState(() => pickLine(PUZZLE_OPENERS));
  const [lineAt, setLineAt] = useState(0);
  const [pose, setPose] = useState<TalkPose>("wave");
  const [talking, setTalking] = useState(false);
  const slotRef = useRef<HTMLSpanElement>(null);
  const pressRef = useRef<Press | null>(null);

  const say = useCallback((next: string, nextPose: TalkPose = "wave") => {
    setLine(next);
    setPose(nextPose);
    setLineAt((count) => count + 1);
  }, []);

  // A new line has Kai act it out for a moment, then settle.
  useEffect(() => {
    if (!lineAt) return;
    setTalking(true);
    const stop = window.setTimeout(() => setTalking(false), TALK_MS);
    return () => window.clearTimeout(stop);
  }, [lineAt]);

  const show = useCallback(
    (nextDeck: Puzzle[], nextIndex: number) => {
      const next = nextDeck[nextIndex] ?? nextDeck[0];
      if (!next) return;
      setDeck(nextDeck);
      setIndex(nextIndex);
      setPieces(piecesFor(next));
      setStatus("open");
      setWrongPiece(null);
      setBuddy(newBuddy());
      say(pickLine(PUZZLE_OPENERS));
    },
    [say],
  );

  const pickFilter = (next: LanguageFilter) => {
    setFilter(next);
    show(deckFor(next), 0);
  };

  const next = () => {
    if (index + 1 < deck.length) show(deck, index + 1);
    else show(deckFor(filter), 0);
  };

  const place = (piece: string) => {
    if (status === "solved") return;
    if (isAnswer(puzzle, piece)) {
      setStatus("solved");
      setWrongPiece(null);
      setSolved((count) => count + 1);
      say(pickLine(PUZZLE_CHEERS));
    } else {
      setStatus("wrong");
      setWrongPiece(piece);
      say(pickLine(PUZZLE_NUDGES), "review");
    }
  };

  const overSlot = (x: number, y: number) => {
    const rect = slotRef.current?.getBoundingClientRect();
    if (!rect) return false;
    return (
      x >= rect.left - DROP_SLACK &&
      x <= rect.right + DROP_SLACK &&
      y >= rect.top - DROP_SLACK &&
      y <= rect.bottom + DROP_SLACK
    );
  };

  const onPiecePointerDown = (
    event: PointerEvent<HTMLButtonElement>,
    piece: string,
  ) => {
    if (event.button !== 0 || status === "solved") return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    pressRef.current = {
      piece,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    };
  };

  const onPiecePointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const press = pressRef.current;
    if (!press) return;
    if (
      !press.moved &&
      Math.hypot(event.clientX - press.startX, event.clientY - press.startY) <
        DRAG_THRESHOLD
    ) {
      return;
    }
    press.moved = true;
    setDrag({
      piece: press.piece,
      x: event.clientX,
      y: event.clientY,
      over: overSlot(event.clientX, event.clientY),
    });
  };

  const onPiecePointerUp = (event: PointerEvent<HTMLButtonElement>) => {
    const press = pressRef.current;
    pressRef.current = null;
    setDrag(null);
    if (!press) return;
    if (!press.moved || overSlot(event.clientX, event.clientY)) {
      place(press.piece);
    }
  };

  const onPiecePointerCancel = () => {
    pressRef.current = null;
    setDrag(null);
  };

  if (!active) {
    return (
      <div className="absolute inset-0 overflow-hidden px-8 pt-7" aria-hidden>
        <div className="mb-2 opacity-60">
          <PuzzleBuddy buddy={buddy} line={line} talking={null} reward={false} small />
        </div>
        <pre className="font-mono text-[11px] leading-5 text-content/25">
          {puzzle.lines.map((line, i) => {
            const parts = splitAtGap(line);
            return (
              <div key={i}>
                {parts ? (
                  <>
                    {parts[0]}
                    <span className="inline-block w-[5ch] border-b border-dashed border-accent/50" />
                    {parts[1]}
                  </>
                ) : (
                  line || " "
                )}
              </div>
            );
          })}
        </pre>
      </div>
    );
  }

  const slotText =
    status === "solved"
      ? puzzle.answer
      : drag?.over
        ? drag.piece
        : status === "wrong" && wrongPiece
          ? wrongPiece
          : " ";
  const slotTone =
    status === "solved"
      ? "border-solid border-accent/70 bg-accent/15 text-accent"
      : drag?.over
        ? "border-accent/70 bg-accent/10 text-content"
        : status === "wrong"
          ? "border-red-400/60 bg-red-400/10 text-red-300 line-through"
          : "border-content/30 text-content/40";

  return (
    <div className="absolute inset-0 flex flex-col overflow-y-auto px-6 py-3">
      {/* One line on every width (the owner, 2026-10-28): the count, the
          language icons — sliding sideways where a phone is too narrow — and
          Back as the ← icon the other games' bar uses (TerminalGridBackground). */}
      <div className="flex items-center gap-2 font-mono text-[11px] tracking-[0.14em] text-content/50">
        <span className="shrink-0">solved {solved}</span>
        <div className="flex min-w-0 flex-1 justify-center gap-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none]">
          {FILTERS.map((item) => {
            const on = item === filter;
            return (
              <button
                key={item}
                type="button"
                aria-pressed={on}
                aria-label={item}
                title={item}
                onClick={() => pickFilter(item)}
                className={`flex h-7 shrink-0 cursor-pointer items-center justify-center border px-2 ${
                  on
                    ? "border-content/40 bg-content/10 text-content"
                    : "border-content/10 text-content/40 hover:border-content/25 hover:text-content/70"
                } ${item === "All" ? "" : on ? "" : "opacity-60 hover:opacity-100"}`}
              >
                {item === "All" ? item.toLowerCase() : <FileTypeIcon name={LANGUAGE_FILE[item]} isDir={false} size={16} />}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={onExit}
          aria-label="Back to work"
          title="Back to work"
          className="flex size-7 shrink-0 cursor-pointer items-center justify-center border border-content/20 bg-background-base/70 text-content/70 hover:border-content/40 hover:text-content [@media(hover:none)]:size-9"
        >
          <ArrowLeft aria-hidden className="size-4" />
        </button>
      </div>

      <div className="mx-auto mt-6 w-full max-w-2xl">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div className="flex items-center gap-2 text-[12px]">
            <span className="rounded-md bg-accent/15 px-1.5 py-0.5 font-medium text-accent">
              {puzzle.language}
            </span>
            <span className="text-content/70">{puzzle.title}</span>
          </div>
          <PuzzleBuddy
            buddy={buddy}
            line={line}
            talking={talking ? pose : null}
            reward={status === "solved"}
          />
        </div>

        <pre className="overflow-x-auto rounded-card border border-stroke bg-content/[0.03] p-4 font-mono text-[13px] leading-7 text-content/85">
          {puzzle.lines.map((line, i) => {
            const parts = splitAtGap(line);
            if (!parts) return <div key={i}>{line || " "}</div>;
            return (
              <div key={i}>
                {parts[0]}
                <span
                  ref={slotRef}
                  aria-label={
                    status === "solved"
                      ? `Filled with ${puzzle.answer}`
                      : "Missing piece"
                  }
                  className={`inline-flex min-w-[5ch] justify-center rounded border border-dashed px-1 transition-colors ${slotTone}`}
                >
                  {slotText}
                </span>
                {parts[1]}
              </div>
            );
          })}
        </pre>

        <p
          role="status"
          className={`mt-2 min-h-5 text-[12px] ${
            status === "wrong" ? "text-red-300/90" : "text-content/45"
          }`}
        >
          {status === "wrong" && wrongPiece
            ? `${wrongPiece} doesn't fit here. Try another piece.`
            : status === "solved"
              ? "That's it."
              : "Drag the piece that completes the code into the gap, or click it."}
        </p>

        {status !== "solved" ? (
          <div className="mt-3 flex flex-wrap gap-2">
            {pieces.map((piece) => (
              <button
                key={piece}
                type="button"
                onPointerDown={(event) => onPiecePointerDown(event, piece)}
                onPointerMove={onPiecePointerMove}
                onPointerUp={onPiecePointerUp}
                onPointerCancel={onPiecePointerCancel}
                // Pointer presses are handled above; this is the keyboard path.
                onClick={(event) => {
                  if (event.detail === 0) place(piece);
                }}
                className={`cursor-grab touch-none select-none rounded-md border px-3 py-1.5 font-mono text-[13px] active:cursor-grabbing ${
                  drag?.piece === piece
                    ? "border-content/10 text-content/30"
                    : piece === wrongPiece
                      ? "border-red-400/40 text-content/50"
                      : "border-content/15 bg-content/5 text-content hover:border-accent/60"
                }`}
              >
                {piece}
              </button>
            ))}
          </div>
        ) : (
          <div className="mt-3 rounded-card border border-accent/25 bg-accent/5 p-4 text-[13px] leading-relaxed">
            <p className="font-mono text-[11px] tracking-[0.14em] text-accent">
              what it is
            </p>
            <p className="mt-1 text-content/85">{puzzle.what}</p>
            <p className="mt-3 font-mono text-[11px] tracking-[0.14em] text-accent">
              when to use it
            </p>
            <p className="mt-1 text-content/85">{puzzle.when}</p>
            <button
              type="button"
              autoFocus
              onClick={next}
              className="mt-4 cursor-pointer border border-accent/40 px-3 py-1 font-mono text-[11px] tracking-[0.14em] text-accent hover:bg-accent/10"
            >
              [ next ]
            </button>
          </div>
        )}
      </div>

      {drag
        ? createPortal(
            <div
              className="pointer-events-none fixed z-[60] -translate-x-1/2 -translate-y-1/2 rounded-md border border-accent/60 bg-background-base px-3 py-1.5 font-mono text-[13px] text-content shadow-lg"
              style={{ left: drag.x, top: drag.y }}
            >
              {drag.piece}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
