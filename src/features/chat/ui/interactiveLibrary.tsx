import { createContext, useContext, useState, type ReactNode } from "react";
import { createLibrary, defineComponent } from "@openuidev/react-lang";
import { z } from "zod/v4";
import { AgentMarkdown } from "../../sessions/ui/AgentMarkdown";
import { AlertCircle, Check, CheckCircle, ChevronDown, CircleHelp, Sparkles, X } from "../../../shared/ui/icons";

/*
 * The pieces a chat reply may draw, and the rules the model is given for
 * them. The model writes a small program per piece (OpenUI Lang), fenced in
 * its Markdown reply; `replySegments.ts` cuts it out and `InteractiveReply.tsx`
 * renders it with this library. Prompted by chatPrompt.ts (`format`), switched
 * on from ChatPage.tsx's + menu.
 *
 * The argument order of every piece is the key order of its props below: the
 * model writes them positionally, so reordering a schema changes what old
 * replies mean.
 */

/** What a piece can do back in the chat: send a message as the user. */
export interface ReplyActions {
  /** False when it could not be sent (a reply is still coming, say). */
  send: (text: string) => boolean;
  /** A reply is on its way: tappable choices wait. */
  busy: boolean;
  cwd?: string;
}
export const ReplyActionsContext = createContext<ReplyActions>({ send: () => false, busy: false });

const PANEL = "rounded-xl border border-content/10 bg-content/[0.03]";
const LABEL = "text-[10.5px] font-medium uppercase tracking-wide text-content/40";

function Markdown({ text }: { text: string }) {
  const { cwd } = useContext(ReplyActionsContext);
  return <AgentMarkdown text={text} cwd={cwd} />;
}

const MARKDOWN_LINK = /!?\[([^\]]*)\]\([^)\s]+(?:\s+"[^"]*")?\)/g;

/**
 * Words for a piece that shows plain text (a title, a checklist item, a
 * button): a Markdown link or image the model wrote there shows as its name,
 * never as `[name](url)`. Pieces that take links render Markdown instead.
 */
export function withoutLinks(text: string): string {
  return text.replace(MARKDOWN_LINK, "$1");
}

const Reply = defineComponent({
  name: "Reply",
  description: "The whole piece: its parts top to bottom.",
  props: z.object({ children: z.array(z.any()) }),
  component: ({ props, renderNode }) => <div className="flex min-w-0 flex-col gap-3">{renderNode(props.children)}</div>,
});

const Text = defineComponent({
  name: "Text",
  description: "A paragraph of Markdown.",
  props: z.object({ markdown: z.string() }),
  component: ({ props }) => <Markdown text={props.markdown} />,
});

const Card = defineComponent({
  name: "Card",
  description: "A titled panel grouping other parts.",
  props: z.object({
    title: z.string(),
    children: z.array(z.any()),
    subtitle: z.string().optional(),
  }),
  component: ({ props, renderNode }) => (
    <section className={`${PANEL} min-w-0 p-3.5`}>
      <h3 className="text-[13.5px] font-semibold text-content">{withoutLinks(props.title)}</h3>
      {props.subtitle ? <p className="mt-0.5 text-[11.5px] text-content/50">{withoutLinks(props.subtitle)}</p> : null}
      <div className="mt-2.5 flex min-w-0 flex-col gap-2.5">{renderNode(props.children)}</div>
    </section>
  ),
});

const TONES = {
  info: { icon: CircleHelp, ring: "border-sky-400/25 bg-sky-400/[0.06]", text: "text-sky-300" },
  tip: { icon: Sparkles, ring: "border-orange-400/30 bg-orange-400/[0.07]", text: "text-orange-300" },
  warning: { icon: AlertCircle, ring: "border-amber-400/30 bg-amber-400/[0.07]", text: "text-amber-300" },
  success: { icon: CheckCircle, ring: "border-emerald-400/25 bg-emerald-400/[0.06]", text: "text-emerald-300" },
} as const;

const Callout = defineComponent({
  name: "Callout",
  description: "A highlighted note: tone is info, tip, warning or success.",
  props: z.object({
    tone: z.enum(["info", "tip", "warning", "success"]),
    title: z.string(),
    markdown: z.string(),
  }),
  component: ({ props }) => {
    const tone = TONES[props.tone] ?? TONES.info;
    const Icon = tone.icon;
    return (
      <div className={`flex min-w-0 gap-2.5 rounded-xl border p-3 ${tone.ring}`}>
        <Icon className={`mt-0.5 size-4 shrink-0 ${tone.text}`} />
        <div className="min-w-0 flex-1">
          <p className={`text-[13px] font-semibold ${tone.text}`}>{withoutLinks(props.title)}</p>
          <Markdown text={props.markdown} />
        </div>
      </div>
    );
  },
});

const Steps = defineComponent({
  name: "Steps",
  description: "Numbered steps to follow in order; each item is Markdown.",
  props: z.object({ items: z.array(z.string()) }),
  component: ({ props }) => (
    <ol className="flex min-w-0 flex-col">
      {props.items.map((item, i) => (
        <li key={i} className="relative flex min-w-0 gap-3 pb-3 last:pb-0">
          {i < props.items.length - 1 ? (
            <span className="absolute left-[11px] top-6 h-[calc(100%-1.25rem)] w-px bg-content/10" />
          ) : null}
          <span className="grid size-6 shrink-0 place-items-center rounded-full bg-orange-400/15 text-[11.5px] font-semibold text-orange-300">
            {i + 1}
          </span>
          <div className="min-w-0 flex-1 pt-0.5">
            <Markdown text={item} />
          </div>
        </li>
      ))}
    </ol>
  ),
});

function ChecklistView({ items }: { items: string[] }) {
  const [done, setDone] = useState<Set<number>>(() => new Set());
  const toggle = (i: number) =>
    setDone((was) => {
      const next = new Set(was);
      if (!next.delete(i)) next.add(i);
      return next;
    });
  return (
    <div className={`${PANEL} min-w-0 p-3`}>
      <div className="mb-2 flex items-center gap-2">
        <span className={LABEL}>Checklist</span>
        <span className="ml-auto text-[11px] text-content/45">
          {done.size}/{items.length}
        </span>
      </div>
      <div className="mb-2.5 h-1 overflow-hidden rounded-full bg-content/10">
        <div
          className="h-full rounded-full bg-accent transition-[width]"
          style={{ width: `${items.length ? (done.size / items.length) * 100 : 0}%` }}
        />
      </div>
      <ul className="flex flex-col gap-1">
        {items.map((item, i) => (
          <li key={i}>
            <button
              type="button"
              role="checkbox"
              aria-checked={done.has(i)}
              onClick={() => toggle(i)}
              className="flex w-full min-w-0 items-start gap-2.5 rounded-lg px-1.5 py-1 text-left hover:bg-content/[0.06]"
            >
              <span
                className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded border ${
                  done.has(i) ? "border-accent bg-accent text-background-base" : "border-content/25"
                }`}
              >
                {done.has(i) ? <Check className="size-3" /> : null}
              </span>
              <span className={`min-w-0 flex-1 text-[13px] ${done.has(i) ? "text-content/40 line-through" : "text-content"}`}>
                {withoutLinks(item)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

const Checklist = defineComponent({
  name: "Checklist",
  description: "Things the user ticks off as they do them, with a progress bar; each item is plain text.",
  props: z.object({ items: z.array(z.string()) }),
  component: ({ props }) => <ChecklistView items={props.items} />,
});

const Table = defineComponent({
  name: "Table",
  description:
    "A table: column headings, then rows of cells. Each cell is Markdown, so a source goes in as [name](url). Use it for comparisons.",
  props: z.object({ columns: z.array(z.string()), rows: z.array(z.array(z.string())) }),
  component: ({ props }) => (
    <div className={`${PANEL} min-w-0 overflow-x-auto`}>
      <table className="w-full border-collapse text-left text-[12.5px]">
        <thead>
          <tr>
            {props.columns.map((column, i) => (
              <th key={i} className="border-b border-content/10 px-3 py-2 font-semibold text-content/80">
                {withoutLinks(column)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {props.rows.map((row, r) => (
            <tr key={r} className="odd:bg-content/[0.025]">
              {row.map((cell, c) => (
                <td key={c} className={`px-3 py-1.5 align-top ${c === 0 ? "font-medium text-content" : "text-content/75"}`}>
                  <Markdown text={cell} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ),
});

const Code = defineComponent({
  name: "Code",
  description: "A block of code with a copy button: its language (e.g. python, bash), the code, and an optional title.",
  props: z.object({ language: z.string(), code: z.string(), title: z.string().optional() }),
  component: ({ props }) => (
    <div className="min-w-0">
      {props.title ? <p className={`${LABEL} mb-1`}>{props.title}</p> : null}
      <Markdown text={`\`\`\`${props.language}\n${props.code}\n\`\`\``} />
    </div>
  ),
});

/** A button shows plain words: Markdown links, code and emphasis marks the model slips in are dropped. */
export function plainLabel(option: string): string {
  return withoutLinks(option).replace(/[`*_]+/g, "").trim();
}

function ChoicesView({ question, options }: { question?: string; options: string[] }) {
  const { send, busy } = useContext(ReplyActionsContext);
  const [picked, setPicked] = useState<number | null>(null);
  return (
    <div className="min-w-0">
      {question ? <p className="mb-1.5 text-[12.5px] text-content/60">{withoutLinks(question)}</p> : null}
      <div className="flex flex-wrap gap-1.5">
        {options.map((option, i) => (
          <button
            key={i}
            type="button"
            disabled={busy || picked !== null}
            onClick={() => {
              if (send(option)) setPicked(i);
            }}
            className={`rounded-full border px-3 py-1 text-[12.5px] transition-colors disabled:cursor-default ${
              picked === i
                ? "border-accent bg-accent/15 text-orange-200"
                : "border-orange-400/30 text-orange-200/90 hover:bg-orange-400/10 disabled:opacity-45"
            }`}
          >
            {plainLabel(option)}
          </button>
        ))}
      </div>
    </div>
  );
}

const Choices = defineComponent({
  name: "Choices",
  description:
    "2–4 buttons the user taps to answer or pick what comes next; the tapped text is sent as their next message. Options are plain text, no Markdown. Optional question above them.",
  props: z.object({ options: z.array(z.string()), question: z.string().optional() }),
  component: ({ props }) => <ChoicesView options={props.options} question={props.question} />,
});

function QuizView(props: { question: string; options: string[]; answer: number; explanation: string }) {
  const [picked, setPicked] = useState<number | null>(null);
  const right = picked === props.answer;
  return (
    <div className={`${PANEL} min-w-0 p-3.5`}>
      <p className={LABEL}>Quick check</p>
      <p className="mt-1 text-[13.5px] font-medium text-content">{withoutLinks(props.question)}</p>
      <div className="mt-2.5 flex flex-col gap-1.5">
        {props.options.map((option, i) => {
          const shown = picked !== null;
          const state = !shown
            ? "border-content/12 hover:border-orange-400/40 hover:bg-orange-400/[0.06]"
            : i === props.answer
              ? "border-emerald-400/50 bg-emerald-400/10"
              : i === picked
                ? "border-rose-400/50 bg-rose-400/10"
                : "border-content/10 opacity-50";
          return (
            <button
              key={i}
              type="button"
              disabled={shown}
              onClick={() => setPicked(i)}
              className={`flex min-w-0 items-center gap-2 rounded-lg border px-3 py-1.5 text-left text-[13px] text-content ${state}`}
            >
              <span className="min-w-0 flex-1">{withoutLinks(option)}</span>
              {shown && i === props.answer ? <Check className="size-3.5 shrink-0 text-emerald-300" /> : null}
              {shown && i === picked && !right ? <X className="size-3.5 shrink-0 text-rose-300" /> : null}
            </button>
          );
        })}
      </div>
      {picked !== null ? (
        <div className="mt-2.5 text-[12.5px]">
          <p className={right ? "font-semibold text-emerald-300" : "font-semibold text-rose-300"}>
            {right ? "Right!" : "Not quite."}
          </p>
          <Markdown text={props.explanation} />
        </div>
      ) : null}
    </div>
  );
}

const Quiz = defineComponent({
  name: "Quiz",
  description:
    "A question to check understanding: the options, the 0-based index of the right one, and an explanation shown after the user picks.",
  props: z.object({
    question: z.string(),
    options: z.array(z.string()),
    answer: z.number(),
    explanation: z.string(),
  }),
  component: ({ props }) => <QuizView {...props} />,
});

const Stat = defineComponent({
  name: "Stat",
  description: "One key number: a label, the value (as text, with its unit), and an optional short note.",
  props: z.object({ label: z.string(), value: z.string(), note: z.string().optional() }),
  component: ({ props }) => (
    <div className={`${PANEL} min-w-0 px-3 py-2.5`}>
      <p className={LABEL}>{withoutLinks(props.label)}</p>
      <p className="mt-0.5 text-[20px] font-semibold leading-tight text-orange-300">{withoutLinks(props.value)}</p>
      {props.note ? <p className="mt-0.5 text-[11.5px] text-content/50">{withoutLinks(props.note)}</p> : null}
    </div>
  ),
});

const Columns = defineComponent({
  name: "Columns",
  description: "Parts side by side (2–3), e.g. Stats or Cards; they stack on a narrow screen.",
  props: z.object({ children: z.array(z.any()) }),
  component: ({ props, renderNode }) => (
    <div className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-[repeat(auto-fit,minmax(140px,1fr))]">
      {renderNode(props.children)}
    </div>
  ),
});

const BarChart = defineComponent({
  name: "BarChart",
  description: "Horizontal bars comparing amounts: a title, the labels, their numbers, and an optional unit.",
  props: z.object({
    title: z.string(),
    labels: z.array(z.string()),
    values: z.array(z.number()),
    unit: z.string().optional(),
  }),
  component: ({ props }) => {
    const top = Math.max(...props.values.filter(Number.isFinite), 0) || 1;
    return (
      <div className={`${PANEL} min-w-0 p-3.5`}>
        <p className="mb-2.5 text-[13px] font-semibold text-content">{withoutLinks(props.title)}</p>
        <div className="flex flex-col gap-1.5">
          {props.labels.map((label, i) => {
            const value = props.values[i] ?? 0;
            return (
              <div key={i} className="grid min-w-0 grid-cols-[minmax(0,7rem)_1fr_auto] items-center gap-2 text-[12px]">
                <span className="truncate text-content/70" title={withoutLinks(label)}>
                  {withoutLinks(label)}
                </span>
                <span className="h-2.5 overflow-hidden rounded-full bg-content/[0.07]">
                  <span
                    className="block h-full rounded-full bg-gradient-to-r from-orange-500 to-amber-300"
                    style={{ width: `${Math.max(0, (value / top) * 100)}%` }}
                  />
                </span>
                <span className="tabular-nums text-content/60">
                  {value}
                  {props.unit ? ` ${props.unit}` : ""}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    );
  },
});

function TabsView({ labels, panels }: { labels: string[]; panels: ReactNode[] }) {
  const [open, setOpen] = useState(0);
  return (
    <div className={`${PANEL} min-w-0`}>
      <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-content/10 px-2 pt-2">
        {labels.map((label, i) => (
          <button
            key={i}
            type="button"
            role="tab"
            aria-selected={open === i}
            onClick={() => setOpen(i)}
            className={`shrink-0 rounded-t-md border-b-2 px-2.5 pb-1.5 pt-1 text-[12.5px] ${
              open === i ? "border-accent text-content" : "border-transparent text-content/50 hover:text-content/80"
            }`}
          >
            {withoutLinks(label)}
          </button>
        ))}
      </div>
      <div className="flex min-w-0 flex-col gap-2.5 p-3">{panels[open] ?? null}</div>
    </div>
  );
}

const Tabs = defineComponent({
  name: "Tabs",
  description: "Switchable views: the tab labels, then one part per tab in the same order (e.g. one Code per language).",
  props: z.object({ labels: z.array(z.string()), panels: z.array(z.any()) }),
  component: ({ props, renderNode }) => (
    <TabsView labels={props.labels} panels={props.panels.map((panel) => renderNode(panel))} />
  ),
});

function DetailsView({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`${PANEL} min-w-0`}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] font-medium text-content hover:bg-content/[0.04]"
      >
        <ChevronDown className={`size-3.5 shrink-0 text-content/50 transition-transform ${open ? "" : "-rotate-90"}`} />
        {withoutLinks(title)}
      </button>
      {open ? <div className="flex min-w-0 flex-col gap-2.5 px-3 pb-3">{children}</div> : null}
    </div>
  );
}

const Details = defineComponent({
  name: "Details",
  description: "A collapsed section the user opens for more depth: a title and the parts inside.",
  props: z.object({ title: z.string(), children: z.array(z.any()) }),
  component: ({ props, renderNode }) => <DetailsView title={props.title}>{renderNode(props.children)}</DetailsView>,
});

export const chatLibrary = createLibrary({
  components: [Reply, Text, Card, Callout, Steps, Checklist, Table, Code, Choices, Quiz, Stat, Columns, BarChart, Tabs, Details],
  root: "Reply",
});

const EXAMPLE = [
  "root = Reply([intro, steps, pick])",
  'intro = Text("Three steps get you there:")',
  'steps = Steps(["Install it with `npm i x`", "Add the config file", "Run `x start`"])',
  'pick = Choices(["Show the config", "What can go wrong?"], "Next:")',
].join("\n");

/**
 * How the model writes a reply with pieces in it; put in the prompt by
 * chatPrompt.ts in place of its plain-Markdown advice.
 */
export const INTERACTIVE_FORMAT = chatLibrary.prompt({
  preamble:
    "Write your reply in Markdown. Where a visual or interactive piece helps the user more than prose would — " +
    "steps to follow, a comparison table, a checklist, key numbers, a chart, code, a quick quiz, or choices for what " +
    "to ask next — add it as a fenced block that opens with a line ```openui-lang and closes with a line ```, " +
    "holding one program in the language below. Prose can come before and after it. A short conversational answer " +
    "needs no piece at all: don't decorate for its own sake.",
  additionalRules: [
    "Each ```openui-lang block is one complete program with its own root = Reply([...]).",
    "Markdown goes only inside Text(...) or as the reply's prose, never bare inside a program.",
    "Strings are double-quoted; write a line break inside a string as \\n and a quote as \\\".",
    "End a reply that invites a follow-up with Choices: 2–4 short options, each sent as the user's next message. Choices is the last thing in the whole reply: put closing tips or notes inside the program as a Callout or Text before the Choices, never as prose after the block.",
    "Never say the same thing twice: a Text inside the program must not repeat the prose before the block.",
    "A link goes as [name](url) only where Markdown goes: Text, Steps, Table cells, a Callout's or Quiz's Markdown. Every other string is plain words.",
  ],
  examples: [EXAMPLE],
});

const SESSION_EXAMPLE = [
  "root = Reply([done, next])",
  'done = Checklist(["Fixed the date parsing in `src/dates.ts`", "Added two tests", "All 48 tests pass"])',
  'next = Choices(["Commit it", "Show me the diff", "Also handle time zones"], "Next:")',
].join("\n");

/**
 * The same pieces for a coding session (Claude Code, Codex), which draws its
 * replies through sessions/ui/SessionPane.tsx. Its work stays as it is: only
 * the closing message of a turn may carry one piece, to sum up and to offer
 * next steps. Given to Claude with `--append-system-prompt-file`
 * (sessions/model/sessionInteractive.ts) and to Codex as developer
 * instructions.
 */
export const SESSION_INTERACTIVE_FORMAT = chatLibrary.prompt({
  preamble:
    "You are working inside Watchman, a desktop app that shows this session to the user. Do your work exactly as " +
    "you normally would: code, file edits, commands and tool calls are unchanged, code stays in normal Markdown code " +
    "blocks, and most messages need nothing extra. Watchman can draw one small interactive piece at the end of your " +
    "final message of a turn: when it helps the user, add a fenced block that opens with a line ```openui-lang and " +
    "closes with a line ```, holding one program in the language below. Use it to sum up what you did (a Checklist " +
    "or Steps, a Table of results, a Stat) and to offer the user's likely next steps as Choices.",
  additionalRules: [
    "At most one ```openui-lang block per turn, at the very end of your final message, never in the middle of work.",
    "Never put code, diffs, file contents, logs or command output in a program: they stay in normal Markdown.",
    "Each ```openui-lang block is one complete program with its own root = Reply([...]).",
    "Strings are double-quoted; write a line break inside a string as \\n and a quote as \\\".",
    "Choices offer 2–4 short next steps, each sent back to you as the user's next message, and come last.",
    "Skip the block for a short answer, a question back to the user, or when there is nothing to sum up.",
  ],
  examples: [SESSION_EXAMPLE],
});
