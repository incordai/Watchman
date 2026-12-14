// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markWebClient, resetWebMode } from "./mode";
import {
  appSurface,
  itemsThatWorkHere,
  PHONE_ENTRIES,
  whereItWorks,
  worksHere,
  type PhoneEntryId,
} from "./surface";
import { PhoneFooter } from "../../app/mobile/PhoneFooter";
import { WorkspaceTitleActions } from "../../app/shell/TitleBarControls";

// The owner, 2026-10-27: "on the phone, show an icon/tab/button/menu entry
// ONLY if it actually works on the phone — not just to show."

const HIDDEN_ON_PHONE: PhoneEntryId[] = [
  "footer:terminal",
  "workspace:browser",
  "workspace:agent-terminal",
  "workspace:new-terminal",
  "picker:open_browser",
  "picker:new_agent_terminal",
  "files:open-terminal",
  "files:reveal",
  "file-menu:open-default",
  "project:reveal",
  "project:external-editor",
];

afterEach(() => resetWebMode());

describe("entry points on the phone", () => {
  it("reads the surface from the web client", () => {
    expect(appSurface()).toBe("desktop");
    markWebClient();
    expect(appSurface()).toBe("phone");
  });

  it("hides what cannot work on the phone, and shows every entry on the desktop", () => {
    for (const id of HIDDEN_ON_PHONE) {
      expect(worksHere(id, "phone"), id).toBe(false);
      expect(worksHere(id, "desktop"), id).toBe(true);
    }
    for (const id of [
      "footer:sessions",
      "footer:chat",
      "footer:explorer",
      "footer:changes",
      "footer:search",
      "footer:settings",
      "composer:upload-file",
      "files:new-file",
      "files:edit",
      "changes:git-writes",
    ] as const) {
      expect(worksHere(id, "phone"), id).toBe(true);
    }
    for (const id of Object.keys(PHONE_ENTRIES) as PhoneEntryId[]) {
      expect(worksHere(id, "desktop"), id).toBe(true);
      expect(PHONE_ENTRIES[id].reason.length, id).toBeGreaterThan(10);
    }
  });

  it("drops a hidden button's handler on the phone only", () => {
    const open = vi.fn();
    expect(whereItWorks("workspace:browser", open, "phone")).toBeUndefined();
    expect(whereItWorks("workspace:browser", open, "desktop")).toBe(open);
    expect(whereItWorks("workspace:go-to-file", open, "phone")).toBe(open);
  });

  it("keeps a menu's working items on the phone, without stray separators", () => {
    const menu = [
      { kind: "item", id: "new-file" },
      { kind: "sep" },
      { kind: "item", id: "copy-path" },
      { kind: "item", id: "copy-relative-path" },
      { kind: "sep" },
      { kind: "item", id: "rename" },
      { kind: "sep" },
      { kind: "item", id: "open-terminal" },
      { kind: "item", id: "reveal" },
    ];
    expect(itemsThatWorkHere("files", menu, "phone").map((item) => item.id ?? "sep")).toEqual([
      "new-file",
      "sep",
      "copy-path",
      "copy-relative-path",
      "sep",
      "rename",
    ]);
    expect(itemsThatWorkHere("files", menu, "desktop")).toEqual(menu);
  });

  it("lists every footer entry, so none shows on the phone undecided", () => {
    const footer = readFileSync(join(process.cwd(), "src/app/mobile/PhoneFooter.tsx"), "utf8");
    const used = [...footer.matchAll(/entry: "([^"]+)"/g)].map((match) => match[1]!);
    expect(used.length).toBeGreaterThan(10);
    for (const id of used) expect(PHONE_ENTRIES, id).toHaveProperty([id]);
  });
});

describe("rendered entry points", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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
  const footer = () =>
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
    });
  const openTab = (name: string) => {
    const tab = [...container.querySelectorAll("button")].find((b) => b.textContent === name)!;
    act(() => tab.click());
  };
  const labels = () => [...container.querySelectorAll(".phone-orbit-label")].map((label) => label.textContent);

  it("leaves Terminal out of the phone's footer menus while showing Search", () => {
    markWebClient();
    act(() => root.render(footer()));
    openTab("MORE");
    const items = labels();
    expect(items).not.toContain("Terminal");
    expect(items).toContain("Search");
    expect(items).toEqual(expect.arrayContaining(["Inbox", "Automations", "Workers", "Explorer", "Changes", "Search"]));
  });

  // Workers is an entry of More/Station, not a tab of its own: the footer stays
  // focused on Station, Chat, Design, Settings, More. It opens its panel over the footer.
  it("opens Workers from the More menu, without a tab of its own", () => {
    markWebClient();
    act(() => root.render(footer()));
    const tabs = [...container.querySelectorAll("nav[aria-label='Watchman'] > button")].map((b) => b.textContent);
    expect(tabs.some((t) => t?.includes("WORKERS"))).toBe(false);
    openTab("MORE");
    expect(labels()).toEqual(expect.arrayContaining(["Inbox", "Automations", "Workers"]));
    const workers = [...container.querySelectorAll<HTMLButtonElement>(".phone-orbit-item")].find((b) => b.textContent === "Workers")!;
    act(() => workers.click());
    expect(container.querySelector(".phone-orbit")).toBeNull();
    expect(container.querySelector("section[aria-label='Workers']")?.textContent).toContain("No agents at work right now.");
  });

  it("keeps them where they work", () => {
    act(() => root.render(footer()));
    openTab("MORE");
    expect(labels()).toEqual(expect.arrayContaining(["Explorer", "Changes", "Terminal", "Search"]));
  });

  it("draws no Browser or Agent Terminal button on the phone, and both on the desktop", () => {
    const actions = () =>
      createElement(WorkspaceTitleActions, {
        onOpenBrowser: whereItWorks("workspace:browser", noop),
        onNewAgentTerminal: whereItWorks("workspace:agent-terminal", noop),
        onNew: noop,
      });
    act(() => root.render(actions()));
    expect(container.querySelector('[aria-label="Open Browser"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="New Agent Terminal"]')).not.toBeNull();
    markWebClient();
    act(() => root.render(actions()));
    expect(container.querySelector('[aria-label="Open Browser"]')).toBeNull();
    expect(container.querySelector('[aria-label="New Agent Terminal"]')).toBeNull();
  });
});
