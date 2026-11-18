// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  questionsFromUnknown,
  selectedAnswerLabels,
  type UserQuestion,
  type UserQuestionReply,
} from "../../../../features/sessions/model/userQuestion";
import { asRecord } from "./codexProtocol";

export function codexQuestions(params: unknown): UserQuestion[] {
  const raw = asRecord(params)?.questions;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("Codex sent an unsupported user-input request.");
  }
  // The shared question UI stores answers in the transcript and is not a
  // secure credential-entry surface. Never send secret questions to it.
  if (raw.some((question) => asRecord(question)?.isSecret === true)) {
    throw new Error(
      "Codex requested secret input. Watchman cannot collect secret answers securely.",
    );
  }
  const questions = questionsFromUnknown({
    questions: raw.map((question) => {
      const rec = asRecord(question);
      if (
        !rec ||
        typeof rec.id !== "string" ||
        !rec.id.trim() ||
        rec.id !== rec.id.trim() ||
        typeof rec.question !== "string" ||
        !rec.question.trim() ||
        (rec.options != null &&
          (!Array.isArray(rec.options) ||
            rec.options.some((option) => {
              const label = asRecord(option)?.label;
              return typeof label !== "string" || !label.trim();
            })))
      ) {
        throw new Error("Codex sent an unsupported user-input question.");
      }
      return {
        ...rec,
        allowCustom:
          rec.isOther === true ||
          rec.options == null ||
          (Array.isArray(rec.options) && rec.options.length === 0),
      };
    }),
  });
  if (new Set(raw.map((q) => asRecord(q)?.id)).size !== raw.length) {
    throw new Error("Codex sent duplicate user-input question IDs.");
  }
  return questions;
}

/**
 * The questions on an agentMessage item from `request_user_input_async` (Codex
 * 0.167+): `{title, options: string[] | null}`, no ids, so they are numbered q1,
 * q2. Null when the item asks nothing or the shape is not one the card can draw;
 * the message then shows as text. Raised by `codex.ts` handleNotification.
 */
export function codexAsyncQuestions(item: unknown): UserQuestion[] | null {
  const rec = asRecord(item);
  if (rec?.type !== "agentMessage") return null;
  const raw = rec.questions;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const parsed = raw.map((question, index) => {
    const entry = asRecord(question);
    const title = entry?.title;
    const options = entry?.options ?? [];
    if (
      typeof title !== "string" ||
      !title.trim() ||
      !Array.isArray(options) ||
      options.some((option) => typeof option !== "string" || !option.trim())
    ) {
      return null;
    }
    return { id: `q${index + 1}`, question: title, options, allowCustom: true };
  });
  if (parsed.some((question) => question === null)) return null;
  const questions = questionsFromUnknown({ questions: parsed });
  return questions.length === raw.length ? questions : null;
}

export function codexQuestionResponse(
  questions: UserQuestion[],
  reply: UserQuestionReply,
): { answers: Record<string, { answers: string[] }> } {
  if (reply.kind === "skipped") return { answers: {} };
  return {
    answers: Object.fromEntries(
      questions.flatMap((question) => {
        const answers = selectedAnswerLabels(question, reply);
        return answers.length ? [[question.id, { answers }]] : [];
      }),
    ),
  };
}
