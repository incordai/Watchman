// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_PERSONAL_PHRASES,
  addPersonalPhrase,
  clearPersonalPhrases,
  loadPersonalPhrases,
  markChecked,
  personalStatus,
  subscribePersonalPhrases,
} from "./personalPhrases";
import { matchVoiceCommand } from "./voiceCommands";

function fakeStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

const KEY = "watchman.voice.personalPhrases";

beforeEach(() => vi.stubGlobal("localStorage", fakeStorage()));
afterEach(() => vi.unstubAllGlobals());

describe("personal phrases kept on this device", () => {
  it("keeps what was heard, normalised, and matching uses it at once", () => {
    expect(addPersonalPhrase("sleep", "Sleeep!")).toBe(true);
    expect(loadPersonalPhrases().sleep).toEqual([{ phrase: "sleeep" }]);
    expect(matchVoiceCommand("sleeep.", loadPersonalPhrases())).toBe("sleep");
  });

  it("keeps a phrase once, and no more than the cap per command", () => {
    expect(addPersonalPhrase("sleep", "slip")).toBe(true);
    expect(addPersonalPhrase("sleep", "Slip.")).toBe(false);
    for (let i = 1; i < MAX_PERSONAL_PHRASES; i++) expect(addPersonalPhrase("sleep", `slee${"p".repeat(i)}x`)).toBe(true);
    expect(addPersonalPhrase("sleep", "one more")).toBe(false);
    expect(loadPersonalPhrases().sleep).toHaveLength(MAX_PERSONAL_PHRASES);
  });

  it("keeps a phrase for approve or deny only when the popup confirmed it", () => {
    expect(addPersonalPhrase("approve", "a prove")).toBe(false);
    expect(addPersonalPhrase("deny", "denai")).toBe(false);
    expect(loadPersonalPhrases()).toEqual({});
    expect(addPersonalPhrase("approve", "a prove", true)).toBe(true);
    expect(loadPersonalPhrases().approve).toEqual([{ phrase: "a prove", confirmed: true }]);
  });

  it("never matches an approve phrase found in storage without its confirmation", () => {
    vi.stubGlobal("localStorage", fakeStorage({ [KEY]: JSON.stringify({ approve: { phrases: [{ phrase: "yep go" }] } }) }));
    expect(matchVoiceCommand("yep go", loadPersonalPhrases())).toBeNull();
  });

  it("clears one command, or all, and tells the popup it changed", () => {
    addPersonalPhrase("sleep", "slip");
    addPersonalPhrase("wake", "wayk");
    const changed = vi.fn();
    const off = subscribePersonalPhrases(changed);
    clearPersonalPhrases("sleep");
    expect(loadPersonalPhrases()).toEqual({ wake: [{ phrase: "wayk" }] });
    clearPersonalPhrases();
    expect(loadPersonalPhrases()).toEqual({});
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(changed).toHaveBeenCalledTimes(2);
    off();
  });

  it("remembers a command was gone through even when nothing needed keeping", () => {
    expect(personalStatus("stop")).toEqual({ phrases: [], checked: false });
    markChecked("stop");
    expect(personalStatus("stop")).toEqual({ phrases: [], checked: true });
    clearPersonalPhrases("stop");
    expect(personalStatus("stop").checked).toBe(false);
  });

  it("reads damaged storage as nothing taught, and says so when nothing can be kept", () => {
    vi.stubGlobal("localStorage", fakeStorage({ [KEY]: "{not json" }));
    expect(loadPersonalPhrases()).toEqual({});
    vi.stubGlobal("localStorage", undefined);
    expect(loadPersonalPhrases()).toEqual({});
    expect(addPersonalPhrase("sleep", "slip")).toBe(false);
  });
});
