// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

/*
 * A label leads to its field, and a read gives each control its role and box (`design.js`
 * locate, nameOf, readPage). Live 2026-11-12: `browser.type {"find":"Your name"}` on
 * `<label for="name">Your name</label><input id="name" placeholder="type here">` answered
 * "That element takes no text." because the label was found, not the field.
 */

const SCRIPT = readFileSync(new URL("../../../../src-tauri/src/browser/design.js", import.meta.url), "utf8");

type By = { text?: string; role?: string; name?: string } | null;
type Design = {
  read(): string;
  click(ref: number | null, selector: string | null, by?: By): string;
  type(ref: number | null, selector: string | null, text: string, by?: By): string;
  pointer(step: { type: string; ref?: number; selector?: string; by?: By; x?: number; y?: number }): string;
  chrome(shown: boolean): string;
};

function page(html: string, pointAt?: (x: number, y: number) => Element | null) {
  const win = new Window({ url: "http://localhost:5173/form" });
  // The script keeps the document's own `elementFromPoint` from the start; happy-dom lays nothing out.
  if (pointAt) (win.document as unknown as { elementFromPoint: unknown }).elementFromPoint = pointAt;
  const globals: Record<string, unknown> = {
    window: win,
    document: win.document,
    location: win.location,
    history: win.history,
    CSS: (win as unknown as { CSS?: unknown }).CSS,
    CSSStyleSheet: win.CSSStyleSheet,
    __WATCHMAN_DESIGN_TEST__: {},
  };
  new Function(...Object.keys(globals), SCRIPT)(...Object.values(globals));
  win.document.body.innerHTML = html;
  const proto = (win as unknown as { HTMLElement: { prototype: { getBoundingClientRect: unknown } } }).HTMLElement.prototype;
  proto.getBoundingClientRect = function (this: { id: string }) {
    const top = this.id === "name" ? 30 : 0;
    return { left: 12, top, width: 200, height: 24, right: 212, bottom: top + 24 };
  };
  return { doc: win.document, design: (win as unknown as { __watchmanDesign: Design }).__watchmanDesign };
}

const FORM = '<label for="name">Your name</label><input id="name" placeholder="type here">';
const valueOf = (doc: Window["document"], id: string) => (doc.getElementById(id) as unknown as { value: string }).value;

describe("a label leads to its control", () => {
  it("types into the field a label's text names, not the label", () => {
    const { doc, design } = page(FORM);
    expect(design.type(null, null, "Ada", { text: "Your name" })).toBe("ok");
    expect(valueOf(doc, "name")).toBe("Ada");
  });

  it("follows a label that wraps its field", () => {
    const { doc, design } = page('<label>Email <input id="email"></label>');
    expect(design.type(null, null, "a@b.c", { text: "Email" })).toBe("ok");
    expect(valueOf(doc, "email")).toBe("a@b.c");
  });

  it("clicking a checkbox's label clicks the checkbox", () => {
    const { doc, design } = page('<input id="agree" type="checkbox"><label for="agree">I agree</label>');
    let clicked = "";
    doc.getElementById("agree")!.addEventListener("click", () => (clicked = "agree"));
    expect(design.click(null, null, { text: "I agree" })).toBe("ok");
    expect(clicked).toBe("agree");
  });

  it("keeps the label when it is for nothing that takes input", () => {
    const { doc, design } = page('<label for="x">Notes</label><div id="x">plain</div>');
    let clicked = "";
    doc.querySelector("label")!.addEventListener("click", () => (clicked = "label"));
    expect(design.click(null, null, { text: "Notes" })).toBe("ok");
    expect(clicked).toBe("label");
  });
});

describe("what browser.read says of a control", () => {
  it("names an input by its label, not its placeholder, and gives its role and box", () => {
    const { design } = page(FORM + "<button id=\"save\">Save</button>");
    const read = JSON.parse(design.read()) as {
      elements: { ref: number; tag: string; name: string; role?: string; rect?: { x: number; y: number; width: number; height: number } }[];
    };
    const field = read.elements.find((e) => e.tag === "input")!;
    expect(field.name).toBe("Your name");
    expect(field.role).toBe("textbox");
    expect(field.rect).toEqual({ x: 12, y: 30, width: 200, height: 24 });
    const button = read.elements.find((e) => e.tag === "button")!;
    expect(button.role).toBe("button");
    expect(button.rect).toBeDefined();
  });

  it("falls back to the placeholder when there is no label", () => {
    const { design } = page('<input id="q" placeholder="Search here">');
    const read = JSON.parse(design.read()) as { elements: { name: string }[] };
    expect(read.elements[0].name).toBe("Search here");
  });
});

/*
 * The agent's pointer (`design.js` pointer, run by `agent.rs` run_pointer): an agent that had to play a
 * pool game dispatched synthetic pointer events through browser.eval, since nothing here pressed,
 * moved or released a pointer. And Watchman's own bar, which sat in the corner of every picture.
 */
describe("the agent's pointer", () => {
  const BOARD = '<canvas id="board"></canvas><div id="pocket"></div>';

  /** Every pointer and mouse event the elements saw, in order, as "id:type@x,y/buttons". */
  function watched(doc: Window["document"]) {
    const seen: string[] = [];
    for (const id of ["board", "pocket"]) {
      for (const type of ["pointerdown", "mousedown", "pointermove", "mousemove", "pointerup", "mouseup", "click"]) {
        doc.getElementById(id)!.addEventListener(type, (event) => {
          const e = event as unknown as { clientX: number; clientY: number; buttons: number };
          seen.push(`${id}:${type}@${e.clientX},${e.clientY}/${e.buttons}`);
        });
      }
    }
    return seen;
  }
  const said = (answer: string) => JSON.parse(answer) as { ok?: boolean; x?: number; y?: number; target?: string; error?: string; ambiguous?: unknown };

  it("says where an element is, its middle, and that it is", () => {
    const { design } = page(BOARD);
    expect(said(design.pointer({ type: "where", selector: "#board" }))).toEqual({ ok: true, x: 112, y: 12, target: "canvas#board" });
  });

  it("presses, moves and releases as a mouse does: pointer and mouse events, buttons down in between, then a click", () => {
    const { doc, design } = page(BOARD, (x) => doc.getElementById(x < 100 ? "board" : "pocket"));
    const seen = watched(doc);
    expect(said(design.pointer({ type: "down", selector: "#board" })).ok).toBe(true);
    design.pointer({ type: "move", x: 50, y: 60 });
    design.pointer({ type: "up", x: 50, y: 60 });
    expect(seen).toEqual([
      "board:pointerdown@112,12/1",
      "board:mousedown@112,12/1",
      "board:pointermove@50,60/1",
      "board:mousemove@50,60/1",
      "board:pointerup@50,60/0",
      "board:mouseup@50,60/0",
      "board:click@50,60/0",
    ]);
  });

  it("releases on another element without a click, and a move with no press has no button down", () => {
    const { doc, design } = page(BOARD, (x) => doc.getElementById(x < 100 ? "board" : "pocket"));
    const seen = watched(doc);
    design.pointer({ type: "move", x: 20, y: 20 });
    design.pointer({ type: "down", x: 20, y: 20 });
    design.pointer({ type: "move", x: 150, y: 20 });
    design.pointer({ type: "up", x: 150, y: 20 });
    expect(seen).toEqual([
      "board:pointermove@20,20/0",
      "board:mousemove@20,20/0",
      "board:pointerdown@20,20/1",
      "board:mousedown@20,20/1",
      "pocket:pointermove@150,20/1",
      "pocket:mousemove@150,20/1",
      "pocket:pointerup@150,20/0",
      "pocket:mouseup@150,20/0",
    ]);
  });

  it("says why when there is no element, a point is outside the view, or several fit", () => {
    const { design } = page(BOARD + "<b>Same</b><i>Same</i>", () => null);
    expect(said(design.pointer({ type: "down", selector: "#nothing" })).error).toMatch(/No such element/);
    expect(said(design.pointer({ type: "down", x: 5, y: 5 })).error).toMatch(/outside the page's view/);
    expect(said(design.pointer({ type: "down", by: { text: "Same" } })).ambiguous).toHaveProperty("candidates");
    expect(said(design.pointer({ type: "flick", selector: "#board" })).error).toMatch(/Not a pointer step/);
  });
});

describe("Watchman's own bar and a picture", () => {
  it("is hidden for a picture and shown again", () => {
    const { doc, design } = page("<p>page</p>");
    const bar = doc.querySelector("watchman-browser-bar") as unknown as { style: { display: string } } | null;
    expect(bar).not.toBeNull();
    expect(design.chrome(false)).toBe("ok");
    expect(bar!.style.display).toBe("none");
    expect(design.chrome(true)).toBe("ok");
    expect(bar!.style.display).toBe("");
  });
});
