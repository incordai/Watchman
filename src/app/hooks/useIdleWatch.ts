// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, type MutableRefObject } from "react";
import type { HarnessEvent } from "../../integrations/harness";
import { fetchProxyConfig, watchesAgent } from "../../features/memory/model/proxy";
import {
  MAX_RESUMES,
  newlySilent,
  RESUME_DELAY_MS,
  resumeVerdict,
  SILENT_MS,
  SILENT_WAITING_MS,
  type Progress,
  type ResumeLog,
} from "../../features/sessions/model/agentWatch";
import { CONTINUE_PROMPT } from "../../features/sessions/model/inFlight";
import { clearError, reportError, reportInfo } from "../../features/notifications/model/errorNotices";
import { sessionDisplayTitle, type Session } from "../../features/sessions/model/session";
import { isWebClient } from "../../platform/web/mode";
import type { Submit } from "../workspaceSubmit";

/*
 * THE IDLE WATCH (`agentWatch.ts`), for the workspace (`App.tsx` Workspace),
 * in projects whose proxy brief has it on; the switch is read when it is
 * needed, as the Proxy editor may change it.
 */

export type IdleWatchInput = {
  sessionsRef: MutableRefObject<Session[]>;
  /** Set here; called by onSubmit's failure path when an agent's process dies mid-turn. */
  deadAgentResume: MutableRefObject<(sessionId: string, reason: string) => void>;
  agentResumes: MutableRefObject<ResumeLog>;
  enqueueHarnessEvent: (sessionId: string, event: HarnessEvent) => void;
  flushHarnessEvents: () => void;
  /** The workspace's own send, so a resume can say it is Watchman's, not the owner's (`origin`). */
  onSubmit: (...args: Parameters<Submit>) => unknown;
};

/** A session the watch acts on: settled, with an agent conversation, in a working copy that still exists. */
const watched = (session: Session | undefined): session is Session =>
  !!session && !session.busy && !!session.providerSessionId && !session.worktreeRemoved;

/**
 * An agent whose process died mid-turn is resumed, a bounded number of times
 * (`resumeVerdict`), each said in the chat; past the bound it is left stopped
 * and the owner is told.
 */
function resumeDeadAgent(input: IdleWatchInput, sessionId: string, reason: string) {
  window.setTimeout(() => {
    void (async () => {
      const session = input.sessionsRef.current.find((entry) => entry.id === sessionId);
      if (!watched(session)) return;
      const config = await fetchProxyConfig().catch(() => null);
      if (!config || !watchesAgent(config, [session.memoryLink?.project, session.cwd])) return;
      // The owner may have typed meanwhile; their turn wins.
      if (!watched(input.sessionsRef.current.find((entry) => entry.id === sessionId))) return;
      const verdict = resumeVerdict(input.agentResumes.current, sessionId, Date.now());
      if (!verdict.resume) {
        reportError(
          `agent-died:${sessionId}`,
          "An agent keeps stopping mid-turn",
          {
            say: `It stopped again after ${verdict.attempts} restarts in 30 minutes, so Watchman left it stopped. Send it a message to continue.`,
            details: String(reason),
          },
        );
        return;
      }
      input.enqueueHarnessEvent(sessionId, {
        type: "status",
        text: `The agent stopped mid-turn (${reason}). Resuming it: attempt ${verdict.attempt} of ${MAX_RESUMES}.`,
      });
      input.flushHarnessEvents();
      input.onSubmit(sessionId, CONTINUE_PROMPT, [], { origin: "automated:resume" });
    })();
  }, RESUME_DELAY_MS);
}

/** Say that a watched session has gone quiet: waiting on its background tasks, or with nothing new. */
function reportSilent(silent: Session[]) {
  void fetchProxyConfig().then(
    (config) => {
      for (const session of silent) {
        if (!watchesAgent(config, [session.memoryLink?.project, session.cwd])) continue;
        const waiting = session.backgroundTasks ?? [];
        reportInfo(
          `agent-silent:${session.id}`,
          `"${sessionDisplayTitle(session.title, session.harness)}" has been quiet for ${(waiting.length ? SILENT_WAITING_MS : SILENT_MS) / 60_000} minutes`,
          waiting.length
            ? `Its turn is waiting on ${waiting.join(", ")}.`
            : "Its turn is still running, but nothing new has arrived.",
        );
      }
    },
    () => undefined,
  );
}

/**
 * The idle watch: a dead agent resumed (`deadAgentResume`), and a running
 * turn that shows nothing new for too long said, once per silence, on the
 * desktop that runs it; the notice goes when it moves again.
 */
export function useIdleWatch(input: IdleWatchInput): void {
  input.deadAgentResume.current = (sessionId: string, reason: string) => resumeDeadAgent(input, sessionId, reason);
  const { sessionsRef } = input;
  useEffect(() => {
    if (isWebClient()) return;
    const progress: Progress = new Map();
    const timer = window.setInterval(() => {
      const { silent, recovered } = newlySilent(progress, sessionsRef.current, Date.now());
      for (const id of recovered) clearError(`agent-silent:${id}`);
      if (silent.length) reportSilent(silent);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);
}
