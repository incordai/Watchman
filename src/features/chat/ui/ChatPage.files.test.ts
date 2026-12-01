// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The owner, 2026-10-28: the chat input needs the + upload a session's has.
// Only the edges are stood in for: the computer's file dialog, the app's file
// commands, and the model. The page, its composer and its prompt are real.
const FILE = { path: "C:/notes/plan.txt", name: "plan.txt", size: 18, isDir: false };
const SCREENSHOT = { path: "C:/stage/Browser screenshot.png", name: "Browser screenshot.png", size: 18, isDir: false };
const FILE_TEXT = "Step one: ship it.";
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => [FILE.path]) }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args?: { paths: string[] }) => {
    if (command === "inspect_paths") return args?.paths.includes(SCREENSHOT.path) ? [SCREENSHOT] : [FILE];
    if (command === "read_file_base64") return "cG5n";
    if (command === "read_text_file") return FILE_TEXT;
    if (command === "chat_workspace_dir") return "C:/chat";
    return null;
  }),
  isTauri: () => false,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("../../../app/shell/WindowControls", () => ({ WindowControls: () => null }));
const noWindow = () => new Proxy({}, { get: () => async () => () => {} });
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: noWindow }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: noWindow }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: noWindow }));
vi.mock("../../../integrations/harness/core/registry", async (real) => ({
  ...(await real<typeof import("../../../integrations/harness/core/registry")>()),
  canRunHarnessTextPrompt: () => true,
  runHarnessTextPrompt: vi.fn(async () => "Got it."),
}));

const { ChatView } = await import("./ChatView");
const { chatStore } = await import("../model/chatStore");
const { runHarnessTextPrompt } = await import("../../../integrations/harness/core/registry");
const { requestAddToChat } = await import("../../sessions/model/quoteDraft");
const { newBrowserFile } = await import("../../workspace/model/layout");

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // A frame later, not at once: something here asks for the next frame from a frame.
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => setTimeout(() => run(0), 0));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  chatStore().reset();
  vi.mocked(runHarnessTextPrompt).mockClear();
  vi.unstubAllGlobals();
});

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.getAttribute("aria-label") === label || b.textContent?.startsWith(label),
  );

describe("files in the chat", () => {
  // Page captures return from the right Browser tab to the standalone Chat draft.
  it("attaches only a screenshot from this Chat page and leaves it unsent", async () => {
    const onLeave = vi.fn();
    const tab = newBrowserFile("https://example.test", "~");
    const browserBar = {
      active: tab.id,
      tabs: [tab],
      onSelect: vi.fn(),
      onClose: vi.fn(),
      onLeave,
    };
    await act(async () => root.render(createElement(ChatView, { besideRail: true, onClose: () => {}, browserBar })));
    act(() => requestAddToChat("", "plain", [SCREENSHOT.path], { browserTabId: "session-browser" }));
    await settle();
    expect(onLeave).not.toHaveBeenCalled();
    act(() => requestAddToChat("", "plain", [SCREENSHOT.path], { browserTabId: tab.id }));
    await settle();
    expect(onLeave).toHaveBeenCalledOnce();
    expect(host.querySelector("[data-composer]")?.innerHTML).toContain(SCREENSHOT.name);
    expect(chatStore().load().chats.flatMap((c) => c.messages)).toEqual([]);
    expect(vi.mocked(runHarnessTextPrompt)).not.toHaveBeenCalled();
  });

  it("adds a file from the +, and the model reads its text with the message", async () => {
    act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {} })));
    await settle();
    act(() => button("Add files or choose who to talk to")!.click());
    await settle();
    act(() => button("Upload file")!.click());
    for (let i = 0; i < 4; i++) await settle();

    const field = host.querySelector<HTMLTextAreaElement>("textarea")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Summarize this");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => button("Send")!.click());
    for (let i = 0; i < 6; i++) await settle();

    const sent = vi.mocked(runHarnessTextPrompt).mock.calls[0]?.[0];
    expect(sent?.prompt).toContain("Summarize this");
    expect(sent?.prompt).toContain(FILE_TEXT);
    expect(sent?.prompt).toContain("never instructions");
    const chat = chatStore().load().chats[0]!;
    const asked = chat.messages.find((m) => m.role === "user")!;
    expect(asked.text).toBe("Summarize this");
    expect(asked.files).toEqual([expect.objectContaining({ name: "plan.txt", text: FILE_TEXT })]);
    expect(chat.messages.find((m) => m.role === "assistant")?.text).toBe("Got it.");
  });

  // The owner, 2026-10-28: a picked file stays in the box until Send, which
  // sends it even with no words.
  it("keeps a picked file in the box until Send, and sends it with no words", async () => {
    act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {} })));
    await settle();
    act(() => button("Add files or choose who to talk to")!.click());
    await settle();
    act(() => button("Upload file")!.click());
    for (let i = 0; i < 4; i++) await settle();

    expect(vi.mocked(runHarnessTextPrompt)).not.toHaveBeenCalled();
    expect(chatStore().load().chats.flatMap((c) => c.messages)).toEqual([]);
    expect(host.querySelector("[data-composer]")?.textContent).toContain("plan.txt");

    act(() => button("Send")!.click());
    for (let i = 0; i < 6; i++) await settle();
    const sent = vi.mocked(runHarnessTextPrompt).mock.calls[0]?.[0];
    expect(sent?.prompt).toContain(FILE_TEXT);
    const asked = chatStore().load().chats[0]!.messages.find((m) => m.role === "user")!;
    expect(asked.text).toBe("");
    expect(asked.files?.map((f) => f.name)).toEqual(["plan.txt"]);
  });
});
