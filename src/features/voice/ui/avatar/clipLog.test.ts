// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const appLog = vi.hoisted(() => vi.fn());
vi.mock("../../../../shared/appLog", () => ({ appLog }));

import { clipStartLine, logClipStart, logLoadFailed, logPropsFitted } from "./clipLog";

/*
 * The character's clips and props are in watchman.log (the owner watched it never sit while an
 * agent worked, 2026-11-12, and a prop that would not load was only a console.warn).
 */

beforeEach(() => appLog.mockClear());

describe("which clip plays, in watchman.log", () => {
  it("names the clip, the pose and phase it was picked by, and the props it needs", () => {
    const line = clipStartLine({
      path: "/res/voice/clips/Desk_Typing.vrma",
      role: "thinking",
      phase: "editing",
      needs: ["desk"],
      available: ["desk", "phone"],
    });
    expect(line).toBe("clip=desk_typing role=thinking phase=editing props=desk missing=none stage=yes");
  });

  it("says what a clip needs that the stage cannot show, and when no prop stage loaded", () => {
    expect(
      clipStartLine({ path: "/r/floor_laptop.vrma", role: "thinking", phase: "testing", needs: ["lapLaptop"], available: ["desk"] }),
    ).toBe("clip=floor_laptop role=thinking phase=testing props=lapLaptop missing=lapLaptop stage=yes");
    expect(clipStartLine({ path: "/r/phone_scroll.vrma", role: "thinking", phase: null, needs: ["phone"], available: null })).toBe(
      "clip=phone_scroll role=thinking phase=none props=phone missing=phone stage=no",
    );
  });

  it("logs a standing character as none, and a clip with no props as needing none", () => {
    expect(clipStartLine({ path: null, role: "idle", phase: null, needs: [], available: [] })).toBe(
      "clip=none role=idle phase=none props=none missing=none stage=yes",
    );
    logClipStart({ path: "/r/wave_hello.vrma", role: "talking", phase: null, needs: [], available: [] });
    expect(appLog).toHaveBeenCalledWith("voice.clip", "clip=wave_hello role=talking phase=none props=none missing=none stage=yes");
  });
});

describe("what would not load, in watchman.log", () => {
  it("logs a clip, a prop or the props with the path and the reason", () => {
    logLoadFailed("clip", "/r/a.vrma", new Error("bad header"));
    logLoadFailed("prop", "/r/desk_chair_laptop.glb", "no such file");
    logLoadFailed("props", "", new Error("no voice pack"));
    expect(appLog.mock.calls).toEqual([
      ["voice.clip_failed", "/r/a.vrma bad header"],
      ["voice.prop_failed", "/r/desk_chair_laptop.glb no such file"],
      ["voice.props_failed", "no voice pack"],
    ]);
  });
});

describe("the props' size, in watchman.log", () => {
  it("says what the character measures and the scale the props were given", () => {
    appLog.mockClear();
    logPropsFitted({ hips: 0.823, width: 0.5 }, { size: 0.865, desk: 0.59 }, 0.649);
    expect(appLog.mock.calls).toEqual([
      ["voice.props_fitted", "hips=0.823 width=0.500 scale=0.865 deskScale=0.590 deskWidth=0.649"],
    ]);
  });
});
