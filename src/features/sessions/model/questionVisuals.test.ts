// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  colourOfName,
  hasVisual,
  hexColours,
  optionLook,
  paletteSeed,
  previewPath,
  safeBackground,
  splitOptionText,
  splitVisualLines,
  visualFromFields,
} from "./questionVisuals";
import { questionsFromUnknown } from "./userQuestion";

describe("what an agent may show as an option", () => {
  it("takes hex colours only, in lower case, at most a dozen", () => {
    expect(hexColours("#0B1020 #1d4ed8, #93c5fd; #fff")).toEqual(["#0b1020", "#1d4ed8", "#93c5fd", "#fff"]);
    expect(hexColours(["#123456", "red", "rgb(0,0,0)", "#12345", "url(x)", "#12345678"])).toEqual(["#123456", "#12345678"]);
    expect(hexColours(Array.from({ length: 20 }, (_, i) => `#0000${(i % 10).toString()}0`))).toHaveLength(12);
    expect(hexColours(undefined)).toEqual([]);
  });

  it("takes an absolute path to a picture, nothing else", () => {
    expect(previewPath("/Users/me/p/.watchman/previews/header-2.png")).toBe("/Users/me/p/.watchman/previews/header-2.png");
    expect(previewPath("C:\\work\\previews\\hero.JPG")).toBe("C:\\work\\previews\\hero.JPG");
    expect(previewPath("previews/header.png")).toBeUndefined();
    expect(previewPath("https://example.com/a.png")).toBeUndefined();
    expect(previewPath("/Users/me/notes.txt")).toBeUndefined();
    expect(previewPath("/Users/me/../../etc/x.png")).toBeUndefined();
  });

  it("takes a background of gradients and colours, and refuses anything that fetches or breaks out", () => {
    expect(safeBackground("radial-gradient(circle at 30% 30%, #fde68a, #f59e0b)")).toBe(
      "radial-gradient(circle at 30% 30%, #fde68a, #f59e0b)",
    );
    expect(safeBackground("background: linear-gradient(135deg, rgb(1 2 3 / 0.5) 0%, #fff 100%);")).toBe(
      "linear-gradient(135deg, rgb(1 2 3 / 0.5) 0%, #fff 100%)",
    );
    expect(safeBackground("repeating-conic-gradient(#000 0 25%, #fff 0 50%)")).toBeDefined();
    expect(safeBackground("#f59e0b")).toBe("#f59e0b");
    expect(safeBackground("url(https://evil.example/x.png)")).toBeUndefined();
    expect(safeBackground("linear-gradient(red, url(x))")).toBeUndefined();
    expect(safeBackground("linear-gradient(red, blue); position: fixed")).toBeUndefined();
    expect(safeBackground("linear-gradient(red, blue) } body { display:none")).toBeUndefined();
    expect(safeBackground("linear-gradient(red, blue) /* x */")).toBeUndefined();
    expect(safeBackground("expression(alert(1))")).toBeUndefined();
    expect(safeBackground("red")).toBeUndefined();
    expect(safeBackground(`linear-gradient(${"red,".repeat(200)} blue)`)).toBeUndefined();
    expect(safeBackground(undefined)).toBeUndefined();
  });

  it("reads the visual from an option object's own fields, `dark` or `darkSwatches`", () => {
    expect(
      visualFromFields({ swatches: ["#111111", "#eeeeee", "nope"], dark: ["#eeeeee"], tag: "Palette", preview: "/a/b.webp" }),
    ).toEqual({ tag: "Palette", swatches: ["#111111", "#eeeeee"], darkSwatches: ["#eeeeee"], preview: "/a/b.webp" });
    expect(visualFromFields({ label: "plain" })).toEqual({});
  });

  it("reads the visual from the last lines of a description, and leaves the words of the description", () => {
    const said = splitVisualLines(
      "A calm blue set for dashboards.\nswatches: #0b1020 #1d4ed8 #93c5fd #f8fafc\nDark: #f8fafc #93c5fd\ncss: radial-gradient(circle, #fff, #000)\npreview: /p/x.png\nTag: Palette\nNot a directive: keep.",
    );
    expect(said.description).toBe("A calm blue set for dashboards.\nNot a directive: keep.");
    expect(said.visual).toEqual({
      tag: "Palette",
      swatches: ["#0b1020", "#1d4ed8", "#93c5fd", "#f8fafc"],
      darkSwatches: ["#f8fafc", "#93c5fd"],
      preview: "/p/x.png",
      css: "radial-gradient(circle, #fff, #000)",
    });
    expect(splitVisualLines("Just words.")).toEqual({ description: "Just words.", visual: {} });
  });

  // The owner, 2026-11-15: the swatches the owner sees are the colours written into DESIGN.md, so an
  // option may name the engine's colour set (a brand colour or a mood) instead of listing colours.
  it("takes a palette seed, a hex colour or a mood's name, from a line or a field, and nothing else", () => {
    expect(paletteSeed("#1D4ED8")).toBe("#1d4ed8");
    expect(paletteSeed(" Calm ")).toBe("calm");
    for (const bad of ["", "calm blue", "#12345", "../x", "a", "x".repeat(20), 7]) expect(paletteSeed(bad), String(bad)).toBeUndefined();
    expect(splitVisualLines("Quiet blues.\npalette: calm").visual).toEqual({ palette: "calm" });
    expect(visualFromFields({ palette: "#1d4ed8" })).toEqual({ palette: "#1d4ed8" });
    expect(hasVisual({ palette: "calm" })).toBe(true);
  });

  // The owner, 2026-11-18: the page backgrounds all shown in a scroll, from one option's last line.
  it("takes a gallery of the engine's backgrounds, and no other gallery", () => {
    expect(splitVisualLines("The page behind every screen.\ngallery: backgrounds")).toEqual({
      description: "The page behind every screen.",
      visual: { gallery: "backgrounds" },
    });
    expect(visualFromFields({ gallery: " Backgrounds " })).toEqual({ gallery: "backgrounds" });
    expect(visualFromFields({ gallery: "fonts" })).toEqual({});
    // A gallery is drawn by its own strip, not as a tile, and never gets a colour guessed from its label.
    expect(hasVisual({ gallery: "backgrounds" })).toBe(false);
  });

  it("calls an option drawn when it has swatches, a preview or a safe background, not for a tag alone", () => {
    expect(hasVisual({ swatches: ["#fff"] })).toBe(true);
    expect(hasVisual({ darkSwatches: ["#000"] })).toBe(true);
    expect(hasVisual({ preview: "/a.png" })).toBe(true);
    expect(hasVisual({ css: "linear-gradient(red, blue)" })).toBe(true);
    expect(hasVisual({ css: "url(x)" })).toBe(false);
    expect(hasVisual({ tag: "Header" })).toBe(false);
  });
});

describe("the visual options of a question tool's call", () => {
  it("comes through a description's lines, as Claude Code's AskUserQuestion sends options", () => {
    const [question] = questionsFromUnknown({
      questions: [
        {
          question: "Which palette?",
          header: "Colours",
          multiSelect: false,
          options: [
            { label: "Ocean", description: "Calm.\nswatches: #0b1020 #1d4ed8\ndark: #f8fafc\ntag: Cool" },
            { label: "Sand", description: "Warm.\ncss: linear-gradient(90deg, #fde68a, #f59e0b)" },
            { label: "Plain", description: "No picture." },
          ],
        },
      ],
    });
    expect(question!.options).toEqual([
      { id: "Ocean", label: "Ocean", description: "Calm.", tag: "Cool", swatches: ["#0b1020", "#1d4ed8"], darkSwatches: ["#f8fafc"] },
      { id: "Sand", label: "Sand", description: "Warm.", css: "linear-gradient(90deg, #fde68a, #f59e0b)" },
      { id: "Plain", label: "Plain", description: "No picture." },
    ]);
  });

  it("comes through an option object's own fields too, and an unsafe background is dropped on the way in", () => {
    const [question] = questionsFromUnknown({
      questions: [
        {
          question: "Header?",
          options: [{ label: "Centred", preview: "/p/header-1.png", tag: "Header", css: "url(https://evil.example/a.png)" }],
        },
      ],
    });
    expect(question!.options[0]).toEqual({ id: "Centred", label: "Centred", preview: "/p/header-1.png", tag: "Header" });
  });

  // Codex's request_user_input_async sends options as plain strings (the owner, 2026-11-17: colour
  // and look choices are shown, never words). Fails if a string option cannot carry its picture.
  it("comes through a string option's own lines: the first is the name, the rest its picture and words", () => {
    const [question] = questionsFromUnknown({
      questions: [
        {
          question: "Which look?",
          options: [
            "Sunset\nswatches: #ff7e5f #feb47b\ndark: #2b1a12\ntag: Warm\nA warm evening glow.",
            "Aurora\ncss: linear-gradient(135deg, #00c9ff, #92fe9d)",
            "Plain words only",
          ],
        },
      ],
    });
    expect(question!.options).toEqual([
      {
        id: "Sunset",
        label: "Sunset",
        description: "A warm evening glow.",
        tag: "Warm",
        swatches: ["#ff7e5f", "#feb47b"],
        darkSwatches: ["#2b1a12"],
      },
      { id: "Aurora", label: "Aurora", css: "linear-gradient(135deg, #00c9ff, #92fe9d)" },
      { id: "Plain words only", label: "Plain words only" },
    ]);
  });

  // Fails if an option named for a colour is shown as a word.
  it("draws an option whose name is a colour as a swatch of that colour, string or object", () => {
    const [question] = questionsFromUnknown({
      questions: [
        {
          question: "Accent colour?",
          options: ["Green", "Navy", { label: "Coral", description: "Warm and bright." }, "#1D4ED8", "Classic green felt"],
        },
      ],
    });
    expect(question!.options.map((option) => [option.label, option.swatches])).toEqual([
      ["Green", ["#008000"]],
      ["Navy", ["#000080"]],
      ["Coral", ["#ff7f50"]],
      ["#1D4ED8", ["#1d4ed8"]],
      ["Classic green felt", undefined],
    ]);
  });

  // Fails if the name's colour overrides the picture the agent gave.
  it("keeps the agent's own picture over the colour its name says", () => {
    expect(optionLook("Red", "swatches: #111111 #222222").visual).toEqual({ swatches: ["#111111", "#222222"] });
    expect(optionLook("Red", "", { css: "linear-gradient(red, blue)" }).visual).toEqual({ css: "linear-gradient(red, blue)" });
    expect(optionLook("Red", "Bold.").visual).toEqual({ swatches: ["#ff0000"] });
  });
});

/*
 * ONE RULE FOR AN OPTION GIVEN AS ONE STRING. The engine (Inmem 238b5fa) splits an agent's option
 * string into {label, description} for its owner cards (DecisionCard, `ownerConsole.ts`): the first
 * line is the label, then the visual lines; a " | " before a visual line starts one, any other
 * " | " stays in the label. Codex's async options are strings Watchman splits itself
 * (`userQuestion.ts`). The engine's cases are copied here, with what the engine sends for them.
 */
describe("an option given as one string", () => {
  const engineCases: { text: string; engine: { label: string; description: string } }[] = [
    { text: "Green felt\npalette: #186b43", engine: { label: "Green felt", description: "palette: #186b43" } },
    { text: "Blue | palette: calm", engine: { label: "Blue", description: "palette: calm" } },
    { text: "A | B", engine: { label: "A | B", description: "" } },
  ];

  // Fails if Watchman's split of a string differs from the engine's, so the same option would
  // look one way on a Codex card and another on an engine card.
  it.each(engineCases)("reads $text as the engine does", ({ text, engine }) => {
    const [question] = questionsFromUnknown({ questions: [{ question: "Pick?", options: [text] }] });
    const [mine] = question!.options;
    const theirs = optionLook(engine.label, engine.description);
    expect(mine!.label).toBe(engine.label);
    const { id: _id, label: _label, description: mineWords, ...mineVisual } = mine!;
    expect(mineVisual).toEqual(theirs.visual);
    expect(mineWords ?? "").toBe(theirs.description);
  });

  it("splits the label from its visual lines, by newline or ' | ' before one", () => {
    expect(splitOptionText("Blue | palette: calm | tag: Cool")).toEqual({ label: "Blue", rest: "palette: calm\ntag: Cool" });
    expect(splitOptionText("Green felt\npalette: #186b43\nSoft.")).toEqual({ label: "Green felt", rest: "palette: #186b43\nSoft." });
    expect(splitOptionText("A | B")).toEqual({ label: "A | B", rest: "" });
    expect(splitOptionText("Rock | Paper | css: linear-gradient(red, blue)")).toEqual({
      label: "Rock | Paper",
      rest: "css: linear-gradient(red, blue)",
    });
  });
});

describe("a colour by its name", () => {
  it("knows the CSS colour names, in any case and spacing, and hex colours", () => {
    expect(colourOfName("Green")).toBe("#008000");
    expect(colourOfName("navy")).toBe("#000080");
    expect(colourOfName("CORAL")).toBe("#ff7f50");
    expect(colourOfName("Light Blue")).toBe("#add8e6");
    expect(colourOfName("dark-slate-gray")).toBe("#2f4f4f");
    expect(colourOfName("Rebecca Purple")).toBe("#663399");
    expect(colourOfName(" #FFF ")).toBe("#fff");
  });

  // Fails if anything but a known name or a hex colour is taken: the map is fixed, nothing is evaluated.
  it("takes nothing else", () => {
    for (const text of ["Ocean", "Green felt", "transparent", "currentColor", "red; background: url(x)", "rgb(1,2,3)", "", "#12"])
      expect(colourOfName(text), text).toBeUndefined();
  });
});
