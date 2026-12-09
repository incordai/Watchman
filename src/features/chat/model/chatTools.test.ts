// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  birthdayLine,
  buildChatPrompt,
  CHARS_PER_TOKEN,
  COPY_SIMILARITY,
  estimatedTokens,
  LOCAL_HISTORY_CHARS,
  NEWS_HEADING,
  NEWS_SOURCE_RULE,
  plainChatTurns,
  replySimilarity,
  TURN_TOKENS,
} from "./chatPrompt";
import { chatNewsTools, chatToolPlan } from "./chatTools";
import { interestHeadlines, type McpSource, type NewsItem } from "../../plugins/model/mcpSources";
import type { HarnessId } from "../../sessions/model/session";
import { textSettings } from "../../../integrations/harness/providers/claude/claudeText";

describe("what the chat prompt tells the agent it can do", () => {
  const base = { history: [], message: "What films open today?", memory: [] };

  it("tells an agent with its own tools to use them, never that it cannot", () => {
    const prompt = buildChatPrompt({ ...base, agentTools: true });
    expect(prompt).toContain("Only use your own web search or fetch tools when Watchman did not provide live data");
    expect(prompt).not.toContain("You cannot run tools");
  });

  it("keeps saying it cannot when it runs without tools", () => {
    const prompt = buildChatPrompt(base);
    expect(prompt).toContain("You cannot run tools");
    expect(prompt).not.toContain("own web search or fetch tools");
  });

  // The owner, 2026-10-30: "they still use a search engine to find news".
  it("tells an agent with a news source switched on to ask it for news before the web", () => {
    const prompt = buildChatPrompt({ ...base, agentTools: true, newsSource: true });
    expect(prompt).toContain(NEWS_SOURCE_RULE.trim());
    expect(prompt).toContain("For news, use the news source's tools (search_articles, get_article) before web search");
    expect(prompt.indexOf("For news")).toBeLessThan(prompt.indexOf("Only use your own web search"));
    expect(buildChatPrompt({ ...base, agentTools: true })).not.toContain("For news");
    expect(buildChatPrompt({ ...base, newsSource: true })).not.toContain("For news");
  });
});

describe("what Incord Mini, the small local model, is sent", () => {
  // Each turn padded with its own letter, so no two replies look alike.
  const turn = (i: number, size = 0) => ({
    id: `m${i}`,
    role: i % 2 ? ("assistant" as const) : ("user" as const),
    text: `turn ${i} ${String.fromCharCode(97 + i).repeat(size)}`,
    at: i,
  });
  const said = (id: string, role: "user" | "assistant", text: string) => ({ id, role, text, at: 0 });
  /** The conversation after the leading system turn. */
  const talk = (turns: { role: string; content: string }[]) => turns.slice(1);
  // A made-up owner: tests never carry a real person's profile.
  const ada = { name: "Ada", about: "Ada · lives in Lisbon, Portugal · works as a software engineer" };

  // A leading system turn replaces the engine's own, which said who the model
  // is: without one of its own a new chat's model called itself ChatGPT.
  it("always leads with one system turn that says who the model is and what day it is", () => {
    const turns = plainChatTurns([], "hi", { now: new Date(2026, 9, 29, 13, 0) });
    expect(turns.map((t) => t.role)).toEqual(["system", "user"]);
    expect(turns[0]!.content).toBe(
      "You are Incord Mini, an assistant made by Incord that runs on this device.\nToday is Thursday, 29 October 2026.",
    );
  });

  // The owner, 2026-10-29: "yesterday was my birthday, it should congratulate and wish".
  it("wishes the owner a happy birthday on the day and the day after, once a chat", () => {
    const born = { ...ada, dob: "1985-10-28" };
    const head = (now: Date, history: ReturnType<typeof said>[] = []) =>
      plainChatTurns(history, "hi", { owner: born, now })[0]!.content;
    expect(head(new Date(2026, 9, 28, 9))).toContain(
      "Today, 28 October, is Ada's birthday: they turn 41. Wish them a happy birthday.",
    );
    expect(head(new Date(2026, 9, 29, 9))).toContain(
      "Ada's birthday was yesterday, 28 October: they turned 41. Wish them a happy belated birthday.",
    );
    expect(head(new Date(2026, 9, 30, 9))).not.toMatch(/birthday/i);
    const wished = [said("u", "user", "hi"), said("a", "assistant", "Happy belated birthday, Ada!")];
    expect(head(new Date(2026, 9, 29, 9), wished)).not.toMatch(/birthday/i);
    // Over a new year: born on 31 December, asked on 1 January.
    expect(birthdayLine("Ada", "1985-12-31", new Date(2027, 0, 1, 9))).toContain("they turned 41");
    expect(birthdayLine("Ada", "not a date", new Date(2026, 9, 28))).toBe("");
  });

  // The owner, 2026-10-29: news about their interests from an MCP source, every hour.
  it("gives the top 3 headlines about the owner's interests, as background", () => {
    const news = ["Rust 2.0 ships", "New OTT releases", "AI coding model", "a fourth one"];
    const head = plainChatTurns([], "hi", { owner: ada, news })[0]!.content;
    expect(head).toContain(`${NEWS_HEADING("Ada")}\n- Rust 2.0 ships`);
    expect(NEWS_HEADING("Ada")).toContain("share it when they ask for news");
    expect(head).toContain("- AI coding model");
    expect(head).not.toContain("a fourth one");
    expect(plainChatTurns([], "hi")[0]!.content).not.toContain("Latest news");
  });

  // The owner, 2026-10-29: "why did it not use my name".
  it("tells the model who is asking, by name and profile, with no quoted answer to parrot", () => {
    const head = plainChatTurns([], "hi", { owner: ada })[0]!.content;
    expect(head).toContain("The user is Ada; greet and address them as Ada.");
    expect(head).toContain("About Ada: Ada · lives in Lisbon, Portugal");
    // A quoted ready answer was said to every message in the replay.
    expect(head).not.toMatch(/answer: "/);
  });

  // The owner, 2026-10-28 and 2026-10-29: related old memory, the top 3.
  it("is handed the top 3 related memories in that system turn, never in front of the question", () => {
    const memory = ["one", "two", "three", "four"].map((m) => `memory ${m}`);
    const turns = plainChatTurns([turn(0), turn(1)], "what did we decide?", { memory });
    expect(turns.map((t) => t.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(turns[0]!.content).toContain("- memory one");
    expect(turns[0]!.content).toContain("- memory three");
    expect(turns[0]!.content).not.toContain("memory four");
    expect(turns.at(-1)!.content).toBe("what did we decide?");
  });

  // The owner, 2026-10-29: "if I say hi many times it should know it's the 3rd time".
  it("marks a message the owner has sent before in this chat, counting every time", () => {
    const his = [said("a", "user", "hi"), said("b", "assistant", "Hello!"), said("c", "user", "Hi!"), said("d", "assistant", "Hey there.")];
    expect(plainChatTurns(his, "hi").at(-1)!.content).toBe(
      "hi\n\n(This is the 3rd time I've sent this message in this chat.)",
    );
    expect(plainChatTurns(his, "what is rust?").at(-1)!.content).toBe("what is rust?");
  });

  // The owner, 2026-10-29: "same copy reply". The chat as it was saved: the
  // second reply was stopped before any text, and every reply after it
  // answered the first question again.
  const hindi = [
    said("m0", "user", "Do you understand Hindi? Can you speak Hindi?"),
    said("m1", "assistant", "Yes, I understand and can speak Hindi. I'm designed to be helpful in any language you use."),
    said("m2", "user", "Chalo fer Hindi me baat karte."),
    said("m3", "assistant", "_(stopped)_"),
    said("m4", "user", "hi i want to know abut rust"),
    said("m5", "assistant", "Yes, I understand Hindi and can speak Hindi. I'm ready to assist with any questions you have in Hindi."),
    said("m6", "user", "i want to know abut rust lang"),
    said("m7", "assistant", "Yes, I understand Hindi and can speak Hindi. I'm ready to assist with any questions you have in Hindi."),
  ];

  it("never sends a question beside another: the one left without a reply is left out", () => {
    expect(talk(plainChatTurns(hindi.slice(0, 4), "hi i want to know abut rust"))).toEqual([
      { role: "user", content: "Do you understand Hindi? Can you speak Hindi?" },
      { role: "assistant", content: hindi[1]!.text },
      { role: "user", content: "hi i want to know abut rust" },
    ]);
  });

  it("leaves out a reply the model copied, the reply it copied, and the questions they answered", () => {
    expect(talk(plainChatTurns(hindi, "hi"))).toEqual([
      { role: "user", content: "Do you understand Hindi? Can you speak Hindi?" },
      { role: "assistant", content: hindi[1]!.text },
      { role: "user", content: "hi" },
    ]);
  });

  it("tells a copy from a new reply on the same subject", () => {
    expect(replySimilarity(hindi[5]!.text, hindi[7]!.text)).toBeGreaterThanOrEqual(COPY_SIMILARITY);
    expect(replySimilarity(hindi[1]!.text, hindi[5]!.text)).toBeLessThan(COPY_SIMILARITY);
    expect(replySimilarity("Rust is a systems language with no garbage collector.", "Rust's borrow checker stops data races.")).toBeLessThan(
      COPY_SIMILARITY,
    );
  });

  it("is sent the conversation itself after its system turn, with nothing added to it", () => {
    const turns = plainChatTurns([turn(0), turn(1)], "  and now?  ");
    expect(talk(turns)).toEqual([
      { role: "user", content: "turn 0" },
      { role: "assistant", content: "turn 1" },
      { role: "user", content: "and now?" },
    ]);
    // None of the large model's prompt: no preamble, rules or format.
    const sent = JSON.stringify(turns);
    expect(sent).not.toMatch(/helpful, knowledgeable assistant|cannot run tools|Markdown|Reply as the Assistant/);
  });

  it("never shows the model a reply the owner stopped as something it said", () => {
    const history = [
      turn(0),
      { id: "m1", role: "assistant" as const, text: "_(stopped)_", at: 1 },
      { id: "m2", role: "user" as const, text: "why is rust good?", at: 2 },
      { id: "m3", role: "assistant" as const, text: "Rust is fast\n\n_(stopped)_", at: 3 },
    ];
    expect(talk(plainChatTurns(history, "go on"))).toEqual([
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
    expect(turns[0]!.role).toBe("system");
    expect(turns[1]!.role).toBe("user");
    expect(turns.reduce((n, t) => n + t.content.length, 0)).toBeLessThan(LOCAL_HISTORY_CHARS + 1_000);
  });

  // The owner, 2026-10-30: the model was on the processor, where the engine
  // takes 1,024 tokens, and a 1,321-token chat was refused as too long.
  describe("fitting the engine's prompt limit", () => {
    // Twelve turns of ~600 characters: about 2,500 tokens of chat.
    const history = Array.from({ length: 12 }, (_, i) => turn(i, 590));
    const ask = (maxPromptTokens?: number) =>
      plainChatTurns(history, "and next?", { owner: ada, memory: ["we chose rust"], maxPromptTokens });

    it("at 1,024 tokens drops the oldest exchanges and keeps the system turn and the new message", () => {
      const turns = ask(1024);
      expect(estimatedTokens(turns)).toBeLessThanOrEqual(1024);
      expect(turns[0]!.role).toBe("system");
      expect(turns[0]!.content).toContain("Ada");
      expect(turns.at(-1)).toEqual({ role: "user", content: "and next?" });
      // The newest exchange stays; the oldest went first.
      expect(turns.at(-2)!.content).toMatch(/^turn 11 /);
      expect(turns.some((t) => t.content.startsWith("turn 0 "))).toBe(false);
      expect(talk(turns).length).toBeLessThan(talk(ask()).length);
      // Still alternating, a question before every reply.
      talk(turns).forEach((t, i) => expect(t.role).toBe(i % 2 ? "assistant" : "user"));
    });

    it("at 4,096 tokens keeps more of the chat", () => {
      const small = talk(ask(1024)).length;
      const large = talk(ask(4096));
      expect(large.length).toBeGreaterThan(small);
      expect(estimatedTokens(ask(4096))).toBeLessThanOrEqual(4096);
    });

    it("counts about 3 characters a token, so the estimate errs long", () => {
      expect(CHARS_PER_TOKEN).toBeLessThanOrEqual(3);
      expect(estimatedTokens([{ role: "user", content: "x".repeat(300) }])).toBe(100 + TURN_TOKENS);
    });

    it("never drops the system turn or the new message, even when they alone do not fit", () => {
      const huge = "y".repeat(6_000);
      const turns = plainChatTurns(history, huge, { maxPromptTokens: 1024 });
      expect(turns).toHaveLength(2);
      expect(turns[0]!.role).toBe("system");
      expect(turns[1]).toEqual({ role: "user", content: huge });
      // Too long still: sent as it is, for the engine's own "too long" answer.
      expect(estimatedTokens(turns)).toBeGreaterThan(1024);
    });

    // The reviewer, 2026-10-31: three full news briefs, three memory lines and
    // the profile came to about 1,200 tokens on their own, so every exchange
    // was dropped and the engine still refused the chat.
    describe("with a full system turn", () => {
      const part = (label: string) => `${label} `.padEnd(200, label[0]);
      const brief = (n: number): NewsItem => ({
        title: `Headline ${n} about artificial intelligence and the companies building it this week`,
        url: `https://trendkia.com/en/x/${n}`,
        category: "technology",
        topic: "AI",
        summary: part("summary"),
        why: part("why"),
        forYou: part("for-you"),
        question: part("question"),
        answer: part("answer"),
      });
      const news = interestHeadlines({ at: 0, topics: ["AI"], items: [1, 2, 3].map(brief) });
      const memory = ["rust", "movies", "travel"].map((m) => `${m} `.padEnd(240, m[0]));
      const chat = Array.from({ length: 6 }, (_, i) => turn(i, 100));
      const fit = (maxPromptTokens?: number, message = "and next?") =>
        plainChatTurns(chat, message, { owner: ada, memory, news, maxPromptTokens });
      const held = (system: string) => ({
        news: (system.match(/^- Headline/gm) ?? []).length,
        briefs: (system.match(/^ {2}Summary:/gm) ?? []).length,
        memory: (system.match(/^- (rust|movies|travel) /gm) ?? []).length,
        about: system.includes("About Ada:"),
        name: system.includes("The user is Ada"),
      });

      it("fits 1,024 tokens, keeping the newest exchange and the new message", () => {
        // Unfitted, the system turn alone is over the processor's limit.
        expect(estimatedTokens([fit()[0]!])).toBeGreaterThan(1024);
        const turns = fit(1024);
        expect(estimatedTokens(turns)).toBeLessThanOrEqual(1024);
        expect(turns.at(-1)).toEqual({ role: "user", content: "and next?" });
        expect(turns[0]!.content).toContain("You are Incord Mini");
        expect(turns.at(-2)!.content).toMatch(/^turn 5 /);
      });

      it("gives up old exchanges, then news items, then their briefs, then memory lines, the profile last", () => {
        expect(held(fit()[0]!.content)).toEqual({ news: 3, briefs: 3, memory: 3, about: true, name: true });
        // The shortest system turn (identity and date) and the newest exchange.
        const bare = plainChatTurns(chat, "and next?");
        const newest = bare.slice(-3, -1);
        let last = { turns: Infinity, held: held(fit()[0]!.content) };
        for (let limit = 2_000; limit >= 100; limit -= 10) {
          const turns = fit(limit);
          const now = held(turns[0]!.content);
          expect(estimatedTokens(turns)).toBeLessThanOrEqual(limit);
          expect(turns.at(-1)).toEqual({ role: "user", content: "and next?" });
          // Old exchanges go first: the system turn is whole while more than the newest one stays.
          if (turns.length > 4) expect(now).toEqual({ news: 3, briefs: 3, memory: 3, about: true, name: true });
          if (now.briefs < now.news) expect(now.news).toBe(1);
          if (now.memory < 3) expect(now.news).toBe(0);
          if (!now.about) expect(now.memory).toBe(0);
          if (!now.name) expect(now.about).toBe(false);
          // The newest exchange goes only when even the shortest system turn leaves it no room.
          if (turns.length === 2) {
            expect(estimatedTokens([bare[0]!, ...newest, turns[1]!])).toBeGreaterThan(limit);
          }
          // With the same exchanges kept, never more than at a larger limit.
          if (turns.length === last.turns) {
            expect(now.news).toBeLessThanOrEqual(last.held.news);
            expect(now.memory).toBeLessThanOrEqual(last.held.memory);
          }
          last = { turns: turns.length, held: now };
        }
        // The sweep reached every stage.
        expect(last.turns).toBe(2);
      });

      it("always ends, at any limit and any message", () => {
        for (const limit of [1, 10, 50, 120, 400, 1024, 4096]) {
          for (const message of ["hi", "z".repeat(10_000), "नमस्ते ".repeat(500)]) {
            const turns = fit(limit, message);
            expect(turns[0]!.role).toBe("system");
            expect(turns.at(-1)!.content).toBe(message.trim());
          }
        }
      });
    });

    // Measured on the engine's Incord Mini, 2026-10-31: its prompt_tokens for
    // each text, less the 33 of an empty request.
    it("counts other scripts at more tokens a character, never under what the model reads", () => {
      const measured: [string, number][] = [
        ["The quick brown fox jumps over the lazy dog. ".repeat(10), 100],
        ["मुझे रस्ट प्रोग्रामिंग भाषा के बारे में जानना है और यह कैसे काम करती है। ".repeat(5), 270],
        ["நான் ரஸ்ட் நிரலாக்க மொழியைப் பற்றி அறிய விரும்புகிறேன். ".repeat(5), 479],
        ["我想了解Rust编程语言以及它是如何工作的。".repeat(5), 50],
        ["😀🎉🚀👍🏽".repeat(10), 119],
      ];
      for (const [text, tokens] of measured) {
        expect(estimatedTokens([{ role: "user", content: text }]) - TURN_TOKENS).toBeGreaterThanOrEqual(tokens);
      }
      const devanagari = "मुझे रस्ट के बारे में बताओ ".repeat(20);
      expect(estimatedTokens([{ role: "user", content: devanagari }])).toBeGreaterThanOrEqual(devanagari.length / 2);
    });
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

  // The reviewer, 2026-10-31: Codex and Gemini were told to call
  // search_articles, which only Claude's chat process is given.
  describe("the news source's rule", () => {
    const base = { history: [], message: "Any news on AI today?", memory: [] };
    const trendkia = { id: "trendkia", label: "TrendKia news", url: "https://mcp.trendkia.com/mcp", enabled: true };
    const ruleFor = (harness: HarnessId, sources: McpSource[], agentTools = true) =>
      buildChatPrompt({ ...base, agentTools, newsSource: chatNewsTools({ harness, agentTools, sources }).length > 0 });

    it("goes to Claude with a source switched on, which its chat process really has", () => {
      expect(ruleFor("claude", [trendkia])).toContain(NEWS_SOURCE_RULE.trim());
      const tools = chatNewsTools({ harness: "claude", agentTools: true, sources: [trendkia] });
      expect(tools).toEqual(["mcp__trendkia__*"]);
      // The very tools Claude's isolated chat process is started with.
      const claude = textSettings("m", undefined, "plan", true, false, [trendkia]);
      expect(claude.allowedTools).toEqual(expect.arrayContaining(tools));
      expect(Object.keys(claude.mcpServers ?? {})).toEqual(["trendkia"]);
    });

    it("never goes to Codex, Gemini or another harness, which have no news tools", () => {
      for (const harness of ["codex", "antigravity", "opencode", "local"] as HarnessId[]) {
        expect(ruleFor(harness, [trendkia])).not.toContain("For news");
      }
    });

    it("never goes with a source switched on that has no address, or switched off, or without the agent's tools", () => {
      expect(ruleFor("claude", [{ ...trendkia, url: "  " }])).not.toContain("For news");
      expect(ruleFor("claude", [{ ...trendkia, enabled: false }])).not.toContain("For news");
      expect(ruleFor("claude", [trendkia], false)).not.toContain("For news");
    });
  });

  it("has nothing to search with when the agent's tools are off and no reader is installed", () => {
    expect(chatToolPlan({ agentTools: false, research: false, readerInstalled: false })).toEqual({
      localReader: false,
      webTool: false,
      agentTools: false,
    });
  });
});
