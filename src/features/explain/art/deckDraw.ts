// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * The drawings a scene can name: each entry in a scene's `draw` list is ["name", ...arguments], and DIM and HOT
 * stand for the two dot colours (written "DIM" or "HOT" in arguments). Ported from the owner's website
 * (incord-website `src/components/deck/deck-draw.ts`), the same names, so a scene there can be copied here.
 * Used by `ui/dotField.ts` through `scenes.ts`; `scenes.test.ts` checks every scene names only these.
 *
 * Adding a drawing: write it in `dotArt.ts`, then add it here.
 */
import * as art from "./dotArt";

type Draw = (c: CanvasRenderingContext2D, ...args: never[]) => void;

export const DRAWINGS: Record<string, Draw> = {
  agentFace: art.agentFace,
  backpack: art.backpack,
  barChart: art.barChart,
  bigQuestion: art.bigQuestion,
  box: art.dotBox,
  browserWindow: art.browserWindow,
  building: art.building,
  checkMark: art.checkMark,
  clock: art.clock,
  cloudShape: art.cloudShape,
  codeRows: art.codeRows,
  contextBox: art.contextBox,
  crossMark: art.crossMark,
  database: art.database,
  documentPage: art.documentPage,
  downArrow: art.downArrow,
  gear: art.gear,
  imageIcon: art.imageIcon,
  laptopFront: art.laptopFront,
  line: art.dotLine,
  lock: art.lock,
  magnifier: art.magnifier,
  meter: art.meter,
  microphone: art.microphone,
  monitor: art.monitor,
  noise: art.noise,
  noteCard: art.noteCard,
  outline: art.outline,
  parcel: art.parcel,
  personAtLaptop: art.personAtLaptop,
  personBust: art.personBust,
  phone: art.phone,
  ring: art.ring,
  server: art.server,
  shield: art.shield,
  soundWaves: art.soundWaves,
  speakingHead: art.speakingHead,
  speechBubble: art.speechBubble,
  stopSign: art.stopSign,
  suitcase: art.suitcase,
  sun: art.sun,
  terminal: art.terminal,
  testList: art.testList,
  videoIcon: art.videoIcon,
  watchmanEye: art.watchmanEye,
  weekGrid: art.weekGrid,
};

const COLOURS: Record<string, string> = { DIM: art.DIM, HOT: art.HOT };

/** Runs one ["name", ...arguments] entry of a scene's draw list. */
export function runDrawing(c: CanvasRenderingContext2D, [name, ...args]: [string, ...unknown[]]) {
  const fill = args.map((a) => (typeof a === "string" && a in COLOURS ? COLOURS[a] : a));
  DRAWINGS[name](c, ...(fill as never[]));
}

/** Room behind a label, so text is never read over dots; sized for a phone, the tightest case. */
export const labelBox = (text: string, big: boolean) => ({ w: text.length * (big ? 16 : 9) + 10, h: big ? 38 : 22 });
