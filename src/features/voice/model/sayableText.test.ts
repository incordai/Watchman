import { describe, expect, it } from "vitest";
import { sayableText } from "./speakable";

/*
 * What a voice is given to say (the owner, 2026-11-04: the computer's voice read
 * notifications out with "dash" and "slash" and whole commands).
 */
describe("what a voice is given to say", () => {
  it("leaves plain words alone", () => {
    expect(sayableText("Claude is asking to write a file.")).toBe("Claude is asking to write a file.");
  });

  it("keeps numbers and file names whole", () => {
    expect(sayableText("Version 3.5 of app.ts is ready.")).toBe("Version 3.5 of app.ts is ready.");
  });

  it("turns a dash between words into a pause", () => {
    expect(sayableText("The build — it passed")).toBe("The build, it passed");
    expect(sayableText("The build - it passed")).toBe("The build, it passed");
    expect(sayableText("The build – it passed")).toBe("The build, it passed");
  });

  it("drops a command's flags", () => {
    // A lone `--` reads as a dash between words: a pause, not a word.
    expect(sayableText("Run npm run build -- --expect foo")).toBe("Run npm run build, foo");
    expect(sayableText("Run rm -rf out")).toBe("Run rm out");
    expect(sayableText("Run tool --mode=fast now")).toBe("Run tool now");
  });

  it("keeps only a path's file name", () => {
    expect(sayableText("Write D:\\Projects\\site\\.claude\\temp\\nav.mjs")).toBe("Write nav.mjs");
    expect(sayableText("Edit src/features/voice/speech.ts now")).toBe("Edit speech.ts now");
  });

  it("splits joined words", () => {
    expect(sayableText("claude-code on snake_case either/or")).toBe("claude code on snake case either or");
  });

  it("removes marks nobody says", () => {
    expect(sayableText('Write: {"file": `x` | <y> = [z]}')).toBe("Write: file: x y z");
  });

  it("leaves nothing to say from marks alone", () => {
    expect(sayableText("--- | ***")).toBe("");
  });

  it("keeps a negative number", () => {
    expect(sayableText("It moved by -5 points")).toBe("It moved by -5 points");
  });
});
