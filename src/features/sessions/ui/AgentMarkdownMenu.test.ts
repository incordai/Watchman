// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentMarkdown } from "./AgentMarkdown";
import { saveOpenLinksInWatchman } from "../../settings/model/displayPrefs";
import { loadErrorNotices, resetErrorNoticesForTests } from "../../notifications/model/errorNotices";

const actions = vi.hoisted(() => ({
  copyText: vi.fn(async () => {}),
  openPathWithDefaultApp: vi.fn(async () => {}),
  // Only Watchman Browser answers; any other command fails, as with no backend.
  invoke: vi.fn(async (command: string, _args?: unknown) => {
    if (command !== "browser_open") throw new Error(`no backend for ${command}`);
  }),
  openUrl: vi.fn(async (_url: string) => {}),
  revealPath: vi.fn(async () => {}),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: actions.openUrl,
}));

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: actions.invoke,
}));

vi.mock("../../../platform/tauri/clipboard", () => ({
  copyText: actions.copyText,
}));

vi.mock("../../../platform/tauri/fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/tauri/fs")>()),
  openPathWithDefaultApp: actions.openPathWithDefaultApp,
  revealPath: actions.revealPath,
}));

let container: HTMLDivElement;
let root: Root;
let props: ComponentProps<typeof AgentMarkdown>;

function render() {
  act(() => root.render(createElement(AgentMarkdown, props)));
}

function openMenu(element: Element) {
  const event = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    clientX: 100,
    clientY: 80,
  });
  act(() => element.dispatchEvent(event));
  return document.querySelector<HTMLElement>(
    '[role="menu"][aria-label="File link actions"]',
  );
}

async function pick(label: string, link = container.querySelector("a")!) {
  const menu = openMenu(link)!;
  const item = Array.from(
    menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
  ).find((button) => button.textContent === label)!;
  await act(async () => item.click());
}

beforeEach(() => {
  resetErrorNoticesForTests();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  props = {
    text: "[Guide](/repo/docs/guide.md)",
    cwd: "/repo",
    onOpenFile: vi.fn(),
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  render();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("AgentMarkdown file link context menu", () => {
  it("offers file-aware actions for a local Markdown link", () => {
    const menu = openMenu(container.querySelector("a")!);

    expect(menu).not.toBeNull();
    expect(menu!.textContent).toContain("Open in Watchman");
    expect(menu!.textContent).toContain("Open in Default App");
    expect(menu!.textContent).toMatch(
      /Reveal in Finder|Reveal in File Explorer|Open Containing Folder/,
    );
    expect(menu!.textContent).toContain("Copy Path");
    expect(menu!.textContent).toContain("Copy Relative Path");
  });

  it("runs internal-open, external-open, reveal, and copy actions", async () => {
    await pick("Open in Watchman");
    expect(props.onOpenFile).toHaveBeenCalledWith("/repo/docs/guide.md");

    await pick("Open in Default App");
    expect(actions.openPathWithDefaultApp).toHaveBeenCalledWith("/repo/docs/guide.md");

    const revealLabel = /Mac/.test(navigator.platform)
      ? "Reveal in Finder"
      : /Win/i.test(navigator.platform)
        ? "Reveal in File Explorer"
        : "Open Containing Folder";
    await pick(revealLabel);
    expect(actions.revealPath).toHaveBeenCalledWith("/repo/docs/guide.md");

    await pick("Copy Path");
    expect(actions.copyText).toHaveBeenLastCalledWith("/repo/docs/guide.md");

    await pick("Copy Relative Path");
    expect(actions.copyText).toHaveBeenLastCalledWith("docs/guide.md");
  });

  it("leaves external web links on the native context menu path", () => {
    props = { text: "[Website](https://example.com)", cwd: "/repo" };
    render();

    const menu = openMenu(container.querySelector("a")!);
    expect(menu).toBeNull();
  });

  async function clickLink(text: string) {
    props = { text, cwd: "/repo", onOpenFile: vi.fn() };
    render();
    const link = container.querySelector<HTMLAnchorElement>("a")!;
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(async () => link.dispatchEvent(event));
    return event;
  }

  it("opens a web link in an agent's reply in Watchman Browser", async () => {
    saveOpenLinksInWatchman(true);
    const event = await clickLink("[Website](https://example.com/docs)");

    expect(event.defaultPrevented).toBe(true);
    // `request` is the opening's id, which `openLink` sends so the tab can confirm it
    // (`browserTabs.ts` askForBrowserTab); the address is what this test is about.
    expect(actions.invoke).toHaveBeenCalledWith("browser_open", expect.objectContaining({ url: "https://example.com/docs" }));
    expect(actions.openUrl).not.toHaveBeenCalled();
    expect(props.onOpenFile).not.toHaveBeenCalled();
  });

  it("opens it in the system browser when Settings says so", async () => {
    saveOpenLinksInWatchman(false);
    await clickLink("[Website](https://example.com/docs)");

    expect(actions.openUrl).toHaveBeenCalledWith("https://example.com/docs");
    expect(actions.invoke).not.toHaveBeenCalledWith("browser_open", expect.anything());
  });

  it("sends mailto: to the system and opens no other scheme", async () => {
    saveOpenLinksInWatchman(true);
    await clickLink("[Mail](mailto:owner@example.com)");
    expect(actions.openUrl).toHaveBeenCalledWith("mailto:owner@example.com");

    // A file: link the sanitizer keeps opens nothing (javascript: is not even drawn as a link).
    actions.openUrl.mockClear();
    await clickLink("[Secrets](file:///etc/passwd)");
    expect(actions.openUrl).not.toHaveBeenCalled();
    expect(actions.invoke).not.toHaveBeenCalledWith("browser_open", expect.anything());
  });

  it("also recognizes inline-code file references", () => {
    props = {
      text: "See `src/app.ts`.",
      cwd: "/repo",
      onOpenFile: vi.fn(),
    };
    render();

    const menu = openMenu(container.querySelector("code")!);
    expect(menu?.textContent).toContain("Open in Watchman");
  });

  it.each([
    ["[Source](src/main.ts#L12)", "a", { line: 12 }],
    ["`src/main.ts:12:3`", "code", { line: 12, column: 3 }],
    [
      "```12:16:src/main.ts\nexport const answer = 42;\n```",
      ".markdown-code-path-link",
      { line: 12 },
    ],
  ] as const)(
    "preserves the source location when opening %s through the menu",
    async (text, selector, navigation) => {
      props = { ...props, text };
      render();
      const link = container.querySelector(selector)!;

      await pick("Open in Watchman", link);
      expect(props.onOpenFile).toHaveBeenCalledWith(
        "/repo/src/main.ts",
        navigation,
      );
      await pick("Copy Path", link);
      expect(actions.copyText).toHaveBeenCalledWith("/repo/src/main.ts");
    },
  );

  it.each(["currentTime/read", "file://localhost/%2Fhost/share/file.md"])(
    "does not expose file actions for %s",
    (value) => {
      props = { ...props, text: `\`${value}\`` };
      render();
      expect(openMenu(container.querySelector("code")!)).toBeNull();
      expect(props.onOpenFile).not.toHaveBeenCalled();
      expect(actions.openPathWithDefaultApp).not.toHaveBeenCalled();
    },
  );

  it("shows the reason when the default app cannot open a file", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    actions.openPathWithDefaultApp.mockRejectedValueOnce("No application can open this file");

    await pick("Open in Default App");

    // A notice card in the app's one stack (`reportFileActionError`), plain words with the reason behind details.
    const [notice] = loadErrorNotices();
    expect(notice?.title).toBe("The file did not open");
    expect(notice?.say).toContain("could not open the file");
    expect(notice?.detail).toContain("No application can open this file");
  });
});
