// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import { firstSentences, speakableText, wordCount } from "./speakable";
import { NOTIFICATION_WORD_LIMIT, SPOKEN_WORD_LIMIT, spokenApproval, spokenCard, spokenReply } from "./spokenReply";

describe("spokenCard", () => {
  it("says only the card's title", () => {
    expect(spokenCard({ title: "Merge `mc/fix` into main" })).toBe("Merge mc/fix into main.");
  });

  it("says only the first sentence of a long title, cut short", () => {
    const title = `Approve the change. ${"The proxy explains at length why. ".repeat(5)}`;
    expect(spokenCard({ title })).toBe("Approve the change.");
    const words = Array.from({ length: 30 }, (_, i) => `word${i}`).join(" ");
    expect(spokenCard({ title: words }).split(" ")).toHaveLength(NOTIFICATION_WORD_LIMIT);
  });

  it("calls a card without a title a decision notification", () => {
    expect(spokenCard({ title: "  " })).toBe("You have a decision notification.");
  });
});

describe("speakableText", () => {
  it("drops code, tables and links' addresses, and keeps the words", () => {
    const reply = [
      "## Done",
      "I fixed the **merge** in `src/app/App.tsx`.",
      "```ts",
      "const x = 1;",
      "```",
      "| a | b |",
      "|---|---|",
      "- See [the docs](https://example.com/docs) for more",
      "- Logs at https://example.com/log",
    ].join("\n");
    expect(speakableText(reply)).toBe(
      "Done. I fixed the merge in App.tsx. See the docs for more. Logs at a link.",
    );
  });

  it("leaves snake_case and plain slashes alone", () => {
    expect(speakableText("Renamed load_user_data, and/or kept it.")).toBe(
      "Renamed load_user_data, and/or kept it.",
    );
  });

  it("keeps paths whole when asked", () => {
    expect(speakableText("Edit `C:/repo/src/main.rs`", { keepPaths: true })).toBe(
      "Edit C:/repo/src/main.rs.",
    );
  });

  it("speaks whole sentences up to a word budget", () => {
    expect(firstSentences("One two. Three four five. Six.", 4)).toBe("One two.");
  });

  it("does not end a sentence at a dot inside a word", () => {
    expect(firstSentences("Fixed app.ts in Node.js today. Then more.", 5)).toBe(
      "Fixed app.ts in Node.js today.",
    );
  });
});

describe("spokenReply", () => {
  it("speaks a short reply as it is, without asking a model", async () => {
    const summarize = vi.fn();
    await expect(spokenReply("Tests pass. Ready to commit?", summarize)).resolves.toBe(
      "Tests pass. Ready to commit?",
    );
    expect(summarize).not.toHaveBeenCalled();
  });

  it("summarizes a long reply, and asks with the reply in the prompt", async () => {
    const long = "This sentence has exactly seven words in it. ".repeat(12);
    const summarize = vi.fn(async () => "I fixed the bug and the tests pass. Should I commit?");
    await expect(spokenReply(long, summarize)).resolves.toBe(
      "I fixed the bug and the tests pass. Should I commit?",
    );
    expect(summarize.mock.calls[0]![0]).toContain("This sentence has exactly seven words");
  });

  // The owner: "the last audio was cut on How I'd build it". The reply's opening
  // alone stopped at whatever line came just before the word limit.
  const OPENING = "This opening sentence has exactly nine words in it. ".repeat(6);
  const WITH_HEADING = `${OPENING}\n\n## How I'd build it\n\nFirst the model comes along. Then the screen follows it.`;
  const SAID_WHOLE = `${OPENING.trim()} How I'd build it. First the model comes along. Then the screen follows it.`;

  it("says all of a long reply when the summary fails, past a heading at the word limit", async () => {
    expect(wordCount(speakableText(WITH_HEADING))).toBeGreaterThan(SPOKEN_WORD_LIMIT);
    const spoken = await spokenReply(WITH_HEADING, async () => {
      throw new Error("offline");
    });
    expect(spoken).toBe(SAID_WHOLE);
  });

  it("says all of a long reply when the summary comes back longer than a summary", async () => {
    const spoken = await spokenReply(WITH_HEADING, async () => "word ".repeat(SPOKEN_WORD_LIMIT * 2 + 1));
    expect(spoken).toBe(SAID_WHOLE);
  });

  it("says all of a long reply when there is no one to summarize it", async () => {
    await expect(spokenReply(WITH_HEADING)).resolves.toBe(SAID_WHOLE);
  });
});

describe("spokenApproval", () => {
  it("says what is asked, path and all, and nothing more", () => {
    expect(spokenApproval("Claude", { title: "Run `rm -rf /tmp/build/out.log`" })).toBe(
      "Claude is asking to: Run rm -rf /tmp/build/out.log.",
    );
  });

  it("says only the main line when the proxy passed the request back", () => {
    expect(spokenApproval("Claude", { title: "Run `npm publish`" }, true)).toBe("Claude is asking to: Run npm publish.");
  });

  it("calls a request without a title a proxy notification when the proxy passed it back", () => {
    expect(spokenApproval("Claude", { title: "" }, true)).toBe("You have a proxy notification.");
    expect(spokenApproval("Claude", { title: "" })).toBe("You have an approval request from Claude.");
  });

  it("names the file a write would change", () => {
    expect(
      spokenApproval("Codex", {
        title: "Write file",
        preview: { kind: "write", path: "src/config.ts" },
      }),
    ).toBe("Codex is asking to: Write file, on src/config.ts.");
  });
});
