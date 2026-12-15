// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { normalizeAccentText } from "./accentNormalizer";
import { detectPersonalToolNeeds, extractRequestedWeatherLocation } from "./personalTools";
import { isPlayCardSummaryRequest } from "./cardAudio";
import { isRepeatLastReplyRequest } from "./chatReply";
import { normalizeUmaTopic } from "./umaLearning";
import { matchVoiceCommand } from "../../voice/model/voiceCommands";

describe("multi-accent normalization (India, China, UK, US, Vietnam)", () => {
  it("normalizes Indian, Chinese, UK, US, and Vietnamese phonetic variants for popular actions", () => {
    // India
    expect(normalizeAccentText("chek vatsapp and imail and shedule")).toContain("whatsapp");
    expect(normalizeAccentText("chek vatsapp and imail and shedule")).toContain("email");
    expect(normalizeAccentText("chek vatsapp and imail and shedule")).toContain("schedule");
    expect(normalizeAccentText("that was galat mistek save lestion")).toBe("that was mistake mistake save lesson");

    // China
    expect(normalizeAccentText("opan crome and ribert the foda")).toBe("open chrome and revert the folder");
    expect(normalizeAccentText("bley the sammary again")).toBe("play the summary again");

    // UK
    expect(normalizeAccentText("organise my calenda and check weda")).toBe("organize my calendar and check weather");

    // US fast speech / split words
    expect(normalizeAccentText("an do and rain state that jee mail")).toBe("undo and reinstate that gmail");
    expect(normalizeAccentText("open you tube and link in")).toBe("open youtube and linkedin");

    // Vietnam
    expect(normalizeAccentText("pant job scach in bruser sech bitcon")).toBe(
      "paint job sketch in browser search bitcoin",
    );
    expect(normalizeAccentText("copy pase and uplod to twiter and fasebook")).toBe(
      "copy paste and upload to twitter and facebook",
    );
  });

  it("does NOT corrupt unrelated ordinary English words", () => {
    expect(normalizeAccentText("In the past we built a shop for cats")).toBe("In the past we built a shop for cats");
  });

  it("routes personal tool detection, weather cities, topic matching, replay, card audio, and voice commands across accents", () => {
    const needs = detectPersonalToolNeeds("chek my vatsapp, calender, veder in Delhi, and btx maket");
    expect(needs.whatsapp).toBe(true);
    expect(needs.calendar).toBe(true);
    expect(needs.weather).toBe(true);
    expect(needs.research).toBe(true);
    expect(extractRequestedWeatherLocation("veder in Mumbai today")).toBe("Mumbai");

    // Topic index normalizes accented "pant job" / "pait scach" identically to "paint job" / "paint sketch"
    expect(normalizeUmaTopic("pant job").label).toBe("paint job");
    expect(normalizeUmaTopic(undefined, "messy scach in pait").tokens).toEqual(
      expect.arrayContaining(["sketch", "paint"]),
    );

    // Card voice summary & repeat-last work with accented commands
    expect(isPlayCardSummaryRequest("bley the news sammary")).toBe(true);
    expect(isRepeatLastReplyRequest("ripeat that")).toBe(true);

    // Voice commands match accented non-approval phrases while keeping approve/deny strict
    expect(matchVoiceCommand("stob listening")).toBe("stop");
    expect(matchVoiceCommand("be kwiet")).toBe("quiet");
    expect(matchVoiceCommand("tan off")).toBe("end");
    expect(matchVoiceCommand("go to slep")).toBe("sleep");
    expect(matchVoiceCommand("weke up")).toBe("wake");
    expect(matchVoiceCommand("bye bai")).toBe("bye");
    expect(matchVoiceCommand("shop")).toBeNull();
  });
});
