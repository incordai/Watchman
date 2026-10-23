import type { ReplyQuestion } from "../model/replyQuestion";

/*
 * The buttons for a decision an agent asked in prose (`replyQuestion.ts`,
 * issue 31): the question, then one button per choice; a tap sends the choice
 * as the next message. Shown by `SessionPane.tsx` above its composer, so the
 * window, the phone and every pane get it.
 */
export function ReplyChoices({
  ask,
  onChoose,
}: {
  ask: ReplyQuestion;
  onChoose: (choice: string) => void;
}) {
  return (
    <div
      role="group"
      aria-label={ask.question}
      className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-sm"
    >
      <span className="mr-1 min-w-0 flex-1 basis-full text-muted-foreground sm:basis-auto">{ask.question}</span>
      {ask.choices.map((choice) => (
        <button
          key={choice}
          type="button"
          className="rounded-md border border-border bg-background px-3 py-1 font-medium text-foreground hover:bg-muted"
          onClick={() => onChoose(choice)}
        >
          {choice}
        </button>
      ))}
    </div>
  );
}
