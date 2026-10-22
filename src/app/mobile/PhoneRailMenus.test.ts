// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PhoneRailMenus } from "./PhoneRailMenus";
import type { LiveAgent } from "../../features/sessions/model/liveAgents";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const agent = (id: string, title: string, done = false): LiveAgent => ({
  id,
  cwd: "D:/Projects/incord-code",
  title,
  harness: "claude",
  activity: "Editing rules.rs",
  needsApproval: false,
  done,
});

const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes(text));

describe("the phone drawer's three menus", () => {
  it("lists the agents at work under Agent and opens the one picked", () => {
    const onSelectAgent = vi.fn();
    act(() =>
      root.render(
        createElement(PhoneRailMenus, {
          project: createElement("span", null, "incord-code"),
          agents: [agent("s1", "Fix the quote check"), agent("s2", "Old run", true)],
          onSelectAgent,
          onOpenSpace: vi.fn(),
        }),
      ),
    );
    // One line: the project, Agent with how many are working, Company.
    expect(container.textContent).toContain("incord-code");
    expect(button("Agent")?.textContent).toContain("1");
    expect(button("Company")).toBeDefined();

    act(() => button("Agent")!.click());
    expect(document.body.textContent).toContain("Fix the quote check");
    expect(document.body.textContent).toContain("Editing rules.rs");

    act(() => button("Fix the quote check")!.click());
    expect(onSelectAgent).toHaveBeenCalledWith("s1");
    expect(document.body.textContent).not.toContain("Editing rules.rs");
  });

  it("says so when no agent is at work, and has no Company menu where companies are not offered", () => {
    act(() => root.render(createElement(PhoneRailMenus, { project: null, agents: [] })));
    expect(button("Company")).toBeUndefined();
    act(() => button("Agent")!.click());
    expect(document.body.textContent).toContain("No agents at work right now.");
  });
});
