// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The owner, 2026-10-29: "why is the chat repeating the same question and not
// reading mine". Incord Mini was handed its recalled memory under topic
// headings ("- - Topic t-…:", "- - () …") and answered an older question.
// Only the edges are stood in for: the engine's recall answer, the model call
// and the native window. The page, its recall step and its prompt are real.
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string) => (command === "chat_workspace_dir" ? "C:/chat" : null)),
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
  runHarnessTextPrompt: vi.fn(async () => "Rust is a systems language."),
}));

const { ChatView } = await import("./ChatView");
const { chatStore } = await import("../model/chatStore");
const { runHarnessTextPrompt } = await import("../../../integrations/harness/core/registry");
const { MEMORY_HEADING } = await import("../model/chatPrompt");

/** What the engine recalls: a turn of another chat, filed under its topic. */
const REMEMBERED = "what is rust lang?";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => setTimeout(() => run(0), 0));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const path = String(url);
      const body = path.includes("/v1/memory/user_chat/search")
        ? { hits: [{ conv_id: "wchat-older", text: REMEMBERED, score: 0.9, topic_ids: ["t-cfbdef4b41f2d4788b403094"] }] }
        : path.includes("/v1/memory/llm/status")
          ? { available: true, chat_completions: true, loaded: true }
          : {};
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    }),
  );
  chatStore().save({ ...chatStore().load(), harness: "local", model: "local:incord-mini" });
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

describe("Incord Mini's memory", () => {
  it("is handed as plain lines in a system turn before the question, with no topic headings", async () => {
    act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {} })));
    await settle();
    const field = host.querySelector<HTMLTextAreaElement>("textarea")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "hi i want to know abut rust");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click());
    for (let i = 0; i < 8; i++) await settle();

    const sent = vi.mocked(runHarnessTextPrompt).mock.calls[0]?.[0];
    expect(sent?.harness).toBe("local");
    const [head, ...talk] = sent?.messages ?? [];
    expect(head?.role).toBe("system");
    expect(head?.content.endsWith(`${MEMORY_HEADING}\n- ${REMEMBERED}`)).toBe(true);
    expect(head?.content).not.toMatch(/Topic t-|\(\w*\)/);
    expect(talk).toEqual([{ role: "user", content: "hi i want to know abut rust" }]);
  });
});
