// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import type { ApprovalDecision } from "../../../integrations/harness/core/types";
import type { OwnerCard } from "../../memory/model/ownerConsole";
import type { UserQuestion, UserQuestionOption, UserQuestionReply } from "../../sessions/model/userQuestion";
import type { WorkState } from "../../voice/ui/blob/WorkBlob";
import type { Said } from "../../voice/model/gestures";

/*
 * The floating bar Watchman minimizes to (src-tauri/src/minibar.rs). A
 * workspace window going to the bar: `hooks/useMinimizeToBar.ts`. The bar's
 * own page: `ui/MiniBar.tsx`. The setting: Settings › General.
 */

const ENABLED_KEY = "watchman.minimizeToBar";
/** The bar's bottom-centre point; it stays put while popups grow the bar upward. */
const POSITION_KEY = "watchman.minibarAnchor";
export const MINIMIZE_TO_BAR_CHANGE_EVENT = "watchman:minimize-to-bar-change";

/** The workspace window's status for the bar, and the bar asking for it on load. */
export const MINIBAR_STATUS_EVENT = "minibar:status";
export const MINIBAR_HELLO_EVENT = "minibar:hello";

/** The bar's answers to its popups, applied by the workspace window that sent them. */
export const MINIBAR_ANSWER_EVENT = "minibar:answer";

/**
 * Voice mode on the bar (`hooks/useVoiceOnBar.ts`, from voice/ui/VoiceMode.tsx):
 * its state (null once it ends), the voice level while it moves, and the bar's
 * buttons back.
 */
export const MINIBAR_VOICE_EVENT = "minibar:voice";
export const MINIBAR_VOICE_LEVEL_EVENT = "minibar:voice-level";
export const MINIBAR_VOICE_COMMAND_EVENT = "minibar:voice-command";

export type BarVoice = {
  state: WorkState;
  /** What it is doing, in words, for a screen reader. */
  status: string;
  muted: boolean;
  /** Said "stop": listening, what is heard is thrown away; the red circle on the mic. */
  stopped?: boolean;
  /** The character has left ("sleep", or idle): only the buttons stand. */
  asleep?: boolean;
  /** A reply is being spoken: a tap on the blob interrupts it. */
  speaking: boolean;
  /** True while the user is speaking / transcribing. */
  userSpeaking?: boolean;
  /** True when Uma is asking a question or awaiting confirmation. */
  asking?: boolean;
  /** True on interrupt / error / surprise wake. */
  startled?: boolean;
  /** True when idle for a long time. */
  longIdle?: boolean;
  /** The reply last spoken, by id: the character on the bar gestures by its words too (voice/model/gestures.ts). */
  said?: Said | null;
};

export type BarVoiceCommand = "toggle-mic" | "end" | "interrupt";

/** A session's approval or question waiting on the owner (`hooks/useMinimizeToBar.ts`). */
export type BarAsk = {
  key: string;
  sessionId: string;
  requestId: number;
  kind: "approval" | "question";
  /** The session's title. */
  session: string;
  /** What it asks: the tool to approve, or the question. */
  text: string;
  /** The command or the rest of the request, when there is more than `text`. */
  detail?: string;
  /** A question with one single-choice part: its options, each answered in one tap. */
  options?: UserQuestionOption[];
  /**
   * The whole ask of a question, every part with its options: the bar shows the same form as the
   * popup card and the transcript (`sessions/ui/QuestionForm.tsx`) when it is more than one tap.
   */
  questions?: UserQuestion[];
};

/** One of Incord's decision cards, and whether the proxy watches its project (`IncordCardToasts.tsx`). */
export type BarCard = { card: OwnerCard; proxyWatching: boolean };

/** The proxy answered or asked the owner something. */
export type BarReply = { id: string; title: string; body: string };

/**
 * One agent a pet on the bar stands for (`ui/BarPet.tsx`): at work, waiting on
 * the owner, or just done (the owner, 2026-10-29: "one pet per worker, task
 * done, needs your permission"). Built by `hooks/useMinimizeToBar.ts`.
 */
export type BarAgent = {
  id: string;
  title: string;
  /** What it is doing, in `sessionDoing`'s words ("Thinking", "Editing", "Waiting for you"…). */
  doing: string;
  /** Its turn just ended: shown for a few seconds (`BAR_DONE_MS`), then dropped. */
  done: boolean;
};

/** The most pets the bar draws: its track has room for these. */
export const BAR_PETS_MAX = 4;

/**
 * The bar's pets: Watchman's own agents (`MinibarStatus.agents`) and the Claude
 * Code sessions at work outside it (`agentsLive`), each named by its project
 * folder. The bar counted the outside ones in "N working" but gave them no pet,
 * so with agents running in a terminal or an editor the one pet just ran (the
 * owner, 2026-10-29: "the pet still does one thing, running, nothing else").
 */
export function barPets(own: readonly BarAgent[], outside: readonly LiveAgent[]): BarAgent[] {
  const folder = (agent: LiveAgent) =>
    agent.cwd.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || (agent.harness === "codex" ? "Codex" : "Claude Code");
  const theirs = outside
    .filter((agent) => !own.some((a) => a.id === agent.sessionId))
    .map((agent) => ({ id: agent.sessionId, title: folder(agent), doing: agent.doing || "Thinking", done: false }));
  return [...own, ...theirs].slice(0, BAR_PETS_MAX);
}

export type MinibarStatus = {
  /** Sessions with a turn running. */
  working: number;
  /** Each agent at work, waiting on the owner or just done, one pet each. */
  agents: BarAgent[];
  /** What the busy session is doing now ("Thinking", "Editing"…), when one is; "" otherwise. */
  doing: string;
  /** Claude's ids for the sessions Watchman runs, left out of `agentsLive` so none counts twice. */
  own: string[];
  /** A question or an approval is waiting on the owner. */
  attention: boolean;
  /** What pops up above the bar: the sessions' asks, Incord's cards and the proxy's replies. */
  asks: BarAsk[];
  cards: BarCard[];
  replies: BarReply[];
};

export type MinibarAnswer =
  | { kind: "approval"; sessionId: string; requestId: number; decision: ApprovalDecision }
  | { kind: "question"; sessionId: string; requestId: number; optionId: string }
  /** The whole ask answered in the form on the bar, every part at once. */
  | { kind: "question-reply"; sessionId: string; requestId: number; reply: UserQuestionReply }
  /** A card the bar answered with the engine itself: the workspace drops it and reloads. */
  | { kind: "card-done"; token: string }
  | { kind: "reply-dismissed"; id: string };

/**
 * A Claude Code or Codex session at work outside Watchman, in a terminal or an editor (src-tauri/src/agents_live.rs,
 * agents_live_codex.rs). `harness` is absent from an older backend, which reads Claude Code only.
 */
export type LiveAgent = { sessionId: string; cwd: string; doing: string; harness?: "claude" | "codex" };

/** The Claude Code and Codex sessions at work outside Watchman, but for `skip` (Watchman's own). */
export async function agentsLive(skip: string[]): Promise<LiveAgent[]> {
  const agents = await invoke<unknown>("agents_live", { skip });
  // Anything but a list (an older backend, a mock) is no agents, never a broken bar.
  return Array.isArray(agents) ? (agents as LiveAgent[]) : [];
}

/**
 * The bar's word beside its name: voice mode at work (listening aside) says
 * what it is doing; then one busy agent — a session in Watchman or a Claude
 * Code chat outside it (`outside`) — what it is doing, several how many; voice
 * mode at rest says it is listening; nothing at all, idle.
 */
export function barLabel(
  status: Pick<MinibarStatus, "working" | "doing">,
  voice: BarVoice | null,
  outside: readonly LiveAgent[] = [],
): string {
  // "Speaking — tap to interrupt": the blob itself says the rest.
  const said = voice?.status.split(" — ")[0]?.trim() ?? "";
  if (voice && voice.state !== "idle" && said) return said;
  const working = status.working + outside.length;
  if (working === 1) return (status.working === 1 ? status.doing : outside[0]?.doing) || "Working";
  if (working > 1) return `${working} working`;
  return said || "Idle";
}

/** On by default, the same on every desktop system (Windows and macOS). */
export function loadMinimizeToBar(): boolean {
  try {
    const raw = localStorage.getItem(ENABLED_KEY);
    return raw == null ? true : raw === "1";
  } catch {
    return true;
  }
}

export function saveMinimizeToBar(value: boolean) {
  try {
    localStorage.setItem(ENABLED_KEY, value ? "1" : "0");
  } catch {
    // Storage unavailable: the choice lasts for this run only.
  }
  window.dispatchEvent(new Event(MINIMIZE_TO_BAR_CHANGE_EVENT));
}

/** Where the owner last left the bar (its bottom centre, physical px); null until they move it. */
export function loadBarPosition(): { x: number; y: number } | null {
  try {
    const raw = JSON.parse(localStorage.getItem(POSITION_KEY) ?? "null") as { x?: unknown; y?: unknown } | null;
    return raw && Number.isFinite(raw.x) && Number.isFinite(raw.y) ? { x: Number(raw.x), y: Number(raw.y) } : null;
  } catch {
    return null;
  }
}

export function saveBarPosition(x: number, y: number) {
  try {
    localStorage.setItem(POSITION_KEY, JSON.stringify({ x: Math.round(x), y: Math.round(y) }));
  } catch {
    // Storage unavailable: the bar opens at its default place next time.
  }
}

/** Hides the calling workspace window and shows the bar where it was left. */
export function goToBar(): Promise<void> {
  const at = loadBarPosition();
  return invoke("minibar_show", { x: at?.x ?? null, y: at?.y ?? null });
}

/**
 * Sent to a workspace window when the owner asks to minimize it with the bar on (the
 * yellow button, Cmd-M, Window > Minimize: `src-tauri/src/minibar.rs`): the window goes
 * to the bar at once instead of making a trip to the Dock first.
 */
export const MINIBAR_MINIMIZE_EVENT = "minibar:minimize";

/** Tells the app whether the bar is on, so a minimize request is answered by the bar or by a normal minimize. */
export function syncMinimizeToBar(): void {
  try {
    void Promise.resolve(invoke("minibar_set_enabled", { on: loadMinimizeToBar() })).catch(() => undefined);
  } catch {
    // No app to tell (a test, or a page outside Watchman).
  }
}

/** Brings the workspace back and closes the bar. */
export function restoreFromBar(): Promise<void> {
  return invoke("minibar_restore");
}

/** Sizes the bar's window to its content (logical px); it grows upward from the pill. */
export function fitBar(width: number, height: number): Promise<void> {
  return invoke("minibar_fit", { width, height });
}
