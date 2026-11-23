// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The phone's minimized notifications (the owner, 2026-10-29: after −, a
// popup vanished into the closed tray and nothing on the page showed it).
// The real footer and the real cards, as `App.tsx` draws them on a phone.

const engine = vi.hoisted(() => ({ pending: [] as unknown[] }));

vi.mock("../../features/memory/model/memoryEngine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../features/memory/model/memoryEngine")>();
  return {
    ...actual,
    engineJson: vi.fn(async (path: string) => {
      if (path === "/v1/owner/pending") return engine.pending;
      if (path === "/v1/owner/proxy") return { briefs: [] };
      throw new Error(`unexpected ${path}`);
    }),
  };
});
vi.mock("../../features/notifications/model/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../features/notifications/model/notifications")>();
  return { ...actual, announceIncord: vi.fn(async () => undefined) };
});
vi.mock("../../features/voice/model/notificationSpeech", () => ({
  readCardAloud: vi.fn(async () => undefined),
  readNotificationAloud: vi.fn(async () => undefined),
  readDecisionAloud: vi.fn(async () => undefined),
  sayProxyHandling: vi.fn(async () => undefined),
  isVoiceModeOpen: () => false,
  voiceModeSessionId: () => null,
}));

import { markWebClient } from "../../platform/web/mode";
import { IncordCardToasts } from "../../features/notifications/ui/IncordCardToasts";
import { NoticeStack } from "../shell/NoticeStack";
import { isPhoneMode } from "./phoneLayout";
import { PhoneFooter } from "./PhoneFooter";

const css = readFileSync(join(process.cwd(), "src/app/mobile/phone.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
/** The body of the rule `phone.css` gives `selector` alone. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.-]/g, "\\$&");
  const body = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, "m").exec(css)?.[1];
  if (body === undefined) throw new Error(`no rule for ${selector}`);
  return body;
}

let container: HTMLDivElement;
let root: Root;

beforeAll(() => {
  // A phone: the web client, laid out for a phone (`phoneLayout.ts` chosenLayout).
  markWebClient();
  history.replaceState(null, "", "/?layout=phone");
  expect(isPhoneMode()).toBe(true);
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("EventSource", undefined);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const noop = () => undefined;

async function mount() {
  const now = Math.floor(Date.now() / 1000);
  engine.pending = [
    {
      token: "t-owner",
      title: "Owner card",
      detail: "project: D:/Projects/ball-game\ncommand: git push",
      severity: 3,
      source: "guard",
      project: "D:/Projects/ball-game",
      created_at: now,
      expires_at: now + 43200,
    },
  ];
  await act(async () =>
    root.render(
      createElement(
        Fragment,
        null,
        createElement(PhoneFooter, {
          active: "workspace",
          inboxUnseen: false,
          notesEnabled: true,
          onShowSessions: noop,
          onShowProjects: noop,
          onNewSession: noop,
          onOpenChat: noop,
          onOpenInbox: noop,
          onOpenAutomations: noop,
          onShowFiles: noop,
          onShowChanges: noop,
          onToggleTerminal: noop,
          onOpenMemory: noop,
          onOpenNotes: noop,
          onOpenNetwork: noop,
          onOpenSearch: noop,
          onOpenSettings: noop,
          liveAgents: [],
          onSelectAgent: noop,
        }),
        createElement(NoticeStack),
        createElement(IncordCardToasts),
      ),
    ),
  );
  // Let the card read settle.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

/** The app's notice stack, over the page (`app/shell/NoticeStack.tsx`). */
const stack = () => document.querySelector<HTMLElement>("[data-notice-stack]")!;
const chip = () => document.querySelector<HTMLButtonElement>('button[title="Owner card"]');
const strip = () => container.querySelector<HTMLElement>(".phone-chip-strip");

describe("a minimized notification on the phone", () => {
  it("is a card over the page at once, waits as a chip over the footer once minimized, and comes back on a tap", async () => {
    await mount();
    // Nothing to open first: the card is on the page.
    expect(stack().querySelector("article h3")?.textContent).toBe("Owner card");
    const minimize = stack().querySelector<HTMLButtonElement>('article button[aria-label="Minimize"]');
    expect(minimize, "the card's −").not.toBeNull();
    await act(async () => minimize!.click());
    // On the page: in the strip, which nothing hides.
    expect(chip(), "the chip").not.toBeNull();
    expect(strip(), "the strip over the footer").not.toBeNull();
    expect(strip()!.contains(chip())).toBe(true);
    expect(stack().querySelector("article")).toBeNull();
    expect(chip()!.closest("[hidden]")).toBeNull();
    expect(chip()!.textContent).toContain("Guard blocked");
    // In the app's column, right before the footer: not laid over the page.
    expect(strip()!.parentElement).toBe(container);
    expect(strip()!.nextElementSibling).toBe(container.querySelector("nav[aria-label=Watchman]"));
    expect(rule(".phone-chip-strip")).toMatch(/position:\s*relative/);
    expect(rule(".phone-chip-strip")).not.toMatch(/position:\s*(fixed|absolute)|z-index/);
    expect(rule(".phone-chip-strip")).toMatch(/overflow-x:\s*auto/);
    expect(strip()!.hasAttribute("data-notice-floor")).toBe(true);

    // A tap brings the card back; the strip empties.
    await act(async () => chip()!.click());
    expect(chip()).toBeNull();
    expect(strip()!.childElementCount).toBe(0);
    expect(stack().querySelector("article h3")?.textContent).toBe("Owner card");
  });

  it("stays in its strip while a tab's menu is open", async () => {
    await mount();
    await act(async () => stack().querySelector<HTMLButtonElement>('article button[aria-label="Minimize"]')!.click());
    expect(strip()!.contains(chip())).toBe(true);
    const agents = [...container.querySelectorAll<HTMLButtonElement>("nav button")].find((b) => b.textContent === "AGENTS")!;
    await act(async () => agents.click());
    expect(strip()!.contains(chip())).toBe(true);
    expect(stack().contains(chip())).toBe(false);
  });
});
