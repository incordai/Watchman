// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServiceChecks } from "../model/services";
import type { InstallAction, SoftwareStatus } from "../model/software";
import { FOLDER_CARDS } from "./WatchmanFolder";
import { ServicesPage } from "./ServicesPage";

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

  it("puts Watchman on the left as its folder, with what it holds on the cards", async () => {
    await render();
    const hub = container.querySelector("[data-services-hub]")!;
    expect(hub.textContent).toContain("Watchman");
    expect(hub.querySelector("[data-watchman-folder]")).not.toBeNull();
    const cards = [...hub.querySelectorAll<HTMLElement>("[data-folder-card]")].map((card) => card.dataset.folderCard);
    expect(cards).toEqual(FOLDER_CARDS.map((card) => card.name));
    expect(cards).toEqual(["Memory", "Browser", "Terminal"]);
    // Watchman comes first in the page, so it is the left side; the services are after it.
    const stage = hub.parentElement!;
    expect(stage.firstElementChild?.tagName.toLowerCase()).toBe("svg");
    expect(stage.children[1]).toBe(hub);
    expect(stage.children[2]?.querySelector("[data-service]")).not.toBeNull();
  });

  it("joins every service and program to Watchman by its own straight line, lit only while it is connected or installed", async () => {
    await render();
    const boxes = [...container.querySelectorAll<HTMLElement>("[data-service], [data-software]")];
    expect(boxes).toHaveLength(8 + SOFTWARE.length);
    const lines = [...container.querySelectorAll<SVGLineElement>("svg line[data-service-link]")];
    // One line each, no line shared, and every line is a straight <line>, never a path.
    expect(lines).toHaveLength(boxes.length);
    expect(new Set(lines.map((line) => line.dataset.serviceLink)).size).toBe(lines.length);
    const linesSvg = container.querySelector("[data-services-hub]")!.parentElement!.firstElementChild!;
    expect(linesSvg.querySelectorAll("path, polyline, polygon")).toHaveLength(0);
    expect(linesSvg.querySelectorAll("line")).toHaveLength(lines.length);
    // No box inside a box: a service's box holds no other box.
    for (const box of boxes) expect(box.querySelector("[data-service], [data-software]")).toBeNull();

    const line = (name: string) => container.querySelector<SVGLineElement>(`svg line[data-service-link="${name}"]`)!;
    expect(line("Inmem").dataset.flowing).toBe("true");
    expect(line("Claude Code").dataset.flowing).toBe("true");
    expect(line("Inbrowse").dataset.flowing).toBeUndefined();
    expect(line("Manthan").dataset.flowing).toBeUndefined();
    expect(line("Codex").dataset.flowing).toBeUndefined();
  });

  // Fails if an answer that is not a list (a stubbed `invoke` in the settings window's own test, no program to ask) is mapped
  // again: the page said TypeError at `software.map`. It says the programs could not be checked, and the services still show.
  it("renders with no software data: a non-list answer is no data, never a crash", async () => {
    await render((async () => undefined) as unknown as () => Promise<SoftwareStatus[]>);
    expect(container.textContent).toContain("Watchman could not check what is installed on this computer.");
    expect(container.querySelectorAll("[data-software]")).toHaveLength(0);
    expect(container.querySelectorAll("[data-service]")).toHaveLength(8);
  });

  it("says whether each Incord service is connected", async () => {
    await render();
    const by = (name: string) => container.querySelector<HTMLElement>(`[data-service="${name}"]`)!;
    expect(by("Inmem").dataset.connected).toBe("true");
    expect(by("Inmem").textContent).toContain("Connected");
    expect(by("Inbrowse").dataset.connected).toBe("false");
    expect(by("Inbrowse").textContent).toContain("Not connected");
  });

  it("lists each program with whether it is installed and its version, in plain words", async () => {
    await render();
    const row = (id: string) => container.querySelector<HTMLElement>(`[data-software="${id}"]`)!;
    expect(row("claude").dataset.installed).toBe("true");
    expect(row("claude").querySelector("[data-software-status]")?.textContent).toBe("Installed · version 2.1.330");
    expect(row("codex").querySelector("[data-software-status]")?.textContent).toBe("Not installed");
    expect(row("git").querySelector("[data-software-status]")?.textContent).toContain("did not say its version");
    // An installed program has no Install button.
    expect(row("claude").querySelector("[data-software-install]")).toBeNull();
    expect(row("git").querySelector("[data-software-install]")).toBeNull();
    expect(container.textContent).toContain("2 of 5 programs installed");
  });

  it("opens a terminal that runs the official command when a missing program is installed, and the page when it gives no command", async () => {
    await render();
    const press = (id: string) =>
      act(async () => container.querySelector<HTMLButtonElement>(`[data-software-install="${id}"]`)!.click());
    expect(container.querySelector('[data-software="codex"] [data-software-command]')?.textContent).toContain(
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
