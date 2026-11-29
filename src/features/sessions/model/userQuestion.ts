// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { optionLook, splitOptionText, type OptionVisual } from "./questionVisuals";

/** Shared clarifying-question model for every harness that can ask the user. */

export const CUSTOM_OPTION_ID = "__custom__";

/** An option may be drawn too: swatches, a preview image, a CSS background (`questionVisuals.ts`). */
export type UserQuestionOption = {
  id: string;
  label: string;
  description?: string;
} & OptionVisual;

export type UserQuestion = {
  id: string;
  header?: string;
  prompt: string;
  multiSelect: boolean;
  allowCustom: boolean;
  options: UserQuestionOption[];
};

export type UserQuestionPrompt = {
  requestId: number;
  title?: string;
  questions: UserQuestion[];
  /** Deadline owned by the harness; interaction can disable automatic skipping. */
  autoResolveAt?: number;
  /**
   * The agent's turn ends after asking (Codex's `request_user_input_async`), so the
   * card outlives the turn (`apply.ts` stopStreaming), is kept in the transcript
   * (`Block.askedQuestion`, so it survives a restart) and the answer is the owner's
   * next message (`answerByMessage`), not a reply to the harness.
   */
  answerAsMessage?: boolean;
};

export type UserQuestionReply =
  | {
      kind: "answered";
      answers: Record<string, string[]>;
      custom?: Record<string, string>;
    }
  | { kind: "skipped" };

export function questionsFromUnknown(value: unknown): UserQuestion[] {
  const rec = asRecord(value);
  const nested =
    asRecord(rec?.input) ?? asRecord(rec?.params) ?? asRecord(rec?.question);
  const raw = firstArray(
    rec?.questions,
    nested?.questions,
    Array.isArray(value) ? value : undefined,
  );
  const usedIds = new Set<string>();
  return raw.flatMap((item, index) => {
    const parsed = questionFromUnknown(item, index, usedIds);
    return parsed ? [parsed] : [];
  });
}

export function questionPromptTitle(questions: UserQuestion[]): string {
  const first = questions[0];
  return first?.header || first?.prompt || "Question";
}

/**
 * Where a gallery option's picks are kept among a form's typed answers (`custom`): their own key, so the picks
 * (`ui/BackgroundGallery.tsx`) never mix with an "Other" answer to the same question.
 */
export function galleryKey(questionId: string, optionId: string): string {
  return `${questionId}#gallery:${optionId}`;
}

const isGallery = (question: UserQuestion, id: string) => Boolean(question.options.find((item) => item.id === id)?.gallery);

export function questionIsComplete(
  question: UserQuestion,
  answers: Record<string, string[]>,
  custom: Record<string, string> = {},
): boolean {
  const selected = answers[question.id] ?? [];
  if (selected.length === 0) {
    return question.allowCustom && !!custom[question.id]?.trim();
  }
  if (!question.multiSelect && selected.length !== 1) return false;
  return selected.every((id) => {
    // A gallery is answered by what was picked in it.
    if (isGallery(question, id)) return !!custom[galleryKey(question.id, id)]?.trim();
    if (!isCustomSelection(question, id)) return true;
    return !!custom[question.id]?.trim();
  });
}

export function questionAnswersComplete(
  questions: UserQuestion[],
  answers: Record<string, string[]>,
  custom: Record<string, string> = {},
): boolean {
  if (questions.length === 0) return false;
  return questions.every((question) =>
    questionIsComplete(question, answers, custom),
  );
}

/** Skip every question → skipped. Any answered question → answered with those only. */
export function buildQuestionReply(
  questions: UserQuestion[],
  answers: Record<string, string[]>,
  custom: Record<string, string> = {},
): UserQuestionReply {
  const answered = questions.filter((question) =>
    questionIsComplete(question, answers, custom),
  );
  if (answered.length === 0) return { kind: "skipped" };
  const nextAnswers: Record<string, string[]> = {};
  const nextCustom: Record<string, string> = {};
  for (const question of answered) {
    const selected = answers[question.id];
    if (selected?.length) nextAnswers[question.id] = selected;
    const text = custom[question.id]?.trim();
    if (text) nextCustom[question.id] = text;
    for (const id of selected ?? []) {
      const picked = isGallery(question, id) ? custom[galleryKey(question.id, id)]?.trim() : undefined;
      if (picked) nextCustom[galleryKey(question.id, id)] = picked;
    }
  }
  return {
    kind: "answered",
    answers: nextAnswers,
    ...(Object.keys(nextCustom).length > 0 ? { custom: nextCustom } : {}),
  };
}

export function selectedAnswerLabels(
  question: UserQuestion,
  reply: Extract<UserQuestionReply, { kind: "answered" }>,
): string[] {
  const custom = reply.custom?.[question.id]?.trim();
  const selected = reply.answers[question.id] ?? [];
  if (selected.length === 0 && custom && question.allowCustom) return [custom];
  return selected.flatMap((id) => {
    if (isCustomSelection(question, id)) return custom ? [custom] : [];
    const option = question.options.find((item) => item.id === id);
    const label = option?.label.trim() || id.trim();
    // A gallery's answer is what was picked in it, after its name: "Pick the backgrounds: page-background-light: …".
    const picked = option?.gallery ? reply.custom?.[galleryKey(question.id, id)]?.trim() : undefined;
    if (picked) return [`${label}: ${picked}`];
    return label ? [label] : [];
  });
}

/** The card as text, one question per line with its options: "Which file? (a.ts / b.ts)". */
export function questionCardText(questions: UserQuestion[]): string {
  return questions
    .map((question) => {
      const labels = question.options.map((option) => option.label);
      return labels.length > 0
        ? `${question.prompt} (${labels.join(" / ")})`
        : question.prompt;
    })
    .join("\n");
}

/** Each answered question and its answer, one per line: "Which file? a.ts". Empty when nothing was answered. */
export function questionReplyText(
  questions: UserQuestion[],
  reply: UserQuestionReply,
): string {
  if (reply.kind === "skipped") return "";
  return questions
    .flatMap((question) => {
      const labels = selectedAnswerLabels(question, reply);
      if (labels.length === 0) return [];
      const prompt = question.prompt.trim();
      const separator = /[?:.!]$/.test(prompt) ? " " : ": ";
      return [`${prompt}${separator}${labels.join(", ")}`];
    })
    .join("\n");
}

/**
 * Topic: question request identity matching
 * Matches question/approval request IDs safely across live numeric IDs, NaN, and persisted null IDs.
 */
export function sameRequestId(
  a: number | null | undefined,
  b: number | null | undefined,
): boolean {
  return (a == null && b == null) || Object.is(a, b);
}

/**
 * The reply to a card that is answered by message (`answerAsMessage`): the card
 * closes, and an answer goes as the owner's next message; a skip sends nothing.
 * False for any other card, which the harness answers (`respondHarnessQuestion`).
 * Called by `useTurnControls.ts` onQuestionReply.
 */
export function answerByMessage(
  prompt: UserQuestionPrompt | undefined,
  requestId: number,
  reply: UserQuestionReply,
  close: () => void,
  send: (text: string) => void,
): boolean {
  if (!prompt?.answerAsMessage || !sameRequestId(prompt.requestId, requestId)) return false;
  close();
  const text = questionReplyText(prompt.questions, reply);
  if (text) send(text);
  return true;
}

export function isCustomSelection(
  question: UserQuestion,
  optionId: string,
): boolean {
  if (optionId === CUSTOM_OPTION_ID) return true;
  const option = question.options.find((item) => item.id === optionId);
  return option ? isOtherOption(option) : false;
}

export function isOtherOption(option: UserQuestionOption): boolean {
  return option.id === CUSTOM_OPTION_ID || /^other$/i.test(option.label.trim());
}

function questionFromUnknown(
  value: unknown,
  index: number,
  usedIds: Set<string>,
): UserQuestion | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const prompt =
    stringField(rec, "question") ??
    stringField(rec, "prompt") ??
    stringField(rec, "text") ??
    stringField(rec, "header");
  const options = optionsFromUnknown(rec.options);
  const allowCustom = customAllowed(rec, options);
  if (!prompt && options.length === 0 && !allowCustom) return null;
  const header = stringField(rec, "header") ?? stringField(rec, "title");
  return {
    id: uniqueId(
      stringField(rec, "id") ?? prompt ?? header ?? `q${index + 1}`,
      usedIds,
    ),
    ...(header ? { header } : {}),
    prompt: prompt || header || `Question ${index + 1}`,
    multiSelect:
      rec.multiSelect === true ||
      rec.allowMultiple === true ||
      rec.multiple === true,
    allowCustom,
    options,
  };
}

function optionsFromUnknown(value: unknown): UserQuestionOption[] {
  if (!Array.isArray(value)) return [];
  const usedIds = new Set<string>();
  return value.flatMap((item) => {
    if (typeof item === "string" && item.trim()) {
      // A plain string (Codex's async questions): its name, then its visual lines and words.
      const { label, rest } = splitOptionText(item);
      if (!label) return [];
      const look = optionLook(label, rest);
      return [
        {
          id: uniqueId(label, usedIds),
          label,
          ...(look.description ? { description: look.description } : {}),
          ...look.visual,
        },
      ];
    }
    const rec = asRecord(item);
    if (!rec) return [];
    const label =
      stringField(rec, "label") ??
      stringField(rec, "value") ??
      stringField(rec, "text") ??
      stringField(rec, "id");
    if (!label) return [];
    // The visual comes as the option's own fields or as lines at the end of its description,
    // else from a label that names a colour.
    const look = optionLook(
      label,
      stringField(rec, "description") ?? stringField(rec, "detail") ?? "",
      rec,
    );
    const description = look.description;
    return [
      {
        id: uniqueId(
          stringField(rec, "id") ??
            stringField(rec, "optionId") ??
            stringField(rec, "value") ??
            label,
          usedIds,
        ),
        label,
        ...(description ? { description } : {}),
        ...look.visual,
      },
    ];
  });
}

function customAllowed(
  rec: Record<string, unknown>,
  options: UserQuestionOption[],
): boolean {
  if (typeof rec.custom === "boolean") return rec.custom;
  if (typeof rec.allowCustom === "boolean") return rec.allowCustom;
  if (options.some(isOtherOption)) return true;
  // Cursor-style options carry stable ids; Claude/OpenCode/Grok add Other in the UI.
  if (stringField(rec, "prompt") && !stringField(rec, "question")) return false;
  return true;
}

function uniqueId(seed: string, used: Set<string>): string {
  const base = seed.trim() || "option";
  let next = base;
  let n = 2;
  while (used.has(next)) {
    next = `${base}:${n}`;
    n += 1;
  }
  used.add(next);
  return next;
}

function firstArray(...values: unknown[]): unknown[] {
  for (const value of values) {
    if (Array.isArray(value)) return value;
  }
  return [];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function stringField(
  rec: Record<string, unknown> | null | undefined,
  key: string,
): string | undefined {
  if (!rec) return undefined;
  const value = rec[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
