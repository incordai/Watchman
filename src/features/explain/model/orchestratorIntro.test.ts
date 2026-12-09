// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from "vitest";
import deck from "../decks/orchestrator.deck.json";
import cues from "../decks/orchestrator.cues.json";
import { DRAWINGS } from "../art/deckDraw";
import {
  loadIntroMuted,
  markIntroDone,
  resetIntroSessions,
  saveIntroMuted,
  showsIntro,
  startsTheChat,
} from "./orchestratorIntro";

afterEach(() => {
  resetIntroSessions();
  document.body.innerHTML = "";
});

describe("when the orchestrator intro shows", () => {
  it("shows in a new session before the chat starts", () => {
    expect(showsIntro("s1", { started: false, handsFree: false })).toBe(true);
  });

  it("goes away once the user starts the chat or opens hands-free voice", () => {
    expect(showsIntro("s1", { started: true, handsFree: false })).toBe(false);
    expect(showsIntro("s1", { started: false, handsFree: true })).toBe(false);
  });

  it("never plays again once seen on first launch, including in new sessions or windows", () => {
    markIntroDone("s1");
    expect(showsIntro("s1", { started: false, handsFree: false })).toBe(false);
    expect(showsIntro("s2", { started: false, handsFree: false })).toBe(false);
  });

  it("does not show without a session", () => {
    expect(showsIntro(undefined, { started: false, handsFree: false })).toBe(false);
  });
});

describe("what starts the chat", () => {
  it("is typing into a text field, a text area or an editable element", () => {
    const area = document.createElement("textarea");
    const input = document.createElement("input");
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    document.body.append(area, input, editable);
    expect(startsTheChat(area)).toBe(true);
    expect(startsTheChat(input)).toBe(true);
    expect(startsTheChat(editable)).toBe(true);
  });

  it("is not a key pressed elsewhere on the page", () => {
    const button = document.createElement("button");
    document.body.append(button);
    expect(startsTheChat(button)).toBe(false);
    expect(startsTheChat(document.body)).toBe(false);
    expect(startsTheChat(null)).toBe(false);
  });
});

describe("the intro's mute", () => {
  it("is remembered for the whole app", () => {
    saveIntroMuted(true);
    expect(loadIntroMuted()).toBe(true);
    saveIntroMuted(false);
    expect(loadIntroMuted()).toBe(false);
  });
});

describe("the deck copied from the website", () => {
  const timings = cues as Record<string, { starts: number[]; duration: number }>;

  it("has a voice timing for every sentence of every slide", () => {
    for (const slide of deck.slides) {
      expect(timings[slide.id]?.starts.length, slide.id).toBe(slide.parts.length);
    }
  });

  it("names a scene for every sentence, drawn only with Watchman's own drawings", () => {
    for (const slide of deck.slides) {
      const scenes = slide.scenes as Record<string, { draw: [string, ...unknown[]][] }>;
      for (const part of slide.parts) {
        const scene = scenes[part.frame];
        expect(scene, `${slide.id}/${part.frame}`).toBeDefined();
        for (const [name] of scene.draw) expect(DRAWINGS[name], name).toBeDefined();
      }
    }
  });
});
