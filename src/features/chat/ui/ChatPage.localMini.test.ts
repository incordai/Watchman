// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The owner's real chat with Incord Mini, 2026-11-05: "Hi. How are you?", then
// "What is the news today?" — the second reply said the whole first reply again
// word for word, then offered to check "the latest updates". Only the edges are
// stood in for: the native window, the news source's answer and the model's
// words. The page, the reply steps and the code that cleans Mini's reply are real.
const FIRST =
  "Hello, Ravi! I'm Q, and I'm a tool designed to help you with anything from answering questions to assisting with daily tasks. How can I make this useful for you today?";
const OFFER =
  "Regarding today's news, I can help you check the latest updates from the source, or provide general information if you have specific topics in mind. Would I be helpful in that way?";

const asked: { command: string; args: unknown }[] = [];
let sourceAnswer: () => unknown = () => [];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args?: unknown) => {
    asked.push({ command, args });
    if (command === "chat_workspace_dir") return "C:/chat";
    if (command === "mcp_source_latest") return sourceAnswer();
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
  runHarnessTextPrompt: vi.fn(async () => ""),
}));

const { ChatView } = await import("./ChatView");
const { chatStore } = await import("../model/chatStore");
const { runHarnessTextPrompt } = await import("../../../integrations/harness/core/registry");
const { NO_NEW_ANSWER, NO_TOOLS_NOTE } = await import("../model/localReply");

const LISTED = { id: "wire", label: "Daily Wire", url: "https://news.example.org", enabled: true };
const ARTICLES = [
  { title: "Water crisis in Dehradun", url: "https://news.example.org/en/india/water-crisis-1", category: "india", topic: "latest", summary: "Families face a shortage.", why: "", forYou: "", question: "", answer: "" },
  { title: "Puri elected to Rajya Sabha", url: "https://news.example.org/en/politics/puri-2", category: "politics", topic: "latest", summary: "", why: "", forYou: "", question: "", answer: "" },
];

let host: HTMLDivElement;
let root: Root;
let said: string[] = [];

beforeEach(() => {
  asked.length = 0;
  said = [];
  sourceAnswer = () => ARTICLES;
  localStorage.setItem("watchman.mcpSources", JSON.stringify([LISTED]));
  vi.mocked(runHarnessTextPrompt).mockImplementation(async () => said.shift() ?? "");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => setTimeout(() => run(0), 0));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const body = String(url).includes("/v1/memory/llm/status") ? { available: true, chat_completions: true, loaded: true } : {};
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  chatStore().save({ ...chatStore().load(), harness: "local", model: "local:incord-mini" });
  act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {} })));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  chatStore().reset();
  vi.mocked(runHarnessTextPrompt).mockReset();
  vi.unstubAllGlobals();
});

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

/** Types `message`, sends it and waits for the reply; returns the chat's replies so far. */
async function send(message: string): Promise<string[]> {
  await settle();
  const field = host.querySelector<HTMLTextAreaElement>("textarea")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, message);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click());
  for (let i = 0; i < 12; i++) await settle();
  return chatStore()
    .load()
    .chats.flatMap((chat) => chat.messages)
    .filter((m) => m.role === "assistant")
    .map((m) => m.text);
}

const modelCalls = () => vi.mocked(runHarnessTextPrompt).mock.calls.map((call) => call[0]);
const newsAsks = () => asked.filter((call) => call.command === "mcp_source_latest");

describe("the owner's two questions to Incord Mini", () => {
  it("answers 'What is the news today?' with the headlines and links, written in code, and never the first reply again", async () => {
    said = [FIRST, `${FIRST} ${OFFER}`];
    await send("Hi. How are you?");
    const replies = await send("What is the news today?");
    expect(replies[0]).toBe(FIRST);
    expect(replies[1]).toContain("The news from Daily Wire:");
    expect(replies[1]).toContain("1. [Water crisis in Dehradun](https://news.example.org/en/india/water-crisis-1) — Families face a shortage.");
    expect(replies[1]).toContain("2. [Puri elected to Rajya Sabha](https://news.example.org/en/politics/puri-2)");
    expect(replies[1]).not.toContain("I'm Q");
    expect(replies[1]).not.toMatch(/would i be|would you like|check the latest/i);
    // The model was asked for the greeting only: the news never went to it.
    expect(modelCalls()).toHaveLength(1);
    expect(newsAsks()).toHaveLength(1);
  });

  it("looks a topic up, and says so when the source has nothing on it instead of passing its latest off as the topic's", async () => {
    sourceAnswer = () => ARTICLES.map((a) => ({ ...a, topic: "latest" }));
    const replies = await send("What is the news about shows?");
    expect(newsAsks()[0]?.args).toEqual({ url: LISTED.url, topic: "shows", limit: 5 });
    expect(replies[0]).toContain('Daily Wire had nothing on "shows". Its latest news instead:');
    sourceAnswer = () => ARTICLES.map((a) => ({ ...a, topic: "shows" }));
    const found = await send("What is the news about shows?");
    expect(found[1]).toContain("The news from Daily Wire:");
  });

  it("shows the plain reason when the source gives no news, with no offer", async () => {
    sourceAnswer = () => {
      throw new Error("could not reach https://news.example.org (connection refused)");
    };
    const replies = await send("What is the news today?");
    expect(replies[0]).toBe("Daily Wire could not give news right now: Daily Wire: could not reach https://news.example.org (connection refused).");
    expect(modelCalls()).toHaveLength(0);
  });

  it("cuts the first reply the model said again at the start of a new answer", async () => {
    said = [FIRST, `${FIRST} Rust is a systems programming language focused on safety.`];
    await send("Hi. How are you?");
    const replies = await send("What is rust?");
    expect(replies[1]).toBe("Rust is a systems programming language focused on safety.");
    // The greeting exchange is not sent back to it, so the second request is the question alone.
    expect(modelCalls()[1]?.messages?.map((m) => m.role)).toEqual(["system", "user"]);
  });

  it("asks once more without the chat when nothing new is left, and says so plainly when that gives nothing", async () => {
    said = [FIRST, FIRST, "Rust is a systems programming language."];
    await send("Hi. How are you?");
    const replies = await send("What is rust?");
    expect(replies[1]).toBe("Rust is a systems programming language.");
    expect(modelCalls()[2]?.messages?.map((m) => m.role)).toEqual(["system", "user"]);
    said = [FIRST, ""];
    const none = await send("and go?");
    expect(none[2]).toBe(NO_NEW_ANSWER);
  });

  it("replaces a claimed search or save with what is true", async () => {
    said = ["I searched the web for shoes. Here are some shoes: Nike and Adidas. I've saved this to your memory."];
    const replies = await send("Tell me about shoes");
    expect(replies[0]).toBe(`Here are some shoes: Nike and Adidas.\n\n${NO_TOOLS_NOTE}`);
  });

  it("answers a request to search or save in code, truthfully, and does not ask the model", async () => {
    const search = await send("Search for shoes");
    expect(search[0]).toContain("can't search the web");
    expect(search[0]).toContain("Claude, Codex or agy");
    const save = await send("Please save this to memory");
    expect(save[1]).toContain("can't save or remember things");
    expect(modelCalls()).toHaveLength(0);
  });
});
