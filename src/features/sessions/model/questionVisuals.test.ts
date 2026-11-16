import { describe, expect, it } from "vitest";
import {
  hasVisual,
  hexColours,
  paletteSeed,
  previewPath,
  safeBackground,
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
});
