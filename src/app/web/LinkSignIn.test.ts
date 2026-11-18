// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LinkSignIn } from "./LinkSignIn";

let container: HTMLDivElement;
let root: Root;
let given: string[];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  given = [];
  act(() => root.render(createElement(LinkSignIn, { onLink: (link: string) => given.push(link) })));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function pair(value: string) {
  const input = container.querySelector<HTMLInputElement>("#watchman-pairing-link")!;
  act(() => {
    // React tracks the value it set; set it through the native setter.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => container.querySelector("form")!.requestSubmit());
}

describe("the phone's pairing page", () => {
  it("hands on a pairing link", () => {
    pair("https://pair.example.test/#v=1&a=u1&c=K7M2Q9XA&k=abc&e=pc");
    expect(given).toEqual(["https://pair.example.test/#v=1&a=u1&c=K7M2Q9XA&k=abc&e=pc"]);
  });

  it("says plainly that the computer's home-network address is not a pairing link", () => {
    pair("http://192.168.1.3:6768/");
    expect(given).toEqual([]);
    expect(container.textContent).toContain("your computer's address on your home network");
  });

  it("opens the camera to scan, and says plainly when there is no camera to use", () => {
    vi.stubGlobal("navigator", { ...navigator, mediaDevices: undefined });
    const scan = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "Scan QR code")!;
    act(() => scan.click());
    expect(container.querySelector("[data-qr-scanner]")).not.toBeNull();
    expect(container.textContent).toContain("can't use the camera here");
    const cancel = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "Cancel")!;
    act(() => cancel.click());
    expect(container.querySelector("[data-qr-scanner]")).toBeNull();
    expect(container.querySelector("#watchman-pairing-link")).not.toBeNull();
  });

  it("asks for the whole link when only part of one is pasted", () => {
    pair("v=1&a=u1");
    expect(given).toEqual([]);
    expect(container.textContent).toContain("Paste the whole pairing link");
  });
});
