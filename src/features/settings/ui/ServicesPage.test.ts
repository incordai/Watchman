// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServiceChecks } from "../model/services";
import { curveLines } from "../model/servicesLines";
import type { InstallAction, SoftwareStatus } from "../model/software";
import { FOLDER_CARDS } from "./WatchmanFolder";
import { ServicesPage } from "./ServicesPage";

/*
 * THE SERVICES PAGE (the owner, 2026-11-21, third rebuild, after the README's system diagram): Watchman's folder big, every
 * service and program the same folder small, two groups, a curved connector to each with data flowing along the live ones, and
 * NO BOX behind anything.
 */

const checks: ServiceChecks = {
  engine: async () => true,
  webReader: async () => false,
  incode: async () => true,
};

const software = (fields: Partial<SoftwareStatus> & { id: string; name: string }): SoftwareStatus => ({
  purpose: "A program",
  installed: false,
  version: null,
  path: null,
  note: null,
  installCommand: null,
  installPage: "https://example.com/install",
  ...fields,
});

const SOFTWARE: SoftwareStatus[] = [
  software({ id: "claude", name: "Claude Code", installed: true, version: "2.1.330", path: "C:/bin/claude.exe" }),
  software({ id: "codex", name: "Codex", installCommand: "curl -fsSL https://chatgpt.com/codex/install.sh | sh" }),
  software({ id: "copilot", name: "GitHub Copilot", installCommand: "winget install GitHub.Copilot" }),
  software({ id: "git", name: "Git", installed: true, version: null, note: "It is installed but did not say its version." }),
  software({ id: "blender", name: "Blender", installPage: "https://docs.blender.org/manual/en/latest/getting_started/installing/windows.html" }),
];
const SERVICE_NAMES = ["Inmem", "Incode", "Inbrowse", "Inagent", "Insi", "Inveda", "Inlang", "Manthan"];

describe("ServicesPage", () => {
  let container: HTMLDivElement;
  let root: Root;
  const installs: InstallAction[] = [];

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    installs.length = 0;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  async function render(loadSoftware: () => Promise<SoftwareStatus[]> = async () => SOFTWARE) {
    await act(async () =>
      root.render(createElement(ServicesPage, { checks, loadSoftware, install: (action: InstallAction) => installs.push(action) })),
    );
    await act(async () => {
      await Promise.resolve();
    });
  }

  /** Elements named `name` under `root`, whatever case the DOM keeps an SVG tag's name in (`animateMotion`). */
  const tags = (root: ParentNode, name: string) =>
    [...root.querySelectorAll("*")].filter((element) => element.localName.toLowerCase() === name.toLowerCase());
  const folders = () => [...container.querySelectorAll<HTMLElement>("[data-folder]")];
  const smalls = () => folders().filter((folder) => folder.dataset.folderSize === "small");

  // Fails if Watchman is not the big folder on the left, with what it holds on its cards, ahead of the items.
  it("puts Watchman on the left as the big folder, with what it holds on the cards", async () => {
    await render();
    const hub = container.querySelector("[data-services-hub]")!;
    expect(hub.textContent).toContain("Watchman");
    const big = hub.querySelector<HTMLElement>("[data-watchman-folder]")!;
    expect(big.dataset.folderSize).toBe("large");
    const cards = [...hub.querySelectorAll<HTMLElement>("[data-folder-card]")].map((card) => card.dataset.folderCard);
    expect(cards).toEqual(FOLDER_CARDS.map((card) => card.name));
    expect(cards).toEqual(["Memory", "Browser", "Terminal"]);
    // The links layer first, then Watchman (the left side), then the groups (the right).
    const stage = hub.parentElement!;
    expect(stage.children[0]?.tagName.toLowerCase()).toBe("svg");
    expect(stage.children[1]).toBe(hub);
    expect(stage.children[2]?.querySelectorAll("[data-services-group]")).toHaveLength(2);
  });

  // Fails if any item is not the one black folder, or a second kind of box crept in: ONE component at TWO sizes.
  it("shows every service and program as the SAME folder as Watchman's, small", async () => {
    await render();
    expect(folders()).toHaveLength(1 + SERVICE_NAMES.length + SOFTWARE.length);
    expect(folders().filter((folder) => folder.dataset.folderSize === "large")).toHaveLength(1);
    expect(smalls()).toHaveLength(SERVICE_NAMES.length + SOFTWARE.length);
    // Every item IS a folder (its own attributes are on the folder), and every small folder is built the same: back, cards, flap, front.
    const shape = (folder: HTMLElement) => [...folder.children].map((child) => child.className).join("|");
    const first = shape(smalls()[0]!);
    for (const folder of smalls()) {
      expect(folder.matches("[data-service], [data-software]"), "an item that is not a folder").toBe(true);
      expect(shape(folder)).toBe(first);
      expect(folder.querySelector(".wm-back")).not.toBeNull();
      expect(folder.querySelector(".wm-flap")).not.toBeNull();
      expect(folder.querySelector(".wm-front")).not.toBeNull();
    }
    // The big one is the same folder too: the same back, flap and stage.
    const big = folders().find((folder) => folder.dataset.folderSize === "large")!;
    expect(big.querySelector(".wm-back, .wm-flap, .wm-stage")).not.toBeNull();
    expect(container.querySelectorAll(".wm-size-small")).toHaveLength(smalls().length);
    expect(container.querySelectorAll(".wm-size-large")).toHaveLength(1);
  });

  // Fails if an item is listed twice (the page used to list the services in two places).
  it("shows each item once, each with its own icon and name on its front", async () => {
    await render();
    const items = smalls();
    const names = items.map((folder) => folder.querySelector(".wm-front .truncate")?.textContent);
    expect(names).toEqual([...SERVICE_NAMES, ...SOFTWARE.map((s) => s.name)]);
    expect(new Set(names).size).toBe(names.length);
    expect(container.querySelectorAll("[data-service]")).toHaveLength(SERVICE_NAMES.length);
    expect(container.querySelectorAll("[data-software]")).toHaveLength(SOFTWARE.length);
    for (const folder of items) expect(folder.querySelectorAll(".wm-front svg"), `the icon of ${folder.textContent}`).toHaveLength(1);
    // Two groups, the services and the software, each holding only its own.
    const group = (name: string) => container.querySelector<HTMLElement>(`[data-services-group="${name}"]`)!;
    expect(group("services").querySelectorAll("[data-service]")).toHaveLength(SERVICE_NAMES.length);
    expect(group("services").querySelectorAll("[data-software]")).toHaveLength(0);
    expect(group("software").querySelectorAll("[data-software]")).toHaveLength(SOFTWARE.length);
    expect(group("software").querySelectorAll("[data-service]")).toHaveLength(0);
    expect(group("services").querySelector("h3")?.textContent).toBe("Incord services");
    expect(group("software").querySelector("h3")?.textContent).toBe("Software");
  });

  // Fails if any group, the diagram or the page has a panel, a card, a border or a backdrop behind it (the owner, 2026-11-21:
  // "no background box anywhere"), or the settings group card (rounded, bordered) is used for it.
  it("has no box behind anything: no panel, no card around a group, no backdrop", async () => {
    await render();
    const boxLike = /(^|\s)(border|border-\S+|bg-\S+|shadow\S*|rounded\S*|overflow-hidden|backdrop-\S+|ring-\S+)(\s|$)/;
    const page = container.querySelector<HTMLElement>("[data-services-page]")!;
    const plain = [page, container.querySelector<HTMLElement>("[data-services-stage]")!, container.querySelector("[data-services-hub]")!, ...container.querySelectorAll("[data-services-group]")];
    for (const element of plain) expect(element.className, `${element.tagName} ${element.getAttribute("data-services-group") ?? ""}`).not.toMatch(boxLike);
    // Their headings are plain text, and so are the lines.
    for (const heading of container.querySelectorAll("h2, h3")) expect(heading.className).not.toMatch(boxLike);
    expect(container.querySelector("[data-setting-id]"), "the settings group card").toBeNull();
    // The page's own wrapper is the page: nothing between it and the diagram but plain layout.
    let at: HTMLElement | null = container.querySelector("[data-services-stage]");
    while (at && at !== container) {
      expect(at.className).not.toMatch(boxLike);
      at = at.parentElement;
    }
  });

  // Fails if a connector is straight, shared, missing, or not a smooth bezier like the README's.
  it("joins every item to Watchman by its own CURVED connector, one each", async () => {
    await render();
    const items = smalls();
    const paths = [...container.querySelectorAll<SVGPathElement>("svg path[data-service-link]")];
    expect(paths).toHaveLength(items.length);
    expect(new Set(paths.map((path) => path.dataset.serviceLink)).size).toBe(paths.length);
    // Never a straight line, a polyline or a polygon.
    expect(container.querySelectorAll("svg line, svg polyline, svg polygon")).toHaveLength(0);
    for (const path of paths) {
      expect(path.getAttribute("d"), "a cubic bezier, not a line").toMatch(/^M[\d.,\s-]+ C[\d.,\s-]+$/);
    }
    // Each item has its own connector, named by the item.
    const named = new Set(paths.map((path) => path.dataset.serviceLink));
    for (const name of [...SERVICE_NAMES, ...SOFTWARE.map((s) => s.name)]) expect(named.has(name), `a connector for ${name}`).toBe(true);
  });

  // Fails if data flows along a connector of something that is not connected or installed, or a live one is still.
  it("flows data (dashes and packets, out and back) only along a connected service's or an installed program's connector", async () => {
    await render();
    const path = (name: string) => container.querySelector<SVGPathElement>(`svg path[data-service-link="${name}"]`)!;
    for (const name of ["Inmem", "Incode", "Claude Code", "Git"]) {
      expect(path(name).dataset.flowing, name).toBe("true");
      const dashes = tags(path(name), "animate").find((a) => a.getAttribute("attributeName") === "stroke-dashoffset");
      expect(dashes, `dashes on ${name}`).toBeDefined();
      expect(dashes?.getAttribute("to")).toBe("-20");
    }
    for (const name of ["Inbrowse", "Manthan", "Codex", "GitHub Copilot", "Blender"]) {
      expect(path(name).dataset.flowing, name).toBeUndefined();
      expect(tags(path(name), "animate"), `no dashes on ${name}`).toHaveLength(0);
      expect(path(name).getAttribute("stroke-dasharray")).toBe("3 5");
    }
    // Two packets for each live connector, each travelling its path, one out and one back; none for the others.
    const packets = [...container.querySelectorAll("svg circle[data-service-packet]")];
    expect(packets).toHaveLength(8);
    expect(packets.filter((p) => p.getAttribute("data-service-packet") === "out")).toHaveLength(4);
    expect(packets.filter((p) => p.getAttribute("data-service-packet") === "back")).toHaveLength(4);
    for (const packet of packets) {
      const target = tags(packet, "mpath")[0]?.getAttribute("href")?.slice(1);
      const home = [...container.querySelectorAll("svg path[data-flowing]")].find((p) => p.id === target);
      expect(home, "a packet rides a live connector").toBeDefined();
      expect(tags(packet, "animateMotion")).toHaveLength(1);
    }
    // The ring that turns where the connectors leave Watchman.
    const ring = container.querySelector("[data-services-hub-ring]")!;
    expect(tags(ring, "animateTransform")[0]?.getAttribute("type")).toBe("rotate");
  });

  // Fails if a person who asked for less motion still gets moving dashes, packets or a turning ring.
  it("holds still for someone who asked for less motion, the connectors and their state still drawn", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    await render();
    for (const name of ["animate", "animateMotion", "animateTransform", "mpath"]) expect(tags(container, name), name).toHaveLength(0);
    expect(container.querySelectorAll("circle[data-service-packet]")).toHaveLength(0);
    expect(container.querySelectorAll("svg path[data-service-link]")).toHaveLength(smalls().length);
    expect(container.querySelectorAll("svg path[data-flowing]")).toHaveLength(4);
  });

  // Fails if an answer that is not a list (a stubbed `invoke` in the settings window's own test, no program to ask) is mapped
  // again: the page said TypeError at `software.map`. It says the programs could not be checked, and the services still show.
  it("renders with no software data: a non-list answer is no data, never a crash", async () => {
    await render((async () => undefined) as unknown as () => Promise<SoftwareStatus[]>);
    expect(container.textContent).toContain("Watchman could not check what is installed on this computer.");
    expect(container.querySelectorAll("[data-software]")).toHaveLength(0);
    expect(container.querySelectorAll("[data-service]")).toHaveLength(8);
  });

  it("says on each service's folder whether it is connected", async () => {
    await render();
    const by = (name: string) => container.querySelector<HTMLElement>(`[data-service="${name}"]`)!;
    expect(by("Inmem").dataset.connected).toBe("true");
    expect(by("Inmem").querySelector("[data-folder-state]")?.textContent).toBe("Connected");
    expect(by("Inbrowse").dataset.connected).toBe("false");
    expect(by("Inbrowse").querySelector("[data-folder-state]")?.textContent).toBe("Not connected");
    expect(container.textContent).toContain("2 of 8 Incord services connected");
  });

  it("says on each program's folder whether it is installed and its version, and in full in its tooltip", async () => {
    await render();
    const folder = (id: string) => container.querySelector<HTMLElement>(`[data-software="${id}"]`)!;
    const state = (id: string) => folder(id).querySelector<HTMLElement>("[data-folder-state]")!;
    expect(folder("claude").dataset.installed).toBe("true");
    expect(state("claude").textContent).toBe("v2.1.330");
    expect(state("claude").title).toContain("Installed · version 2.1.330");
    expect(state("codex").textContent).toBe("Not installed");
    expect(state("git").textContent).toBe("Installed");
    expect(state("git").title).toContain("did not say its version");
    // An installed program has no Install button; a missing one has it on its own folder.
    expect(folder("claude").querySelector("[data-software-install]")).toBeNull();
    expect(folder("git").querySelector("[data-software-install]")).toBeNull();
    expect(folder("codex").querySelector("[data-software-install]")).not.toBeNull();
    expect(container.textContent).toContain("2 of 5 programs installed");
  });

  it("opens a terminal that runs the official command when a missing program is installed, and the page when it gives no command", async () => {
    await render();
    const press = (id: string) => act(async () => container.querySelector<HTMLButtonElement>(`[data-software-install="${id}"]`)!.click());
    expect(container.querySelector('[data-software="codex"] [data-software-command]')?.getAttribute("data-software-command")).toContain(
      "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
    );

    await press("copilot");
    expect(installs.at(-1)).toEqual({
      kind: "terminal",
      agent: { id: "install-copilot", label: "Install GitHub Copilot" },
      command: "winget install GitHub.Copilot",
    });
    await press("codex");
    expect(installs.at(-1)).toMatchObject({ kind: "terminal", agent: { id: "install-codex" } });

    // Blender on this system has no command: its button opens the download page, and says so.
    expect(container.querySelector('[data-software-install="blender"]')?.textContent).toBe("Open download page");
    expect(container.querySelector('[data-software="blender"] [data-software-command]')).toBeNull();
    await press("blender");
    expect(installs.at(-1)).toEqual({
      kind: "page",
      url: "https://docs.blender.org/manual/en/latest/getting_started/installing/windows.html",
    });
  });

  it("says plainly when it cannot check what is installed, and still lists the services", async () => {
    await render(async () => {
      throw new Error("no app");
    });
    expect(container.textContent).toContain("Watchman could not check what is installed on this computer.");
    expect(container.querySelectorAll("[data-service]")).toHaveLength(8);
    expect(container.querySelectorAll("[data-software]")).toHaveLength(0);
  });
});

describe("curveLines", () => {
  const hub = { x: 100, y: 300, height: 150 };
  const boxes = [0, 1, 2, 3].map((i) => ({ id: `item-${i}`, left: 400, top: i * 100, height: 80 }));
  const numbers = (d: string) => d.match(/-?\d+(?:\.\d+)?/g)!.map(Number);

  // Fails if a connector is not one cubic bezier from Watchman's edge to the middle of its folder's left edge.
  it("draws one cubic bezier per folder, from Watchman's right edge to the middle of the folder's left edge", () => {
    const curves = curveLines(hub, boxes);
    expect(curves.map((curve) => curve.id)).toEqual(boxes.map((box) => box.id));
    for (const [i, curve] of curves.entries()) {
      const [x1, y1, c1x, c1y, c2x, c2y, x2, y2] = numbers(curve.d);
      expect([x1, x2, y2]).toEqual([100, 400, boxes[i]!.top + 40]);
      // Level at both ends: the control points sit horizontally out from the ends, so it leaves and enters flat and bends between.
      expect([c1y, c2y]).toEqual([y1, y2]);
      expect(c1x).toBeGreaterThan(x1!);
      expect(c2x).toBeLessThan(x2!);
      expect(curve.d).toMatch(/^M[\d.,-]+ C[\d.,\s-]+$/);
    }
  });

  // Fails if the connectors all leave from one point, or from outside the middle of Watchman.
  it("leaves Watchman at a different height for each, in the middle half of the folder", () => {
    const starts = curveLines(hub, boxes).map((curve) => curve.y1);
    expect(new Set(starts).size).toBe(boxes.length);
    expect(Math.min(...starts)).toBeGreaterThanOrEqual(hub.y - hub.height / 4);
    expect(Math.max(...starts)).toBeLessThanOrEqual(hub.y + hub.height / 4);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
    // One folder leaves from the middle.
    expect(curveLines(hub, [boxes[0]!])[0]!.y1).toBe(hub.y);
  });

  it("still bends when the folder is close", () => {
    const [curve] = curveLines(hub, [{ id: "near", left: 110, top: 0, height: 80 }]);
    const [x1, , c1x, , c2x, , x2] = numbers(curve!.d);
    expect(c1x! - x1!).toBeGreaterThanOrEqual(36);
    expect(x2! - c2x!).toBeGreaterThanOrEqual(36);
  });
});
