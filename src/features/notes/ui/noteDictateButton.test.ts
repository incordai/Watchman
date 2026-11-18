// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DictationEvents } from "../../voice/model/dictation";

/** The dictation the button made: its events, and what it was asked to do. */
const mic = vi.hoisted(() => ({ events: null as DictationEvents | null, live: false, starts: 0, stops: 0, aborts: 0 }));

vi.mock("../../voice/model/dictation", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../voice/model/dictation")>();
  class Dictation {
    constructor(events: DictationEvents) {
      mic.events = events;
    }
    get listening() {
      return mic.live;
    }
    start() {
      mic.starts++;
      mic.live = true;
      mic.events!.onState("listening");
    }
    stop() {
      mic.stops++;
      mic.live = false;
      mic.events!.onState("idle");
    }
    abort() {
      mic.aborts++;
      mic.live = false;
    }
  }
  return { ...real, Dictation };
});
vi.mock("../../notifications/model/errorNotices", () => ({ reportError: vi.fn(), clearError: vi.fn() }));

const { NoteDictateButton } = await import("./NoteDictateButton");

let host: HTMLDivElement;
let root: Root;
const typed: string[] = [];
const onStart = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(mic, { events: null, live: false, starts: 0, stops: 0, aborts: 0 });
  typed.length = 0;
  onStart.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(createElement(NoteDictateButton, { onStart, onText: (t: string) => typed.push(t) })));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const button = () => host.querySelector("button")!;

describe("the note's Dictate button", () => {
  it("starts listening on a tap, types each phrase heard, and stops on the next tap", () => {
    expect(button().textContent).toBe("Dictate");
    act(() => button().click());
    expect(mic.starts).toBe(1);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(button().getAttribute("aria-pressed")).toBe("true");
    expect(button().textContent).toBe("Stop");

    act(() => mic.events!.onText("Buy milk."));
    act(() => mic.events!.onText("Send."));
    expect(typed).toEqual(["Buy milk."]);

    act(() => button().click());
    expect(mic.stops).toBe(1);
    expect(button().textContent).toBe("Dictate");
  });

  it("lets go of the microphone when the note closes", () => {
    act(() => button().click());
    act(() => root.unmount());
    expect(mic.aborts).toBe(1);
    root = createRoot(host);
  });
});
