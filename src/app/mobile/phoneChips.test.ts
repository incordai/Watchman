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
}));

import { markWebClient } from "../../platform/web/mode";
import { IncordCardToasts } from "../../features/notifications/ui/IncordCardToasts";
import { isPhoneMode } from "./phoneLayout";
import { PhoneFooter } from "./PhoneFooter";

const css = readFileSync(join(process.cwd(), "src/app/mobile/phone.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
/** The z-index `phone.css` gives `selector` in the rule naming it alone. */
function zIndex(selector: string): number {
  const escaped = selector.replace(/[.-]/g, "\\$&");
  const body = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, "m").exec(css)?.[1];
  const value = /z-index:\s*(\d+)/.exec(body ?? "")?.[1];
  if (value === undefined) throw new Error(`no z-index for ${selector}`);
  return Number(value);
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
        createElement(IncordCardToasts),
      ),
    ),
  );
  // Let the card read settle.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

const bell = () => container.querySelector<HTMLButtonElement>('nav button[aria-label^="Notifications"]')!;
const tray = () => container.querySelector<HTMLElement>('section[aria-label="Notifications"]')!;
const chip = () => container.querySelector<HTMLButtonElement>('button[title="Owner card"]');
const strip = () => container.querySelector<HTMLElement>(".phone-chip-strip");

describe("a minimized notification on the phone", () => {
  it("waits as a chip over the footer once the tray is closed, and comes back on a tap", async () => {
    await mount();
    await act(async () => bell().click());
    const minimize = tray().querySelector<HTMLButtonElement>('article button[aria-label="Minimize"]');
    expect(minimize, "the card's −").not.toBeNull();
    await act(async () => minimize!.click());
    // In the open tray, under the pile, as before.
    expect(tray().contains(chip())).toBe(true);
    expect(strip()).toBeNull();

    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Close menu"]')!.click());
    expect(tray().hidden).toBe(true);
    // On the page: in the strip, which nothing hides.
    expect(chip(), "the chip").not.toBeNull();
    expect(strip(), "the strip over the footer").not.toBeNull();
    expect(strip()!.contains(chip())).toBe(true);
    expect(chip()!.closest("[hidden]")).toBeNull();
    expect(chip()!.textContent).toContain("Guard blocked");
    // Over the overlay, in the stacking context they share.
    expect(strip()!.parentElement).toBe(container);
    expect(zIndex(".phone-chip-strip")).toBeGreaterThan(zIndex(".phone-scrim"));
    expect(zIndex(".phone-chip-strip")).toBeGreaterThan(zIndex(".phone-tray-sheet"));

    // A tap brings the card back; the strip empties.
    await act(async () => chip()!.click());
    expect(chip()).toBeNull();
    expect(strip()!.childElementCount).toBe(0);
    await act(async () => bell().click());
    expect(tray().querySelector("article h3")?.textContent).toBe("Owner card");
  });

  it("goes back under the pile while a tab's menu is open", async () => {
    await mount();
    await act(async () => bell().click());
    await act(async () => tray().querySelector<HTMLButtonElement>('article button[aria-label="Minimize"]')!.click());
    await act(async () => bell().click());
    expect(strip(), "the strip over the footer").not.toBeNull();
    expect(strip()!.contains(chip())).toBe(true);
    const agents = [...container.querySelectorAll<HTMLButtonElement>("nav button")].find((b) => b.textContent === "AGENTS")!;
    await act(async () => agents.click());
    expect(strip()).toBeNull();
    expect(tray().contains(chip())).toBe(true);
  });
});
