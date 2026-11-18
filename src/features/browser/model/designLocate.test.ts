// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

/*
 * What an agent can point at (`design.js` locate): a number, a selector, visible
 * text, or a role and name, with the candidates answered instead of a guess; the
 * region a picture of one element is cut to; the console kept since load; and
 * the stamp a hot update moves. Used by `agent.rs` and `snapshot.rs`.
 */

const SCRIPT = readFileSync(new URL("../../../../src-tauri/src/browser/design.js", import.meta.url), "utf8");

type Design = {
  read(): string;
  click(ref: number | null, selector: string | null, by?: { text?: string; role?: string; name?: string } | null): string;
  type(ref: number | null, selector: string | null, text: string, by?: { text?: string; role?: string; name?: string } | null): string;
  inspect(ref: number | null, selector: string | null, by?: { text?: string; role?: string; name?: string } | null): string | null;
  region(
    ref: number | null,
    selector: string | null,
    by: { text?: string; role?: string; name?: string } | null,
    rect: { x: number; y: number; width: number; height: number } | null,
    keep?: boolean,
  ): string;
  consoleLog(): string;
  changes(): string;
  present(selector: string | null, text: string | null): string;
};

type Boxes = Record<string, { left: number; top: number; width: number; height: number }>;

/** The window's scroll and size, which a test sets (happy-dom lays nothing out). */
function setWindow(win: Window, values: Record<string, number>) {
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(win, name, { value, configurable: true, writable: true });
  }
}

/** A page whose elements have boxes: happy-dom lays nothing out, so `boxes` says where each id is. */
function page(html: string, boxes: Boxes = {}) {
  const win = new Window({ url: "http://localhost:5173/app?token=abc" });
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
    const box = boxes[this.id] ?? { left: 0, top: 0, width: 80, height: 20 };
    return { ...box, right: box.left + box.width, bottom: box.top + box.height };
  };
  return { win, doc: win.document, design: (win as unknown as { __watchmanDesign: Design }).__watchmanDesign };
}

describe("pointing at an element by its text", () => {
  it("finds the exact text first and clicks it", () => {
    const { doc, design } = page('<button id="a">Save</button><button id="b">Save as draft</button>');
    let clicked = "";
    for (const id of ["a", "b"]) doc.getElementById(id)!.addEventListener("click", () => (clicked = id));
    expect(design.click(null, null, { text: "Save" })).toBe("ok");
    expect(clicked).toBe("a");
  });

  it("falls back to text that contains it, in any case", () => {
    const { doc, design } = page('<button id="b">Save as draft</button><p>Nothing</p>');
    let clicked = "";
    doc.getElementById("b")!.addEventListener("click", () => (clicked = "b"));
    expect(design.click(null, null, { text: "SAVE AS" })).toBe("ok");
    expect(clicked).toBe("b");
  });

  it("takes the control around a text, not the span inside it", () => {
    const { doc, design } = page('<button id="go"><span id="label">Go now</span></button>');
    let clicked = "";
    doc.getElementById("go")!.addEventListener("click", () => (clicked = "go"));
    expect(design.click(null, null, { text: "Go now" })).toBe("ok");
    expect(clicked).toBe("go");
  });

  it("answers the candidates, never a guess, when several fit, and each can then be named by its ref", () => {
    const { doc, design } = page('<button id="a">Delete</button><button id="b">Delete</button>');
    let clicked = "";
    for (const id of ["a", "b"]) doc.getElementById(id)!.addEventListener("click", () => (clicked = id));
    const answer = design.click(null, null, { text: "Delete" });
    expect(clicked).toBe("");
    expect(answer.startsWith("ambiguous:")).toBe(true);
    const found = JSON.parse(answer.slice("ambiguous:".length)) as {
      count: number;
      candidates: { ref: number; tag: string; text: string; rect: { width: number } }[];
    };
    expect(found.count).toBe(2);
    expect(found.candidates.map((c) => [c.tag, c.text])).toEqual([
      ["button", "Delete"],
      ["button", "Delete"],
    ]);
    expect(found.candidates[0].rect.width).toBe(80);
    expect(design.click(found.candidates[1].ref, null)).toBe("ok");
    expect(clicked).toBe("b");
  });

  it("does not match what is not shown", () => {
    const { design } = page('<button id="hidden">Secret action</button>', {
      hidden: { left: 0, top: 0, width: 0, height: 0 },
    });
    expect(design.click(null, null, { text: "Secret action" })).toMatch(/No such element/);
  });

  it("types into a field found by its role and name", () => {
    const { doc, design } = page('<label for="q">Search</label><input id="q" type="text"><button id="s">Search</button>');
    expect(design.type(null, null, "hello", { role: "textbox", name: "Search" })).toBe("ok");
    expect((doc.getElementById("q") as unknown as { value: string }).value).toBe("hello");
  });

  it("finds a control by role and name, and lists several that fit", () => {
    const one = page('<button id="a" aria-label="Close dialog">x</button><a href="/x" id="l">Close</a>');
    let clicked = "";
    one.doc.getElementById("a")!.addEventListener("click", () => (clicked = "a"));
    expect(one.design.click(null, null, { role: "button", name: "close dialog" })).toBe("ok");
    expect(clicked).toBe("a");
    const many = page('<button id="a">Close</button><button id="b">Close</button>');
    expect(many.design.click(null, null, { role: "button", name: "Close" })).toMatch(/^ambiguous:/);
  });

  it("gives a pick for the element named by text, or the candidates, or nothing", () => {
    const { design } = page('<button id="save" class="primary">Save</button><p>Other</p>');
    const picked = JSON.parse(design.inspect(null, null, { text: "Save" })!) as { element: { tag: string; selector: string } };
    expect(picked.element.tag).toBe("button");
    expect(picked.element.selector).toBe("#save");
    expect(design.inspect(null, null, { text: "Nonexistent" })).toBeNull();
    const two = page("<b>Same</b><i>Same</i>");
    expect(JSON.parse(two.design.inspect(null, null, { text: "Same" })!)).toHaveProperty("ambiguous.candidates");
  });

  it("still takes a ref or a selector first", () => {
    const { doc, design } = page('<button id="go">Go</button>');
    let clicks = 0;
    doc.getElementById("go")!.addEventListener("click", () => (clicks += 1));
    design.read();
    expect(design.click(1, null, { text: "Nothing like it" })).toBe("ok");
    expect(design.click(null, "#go", { text: "Nothing like it" })).toBe("ok");
    expect(clicks).toBe(2);
    expect(design.click(null, null, null)).toMatch(/No such element/);
  });
});

describe("the region of a picture of one element", () => {
  it("is the element's box in the viewport and in the page, with the sizes it is cut to", () => {
    const { win, design } = page('<div id="card">Card</div>', { card: { left: 40, top: 300, width: 200, height: 120 } });
    setWindow(win, { scrollX: 0, scrollY: 100, innerWidth: 390, innerHeight: 844 });
    const got = JSON.parse(design.region(null, "#card", null, null)) as {
      view: { x: number; y: number; width: number; height: number };
      page: { x: number; y: number; width: number; height: number };
      viewport: { width: number; height: number };
    };
    expect(got.view).toEqual({ x: 40, y: 300, width: 200, height: 120 });
    expect(got.page).toEqual({ x: 40, y: 400, width: 200, height: 120 });
    expect(got.viewport).toEqual({ width: 390, height: 844 });
  });

  it("scrolls the element into view, unless the owner's page must stay where it is", () => {
    const { doc, design } = page('<div id="card">Card</div>');
    let scrolls = 0;
    (doc.getElementById("card") as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {
      scrolls += 1;
    };
    design.region(null, "#card", null, null);
    expect(scrolls).toBe(1);
    design.region(null, "#card", null, null, true);
    expect(scrolls).toBe(1);
  });

  it("says when nothing is there, and lists candidates for an ambiguous text", () => {
    const { design } = page("<b>Same</b><i>Same</i>");
    expect(JSON.parse(design.region(null, "#missing", null, null))).toHaveProperty("error");
    expect(JSON.parse(design.region(null, null, { text: "Same" }, null))).toHaveProperty("ambiguous.count", 2);
  });

  it("takes a rectangle of the page as it is given, and refuses one with no size", () => {
    const { win, design } = page("<p>x</p>");
    setWindow(win, { scrollX: 0, scrollY: 0, innerWidth: 390, innerHeight: 844 });
    const got = JSON.parse(design.region(null, null, null, { x: 10, y: 20, width: 100, height: 50 })) as {
      page: { width: number; height: number };
    };
    expect(got.page.width).toBe(100);
    expect(JSON.parse(design.region(null, null, null, { x: 0, y: 0, width: 0, height: 5 }))).toHaveProperty("error");
  });
});

describe("the console since the page loaded", () => {
  it("keeps errors and warnings, and a page's own calls still go through", () => {
    const { win, design } = page("<p>x</p>");
    win.console.error("Failed to fetch", { url: "/api" });
    win.console.warn("careful");
    win.console.log("not kept");
    const log = JSON.parse(design.consoleLog()) as { entries: { level: string; text: string }[]; dropped: number };
    expect(log.entries.map((e) => e.level)).toEqual(["error", "warn"]);
    expect(log.entries[0].text).toContain("Failed to fetch");
    expect(log.entries[0].text).toContain('"url":"/api"');
  });

  it("keeps uncaught errors and failed loads, and hides what looks like a credential's value", () => {
    const { win, design } = page("<p>x</p>");
    win.dispatchEvent(new win.ErrorEvent("error", { message: "boom is not defined", filename: "http://localhost:5173/src/a.js?t=1", lineno: 7 }));
    win.console.error("auth failed: token=abc123secret and password: hunter2");
    const log = JSON.parse(design.consoleLog()) as { entries: { level: string; text: string }[] };
    expect(log.entries[0]).toEqual({ level: "exception", text: "boom is not defined (http://localhost:5173/src/a.js:7)" });
    expect(log.entries[1].text).toContain("token=[hidden]");
    expect(log.entries[1].text).toContain("password: [hidden]");
    expect(log.entries[1].text).not.toContain("hunter2");
  });

  it("is bounded: only the last messages are kept, and it says how many were dropped", () => {
    const { win, design } = page("<p>x</p>");
    for (let n = 0; n < 60; n += 1) win.console.error(`error ${n}`);
    const log = JSON.parse(design.consoleLog()) as { entries: { text: string }[]; dropped: number };
    expect(log.entries).toHaveLength(50);
    expect(log.dropped).toBe(10);
    expect(log.entries[0].text).toBe("error 10");
  });
});

describe("noticing that the page changed", () => {
  it("moves once after a burst of changes goes quiet, for a hot update that does not reload", async () => {
    const { doc, design } = page("<p id='p'>one</p>");
    expect(design.changes()).toBe("0");
    const p = doc.getElementById("p")!;
    p.textContent = "two";
    p.className = "changed";
    p.textContent = "three";
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(design.changes()).toBe("1");
  });
});

describe("waiting for something to appear", () => {
  it("is yes for a shown selector or text on the page, and no otherwise", () => {
    const { design } = page('<p id="ready">All set</p>', { ready: { left: 0, top: 0, width: 50, height: 10 } });
    expect(design.present("#ready", null)).toBe("yes");
    expect(design.present(null, "all set")).toBe("yes");
    expect(design.present("#nope", null)).toBe("no");
    expect(design.present(null, "missing words")).toBe("no");
    expect(design.present("::bad(", null)).toBe("no");
  });
});
