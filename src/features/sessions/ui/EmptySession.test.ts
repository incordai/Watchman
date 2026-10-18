// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EmptySession } from "./EmptySession";

describe("empty session background", () => {
  it("renders the arcade when no chat background is selected", () => {
    const markup = renderToStaticMarkup(
      createElement(EmptySession, { cwd: "/work/demo" }),
    );

    expect(markup).toContain("<canvas");
  });

  it("does not render the arcade over a selected chat background", () => {
    const markup = renderToStaticMarkup(
      createElement(EmptySession, {
        cwd: "/work/demo",
        hasChatBackground: true,
      }),
    );

    expect(markup).not.toContain("<canvas");
  });
});

describe("empty session layout", () => {
  function render(): HTMLElement {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      createElement(EmptySession, {
        cwd: "/work/demo",
        hasChatBackground: true,
        composer: createElement("textarea", { "aria-label": "Message" }),
      }),
    );
    return host.firstElementChild as HTMLElement;
  }

  it("drops the title and the bottom spacer once the pane is narrower than the composer", () => {
    const root = render();
    // The pane is the container the narrow-pane rules measure.
    expect(root.className.split(/\s+/)).toContain("@container");
    const column = root.lastElementChild as HTMLElement;
    const [topSpacer, title, composer, bottomSpacer] = [
      ...column.children,
    ] as HTMLElement[];
    expect(topSpacer.getAttribute("aria-hidden")).toBe("true");
    expect(title.querySelector("h1")?.textContent).toContain(
      "What should we work on",
    );
    expect(title.className.split(/\s+/)).toContain("@max-4xl:hidden");
    expect(composer.querySelector('[aria-label="Message"]')).not.toBeNull();
    expect(composer.className.split(/\s+/)).toContain("shrink-0");
    // Without the bottom spacer the input sits where it will dock.
    expect(bottomSpacer.getAttribute("aria-hidden")).toBe("true");
    expect(bottomSpacer.className.split(/\s+/)).toContain("@max-4xl:hidden");
    // Centred by the two spacers, not by justify-center, so the bottom one
    // can give way.
    expect(column.className.split(/\s+/)).not.toContain("justify-center");
  });
});
