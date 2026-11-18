// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PhoneRailMenus } from "./PhoneRailMenus";
import { AGENT_BASES, addAgent, addCompany, loadSpaces, saveSpaces } from "../../features/spaces/model/spaces";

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

const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes(text));

describe("the phone drawer's three menus", () => {
  // The owner, 2026-10-28: the agents were in Company ▾ and Agent ▾ listed the
  // coding sessions at work, which now have the footer's Workers.
  it("lists your agents under Agent and only companies under Company", () => {
    const withAgent = addAgent(loadSpaces(), { name: "Hindi news editor", base: AGENT_BASES[0]!.id })!;
    const withCompany = addCompany(withAgent[0], "Trendkia Media")!;
    saveSpaces(withCompany[0]);
    const onOpenSpace = vi.fn();
    act(() =>
      root.render(createElement(PhoneRailMenus, { project: createElement("span", null, "incord-code"), onOpenSpace })),
    );
    // One line: the project, Agent, Company.
    expect(container.textContent).toContain("incord-code");

    act(() => button("Agent")!.click());
    const agents = document.querySelector('[aria-label="Agents"]')!.textContent ?? "";
    expect(agents).toContain("Hindi news editor");
    expect(agents).not.toContain("Trendkia Media");
    act(() => button("Hindi news editor")!.click());
    expect(onOpenSpace).toHaveBeenCalledWith({ kind: "agent", agentId: withAgent[1].id });

    act(() => button("Company")!.click());
    const companies = document.querySelector('[aria-label="Companies"]')!.textContent ?? "";
    expect(companies).toContain("Trendkia Media");
    expect(companies).not.toContain("Hindi news editor");
  });

  it("has no Agent or Company menu where they are not offered", () => {
    act(() => root.render(createElement(PhoneRailMenus, { project: createElement("span", null, "incord-code") })));
    expect(button("Agent")).toBeUndefined();
    expect(button("Company")).toBeUndefined();
    expect(container.textContent).toContain("incord-code");
  });
});
