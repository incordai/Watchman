// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { CUSTOM_OPTION_ID } from "../../../../features/sessions/model/userQuestion";
import { codexAsyncQuestions, codexQuestions, codexQuestionResponse } from "./codexQuestions";

describe("Codex question protocol", () => {
  it("returns selected labels and free text under the provider's IDs", () => {
    const questions = codexQuestions({
      questions: [
        {
          id: "scope",
          question: "Which scope?",
          isOther: true,
          options: [{ label: "Workspace" }],
        },
        { id: "reason", question: "Why?", isOther: false, options: null },
        { id: "skipped", question: "Anything else?", options: null },
      ],
    });
    expect(
      codexQuestionResponse(questions, {
        kind: "answered",
        answers: { scope: [CUSTOM_OPTION_ID] },
        custom: { scope: "Selected folder", reason: "Read docs" },
      }),
    ).toEqual({
      answers: {
        scope: { answers: ["Selected folder"] },
        reason: { answers: ["Read docs"] },
      },
    });
  });

  // The older item/tool/requestUserInput: options are {label, description}; the picture rides
  // at the end of the description. Fails if those lines show as text or are lost.
  it("draws an option's picture from the lines at the end of its description", () => {
    const [question] = codexQuestions({
      questions: [
        {
          id: "look",
          question: "Which palette?",
          options: [
            { label: "Ocean", description: "Calm.\nswatches: #0b1020 #1d4ed8\ntag: Cool" },
            { label: "Coral", description: "Warm." },
          ],
        },
      ],
    });
    expect(question!.options).toEqual([
      { id: "Ocean", label: "Ocean", description: "Calm.", tag: "Cool", swatches: ["#0b1020", "#1d4ed8"] },
      { id: "Coral", label: "Coral", description: "Warm.", swatches: ["#ff7f50"] },
    ]);
  });

  it("does not offer an extra free-text choice for a closed question", () => {
    const [question] = codexQuestions({
      questions: [
        {
          id: "q",
          question: "Continue?",
          isOther: false,
          options: [{ label: "Yes" }, { label: "No" }],
        },
      ],
    });
    expect(question.allowCustom).toBe(false);
    expect(
      codexQuestionResponse([question], {
        kind: "answered",
        answers: { q: ["No"] },
      }),
    ).toEqual({ answers: { q: { answers: ["No"] } } });
  });

  it.each([
    { questions: [] },
    { questions: [{ question: "Missing ID" }] },
    {
      questions: [
        { id: "a", question: "One" },
        { id: "a", question: "Two" },
      ],
    },
    { questions: [{ id: " key ", question: "Invalid ID" }] },
    { questions: [{ id: "q", question: "Malformed choices", options: {} }] },
    {
      questions: [{ id: "q", question: "Missing choice label", options: [{}] }],
    },
    { questions: [{ id: "q", question: "Secret", isSecret: true }] },
  ])("rejects unsupported input without exposing a broken form", (input) => {
    expect(() => codexQuestions(input)).toThrow();
  });
});

// Codex 0.167's request_user_input_async: the questions ride on an agentMessage item.
describe("Codex async questions", () => {
  const item = {
    type: "agentMessage",
    id: "call_633f",
    text: "What kind of pool game would you like?\n- Solo practice",
    phase: "final_answer",
    delivery: "async",
    questions: [
      {
        title: "What kind of pool game would you like?",
        options: [
          "Solo practice: pocket all balls with a shot counter",
          "Local two-player 8-ball",
          "Solo timed challenge",
        ],
      },
      {
        title: "How should it look and feel?",
        options: ["Classic green felt", "Modern dark lounge", "Playful"],
      },
    ],
  };

  it("builds one question per title, with stable ids, string options as labels and a custom answer", () => {
    const questions = codexAsyncQuestions(item);
    expect(
      questions?.map((q) => [q.id, q.prompt, q.allowCustom, q.multiSelect]),
    ).toEqual([
      ["q1", "What kind of pool game would you like?", true, false],
      ["q2", "How should it look and feel?", true, false],
    ]);
    expect(questions?.[0].options.map((o) => o.label)).toEqual(
      item.questions[0].options,
    );
    expect(questions?.[1].options.map((o) => o.label)).toEqual(
      item.questions[1].options,
    );
    expect(codexAsyncQuestions(item)).toEqual(questions);
  });

  it("takes a question without options as free text", () => {
    expect(
      codexAsyncQuestions({
        ...item,
        questions: [{ title: "Name it?", options: null }],
      }),
    ).toEqual([
      {
        id: "q1",
        prompt: "Name it?",
        multiSelect: false,
        allowCustom: true,
        options: [],
      },
    ]);
  });

  it.each([{ questions: null }, { questions: [] }, { questions: undefined }])(
    "is not a card when the message carries no questions (%o)",
    (patch) => {
      expect(
        codexAsyncQuestions({ ...item, ...patch, delivery: null }),
      ).toBeNull();
    },
  );

  it.each([
    { questions: [{ options: ["A"] }] },
    { questions: [{ title: "  ", options: ["A"] }] },
    { questions: [{ title: "Pick", options: "A" }] },
    { questions: [{ title: "Pick", options: ["A", 2] }] },
    { questions: [{ title: "Pick", options: ["A", " "] }] },
    { questions: ["Pick"] },
    { questions: {} },
  ])("refuses a shape it cannot draw (%o)", (patch) => {
    expect(codexAsyncQuestions({ ...item, ...patch })).toBeNull();
  });

  // Fails if a Codex card shows its look choices as words (the owner, 2026-11-17).
  it("draws an option's picture from its lines, and a colour name as a swatch", () => {
    const [question] = codexAsyncQuestions({
      ...item,
      questions: [
        {
          title: "How should it look and feel?",
          options: [
            "Classic green felt\nswatches: #0b6623 #f5deb3\ntag: Classic",
            "Modern dark lounge\ncss: linear-gradient(135deg, #0f172a, #334155)",
            "Navy",
          ],
        },
      ],
    })!;
    expect(question!.options).toEqual([
      { id: "Classic green felt", label: "Classic green felt", tag: "Classic", swatches: ["#0b6623", "#f5deb3"] },
      {
        id: "Modern dark lounge",
        label: "Modern dark lounge",
        css: "linear-gradient(135deg, #0f172a, #334155)",
      },
      { id: "Navy", label: "Navy", swatches: ["#000080"] },
    ]);
  });

  it("is not a card for another item type", () => {
    expect(codexAsyncQuestions({ ...item, type: "reasoning" })).toBeNull();
    expect(codexAsyncQuestions(null)).toBeNull();
  });
});
