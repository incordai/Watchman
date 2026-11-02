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
  it("shows the greeting in the empty area and never holds an input", () => {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      createElement(EmptySession, { cwd: "/work/demo", hasChatBackground: true }),
    );
    expect(
      host.querySelector("[data-empty-session-greeting]")?.textContent,
    ).toContain("What should we work on");
    // The composer is docked by SessionPane, not placed here.
    expect(host.querySelector("textarea")).toBeNull();
  });
});
