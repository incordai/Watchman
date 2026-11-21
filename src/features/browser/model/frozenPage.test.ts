// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { frozenLayout, useFrozenPicture } from "./frozenPage";

let root: Root;
let host: HTMLDivElement;
let seen: { picture: string | null; pending: boolean };

function Probe({ hidden, take }: { hidden: boolean; take: () => Promise<string> }) {
  seen = useFrozenPicture(hidden, take);
  return null;
}

const show = (hidden: boolean, take: () => Promise<string>) =>
  act(async () => {
    root.render(createElement(Probe, { hidden, take }));
  });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

/**
 * THE PAGE IS NEVER BLANK UNDER AN OVERLAY (the owner, 2026-11-20): drawn first, then hidden; its picture is what the box
 * shows; shown again, the picture goes. A picture that cannot be made leaves the page to hide as it always did.
 */
describe("the page's picture while an overlay hides it", () => {
  it("is asked for when the page has to hide, holds the page shown until it comes, and goes when the page is back", async () => {
    let arrive: (picture: string) => void = () => undefined;
    const take = vi.fn(() => new Promise<string>((resolve) => (arrive = resolve)));
    await show(false, take);
    expect(seen).toEqual({ picture: null, pending: false });
    expect(take).not.toHaveBeenCalled();

    await show(true, take);
    expect(take).toHaveBeenCalledTimes(1);
    expect(seen).toEqual({ picture: null, pending: true });

    await act(async () => arrive("QUJD"));
    expect(seen).toEqual({ picture: "data:image/png;base64,QUJD", pending: false });

    await show(false, take);
    expect(seen).toEqual({ picture: null, pending: false });
  });

  it("leaves no picture, and holds nothing, when it cannot be made", async () => {
    const take = vi.fn(async () => {
      throw new Error("the page gave no picture");
    });
    await show(true, take);
    expect(seen).toEqual({ picture: null, pending: false });
    expect(take).toHaveBeenCalledTimes(1);
  });

  it("does not show a picture that arrives after the page is back", async () => {
    let arrive: (picture: string) => void = () => undefined;
    const take = vi.fn(() => new Promise<string>((resolve) => (arrive = resolve)));
    await show(true, take);
    await show(false, take);
    await act(async () => arrive("QUJD"));
    expect(seen).toEqual({ picture: null, pending: false });
  });
});

describe("where the picture is drawn", () => {
  it("is the page's size in the app's pixels, centred for a device and from the corner for the desktop", () => {
    expect(frozenLayout("desktop", { width: 1000, height: 500 }, 1.25)).toEqual({ width: 800, height: 400, centred: false });
    expect(frozenLayout("phone", { width: 390, height: 844 }, 1)).toEqual({ width: 390, height: 844, centred: true });
    expect(frozenLayout("ipad-landscape", { width: 1180, height: 820 }, 2)).toEqual({ width: 590, height: 410, centred: true });
    expect(frozenLayout("desktop", { width: 100, height: 100 }, 0)).toEqual({ width: 100, height: 100, centred: false });
  });
});
