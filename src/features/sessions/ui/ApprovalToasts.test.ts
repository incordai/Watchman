// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, Fragment, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NoticeStack } from "../../../app/shell/NoticeStack";
import {
  claimInlineSession,
  releaseInlineSession,
  resetInlineClaimsForTests,
} from "../../notifications/model/inlineCardClaims";
import { setWindowOnBar } from "../../notifications/model/noticePlace";
import { updateNotificationPreferences } from "../../notifications/model/notificationPreferences";
import { ApprovalToasts } from "./ApprovalToasts";

type Notice = ComponentProps<typeof ApprovalToasts>["notices"][number];
function notice(
  id: string,
  kind: Notice["kind"] = "approval",
  requestId = 1,
): Notice {
  return {
    sessionId: id,
    requestId,
    label: `Request ${id}`,
    kind,
    session: {
      id,
      cwd: `/projects/${id}`,
      title: id,
      harness: "codex",
      model: "",
      modelSettings: {},
      runtimeMode: "supervised",
      blocks: [],
    },
  };
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  onApproval.mockClear();
  onFocusSession.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  resetInlineClaimsForTests();
  setWindowOnBar(false);
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const onApproval = vi.fn();
const onFocusSession = vi.fn();
function render(notices: Notice[], extra: Partial<ComponentProps<typeof ApprovalToasts>> = {}) {
  // In the app's one notice stack, as App.tsx mounts them (`app/shell/NoticeStack.tsx`).
  root.render(
    createElement(
      Fragment,
      null,
      createElement(NoticeStack),
      createElement(ApprovalToasts, { notices, onApproval, onFocusSession, ...extra }),
    ),
  );
}
function visibleRequests() {
  return [...document.querySelectorAll(".approval-toast")].map(
    (item) => item.textContent,
  );
}

it("hides a muted project's question but never its approval, which is answered only on the card", async () => {
  updateNotificationPreferences(["local:/projects/private"], {
    mutedUntil: null,
  });
  act(() =>
    render([
      notice("private", "question", 1),
      notice("private", "approval", 2),
      notice("work"),
    ]),
  );
  expect(visibleRequests()).toHaveLength(2);
  expect(visibleRequests()[0]).toContain("Request private");
  expect(visibleRequests()[0]).toContain("Approval");
  expect(visibleRequests()[1]).toContain("Request work");
  const allow = [...document.querySelectorAll("button")].filter(
    (item) => item.textContent === "Allow",
  );
  act(() => allow[0].click());
  expect(onApproval).toHaveBeenCalledWith("private", 2, "allow");
});

it("immediately hides an existing question when its notification category is disabled", async () => {
  await act(async () => render([notice("work", "question")]));
  expect(visibleRequests()).toHaveLength(1);
  act(() =>
    updateNotificationPreferences(["local:/projects/work"], {
      disabled: ["agentInput"],
    }),
  );
  expect(visibleRequests()).toHaveLength(0);
});

it("does not replay a mounted question after its path is resumed", async () => {
  let now = 1_800_000_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const ids = ["local:/projects/work"];
  updateNotificationPreferences(ids, {
    mutedUntil: null,
  });
  await act(async () => render([notice("work", "question")]));
  expect(visibleRequests()).toHaveLength(0);
  now += 1000;
  act(() =>
    updateNotificationPreferences(ids, {
      mutedUntil: undefined,
    }),
  );
  expect(visibleRequests()).toHaveLength(0);
  now += 1;
  await act(async () => render([notice("work", "question", 2)]));
  expect(visibleRequests()).toHaveLength(1);
});

it.each(["resume", "expiry", "category"] as const)(
  "does not replay a suppressed request after %s, but shows a new request",
  async (reason) => {
    let now = 1_800_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const ids = ["local:/projects/private"];
    updateNotificationPreferences(
      ids,
      reason === "category"
        ? { disabled: ["agentInput"] }
        : { mutedUntil: reason === "expiry" ? now + 60_000 : null },
    );
    await act(async () => render([notice("private", "question")]));
    expect(visibleRequests()).toHaveLength(0);
    now += 120_000;
    act(() => {
      if (reason === "resume")
        updateNotificationPreferences(ids, { mutedUntil: undefined });
      else if (reason === "category")
        updateNotificationPreferences(ids, { disabled: [] });
      else window.dispatchEvent(new Event("focus"));
    });
    expect(visibleRequests()).toHaveLength(0);
    now += 1;
    await act(async () => render([notice("private", "question", 2)]));
    expect(visibleRequests()).toHaveLength(1);
  },
);

// A question an agent asks with its tool is a card with its options and a way to answer in place
// (the owner, 2026-11-14), the same form as the transcript's, read from the same parked question.
describe("a question's card", () => {
  const onQuestionReply = vi.fn();
  const onQuestionInteraction = vi.fn();
  beforeEach(() => {
    onQuestionReply.mockClear();
    onQuestionInteraction.mockClear();
  });

  function questionNotice(id: string, requestId = 5): Notice {
    const base = notice(id, "question", requestId);
    return {
      ...base,
      label: "Which format?",
      session: {
        ...base.session,
        harness: "claude",
        title: "Poll chat",
        pendingQuestion: {
          requestId,
          title: "Which format?",
          questions: [
            {
              id: "q1",
              prompt: "Which format?",
              multiSelect: false,
              allowCustom: true,
              options: [
                { id: "free", label: "Free text" },
                { id: "rate", label: "Rate each friend" },
              ],
            },
          ],
        },
      },
    };
  }
  const buttonNamed = (text: string) => [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === text);

  it("shows its options and sends the chosen one to the session's own answer handler", async () => {
    await act(async () => render([questionNotice("work")], { onQuestionReply, onQuestionInteraction }));
    expect(visibleRequests()[0]).toContain("Which format?");
    expect(buttonNamed("Free text")).toBeTruthy();
    act(() => buttonNamed("Rate each friend")!.click());
    // SPEC CHANGED (owner, 2026-11-14: every question of an ask at once, one Send for all): the
    // form's button is Send, not the old step-by-step Continue.
    act(() => buttonNamed("Send")!.click());
    expect(onQuestionReply).toHaveBeenCalledWith("work", 5, { kind: "answered", answers: { q1: ["rate"] } });
  });

  it("can be skipped from the card too", async () => {
    await act(async () => render([questionNotice("work")], { onQuestionReply }));
    act(() => buttonNamed("Skip")!.click());
    expect(onQuestionReply).toHaveBeenCalledWith("work", 5, { kind: "skipped" });
  });

  it("offers a typed answer where the agent allows one", async () => {
    await act(async () => render([questionNotice("work")], { onQuestionReply }));
    expect(buttonNamed("Other")).toBeTruthy();
  });

  it("closes when the question is answered anywhere, the transcript's form included", async () => {
    await act(async () => render([questionNotice("work")], { onQuestionReply }));
    expect(visibleRequests()).toHaveLength(1);
    // The session's one parked question is gone (App.tsx's handler cleared it), so no notice remains.
    await act(async () => render([], { onQuestionReply }));
    expect(visibleRequests()).toHaveLength(0);
    expect(document.querySelector("[data-question-form]")).toBeNull();
  });

  it("says which session and project it is from, and its title opens that chat", async () => {
    await act(async () => render([questionNotice("work")], { onQuestionReply }));
    const card = document.querySelector(".approval-toast")!;
    expect(card.textContent).toContain("Poll chat");
    expect(card.textContent).toContain("work");
    act(() => (card.querySelector("button") as HTMLButtonElement).click());
    expect(onFocusSession).toHaveBeenCalledWith("work");
  });

  /** One ask of four questions with long texts, each with options (the question tool's batch). */
  function batchNotice(id: string): Notice {
    const base = questionNotice(id, 8);
    const long = "Which of these should the poll use, and why does it matter for the friends who vote on it every single day? ".repeat(4);
    return {
      ...base,
      session: {
        ...base.session,
        pendingQuestion: {
          requestId: 8,
          title: "Poll setup",
          questions: ["audience", "format", "results", "rounds"].map((key, index) => ({
            id: key,
            prompt: `${long}(${index + 1})`,
            multiSelect: false,
            allowCustom: true,
            options: [
              { id: `${key}-a`, label: `${key} one`, description: long },
              { id: `${key}-b`, label: `${key} two` },
            ],
          })),
        },
      },
    };
  }

  it("holds all the questions of one ask together, and one Send answers them all", async () => {
    await act(async () => render([batchNotice("work")], { onQuestionReply }));
    expect(document.querySelectorAll("[data-question-card] fieldset")).toHaveLength(4);
    expect(document.querySelector("[data-question-card]")!.textContent).toContain("4 questions");
    expect(buttonNamed("Send")!.disabled).toBe(true);
    for (const key of ["audience", "format", "results", "rounds"]) act(() => buttonNamed(`${key} two`)!.click());
    expect(document.querySelector("[data-question-card]")!.textContent).toContain("4 of 4 answered");
    act(() => buttonNamed("Send")!.click());
    expect(onQuestionReply).toHaveBeenCalledOnce();
    expect(onQuestionReply).toHaveBeenCalledWith("work", 8, {
      kind: "answered",
      answers: { audience: ["audience-b"], format: ["format-b"], results: ["results-b"], rounds: ["rounds-b"] },
    });
  });

  // happy-dom has no layout, so what keeps the card inside the window is checked in its classes:
  // the card is at most 70% of the window's height, the questions scroll between the title and Send,
  // which sit outside the scrolling part, and the long texts are clamped.
  it("is no taller than the window allows, with its questions scrolling between the title and Send", async () => {
    await act(async () => render([batchNotice("work")], { onQuestionReply }));
    const card = document.querySelector(".approval-toast")!;
    expect(card.className).toContain("max-h-[min(70dvh,calc(100dvh-4rem))]");
    const body = card.querySelector("[data-question-body]")!;
    expect(body.className).toContain("overflow-y-auto");
    expect(body.className).toContain("min-h-0");
    expect(body.contains(buttonNamed("Send")!)).toBe(false);
    expect(body.contains(buttonNamed("Skip")!)).toBe(false);
    for (const prompt of body.querySelectorAll("fieldset > p:first-child")) expect(prompt.className).toContain("line-clamp-3");
    expect(card.querySelector("[title^='Which of these']")).not.toBeNull();
  });

  /** An ask with a 12-option gallery: colour sets and a CSS pattern. */
  function galleryNotice(id: string): Notice {
    const base = questionNotice(id, 9);
    const options = Array.from({ length: 12 }, (_, index) => ({
      id: `set-${index}`,
      label: `Palette ${index + 1}`,
      tag: index % 2 ? "Dark" : "Light",
      description: "A long description of this palette and where it works best.",
      swatches: ["#0b1020", "#1d4ed8", "#93c5fd", "#f8fafc"],
      ...(index === 3 ? { css: "radial-gradient(circle at 30% 30%, #fde68a, #f59e0b)" } : {}),
    }));
    return {
      ...base,
      session: {
        ...base.session,
        pendingQuestion: {
          requestId: 9,
          title: "Colours",
          questions: [{ id: "palette", prompt: "Which palette?", multiSelect: false, allowCustom: true, options }],
        },
      },
    };
  }

  it("opens a gallery of drawn options as a dialog of 70% of the window at most, and Later puts it away", async () => {
    await act(async () => render([galleryNotice("work")], { onQuestionReply }));
    const dialog = document.querySelector("[data-visual-question]")!;
    expect(dialog).not.toBeNull();
    expect(dialog.className).toContain("fixed inset-0");
    expect(dialog.querySelector("article")!.className).toContain("max-h-[70dvh]");
    expect(dialog.querySelectorAll("[data-option-card]")).toHaveLength(12);
    expect(dialog.textContent).toContain("12 options");
    expect(dialog.querySelectorAll("[data-option-swatches]")).toHaveLength(11);
    expect(dialog.querySelectorAll("[data-option-css]")).toHaveLength(1);
    expect(dialog.querySelector("[data-question-body]")!.contains(buttonNamed("Send")!)).toBe(false);
    act(() => buttonNamed("Later")!.click());
    expect(document.querySelector("[data-visual-question]")).toBeNull();
  });

  it("answers from a gallery card: its click selects it and Send sends it", async () => {
    await act(async () => render([galleryNotice("work")], { onQuestionReply }));
    const cards = document.querySelectorAll<HTMLButtonElement>("[data-option-card]");
    act(() => cards[4]!.click());
    expect(cards[4]!.getAttribute("aria-pressed")).toBe("true");
    act(() => buttonNamed("Send")!.click());
    expect(onQuestionReply).toHaveBeenCalledWith("work", 9, { kind: "answered", answers: { palette: ["set-4"] } });
  });

  it("without an answer handler it is only a pointer, as before", async () => {
    await act(async () => render([questionNotice("work")]));
    expect(visibleRequests()).toHaveLength(1);
    expect(document.querySelector("[data-question-form]")).toBeNull();
  });

  // Fails if approval/question popups lack a Minimize (−) button or cannot restore from their footer chip.
  it("minimizes a question card to its own chip and restores it on click", async () => {
    await act(async () => render([questionNotice("work")], { onQuestionReply }));
    expect(visibleRequests()).toHaveLength(1);
    const minimize = document.querySelector<HTMLButtonElement>("button[aria-label='Minimize']")!;
    expect(minimize).not.toBeNull();
    act(() => minimize.click());
    expect(visibleRequests()).toHaveLength(0);
    const chip = document.querySelector<HTMLButtonElement>("[data-minimized-chip]")!;
    expect(chip).not.toBeNull();
    expect(chip.textContent).toContain("Question");
    act(() => chip.click());
    expect(visibleRequests()).toHaveLength(1);
  });

  it("suppresses floating desktop approval toasts for an open inline session until minimized or closed", async () => {
    claimInlineSession("pane-work", "work");
    await act(async () => render([notice("work", "approval", 7)]));
    expect(visibleRequests()).toHaveLength(0);

    act(() => setWindowOnBar(true));
    expect(visibleRequests()).toHaveLength(1);

    act(() => {
      setWindowOnBar(false);
      releaseInlineSession("pane-work");
    });
    expect(visibleRequests()).toHaveLength(1);
  });
});
