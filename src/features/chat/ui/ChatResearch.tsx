import { Check, Globe, LoaderCircle, WandSparkles, X } from "../../../shared/ui/icons";

const ROW =
  "flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left text-content hover:bg-content/10";

/** The + menu's Research switch, under Talk to. */
export function ResearchMenuItem({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <>
      <p className="px-2 pb-1 pt-2 text-[10px] font-medium uppercase tracking-wide text-content/40">Mode</p>
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={on}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onToggle}
        className={ROW}
      >
        <Globe className="mt-0.5 size-4 shrink-0 text-orange-300/80" />
        <span className="min-w-0 flex-1">
          <span className="block text-[13px]">Research</span>
          <span className="block truncate text-[11px] leading-4 text-content/45">
            Small models search the web; your model answers
          </span>
        </span>
        {on ? <Check className="mt-0.5 size-3.5 shrink-0 text-accent" /> : null}
      </button>
    </>
  );
}

/** The + menu's Interactive replies switch, under Research. */
export function InteractiveMenuItem({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={on}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onToggle}
      className={ROW}
    >
      <WandSparkles className="mt-0.5 size-4 shrink-0 text-orange-300/80" />
      <span className="min-w-0 flex-1">
        <span className="block text-[13px]">Interactive replies</span>
        <span className="block truncate text-[11px] leading-4 text-content/45">
          Steps, tables, checklists, quizzes and choices you can tap
        </span>
      </span>
      {on ? <Check className="mt-0.5 size-3.5 shrink-0 text-accent" /> : null}
    </button>
  );
}

/** Beside the +, while Research is on. */
export function ResearchChip({ on, onClear }: { on: boolean; onClear: () => void }) {
  if (!on) return null;
  return (
    <span className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md bg-orange-400/10 pl-2 pr-1 text-[11.5px] text-orange-200/90">
      <Globe className="size-3 shrink-0" />
      Research
      <button
        type="button"
        aria-label="Turn off Research"
        title="Turn off Research"
        onMouseDown={(e) => e.preventDefault()}
        onClick={onClear}
        className="grid size-4 shrink-0 place-items-center rounded hover:bg-orange-400/15"
      >
        <X className="size-3" />
      </button>
    </span>
  );
}

/** What the research is doing, above the composer while a reply is on its way. */
export function ResearchStatus({ text }: { text: string }) {
  return (
    <p className="flex shrink-0 items-center gap-2 px-5 pb-2 text-[11.5px] text-content/45">
      <LoaderCircle className="size-3.5 shrink-0 animate-spin" />
      <span className="min-w-0 flex-1 truncate" title={text}>
        {text}
      </span>
    </p>
  );
}
