// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, useEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeptOpen } from "./KeptOpen";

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

/** A page with a reply in flight that is aborted when the page unmounts, as `ChatPage.tsx` does. */
const aborted = vi.fn();
function ReplyingPage() {
  const reply = useRef(new AbortController());
  useEffect(() => {
    const controller = reply.current;
    controller.signal.addEventListener("abort", aborted);
    return () => controller.abort();
  }, []);
  return createElement("p", null, "the chat");
}

const render = (open: boolean) =>
  act(() => root.render(createElement(KeptOpen, { name: "chat", open }, createElement(ReplyingPage))));

describe("a page kept open", () => {
  beforeEach(() => aborted.mockClear());

  it("mounts nothing until it is first opened", () => {
    render(false);
    expect(host.textContent).toBe("");
  });

  // The owner, 2026-10-28: going to another page stopped the AI mid-reply.
  it("keeps a reply going when another page is shown, and shows the same page on the way back", () => {
    render(true);
    expect(host.querySelector('[data-kept="chat"]')?.className).toBe("contents");
    render(false);
    expect(aborted).not.toHaveBeenCalled();
    expect(host.querySelector('[data-kept="chat"]')?.className).toBe("hidden");
    render(true);
    expect(aborted).not.toHaveBeenCalled();
    expect(host.textContent).toBe("the chat");
  });
});
