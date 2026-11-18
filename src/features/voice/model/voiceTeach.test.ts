// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  TAKES,
  activeTake,
  answerConfirm,
  awaitingConfirm,
  goodTakes,
  hear,
  judgeTake,
  keepFailed,
  redoTake,
  skipTake,
  startTeach,
  teachFinished,
  tooCommon,
} from "./voiceTeach";
import { matchVoiceCommand, type PersonalPhrases } from "./voiceCommands";

const none: PersonalPhrases = {};

describe("judging one take", () => {
  it("keeps a new phrase as the normalised text the model wrote", () => {
    expect(judgeTake("sleep", "Sleeep!", none)).toEqual({ kind: "new", heard: "sleeep", confirm: false });
  });

  it("counts the command's own built-in phrase as good, with nothing to keep", () => {
    expect(judgeTake("sleep", "Sleep.", none)).toEqual({ kind: "builtin", heard: "sleep" });
    expect(judgeTake("sleep", "go to sleep", none)).toEqual({ kind: "builtin", heard: "go to sleep" });
  });

  it("counts a phrase taught before as good, and keeps it once", () => {
    const personal: PersonalPhrases = { sleep: [{ phrase: "slip" }] };
    expect(judgeTake("sleep", "Slip.", personal)).toEqual({ kind: "known", heard: "slip" });
  });

  it("asks again for silence, captions and punctuation", () => {
    for (const text of ["", "  ", "[BLANK_AUDIO]", "(music)", "...", "."]) {
      expect(judgeTake("sleep", text, none)).toEqual({ kind: "empty" });
    }
  });

  it("refuses another command's built-in phrase, and names it", () => {
    expect(judgeTake("sleep", "Stop.", none)).toEqual({ kind: "clash", heard: "stop", with: "stop", taught: false });
    expect(judgeTake("wake", "hide", none)).toMatchObject({ kind: "clash", with: "sleep" });
  });

  it("refuses a phrase taught for another command, and names it", () => {
    const personal: PersonalPhrases = { wake: [{ phrase: "wayk" }] };
    expect(judgeTake("sleep", "Wayk", personal)).toEqual({ kind: "clash", heard: "wayk", with: "wake", taught: true });
  });

  it.each(["the", "okay", "OK.", "Yes.", "no", "yeah", "hello", "okay okay", "yes please", "thanks for watching"])(
    "refuses %j as too common in ordinary speech",
    (text) => {
      expect(judgeTake("sleep", text, none).kind).toBe("common");
      expect(tooCommon(text.toLowerCase().replace(/[.]/g, ""))).toBe(true);
    },
  );

  it.each(["send", "go", "go ahead", "submit", "enter", "Sand.", "fix the build send"])(
    "refuses %j, which sends the message when said",
    (text) => {
      expect(judgeTake("sleep", text, none).kind).toBe("send");
    },
  );

  it("refuses a sentence, and a couple of letters", () => {
    expect(judgeTake("sleep", "I think you should go to bed now", none).kind).toBe("shape");
    expect(judgeTake("sleep", "zz", none).kind).toBe("shape");
  });

  it("refuses the word hint coming back as an invented sentence", () => {
    expect(judgeTake("sleep", "Start. Stop. Sleep. Wake. Quiet. Goodbye.", none).kind).toBe("shape");
  });

  it("refuses more phrases for a command that holds six", () => {
    const personal: PersonalPhrases = {
      sleep: ["aaa", "bbb", "ccc", "ddd", "eee", "fff"].map((phrase) => ({ phrase })),
    };
    expect(judgeTake("sleep", "slip", personal).kind).toBe("full");
  });

  it("holds a phrase for approve or deny until the owner confirms it", () => {
    expect(judgeTake("approve", "a prove", none)).toEqual({ kind: "new", heard: "a prove", confirm: true });
    expect(judgeTake("deny", "denai", none)).toEqual({ kind: "new", heard: "denai", confirm: true });
    expect(judgeTake("approve", "Approve it.", none).kind).toBe("builtin");
  });
});

describe("three takes", () => {
  it("saves a new phrase as the take is heard, and finishes after the third", () => {
    let state = startTeach("sleep");
    const saved: string[] = [];
    for (const text of ["Slip.", "sleep", "Sleeep"]) {
      const out = hear(state, text, { sleep: saved.map((phrase) => ({ phrase })) });
      if (out.save) saved.push(out.save);
      state = out.state;
    }
    expect(saved).toEqual(["slip", "sleeep"]);
    expect(state.takes.map((t) => t.status)).toEqual(["saved", "good", "saved"]);
    expect(teachFinished(state)).toBe(true);
    expect(goodTakes(state)).toBe(TAKES);
  });

  it("keeps the take open and says why when nothing usable was heard", () => {
    const start = startTeach("sleep");
    const out = hear(start, "", none);
    expect(out.save).toBeNull();
    expect(out.state.takes[0]).toMatchObject({ status: "retry" });
    expect(out.state.takes[0].message).toMatch(/try again/i);
    expect(activeTake(out.state)).toBe(0);
    const clash = hear(out.state, "stop", none);
    expect(clash.save).toBeNull();
    expect(clash.state.takes[0].message).toContain("stop");
    expect(activeTake(clash.state)).toBe(0);
  });

  it("saves a phrase for approve only after the separate confirm", () => {
    const heard = hear(startTeach("approve"), "a prove", none);
    expect(heard.save).toBeNull();
    expect(awaitingConfirm(heard.state)).toBe(0);
    expect(activeTake(heard.state)).toBeNull();
    // Whatever is heard while the question is open is ignored.
    expect(hear(heard.state, "something", none).state).toBe(heard.state);
    const yes = answerConfirm(heard.state, true);
    expect(yes.save).toBe("a prove");
    expect(yes.state.takes[0].status).toBe("saved");
  });

  it("keeps nothing when approve's confirm is refused, and moves on", () => {
    const heard = hear(startTeach("approve"), "a prove", none);
    const no = answerConfirm(heard.state, false);
    expect(no.save).toBeNull();
    expect(no.state.takes[0].status).toBe("declined");
    expect(activeTake(no.state)).toBe(1);
  });

  it("skips a take, and redoes one without forgetting what was kept", () => {
    let state = skipTake(startTeach("sleep"));
    expect(state.takes[0].status).toBe("skipped");
    expect(activeTake(state)).toBe(1);
    state = hear(state, "slip", none).state;
    state = redoTake(state, 1);
    expect(state.takes[1]).toEqual({ status: "waiting", message: "", heard: "" });
    expect(activeTake(state)).toBe(1);
  });

  it("says a phrase was not kept when the device's storage refused it", () => {
    const out = hear(startTeach("sleep"), "slip", none);
    const failed = keepFailed(out.state, "slip");
    expect(failed.takes[0].status).toBe("declined");
    expect(failed.takes[0].message).toMatch(/couldn't keep/i);
    expect(goodTakes(failed)).toBe(0);
  });

  it("makes a taught phrase work as a command, whole, after the built-in ones", () => {
    const personal: PersonalPhrases = { sleep: [{ phrase: "slip" }] };
    expect(matchVoiceCommand("Slip.", personal)).toBe("sleep");
    expect(matchVoiceCommand("slip the file", personal)).toBeNull();
  });
});
