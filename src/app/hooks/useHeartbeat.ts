// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useSyncExternalStore, type MutableRefObject } from "react";
import { triggerCentralHeartbeat } from "../../features/chat/model/inagentClient";
import { fetchDecidedCards } from "../../features/memory/model/ownerConsole";
import { orchestrator } from "../../features/orchestration/model/orchestrator";
import { pendingApprovalForSession } from "../../features/notifications/model/approvalToast";
import { reportInfo } from "../../features/notifications/model/errorNotices";
import {
  noteRoadmapContinue,
  roadmapContinuedAt,
  roadmapTurnEnd,
} from "../../features/projects/model/roadmapFlow";
import {
  loadHeartbeatMinutes,
  loadRoadmapContinuation,
  subscribeAgentSettings,
} from "../../features/settings/model/agentSettings";
import {
  availableAutoLaunchSlots,
  refreshSubagentLimit,
} from "../../features/settings/model/subagentLimit";
import {
  HEARTBEAT_ORIGIN,
  heartbeatBeat,
  newBeatMemory,
  raiseStallCard,
  summarizeUncommittedCode,
  type BeatAction,
  type BeatFacts,
  type BeatMemory,
} from "../../features/sessions/model/heartbeat";
import { sessionWorkCwd, type Session } from "../../features/sessions/model/session";
import { gitDiffFiles } from "../../platform/tauri/fs";
import { isWebClient } from "../../platform/web/mode";
import { lastAssistantTextInTurn } from "../workspaceSessionModel";
import type { Submit } from "../workspaceSubmit";

/*
 * THE AGENT HEARTBEAT, for the workspace (`App.tsx` Workspace; the rules are in
 * `features/sessions/model/heartbeat.ts`). Every N minutes (Settings › Agents) one beat looks at every
 * live session, sends each idle one with work left its one automated nudge, and raises an owner card
 * for one that has not moved over two beats. A changed interval starts the timer again; 0 turns it off.
 * Only the desktop window beats: the phone sends nothing on its own.
 */

export type HeartbeatInput = {
  sessionsRef: MutableRefObject<Session[]>;
  /** The workspace's own send, so the nudge says it is Watchman's, not the owner's (`origin`). */
  onSubmit: (...args: Parameters<Submit>) => unknown;
};

/** True when an active orchestration run has workers executing right now and none waiting on an approval/question. */
export function hasActiveWorkersRunning(
  sessionId: string,
  sessions?: readonly Session[],
): boolean {
  const run = orchestrator.activeRun(sessionId);
  if (!run) return false;
  const running = run.tasks.filter((task) => task.status === "running");
  if (!running.length) return false;
  if (!sessions) return true;
  const anyNeedsInput = running.some((task) => {
    const worker = sessions.find((entry) => entry.id === task.sessionId);
    return Boolean(worker && pendingApprovalForSession(worker));
  });
  return !anyNeedsInput;
}

/**
 * What a beat needs from the world, apart from the sessions: the engine's cards, roadmap answers, and what waits on
 * each orchestration lead (`orchestrator.awaitingLead`, null when the engine cannot be asked or workers are actively
 * running). Called by [`useHeartbeat`] once per beat; sibling: [`carryOut`].
 */
export function liveBeatFacts(
  minutes: number,
  openedAt: number,
  cards: BeatFacts["cards"],
  sessions?: readonly Session[],
): BeatFacts {
  return {
    now: Date.now(),
    minutes,
    openedAt,
    cards,
    continuation: loadRoadmapContinuation(),
    roadmap: (session) => {
      if (orchestrator.activeRun(session.id)) return Promise.resolve(null);
      return roadmapTurnEnd(
        sessionWorkCwd(session),
        session.id,
        lastAssistantTextInTurn(session),
        !session.orchestrationLeadId && Boolean(orchestrator.run(session.id)),
      ).catch(() => null);
    },
    continuedAt: roadmapContinuedAt,
    awaitingLead: (session) => {
      if (hasActiveWorkersRunning(session.id, sessions)) return Promise.resolve(null);
      return orchestrator.awaitingLead(session.id).catch(() => null);
    },
    uncommitted: (session) => {
      if (orchestrator.activeRun(session.id)) return Promise.resolve(null);
      const workCwd = sessionWorkCwd(session);
      // Watchman's isolated `chat-workspace` is never a user code repo — never nag about uncommitted files there.
      if (/[\\/]chat-workspace(?:[\\/]|$)/i.test(workCwd)) return Promise.resolve(null);
      return gitDiffFiles(workCwd)
        .then(summarizeUncommittedCode)
        .catch(() => null);
    },
  };
}

/**
 * Carries out one beat's actions: each nudge only if its session is still idle (the owner may have
 * typed meanwhile, and their turn wins), each card on the engine, or as a notice here when the engine
 * declines it.
 */
export async function carryOut(
  actions: readonly BeatAction[],
  sessions: () => readonly Session[],
  send: HeartbeatInput["onSubmit"],
  raise: typeof raiseStallCard = raiseStallCard,
): Promise<void> {
  let slots = availableAutoLaunchSlots(sessions());
  for (const action of actions) {
    if (action.kind === "nudge") {
      if (slots <= 0) continue;
      const session = sessions().find((entry) => entry.id === action.sessionId);
      if (!session || session.busy) continue;
      if (action.reasons.some((reason) => reason.kind === "roadmap")) noteRoadmapContinue(session.id);
      slots -= 1;
      send(session.id, action.prompt, [], { origin: HEARTBEAT_ORIGIN });
      continue;
    }
    const raised = await raise(action.card).catch((error: unknown) => ({
      declined: error instanceof Error ? error.message : String(error),
    }));
    if ("declined" in raised) reportInfo(`heartbeat:${action.sessionId}`, action.card.title, action.card.detail);
  }
}

export function useHeartbeat(input: HeartbeatInput): void {
  const minutes = useSyncExternalStore(subscribeAgentSettings, loadHeartbeatMinutes);
  const memory = useRef<BeatMemory>(newBeatMemory());
  const openedAt = useRef(Date.now());
  const inputRef = useRef(input);
  inputRef.current = input;
  useEffect(() => {
    if (isWebClient() || minutes <= 0) return;
    let running = false;
    const beat = async () => {
      if (running) return;
      running = true;
      try {
        await refreshSubagentLimit();
        const sessions = () => inputRef.current.sessionsRef.current;
        const cards = await fetchDecidedCards().catch(() => []);
        const actions = await heartbeatBeat(
          memory.current,
          sessions(),
          liveBeatFacts(minutes, openedAt.current, cards, sessions()),
        );
        await carryOut(actions, sessions, (...args) => inputRef.current.onSubmit(...args));
        // Piggyback the centralized Inagent personal/email/outreach/DNA/social scheduler tick onto
        // this single Watchman heartbeat (Settings › Agents) instead of running duplicate timers.
        void triggerCentralHeartbeat().catch(() => undefined);
      } finally {
        running = false;
      }
    };
    const timer = window.setInterval(() => {
      beat().catch(() => undefined);
    }, minutes * 60_000);
    return () => window.clearInterval(timer);
  }, [minutes]);
}
