import { describe, expect, it, vi } from "vitest";
import { firstSentences, speakableText } from "./speakable";
import { SPOKEN_WORD_LIMIT, spokenApproval, spokenCard, spokenReply } from "./spokenReply";

describe("spokenCard", () => {
  it("says the card's title and the proxy's note, and where to answer", () => {
    expect(
      spokenCard({
        title: "Merge `mc/fix` into main",
        detail: "3 files changed",
        proxyNote: "Both worktrees touched `src/app.ts`.",
        pinRequired: false,
      }),
    ).toBe(
      "Incord needs your decision: Merge mc/fix into main. Both worktrees touched src/app.ts. Approve or dismiss it on screen.",
    );
  });

  it("says a PIN card is answered in the console", () => {
    expect(
      spokenCard({ title: "Delete memory", detail: "", proxyNote: "", pinRequired: true }),
    ).toBe("Incord needs your decision: Delete memory. It needs your PIN: answer it in the Incord console.");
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

  it("falls back to the reply's opening when the summary fails", async () => {
    const long = "First point here. ".repeat(30);
    const spoken = await spokenReply(long, async () => {
      throw new Error("offline");
    });
    expect(spoken.startsWith("First point here.")).toBe(true);
    expect(spoken.split(" ").length).toBeLessThanOrEqual(SPOKEN_WORD_LIMIT);
  });
});

describe("spokenApproval", () => {
  it("says exactly what is asked, path and all, and where to answer", () => {
    expect(spokenApproval("Claude", { title: "Run `rm -rf /tmp/build/out.log`" })).toBe(
      "Claude is asking to: Run rm -rf /tmp/build/out.log. Approve or deny it on screen.",
    );
  });

  it("says when the proxy passed the request back, and why", () => {
    expect(
      spokenApproval("Claude", { title: "Run `npm publish`" }, { why: "**Publishing** is outside its rules." }),
    ).toBe(
      "The proxy passed this one to you. Publishing is outside its rules. Claude is asking to: Run npm publish. Approve or deny it on screen.",
    );
  });

  it("names the file a write would change", () => {
    expect(
      spokenApproval("Codex", {
        title: "Write file",
        preview: { kind: "write", path: "src/config.ts" },
      }),
    ).toBe("Codex is asking to: Write file, on src/config.ts. Approve or deny it on screen.");
  });
});
