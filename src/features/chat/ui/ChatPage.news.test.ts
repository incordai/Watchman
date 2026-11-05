// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The owner, 2026-11-05: asked for any news, a chat reply said it had no
// access; TrendKia must work for every chat model with nothing to set up. Only
// the edges are stood in for: the native window, the source's answer (the
// backend's `mcp_source_latest`) and the model call. The page, the reply, the
// default source list and the prompt are real.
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
  runHarnessTextPrompt: vi.fn(async () => "Here is the news."),
}));

const { ChatView } = await import("./ChatView");
const { chatStore } = await import("../model/chatStore");
const { runHarnessTextPrompt } = await import("../../../integrations/harness/core/registry");
const { NEWS_ASKED_HEADING, NEWS_SOURCE_RULE } = await import("../model/chatPrompt");

const ARTICLES = [
  { title: "Water crisis in Dehradun", url: "https://trendkia.com/en/india/water-crisis-1", category: "india", topic: "latest", summary: "Families face a shortage.", why: "", forYou: "", question: "", answer: "" },
  { title: "Puri elected to Rajya Sabha", url: "https://trendkia.com/en/politics/puri-2", category: "politics", topic: "latest", summary: "", why: "", forYou: "", question: "", answer: "" },
];

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  asked.length = 0;
  sourceAnswer = () => ARTICLES;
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

/** Chat with `model` on `harness`, say `message`, and return what the model was sent. */
async function say(harness: "claude" | "codex" | "antigravity" | "local", model: string, message: string) {
  chatStore().save({ ...chatStore().load(), harness, model });
  act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {} })));
  await settle();
  const field = host.querySelector<HTMLTextAreaElement>("textarea")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, message);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click());
  for (let i = 0; i < 10; i++) await settle();
  return vi.mocked(runHarnessTextPrompt).mock.calls[0]?.[0];
}

const newsAsks = () => asked.filter((call) => call.command === "mcp_source_latest");

describe("asking for news in the chat", () => {
  it.each([
    ["Codex", "codex", "codex:gpt-5"],
    ["agy", "antigravity", "antigravity:gemini"],
    ["Claude", "claude", "claude:sonnet"],
  ] as const)("gives %s TrendKia's articles with their links, with nothing set up", async (_name, harness, model) => {
    const sent = await say(harness, model, "any news today?");
    expect(sent?.harness).toBe(harness);
    expect(newsAsks()).toEqual([{ command: "mcp_source_latest", args: { url: "https://mcp.trendkia.com", topic: undefined, limit: 5 } }]);
    expect(sent?.prompt).toContain("- Water crisis in Dehradun (india): https://trendkia.com/en/india/water-crisis-1\n  Summary: Families face a shortage.");
    expect(sent?.prompt).toContain("- Puri elected to Rajya Sabha (politics): https://trendkia.com/en/politics/puri-2");
    expect(sent?.prompt).toContain("Do not say you have no access to news");
  });

  it("gives Claude its own news tools' rule too, and the others only the articles", async () => {
    expect((await say("claude", "claude:sonnet", "any news today?"))?.prompt).toContain(NEWS_SOURCE_RULE.trim());
    vi.mocked(runHarnessTextPrompt).mockClear();
    expect((await say("codex", "codex:gpt-5", "any news today?"))?.prompt).not.toContain(NEWS_SOURCE_RULE.trim());
  });

  it("gives Incord Mini the articles in its system turn, headed to be told with their links", async () => {
    const sent = await say("local", "local:incord-mini", "any news about water?");
    expect(newsAsks()[0]?.args).toEqual({ url: "https://mcp.trendkia.com", topic: "water", limit: 5 });
    const [head] = sent?.messages ?? [];
    expect(head?.role).toBe("system");
    expect(head?.content).toContain(`${NEWS_ASKED_HEADING}\n- Water crisis in Dehradun (india): https://trendkia.com/en/india/water-crisis-1`);
  });

  it("asks the source nothing for a message that is not about news", async () => {
    const sent = await say("codex", "codex:gpt-5", "write me a haiku about rain");
    expect(newsAsks()).toEqual([]);
    expect(sent?.prompt).not.toContain("TrendKia");
  });

  it("tells the model plainly when the source could not be reached, instead of leaving it with no access", async () => {
    sourceAnswer = () => {
      throw new Error("could not reach https://mcp.trendkia.com (connection refused)");
    };
    const sent = await say("codex", "codex:gpt-5", "any news today?");
    expect(sent?.prompt).toContain("did not give any: TrendKia news: could not reach https://mcp.trendkia.com (connection refused).");
    expect(sent?.prompt).toContain("say plainly that TrendKia could not give news right now and why");

    vi.mocked(runHarnessTextPrompt).mockClear();
    root.unmount();
    root = createRoot(host);
    const mini = await say("local", "local:incord-mini", "any news today?");
    expect(mini?.messages?.[0]?.content).toContain("could not give any right now (TrendKia news: could not reach https://mcp.trendkia.com (connection refused))");
  });
});
