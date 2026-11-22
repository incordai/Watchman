// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, Fragment, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../../memory/model/memoryEngine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../memory/model/memoryEngine")>()),
  engineJson: vi.fn(async () => ({ ok: true, result: "acted" })),
}));
vi.mock("../../../shared/appLog", () => ({ appLog: () => undefined }));

import { NoticeStack } from "../../../app/shell/NoticeStack";
import { ApprovalToasts } from "../../sessions/ui/ApprovalToasts";
import { ReminderNotices } from "../../sessions/ui/ReminderNotices";
import { parseCard } from "../../memory/model/ownerConsole";
import { reportError, reportInfo, resetErrorNoticesForTests } from "../model/errorNotices";
import { DecisionCard } from "./DecisionCard";
import { ErrorToasts } from "./ErrorToasts";

/*
 * THE OWNER'S RULE (2026-11-22): every notification says what happened and what to do in plain words, and any
 * code, command, diff, log or file content in one is behind a "Show details" slide-down, closed until clicked.
 * Each kind of notice is raised here with such text and checked three ways: the plain words show, the technical
 * text is not in the page while it is closed, and it is there after a click.
 */

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  resetErrorNoticesForTests();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const stack = () => document.querySelector<HTMLElement>("[data-notice-stack]")!;
const toggle = () => stack().querySelector<HTMLButtonElement>("[data-notice-details] button");

/** What a notice shows closed, then after a click on "Show details"; `technical` must be in the second only. */
function expectPlainThenDetails(plain: string, technical: string) {
  expect(stack().textContent).toContain(plain);
  expect(stack().textContent).not.toContain(technical);
  expect(toggle()!.textContent).toBe("Show details");
  expect(toggle()!.getAttribute("aria-expanded")).toBe("false");
  act(() => toggle()!.click());
  expect(stack().querySelector("[data-notice-details-text]")!.textContent).toContain(technical);
  expect(toggle()!.getAttribute("aria-expanded")).toBe("true");
}

it("an error says what to do, and its reason as the platform said it is behind Show details", () => {
  act(() => root.render(createElement(Fragment, null, createElement(NoticeStack), createElement(ErrorToasts))));
  act(() => reportError("k:file", "The file did not save", { say: "Try saving again in a moment.", details: "EACCES: permission denied, open '/a/b.json'" }));
  expectPlainThenDetails("Try saving again in a moment.", "EACCES");
});

it("an error whose caller had only the reason says a plain default, and the reason is behind Show details", () => {
  act(() => root.render(createElement(Fragment, null, createElement(NoticeStack), createElement(ErrorToasts))));
  act(() => reportError("k:raw", "Couldn't read the rules", "TypeError: Failed to fetch (http://127.0.0.1:9180/v1/rules)"));
  expectPlainThenDetails("That did not work. Try again in a moment.", "127.0.0.1:9180");
});

it("an info notice is plain words, with its details behind Show details when it has any", () => {
  act(() => root.render(createElement(Fragment, null, createElement(NoticeStack), createElement(ErrorToasts))));
  act(() => reportInfo("k:info", "Titles use an agent's model", { say: "The small local model is not available here, so a coding agent writes the titles.", details: "local model: no GPU, exit code 3" }));
  expectPlainThenDetails("a coding agent writes the titles", "exit code 3");
});

it("an info notice with nothing technical has no Show details at all", () => {
  act(() => root.render(createElement(Fragment, null, createElement(NoticeStack), createElement(ErrorToasts))));
  act(() => reportInfo("k:plain", "Saved", "Your note is saved."));
  expect(stack().textContent).toContain("Your note is saved.");
  expect(toggle()).toBeNull();
});

it("a decision card shows the command the agent wants to run only behind Show details", () => {
  const card = parseCard({
    token: "tok-words",
    title: "An agent wants to run a command",
    detail: "command: rm -rf node_modules && npm ci",
    severity: 3,
    source: "guard",
    project: "D:/app",
    created_at: Math.floor(Date.now() / 1000),
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  });
  act(() =>
    root.render(
      createElement(Fragment, null, createElement(NoticeStack), createElement(DecisionCard, { card, proxyWatching: false, onDone: vi.fn(), onExpired: vi.fn() })),
    ),
  );
  // The card is drawn where the test puts it; it has no stack to portal into, so look in the page.
  const scope = host;
  expect(scope.textContent).toContain("An agent wants to run a command");
  expect(scope.textContent).not.toContain("rm -rf");
  const button = scope.querySelector<HTMLButtonElement>("[data-notice-details] button")!;
  expect(button.textContent).toBe("Show details");
  act(() => button.click());
  expect(scope.querySelector("[data-notice-details-text]")!.textContent).toContain("rm -rf node_modules");
});

it("an approval card says it waits for the owner, and the command or file is behind Show details", () => {
  const notice: ComponentProps<typeof ApprovalToasts>["notices"][number] = {
    sessionId: "s1",
    requestId: 1,
    label: "Run a command",
    kind: "approval",
    block: { tool: { detail: "git push --force origin main" } } as never,
    session: {
      id: "s1",
      cwd: "/projects/app",
      title: "app",
      harness: "codex",
      model: "",
      modelSettings: {},
      runtimeMode: "supervised",
      blocks: [],
    },
  };
  act(() =>
    root.render(
      createElement(Fragment, null, createElement(NoticeStack), createElement(ApprovalToasts, { notices: [notice], onApproval: vi.fn(), onFocusSession: vi.fn() })),
    ),
  );
  expectPlainThenDetails("is waiting for you to allow this or not", "git push --force");
});

it("a reminder that did not load says so in plain words, with the reason behind Show details", () => {
  act(() =>
    root.render(
      createElement(
        Fragment,
        null,
        createElement(NoticeStack),
        createElement(ReminderNotices, {
          reminders: [],
          error: "SQLITE_BUSY: database is locked",
          onOpen: vi.fn(),
          onSnooze: vi.fn(),
          onDismiss: vi.fn(),
          onRetry: vi.fn(),
          onOpenSettings: vi.fn(),
        }),
      ),
    ),
  );
  expectPlainThenDetails("Your reminders did not load.", "SQLITE_BUSY");
});

// Fails if a notice's own source ever puts the underlying reason into the plain sentence again.
it("no notice component draws a reason, command or file content outside Show details", async () => {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
  expect(read("src/features/notifications/ui/ErrorToasts.tsx")).not.toMatch(/<p[^>]*>\s*\{notice\.detail\}/);
  expect(read("src/features/sessions/ui/ApprovalToasts.tsx")).not.toMatch(/font-mono[^\n]*\n[^\n]*\{detail\}/);
  expect(read("src/features/notifications/ui/DecisionCard.tsx")).not.toMatch(/<pre[\s\S]*?\{command\}/);
  expect(read("src/features/providers/ui/HarnessUpdateNotice.tsx")).not.toMatch(/\{state\.error\}\n\s*<\/p>/);
});
