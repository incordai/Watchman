import { describe, expect, it } from "vitest";
import { buildChatPrompt, LOCAL_HISTORY_CHARS } from "./chatPrompt";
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

  it("sends Incord Mini only the latest turns that fit its small prompt", () => {
    const turn = (i: number) => ({
      id: `m${i}`,
      role: i % 2 ? ("assistant" as const) : ("user" as const),
      text: `turn ${i} ${"x".repeat(990)}`,
      at: i,
    });
    const history = Array.from({ length: 12 }, (_, i) => turn(i));
    const local = buildChatPrompt({ ...base, history, historyChars: LOCAL_HISTORY_CHARS });
    const full = buildChatPrompt({ ...base, history });
    expect(local).toContain("turn 11 ");
    expect(local).not.toContain("turn 4 ");
    expect(full).toContain("turn 0 ");
    expect(local.length).toBeLessThan(LOCAL_HISTORY_CHARS + 2_000);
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
