// @vitest-environment happy-dom
import { act, createElement, Fragment, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NoticeStack } from "../../../app/shell/NoticeStack";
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
    act(() => buttonNamed("Continue")!.click());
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

  it("without an answer handler it is only a pointer, as before", async () => {
    await act(async () => render([questionNotice("work")]));
    expect(visibleRequests()).toHaveLength(1);
    expect(document.querySelector("[data-question-form]")).toBeNull();
  });
});
