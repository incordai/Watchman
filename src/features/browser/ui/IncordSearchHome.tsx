// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { forwardRef, useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { LETTERS } from "../../../shared/ui/IncordLogo";
import { reportError } from "../../notifications/model/errorNotices";
import { Dictation } from "../../voice/model/dictation";
import { dictationLanguage } from "../../voice/model/voicePreferences";
import { DEFAULT_CATEGORY, SEARCH_CATEGORIES, categoryColor, targetFor } from "../model/searchHome";
import "./incordSearchHome.css";

/*
 * THE INCORD X SEARCH PAGE (the owner, 2026-11-22, a sketch and three rounds of corrections): what every new browser tab
 * shows before it has an address, on the app's own transparent background.
 *   - "INCORD X" as glass OUTLINES of the wordmark's own letters (`shared/ui/IncordLogo.tsx` LETTERS) and an X in the same
 *     lettering, spanning EXACTLY the search box: the I starts at the box's left edge and the X ends at its right edge. The
 *     X's long stroke runs down BEHIND the box and out below it.
 *   - The search box in liquid glass with a 3D edge (the owner's glass button, docs/glass-butun.md), rounded corners. Its
 *     COLOUR IS ON THE EDGE ONLY: the hovered or chosen category's colour lights the rim, the box itself stays clear glass.
 *   - Inside it, a mic and an AI sparkle: big icons, no button boxes. The mic writes what is said (the engine's dictation, as
 *     the chat box's mic); the sparkle hands the words to the AI chat.
 *   - Under it, the categories as PLAIN WORDS in one line (no buttons); on hover a word types out its topics one by one.
 * Enter opens an address as it is, or searches words in the chosen category (`model/searchHome.ts` targetFor; the service,
 * colours and topics in `memory-engine.json` `watchman.browser_search`). Shown by `BrowserTabView.tsx` for a tab with no
 * address yet; previewed by dev/search-preview.html.
 */

/** Where the X stands, in the wordmark's units: just after the D (which ends at 697). */
const X_AT = 715;
/**
 * The X IN THE WORDMARK'S OWN LETTERING (the owner, 2026-11-22: "same font, not a cartoon"): 100 units tall and 119 wide
 * like O and D, each stroke cut flat at top and bottom, and like every other letter a 6-unit gap cut through one stroke
 * (the "\", at 72-78, as N's is low). Its "/" runs on past the baseline to 232, down behind the search box and out below it,
 * ending in the gap above the category words (it crossed "Research" when it ran to 270).
 */
const X_SHORT_TOP = "M0,0 H34 L95.2,72 H61.2 Z";
const X_SHORT_BOTTOM = "M66.3,78 H100.3 L119,100 H85 Z";
const X_LONG = "M85,0 H119 L-78.2,232 H-112.2 Z";
const X_GLYPH = `${X_SHORT_TOP} ${X_SHORT_BOTTOM} ${X_LONG}`;
/** The X's gap, as the line the wordmark's light runs along. */
const X_CUT = { x1: 63.8, y1: 75, x2: 97.8, y2: 75 };
/**
 * The whole mark's box, I to X, in the letters' units: the I's left edge (0) to the X's right edge (715 + 119), a stroke's
 * width either side. The mark is drawn at the search box's width, so it starts where the box starts and ends where it ends.
 */
const MARK_BOX = { x: -2, y: -2, w: X_AT + 119 + 4, h: 104 };

/**
 * `solid`: the mark filled in the text colour instead of a glass outline (the owner, 2026-11-22: the small mark on the
 * results page must read clearly, "normal colour, not glass").
 */
export function GlassWordmark({ solid = false }: { solid?: boolean } = {}) {
  const edge = `${useId().replace(/:/g, "")}-edge`;
  return (
    <svg
      viewBox={`${MARK_BOX.x} ${MARK_BOX.y} ${MARK_BOX.w} ${MARK_BOX.h}`}
      role="img"
      aria-label="Incord X"
      className="ixs-mark"
      data-search-wordmark
    >
      <defs>
        <linearGradient id={edge} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2={X_AT + 119} y2="232">
          <stop offset="0" className="ixs-edge-light" />
          <stop offset="0.55" className="ixs-edge-mid" />
          <stop offset="1" className="ixs-edge-dark" />
        </linearGradient>
      </defs>
      {/* OUTLINE ONLY, THIN, IN THE BOX'S EDGE COLOUR (the owner, 2026-11-22): the glass edge, nothing filled in; its colour
          is the hovered or chosen category's, as the search box's rim is (incordSearchHome.css `.ixs-edge-*`). */}
      <g
        fill={solid ? "currentColor" : "none"}
        stroke={solid ? "none" : `url(#${edge})`}
        strokeWidth="1.6"
        strokeLinejoin="round"
        fillRule="evenodd"
        className={solid ? "ixs-solid-ink" : "ixs-glass-ink"}
      >
        {LETTERS.map(([x, d]) => (
          <path key={x} transform={`translate(${x},0)`} d={d} />
        ))}
        <path transform={`translate(${X_AT},0)`} d={X_GLYPH} data-search-x-glyph />
      </g>
      <line {...X_CUT} transform={`translate(${X_AT},0)`} pathLength={100} className="incord-cut ixs-x-cut" style={{ animationDelay: "3s" }} />
    </svg>
  );
}

/** Typing speed of a category's topics: per letter typed, per letter erased, and the pause on a whole word. */
export const TYPE_MS = 70;
export const ERASE_MS = 35;
export const HOLD_MS = 1100;

/**
 * What a hovered category word shows at `ms` into the hover (the owner, 2026-11-22: "type animation on hover"): its topics
 * typed out letter by letter, held, erased, then the next, round again. Its own name before the hover and after it.
 * Pure, so the typing is tested without a clock.
 */
export function typedAt(topics: readonly string[], ms: number): string {
  if (topics.length === 0) return "";
  const cycle = topics.map((t) => t.length * TYPE_MS + HOLD_MS + t.length * ERASE_MS);
  let left = ms % cycle.reduce((a, b) => a + b, 0);
  for (const [i, topic] of topics.entries()) {
    if (left < cycle[i]!) {
      if (left < topic.length * TYPE_MS) return topic.slice(0, Math.floor(left / TYPE_MS) + 1);
      left -= topic.length * TYPE_MS;
      if (left < HOLD_MS) return topic;
      left -= HOLD_MS;
      return topic.slice(0, Math.max(0, topic.length - Math.floor(left / ERASE_MS) - 1));
    }
    left -= cycle[i]!;
  }
  return topics[0]!;
}

/** The tick the typing redraws on. */
const TICK_MS = 35;

/** What Incord X will be, typed under "Coming soon" (the owner, 2026-11-22). */
export const COMING_SOON_LINE = "A knowledge base that humans and AI agents can explore, free.";

/**
 * `text` typed out once, letter by letter, with a caret that stays blinking at its end (the owner, 2026-11-22: "Coming soon"
 * big, the rest in a typing animation). Someone who asked for less motion gets the whole line at once.
 */
export function TypedLine({ text }: { text: string }) {
  const still = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const [count, setCount] = useState(still ? text.length : 0);
  useEffect(() => {
    if (still) return;
    setCount(0);
    const timer = window.setInterval(() => setCount((n) => (n >= text.length ? n : n + 1)), TYPE_MS);
    return () => window.clearInterval(timer);
  }, [text, still]);
  return (
    // The whole line is laid out unseen first, so the space is kept from the start: "Coming soon" before it never moves while
    // the words type in (the owner, 2026-11-22).
    <span className="ixs-typed" data-typed-line aria-label={text}>
      <span className="ixs-typed-room" aria-hidden="true">
        {text}
      </span>
      <span className="ixs-typed-text" aria-hidden="true">
        <span>{text.slice(0, count)}</span>
        <span className="ixs-caret" />
      </span>
    </span>
  );
}

/**
 * One category, as a word (no button): its name at rest; while hovered (or focused) its topics typed out with a caret. The
 * longest of its words is laid out unseen, so the word keeps its width and the line never moves.
 */
function CategoryWord({ label, topics, typing }: { label: string; topics: readonly string[]; typing: boolean }) {
  const [since, setSince] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!typing || topics.length === 0) {
      setSince(null);
      return;
    }
    const start = performance.now();
    setSince(start);
    setNow(start);
    const timer = window.setInterval(() => setNow(performance.now()), TICK_MS);
    return () => window.clearInterval(timer);
  }, [typing, topics.length]);
  const shown = since === null ? label : typedAt(topics, now - since);
  const widest = [label, ...topics].reduce((a, b) => (b.length > a.length ? b : a), "");
  return (
    <span className="ixs-word" data-chip-shown={shown} data-typing={since !== null}>
      <span className="ixs-word-room" aria-hidden="true">
        {widest}
      </span>
      <span className="ixs-word-text">
        {shown}
        {since !== null ? <span className="ixs-caret" aria-hidden="true" /> : null}
      </span>
    </span>
  );
}

/**
 * THE GLASS SEARCH BOX, shared by the home page and the results page's top bar (the owner, 2026-11-22: "still the search bar
 * on top, like a search engine's"): the glass box with its coloured edge, the words, the mic (the engine's dictation, as the
 * chat box's mic) and the AI sparkle. `onSubmit` gets the words on Enter; `onAsk` (the sparkle, shown only when given) gets
 * them for the AI. `initial`: the words it starts with (the results page's query). The ref is its input.
 */
export const GlassSearchBar = forwardRef<
  HTMLInputElement,
  { initial?: string; onSubmit: (words: string) => void; onAsk?: (words: string) => void; compact?: boolean }
>(function GlassSearchBar({ initial = "", onSubmit, onAsk, compact = false }, inputRef) {
  const [words, setWords] = useState(initial);
  useEffect(() => setWords(initial), [initial]);
  const [listening, setListening] = useState(false);
  const dictation = useRef<Dictation | null>(null);
  useEffect(() => () => dictation.current?.stop(), []);
  const toggleMic = () => {
    if (!dictation.current) {
      dictation.current = new Dictation(
        {
          onText: (text) => setWords((now) => (now.trim() ? `${now.trimEnd()} ${text.trim()}` : text.trim())),
          onState: (state) => setListening(state === "listening"),
          onError: (message) => {
            setListening(false);
            reportError("search:voice", "The microphone didn't start", {
              say: "Voice typing in the search box couldn't start. Check that the microphone is allowed and Incord is running.",
              details: message,
            });
          },
        },
        dictationLanguage,
      );
    }
    if (dictation.current.listening) dictation.current.stop();
    else dictation.current.start();
  };
  return (
    <form
      role="search"
      className={`ixs-glass-wrap ixs-bar-wrap${compact ? " ixs-bar-compact" : ""}`}
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(words);
      }}
    >
      <label className="ixs-glass ixs-bar">
        <span className="ixs-bar-inner">
          <svg viewBox="0 0 24 24" aria-hidden="true" className="ixs-bar-icon">
            <circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" strokeWidth="2" />
            <line x1="15.5" y1="15.5" x2="21" y2="21" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
          <input
            ref={inputRef}
            value={words}
            onChange={(event) => setWords(event.target.value)}
            aria-label="Search or enter an address"
            placeholder="Search with Incord X, or type an address"
            spellCheck={false}
            autoComplete="off"
            className="ixs-bar-input"
          />
          {/* Big icons, no boxes (the owner, 2026-11-22): the mic writes what is said, the sparkle asks the AI. */}
          <button
            type="button"
            aria-label={listening ? "Stop voice typing" : "Voice typing"}
            aria-pressed={listening}
            data-search-mic
            className="ixs-icon"
            onClick={toggleMic}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="9" y="3" width="6" height="11" rx="3" fill="none" stroke="currentColor" strokeWidth="1.7" />
              <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            </svg>
          </button>
          {onAsk ? (
            <button
              type="button"
              aria-label="Ask the AI"
              data-search-ask
              className="ixs-icon ixs-icon-ai"
              onClick={() => {
                if (words.trim()) onAsk(words.trim());
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 2.5c.6 4.9 3.7 8 8.6 8.6-4.9.6-8 3.7-8.6 8.6-.6-4.9-3.7-8-8.6-8.6 4.9-.6 8-3.7 8.6-8.6Z" fill="currentColor" />
                <path d="M19 15.5c.25 1.9 1.35 3 3.2 3.2-1.85.25-2.95 1.35-3.2 3.2-.25-1.85-1.35-2.95-3.2-3.2 1.85-.2 2.95-1.3 3.2-3.2Z" fill="currentColor" opacity="0.7" />
              </svg>
            </button>
          ) : null}
        </span>
      </label>
      <span className="ixs-glass-shadow" aria-hidden="true" />
    </form>
  );
});

/**
 * The page. `onOpen` gets the address to open (the typed address, or the search for the words). `inputRef` lets the tab put
 * the cursor in the box when it is made (`BrowserTabView.tsx`).
 */
export const IncordSearchHome = forwardRef<
  HTMLInputElement,
  {
    onOpen: (target: string) => void;
    /** The AI icon: the words go to the AI chat instead of a search (`BrowserTabView.tsx` sends them on). */
    onAsk?: (words: string) => void;
  }
>(function IncordSearchHome({ onOpen, onAsk }, inputRef) {
  const [category, setCategory] = useState(DEFAULT_CATEGORY);
  // The category under the pointer (or keyboard focus): the box's edge takes its colour while it is there, the chosen
  // one's otherwise.
  const [hovered, setHovered] = useState<string | null>(null);
  const reflect = categoryColor(hovered ?? category);
  const submit = (words: string) => {
    const target = targetFor(words, category);
    if (target) onOpen(target);
  };
  return (
    <div
      className="ixs-page"
      data-browser-empty
      data-search-home
      data-search-tint={hovered ?? category}
      style={{ "--ixs-reflect": reflect } as CSSProperties}
    >
      <div className="ixs-stage">
        <GlassWordmark />
        <GlassSearchBar ref={inputRef} onSubmit={submit} onAsk={onAsk} />
        <div role="radiogroup" aria-label="What to search" className="ixs-words">
          {SEARCH_CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              role="radio"
              aria-checked={category === c.id}
              aria-label={c.label}
              data-search-category={c.id}
              className="ixs-category"
              style={{ "--ixs-word-color": c.color } as CSSProperties}
              onClick={() => setCategory(c.id)}
              onMouseEnter={() => setHovered(c.id)}
              onMouseLeave={() => setHovered(null)}
              onFocus={() => setHovered(c.id)}
              onBlur={() => setHovered(null)}
            >
              <CategoryWord label={c.label} topics={c.topics} typing={hovered === c.id} />
            </button>
          ))}
        </div>
        {/* COMING SOON (the owner, 2026-11-22): big, and what it will be typed out under it. */}
        <div className="ixs-soon" data-coming-soon>
          <p className="ixs-soon-title">Coming soon</p>
          <p className="ixs-soon-line">
            <TypedLine text={COMING_SOON_LINE} />
          </p>
        </div>
      </div>
    </div>
  );
});
