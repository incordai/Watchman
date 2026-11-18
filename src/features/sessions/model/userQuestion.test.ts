// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import {
  CUSTOM_OPTION_ID,
  answerByMessage,
  buildQuestionReply,
  questionAnswersComplete,
  questionIsComplete,
  questionCardText,
  questionPromptTitle,
  questionReplyText,
  questionsFromUnknown,
  selectedAnswerLabels,
} from "./userQuestion";

describe("questionReplyText", () => {
  const questions = questionsFromUnknown({
    questions: [
      {
        id: "q1",
        question: "What kind of pool game would you like?",
        options: ["Solo practice", "Local two-player 8-ball"],
      },
      {
        id: "q2",
        question: "How should it look and feel?",
        options: ["Classic green felt", "Modern dark lounge"],
      },
      { id: "q3", question: "Pick colours", multiSelect: true, options: ["Red", "Blue"] },
    ],
  });

  it("writes each answered question and its answer on a line of its own", () => {
    expect(
      questionReplyText(questions, {
        kind: "answered",
        answers: { q1: ["Local two-player 8-ball"], q2: [CUSTOM_OPTION_ID], q3: ["Red", "Blue"] },
        custom: { q2: "Neon arcade" },
      }),
    ).toBe(
      "What kind of pool game would you like? Local two-player 8-ball\n" +
        "How should it look and feel? Neon arcade\n" +
        "Pick colours: Red, Blue",
    );
  });

  // Fails if an async card's answer is not sent as one message, if a skip sends
  // anything, or if a card the agent waits on is taken off its own reply path.
  it("answers a card whose turn has ended as one message, and a skip as none", () => {
    const prompt = { requestId: 7, questions, answerAsMessage: true };
    const close = vi.fn();
    const send = vi.fn();
    const answered = {
      kind: "answered" as const,
      answers: { q1: ["Local two-player 8-ball"], q2: ["Classic green felt"] },
    };
    expect(answerByMessage(prompt, 7, answered, close, send)).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    expect(send.mock.calls).toEqual([
      [
        "What kind of pool game would you like? Local two-player 8-ball\nHow should it look and feel? Classic green felt",
      ],
    ]);

    close.mockClear();
    send.mockClear();
    expect(answerByMessage(prompt, 7, { kind: "skipped" }, close, send)).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();

    close.mockClear();
    expect(answerByMessage({ ...prompt, answerAsMessage: undefined }, 7, answered, close, send)).toBe(false);
    expect(answerByMessage(prompt, 8, answered, close, send)).toBe(false);
    expect(answerByMessage(undefined, 7, answered, close, send)).toBe(false);
    expect(close).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("writes the card itself as text for the transcript", () => {
    expect(questionCardText(questions)).toBe(
      "What kind of pool game would you like? (Solo practice / Local two-player 8-ball)\n" +
        "How should it look and feel? (Classic green felt / Modern dark lounge)\n" +
        "Pick colours (Red / Blue)",
    );
    expect(questionCardText([{ ...questions[0]!, options: [] }])).toBe(
      "What kind of pool game would you like?",
    );
  });

  it("leaves out an unanswered question, and is empty when skipped", () => {
    expect(
      questionReplyText(questions, { kind: "answered", answers: { q2: ["Classic green felt"] } }),
    ).toBe("How should it look and feel? Classic green felt");
    expect(questionReplyText(questions, { kind: "skipped" })).toBe("");
  });
});

describe("questionsFromUnknown", () => {
  it("parses Claude-style AskUserQuestion input", () => {
    const questions = questionsFromUnknown({
      questions: [
        {
          header: "Format",
          question: "How should I format the output?",
          multiSelect: false,
          options: [
            { label: "Summary", description: "Brief overview" },
            { label: "Detailed", description: "Full explanation" },
          ],
        },
        {
          header: "Sections",
          question: "Which sections should I include?",
          multiSelect: true,
          options: [
            { label: "Introduction" },
            { label: "Conclusion" },
          ],
        },
      ],
    });
    expect(questions).toHaveLength(2);
    expect(questions[0]).toMatchObject({
      prompt: "How should I format the output?",
      header: "Format",
      multiSelect: false,
      allowCustom: true,
    });
    expect(questions[1]?.multiSelect).toBe(true);
    expect(questionPromptTitle(questions)).toBe("Format");
  });

  it("parses Cursor-style ask_question params without adding Other", () => {
    const questions = questionsFromUnknown({
      title: "Need input",
      questions: [
        {
          id: "q1",
          prompt: "Which mode should I use?",
          allowMultiple: true,
          options: [
            { id: "agent", label: "Agent" },
            { id: "plan", label: "Plan" },
          ],
        },
      ],
    });
    expect(questions[0]).toMatchObject({
      id: "q1",
      prompt: "Which mode should I use?",
      multiSelect: true,
      allowCustom: false,
    });
    expect(questions[0]?.options.map((option) => option.id)).toEqual([
      "agent",
      "plan",
    ]);
  });

  it("honors OpenCode custom/multiple flags", () => {
    const questions = questionsFromUnknown({
      questions: [
        {
          question: "Pick a name",
          multiple: false,
          custom: false,
          options: [{ label: "Alpha" }],
        },
      ],
    });
    expect(questions[0]).toMatchObject({
      prompt: "Pick a name",
      multiSelect: false,
      allowCustom: false,
    });
  });
});

describe("question answers", () => {
  const questions = questionsFromUnknown({
    questions: [
      {
        question: "Which file?",
        options: [{ label: "a.ts" }, { label: "b.ts" }],
      },
    ],
  });
  const question = questions[0]!;

  it("requires a selection before continue", () => {
    expect(questionAnswersComplete(questions, {}, {})).toBe(false);
    expect(
      questionAnswersComplete(questions, { [question.id]: ["a.ts"] }, {}),
    ).toBe(true);
  });

  it("requires custom text when Other is selected", () => {
    expect(
      questionAnswersComplete(
        questions,
        { [question.id]: [CUSTOM_OPTION_ID] },
        {},
      ),
    ).toBe(false);
    expect(
      questionAnswersComplete(
        questions,
        { [question.id]: [CUSTOM_OPTION_ID] },
        { [question.id]: "c.ts" },
      ),
    ).toBe(true);
  });

  it("maps selected ids back to labels and custom text", () => {
    expect(
      selectedAnswerLabels(question, {
        kind: "answered",
        answers: { [question.id]: ["b.ts"] },
      }),
    ).toEqual(["b.ts"]);
    expect(
      selectedAnswerLabels(question, {
        kind: "answered",
        answers: { [question.id]: [CUSTOM_OPTION_ID] },
        custom: { [question.id]: "c.ts" },
      }),
    ).toEqual(["c.ts"]);
  });
});

describe("buildQuestionReply", () => {
  const questions = questionsFromUnknown({
    questions: [
      {
        question: "Language?",
        header: "Language",
        options: [{ label: "TypeScript" }, { label: "JavaScript" }],
      },
      {
        question: "Which files?",
        header: "Files",
        multiSelect: true,
        options: [{ label: "a.ts" }, { label: "b.ts" }],
      },
    ],
  });
  const language = questions[0]!;
  const files = questions[1]!;

  it("skips the whole prompt when no question was answered", () => {
    expect(buildQuestionReply(questions, {}, {})).toEqual({ kind: "skipped" });
    expect(questionIsComplete(language, {}, {})).toBe(false);
  });

  it("keeps answers for questions that were filled and drops skipped ones", () => {
    expect(
      buildQuestionReply(
        questions,
        { [files.id]: ["a.ts", "b.ts"] },
        {},
      ),
    ).toEqual({
      kind: "answered",
      answers: { [files.id]: ["a.ts", "b.ts"] },
    });
  });

  it("includes every completed question", () => {
    expect(
      buildQuestionReply(
        questions,
        {
          [language.id]: [CUSTOM_OPTION_ID],
          [files.id]: ["a.ts"],
        },
        { [language.id]: "Python" },
      ),
    ).toEqual({
      kind: "answered",
      answers: {
        [language.id]: [CUSTOM_OPTION_ID],
        [files.id]: ["a.ts"],
      },
      custom: { [language.id]: "Python" },
    });
  });
});
