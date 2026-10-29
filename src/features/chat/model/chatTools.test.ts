import { describe, expect, it } from "vitest";
import { buildChatPrompt, LOCAL_HISTORY_CHARS, plainChatTurns } from "./chatPrompt";
import { chatToolPlan } from "./chatTools";

describe("what the chat prompt tells the agent it can do", () => {
  const base = { history: [], message: "What films open today?", memory: [] };

  it("tells an agent with its own tools to use them, never that it cannot", () => {
    const prompt = buildChatPrompt({ ...base, agentTools: true });
    expect(prompt).toContain("You can search the web and read web pages with your own tools");
    expect(prompt).not.toContain("You cannot run tools");
  });

  it("keeps saying it cannot when it runs without tools", () => {
    const prompt = buildChatPrompt(base);
    expect(prompt).toContain("You cannot run tools");
    expect(prompt).not.toContain("with your own tools");
  });

});

describe("what Incord Mini, the small local model, is sent", () => {
  const turn = (i: number, size = 0) => ({
    id: `m${i}`,
    role: i % 2 ? ("assistant" as const) : ("user" as const),
    text: `turn ${i} ${"x".repeat(size)}`,
    at: i,
  });

  // The owner, 2026-10-28: the chat's AI should get the top 5 related old
  // memories so a new chat connects to old ones; the local model got none.
  it("is handed the top 5 related memories with the message, and nothing when there are none", () => {
    const memory = ["one", "two", "three", "four", "five", "six"].map((m) => `memory ${m}`);
    const last = plainChatTurns([], "what did we decide?", undefined, memory).at(-1)!;
    expect(last.role).toBe("user");
    expect(last.content).toContain("- memory one");
    expect(last.content).toContain("- memory five");
    expect(last.content).not.toContain("memory six");
    expect(last.content.endsWith("what did we decide?")).toBe(true);
    expect(plainChatTurns([], "hi").at(-1)!.content).toBe("hi");
  });

  it("is sent the conversation itself, with nothing added to it", () => {
    const turns = plainChatTurns([turn(0), turn(1)], "  and now?  ");
    expect(turns).toEqual([
      { role: "user", content: "turn 0" },
      { role: "assistant", content: "turn 1" },
      { role: "user", content: "and now?" },
    ]);
    // None of the large model's prompt: no preamble, rules, memory or profile.
    const sent = JSON.stringify(turns);
    expect(sent).not.toMatch(/helpful, knowledgeable assistant|cannot run tools|Markdown|memory|Reply as the Assistant/);
  });

  it("never shows the model a reply the owner stopped as something it said", () => {
    const history = [
      turn(0),
      { id: "m1", role: "assistant" as const, text: "_(stopped)_", at: 1 },
      { id: "m2", role: "user" as const, text: "why is rust good?", at: 2 },
      { id: "m3", role: "assistant" as const, text: "Rust is fast\n\n_(stopped)_", at: 3 },
    ];
    expect(plainChatTurns(history, "go on")).toEqual([
      { role: "user", content: "turn 0" },
      { role: "user", content: "why is rust good?" },
      { role: "assistant", content: "Rust is fast" },
      { role: "user", content: "go on" },
    ]);
  });

  it("keeps the latest turns that fit, starting with the user's", () => {
    const history = Array.from({ length: 12 }, (_, i) => turn(i, 990));
    const turns = plainChatTurns(history, "next");
    expect(turns.at(-2)!.content).toMatch(/^turn 11 /);
    expect(turns.some((t) => t.content.startsWith("turn 0 "))).toBe(false);
    expect(turns[0]!.role).toBe("user");
    expect(turns.reduce((n, t) => n + t.content.length, 0)).toBeLessThan(LOCAL_HISTORY_CHARS + 1_000);
  });
});

describe("who looks things up for a chat reply", () => {
  it("leaves it to the agent's own tools when that is on, even with a web reader installed", () => {
    expect(chatToolPlan({ agentTools: true, research: false, readerInstalled: true })).toEqual({
      localReader: false,
      webTool: false,
      agentTools: true,
    });
  });

  it("gives Research to the agent's workers too, never the local reader", () => {
    expect(chatToolPlan({ agentTools: true, research: true, readerInstalled: true }).localReader).toBe(false);
  });

  it("searches on this machine when the agent's tools are off and a reader is installed", () => {
    expect(chatToolPlan({ agentTools: false, research: false, readerInstalled: true })).toEqual({
      localReader: true,
      webTool: true,
      agentTools: false,
    });
  });

  it("lets Research plan the local reader's searches itself, with no SEARCH lines from the reply", () => {
    expect(chatToolPlan({ agentTools: false, research: true, readerInstalled: true })).toEqual({
      localReader: true,
      webTool: false,
      agentTools: false,
    });
  });

  it("gives Incord Mini no tools and no searches, whatever else is on", () => {
    expect(chatToolPlan({ agentTools: true, research: false, readerInstalled: true, toolless: true })).toEqual({
      localReader: false,
      webTool: false,
      agentTools: false,
    });
    expect(chatToolPlan({ agentTools: false, research: false, readerInstalled: true, toolless: true }).webTool).toBe(
      false,
    );
  });

  it("has nothing to search with when the agent's tools are off and no reader is installed", () => {
    expect(chatToolPlan({ agentTools: false, research: false, readerInstalled: false })).toEqual({
      localReader: false,
      webTool: false,
      agentTools: false,
    });
  });
});
