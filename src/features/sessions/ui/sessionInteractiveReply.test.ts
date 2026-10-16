// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AssistantText, AssistantTextContext } from "./assistantText";
import { renderInteractiveReply } from "../../chat/ui/InteractiveReply";
import { ReplyActionsContext } from "../../chat/ui/interactiveLibrary";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

/** What Claude Code 2.1.301 wrote for a code review, given the session rules (2026-10-16), trimmed. */
const CLAUDE_REPLY = [
  "Yes, there's one real bug.",
  "",
  "**Main bug: an empty array returns `NaN`** (`average.js:4`)",
  "",
  "I didn't edit anything.",
  "",
  "```openui-lang",
  "root = Reply([findings, next])",
  'findings = Table(["Severity", "Line", "Issue"], [["Bug", "4", "Empty array → 0/0 → NaN, silently"], ["Minor", "3", "Numeric strings concatenate instead of add"]])',
  'next = Choices(["Fix the empty-array case", "Also add input validation", "Write tests for these cases"], "Next:")',
  "```",
].join("\n");

/** A session transcript's reply, as SessionPane.tsx provides it. */
function renderSessionReply(text: string, send: (text: string) => boolean, busy = false) {
  act(() =>
    root.render(
      createElement(
        ReplyActionsContext.Provider,
        { value: { send, busy } },
        createElement(
          AssistantTextContext.Provider,
          { value: renderInteractiveReply },
          createElement(AssistantText, { text, cwd: "/work/project" }),
        ),
      ),
    ),
  );
}

it("draws a coding agent's closing summary and sends a picked next step back to the session", () => {
  const send = vi.fn(() => true);
  renderSessionReply(CLAUDE_REPLY, send);
  // The prose stays Markdown; the piece is drawn, not shown as code.
  expect(host.textContent).toContain("I didn't edit anything.");
  expect(host.textContent).not.toContain("openui-lang");
  expect(host.querySelector("table")?.textContent).toContain("Empty array → 0/0 → NaN, silently");
  const picks = Array.from(host.querySelectorAll("button")).map((b) => b.textContent);
  expect(picks).toEqual(["Fix the empty-array case", "Also add input validation", "Write tests for these cases"]);

  const pick = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Write tests for these cases")!;
  act(() => pick.click());
  expect(send).toHaveBeenCalledWith("Write tests for these cases");
});

it("waits with its choices while the agent is still working", () => {
  const send = vi.fn(() => true);
  renderSessionReply(CLAUDE_REPLY, send, true);
  const pick = host.querySelector("button")!;
  expect(pick.disabled).toBe(true);
});

it("leaves a plain coding reply as Markdown", () => {
  renderSessionReply("Fixed it in `src/a.ts`.\n\n```ts\nconst a = 1;\n```", vi.fn(() => true));
  expect(host.querySelector("table")).toBeNull();
  expect(host.querySelectorAll("button").length).toBeLessThanOrEqual(1);
  expect(host.textContent).toContain("const a = 1;");
});
