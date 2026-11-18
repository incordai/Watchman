// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { WorkPhase } from "./agentActivity";

/*
 * What the character says on its own, by the clock: how a long turn is going,
 * and, when nothing runs for a long while, that it is bored, and then it walks
 * away. Asked every few seconds by VoiceMode.tsx (`COMPANION_TICK_MS`); nothing
 * here plays a sound. Every line stays true: a working line says the agent is
 * at work, and names a phase only when `phase` (agentActivity.ts, from a tool
 * really running) says so. No line says anything passed, worked or is done.
 */

export const COMPANION_TICK_MS = 5_000;

/** How long the agent has been working when each working line is due. */
export const WORKING_BRIEF_MS = 90_000;
export const WORKING_LONG_MS = 4 * 60_000;
export const WORKING_VERY_LONG_MS = 8 * 60_000;
/** After the last of those, one more this often. */
export const WORKING_REPEAT_MS = 6 * 60_000;
/** Speech this recent means the owner is hearing how it goes: no line on top of it. */
export const WORKING_QUIET_AFTER_SPEECH_MS = 45_000;

/** Nothing running this long: the character says it is bored, once. */
export const IDLE_LINE_AFTER_MS = 5 * 60_000;
/** Nothing further this long after that: it leaves, as "sleep" does. */
export const IDLE_LEAVE_AFTER_MS = 2 * 60_000;

const after = (name: string) => (name ? `, ${name}` : "");

const WORKING_BRIEF: ((name: string) => string)[] = [
  () => "The agent is still working on it.",
  () => "Still on it. I'll tell you how it goes.",
  (n) => `The agent is at work${after(n)}. It hasn't finished yet.`,
];
const WORKING_LONG: ((name: string) => string)[] = [
  () => "This one is taking a while. The agent is still working.",
  () => "It's a long task, and the agent is still at it.",
  (n) => `Still going${after(n)}. A long task takes time.`,
];
const WORKING_VERY_LONG: ((name: string) => string)[] = [
  (n) => `I know it's been long${after(n)}. The agent is still working, the task is long and it needs testing to make sure there's no bug.`,
  (n) => `It's been a while${after(n)}. The agent is taking its time on this one.`,
  (n) => `Sorry for the wait${after(n)}. It's a long task and the agent is still on it.`,
];
const WORKING_PHASE: Record<WorkPhase, readonly string[]> = {
  testing: ["The agent is running tests now.", "Tests are running. It takes as long as it takes."],
  reading: ["The agent is reading through the files.", "It's reading the code right now."],
  editing: ["The agent is editing files now.", "It's making changes in the files."],
  searching: ["The agent is searching through the project.", "It's looking for something in the code."],
  web: ["The agent is looking something up on the web.", "It's checking something online."],
  command: ["The agent is running a command.", "It's waiting on a command to finish."],
  helper: ["A helper agent is working on part of this.", "A helper agent is on a piece of it now."],
  shipping: ["The agent is committing its work.", "It's saving its work to the repository."],
  queued: [
    "The agent's run is waiting in the queue. Another agent is using the machine, and this one runs right after it.",
    "It's waiting its turn: another agent's build is running, and this one runs by itself after it.",
  ],
  background: [
    "The agent is waiting for a background job to finish.",
    "A job is running in the background, and the agent waits for its result.",
  ],
  compacting: [
    "I'm compacting this conversation in the background, so each next step costs less.",
    "The conversation is being compacted in the background. Your next message goes right after.",
  ],
};

const IDLE: ((name: string) => string)[] = [
  (n) => `It's boring to just sit idle${after(n)}. If you are not working, let me walk away, it can save some of your system resources.`,
  (n) => `Nothing's running${after(n)}, and I'm just standing here. If you're not working, I'll walk away and save some system resources.`,
  (n) => `It's quiet here${after(n)}. If you don't need me, I'll step away to save your system some resources.`,
];

/** Every line that can be said while the agent works, for `name`: for the test that none claims a result. */
export function allWorkingLines(name: string): string[] {
  return [
    ...[...WORKING_BRIEF, ...WORKING_LONG, ...WORKING_VERY_LONG].map((line) => line(name)),
    ...Object.values(WORKING_PHASE).flat(),
  ];
}

export function allIdleLines(name: string): string[] {
  return IDLE.map((line) => line(name));
}

export type CompanionInputs = {
  now: number;
  /** A turn is running, and how long for. */
  busy: boolean;
  busyFor: number;
  /** The phase a running tool shows, when known. */
  phase: WorkPhase | null;
  /** The agent waits on the owner's approval: not "working". */
  waitingOnOwner: boolean;
  /** A chat mode question is being answered. */
  answeringAside: boolean;
  speaking: boolean;
  /** The owner is talking, or has words on the way. */
  ownerTalking: boolean;
  /** Something is being made ready or waits to be said. */
  speechPending: boolean;
  /** The character has already left. */
  asleep: boolean;
  /** The owner's first name from their profile; "" for none. */
  name: string;
};

export function createCompanion(options: {
  say: (line: string) => void;
  leave: () => void;
  random?: () => number;
}) {
  const random = options.random ?? Math.random;
  let lastActivity: number | null = null;
  let idleSaidAt: number | null = null;
  let left = false;
  let lastIdle = "";
  let lastSpeech = -Infinity;
  let nextWorkingAt = WORKING_BRIEF_MS;
  let lastWorking = "";

  /** One of `lines`, not the one last said. */
  const pick = (lines: readonly string[], last: string) => {
    const fresh = lines.filter((line) => line !== last);
    const from = fresh.length ? fresh : lines;
    return from[Math.min(from.length - 1, Math.floor(random() * from.length))]!;
  };

  const workingLine = (input: CompanionInputs) => {
    const stage =
      input.busyFor >= WORKING_VERY_LONG_MS ? WORKING_VERY_LONG : input.busyFor >= WORKING_LONG_MS ? WORKING_LONG : WORKING_BRIEF;
    const lines = input.phase ? WORKING_PHASE[input.phase] : stage.map((line) => line(input.name));
    return pick(lines, lastWorking);
  };

  const advance = (busyFor: number) => {
    for (const at of [WORKING_BRIEF_MS, WORKING_LONG_MS, WORKING_VERY_LONG_MS]) {
      if (busyFor < at) {
        nextWorkingAt = at;
        return;
      }
    }
    nextWorkingAt = busyFor + WORKING_REPEAT_MS;
  };

  const tickWorking = (input: CompanionInputs) => {
    if (input.waitingOnOwner || input.answeringAside || input.ownerTalking || input.speechPending) return;
    if (input.busyFor < nextWorkingAt || input.now - lastSpeech < WORKING_QUIET_AFTER_SPEECH_MS) return;
    const line = workingLine(input);
    lastWorking = line;
    advance(input.busyFor);
    options.say(line);
  };

  return {
    tick(input: CompanionInputs) {
      if (input.speaking) lastSpeech = input.now;
      if (input.busy) {
        lastActivity = input.now;
        idleSaidAt = null;
        left = false;
        if (!input.speaking) tickWorking(input);
        return;
      }
      nextWorkingAt = WORKING_BRIEF_MS;
      lastWorking = "";
      if (input.ownerTalking || input.answeringAside || lastActivity === null) {
        lastActivity = input.now;
        idleSaidAt = null;
        left = false;
        return;
      }
      if (input.asleep) return;
      if (input.speaking || input.speechPending) {
        // Counted from when it stops talking, its own idle line included.
        if (idleSaidAt === null) lastActivity = input.now;
        else idleSaidAt = input.now;
        return;
      }
      if (idleSaidAt === null) {
        if (input.now - lastActivity < IDLE_LINE_AFTER_MS) return;
        idleSaidAt = input.now;
        const line = pick(
          IDLE.map((make) => make(input.name)),
          lastIdle,
        );
        lastIdle = line;
        options.say(line);
        return;
      }
      if (!left && input.now - idleSaidAt >= IDLE_LEAVE_AFTER_MS) {
        left = true;
        options.leave();
      }
    },
    /** The owner did something (a command, a tap): the quiet starts again. */
    activity(now = Date.now()) {
      lastActivity = now;
      idleSaidAt = null;
      left = false;
    },
  };
}
