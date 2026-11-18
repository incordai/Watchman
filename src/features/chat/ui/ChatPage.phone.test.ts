// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The phone app (not a tablet): the chat list slides in from the top bar's
// menu button (`app/mobile/phoneSplit.tsx`). The backend answers nothing.
vi.mock("../../../app/mobile/phoneLayout", async (real) => ({
  ...(await real<typeof import("../../../app/mobile/phoneLayout")>()),
  isPhoneMode: () => true,
  isTabletMode: () => false,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), isTauri: () => false }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("../../../app/shell/WindowControls", () => ({ WindowControls: () => null }));
const noWindow = () => new Proxy({}, { get: () => async () => () => {} });
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: noWindow }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: noWindow }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: noWindow }));

const { ChatView } = await import("./ChatView");
const { chatStore } = await import("../model/chatStore");

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  chatStore().reset();
  vi.unstubAllGlobals();
});

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

describe("the chat on a phone", () => {
  // The owner, 2026-10-29: "in mobile the dropdown goes in the slider, not the top bar".
  it("puts the workspace picker at the top of the sliding chat list, not in the top bar", async () => {
    act(() => root.render(createElement(ChatView, { onClose: () => {} })));
    await settle();
    expect(host.querySelector('[data-chat-tab-slot] button[aria-label^="Workspace: "]')).toBeNull();
    const list = host.querySelector("aside")!;
    const picker = list.querySelector('button[aria-label^="Workspace: "]')!;
    expect(picker).not.toBeNull();
    const newChat = [...list.querySelectorAll("button")].find((b) => b.textContent?.trim() === "New chat")!;
    expect(picker.compareDocumentPosition(newChat) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
