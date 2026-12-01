// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveSiteLink } from "../model/projectSiteLinks";
import type { SiteCloudClient } from "../model/projectSiteCloud";
import type { SiteHost } from "../model/projectSiteRun";
import { ProjectSitePanel } from "./ProjectSitePanel";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const VITE_PACKAGE = JSON.stringify({ scripts: { dev: "vite" }, devDependencies: { vite: "5" } });

function fakeHost(printed: string, over: Partial<SiteHost> = {}) {
  const written: string[] = [];
  const host: SiteHost = {
    windows: false,
    openTerminal: vi.fn(() => "t-site"),
    running: vi.fn(async () => true),
    write: vi.fn(async (_id: string, data: string) => {
      written.push(data);
    }),
    read: vi.fn(async () => printed),
    wait: vi.fn(async () => {}),
    lanAddress: vi.fn(async () => "192.168.1.20"),
    readFiles: vi.fn(async () => ({ names: ["package.json"], packageJson: VITE_PACKAGE })),
    openLink: vi.fn(async () => "tab-1"),
    ...over,
  };
  return { host, written };
}

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
const button = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === label);
const panel = () => container.querySelector("[data-project-site]")!;

async function mount(host: SiteHost, folder = "/work/Recipe Box", cloud?: SiteCloudClient) {
  act(() => root.render(createElement(ProjectSitePanel, { folder, host, cloud })));
  await settle();
}

const LOCAL_AND_NETWORK = "  ➜  Local:   http://localhost:5173/\n  ➜  Network: http://192.168.1.20:5173/\n";
const LOCAL_ONLY = "  ➜  Local:   http://localhost:5173/\n  ➜  Network: use --host to expose\n";

describe("a project's site panel", () => {
  it("shows the project, its link name taken from the folder, and what it will run", async () => {
    await mount(fakeHost("").host);
    expect(panel().textContent).toContain("Recipe Box");
    expect(container.querySelector<HTMLInputElement>("input")!.value).toBe("recipe-box");
    expect(panel().textContent).toContain("Vite. Watchman runs npm run dev in a terminal you can watch.");
    expect(button("Start the site")).toBeDefined();
    // A small glass panel, not a page of its own.
    expect(panel().className).toContain("liquid-glass");
  });

  it("says plainly that it does not know how to run a folder with no site in it", async () => {
    await mount(fakeHost("", { readFiles: vi.fn(async () => ({ names: ["README.md"], packageJson: null })) }).host);
    expect(container.querySelector("[data-site-unknown]")!.textContent).toContain("does not know how to run a site for this project yet");
    expect(button("Start the site")).toBeUndefined();
  });

  it("runs the site in a Watchman terminal, reads the port, and shows the link to open in the Watchman Browser", async () => {
    const { host, written } = fakeHost(LOCAL_AND_NETWORK);
    await mount(host);
    act(() => button("Start the site")!.click());
    await settle();
    expect(host.openTerminal).toHaveBeenCalledWith("/work/Recipe Box", "/work/Recipe Box", "recipe-box site");
    expect(written).toEqual(["npm run dev\r"]);
    expect(container.querySelector("[data-site-local]")!.textContent).toContain("http://recipe-box.localhost:5173/");
    act(() => button("Open in the Watchman Browser")!.click());
    expect(host.openLink).toHaveBeenCalledWith("http://recipe-box.localhost:5173/", "/work/Recipe Box");
  });

  it("shows the phone's link and a QR code for it when the site listens on the network", async () => {
    await mount(fakeHost(LOCAL_AND_NETWORK).host);
    act(() => button("Start the site")!.click());
    await settle();
    const phone = container.querySelector("[data-site-phone]")!;
    expect(phone.textContent).toContain("http://192.168.1.20:5173/");
    expect(phone.querySelector('svg[role="img"]')!.getAttribute("aria-label")).toBe("QR code for http://192.168.1.20:5173/");
    expect(container.querySelector("[data-phone-note]")!.textContent).toContain("same Wi-Fi");
    expect(button("Restart it for my phone")).toBeUndefined();
  });

  it("says, with no QR code, that a localhost-only site cannot be opened from a phone, and how it is told to listen on the network", async () => {
    await mount(fakeHost(LOCAL_ONLY).host);
    act(() => button("Start the site")!.click());
    await settle();
    expect(container.querySelector("[data-site-phone] svg")).toBeNull();
    expect(container.querySelector("[data-phone-note]")!.textContent).toBe(
      "This site answers only on this computer right now, so a phone cannot open it. Restart it so it listens on the network: npm run dev -- --host",
    );
    expect(button("Restart it for my phone")).toBeDefined();
  });

  it("restarts it in the same terminal with the network command, and gives the phone link once it prints the network address", async () => {
    let printed = LOCAL_ONLY;
    const typed: string[] = [];
    const { host } = fakeHost("", {
      read: vi.fn(async () => printed),
      // The restarted site prints its network address once the network command is typed.
      write: vi.fn(async (_id: string, data: string) => {
        typed.push(data);
        if (data.includes("--host")) printed = LOCAL_ONLY + "restarting\n" + LOCAL_AND_NETWORK;
      }),
    });
    const written = typed;
    await mount(host);
    act(() => button("Start the site")!.click());
    await settle();
    act(() => button("Restart it for my phone")!.click());
    await settle();
    expect(written).toEqual(["npm run dev\r", "\x03", "npm run dev -- --host\r"]);
    expect(container.querySelector("[data-site-phone] svg")).not.toBeNull();
  });

  it("says there is no phone link when the computer has no Wi-Fi address", async () => {
    await mount(fakeHost(LOCAL_AND_NETWORK, { lanAddress: vi.fn(async () => null) }).host);
    act(() => button("Start the site")!.click());
    await settle();
    expect(container.querySelector("[data-phone-note]")!.textContent).toContain("could not find this computer's address on your Wi-Fi");
    expect(container.querySelector("[data-site-phone] svg")).toBeNull();
  });

  it("says what to do when the site never says where it runs, and lets the owner try again", async () => {
    await mount(fakeHost("sh: vite: command not found").host);
    act(() => button("Start the site")!.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(container.querySelector("[data-site-failed]")!.textContent).toContain("Look at its terminal tab for the reason");
    expect(button("Try again")).toBeDefined();
  });
});

describe("the link name the owner chooses", () => {
  const rename = (value: string) => {
    const input = container.querySelector<HTMLInputElement>("input")!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => button("Save name")!.click());
  };

  it("is kept, and is the name in the link", async () => {
    await mount(fakeHost(LOCAL_AND_NETWORK).host);
    rename("Recipes");
    expect(container.querySelector("[data-link-name-error]")).toBeNull();
    expect(container.querySelector<HTMLInputElement>("input")!.value).toBe("recipes");
    act(() => button("Start the site")!.click());
    await settle();
    expect(container.querySelector("[data-site-local]")!.textContent).toContain("http://recipes.localhost:5173/");
  });

  it("is refused when it is reserved, or when another project already has it, in plain words", async () => {
    saveSiteLink("/work/shop", { name: "shop" });
    await mount(fakeHost("").host);
    rename("localhost");
    expect(container.querySelector("[data-link-name-error]")!.textContent).toContain("is kept for something else");
    rename("shop");
    expect(container.querySelector("[data-link-name-error]")!.textContent).toBe('"shop" is already the link of shop. Choose another name.');
    rename("my project");
    expect(container.querySelector("[data-link-name-error]")!.textContent).toContain("lowercase letters, numbers and hyphens");
  });
});

describe("live public link via Incord Cloud", () => {
  it("publishes a running site with an optional custom domain, opens the live URL, and stops cleanly", async () => {
    const cloud: SiteCloudClient = {
      status: vi.fn(async () => null),
      publish: vi.fn(async ({ folder, slug, localPort, customDomain }) => ({
        folder,
        slug,
        url: `https://${slug}.sites.incord.ai`,
        customDomain: customDomain ?? null,
        localPort,
        connected: true,
        lastError: null,
      })),
      unpublish: vi.fn(async () => {}),
    };
    const { host } = fakeHost(LOCAL_AND_NETWORK);
    await mount(host, "/work/Recipe Box", cloud);
    act(() => button("Start the site")!.click());
    await settle();

    expect(container.querySelector("[data-site-cloud]")!.textContent).toContain("https://recipe-box.sites.incord.ai");

    act(() => button("+ Custom domain")!.click());
    const domainInput = container.querySelector<HTMLInputElement>('input[aria-label="Custom domain"]')!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(domainInput, "recipes.ravi.dev");
      domainInput.dispatchEvent(new Event("input", { bubbles: true }));
    });

    act(() => button("Publish live link")!.click());
    await settle();

    expect(cloud.publish).toHaveBeenCalledWith({
      folder: "/work/Recipe Box",
      slug: "recipe-box",
      localPort: 5173,
      projectName: "Recipe Box",
      customDomain: "recipes.ravi.dev",
    });
    expect(container.querySelector("[data-site-cloud-badge]")!.textContent).toContain("Live");
    expect(container.querySelector("[data-site-cloud-url]")!.textContent).toBe("https://recipe-box.sites.incord.ai");
    expect(container.querySelector("[data-site-cloud]")!.textContent).toContain("https://recipes.ravi.dev");

    act(() => button("Open live link")!.click());
    expect(host.openLink).toHaveBeenCalledWith("https://recipe-box.sites.incord.ai", "/work/Recipe Box");

    act(() => button("Stop live link")!.click());
    await settle();
    expect(cloud.unpublish).toHaveBeenCalledWith("/work/Recipe Box");
    expect(button("Publish live link")).toBeDefined();
  });

  it("shows a clear error when Incord Cloud refuses the publish (e.g. slug taken or signed out)", async () => {
    const cloud: SiteCloudClient = {
      status: vi.fn(async () => null),
      publish: vi.fn(async () => {
        throw new Error('The site name "recipe-box.sites.incord.ai" is already taken. Choose another link name.');
      }),
      unpublish: vi.fn(async () => {}),
    };
    await mount(fakeHost(LOCAL_AND_NETWORK).host, "/work/Recipe Box", cloud);
    act(() => button("Start the site")!.click());
    await settle();
    act(() => button("Publish live link")!.click());
    await settle();

    expect(container.querySelector("[data-site-cloud-error]")!.textContent).toContain("already taken");
  });
});
