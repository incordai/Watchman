// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The backend is not under test: every desktop call answers nothing. What the
// page listens to is kept, so a test can deliver what another device pushed.
const heard = vi.hoisted(() => new Map<string, (event: { payload: unknown }) => void>());
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, handler: (event: { payload: unknown }) => void) => {
    heard.set(name, handler);
    return () => {
      if (heard.get(name) === handler) heard.delete(name);
    };
  }),
}));
vi.mock("../../../app/shell/WindowControls", () => ({ WindowControls: () => null }));
// The composer listens to its window (drops, focus): a window whose every call
// is a no-op, since there is no Tauri window here.
const noWindow = () => new Proxy({}, { get: () => async () => () => {} });
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: noWindow }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: noWindow }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: noWindow }));

const { ChatView } = await import("./ChatView");
const { ChatPage } = await import("./ChatPage");
const { DESIGN_WINDOW_SCOPE } = await import("../model/chatScope");
const { chatStore } = await import("../model/chatStore");
const { CHAT_STREAM } = await import("../model/chatStream");
const { dailyChatTitle, localDateKey } = await import("../model/dailyRollover");
const { invoke } = await import("@tauri-apps/api/core");

const todayTitle = () => dailyChatTitle(localDateKey());

const chat = (id: string, workspaceId: string, title: string, updatedAt: number) => ({
  id,
  workspaceId,
  title,
  createdAt: 1,
  updatedAt,
  messages: [],
});

/** Two chats in the shown workspace, "Latest plan" the newer, and one in another. */
function seedChats() {
  localStorage.setItem(
    chatStore().key,
    JSON.stringify({
      workspaces: [
        { id: "home", name: "Personal", createdAt: 1 },
        { id: "work", name: "Work", createdAt: 1 },
      ],
      chats: [chat("old", "home", "Older plan", 10), chat("other", "work", "Other space", 99), chat("last", "home", "Latest plan", 50)],
      activeWorkspaceId: "home",
      harness: "claude",
      model: "",
      modelSettings: {},
    }),
  );
  chatStore().reset();
}

const tabTitles = () => [...host.querySelectorAll('[data-chat-tab-slot] [role="tab"]')].map((t) => t.textContent);
const shownTab = () => host.querySelector('[data-chat-tab-slot] [role="tab"][aria-selected="true"]')?.textContent;
const listed = () => [...host.querySelectorAll('nav[aria-label="Chat history"] li')].map((li) => li.textContent);
const pushes = () =>
  vi
    .mocked(invoke)
    .mock.calls.filter(([command]) => command === "chat_stream_push")
    .map(([, args]) => (args as { chat: Record<string, unknown> }).chat);

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => {
    run(0);
    return 1;
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  chatStore().reset();
  vi.mocked(invoke).mockClear();
  vi.unstubAllGlobals();
});

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

describe("the chat page in its window", () => {
  // The owner, 2026-10-28: chats as tabs on the top bar, with + and search.
  // Daily auto-rollover automatically creates and selects today's fresh Personal Assistant chat.
  it("puts its tabs in the top bar, starting on today's auto-rolled daily assistant chat", async () => {
    act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {} })));
    await settle();
    const slot = host.querySelector("[data-chat-tab-slot]")!;
    expect(slot.querySelector('[role="tablist"]')).not.toBeNull();
    expect([...slot.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual([todayTitle()]);
    expect(host.querySelector("[data-assistant-mode-bar]")).toBeNull();
    expect(host.querySelector("[data-assistant-composer-icons]")).not.toBeNull();
  });

  // The owner, 2026-10-28: the list's line runs up through the top bar, with
  // "Personal ▾" over the list and the tabs past the line, over the chat. The
  // test lays the page out (the list 256px wide from the page's left edge);
  // the bar's slot starts at `slotLeft`, later on a Mac with a spacer before it.
  it.each([
    { slotLeft: 0, cap: "256px" },
    { slotLeft: 16, cap: "240px" },
  ])("starts the tabs past the list's line (slot at $slotLeft px)", async ({ slotLeft, cap }) => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const box = (left: number, width: number) => ({ left, right: left + width, width, top: 0, bottom: 40, height: 40 }) as DOMRect;
    const measured = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.tagName === "ASIDE") return box(0, 256);
      if (this.hasAttribute("data-chat-tab-slot")) return box(slotLeft, 900);
      return box(0, 0);
    });
    try {
      act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {} })));
      await settle();
      const capCell = host.querySelector<HTMLElement>("[data-chat-tab-slot] [data-chat-list-cap]")!;
      expect(capCell.style.width).toBe(cap);
      expect(capCell.className).toContain("border-r");
      expect(capCell.querySelector('button[aria-label^="Workspace: "]')).not.toBeNull();
      const tabs = host.querySelector("[data-chat-tab-slot] [role=tablist]")!;
      expect(capCell.contains(tabs)).toBe(false);
      expect(capCell.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    } finally {
      measured.mockRestore();
    }
  });

  // The owner, 2026-10-29: the icons sit as a session's do. Rail open: in the
  // list's own header, after "Personal ▾", as the Workspace header holds them.
  it("puts the icon row in the chat list's header while the rail is open", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const box = (left: number, width: number) => ({ left, right: left + width, width, top: 0, bottom: 40, height: 40 }) as DOMRect;
    const measured = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.tagName === "ASIDE") return box(0, 256);
      if (this.hasAttribute("data-chat-tab-slot")) return box(0, 900);
      return box(0, 0);
    });
    try {
      act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {}, titleActions: { onOpenNotes: () => {} } })));
      await settle();
      const capCell = host.querySelector("[data-chat-list-cap]")!;
      const row = capCell.querySelector("[data-chat-list-actions]")!;
      const labels = [...row.querySelectorAll("button[aria-label]")].map((b) => b.getAttribute("aria-label"));
      expect(labels).toEqual(["Notes", "Search chats", "New chat"]);
      expect(capCell.querySelector('button[aria-label^="Workspace: "]')!.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(host.querySelectorAll('[data-app-chat] button[aria-label="Notes"]')).toHaveLength(1);
    } finally {
      measured.mockRestore();
    }
  });

  // The owner, 2026-10-28: Search and + belong after Notes, in the session
  // window's own icon row, not beside the tabs. 2026-10-29: in the top bar
  // while the rail is minimised, as a session's title bar holds them.
  it("puts Search chats and New chat after Notes in the top bar's icon row when the rail is minimised", async () => {
    act(() =>
      root.render(
        createElement(ChatView, { besideRail: true, compactRail: true, onClose: () => {}, titleActions: { onOpenNotes: () => {} } }),
      ),
    );
    await settle();
    const bar = host.querySelector('[data-app-chat] > div')!;
    const labels = [...bar.querySelectorAll("button[aria-label]")].map((b) => b.getAttribute("aria-label"));
    const notes = labels.indexOf("Notes");
    expect(notes).toBeGreaterThanOrEqual(0);
    expect(labels.indexOf("Search chats")).toBeGreaterThan(notes);
    expect(labels.indexOf("New chat")).toBeGreaterThan(notes);
    expect(host.querySelector('[data-chat-tab-slot] button[aria-label="Search chats"]')).toBeNull();
  });

  it("searches the chats from the top bar: the cursor goes to the list's search box", async () => {
    act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {} })));
    await settle();
    act(() => host.querySelector<HTMLButtonElement>('[data-app-chat] > div button[aria-label="Search chats"]')!.click());
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Search chats");
    expect(document.activeElement?.tagName).toBe("INPUT");
  });

  // Daily auto-rollover creates a fresh dated chat on a new day so days never mix,
  // while older chats remain accessible in the sidebar.
  it("rolls over to today's fresh daily assistant chat when only earlier days exist", async () => {
    seedChats();
    act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {} })));
    await settle();
    expect(tabTitles()).toEqual([todayTitle()]);
    expect(shownTab()).toBe(todayTitle());
    expect(listed().join()).toContain("Latest plan");
  });

  // THE EXPLANATION CARD ON THE CHAT PAGE (the owner, 2026-11-17: the same card in a project's chats and on the
  // Chat page, kept in the history). Fails if a reply's explanation is not drawn as the card from the stored chat,
  // before the reply's text, or its scene cannot ask about the sentence (the message box gets it quoted).
  it("shows a reply's explanation as the card, from the chat's history, and asks about a scene", async () => {
    seedChats();
    const stored = JSON.parse(localStorage.getItem(chatStore().key)!);
    const lastChat = stored.chats.find((c: { id: string }) => c.id === "last");
    lastChat.dailyDate = localDateKey();
    lastChat.messages = [
      { id: "u1", role: "user", text: "How does memory work?", at: 1 },
      { id: "a1", role: "assistant", text: "That is the short of it.", at: 2, explains: [{ id: "call-1", sentences: ["The engine keeps notes.", "Agents read them first."], title: "Memory" }] },
    ];
    localStorage.setItem(chatStore().key, JSON.stringify(stored));
    chatStore().reset();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 503 })));
    act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {} })));
    await settle();
    const card = host.querySelector("[data-explain-deck]");
    expect(card?.textContent).toContain("The engine keeps notes.");
    const text = host.querySelector(".agent-transcript")!.textContent!;
    expect(text.indexOf("The engine keeps notes.")).toBeLessThan(text.indexOf("That is the short of it."));
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Ask about this"]')!.click());
    await settle();
    expect(host.querySelector<HTMLTextAreaElement>("textarea")?.value ?? "").toContain("The engine keeps notes.");
  });

  // The owner, 2026-10-28: "Personal ▾" belongs in the top bar, not the chat list.
  it("picks the workspace from the top bar, and the list shows that workspace's chats", async () => {
    seedChats();
    act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {} })));
    await settle();
    expect(host.querySelector("aside button[aria-haspopup='menu']")).toBeNull();
    const picker = host.querySelector<HTMLButtonElement>('[data-chat-tab-slot] button[aria-label="Workspace: Personal"]')!;
    expect(listed().join()).toContain("Latest plan");
    act(() => picker.click());
    await settle();
    const work = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((b) => b.textContent === "Work")!;
    act(() => work.click());
    await settle();
    expect(listed().join()).toContain("Other space");
    expect(listed().join()).not.toContain("Latest plan");
    expect(host.querySelector('[data-chat-tab-slot] button[aria-label="Workspace: Work"]')).not.toBeNull();
  });

  // The owner, 2026-10-28: the team and the proxy showed under "New chat";
  // the bar should name who is talked to, like a chat's title.
  it("talking to the team opens a Team tab beside the chat, and closing it goes back", async () => {
    seedChats();
    act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {} })));
    await settle();
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Add files or choose who to talk to"]')!.click());
    await settle();
    const team = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.startsWith("TeamYour teammates"),
    )!;
    act(() => team.click());
    await settle();
    expect(tabTitles()).toEqual([todayTitle(), "Team"]);
    expect(shownTab()).toBe("Team");
    expect(host.querySelector('section[aria-label="Conversation with your team"]')).not.toBeNull();

    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Close Team"]')!.click());
    await settle();
    expect(tabTitles()).toEqual([todayTitle()]);
    expect(shownTab()).toBe(todayTitle());
    expect(host.querySelector('section[aria-label="Conversation with your team"]')).toBeNull();
  });

  // The owner, 2026-10-28: a chat removed or renamed on one device stayed on the other.
  it("tells the other devices of a rename and a delete, by the chat stream", async () => {
    seedChats();
    act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {} })));
    await settle();
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Rename Older plan"]')!.click());
    const field = host.querySelector<HTMLInputElement>('nav[aria-label="Chat history"] input')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "Trip plan");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    await settle();
    expect(pushes()).toContainEqual(expect.objectContaining({ id: "old", title: "Trip plan", store: chatStore().key }));

    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Delete Trip plan"]')!.click());
    await settle();
    const confirm = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Delete chat")!;
    act(() => confirm.click());
    await settle();
    expect(pushes()).toContainEqual(expect.objectContaining({ id: "old", deleted: true, store: chatStore().key }));
    expect(listed()).not.toContain("Trip plan");
  });

  it("drops a chat another device deleted: from the list, its tab, and the page", async () => {
    seedChats();
    const stored = JSON.parse(localStorage.getItem(chatStore().key)!);
    stored.chats.find((c: { id: string }) => c.id === "last").dailyDate = localDateKey();
    localStorage.setItem(chatStore().key, JSON.stringify(stored));
    chatStore().reset();
    act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {} })));
    await settle();
    expect(listed().join()).toContain("Latest plan");
    act(() =>
      heard.get(CHAT_STREAM)!({
        payload: { origin: "page-elsewhere", chat: { id: "last", messages: [], deleted: true, store: chatStore().key } },
      }),
    );
    await settle();
    expect(listed().join()).not.toContain("Latest plan");
    expect(tabTitles()).toEqual(["New chat"]);
    expect(chatStore().load().chats.map((c) => c.id)).not.toContain("last");
  });

  it("opens a new chat tab from the bar's +", async () => {
    act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {} })));
    await settle();
    act(() => host.querySelector<HTMLButtonElement>('[data-app-chat] > div button[aria-label="New chat"]')!.click());
    await settle();
    const tabs = [...host.querySelectorAll('[data-chat-tab-slot] [role="tab"]')];
    expect(tabs.at(-1)?.textContent).toBe("New chat");
    expect(tabs.at(-1)?.getAttribute("aria-selected")).toBe("true");
  });

  it("embeds the voice help blob inside the chat input box sized to match the session composer", async () => {
    act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {} })));
    await settle();
    const dock = host.querySelector<HTMLElement>("[data-chat-composer]")!;
    expect(dock).not.toBeNull();
    expect(dock.className).toContain("max-w-4xl");
    const box = dock.querySelector<HTMLElement>("[data-composer-box]")!;
    expect(box).not.toBeNull();
    const orb = box.querySelector<HTMLElement>('[data-voice-help-blob="composer"][data-voice-help-page="chat"]');
    expect(orb).not.toBeNull();
    expect(orb?.classList.contains("vh-orb-composer")).toBe(true);
  });

  it("never renders AssistantModeBar, AssistantActivityCards, or daily rollover for Design Studio or embedded ChatPage", async () => {
    const fetchSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          date: localDateKey(),
          cards: [
            {
              id: "c1",
              kind: "receipt",
              connector: "whatsapp",
              status: "sent",
              title: "Replied on WhatsApp",
              body: "Hello",
            },
          ],
          earned_autonomy: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchSpy);

    // 1. Design Studio scope
    chatStore(DESIGN_WINDOW_SCOPE.storeKey).reset();
    act(() => root.render(createElement(ChatPage, { scope: DESIGN_WINDOW_SCOPE })));
    await settle();
    expect(host.querySelector("[data-assistant-mode-bar]")).toBeNull();
    expect(host.querySelector("[data-assistant-activity-cards]")).toBeNull();
    expect(chatStore(DESIGN_WINDOW_SCOPE.storeKey).load().chats).toEqual([]);

    // 2. Explicit disablePersonalAssistant prop
    chatStore().reset();
    localStorage.clear();
    act(() => root.render(createElement(ChatPage, { disablePersonalAssistant: true })));
    await settle();
    expect(host.querySelector("[data-assistant-mode-bar]")).toBeNull();
    expect(host.querySelector("[data-assistant-activity-cards]")).toBeNull();
    expect(chatStore().load().chats).toEqual([]);

    // 3. Embedded with aboveTranscript + renderComposer (DesignView pattern)
    chatStore().reset();
    localStorage.clear();
    act(() =>
      root.render(
        createElement(ChatPage, {
          aboveTranscript: createElement("div", { "data-design-stage": "" }, "Stage"),
          renderComposer: () => createElement("div", { "data-design-composer": "" }, "Composer"),
        }),
      ),
    );
    await settle();
    expect(host.querySelector("[data-design-stage]")).not.toBeNull();
    expect(host.querySelector("[data-assistant-mode-bar]")).toBeNull();
    expect(host.querySelector("[data-assistant-activity-cards]")).toBeNull();
    expect(chatStore().load().chats).toEqual([]);
  });
});
