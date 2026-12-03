// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Topic: tests
import { describe, expect, it } from "vitest";
import { findingLesson } from "../../chat/model/researchMemory";
import { planDecisionLesson, planTopic } from "../../sessions/model/planMemory";
import { replyTopic, topicName, TOPIC_NAME_CHARS, withoutReplyTopic } from "./memoryTopic";

describe("memory topics named by their writer (the owner, 2026-11-19: never guessed)", () => {
  it("reads a reply's Topic line on its first lines, markdown or not, as the engine does", () => {
    for (const reply of [
      "Topic: Ball physics\nThe wall check misses.",
      "**Topic:** ball physics\n\nThe wall check misses.",
      "## Topic: ball physics",
      "\n\n> Topic: `ball physics`.",
    ]) {
      expect(replyTopic(reply), reply).toBe("ball physics");
    }
    expect(replyTopic("One.\nTwo.\nThree.\nTopic: too late")).toBeNull();
    expect(replyTopic("Topics: many")).toBeNull();
  });

  it("makes a name one lower-case line, cut as the engine cuts it", () => {
    expect(topicName("  Ball\n  Physics ")).toBe("ball physics");
    expect(topicName("x".repeat(200))!.length).toBe(TOPIC_NAME_CHARS);
    expect(topicName("   ")).toBeNull();
  });

  it("files an approved plan under its reply's topic, else its first line", async () => {
    expect(planTopic("Topic: pool table physics\n\n## Plan\n1. sweep")).toBe("pool table physics");
    expect(planTopic("## Rework the cue spin\n1. read input")).toBe("rework the cue spin");
    expect(planTopic("")).toBe("plan");
    const lesson = await planDecisionLesson("Topic: cue spin\nDo it.", "D:/p", "s-1", "block-1");
    expect(lesson.topic).toBe("cue spin");
  });

  it("files a research finding under the planner's subject, else the question", () => {
    const author = { agentId: "research/1", sessionId: "s-1", taskId: "t-1" };
    const finding = { task: "compare engines", text: "Rapier is fast.", failed: false } as Parameters<typeof findingLesson>[0];
    expect(findingLesson(finding, "Which physics engine for pool?", "D:/p", author, "Physics Engines").topic).toBe("physics engines");
    expect(findingLesson(finding, "Which physics engine for pool?", "D:/p", author).topic).toBe("which physics engine for pool?");
  });
});

// The owner, 2026-11-19: "the topic is for memory, not for the user to see; it stays in the chat but is not visible in
// any chat". The saved reply keeps the line (replyTopic still reads it); only what is drawn leaves it out.
describe("a reply as the owner sees it", () => {
  it("leaves out the Topic line, in any of the ways agents write it, and the blank line after it", () => {
    for (const line of ["Topic: voice cpu", "**Topic:** voice cpu", "> Topic: voice cpu", "# Topic: voice cpu"]) {
      const reply = `${line}\n\nRavi, here is what I found.\n\nIt works.`;
      expect(withoutReplyTopic(reply), line).toBe("Ravi, here is what I found.\n\nIt works.");
      expect(replyTopic(reply), line).toBe("voice cpu");
    }
  });

  it("hides standalone Topic metadata lines anywhere outside code fences while keeping normal prose untouched", () => {
    expect(withoutReplyTopic("Done.\n\nAll tests pass.")).toBe("Done.\n\nAll tests pass.");
    expect(withoutReplyTopic("One.\nTwo.\nThree.\nTopic: late")).toBe("One.\nTwo.\nThree.");
    expect(withoutReplyTopic("```\nTopic: inside code\n```")).toBe("```\nTopic: inside code\n```");
    expect(withoutReplyTopic("The topical cream helps.")).toBe("The topical cream helps.");
  });

  it("holds back a first line still arriving as Topic, and only while the reply streams", () => {
    for (const part of ["T", "Top", "Topic", "Topic:", "**Topic"]) expect(withoutReplyTopic(part, true), part).toBe("");
    expect(withoutReplyTopic("Topic: voi", true)).toBe("");
    expect(withoutReplyTopic("Topic: voice\n\nRa", true)).toBe("Ra");
    expect(withoutReplyTopic("Today it", true)).toBe("Today it");
    expect(withoutReplyTopic("To", false)).toBe("To");
  });
});
