import { describe, expect, it } from "vitest";
import { hasInteractivePart, replyProse, replySegments, replySpeech } from "./replySegments";

describe("interactive reply segments", () => {
  it("splits text and a UI program apart, in order", () => {
    const reply = 'Here is the plan.\n```openui-lang\nroot = Reply([s])\ns = Steps(["a"])\n```\nAnything else?';
    expect(replySegments(reply)).toEqual([
      { kind: "text", text: "Here is the plan." },
      { kind: "ui", program: 'root = Reply([s])\ns = Steps(["a"])', open: false },
      { kind: "text", text: "Anything else?" },
    ]);
  });

  it("marks a program still streaming in as open", () => {
    expect(replySegments("Look:\n```openui-lang\nroot = Reply([")).toEqual([
      { kind: "text", text: "Look:" },
      { kind: "ui", program: "root = Reply([", open: true },
    ]);
  });

  it("keeps a UI fence quoted inside another code block as text", () => {
    const quoted = "Write it like this:\n````markdown\n```openui-lang\nroot = Reply([])\n```\n````";
    expect(hasInteractivePart(quoted)).toBe(false);
    // After the quoting block closes, a real UI fence counts again.
    const after = `${quoted}\nAnd here it is:\n\`\`\`openui-lang\nroot = Reply([])\n\`\`\``;
    expect(replySegments(after).map((s) => s.kind)).toEqual(["text", "ui"]);
  });

  it("reads aloud only the prose, never a program", () => {
    const reply = 'Here is the plan.\n```openui-lang\nroot = Reply([s])\ns = Steps(["a"])\n```\nAnything else?';
    expect(replyProse(reply)).toBe("Here is the plan.\n\nAnything else?");
  });

  it("speaks a reply written wholly as pieces: its answer, not its buttons", () => {
    // A real reply, as the chat stored it: no prose outside the program.
    const reply = [
      "```openui-lang",
      "root = Reply([answer, pick])",
      'answer = Text("An **SSD** (Solid State Drive) is a storage device with no moving parts.")',
      'pick = Choices(["SSD vs HDD - what\'s the difference?", "Something else"])',
      "```",
    ].join("\n");
    expect(replyProse(reply)).toBe("");
    expect(replySpeech(reply)).toBe("An **SSD** (Solid State Drive) is a storage device with no moving parts.");
  });

  it("speaks prose and pieces in the order written, with a callout's title and words", () => {
    const reply = [
      "Here is what I found.",
      "```openui-lang",
      "root = Reply([note, tip])",
      'note = Text("It says \\"hello\\" first.")',
      'tip = Callout("tip", "Before you start", "Back up the file.")',
      "```",
      "Anything else?",
    ].join("\n");
    expect(replySpeech(reply)).toBe(
      'Here is what I found.\n\nIt says "hello" first.\n\nBefore you start. Back up the file.\n\nAnything else?',
    );
  });

  it("leaves a plain Markdown reply, code blocks and all, as one text piece", () => {
    const reply = "Run:\n```bash\nnpm test\n```\nDone.";
    expect(replySegments(reply)).toEqual([{ kind: "text", text: reply }]);
    expect(hasInteractivePart(reply)).toBe(false);
  });
});
