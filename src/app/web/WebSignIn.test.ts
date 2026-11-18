// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSignIn } from "./WebSignIn";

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
  vi.unstubAllGlobals();
});

function render(props: Parameters<typeof WebSignIn>[0]) {
  act(() => root.render(createElement(WebSignIn, props)));
}

function button(text: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll("button")).find(
    (item) => item.textContent === text,
  );
  if (!found) throw new Error(`no button "${text}"`);
  return found;
}

function type(value: string) {
  const input = container.querySelector<HTMLInputElement>("#watchman-device-token")!;
  act(() => {
    // React tracks the value it set; set it through the native setter.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input,
      value,
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function submit() {
  act(() => {
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

describe("web sign-in", () => {
  it("explains where the token comes from, then takes it", () => {
    const onToken = vi.fn();
    render({ onToken });

    expect(container.textContent).toContain("Settings › Phones & devices");
    act(() => button("I have a token").click());

    type("  wmd_0123  ");
    submit();
    expect(onToken).toHaveBeenCalledExactlyOnceWith("wmd_0123");
  });

  it("refuses an empty or broken token without sending it", () => {
    const onToken = vi.fn();
    render({ onToken });
    act(() => button("I have a token").click());

    submit();
    expect(container.textContent).toContain("Paste the device token");

    type("wmd_01 23");
    submit();
    expect(container.textContent).toContain("one line with no spaces");
    expect(onToken).not.toHaveBeenCalled();
  });

  it("goes straight to the token, saying why, after a refusal", () => {
    render({ message: "That token was refused.", onToken: vi.fn() });

    expect(container.querySelector("#watchman-device-token")).not.toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "That token was refused.",
    );
  });
});
