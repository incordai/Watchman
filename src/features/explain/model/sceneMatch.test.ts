// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { chooseScenes, cosine, GOOD_MATCH_MARGIN, pickScenes, seededRandom, wordScores, type Embed } from "./sceneMatch";

/*
 * A SCENE FOR EACH SENTENCE BY MEANING, AT RANDOM AMONG THE GOOD MATCHES (the owner, 2026-11-17: Watchman picks
 * the art with the engine's own embedder, and two explanations do not look the same). The engine's embedder is
 * stood in for by word counts over a small vocabulary: what matters here is what is done with the scores.
 */
const VOCAB = ["test", "pass", "fail", "data", "store", "save", "voice", "speak", "agent", "work", "time", "clock"];
const bagOfWords: Embed = async (texts) =>
  texts.map((text) => {
    const words = text.toLowerCase().split(/\W+/);
    return VOCAB.map((v) => words.filter((w) => w.startsWith(v)).length);
  });

const SCENES = [
  { id: "tests-passed", meaning: "tests pass, tested and passed" },
  { id: "database", meaning: "data storage, store and save data" },
  { id: "voice", meaning: "a voice, speaking" },
  { id: "agent-busy", meaning: "an agent at work" },
  { id: "clock", meaning: "time on a clock" },
];

describe("picking a scene for each sentence", () => {
  // Fails if a sentence is not given the scene whose meaning matches its words.
  it("picks the scene whose meaning matches the sentence", async () => {
    const picked = await pickScenes(
      ["All the tests passed.", "The engine stores your data.", "Then it speaks in a voice."],
      SCENES,
      bagOfWords,
      "deck-1",
    );
    expect(picked).toEqual(["tests-passed", "database", "voice"]);
  });

  // Fails if equal matches are not chosen among at random (one is always taken), or if the same deck (the same
  // seed, so the same card in the chat history) does not show the same scenes again.
  it("chooses at random among the good matches, the same way again for the same card", () => {
    const sentence = [[1, 0]];
    const scenes = [[1, 0], [0.99, 0.05], [0, 1]];
    const ids = ["a", "b", "far"];
    const seen = new Set<string>();
    for (let i = 0; i < 40; i += 1) seen.add(chooseScenes(sentence, scenes, ids, `card-${i}`)[0]);
    expect(seen).toEqual(new Set(["a", "b"]));
    expect(chooseScenes(sentence, scenes, ids, "card-7")).toEqual(chooseScenes(sentence, scenes, ids, "card-7"));
  });

  // Fails if a poor match (well under the best) is ever chosen to make the deck look different.
  it("never chooses a poor match", () => {
    const scenes = [[1, 0], [1 - GOOD_MATCH_MARGIN * 3, Math.sqrt(1 - (1 - GOOD_MATCH_MARGIN * 3) ** 2)]];
    for (let i = 0; i < 40; i += 1) expect(chooseScenes([[1, 0]], scenes, ["best", "poor"], `s${i}`)).toEqual(["best"]);
  });

  // Fails if two sentences in a row show the same scene when another good one is there.
  it("does not show the same scene twice in a row when another good one is there", () => {
    const scenes = [[1, 0], [0.995, 0.1]];
    for (let i = 0; i < 20; i += 1) {
      const [first, second] = chooseScenes([[1, 0], [1, 0]], scenes, ["a", "b"], `row-${i}`);
      expect(first).not.toBe(second);
    }
  });

  // Fails if a deck shows nothing when the engine's embedder cannot be reached: the words still choose.
  it("falls back to the scenes' words when the embedder fails", async () => {
    const down: Embed = async () => {
      throw new Error("memory engine answered 503");
    };
    expect(await pickScenes(["The clock shows the time."], SCENES, down, "x")).toEqual(["clock"]);
    expect(wordScores(["the data store"], SCENES.map((s) => s.meaning))[0][1]).toBeGreaterThan(0);
  });

  it("measures meaning by direction, not length", () => {
    expect(cosine([1, 0], [5, 0])).toBeCloseTo(1);
    expect(cosine([1, 0], [0, 3])).toBeCloseTo(0);
    expect(cosine([0, 0], [1, 0])).toBe(0);
    const a = seededRandom("same");
    const b = seededRandom("same");
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
});
