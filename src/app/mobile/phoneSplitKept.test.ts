// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./phoneLayout", () => ({ isPhoneMode: () => true, isTabletMode: () => false, useTabletMode: () => false }));
const { usePhoneSplit, usePhoneListOpener } = await import("./phoneSplit");
const { KeptOpen } = await import("../shell/KeptOpen");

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

/** A page with a list drawer, as ChatPage and NotesView are. */
function ListPage({ name }: { name: string }) {
  const split = usePhoneSplit();
  return createElement("section", { "data-page": name, "data-list": split.listClass });
}
/** The top bar's menu button: present only while a page offers its list. */
function MenuButton() {
  const open = usePhoneListOpener();
  return open ? createElement("button", { "aria-label": "Menu", onClick: open }) : null;
}

const app = (page: "chat" | "notes") =>
  createElement(
    Fragment,
    null,
    createElement(MenuButton),
    createElement(KeptOpen, { name: "chat", open: page === "chat" }, createElement(ListPage, { name: "chat" })),
    page === "notes" ? createElement(ListPage, { name: "notes" }) : null,
  );
const menu = () => host.querySelector<HTMLButtonElement>('button[aria-label="Menu"]');

describe("the phone's menu button with a page kept open", () => {
  // The owner, 2026-10-28: after Notes, the phone's chat had no menu button and
  // it never came back.
  it("comes back to the chat after Notes, and opens the chat's list", () => {
    act(() => root.render(app("chat")));
    expect(menu()).not.toBeNull();
    act(() => root.render(app("notes")));
    expect(menu()).not.toBeNull();
    act(() => root.render(app("chat")));
    expect(menu()).not.toBeNull();
    act(() => menu()!.click());
    expect(host.querySelector('[data-page="chat"]')?.getAttribute("data-list")).toBe("phone-list-drawer");
  });
});
