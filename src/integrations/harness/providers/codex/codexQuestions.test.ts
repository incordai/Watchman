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

  it("is not a card for another item type", () => {
    expect(codexAsyncQuestions({ ...item, type: "reasoning" })).toBeNull();
    expect(codexAsyncQuestions(null)).toBeNull();
  });
});
