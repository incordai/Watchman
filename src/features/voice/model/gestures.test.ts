// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  GESTURE_CLIPS,
  IDLE_STAGES,
  MOMENT_CLIPS,
  clipsByName,
  clipsForMoment,
  idleStage,
  momentForReply,
  nextGesture,
  pickGesture,
  type Moment,
  type Side,
} from "./gestures";

/** The clips the owner made (D:\animations, 2026-10-30; the laughs 2026-10-31), by file name: every one has its moment. */
const OWNER_CLIPS = [
  "bored", "bow", "bragging", "cheer_jump", "clap", "dance_groove", "dancing", "exiting_hello",
  "finger_shot", "idle_relaxed", "laugh_big", "laugh_small", "nod_yes", "posing", "shake_no", "shrug", "thinking",
  "thinking_left_hand", "victory", "waiting", "walk_in_from_left", "walk_in_from_right",
  "wave_hello", "wave_hello_left_hand",
  // The owner's pack (2026-11-19, no furniture): resting on the floor is the last idle stage, and
  // its wave and cheer join the greeting and the success.
  "floor_hug_knees", "wave", "cheer",
];
const owned = clipsByName(OWNER_CLIPS.map((name) => `C:/clips/${name}.vrma`));

describe("the moment a spoken reply calls for", () => {
  const cases: [string, Moment | null][] = [
    ["Hello Ravi, what are we building today?", "greet"],
    ["Yes, I can do that.", "agree"],
    ["No, that file is outside the project.", "refuse"],
    ["I can't reach the server from here.", "refuse"],
    ["I'm not sure which branch you mean.", "unsure"],
    ["I fixed the login bug and the tests pass.", "success"],
    ["It's done: all set.", "success"],
    ["Congratulations, it shipped!", "celebrate"],
    ["Bye for now, talk to you later.", "goodbye"],
    ["Haha, that one got me.", "laugh"],
    ["lol, the test named itself after the bug.", "laugh"],
    ["That's hilarious.", "laugh"],
    ["Here's a joke for you.", "laugh"],
    ["Hehe, that's cute.", "giggle"],
    ["It made me giggle.", "giggle"],
    ["Here is how the parser reads a line.", null],
  ];
  for (const [said, moment] of cases) {
    it(`"${said}" → ${moment ?? "the automatic animations"}`, () => {
      expect(momentForReply(said)).toBe(moment);
    });
  }

  // Coding agents' own summary lines: a "no", "failed" or "can't" that is good
  // news is no refusal, and success wins over a refusal word in the same reply.
  const summaries: [string, Moment | null][] = [
    ["Done, all tests pass, 0 failed.", "success"],
    ["All 42 tests passed with no errors.", "success"],
    ["Fixed the null check, so it can't crash now.", "success"],
    ["Build succeeded with no warnings.", "success"],
    ["Done. Nothing failed, and lint is clean.", "success"],
    ["No problem, I've updated the config.", "success"],
    ["Merged the branch; the flaky test won't fail again.", "success"],
    ["The fix is committed and it no longer crashes on empty input.", "success"],
    ["Done, though one test failed on CI earlier.", "success"],
    ["I couldn't run the tests: the command failed.", "refuse"],
    ["The migration failed on step 3.", "refuse"],
    ["No, I can't push to main from here.", "refuse"],
    ["I'm not sure it passed; the log is cut off.", "unsure"],
    ["No problem.", null],
    ["With that guard it can't crash now.", null],
    ["There are no errors in the log, and 0 failed in the suite.", null],
  ];
  for (const [said, moment] of summaries) {
    it(`summary "${said}" → ${moment ?? "the automatic animations"}`, () => {
      expect(momentForReply(said)).toBe(moment);
    });
  }

  it("does not read a word inside another (no in know, hi in this)", () => {
    expect(momentForReply("I know this one, the cache holds it.")).toBe(null);
  });
});

describe("the gesture played for a moment", () => {
  it("takes the moment's clips in turn, so none repeats twice running", () => {
    const first = pickGesture(MOMENT_CLIPS.success, owned);
    const seen = [first];
    for (let i = 1; i < MOMENT_CLIPS.success.length; i++) seen.push(pickGesture(MOMENT_CLIPS.success, owned, seen[i - 1]));
    expect(new Set(seen).size).toBe(MOMENT_CLIPS.success.length);
    seen.slice(1).forEach((clip, i) => expect(clip).not.toBe(seen[i]));
  });

  it("over two arrivals from the centre, walks in from both sides, the turns kept between characters", () => {
    // Each arrival is a new character (VrmAvatar.tsx mounts anew when voice mode opens).
    const first = nextGesture(MOMENT_CLIPS.arrive, owned, "center");
    const second = nextGesture(MOMENT_CLIPS.arrive, owned, "center");
    expect(new Set([first, second])).toEqual(new Set(["C:/clips/walk_in_from_left.vrma", "C:/clips/walk_in_from_right.vrma"]));
  });

  it("walks in from the side the figure stands on", () => {
    expect(pickGesture(MOMENT_CLIPS.arrive, owned, "", "right")).toBe("C:/clips/walk_in_from_right.vrma");
    expect(pickGesture(MOMENT_CLIPS.arrive, owned, "", "left")).toBe("C:/clips/walk_in_from_left.vrma");
  });

  it("skips a clip the owner hasn't got, and gives none when he has none of them", () => {
    const some = clipsByName(["/x/clap.vrma"]);
    expect(pickGesture(MOMENT_CLIPS.success, some)).toBe("/x/clap.vrma");
    expect(pickGesture(MOMENT_CLIPS.goodbye, some)).toBe("");
  });

  it("finds a clip by its file name in any folder, on any system", () => {
    const byName = clipsByName(["D:\\anim\\Nod_Yes.vrma", "/home/r/anim/shrug.VRMA"]);
    expect(byName.get("nod_yes")).toBe("D:\\anim\\Nod_Yes.vrma");
    expect(byName.get("shrug")).toBe("/home/r/anim/shrug.VRMA");
  });
});

describe("the idle stages", () => {
  // SPEC CHANGED 2026-11-19 by the owner (his pack, no desk): after the dance, a long quiet ends resting on the floor.
  it("go waiting, relaxed, bored, a dance, then resting on the floor, by how long nothing happened", () => {
    expect(idleStage(5_000)).toBe(null);
    expect(IDLE_STAGES[idleStage(20_000)!]!.clips).toEqual(["waiting"]);
    expect(IDLE_STAGES[idleStage(60_000)!]!.clips).toEqual(["idle_relaxed"]);
    expect(IDLE_STAGES[idleStage(100_000)!]!.clips).toEqual(["bored"]);
    expect(IDLE_STAGES[idleStage(200_000)!]!.clips).toContain("dancing");
    expect(IDLE_STAGES[idleStage(10 * 60_000)!]!.clips).toEqual(["floor_hug_knees"]);
  });
});

describe("every clip has its moment", () => {
  /** Everything that can call a clip: each moment from each side, after each other clip, and each idle stage. */
  function reachable(): Set<string> {
    const got = new Set<string>();
    const sides: Side[] = ["left", "right", "center"];
    for (const moment of Object.keys(MOMENT_CLIPS) as Moment[]) {
      const names = clipsForMoment(moment, owned);
      for (const side of sides) {
        for (const previous of ["", ...owned.values()]) {
          const clip = pickGesture(names, owned, previous, side);
          if (clip) got.add(clip);
        }
      }
    }
    for (const stage of IDLE_STAGES) {
      for (const previous of ["", ...owned.values()]) {
        const clip = pickGesture(stage.clips, owned, previous);
        if (clip) got.add(clip);
      }
    }
    return got;
  }

  // SPEC CHANGED 2026-11-19 by the owner: his new pack drops desk_sleepy for floor_hug_knees and adds wave and cheer (25 → 27).
  it("all 27 of the owner's gesture clips are in the tables, and nothing else", () => {
    expect(OWNER_CLIPS).toHaveLength(27);
    expect([...GESTURE_CLIPS].sort()).toEqual([...OWNER_CLIPS].sort());
  });

  it("big laughs play laugh_big and light ones laugh_small; with only one of them, it covers both", () => {
    expect(pickGesture(clipsForMoment("laugh", owned), owned)).toBe("C:/clips/laugh_big.vrma");
    expect(pickGesture(clipsForMoment("giggle", owned), owned)).toBe("C:/clips/laugh_small.vrma");
    const onlySmall = clipsByName(["C:/clips/laugh_small.vrma"]);
    expect(pickGesture(clipsForMoment("laugh", onlySmall), onlySmall)).toBe("C:/clips/laugh_small.vrma");
    const onlyBig = clipsByName(["C:/clips/laugh_big.vrma"]);
    expect(pickGesture(clipsForMoment("giggle", onlyBig), onlyBig)).toBe("C:/clips/laugh_big.vrma");
    expect(pickGesture(clipsForMoment("laugh", new Map()), new Map())).toBe("");
  });

  it("each clip in the tables can be played by at least one trigger", () => {
    const got = reachable();
    for (const name of GESTURE_CLIPS) expect(got.has(`C:/clips/${name}.vrma`), name).toBe(true);
  });

  it("each moment the reply words name is in the clip table", () => {
    const said = [
      "hello", "yes", "no", "not sure", "done", "congratulations", "goodbye", "haha", "hehe",
    ].map(momentForReply);
    expect(new Set(said)).toEqual(new Set(Object.keys(MOMENT_CLIPS).filter((m) => m !== "arrive" && m !== "working")));
    for (const moment of said) expect(MOMENT_CLIPS[moment!]).toBeDefined();
  });
});
