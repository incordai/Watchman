// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { RUNNER_SIZE, RUNNER_WIDTH } from "../model/composerRunner";
import { ComposerRunner } from "./ComposerRunner";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps animating through transcript changes without measuring layout each frame", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.spyOn(performance, "now").mockReturnValue(1000);
  let frame: FrameRequestCallback | null = null;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frame = callback;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});

  const box = document.createElement("div");
  box.dataset.composer = "";
  const measure = vi.spyOn(box, "getBoundingClientRect").mockReturnValue({
    left: 20,
    right: 320,
    top: 400,
    bottom: 480,
    width: 300,
    height: 80,
  } as DOMRect);
  document.body.append(box);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        createElement(ComposerRunner, {
          boxRef: { current: box },
          busy: true,
          onExited: vi.fn(),
        }),
      ),
    );
    const startedAt = 1000;
    for (let i = 1; i <= 5; i++) {
      box.append(document.createElement("span"));
      act(() => frame?.(startedAt + i * 16));
    }
    expect(measure).toHaveBeenCalledOnce();

    act(() => frame?.(startedAt + 120));
    expect(measure).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    host.remove();
    box.remove();
  }
});

it("lives in the app shell, beside the app's menus and drawers, so they layer over it", () => {
  // The shell (`App.tsx`, `isolate`) is the stacking context of the phone's
  // side menu; on <body> or in #root around it the runner drew over the menu
  // (the owner, 2026-10-24 and 2026-10-25). `ComposerRunnerLayers.test.ts`
  // checks the painted order from the shipped styles.
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const app = document.createElement("div");
  app.id = "root";
  document.body.append(app);
  const shell = document.createElement("div");
  shell.dataset.appShell = "";
  app.append(shell);
  const drawer = document.createElement("aside");
  drawer.className = "phone-drawer";
  shell.append(drawer);
  const box = document.createElement("div");
  box.dataset.composer = "";
  shell.append(box);
  const host = document.createElement("div");
  shell.append(host);
  const root = createRoot(host);
  try {
    act(() => root.render(createElement(ComposerRunner, { boxRef: { current: box }, busy: true, onExited: vi.fn() })));
    const layer = document.querySelector<HTMLElement>("[data-composer-runner]");
    expect(layer).not.toBeNull();
    expect(layer!.parentElement).toBe(shell);
    expect(layer!.parentElement).toBe(drawer.parentElement);
  } finally {
    act(() => root.unmount());
    app.remove();
  }
});

it("finds the app shell when it mounts with it (the app opened on a running turn)", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const app = document.createElement("div");
  app.id = "root";
  document.body.append(app);
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(app);
  try {
    act(() =>
      root.render(
        createElement(
          "div",
          { "data-app-shell": "" },
          createElement(ComposerRunner, { boxRef: { current: box }, busy: true, onExited: vi.fn() }),
        ),
      ),
    );
    const layer = document.querySelector<HTMLElement>("[data-composer-runner]");
    expect(layer?.parentElement).toBe(app.querySelector("[data-app-shell]"));
  } finally {
    act(() => root.unmount());
    app.remove();
    box.remove();
  }
});

it("turns into a jump game from Space or a tap on the mascot, and back again", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.spyOn(performance, "now").mockReturnValue(1000);
  let frame: FrameRequestCallback | null = null;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frame = callback;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});

  const box = document.createElement("div");
  box.dataset.composer = "";
  const textbox = document.createElement("textarea");
  box.append(textbox);
  vi.spyOn(box, "getBoundingClientRect").mockReturnValue({
    left: 20,
    right: 620,
    top: 400,
    bottom: 480,
    width: 600,
    height: 80,
  } as DOMRect);
  document.body.append(box);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (busy: boolean) =>
    act(() =>
      root.render(
        createElement(ComposerRunner, {
          boxRef: { current: box },
          busy,
          onExited: vi.fn(),
        }),
      ),
    );
  let now = 1000;
  const frames = (count: number) => {
    for (let i = 0; i < count; i++) {
      now += 16;
      act(() => frame?.(now));
    }
  };
  /** A key pressed in the chat box; whether the game took it (kept it from the box). */
  const key = (name: string) => {
    const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
    act(() => void textbox.dispatchEvent(event));
    return event.defaultPrevented;
  };
  try {
    render(true);
    textbox.focus();
    frames(1);
    const layer = document.body.lastElementChild as HTMLElement;
    const hint = layer.querySelector<HTMLElement>('[role="note"]')!;
    const hud = hint.nextElementSibling as HTMLElement;
    // Pixel letters, with words for a screen reader.
    expect(hint.getAttribute("aria-label")).toBe("Press Space to play");
    expect(hint.querySelector("svg")).not.toBeNull();
    const tap = layer.querySelector<HTMLElement>("div.cursor-pointer")!;
    const sprite = Array.from(layer.querySelectorAll<HTMLElement>("div")).find((el) =>
      el.style.getPropertyValue("--runner-y"),
    )!;
    const feet = () => Number.parseInt(sprite.style.getPropertyValue("--runner-y"), 10);
    // No button and no box: a hint, and the mascot to tap.
    expect(layer.querySelector("button")).toBeNull();
    expect(hint.style.display).toBe("");
    expect(hud.style.display).toBe("none");
    // Just above the input box (top 400), not floating at Kai's head height
    // over the transcript (the owner, 2026-10-24): the 10 px hint ends 1-6 px above it.
    const hintTop = Number(/translate3d\([^,]+,\s*(-?\d+)px/.exec(hint.style.transform)?.[1]);
    expect(hintTop + 10).toBeLessThanOrEqual(399);
    expect(hintTop + 10).toBeGreaterThanOrEqual(394);

    // Space in the empty chat box starts it, and types nothing.
    expect(key(" ")).toBe(true);
    frames(2);
    expect(layer.dataset.playing).toBe("true");
    expect(hint.style.display).toBe("none");
    // A five-digit counter, drawn in pixels.
    expect(hud.dataset.text).toMatch(/^\d{5}$/);
    expect(hud.querySelector("svg")).not.toBeNull();
    // Where the hint was, just above the input box — not up over the
    // transcript (the owner, 2026-10-25): the same spot, to the pixel.
    expect(hud.style.transform).toBe(hint.style.transform);
    const ground = feet();

    expect(key(" ")).toBe(true);
    frames(8);
    // Up the screen is a smaller y.
    expect(feet()).toBeLessThan(ground - 20);
    // Rocket smoke where he left the ledge (the owner, 2026-10-25): showing,
    // and staying down at the ledge (top 400) while he climbs away.
    const puffs = Array.from(layer.querySelectorAll<HTMLElement>("[data-puff]"));
    const shown = puffs.filter((puff) => Number(puff.style.opacity) > 0);
    expect(shown.length).toBeGreaterThan(0);
    for (const puff of shown) {
      const y = Number.parseInt(puff.style.getPropertyValue("--puff-y"), 10);
      expect(y).toBeGreaterThan(385);
      expect(y).toBeLessThan(400);
    }
    frames(40);
    expect(puffs.every((puff) => puff.style.opacity === "0")).toBe(true);
    expect(feet()).toBe(ground);
    expect(Number(hud.dataset.text)).toBeGreaterThan(0);

    // Starting to type a message ends the game, and the letter reaches the box.
    expect(key("h")).toBe(false);
    frames(1);
    expect(layer.dataset.playing).toBe("false");
    expect(hud.style.display).toBe("none");

    // With words in the box, a Space is a space.
    textbox.value = "hi";
    expect(key(" ")).toBe(false);
    frames(1);
    expect(layer.dataset.playing).toBe("false");
    expect(hint.style.display).toBe("none");
    textbox.value = "";

    // With a mouse there is nothing to click around the mascot (Space starts it).
    expect(tap.style.display).toBe("none");

    // Esc stops it.
    expect(key(" ")).toBe(true);
    frames(2);
    expect(layer.dataset.playing).toBe("true");
    expect(tap.style.display).toBe("");
    expect(key("Escape")).toBe(true);
    frames(1);
    expect(layer.dataset.playing).toBe("false");

    // A lost game nobody restarts goes back to the plain run after 5 s
    // (the owner, 2026-10-24): never jump, so a bug hits Kai.
    expect(key(" ")).toBe(true);
    frames(2);
    let lost = false;
    for (let i = 0; i < 6000 && !lost; i++) {
      frames(1);
      lost = sprite.classList.contains("mascot-stunned");
    }
    expect(lost).toBe(true);
    frames(Math.floor(4000 / 16));
    expect(layer.dataset.playing).toBe("true");
    frames(Math.ceil(1200 / 16));
    expect(layer.dataset.playing).toBe("false");
    expect(hud.style.display).toBe("none");

    // Playing when the turn ends: the game ends with it.
    expect(key(" ")).toBe(true);
    frames(2);
    expect(layer.dataset.playing).toBe("true");
    render(false);
    frames(1);
    expect(layer.dataset.playing).toBe("false");
    expect(hud.style.display).toBe("none");
    expect(tap.style.display).toBe("none");
    expect(hint.style.display).toBe("none");
  } finally {
    act(() => root.unmount());
    host.remove();
    box.remove();
  }
});

it("plays from a chat box that doesn't keep the cursor (the Chat page), but not while typing elsewhere", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.spyOn(performance, "now").mockReturnValue(1000);
  let frame: FrameRequestCallback | null = null;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frame = callback;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});

  // The Chat page: no session pane around the box, and after sending nothing is focused.
  const box = document.createElement("div");
  box.append(document.createElement("textarea"));
  vi.spyOn(box, "getBoundingClientRect").mockReturnValue({
    left: 20,
    right: 620,
    top: 400,
    bottom: 480,
    width: 600,
    height: 80,
  } as DOMRect);
  const search = document.createElement("input");
  document.body.append(box, search);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let now = 1000;
  const frames = (count: number) => {
    for (let i = 0; i < count; i++) {
      now += 16;
      act(() => frame?.(now));
    }
  };
  const space = (at: EventTarget) => {
    const event = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
    act(() => void at.dispatchEvent(event));
    return event.defaultPrevented;
  };
  try {
    act(() =>
      root.render(createElement(ComposerRunner, { boxRef: { current: box }, busy: true, onExited: vi.fn() })),
    );
    (document.activeElement as HTMLElement | null)?.blur();
    frames(1);
    const layer = document.body.lastElementChild as HTMLElement;
    const hint = layer.querySelector<HTMLElement>('[role="note"]')!;
    expect(hint.style.display).toBe("");

    // Typing in another field: its Space is a space, and the hint steps back.
    search.focus();
    frames(1);
    expect(hint.style.display).toBe("none");
    expect(space(search)).toBe(false);
    frames(1);
    expect(layer.dataset.playing).toBe("false");

    // Nothing focused: Space plays.
    search.blur();
    expect(space(document.body)).toBe(true);
    frames(2);
    expect(layer.dataset.playing).toBe("true");
  } finally {
    act(() => root.unmount());
    host.remove();
    box.remove();
    search.remove();
  }
});

it("starts from a tap on the mascot on a touch screen, and a tap jumps", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(pointer: coarse)" }));
  vi.spyOn(performance, "now").mockReturnValue(1000);
  let frame: FrameRequestCallback | null = null;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frame = callback;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});

  const box = document.createElement("div");
  vi.spyOn(box, "getBoundingClientRect").mockReturnValue({
    left: 20,
    right: 380,
    top: 400,
    bottom: 480,
    width: 360,
    height: 80,
  } as DOMRect);
  document.body.append(box);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let now = 1000;
  const frames = (count: number) => {
    for (let i = 0; i < count; i++) {
      now += 16;
      act(() => frame?.(now));
    }
  };
  const tapOn = (el: HTMLElement) =>
    act(() => void el.dispatchEvent(new PointerEvent("pointerdown", { button: 0, bubbles: true })));
  try {
    act(() =>
      root.render(
        createElement(ComposerRunner, { boxRef: { current: box }, busy: true, onExited: vi.fn() }),
      ),
    );
    frames(1);
    const layer = document.body.lastElementChild as HTMLElement;
    const tap = layer.querySelector<HTMLElement>("div.cursor-pointer")!;
    const sprite = Array.from(layer.querySelectorAll<HTMLElement>("div")).find((el) =>
      el.style.getPropertyValue("--runner-y"),
    )!;
    const feet = () => Number.parseInt(sprite.style.getPropertyValue("--runner-y"), 10);
    expect(layer.querySelector('[role="note"]')?.getAttribute("aria-label")).toBe("Tap the mascot to play");
    // The tap target sits on Kai: centred on the sprite, a little bigger than him.
    const spriteLeft = Number.parseInt(sprite.style.getPropertyValue("--runner-x"), 10);
    const tapSize = Number.parseInt(tap.style.width, 10);
    expect(tapSize).toBeGreaterThan(RUNNER_SIZE);
    expect(Math.abs(Number.parseInt(tap.style.left, 10) + tapSize / 2 - (spriteLeft + RUNNER_WIDTH / 2))).toBeLessThanOrEqual(1);

    tapOn(tap);
    frames(2);
    expect(layer.dataset.playing).toBe("true");
    // Playing, the tap target stays on Kai: the transcript above the box stays
    // clickable and scrollable (the owner, 2026-10-22: a box-wide strip there
    // covered the bottom of the terminal).
    expect(tap.style.width).toBe(`${tapSize}px`);
    const playingLeft = Number.parseInt(sprite.style.getPropertyValue("--runner-x"), 10);
    expect(Math.abs(Number.parseInt(tap.style.left, 10) + tapSize / 2 - (playingLeft + RUNNER_WIDTH / 2))).toBeLessThanOrEqual(1);
    const ground = feet();
    tapOn(tap);
    frames(8);
    expect(feet()).toBeLessThan(ground - 20);

    // Typing a message ends the game here too, though a phone keyboard's keys
    // read "Unidentified": the box's input event does it (the owner, 2026-10-24).
    const textbox = document.createElement("textarea");
    box.append(textbox);
    act(() => void textbox.dispatchEvent(new KeyboardEvent("keydown", { key: "Unidentified", bubbles: true })));
    frames(1);
    expect(layer.dataset.playing).toBe("true");
    textbox.value = "h";
    act(() => void textbox.dispatchEvent(new Event("input", { bubbles: true })));
    frames(1);
    expect(layer.dataset.playing).toBe("false");
  } finally {
    act(() => root.unmount());
    host.remove();
    box.remove();
  }
});

it("stops animating while its pane is in a background tab", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.spyOn(performance, "now").mockReturnValue(1000);
  let frame: FrameRequestCallback | null = null;
  const requestFrame = vi.fn((callback: FrameRequestCallback) => {
    frame = callback;
    return 1;
  });
  vi.stubGlobal("requestAnimationFrame", requestFrame);
  vi.stubGlobal("cancelAnimationFrame", () => {});

  const box = document.createElement("div");
  box.dataset.composer = "";
  vi.spyOn(box, "getBoundingClientRect").mockReturnValue({
    left: 20,
    right: 320,
    top: 400,
    bottom: 480,
    width: 300,
    height: 80,
  } as DOMRect);
  document.body.append(box);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onExited = vi.fn();
  const render = (enabled: boolean) =>
    act(() =>
      root.render(
        createElement(ComposerRunner, {
          boxRef: { current: box },
          busy: true,
          enabled,
          onExited,
        }),
      ),
    );
  try {
    render(true);
    act(() => frame?.(1016));
    const layer = document.body.lastElementChild as HTMLElement;
    expect(layer.style.display).toBe("");

    // Switching tabs disables the pane, which then stops re-rendering: `busy`
    // stays true there even after the turn ends.
    render(false);
    act(() => frame?.(1032));
    const requested = requestFrame.mock.calls.length;
    act(() => frame?.(1048));
    expect(requestFrame).toHaveBeenCalledTimes(requested);
    // Out of the render tree, so its looping CSS sprites stop too.
    expect(layer.style.display).toBe("none");

    render(true);
    expect(requestFrame).toHaveBeenCalledTimes(requested + 1);
    act(() => frame?.(5000));
    expect(layer.style.display).toBe("");
    expect(onExited).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    host.remove();
    box.remove();
  }
});
