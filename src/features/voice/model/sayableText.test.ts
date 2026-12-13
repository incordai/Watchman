// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { pathsAsWords, sayableText, sentences, speakableText } from "./speakable";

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

/*
 * Finding 17, every example in its tables, with the owner's decisions on each
 * (2026-11-04): flags go wherever they end, and ordinary meaning stays.
 */
describe("a flag before punctuation or a closing mark", () => {
  it.each([
    ["git push --force.", "git push."],
    ["--force,", ""],
    ["`rm -rf`", "rm"],
    ["Run git push --force, then stop.", "Run git push, then stop."],
    ["Claude is asking to: Run tool --mode=fast.", "Claude is asking to: Run tool."],
    ["(use --force)", "use"],
    ["Run it with --mode=a.b,c now", "Run it with now"],
  ])("%j says %j", (input, said) => {
    expect(sayableText(input)).toBe(said);
  });
});

describe("numbers and marks that mean something", () => {
  it.each([
    ["3-5 minutes", "3 to 5 minutes"],
    ["3–5 minutes", "3 to 5 minutes"],
    ["Wait 3-5.", "Wait 3 to 5."],
    ["1.5-2.5 GB", "1.5 to 2.5 GB"],
    ["10 - 5", "10 minus 5"],
    ["pages 10 - 20", "pages 10 to 20"],
    ["24/7", "24/7"],
    ["1/2", "1/2"],
    ["2026-11-04", "2026-11-04"],
    ["11/04/2026", "11/04/2026"],
    ["x > 5", "x > 5"],
    ["a = b", "a = b"],
    ["a >= b", "a >= b"],
    ["C#", "C#"],
    ["Written in C#.", "Written in C#."],
    ["is .5", "is .5"],
    ["the .env file", "the .env file"],
    ["3.5/4.5", "3.5/4.5"],
    ["Node.js/Express.js", "Node.js Express.js"],
  ])("%j says %j", (input, said) => {
    expect(sayableText(input)).toBe(said);
  });

  it.each([
    ["3.5", "3.5"],
    ["3:30", "3:30"],
    ["v1.2.3", "v1.2.3"],
    ["-5", "-5"],
    ["well-known", "well known"],
    ["यह काम हो गया है", "यह काम हो गया है"],
    ["काम-काज", "काम-काज"],
  ])("%j stays %j", (input, said) => {
    expect(sayableText(input)).toBe(said);
  });

  it("still handles a list's dash at a line's start", () => {
    expect(sayableText("- item")).toBe("item");
  });
});

describe("what is shortened as a path", () => {
  it("leaves a raw address unmangled, as a reply has it", () => {
    expect(sayableText("See https://example.com/foo/bar.html.")).toBe("See a link.");
    expect(sayableText("https://example.com/foo/bar")).toBe("a link");
    expect(sayableText("Open www.example.com/a/b now")).toBe("Open a link now");
  });

  it.each([
    ["Edit src/features/voice/speech.ts now", "Edit speech.ts now"],
    ["Open ./src/app.ts", "Open app.ts"],
    ["Open ../app.test.ts", "Open app.test.ts"],
    ["Open ~/notes/todo.md", "Open todo.md"],
    ["Edit src/.env now", "Edit .env now"],
  ])("shortens a real path: %j", (input, said) => {
    expect(sayableText(input)).toBe(said);
  });

  it("in a reply, keeps both parts too", () => {
    expect(speakableText("Use 3.5/4.5 with Node.js/Express.js.")).toBe("Use 3.5/4.5 with Node.js/Express.js.");
    expect(speakableText("See src/app/App.tsx.")).toBe("See App.tsx.");
  });
});

describe("sentences", () => {
  it("ends one at Hindi's danda", () => {
    expect(sentences("काम हो गया। अब जाँच करें। ठीक है?")).toEqual(["काम हो गया।", "अब जाँच करें।", "ठीक है?"]);
  });
});

/*
 * Finding 18: an approval must say what will change (the owner, 2026-11-04), and
 * the complaint was symbols read out, not paths.
 */
describe("a path in an approval", () => {
  it.each([
    ["Run rm -rf /etc/app.conf.", "Run rm etc app.conf."],
    ["Edit /etc/hosts", "Edit etc hosts"],
    ["Write C:\\repo\\src\\main.rs", "Write C drive repo src main.rs"],
    ["Write file, on src/config.ts.", "Write file, on src config.ts."],
    ["Open ~/notes/todo.md", "Open notes todo.md"],
    ["Open ./src/app.ts", "Open src app.ts"],
  ])("%j is said whole, as words: %j", (input, said) => {
    expect(sayableText(pathsAsWords(input))).toBe(said);
  });

  it("leaves what is not a path", () => {
    for (const text of ["either/or", "3.5/4.5", "Node.js/Express.js", "24/7"]) {
      expect(pathsAsWords(text)).toBe(text);
    }
  });

  it("has no slash left for a voice to read", () => {
    expect(pathsAsWords("/usr/local/bin/tool")).not.toMatch(/[\\/]/);
  });
});

// The owner, 2026-11-19: the Topic line is for memory, never for the voice to read.
describe("a reply's Topic line", () => {
  it("is never said, whichever way it is written and wherever the piece starts", () => {
    for (const line of ["Topic: voice cpu", "**Topic:** voice cpu", "> Topic: voice cpu"]) {
      const said = speakableText(`${line}\n\nThe voice is faster now.`);
      expect(said, line).not.toMatch(/topic/i);
      expect(said).toContain("The voice is faster now.");
      expect(sayableText(`${line}\nIt works.`), line).not.toMatch(/topic/i);
    }
    expect(speakableText("The topic of the talk was voice.")).toMatch(/topic/);
  });
});

describe("decimals, billions, commas, and privacy tags in speech", () => {
  it("expands financial billions/millions/thousands cleanly while keeping decimals intact", () => {
    expect(sayableText("Revenue hit $1.5 billion, up from $2.3M.")).toBe(
      "Revenue hit 1.5 billion dollars, up from 2.3 million dollars.",
    );
    expect(sayableText("Market cap reached $1.5B and 500K users joined.")).toBe(
      "Market cap reached 1.5 billion dollars and 500 thousand users joined.",
    );
    expect(sayableText("Growth was 1.5B with 1.5 million active.")).toBe("Growth was 1.5 billion with 1.5 million active.");
    expect(sayableText("Price is $1.5 per unit, or $5.21 total.")).toBe("Price is 1.5 dollars per unit, or $5.21 total.");
  });

  it("never speaks unresolved privacy placeholder tags aloud", () => {
    expect(sayableText("Hello {{OWNER_NAME}}, your email {{OWNER_EMAIL}} is ready.")).toBe(
      "Hello, your email is ready.",
    );
  });

  it("does not split sentences on commas, decimals, or common abbreviations", () => {
    expect(sentences("Dr. Smith said U.S. GDP grew 1.5 billion, and markets rallied. Next update soon.")).toEqual([
      "Dr. Smith said U.S. GDP grew 1.5 billion, and markets rallied.",
      "Next update soon.",
    ]);
  });

  it("strips or humanizes long task ULIDs, UUIDs, queue tickets, hex hashes, numeric IDs, and shell code in speech", () => {
    expect(
      sayableText(
        "Task 2 (01M93NM3SY4XFS2ZDS9T11WSD1) finished and taskId 01M93NM3SYB8T4KF8J7VJCY7PN is waiting in ticket queued-1796494617-512.",
      ),
    ).toBe("Task 2 finished and agent task is waiting in the agent queue.");

    expect(
      sayableText(
        "Session 6e672e35-b91e-4596-bccd-0b1c41ffc66f in mc-orch-01m93nm3syb8 cleared card b9352f51dbf8 on run 1796494617.",
      ),
    ).toBe("agent session in the worker workspace cleared card on orchestration run.");

    const spoken = speakableText(
      "Worker task 2 (01M93NM3SY4XFS2ZDS9T11WSD1) ran `cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace` and passed.",
    );
    expect(spoken).not.toContain("01M93NM3");
    expect(spoken).not.toContain("clippy");
    expect(spoken).toContain("Worker task 2");
    expect(spoken).toContain("passed.");
  });

  it("spells uppercase country & currency acronyms clearly without touching the English word 'us'", () => {
    expect(sayableText("The US dollar strengthened while U.S. GDP beat forecasts.")).toBe(
      "The U S dollar strengthened while U S GDP beat forecasts.",
    );
    expect(sayableText("Bitcoin is at 47,920 USD and Wipro is at ₹197.74 in INR.")).toBe(
      "Bitcoin is at 47,920 U S dollars and Wipro is at 197.74 rupees in Indian rupee.",
    );
    expect(sayableText("Markets in the UK, EU, and UAE opened higher.")).toBe(
      "Markets in the U K, E U, and U A E opened higher.",
    );
    expect(sayableText("Please tell us what works best for us.")).toBe(
      "Please tell us what works best for us.",
    );
    expect(sayableText("ABOUT US")).toBe("ABOUT US");
  });
});
