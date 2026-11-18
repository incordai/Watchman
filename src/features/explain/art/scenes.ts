// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { runDrawing } from "./deckDraw";

/*
 * WATCHMAN'S OWN SCENE LIBRARY (the owner, 2026-11-17: the agent never picks or draws the art). Each scene is a dot
 * figure made of the dot-art drawings (`deckDraw.ts`, in the website decks' draw-list form: ["name", ...args] on a
 * 640 by 440 canvas, "DIM"/"HOT" for the two colours) and tagged with what it means: `meaning` is the words an
 * explanation's sentence is matched against with the engine's embedder (`model/sceneMatch.ts`), so it says the
 * idea plainly and with the other words people use for it. Several scenes may mean nearly the same thing; that is
 * what lets two explanations of one idea look different.
 *
 * Adding a scene: give it an id that never changes (cards in the chat history name it), a meaning of a few
 * phrases, and a draw list; `scenes.test.ts` checks it draws.
 */

/** One entry of a scene's draw list: a drawing's name and its arguments. */
export type DrawEntry = [string, ...unknown[]];

export interface ExplainScene {
  id: string;
  /** What the scene means, in plain words and their synonyms: what a sentence is matched against. */
  meaning: string;
  draw: DrawEntry[];
  /** Light travelling along [x1, y1, x2, y2] segments, for a scene about flow. */
  pulses?: [number, number, number, number][];
}

export const EXPLAIN_SCENES: readonly ExplainScene[] = [
  { id: "agent", meaning: "an AI agent, an assistant or a coding agent that helps you and works for you", draw: [["agentFace", 320, 230, 1.3, "awake"]] },
  { id: "agent-working", meaning: "the agent is busy working, thinking, processing or running a task right now", draw: [["agentFace", 230, 230, 1.1, "busy"], ["gear", 450, 190, 1.1, "HOT"], ["gear", 500, 290, 0.7]] },
  { id: "agent-broken", meaning: "something broke: an error, a failure, a crash or a bug that stops it", draw: [["agentFace", 240, 230, 1.1, "broken"], ["crossMark", 470, 230, 1.6, "HOT"]] },
  { id: "agent-waiting", meaning: "waiting, idle, paused or asleep while nothing happens until it is asked", draw: [["agentFace", 300, 240, 1.2, "asleep"]] },
  { id: "agent-blank", meaning: "it forgot everything, no memory, starting again from nothing, a blank slate", draw: [["agentFace", 320, 230, 1.3, "blank"]] },
  { id: "person-at-laptop", meaning: "a person working at a computer: a developer, the user or you at your desk", draw: [["personAtLaptop", 200, 280, 1]] },
  { id: "person-stuck", meaning: "a person who is stuck, confused or frustrated and does not know why", draw: [["personAtLaptop", 200, 280, 1, true]] },
  { id: "question", meaning: "a question, something unknown, why does it happen or what is it", draw: [["bigQuestion", 320, 300, 240]] },
  { id: "browser", meaning: "a website or web page in a browser, the internet, online pages", draw: [["browserWindow", 140, 90, 360, 260]] },
  { id: "terminal", meaning: "the command line or terminal: running commands, a shell or a script", draw: [["terminal", 140, 100, 360, 240]] },
  { id: "database", meaning: "data storage: a database that saves, stores and remembers information", draw: [["database", 320, 230, 2.2]] },
  { id: "memory-saved", meaning: "saving something to memory to remember it later, putting it away to keep", draw: [["downArrow", 320, 110, 1.6], ["database", 320, 290, 1.6]] },
  { id: "security", meaning: "security and protection: keeping things safe, guarded and defended", draw: [["shield", 320, 220, 2.6]] },
  { id: "privacy", meaning: "privacy, a password or a key, locked access, encryption, kept secret", draw: [["outline", 220, 120, 200, 200, 24, 6], ["lock", 320, 220, 2.6]] },
  { id: "voice", meaning: "speaking out loud: a voice, a microphone, recording audio or listening", draw: [["microphone", 260, 220, 2.2], ["soundWaves", 370, 200, 1.6, 1]] },
  { id: "speaking-head", meaning: "someone talking, explaining or telling you something in words", draw: [["speakingHead", 260, 170, 1], ["soundWaves", 400, 170, 1.4, 1]] },
  { id: "phone", meaning: "a mobile phone: an app on your phone, a notification or a message on the go", draw: [["phone", 320, 220, 2.4]] },
  { id: "document", meaning: "a document or file: a report, a page of text, reading or writing it", draw: [["documentPage", 320, 220, 2.4]] },
  { id: "notes", meaning: "notes and a list of ideas: writing things down, a summary, key points", draw: [["noteCard", 150, 110, 160, 110, true], ["noteCard", 330, 110, 160, 110], ["noteCard", 150, 240, 160, 110], ["noteCard", 330, 240, 160, 110, true]] },
  { id: "watching", meaning: "watching and monitoring: oversight, keeping an eye on things, supervision", draw: [["watchmanEye", 320, 220, 1.7]] },
  { id: "how-it-works", meaning: "how it works inside: a mechanism, a process, the machinery, settings and configuration", draw: [["gear", 250, 200, 1.6], ["gear", 380, 260, 1.2, "HOT"], ["gear", 400, 140, 0.9]] },
  { id: "cloud", meaning: "the cloud: online services, the internet, remote servers far away", draw: [["cloudShape", 320, 200, 1.7]] },
  { id: "cloud-to-server", meaning: "sending data from the cloud to a server, syncing, uploading and downloading", draw: [["cloudShape", 180, 160, 1.1], ["server", 470, 260, 1.4], ["line", [270, 190, 410, 240], 6, "DIM"]], pulses: [[270, 190, 410, 240]] },
  { id: "server", meaning: "a server or backend: a computer that answers requests, a service running", draw: [["server", 320, 230, 2.2]] },
  { id: "company", meaning: "a company, a business, an organization, an office or an institution", draw: [["building", 320, 220, 2.2]] },
  { id: "search", meaning: "searching and finding: looking for something, investigating, research", draw: [["documentPage", 270, 220, 2], ["magnifier", 370, 200, 1.8]] },
  { id: "done", meaning: "done and correct: success, it works, approved, finished, yes", draw: [["ring", 320, 220, 120, "DIM", 8], ["checkMark", 320, 220, 3, "HOT"]] },
  { id: "wrong", meaning: "wrong or refused: a mistake, not allowed, rejected, no", draw: [["ring", 320, 220, 120, "DIM", 8], ["crossMark", 320, 220, 2.6, "HOT"]] },
  { id: "tests-pass", meaning: "tests pass: a checklist all ticked, verified, checked and proven to work", draw: [["testList", 170, 80, 5]] },
  { id: "tests-fail", meaning: "some tests fail: problems found in a checklist, things still broken", draw: [["testList", 170, 80, 5, [1, 3]]] },
  { id: "growth", meaning: "numbers and growth: statistics, more over time, rising, measuring results", draw: [["barChart", 320, 220, 3]] },
  { id: "time", meaning: "time: how long it takes, a deadline, a schedule, hours and minutes", draw: [["clock", 320, 220, 2, 3, 10]] },
  { id: "calendar", meaning: "a calendar of many days: a year, every day, habits, steady work over time", draw: [["weekGrid", 20, 152]] },
  { id: "conversation", meaning: "a conversation or chat: a message, talking back and forth, a reply", draw: [["speechBubble", 120, 90, 260, 140], ["speechBubble", 300, 230, 220, 110]] },
  { id: "two-people", meaning: "people together: a team, collaboration, two people talking or working together", draw: [["personBust", 220, 250, 2.2], ["personBust", 420, 250, 2.2, "HOT"]] },
  { id: "person", meaning: "a person: someone, a user, a customer, the owner or one human being", draw: [["personBust", 320, 240, 3]] },
  { id: "code", meaning: "code and programming: software, source files, writing a program", draw: [["monitor", 320, 200, 1.6]] },
  { id: "code-lines", meaning: "lines of code in a file: functions, a change to the code, an edit", draw: [["outline", 130, 70, 380, 300, 14, 6], ["codeRows", 160, 100, 320, 16, 15, "DIM"], ["codeRows", 160, 190, 200, 3, 15, "HOT"]] },
  { id: "laptop", meaning: "a laptop or your own computer: working locally on this machine, offline", draw: [["laptopFront", 320, 230, 2.4]] },
  { id: "image", meaning: "a picture: an image, a photo, a screenshot or a drawing", draw: [["imageIcon", 320, 220, 2.6]] },
  { id: "video", meaning: "a video: playback, a recording, watching a clip or a film", draw: [["videoIcon", 320, 220, 2.6]] },
  { id: "carry-context", meaning: "carrying context along: what an agent keeps and takes with it, too much baggage", draw: [["backpack", 320, 230, 1.6, 0.6]] },
  { id: "package", meaning: "a package: sending or delivering something, a bundle, a release shipped", draw: [["parcel", 320, 220, 3.2]] },
  { id: "travel", meaning: "travel or moving: a trip, packing up, going somewhere else, migration", draw: [["suitcase", 320, 230, 2]] },
  { id: "good-news", meaning: "good news and a bright idea: daylight, outside, sunny, a fresh start", draw: [["sun", 320, 220, 2.2]] },
  { id: "stop", meaning: "stop: halt, a hard limit, do not go on, a rule that blocks it", draw: [["stopSign", 320, 220, 130]] },
  { id: "cost", meaning: "cost and usage: how much is spent, a meter, a budget, the price", draw: [["meter", 120, 160, 400, 0.35], ["meter", 120, 260, 400, 0.85, "HOT"]] },
  { id: "full", meaning: "filling up to capacity: the context window is full, running out of room", draw: [["contextBox", 200, 60, 240, 320, 0.9, "HOT"]] },
  { id: "chaos", meaning: "chaos and noise: a mess, confusing information, too much to read", draw: [["noise", 60, 60, 520, 320, 0.4]] },
  { id: "goal", meaning: "the goal and the main point: a target, focus, what it is all for", draw: [["ring", 320, 220, 150, "DIM", 8], ["ring", 320, 220, 95, "DIM", 8], ["ring", 320, 220, 40, "HOT", 10]] },
  { id: "network", meaning: "a network of connections: parts linked together, nodes and links, a graph", draw: [["line", [160, 140, 320, 100, 480, 160, 420, 320, 240, 320, 160, 140], 5, "DIM"], ["line", [320, 100, 320, 220, 420, 320], 5, "DIM"], ["ring", 160, 140, 18, "HOT"], ["ring", 320, 100, 18, "HOT"], ["ring", 480, 160, 18, "HOT"], ["ring", 420, 320, 18, "HOT"], ["ring", 240, 320, 18, "HOT"], ["ring", 320, 220, 22, "HOT"]] },
  { id: "steps", meaning: "steps in order: a pipeline, a process from start to finish, one thing after another", draw: [["box", 70, 180, 120, 80, 14, "DIM"], ["box", 260, 180, 120, 80, 14, "DIM"], ["box", 450, 180, 120, 80, 14, "HOT"], ["line", [195, 220, 255, 220], 6, "DIM"], ["line", [385, 220, 445, 220], 6, "DIM"]], pulses: [[195, 220, 255, 220], [385, 220, 445, 220]] },
  { id: "compare", meaning: "comparing two options: this versus that, a choice between two, which is bigger", draw: [["box", 180, 200, 110, 160, 12, "DIM"], ["box", 350, 90, 110, 270, 12, "HOT"], ["line", [140, 370, 500, 370], 6, "DIM"]] },
  { id: "layers", meaning: "layers stacked on each other: levels, a structure built on top of another", draw: [["box", 170, 110, 300, 50, 10, "HOT"], ["box", 150, 185, 340, 50, 10, "DIM"], ["box", 130, 260, 380, 50, 10, "DIM"]] },
  { id: "one-in-many", meaning: "picking the one that matters out of many: a choice, the right one, filtering", draw: [["noise", 60, 80, 220, 280, 0.35], ["line", [300, 220, 380, 220], 6, "DIM"], ["ring", 470, 220, 60, "HOT", 8], ["checkMark", 470, 220, 1.2, "HOT"]] },
];

const BY_ID = new Map(EXPLAIN_SCENES.map((s) => [s.id, s]));

/** The scene named `id`; an id no longer in the library (an older card) shows the first scene. */
export const sceneById = (id: string): ExplainScene => BY_ID.get(id) ?? EXPLAIN_SCENES[0];

/** Paints a scene's drawings onto `c`, the mask the dot field samples. */
export function paintScene(scene: ExplainScene, c: CanvasRenderingContext2D): void {
  for (const entry of scene.draw) runDrawing(c, entry);
}
