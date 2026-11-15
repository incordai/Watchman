import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { LAYER } from "../../../shared/lib/layers";
import { Check, MessageSquare } from "../../../shared/ui/icons";
import {
  CUSTOM_OPTION_ID,
  buildQuestionReply,
  isOtherOption,
  questionIsComplete,
  type UserQuestion,
  type UserQuestionOption,
  type UserQuestionPrompt,
  type UserQuestionReply,
} from "../model/userQuestion";
import { hasVisual, safeBackground } from "../model/questionVisuals";
import { usePaletteSwatches } from "./usePaletteSwatches";
import { usePreviewUrl } from "./usePreviewUrl";

/** An option's button props, with the mark of the option the keys move to. */
type OptionButtonProps = ComponentProps<"button"> & { "data-highlighted"?: "true" };

type Props = {
  prompt: UserQuestionPrompt;
  onReply: (requestId: number, reply: UserQuestionReply) => void;
  onInteraction?: (requestId: number) => void;
  /**
   * Inside a card that is only as tall as the window allows (`ApprovalToasts.tsx`): the questions
   * scroll in the space between the title and Send, which stay in view. Otherwise they scroll
   * within a share of the window's height.
   */
  bounded?: boolean;
};

/**
 * Every question of one ask together, each with its options (named, or drawn: swatches, a preview,
 * a CSS background, `questionVisuals.ts`) and "Other" where the agent allows a typed answer, and one
 * Send that answers them all (the owner, 2026-11-14: "ask many questions in one, not one by one").
 * A question left unanswered is skipped. In the transcript (`Composer.tsx`) and on the popup card
 * (`ApprovalToasts.tsx`) alike.
 */
export function QuestionForm({ prompt, onReply, onInteraction, bounded = false }: Props) {
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    if (prompt.autoResolveAt == null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [prompt.requestId, prompt.autoResolveAt]);

  const interact = () => {
    if (prompt.autoResolveAt != null) onInteraction?.(prompt.requestId);
  };

  useEffect(() => {
    setAnswers({});
    setCustom({});
  }, [prompt.requestId]);

  const questions = prompt.questions;
  const total = questions.length;
  const answered = questions.filter((question) => questionIsComplete(question, answers, custom)).length;
  if (total === 0) return null;

  const title = questions[0]?.header?.trim() || prompt.title?.trim() || "Question";

  return (
    <div
      className={bounded ? "flex min-h-0 flex-1 flex-col px-1.5 pb-1.5" : "px-1.5 pb-1.5"}
      data-question-form
      onPointerDownCapture={interact}
      onClickCapture={interact}
      onKeyDownCapture={interact}
      onPasteCapture={interact}
      onChangeCapture={interact}
    >
      <form
        className="flex min-h-0 flex-1 flex-col rounded-lg border border-content/10 bg-content/3 px-3 py-2.5"
        onSubmit={(event) => {
          event.preventDefault();
          if (answered > 0) onReply(prompt.requestId, buildQuestionReply(questions, answers, custom));
        }}
      >
        <div className="flex shrink-0 items-center gap-1.5">
          <MessageSquare className="size-3.5 shrink-0 text-content/45" strokeWidth={1.75} />
          <span className="min-w-0 flex-1 truncate text-[11px] text-content/50">{title}</span>
          {total > 1 ? <span className="shrink-0 text-[11px] text-content/40">{total} questions</span> : null}
          <button
            type="button"
            className="h-6 shrink-0 rounded-md px-1.5 text-[11px] text-content/55 hover:bg-content/10 hover:text-content"
            onClick={() => onReply(prompt.requestId, { kind: "skipped" })}
          >
            Skip
          </button>
        </div>
        <div
          data-question-body
          className={`mt-2 flex min-h-0 flex-col gap-4 overflow-y-auto pr-0.5 ${bounded ? "flex-1" : "max-h-[55vh]"}`}
        >
          {questions.map((question, index) => (
            <QuestionFields
              key={question.id}
              question={question}
              number={total > 1 ? index + 1 : undefined}
              selected={answers[question.id] ?? []}
              custom={custom[question.id] ?? ""}
              onSelect={(optionId) =>
                setAnswers((current) => ({
                  ...current,
                  [question.id]: nextSelection(question, current[question.id] ?? [], optionId),
                }))
              }
              onCustom={(value) => {
                setCustom((current) => ({ ...current, [question.id]: value }));
                setAnswers((current) => {
                  const selected = current[question.id] ?? [];
                  if (question.multiSelect) {
                    const without = selected.filter((id) => !isCustomId(question, id));
                    return { ...current, [question.id]: [...without, customOptionId(question)] };
                  }
                  return { ...current, [question.id]: [customOptionId(question)] };
                });
              }}
            />
          ))}
        </div>
        <div className="mt-2.5 flex shrink-0 items-center justify-end gap-2">
          {prompt.autoResolveAt != null ? (
            <span className="mr-auto text-[11px] text-content/40" title="Interact to keep this question open.">
              {prompt.autoResolveAt - now > 60_000
                ? "Optional question"
                : `Continues without an answer in ${Math.max(0, Math.ceil((prompt.autoResolveAt - now) / 1000))}s`}
            </span>
          ) : total > 1 ? (
            <span className="mr-auto text-[11px] text-content/45">
              {answered} of {total} answered
            </span>
          ) : null}
          <button type="submit" disabled={answered === 0} className="btn btn-primary btn-xs">
            Send
          </button>
        </div>
      </form>
    </div>
  );
}

function QuestionFields({
  question,
  number,
  selected,
  custom,
  onSelect,
  onCustom,
}: {
  question: UserQuestion;
  /** Its place among several questions; none for the only one. */
  number?: number;
  selected: string[];
  custom: string;
  onSelect: (optionId: string) => void;
  onCustom: (value: string) => void;
}) {
  const options = displayOptions(question);
  const customSelected = selected.some((id) => isCustomId(question, id));
  const customId = customOptionId(question);
  const [highlighted, setHighlighted] = useState(() => {
    const selectedIndex = options.findIndex((option) => selected.includes(option.id));
    return selectedIndex >= 0 ? selectedIndex : 0;
  });
  const [zoomed, setZoomed] = useState<{ src: string; label: string } | null>(null);
  const [fullPrompt, setFullPrompt] = useState(false);
  const optionButtons = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!zoomed) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setZoomed(null);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [zoomed]);

  const highlight = (index: number) => {
    setHighlighted(index);
    optionButtons.current[index]?.focus();
  };

  const onOptionKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const offset = event.key === "ArrowDown" ? 1 : -1;
      highlight((index + offset + options.length) % options.length);
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      highlight(event.key === "Home" ? 0 : options.length - 1);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelect(options[index].id);
      return;
    }

    const shortcut = Number(event.key);
    if (Number.isInteger(shortcut) && shortcut >= 1 && shortcut <= Math.min(options.length, 9)) {
      event.preventDefault();
      const shortcutIndex = shortcut - 1;
      highlight(shortcutIndex);
      onSelect(options[shortcutIndex].id);
    }
  };

  const drawn = options.filter(hasVisual);

  /** The props every option's button carries, drawn or named. */
  const buttonProps = (option: UserQuestionOption, optionIndex: number): OptionButtonProps => ({
    ref: (button: HTMLButtonElement | null) => {
      optionButtons.current[optionIndex] = button;
    },
    type: "button",
    "aria-pressed": selected.includes(option.id),
    "aria-keyshortcuts": optionIndex < 9 ? String(optionIndex + 1) : undefined,
    "data-highlighted": highlighted === optionIndex ? "true" : undefined,
    tabIndex: highlighted === optionIndex ? 0 : -1,
    onFocus: () => setHighlighted(optionIndex),
    onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => onOptionKeyDown(event, optionIndex),
    onClick: () => {
      setHighlighted(optionIndex);
      onSelect(option.id);
    },
  });

  return (
    <fieldset className="min-w-0" aria-label={question.header || question.prompt}>
      <p
        className={`cursor-pointer text-[13px] font-medium leading-snug text-content ${fullPrompt ? "" : "line-clamp-3"}`}
        title={question.prompt}
        onClick={() => setFullPrompt((open) => !open)}
      >
        {number !== undefined ? `${number}. ` : ""}
        {question.prompt}
      </p>
      {question.multiSelect ? <p className="mt-0.5 text-[11px] text-content/40">Select all that apply</p> : null}
      {options.length === 0 && question.allowCustom ? (
        <input
          value={custom}
          onChange={(event) => onCustom(event.target.value)}
          placeholder="Type your answer"
          className="mt-1.5 w-full rounded-md border border-content/15 bg-transparent px-2 py-1 text-[12px] text-content outline-none placeholder:text-content/35 focus:border-content/30"
        />
      ) : (
        <>
          {drawn.length > 0 ? (
            <>
              <p className="mt-1.5 text-[11px] text-content/45">{drawn.length} options</p>
              <div
                role="group"
                data-option-grid
                className="mt-1 grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-2"
              >
                {drawn.map((option) => (
                  <OptionCard
                    key={option.id}
                    option={option}
                    active={selected.includes(option.id)}
                    multiSelect={question.multiSelect}
                    buttonProps={buttonProps(option, options.indexOf(option))}
                    onEnlarge={(src) => setZoomed({ src, label: option.label })}
                  />
                ))}
              </div>
            </>
          ) : null}
          <div className="mt-1.5 flex flex-col gap-1" role="group">
            {options.map((option, optionIndex) => {
              if (hasVisual(option)) return null;
              const isCustom = isOtherOption(option) || option.id === CUSTOM_OPTION_ID;
              const active = selected.includes(option.id);
              return (
                <div key={option.id}>
                  <button
                    {...buttonProps(option, optionIndex)}
                    className={`flex w-full items-start gap-2 rounded-md border px-2 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent ${
                      active ? "border-content/35 bg-selection" : "border-content/10 hover:bg-content/5"
                    }`}
                  >
                    <span
                      aria-hidden
                      className={`mt-0.5 grid size-3.5 shrink-0 place-items-center border ${
                        question.multiSelect ? "rounded-[3px]" : "rounded-full"
                      } ${active ? "border-content bg-content text-background-base" : "border-content/30"}`}
                    >
                      {active ? <Check className="size-2.5" strokeWidth={2.5} /> : null}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[12px] leading-snug text-content">{option.label}</span>
                      {option.description ? (
                        <span
                          className="mt-0.5 line-clamp-3 block text-[11px] leading-snug text-content/50"
                          title={option.description}
                        >
                          {option.description}
                        </span>
                      ) : null}
                    </span>
                  </button>
                  {isCustom && (active || customSelected) ? (
                    <input
                      value={custom}
                      onChange={(event) => onCustom(event.target.value)}
                      placeholder="Type your answer"
                      className="mt-1 w-full rounded-md border border-content/15 bg-transparent px-2 py-1 text-[12px] text-content outline-none placeholder:text-content/35 focus:border-content/30"
                      onClick={(event) => event.stopPropagation()}
                      onFocus={() => {
                        if (!customSelected) onSelect(customId);
                      }}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        </>
      )}
      {zoomed
        ? createPortal(
            <div
              role="dialog"
              aria-label={`Preview: ${zoomed.label}`}
              data-preview-zoom
              style={{ zIndex: LAYER.dialog }}
              className="fixed inset-0 grid place-items-center bg-black/70 p-4"
              onClick={() => setZoomed(null)}
            >
              <img src={zoomed.src} alt={zoomed.label} className="max-h-full max-w-full rounded-lg object-contain" />
            </div>,
            document.body,
          )
        : null}
    </fieldset>
  );
}

/**
 * One drawn option as a card in the grid: its picture (a CSS background, an image the agent made,
 * or a row of colour chips, light over dark), its name with a small tag, and its description. The
 * card is the option's button; a preview image has its own button to open it larger.
 */
function OptionCard({
  option,
  active,
  multiSelect,
  buttonProps,
  onEnlarge,
}: {
  option: UserQuestionOption;
  active: boolean;
  multiSelect: boolean;
  buttonProps: OptionButtonProps;
  onEnlarge: (src: string) => void;
}) {
  const src = usePreviewUrl(option.preview);
  const background = safeBackground(option.css);
  // A palette option shows the engine's set: the colours DESIGN.md will hold (`designPalette.ts`).
  const fromEngine = usePaletteSwatches(option.palette);
  const swatches = fromEngine?.swatches ?? option.swatches;
  const darkSwatches = fromEngine?.darkSwatches ?? option.darkSwatches;
  return (
    <div className="relative">
      <button
        {...buttonProps}
        data-option-card
        className={`flex h-full w-full flex-col overflow-hidden rounded-lg border text-left focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent ${
          active ? "border-accent ring-2 ring-accent/60" : "border-content/15 hover:border-content/35"
        }`}
      >
        <span className="relative block h-20 w-full shrink-0 overflow-hidden bg-content/5">
          {background ? (
            <span className="block size-full" style={{ background }} data-option-css />
          ) : src ? (
            <img src={src} alt="" className="size-full object-cover" />
          ) : swatches?.length || darkSwatches?.length ? (
            <span className="flex size-full flex-col" data-option-swatches>
              {[swatches, darkSwatches].map((row, index) =>
                row?.length ? (
                  <span key={index} className="flex flex-1" title={index === 0 ? "Light" : "Dark"}>
                    {row.map((colour, chip) => (
                      <span key={`${colour}-${chip}`} className="flex-1" style={{ background: colour }} title={colour} />
                    ))}
                  </span>
                ) : null,
              )}
            </span>
          ) : null}
          {active ? (
            <span
              aria-hidden
              className={`absolute top-1.5 left-1.5 grid size-4 place-items-center bg-accent text-background-base ${
                multiSelect ? "rounded-[3px]" : "rounded-full"
              }`}
            >
              <Check className="size-3" strokeWidth={2.5} />
            </span>
          ) : null}
        </span>
        <span className="flex min-w-0 flex-col gap-0.5 p-2">
          <span className="flex items-center gap-1.5">
            <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-content" title={option.label}>
              {option.label}
            </span>
            {option.tag ? (
              <span className="shrink-0 rounded bg-content/10 px-1 text-[10px] text-content/60">{option.tag}</span>
            ) : null}
          </span>
          {option.description ? (
            <span className="line-clamp-2 text-[11px] leading-snug text-content/55" title={option.description}>
              {option.description}
            </span>
          ) : null}
        </span>
      </button>
      {src ? (
        <button
          type="button"
          aria-label={`Enlarge the preview of ${option.label}`}
          className="absolute top-1.5 right-1.5 rounded bg-black/55 px-1.5 py-0.5 text-[10px] text-white hover:bg-black/75"
          onClick={() => onEnlarge(src)}
        >
          Enlarge
        </button>
      ) : null}
    </div>
  );
}

function displayOptions(question: UserQuestion): UserQuestion["options"] {
  if (question.options.length === 0) return question.options;
  if (question.options.some(isOtherOption) || !question.allowCustom) {
    return question.options;
  }
  return [...question.options, { id: CUSTOM_OPTION_ID, label: "Other" }];
}

function customOptionId(question: UserQuestion): string {
  return question.options.find(isOtherOption)?.id ?? CUSTOM_OPTION_ID;
}

function isCustomId(question: UserQuestion, optionId: string): boolean {
  return optionId === CUSTOM_OPTION_ID || optionId === customOptionId(question);
}

function nextSelection(question: UserQuestion, current: string[], optionId: string): string[] {
  if (!question.multiSelect) return [optionId];
  if (current.includes(optionId)) {
    return current.filter((id) => id !== optionId);
  }
  if (isCustomId(question, optionId)) {
    return [...current.filter((id) => !isCustomId(question, id)), optionId];
  }
  return [...current, optionId];
}
