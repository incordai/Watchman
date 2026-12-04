// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement, Fragment } from "react";
import { createPortal } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  NOTICE_GAP_PX,
  NOTICE_TOP_PX,
  NoticeStack,
  noticeStackBottom,
  noticeStackMaxHeight,
  noticeStackPlacement,
} from "./NoticeStack";
import { noticeGroup, useNoticeLayer, type NoticeKind } from "./noticeLayer";

const box = (top: number, bottom: number, left = 0, right = 1000) => ({ top, bottom, left, right });
// The stack's columns on a 1000px window: its right 408px.
const span = { left: 580, right: 988 };

describe("where the stack ends", () => {
  it("keeps clear of the message box under it, send and stop buttons included", () => {
    // A composer from 700 to 800 on an 820px window, a 28px footer under it.
    expect(noticeStackBottom([box(700, 800), box(792, 820)], span, 820)).toBe(820 - 700 + NOTICE_GAP_PX);
  });

  it("sits on the window's edge with nothing under it", () => {
    expect(noticeStackBottom([], span, 820)).toBe(NOTICE_GAP_PX);
  });

  it("ignores a message box beside its columns, or not drawn", () => {
    // The left pane's composer of a split; a composer in a hidden tab.
    expect(noticeStackBottom([box(600, 800, 0, 500), box(0, 0, 600, 990)], span, 820)).toBe(NOTICE_GAP_PX);
  });

  it("keeps clear of the highest of several", () => {
    expect(noticeStackBottom([box(792, 820), box(640, 780, 600, 990)], span, 820)).toBe(820 - 640 + NOTICE_GAP_PX);
  });

  it("stops under the top bar, so the window's buttons and the phone's menu stay in reach", () => {
    expect(NOTICE_TOP_PX).toBeGreaterThanOrEqual(40);
    expect(noticeStackMaxHeight(100)).toBe(`calc(100dvh - ${100 + NOTICE_TOP_PX}px - env(safe-area-inset-top))`);
  });
});

// THE OWNER'S RULE (2026-11-22, from a screenshot): the stack stands on the window's bottom edge, not on the message
// box, and is as tall as the window allows, so a big notice shows all of its content.
describe("one placement for every notice, on the window's bottom edge", () => {
  it("stands on the window's bottom edge on the desktop, whatever the message box is", () => {
    for (const width of [1800, 1400, 900, 480]) {
      const viewport = { width, height: 820 };
      // A message box and a footer along the bottom, as the app draws them: none moves the stack.
      const floors = [box(700, 780, 12, width - 12), box(792, 820, 0, width)];
      expect(noticeStackPlacement({ phone: false, floors, viewport }), `${width}px wide`).toEqual({ bottom: NOTICE_GAP_PX });
    }
  });

  it("gives a tall notice the window's whole height, less the title bar and the margins", () => {
    const { bottom } = noticeStackPlacement({ phone: false, floors: [], viewport: { width: 1400, height: 820 } });
    expect(noticeStackMaxHeight(bottom)).toBe(`calc(100dvh - ${NOTICE_GAP_PX + NOTICE_TOP_PX}px - env(safe-area-inset-top))`);
  });

  it("still keeps a phone's stack above the phone's footer", () => {
    const viewport = { width: 390, height: 780 };
    expect(noticeStackPlacement({ phone: true, floors: [box(716, 780, 0, 390)], viewport })).toEqual({
      bottom: 780 - 716 + NOTICE_GAP_PX,
    });
  });

  it("the stack's element is fixed to the window's bottom edge, not to any message box", () => {
    const source = readFileSync(join(process.cwd(), "src/app/shell/NoticeStack.tsx"), "utf8");
    expect(source).not.toContain("[data-composer]");
    expect(source).toContain("bottom: NOTICE_GAP_PX");
  });
});

describe("no notice puts itself anywhere", () => {
  /** Every source file that draws a notice card, found by its marker, with its text (each file is read once). */
  function cardFiles(dir: string, found: { file: string; source: string }[] = []): { file: string; source: string }[] {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) cardFiles(path, found);
      else if (/\.tsx$/.test(entry.name) && !/\.test\./.test(entry.name)) {
        const source = readFileSync(path, "utf8");
        if (/\bdata-notice(\s|=|$)/m.test(source)) found.push({ file: path.replace(/\\/g, "/"), source });
      }
    }
    return found;
  }

  // Fails if a notice is drawn by a file that neither portals into the shared stack nor is one of its cards,
  // which is how a notice ends up anchored to a message box or in a corner of its own. It reads every .tsx under src, so
  // like the other whole-tree scan (`noHardcodedAddresses.test.ts`) it has a minute: in the full parallel run the reads
  // took 9.4 s against the 5 s default and failed with nothing wrong in the code (2026-11-22); alone it takes 0.3 s.
  it("every card is portalled into the one stack, so the one placement rule covers it", () => {
    const files = cardFiles(join(process.cwd(), "src"));
    // The floating bar is its own window with its own surface; DecisionCard and the chip are children of the
    // decision group, mounted by IncordCardToasts; NoticeMinimize renders minimized footer chips for notice cards.
    const own = [
      "minibar/ui/BarPopups.tsx",
      "notifications/ui/DecisionCard.tsx",
      "app/shell/NoticeStack.tsx",
      "shared/ui/NoticeMinimize.tsx",
    ];
    for (const { file, source } of files) {
      if (own.some((suffix) => file.endsWith(suffix))) continue;
      expect(source, file).toMatch(/noticeGroup\(/);
      expect(source, file).toMatch(/useNoticeLayer\(/);
      expect(source, file).not.toMatch(/\bfixed\b[^\n]*\b(bottom|right|top|left)-/);
    }
    expect(files.length).toBeGreaterThanOrEqual(7);
  }, 60_000);
});

describe("the stack", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  function Notice({ kind }: { kind: NoticeKind }) {
    const layer = useNoticeLayer();
    return layer
      ? createPortal(
          createElement("div", noticeGroup(kind), createElement("article", { "data-notice": "", className: "pointer-events-auto" }, kind)),
          layer,
        )
      : null;
  }

  it("takes the pointer only while it scrolls, so its slider can be dragged", async () => {
    act(() => root.render(createElement(NoticeStack)));
    const list = document.querySelector<HTMLElement>("[data-notice-list]")!;
    expect(list.className).not.toContain("pointer-events-auto");

    const sized = async (scroll: number, client: number) => {
      Object.defineProperty(list, "scrollHeight", { configurable: true, value: scroll });
      Object.defineProperty(list, "clientHeight", { configurable: true, value: client });
      await act(async () => {
        window.dispatchEvent(new Event("resize"));
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
    };
    await sized(600, 300);
    expect(list.className).toContain("pointer-events-auto");

    await sized(300, 300);
    expect(list.className).not.toContain("pointer-events-auto");
  });

  // A new error can cover an older decision. Opening the stack keeps both
  // cards available, and removing the newer cards exposes the decision again.
  it("stacks every notice kind by arrival and exposes older cards on demand", async () => {
    const kinds: NoticeKind[] = ["decision", "approval", "unsupported", "update", "reminder", "error"];
    const render = (present: NoticeKind[]) => act(async () => {
      root.render(
        createElement(
          Fragment,
          null,
          createElement(NoticeStack),
          ...present.map((kind) => createElement(Notice, { key: kind, kind })),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await render(kinds.slice(0, 1));
    // Insert new sources before the existing decision in the React tree.
    await render([...kinds.slice(1), kinds[0]!]);
    const stack = document.querySelector<HTMLElement>("[data-notice-stack]")!;
    expect(stack.parentElement).toBe(document.body);
    const visible = () => [...stack.querySelectorAll<HTMLElement>("article:not([hidden])")]
      .sort((a, b) => Number(a.style.order) - Number(b.style.order))
      .map((card) => card.textContent);
    expect(visible()).toEqual(["error"]);
    const button = stack.querySelector("button")!;
    expect(button.textContent).toBe("Show 5 older notices");
    act(() => button.click());
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(visible()).toEqual(kinds);
    act(() => button.click());
    expect(visible()).toEqual(["error"]);
    await render(["decision"]);
    expect(visible()).toEqual(["decision"]);
    expect(stack.querySelector("button")).toBeNull();
  });

  it("anchors at the bottom right, its box leaving the pointer to its cards", () => {
    act(() => root.render(createElement(Fragment, null, createElement(NoticeStack), createElement(Notice, { kind: "approval" }))));
    const stack = document.querySelector<HTMLElement>("[data-notice-stack]")!;
    expect(stack.className).toContain("fixed");
    expect(stack.className).toContain("right-3");
    expect(stack.className).not.toMatch(/\b(top|left)-/);
    expect(stack.style.bottom).toBe(`${NOTICE_GAP_PX}px`);
    expect(stack.className).toContain("pointer-events-none");
    const group = stack.querySelector<HTMLElement>("[data-notice-group]")!;
    expect(group.className).toContain("pointer-events-none");
    expect(group.className).not.toMatch(/\bfixed\b/);
    expect(group.querySelector("article")!.className).toContain("pointer-events-auto");
  });
});
