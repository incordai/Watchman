import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

/** The script Watchman Browser injects into every page (src-tauri/src/browser/design.js). */
const SCRIPT = readFileSync(
  new URL("../../../../src-tauri/src/browser/design.js", import.meta.url),
  "utf8",
);

type Picked = {
  url: string;
  title: string;
  element: {
    tag: string;
    selector: string;
    path: string;
    text: string;
    html: string;
    classes: string[];
    attributes: { name: string; value: string }[];
    styles: { name: string; value: string }[];
    react: { components: string[]; source: string | null } | null;
  };
};

type Hooks = {
  capture: (el: unknown) => Picked;
  normalize: (input: string) => string | null;
};

type Page = Hooks & {
  win: Window;
  doc: Window["document"];
  design: () => { take(): unknown } | undefined;
};

/**
 * Runs the script in a fresh page, the way the browser does before the page's
 * own scripts. Each test gets its own window: the script's hook can't be
 * removed once defined, so it never runs twice in one.
 */
function inject(url = "http://localhost:5173/"): Page {
  const win = new Window({ url });
  const hooks = {} as Hooks;
  const globals: Record<string, unknown> = {
    window: win,
    document: win.document,
    location: win.location,
    history: win.history,
    CSS: (win as unknown as { CSS?: unknown }).CSS,
    CSSStyleSheet: win.CSSStyleSheet,
    __WATCHMAN_DESIGN_TEST__: hooks,
  };
  new Function(...Object.keys(globals), SCRIPT)(...Object.values(globals));
  return {
    ...hooks,
    win,
    doc: win.document,
    design: () => (win as unknown as { __watchmanDesign?: { take(): unknown } }).__watchmanDesign,
  };
}

describe("the injected design script", () => {
  it("gives Rust a take() the page can't replace, and nothing to take yet", () => {
    const page = inject();
    const design = page.design()!;
    expect(design.take()).toBeNull();
    const target = page.win as unknown as Record<string, unknown>;
    expect(() => {
      Object.defineProperty(target, "__watchmanDesign", { value: { take: () => "forged" } });
    }).toThrow();
    expect(() => {
      "use strict";
      target.__watchmanDesign = { take: () => "forged" };
    }).toThrow();
    expect(() => {
      "use strict";
      (design as { take: () => unknown }).take = () => "forged";
    }).toThrow();
    expect(page.design()!.take()).toBeNull();
  });

  it("keeps its bar in a closed shadow root, and ignores clicks the user didn't make", () => {
    const page = inject();
    const host = page.doc.querySelector("watchman-browser-bar");
    expect(host).not.toBeNull();
    expect(host!.shadowRoot).toBeNull();
    host!.dispatchEvent(new page.win.MouseEvent("click", { bubbles: true }));
    expect(page.design()!.take()).toBeNull();
  });

  it("captures what the element is, how it looks and which component renders it", () => {
    const page = inject();
    page.doc.title = "Settings";
    page.doc.body.innerHTML = `
      <main class="page">
        <form>
          <button id="save" class="btn primary" type="submit" data-testid="save"
            onclick="steal()" data-auth-token="abc123">
            Save   changes<script>alert(1)</script>
          </button>
        </form>
      </main>`;
    const button = page.doc.getElementById("save")!;
    function SaveButton() {}
    Object.assign(button, {
      "__reactFiber$x1": {
        type: "button",
        return: {
          type: SaveButton,
          _debugSource: { fileName: "src/Save.tsx", lineNumber: 12, columnNumber: 5 },
          return: { type: { displayName: "SettingsForm" }, return: null },
        },
      },
    });

    const picked = page.capture(button);
    expect(picked.title).toBe("Settings");
    expect(picked.element.tag).toBe("button");
    expect(picked.element.selector).toBe("#save");
    expect(picked.element.path).toContain("main.page > form > button#save");
    expect(picked.element.text).toMatch(/^Save changes/);
    expect(picked.element.classes).toEqual(["btn", "primary"]);
    expect(picked.element.attributes).toEqual([
      { name: "id", value: "save" },
      { name: "type", value: "submit" },
      { name: "data-testid", value: "save" },
    ]);
    expect(picked.element.react).toEqual({
      components: ["SaveButton", "SettingsForm"],
      source: "src/Save.tsx:12:5",
    });
    // The page's handlers, secrets and scripts stay out of the prompt.
    expect(picked.element.html).toContain('id="save"');
    expect(picked.element.html).not.toMatch(/onclick|steal|abc123|auth-token|<script|alert/);
  });

  it("strips query strings and typed values, and builds a path when there is no id", () => {
    const page = inject("http://localhost:5173/account?session=s3cret#tab");
    page.doc.body.innerHTML = `
      <ul><li><a href="/reset?token=t0k3n">one</a></li><li><a href="/two">two</a></li></ul>
      <input type="password" value="hunter2" name="pw">`;
    const link = page.doc.querySelector("a")!;
    const picked = page.capture(link);
    expect(picked.url).toBe("http://localhost:5173/account");
    expect(picked.element.selector).toBe(
      "body > ul:nth-of-type(1) > li:nth-of-type(1) > a:nth-of-type(1)",
    );
    expect(picked.element.attributes).toContainEqual({
      name: "href",
      value: "http://localhost:5173/reset",
    });
    expect(picked.element.html).not.toContain("t0k3n");
    expect(page.capture(page.doc.querySelector("input")!).element.html).not.toContain("hunter2");
  });

  it("keeps its numbers finite when the page replaces Math.round", () => {
    const page = inject();
    page.doc.body.innerHTML = `<p id="p">hi</p>`;
    const round = Math.round;
    // What a page could do after the script has run: a NaN in the pick would
    // crash WebKit's serializer.
    Math.round = () => NaN;
    try {
      const picked = page.capture(page.doc.getElementById("p")!) as unknown as {
        viewport: Record<string, number>;
        element: { rect: Record<string, number> };
      };
      expect(Object.values(picked.element.rect).every(Number.isFinite)).toBe(true);
      expect(Object.values(picked.viewport).every(Number.isFinite)).toBe(true);
    } finally {
      Math.round = round;
    }
  });

  it("bounds a huge element", () => {
    const page = inject();
    page.doc.body.innerHTML = `<p id="big">${"x".repeat(20_000)}</p>`;
    const picked = page.capture(page.doc.getElementById("big")!);
    expect(picked.element.text.length).toBeLessThanOrEqual(401);
    expect(picked.element.html.length).toBeLessThanOrEqual(6001);
  });

  it("reads an address the way the backend does", () => {
    const { normalize } = inject();
    expect(normalize("localhost:5173")).toBe("http://localhost:5173");
    expect(normalize("devbox:8080/app")).toBe("http://devbox:8080/app");
    expect(normalize("192.168.1.5:3000")).toBe("http://192.168.1.5:3000");
    expect(normalize("example.com")).toBe("https://example.com");
    expect(normalize("example.com:8443")).toBe("https://example.com:8443");
    expect(normalize("https://a.dev/x")).toBe("https://a.dev/x");
    expect(normalize("javascript:alert(1)")).toBeNull();
    expect(normalize("file:///C:/x")).toBeNull();
    expect(normalize("  ")).toBeNull();
  });
});
