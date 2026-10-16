/*
 * An interactive chat reply is Markdown with fenced UI programs in it:
 *
 *   Here is the plan.
 *   ```openui-lang
 *   root = Reply([steps])
 *   steps = Steps(["Install", "Run"])
 *   ```
 *
 * The model is told to write them by `chat/ui/interactiveLibrary.tsx`
 * (`INTERACTIVE_FORMAT`, put in the prompt by chatPrompt.ts), and
 * `chat/ui/InteractiveReply.tsx` draws each piece this splits out.
 */

export type ReplySegment =
  | { kind: "text"; text: string }
  /** `open`: the fence has not closed yet — the reply is still streaming in. */
  | { kind: "ui"; program: string; open: boolean };

const UI_FENCE = /^```openui(?:-lang)?\s*$/;
const ANY_FENCE = /^(`{3,})/;
const CLOSING_FENCE = /^```\s*$/;
/** A code block closes on a bare fence at least as long as the one that opened it. */
const closes = (line: string, opened: number) => {
  const run = /^(`{3,})\s*$/.exec(line);
  return run !== null && run[1].length >= opened;
};

/**
 * The reply's text and UI pieces, in order. A UI fence quoted inside another
 * code block (a Markdown example, say) stays text.
 */
export function replySegments(reply: string): ReplySegment[] {
  const segments: ReplySegment[] = [];
  let text: string[] = [];
  let program: string[] | null = null;
  /** The fence length of the ordinary code block the scan is inside; 0 outside one. */
  let codeFence = 0;
  const flushText = () => {
    const joined = text.join("\n");
    if (joined.trim()) segments.push({ kind: "text", text: joined });
    text = [];
  };
  for (const line of reply.split("\n")) {
    const bare = line.trim();
    if (program) {
      if (CLOSING_FENCE.test(bare)) {
        segments.push({ kind: "ui", program: program.join("\n"), open: false });
        program = null;
      } else {
        program.push(line);
      }
      continue;
    }
    if (codeFence) {
      if (closes(bare, codeFence)) codeFence = 0;
    } else if (UI_FENCE.test(bare)) {
      flushText();
      program = [];
      continue;
    } else {
      const fence = ANY_FENCE.exec(bare);
      if (fence) codeFence = fence[1].length;
    }
    text.push(line);
  }
  if (program) segments.push({ kind: "ui", program: program.join("\n"), open: true });
  else flushText();
  return segments;
}

/** The reply's prose without its programs. */
export function replyProse(reply: string): string {
  return replySegments(reply)
    .flatMap((segment) => (segment.kind === "text" ? [segment.text.trim()] : []))
    .join("\n\n");
}

/** A double-quoted openui-lang string, escapes and all. */
const STRING = String.raw`"(?:[^"\\]|\\.)*"`;
/**
 * The pieces whose words are the answer, with the arguments to read (by
 * position, as interactiveLibrary.tsx declares them): Text(markdown) and
 * Callout(tone, title, markdown). Buttons, tables and code are left on screen.
 */
const SPOKEN_PIECES = [
  new RegExp(String.raw`\bText\(\s*(${STRING})`, "g"),
  new RegExp(String.raw`\bCallout\(\s*${STRING}\s*,\s*(${STRING})\s*,\s*(${STRING})`, "g"),
];

function unquote(literal: string): string {
  try {
    const value: unknown = JSON.parse(literal);
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

/**
 * What is read aloud (ChatPage.tsx → voice/model/readAloud.ts): the prose,
 * and the answer's own words inside its UI pieces. A reply the model wrote
 * wholly as pieces — `root = Reply([answer, pick])` — has no prose at all, and
 * would otherwise be heard as nothing.
 */
export function replySpeech(reply: string): string {
  return replySegments(reply)
    .flatMap((segment) => {
      if (segment.kind === "text") return [segment.text.trim()];
      const found: { at: number; words: string }[] = [];
      for (const piece of SPOKEN_PIECES) {
        for (const match of segment.program.matchAll(piece)) {
          const words = match.slice(1).map(unquote).filter(Boolean).join(". ");
          if (words) found.push({ at: match.index ?? 0, words });
        }
      }
      return found.sort((a, b) => a.at - b.at).map((piece) => piece.words);
    })
    .filter(Boolean)
    .join("\n\n");
}

/** The reply holds at least one UI piece (closed or still streaming). */
export function hasInteractivePart(reply: string): boolean {
  return replySegments(reply).some((segment) => segment.kind === "ui");
}
