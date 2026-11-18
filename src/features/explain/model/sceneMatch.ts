// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { engineJson, list, record } from "../../memory/model/memoryEngine";
import { ENGINE_API } from "../../../config/engineApi";

/*
 * A SCENE FOR EACH SENTENCE (the owner, 2026-11-17): Watchman's own dot-art scenes (`art/scenes.ts`) are each
 * tagged with what they mean; each sentence of an explanation gets one whose meaning matches its words, measured
 * with the engine's own embedder (`POST /v1/memory/embeddings`), and is chosen at random among the good matches
 * so two explanations do not look the same. The random choice is seeded by the card's own id (its tool call), so
 * the same card in the chat history shows the same scenes each time it is opened. With the embedder out of reach
 * the scenes' words choose instead, so a card is never left without pictures.
 */

/** Turns texts into vectors: the engine's embedder (`engineEmbed`), or a stand-in in tests. */
export type Embed = (texts: string[]) => Promise<number[][]>;

/** A scene as matching sees it: its id and the words saying what it means. */
export interface SceneMeaning {
  id: string;
  meaning: string;
}

/** How far under the best match a scene may score and still count as a good one. */
export const GOOD_MATCH_MARGIN = 0.05;
/** At most this many good matches are chosen among. */
export const MAX_GOOD = 4;

export function cosine(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** A random number source that gives the same numbers for the same seed (FNV-1a into mulberry32). */
export function seededRandom(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  let t = h >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Each sentence's scene id from the scores: the good matches are those within `GOOD_MATCH_MARGIN` of the best
 * (at most `MAX_GOOD`), one chosen at random by `seed`, never the scene the sentence before it showed while
 * another good one is there.
 */
export function chooseScenes(
  sentenceVectors: readonly (readonly number[])[],
  sceneVectors: readonly (readonly number[])[],
  ids: readonly string[],
  seed: string,
): string[] {
  const scores = sentenceVectors.map((s) => sceneVectors.map((v) => cosine(s, v)));
  return chooseByScores(scores, ids, seed);
}

function chooseByScores(scores: readonly (readonly number[])[], ids: readonly string[], seed: string): string[] {
  const random = seededRandom(seed);
  const chosen: string[] = [];
  for (const row of scores) {
    const best = Math.max(...row);
    let good = row
      .map((score, i) => ({ score, id: ids[i] }))
      .filter((s) => s.score >= best - GOOD_MATCH_MARGIN)
      .sort((a, b) => b.score - a.score)
      .slice(0, MAX_GOOD);
    const previous = chosen[chosen.length - 1];
    if (good.length > 1 && previous) good = good.filter((s) => s.id !== previous);
    chosen.push(good[Math.floor(random() * good.length)]?.id ?? ids[0]);
  }
  return chosen;
}

const words = (text: string) => text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
const STOP = new Set(["the", "a", "an", "and", "or", "of", "to", "in", "on", "it", "is", "are", "its", "your", "that", "this", "for", "with", "then"]);

/** Scores by shared words (a word matching another's start counts): the fallback when the embedder is out. */
export function wordScores(sentences: readonly string[], meanings: readonly string[]): number[][] {
  const tagWords = meanings.map((m) => words(m).filter((w) => !STOP.has(w)));
  return sentences.map((sentence) => {
    const said = words(sentence).filter((w) => !STOP.has(w) && w.length > 2);
    return tagWords.map((tags) =>
      said.length ? said.filter((w) => tags.some((t) => t.startsWith(w.slice(0, 4)) || w.startsWith(t.slice(0, 4)))).length / said.length : 0,
    );
  });
}

/** The scenes' vectors, made once per meaning for this view (`scenes.ts` changes only with an update). */
const sceneVectorCache = new Map<string, number[]>();

/** Each sentence's scene id: by meaning with `embed`, by shared words when it fails. */
export async function pickScenes(
  sentences: readonly string[],
  scenes: readonly SceneMeaning[],
  embed: Embed,
  seed: string,
): Promise<string[]> {
  const ids = scenes.map((s) => s.id);
  try {
    const missing = scenes.filter((s) => !sceneVectorCache.has(`${embed.name}\n${s.meaning}`));
    if (missing.length) {
      const made = await embed(missing.map((s) => s.meaning));
      missing.forEach((s, i) => sceneVectorCache.set(`${embed.name}\n${s.meaning}`, made[i]));
    }
    const sentenceVectors = await embed([...sentences]);
    const sceneVectors = scenes.map((s) => sceneVectorCache.get(`${embed.name}\n${s.meaning}`) ?? []);
    return chooseScenes(sentenceVectors, sceneVectors, ids, seed);
  } catch {
    return chooseByScores(wordScores(sentences, scenes.map((s) => s.meaning)), ids, seed);
  }
}

/** The engine's own embedder: its OpenAI-shaped embeddings route, one vector per text in order. */
export const engineEmbed: Embed = async function engineEmbed(texts) {
  const body = record(await engineJson(ENGINE_API.embeddings, { json: { input: texts } }));
  const rows = list(body.data).map(record);
  rows.sort((a, b) => Number(a.index ?? 0) - Number(b.index ?? 0));
  const vectors = rows.map((r) => list(r.embedding).map(Number));
  if (vectors.length !== texts.length || vectors.some((v) => !v.length)) throw new Error("the embedder gave no vectors");
  return vectors;
};
