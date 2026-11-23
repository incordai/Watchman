// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The WebGL scene is replaced: happy-dom draws no WebGL, and what the page decides is what it hands the scene.
const helix = vi.hoisted(() => ({
  createHelixView: vi.fn((_canvas: HTMLCanvasElement, _options: { filled: boolean[]; still: boolean }) => ({
    setActive: vi.fn(),
    setTheme: vi.fn(),
    dispose: vi.fn(),
  })),
}));
vi.mock("./helixView", () => helix);

import { resetProfileForTests } from "../../profile/model/userProfile";
import { resetSpacesCache } from "../../spaces/model/spaces";
import { DNA_PRO_MESSAGE, USER_DNA_TEMPLATE } from "../model/dna";
import { DnaPage } from "./DnaPage";

/** Every User DNA field, in the helix's order. */
const USER_FIELDS = USER_DNA_TEMPLATE.flatMap((group) => group.fields.map((field) => field.id));

/*
 * SETTINGS › DNA, step 1 (the owner, 2026-11-23, .incord/plans/dna-page.md): two tabs, the helix and the field list beside it,
 * read-only and filled only from the profile and the chosen agent; behind one Pro switch.
 */

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** The engine's saved profile (user_profile_api.rs `answer`): a name, a place and interests; no country, birthday or job. */
const PROFILE = {
  profile: { name: "Ravi", place: "Pune", interests: ["chess", "music"], updated_at_ms: Date.UTC(2026, 10, 23) },
  line: "Ravi · lives in Pune · interested in chess, music",
  saved: true,
};

const AGENTS = [
  { id: "agent-1", name: "Inbox", base: "email", instructions: "Answer within a day.", createdAt: 1, baseAt: 5, instructionsAt: 6 },
  { id: "agent-2", name: "Reviewer", base: "github", instructions: "Review every pull request the same morning.", createdAt: 2 },
];

describe("DnaPage", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("fetch", vi.fn(async () => json(PROFILE)));
    helix.createHelixView.mockClear();
    resetProfileForTests();
    localStorage.setItem("watchman.spaces.v1", JSON.stringify({ agents: AGENTS, companies: [] }));
    resetSpacesCache();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    localStorage.clear();
    resetSpacesCache();
    vi.unstubAllGlobals();
  });

  async function render(props: { unlocked?: boolean } = {}) {
    await act(async () => root.render(createElement(DnaPage, { header: createElement("h1", null, "DNA"), ...props })));
    // The profile's read and the helix's module load.
    for (let i = 0; i < 3; i++) await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
  }

  const tabs = () => [...container.querySelectorAll<HTMLElement>("[role=tab]")];
  const field = (id: string) => container.querySelector<HTMLElement>(`[data-dna-field="${id}"]`)!;
  const known = () => [...container.querySelectorAll<HTMLElement>("[data-dna-field][data-known=true]")].map((li) => li.dataset.dnaField);
  async function open(tab: "user" | "agent") {
    await act(async () => container.querySelector<HTMLElement>(`[data-dna-tab="${tab}"]`)!.click());
    for (let i = 0; i < 2; i++) await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
  }

  it("renders both tabs, User DNA first and chosen, each with a helix and its field list", async () => {
    await render();
    expect(tabs().map((tab) => tab.textContent)).toEqual(["User DNA", "Agent DNA"]);
    expect(tabs()[0]!.getAttribute("aria-selected")).toBe("true");
    expect(container.querySelector("[data-dna-helix]")).not.toBeNull();
    expect(container.querySelectorAll("[data-dna-field]")).toHaveLength(USER_FIELDS.length);
    await open("agent");
    expect(tabs()[1]!.getAttribute("aria-selected")).toBe("true");
    expect(container.querySelector("[data-dna-panel=agent] [data-dna-helix]")).not.toBeNull();
    expect(container.querySelectorAll("[data-dna-field]")).toHaveLength(6);
    // The agent's playbook is one plain list, with no group headers.
    expect(container.querySelector("[data-dna-group]")).toBeNull();
  });

  // Fails if a field the profile does not hold is shown as known, or a known one is left out.
  it("fills exactly the profile's known fields on the User tab and says 'not known yet' for the rest", async () => {
    await render();
    expect(known()).toEqual(["name", "place", "interests"]);
    expect(field("name").querySelector("[data-dna-value]")!.textContent).toBe("Ravi");
    expect(field("interests").querySelector("[data-dna-value]")!.textContent).toBe("chess, music");
    expect(field("place").querySelector("[data-dna-source]")!.textContent).toMatch(/Your profile/);
    expect(field("place").querySelector("[data-dna-source]")!.textContent).toMatch(/2026/);
    for (const id of USER_FIELDS.filter((item) => !["name", "place", "interests"].includes(item))) {
      expect(field(id).querySelector("[data-dna-value]")!.textContent, id).toBe("not known yet");
      expect(field(id).querySelector("[data-dna-source]"), id).toBeNull();
    }
    // The helix has one base pair per field and lights the same fields the list calls known.
    const { filled } = helix.createHelixView.mock.calls.at(-1)![1];
    expect(filled).toHaveLength(USER_FIELDS.length);
    expect(USER_FIELDS.filter((_, index) => filled[index])).toEqual(["name", "place", "interests"]);
  });

  it("lists the User DNA by group, each with its own count, and folds a group away and back", async () => {
    await render();
    const groups = () => [...container.querySelectorAll<HTMLElement>("[data-dna-group]")];
    expect(groups().map((group) => group.dataset.dnaGroup)).toEqual(USER_DNA_TEMPLATE.map((group) => group.id));
    const count = (id: string) => container.querySelector(`[data-dna-group="${id}"] [data-dna-group-count]`)!.textContent;
    expect(count("profile")).toBe("3 of 6");
    expect(count("people")).toBe("0 of 2");
    const toggle = () => container.querySelector<HTMLButtonElement>('[data-dna-group="food"] [data-dna-group-toggle]')!;
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    await act(async () => toggle().click());
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector('[data-dna-group="food"] [data-dna-field]')).toBeNull();
    // Folding a group hides its rows only: the helix keeps every base pair.
    expect(helix.createHelixView.mock.calls.at(-1)![1].filled).toHaveLength(USER_FIELDS.length);
    await act(async () => toggle().click());
    expect(container.querySelectorAll('[data-dna-group="food"] [data-dna-field]')).toHaveLength(3);
  });

  it("shows the picked agent's base and instructions on the Agent tab, and follows the picker", async () => {
    await render();
    await open("agent");
    expect(known()).toEqual(["base", "instructions"]);
    expect(field("base").querySelector("[data-dna-value]")!.textContent).toBe("Email");
    expect(field("instructions").querySelector("[data-dna-value]")!.textContent).toBe("Answer within a day.");
    expect(field("strengths").querySelector("[data-dna-value]")!.textContent).toBe("not known yet");

    const picker = container.querySelector<HTMLSelectElement>("[data-dna-agent-picker]")!;
    expect([...picker.options].map((option) => option.textContent)).toEqual(["Inbox", "Reviewer"]);
    await act(async () => {
      picker.value = "agent-2";
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(field("base").querySelector("[data-dna-value]")!.textContent).toBe("GitHub");
    expect(field("instructions").querySelector("[data-dna-value]")!.textContent).toBe("Review every pull request the same morning.");
    // An agent saved before the times were kept: its date is said to be unknown, never made up.
    expect(field("base").querySelector("[data-dna-source]")!.textContent).toMatch(/date not recorded/);
  });

  it("shows hover or focus: the chosen field's label and value under the helix", async () => {
    await render();
    await act(async () => field("place").focus());
    expect(container.querySelector("[data-dna-caption]")!.textContent).toBe("Where they live · Pune");
    await act(async () => field("skills").focus());
    expect(container.querySelector("[data-dna-caption]")!.textContent).toBe("Skills · not known yet");
  });

  // Fails if anything but the Pro message shows behind the gate.
  it("shows only the Pro message when DNA is locked", async () => {
    await render({ unlocked: false });
    expect(container.textContent).toBe(DNA_PRO_MESSAGE);
    expect(container.querySelector("[role=tab], [data-dna-helix], [data-dna-field], h1")).toBeNull();
    expect(helix.createHelixView).not.toHaveBeenCalled();
  });

  it("gives a still helix under reduced motion, and a turning one otherwise", async () => {
    await render();
    expect(container.querySelector<HTMLElement>("[data-dna-helix]")!.dataset.dnaMotion).toBe("spinning");
    expect(helix.createHelixView.mock.calls.at(-1)![1].still).toBe(false);

    act(() => root.unmount());
    root = createRoot(container);
    helix.createHelixView.mockClear();
    const reduce = vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string) =>
        ({
          matches: query.includes("prefers-reduced-motion"),
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList,
    );
    try {
      await render();
      expect(container.querySelector<HTMLElement>("[data-dna-helix]")!.dataset.dnaMotion).toBe("still");
      expect(helix.createHelixView).toHaveBeenCalledTimes(1);
      expect(helix.createHelixView.mock.calls[0]![1].still).toBe(true);
    } finally {
      reduce.mockRestore();
    }
  });
});
