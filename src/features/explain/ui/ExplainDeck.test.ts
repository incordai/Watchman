// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExplainAsk, ExplainDeck, type ExplainDeckDeps } from "./ExplainDeck";

/** A clip or a wait the test ends by hand. */
function controlled() {
  const open: { end: () => void; stopped: boolean }[] = [];
  const make = () => {
    let end!: () => void;
    const done = new Promise<void>((resolve) => {
      end = resolve;
    });
    const entry = { end, stopped: false };
    open.push(entry);
    return {
      done,
      stop: () => {
        entry.stopped = true;
        end();
      },
    };
  };
  return { open, make };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const settle = async () => {
  for (let i = 0; i < 6; i += 1) await act(async () => await Promise.resolve());
};
const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

/*
 * THE EXPLANATION CARD (the owner, 2026-11-17): play, the scene, the sentence being spoken; step, replay, expand to
 * the full window, and a click on a scene asks the agent about it.
 */
describe("the explanation card", () => {
  const explain = { sentences: ["The engine keeps notes.", "Agents read them first.", "So nothing is lost."], title: "Memory" };

  function setup(ask?: (text: string) => void) {
    const clips = controlled();
    const waits = controlled();
    const deps: ExplainDeckDeps = {
      pick: vi.fn(async () => ["database", "agent", "done"]),
      voice: vi.fn(async (sentences: readonly string[]) => sentences.map(() => ({ audio: { duration: 2 } as AudioBuffer, duration: 2 }))),
      play: vi.fn(() => clips.make()),
      wait: vi.fn(() => waits.make()),
    };
    const card = createElement(ExplainDeck, { explain, seed: "call-1", deps });
    return { deps, clips, waits, element: ask ? createElement(ExplainAsk.Provider, { value: ask }, card) : card };
  }

  // Fails if the card does not open on its first scene and sentence, with its title and a play button.
  it("opens on the first scene and sentence, waiting to be played", async () => {
    const { deps, element } = setup();
    await act(async () => root.render(element));
    await settle();
    expect(deps.pick).toHaveBeenCalledWith(explain.sentences, "call-1");
    expect(container.textContent).toContain("Memory");
    expect(container.textContent).toContain(explain.sentences[0]);
    expect(container.querySelector("[data-explain-scene]")?.getAttribute("data-explain-scene")).toBe("database");
    expect(button("Play the explanation")).not.toBeNull();
    expect(deps.voice).not.toHaveBeenCalled();
  });

  // Fails if playing does not speak each sentence in turn with its own scene, or a replay makes the voice again.
  it("speaks each sentence with its scene, in turn, and replays without making the voice again", async () => {
    const { deps, clips, waits, element } = setup();
    await act(async () => root.render(element));
    await settle();
    await act(async () => button("Play the explanation")!.click());
    await settle();
    expect(deps.voice).toHaveBeenCalledTimes(1);
    expect(container.querySelector("[data-explain-deck]")?.getAttribute("data-status")).toBe("playing");

    for (let i = 0; i < explain.sentences.length; i += 1) {
      expect(container.textContent).toContain(explain.sentences[i]);
      expect(container.querySelector("[data-explain-scene]")?.getAttribute("data-explain-scene")).toBe(["database", "agent", "done"][i]);
      await act(async () => clips.open[i].end());
      await settle();
      if (i < explain.sentences.length - 1) {
        await act(async () => waits.open[i].end());
        await settle();
      }
    }
    expect(container.querySelector("[data-explain-deck]")?.getAttribute("data-status")).toBe("ended");

    await act(async () => button("Replay")!.click());
    await settle();
    expect(container.textContent).toContain(explain.sentences[0]);
    expect(deps.play).toHaveBeenCalledTimes(4);
    expect(deps.voice).toHaveBeenCalledTimes(1);
  });

  // Fails if pause does not stop the sentence being said, or stepping does not move the scene.
  it("pauses, and steps from scene to scene", async () => {
    const { clips, element } = setup();
    await act(async () => root.render(element));
    await settle();
    await act(async () => button("Play the explanation")!.click());
    await settle();
    await act(async () => button("Pause")!.click());
    await settle();
    expect(clips.open[0].stopped).toBe(true);
    expect(container.querySelector("[data-explain-deck]")?.getAttribute("data-status")).toBe("paused");

    await act(async () => button("Next scene")!.click());
    expect(container.textContent).toContain(explain.sentences[1]);
    await act(async () => button(`Scene 3: ${explain.sentences[2]}`)!.click());
    expect(container.textContent).toContain(explain.sentences[2]);
    expect(button("Next scene")!.disabled).toBe(true);
  });

  // Fails if a click on the scene does not ask the agent about the sentence it shows.
  it("asks the agent about the scene clicked", async () => {
    const ask = vi.fn();
    const { element } = setup(ask);
    await act(async () => root.render(element));
    await settle();
    await act(async () => button("Next scene")!.click());
    await act(async () => button(`Ask about: ${explain.sentences[1]}`)!.click());
    expect(ask).toHaveBeenCalledWith(explain.sentences[1]);
  });

  // Fails if the card cannot be expanded to the full window, or Escape does not bring it back.
  it("expands to the full window and back", async () => {
    const { element } = setup();
    await act(async () => root.render(element));
    await settle();
    await act(async () => button("Full window")!.click());
    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog?.querySelector("[data-explain-deck]")).not.toBeNull();
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });
});
