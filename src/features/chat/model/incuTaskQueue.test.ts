// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it } from "vitest";
import {
  IncuTaskQueue,
  classifyTaskLane,
  incuTaskQueue,
  splitCompoundIncuTasks,
  tryHandleIncuQueueCommand,
} from "./incuTaskQueue";
import { clearAllPendingDisambiguations } from "./optionDisambiguation";

afterEach(() => {
  incuTaskQueue.clearAll();
  clearAllPendingDisambiguations();
});

describe("Jarhead-style Multi-Task Incu Queue", () => {
  it("splits compound voice/chat tasks while keeping atomic single-task phrases intact", () => {
    expect(
      splitCompoundIncuTasks(
        "open Chrome and post on x.com about Watchman v1.1, then organize Downloads",
      ),
    ).toEqual([
      "open Chrome",
      "post on x.com about Watchman v1.1",
      "organize Downloads",
    ]);

    expect(splitCompoundIncuTasks("open and organize downloads")).toEqual([]);
    expect(splitCompoundIncuTasks("open chrome and only x.com")).toEqual([]);
    expect(splitCompoundIncuTasks("search and play inception trailer")).toEqual([]);

    // Conjunctionless spoken multi-task commands + typo normalization ("brve" -> "brave")
    expect(splitCompoundIncuTasks("open brve start x.com")).toEqual([
      "open brave",
      "start x.com",
    ]);
    expect(splitCompoundIncuTasks("open chrome post on x.com about Watchman")).toEqual([
      "open chrome",
      "post on x.com about Watchman",
    ]);
  });

  it("assigns screen vs background lanes cleanly", () => {
    expect(classifyTaskLane("open Chrome")).toBe("screen");
    expect(classifyTaskLane("post on x.com about Watchman")).toBe("screen");
    expect(classifyTaskLane("organize Downloads folder")).toBe("background");
    expect(classifyTaskLane("copy summary to clipboard")).toBe("background");
  });

  it("carries inherited browser context from step 1 into step 2 and runs background lane concurrently", async () => {
    const queue = new IncuTaskQueue();
    const tasks = queue.enqueueClauses([
      "open Chrome",
      "post on x.com about Watchman v1.1",
      "organize Downloads folder",
    ]);

    expect(tasks[0].lane).toBe("screen");
    expect(tasks[1].lane).toBe("screen");
    expect(tasks[1].dependsOn).toBe(tasks[0].id);
    expect(tasks[1].inheritedBrowser).toBe("Google Chrome");
    expect(tasks[2].lane).toBe("background");
    expect(tasks[2].dependsOn).toBeUndefined();

    const executed: Array<{ name: string; browser?: string }> = [];
    const res = await queue.runBatch({
      chatId: "c1",
      tasks,
      runner: async (t) => {
        executed.push({ name: t.name, browser: t.inheritedBrowser });
        if (t.name.startsWith("post on x.com")) {
          // Complex post drafting hands off cleanly to LLM with inheritedBrowser="Google Chrome"
          return { ok: true, handled: false, reply: "", toolsUsed: [] };
        }
        return {
          ok: true,
          handled: true,
          reply: `Done: ${t.name}`,
          toolsUsed: [`incu.${t.lane}`],
          resolvedBrowser: t.name === "open Chrome" ? "Google Chrome" : undefined,
        };
      },
    });

    expect(res.completed).toHaveLength(2);
    expect(res.remainingForLlm).toHaveLength(1);
    expect(res.remainingForLlm[0].inheritedBrowser).toBe("Google Chrome");
    expect(executed.some((e) => e.name === "organize Downloads folder")).toBe(true);
  });

  it("halts dependent screen tasks if step 1 fails (Jarhead batch.ts safety)", async () => {
    const queue = new IncuTaskQueue();
    const tasks = queue.enqueueClauses(["open Chrome", "post on x.com about Watchman"]);

    const ran: string[] = [];
    const res = await queue.runBatch({
      chatId: "c2",
      tasks,
      runner: async (t) => {
        ran.push(t.name);
        return { ok: false, handled: true, reply: "Chrome failed to launch", toolsUsed: [] };
      },
    });

    expect(ran).toEqual(["open Chrome"]);
    expect(res.failed).toHaveLength(1);
    const snap = queue.snapshot();
    expect(snap.tasks[0].status).toBe("failed");
    expect(snap.tasks[1].status).toBe("cancelled");
    expect(snap.tasks[1].error).toContain("Skipped");
  });

  it("answers 0-token voice queue status and cancel commands cleanly", async () => {
    incuTaskQueue.enqueueClauses(["open Chrome", "post on x.com about Watchman"]);
    const status = await tryHandleIncuQueueCommand("what is in the queue?");
    expect(status.matched).toBe(true);
    expect(status.reply).toContain("#1");
    expect(status.reply).toContain("#2");

    const cancel = await tryHandleIncuQueueCommand("cancel task 2");
    expect(cancel.matched).toBe(true);
    expect(cancel.reply).toContain("Cancelled task #2");
  });
});
