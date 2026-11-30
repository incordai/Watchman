// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import {
  applyHarnessEvent,
  canCompactHarnessContext,
  compactHarnessContext,
  isLiveHarness,
  type HarnessEvent,
} from "../../integrations/harness";
import {
  HARNESS_TITLE,
  formatSessionTitle,
  newSession,
  sessionDisplayTitle,
  sessionWorkCwd,
  type Block,
  type ModelTarget,
  type Session,
} from "../../features/sessions/model/session";
import { mergeModelSettings, resolveModel } from "../../features/sessions/model/models";
import {
  appendReadyHandoff,
  buildHandoffComposerCard,
  HANDOFF_TITLE,
  isPreparingHandoff,
  sessionThroughTurn,
  shouldAskOutgoingAgent,
} from "../../features/sessions/model/handoff";
import { requestOutgoingHandoff } from "../../features/sessions/model/handoffTurn";
import {
  writeMemoryHandoff,
  type MemoryHandoffWrite,
} from "../../features/sessions/model/memoryHandoff";
import { inheritedMemoryLink } from "../../features/sessions/model/sessionMemory";
import {
  harnessForTurn,
  turnEditedFiles,
  turnUserRequest,
} from "../../features/sessions/model/secondOpinion";
import { CONTINUE_PROMPT, canAutoContinue } from "../../features/sessions/model/inFlight";
import { replaceInFlightSessions } from "../../features/sessions/data/sessionStore";
import {
  availableAutoLaunchSlots,
  cachedSubagentLimit,
  fetchSubagentLimit,
  SUBAGENT_LIMIT_DEFAULT,
} from "../../features/settings/model/subagentLimit";
import { isWebClient } from "../../platform/web/mode";
import { projectName } from "../../shared/lib/paths";
import {
  selectedProviderAccountId,
  supportsProviderAccounts,
} from "../../features/providers/model/providerAccounts";
import { syncDockBadge } from "../../features/notifications/model/dockBadge";
import { appLog } from "../../shared/appLog";
import { cacheSavingUsd, guardStatement } from "../../features/sessions/model/cacheGuard";
import type { useSessionLaunch } from "./useSessionLaunch";

/*
 * HANDOFF AND COMPACTION (`App.tsx` Workspace): handing a turn to another
 * agent opens a new session beside the source, whose idle agent first writes
 * its handoff into memory (`memoryHandoff.ts`; the new session's first turn
 * awaits it through `handoffWrites`, `useSubmitSession.ts`); compacting a
 * session's context saves its handoff first, then compacts. Sessions left
 * mid-turn by a reload are continued once (`inFlight.ts` canAutoContinue).
 * The cache guard (`useCacheGuard.ts`) compacts through `compactRef`.
 */

export type HandoffAndCompactInput = {
  sessions: Session[];
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  turnGen: MutableRefObject<Map<string, number>>;
  handoffWrites: MutableRefObject<Map<string, Promise<MemoryHandoffWrite>>>;
  enqueueHarnessEvent: (sessionId: string, event: HarnessEvent) => void;
  flushHarnessEvents: () => void;
  openSessionBeside: (
    sourceId: string,
    session: Session,
    cwd: string,
    focusComposer?: boolean,
  ) => void;
  onSubmit: ReturnType<typeof useSessionLaunch>["onSubmit"];
};

type CompactOptions = {
  handoffTried?: boolean;
  away?: boolean;
  modelChange?: boolean;
};

function startOutgoingHandoffSave(
  ctx: Pick<
    HandoffAndCompactInput,
    "sessionsRef" | "setSessions" | "turnGen" | "handoffWrites" | "enqueueHarnessEvent" | "flushHarnessEvents"
  >,
  source: Session,
  sourceId: string,
  targetSessionId: string,
  targetHarness: Session["harness"],
  cwd: string,
): void {
  const gen = (ctx.turnGen.current.get(sourceId) ?? 0) + 1;
  ctx.turnGen.current.set(sourceId, gen);
  const setSourceBusy = (busy: boolean) => {
    const next = ctx.sessionsRef.current.map((entry) =>
      entry.id === sourceId ? { ...entry, busy } : entry,
    );
    ctx.sessionsRef.current = next;
    syncDockBadge(next);
    ctx.setSessions(next);
  };
  ctx.enqueueHarnessEvent(sourceId, {
    type: "status",
    text: `Saving a handoff to memory for ${HARNESS_TITLE[targetHarness]}…`,
  });
  ctx.flushHarnessEvents();
  setSourceBusy(true);
  const providerAccountId = supportsProviderAccounts(source.harness)
    ? (source.providerAccountId ?? selectedProviderAccountId(source.harness, source.cwd))
    : undefined;
  ctx.handoffWrites.current.set(
    targetSessionId,
    writeMemoryHandoff({
      cwd: source.cwd,
      occasion: "session",
      providerSessionId: source.providerSessionId,
      ask: (prompt) =>
        requestOutgoingHandoff({
          harness: source.harness,
          sessionId: sourceId,
          cwd,
          model: source.model,
          modelSettings: source.modelSettings,
          providerAccountId,
          prompt,
        }),
      current: () => ctx.turnGen.current.get(sourceId) === gen,
    }).then((written) => {
      if (ctx.turnGen.current.get(sourceId) === gen) {
        ctx.enqueueHarnessEvent(sourceId, {
          type: "status",
          text: written.saved
            ? "Handoff saved to memory."
            : `The handoff did not reach memory (${written.reason}).`,
        });
        ctx.flushHarnessEvents();
        setSourceBusy(false);
      }
      return written;
    }),
  );
}

function executeHandoff(
  ctx: HandoffAndCompactInput,
  sourceId: string,
  target: ModelTarget,
  turn: Block[],
): void {
  const source = ctx.sessionsRef.current.find((entry) => entry.id === sourceId);
  if (!source || source.worktreeRemoved) return;
  const { harness, model, modelSettings } = target;
  const cwd = sessionWorkCwd(source);
  const from = harnessForTurn(source.blocks, turn, source.harness);
  const sliced = sessionThroughTurn(source, turn);
  const display = sessionDisplayTitle(source.title, source.harness);
  const session: Session = {
    ...newSession(harness, source.cwd, model, source.runtimeMode),
    worktreeCwd: source.worktreeCwd,
    branch: source.branch,
    modelSettings: mergeModelSettings(resolveModel(harness, model), modelSettings),
    title: formatSessionTitle(
      harness,
      display === "New session" ? HANDOFF_TITLE : display,
    ),
    handoffCard: buildHandoffComposerCard({
      from,
      to: harness,
      userRequest: turnUserRequest(turn),
      files: turnEditedFiles(sliced.blocks, cwd),
    }),
    memoryLink: inheritedMemoryLink(source),
  };
  const canSaveOutgoing =
    !source.busy &&
    from === source.harness &&
    isLiveHarness(source.harness) &&
    shouldAskOutgoingAgent(source) &&
    !isPreparingHandoff(source);
  if (canSaveOutgoing) {
    startOutgoingHandoffSave(ctx, source, sourceId, session.id, harness, cwd);
  }
  ctx.openSessionBeside(sourceId, session, source.cwd, true);
}

async function saveCompactHandoffIfNeeded(params: {
  ctx: HandoffAndCompactInput;
  current: Session;
  sessionId: string;
  workCwd: string;
  providerAccountId: string | undefined;
  gen: number;
  handoffTried?: boolean;
}): Promise<{ saved: boolean; aborted: boolean }> {
  const { ctx, current, sessionId, workCwd, providerAccountId, gen, handoffTried } = params;
  if (handoffTried || !current.providerSessionId || !isLiveHarness(current.harness)) {
    return { saved: false, aborted: false };
  }
  const written = await writeMemoryHandoff({
    cwd: current.cwd,
    occasion: "compact",
    providerSessionId: current.providerSessionId,
    ask: (prompt) =>
      requestOutgoingHandoff({
        harness: current.harness,
        sessionId,
        cwd: workCwd,
        model: current.model,
        modelSettings: current.modelSettings,
        providerAccountId,
        prompt,
      }),
    current: () => ctx.turnGen.current.get(sessionId) === gen,
  });
  if (ctx.turnGen.current.get(sessionId) !== gen) return { saved: false, aborted: true };
  ctx.enqueueHarnessEvent(sessionId, {
    type: "status",
    text: written.saved
      ? "Handoff saved to memory · compacting context…"
      : `The handoff did not reach memory (${written.reason}); compacting anyway, the conversation is kept.`,
  });
  ctx.flushHarnessEvents();
  return { saved: written.saved, aborted: false };
}

function finalizeCompactionSuccess(
  ctx: HandoffAndCompactInput,
  current: Session,
  sessionId: string,
  handoffSaved: boolean,
  options?: CompactOptions,
): void {
  appLog(
    "session.compacted",
    `session=${sessionId} model=${current.model} used_before=${current.context?.used ?? 0}`,
  );
  ctx.enqueueHarnessEvent(sessionId, { type: "status", text: "Compacted context" });
  if (options?.modelChange && handoffSaved) {
    ctx.flushHarnessEvents();
    const marked = ctx.sessionsRef.current.map((session) =>
      session.id === sessionId
        ? appendReadyHandoff(
            session,
            current.harness,
            current.harness,
            "The model changed and the chat was compacted.",
          )
        : session,
    );
    ctx.sessionsRef.current = marked;
    ctx.setSessions(marked);
  }
  if (options?.away) {
    ctx.flushHarnessEvents();
    const after = ctx.sessionsRef.current.find((entry) => entry.id === sessionId)?.context?.used;
    const before = current.context?.used ?? 0;
    const saving =
      after != null && after < before ? cacheSavingUsd(current, before - after) : undefined;
    ctx.enqueueHarnessEvent(sessionId, {
      type: "status",
      text: guardStatement("compact", saving),
    });
  }
}

async function runCompactionWorkflow(params: {
  ctx: HandoffAndCompactInput;
  current: Session;
  sessionId: string;
  workCwd: string;
  providerAccountId: string | undefined;
  gen: number;
  options?: CompactOptions;
}): Promise<void> {
  const { ctx, current, sessionId, workCwd, providerAccountId, gen, options } = params;
  try {
    const handoff = await saveCompactHandoffIfNeeded({
      ctx,
      current,
      sessionId,
      workCwd,
      providerAccountId,
      gen,
      handoffTried: options?.handoffTried,
    });
    if (handoff.aborted) return;
    await compactHarnessContext({
      harness: current.harness,
      sessionId,
      cwd: workCwd,
      model: current.model,
      modelSettings: current.modelSettings,
      providerAccountId,
      runtimeMode: current.runtimeMode,
      onEvent: (event) => {
        if (ctx.turnGen.current.get(sessionId) !== gen) return;
        ctx.enqueueHarnessEvent(sessionId, event);
      },
    });
    if (ctx.turnGen.current.get(sessionId) !== gen) return;
    finalizeCompactionSuccess(ctx, current, sessionId, handoff.saved, options);
  } catch (error: unknown) {
    if (ctx.turnGen.current.get(sessionId) !== gen) return;
    appLog(
      "session.compact_failed",
      `session=${sessionId} model=${current.model}: ${error instanceof Error ? error.message : String(error)}`,
    );
    ctx.enqueueHarnessEvent(sessionId, {
      type: "session.error",
      message:
        error instanceof Error
          ? error.message
          : `${current.harness} could not compact this context`,
    });
  } finally {
    ctx.flushHarnessEvents();
    // The compaction is over however it ended: what was queued meanwhile goes now.
    const settled = ctx.sessionsRef.current.map((session) =>
      session.id === sessionId && session.compacting ? { ...session, compacting: false } : session,
    );
    ctx.sessionsRef.current = settled;
    syncDockBadge(settled);
    ctx.setSessions(settled);
  }
}

function executeCompactContext(
  ctx: HandoffAndCompactInput,
  sessionId: string,
  options?: CompactOptions,
): boolean {
  const current = ctx.sessionsRef.current.find((session) => session.id === sessionId);
  if (!current || current.busy || current.compacting || current.worktreeRemoved) return false;
  if (!canCompactHarnessContext(current.harness)) {
    const unsupported = ctx.sessionsRef.current.map((session) =>
      session.id === sessionId
        ? applyHarnessEvent(session, {
            type: "status",
            text: `${HARNESS_TITLE[current.harness]} does not support manual context compaction.`,
          })
        : session,
    );
    ctx.sessionsRef.current = unsupported;
    syncDockBadge(unsupported);
    ctx.setSessions(unsupported);
    return true;
  }

  const gen = (ctx.turnGen.current.get(sessionId) ?? 0) + 1;
  ctx.turnGen.current.set(sessionId, gen);
  const workCwd = sessionWorkCwd(current);
  const started = ctx.sessionsRef.current.map((session) =>
    session.id === sessionId
      ? applyHarnessEvent(
          { ...session, compacting: true },
          { type: "status", text: "Compacting context in the background…" },
        )
      : session,
  );
  ctx.sessionsRef.current = started;
  syncDockBadge(started);
  ctx.setSessions(started);

  const providerAccountId = supportsProviderAccounts(current.harness)
    ? (current.providerAccountId ?? selectedProviderAccountId(current.harness, current.cwd))
    : undefined;
  void runCompactionWorkflow({
    ctx,
    current,
    sessionId,
    workCwd,
    providerAccountId,
    gen,
    options,
  });
  return true;
}

export function buildResumeInterruptedPrompt(
  targets: readonly Session[],
  limit: number,
): string {
  const projects = [...new Set(targets.map((s) => projectName(s.cwd) || s.cwd))];
  const shown = projects.slice(0, 4).join(", ");
  const extra = projects.length > 4 ? ` and ${projects.length - 4} more` : "";
  const count = targets.length;
  const noun = count === 1 ? "1 interrupted session" : `${count} interrupted sessions`;
  return `Watchman found ${noun} from before it closed (${shown}${extra}). Resume now? At most ${limit} will run at once (Settings › Agents).`;
}

function useAutoContinueSessions(
  sessions: Session[],
  sessionsRef: MutableRefObject<Session[]>,
  onSubmit: HandoffAndCompactInput["onSubmit"],
): void {
  const promptedIds = useRef(new Set<string>());
  const approvedQueue = useRef<string[]>([]);
  const limitRef = useRef(cachedSubagentLimit());
  const askingRef = useRef(false);

  const drainApprovedQueue = useCallback(() => {
    if (approvedQueue.current.length === 0) return;
    let slots = availableAutoLaunchSlots(sessionsRef.current, limitRef.current);
    while (slots > 0 && approvedQueue.current.length > 0) {
      const nextId = approvedQueue.current.shift()!;
      const session = sessionsRef.current.find((entry) => entry.id === nextId);
      if (!session || !canAutoContinue(session) || !isLiveHarness(session.harness)) {
        continue;
      }
      slots -= 1;
      onSubmit(nextId, CONTINUE_PROMPT, [], { origin: "automated:auto_continue" });
    }
  }, [onSubmit, sessionsRef]);

  const autoContinueKey = sessions
    .filter(
      (session) =>
        canAutoContinue(session) &&
        isLiveHarness(session.harness) &&
        !promptedIds.current.has(session.id),
    )
    .map((session) => session.id)
    .join("\n");

  const busyCount = sessions.reduce((count, s) => count + (s.busy ? 1 : 0), 0);

  useEffect(() => {
    drainApprovedQueue();
  }, [busyCount, drainApprovedQueue]);

  useEffect(() => {
    if (!autoContinueKey || isWebClient() || askingRef.current) return;
    const ids = autoContinueKey.split("\n");
    const timer = window.setTimeout(() => {
      if (askingRef.current) return;
      const targets = ids
        .map((id) => sessionsRef.current.find((entry) => entry.id === id))
        .filter(
          (session): session is Session =>
            !!session &&
            canAutoContinue(session) &&
            isLiveHarness(session.harness) &&
            !promptedIds.current.has(session.id),
        );
      if (targets.length === 0) return;
      for (const session of targets) promptedIds.current.add(session.id);
      askingRef.current = true;
      void (async () => {
        try {
          const limit = (await fetchSubagentLimit().catch(() => SUBAGENT_LIMIT_DEFAULT)).value;
          limitRef.current = limit;
          const approved = await ask(buildResumeInterruptedPrompt(targets, limit), {
            title: "Watchman",
            kind: "info",
            okLabel: "Resume",
            cancelLabel: "Leave paused",
          }).catch(() => false);
          if (!approved) {
            appLog(
              "session.auto_continue",
              `declined count=${targets.length} sessions=${targets.map((s) => s.id).join(",")}`,
            );
            await replaceInFlightSessions([]).catch(() => undefined);
            return;
          }
          appLog(
            "session.auto_continue",
            `approved count=${targets.length} limit=${limit}`,
          );
          for (const session of targets) {
            if (!approvedQueue.current.includes(session.id)) {
              approvedQueue.current.push(session.id);
            }
          }
          drainApprovedQueue();
        } finally {
          askingRef.current = false;
        }
      })();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [autoContinueKey, drainApprovedQueue, sessionsRef]);
}

export function useHandoffAndCompact(input: HandoffAndCompactInput) {
  useAutoContinueSessions(input.sessions, input.sessionsRef, input.onSubmit);

  const onHandoff = useCallback(
    (sourceId: string, target: ModelTarget, turn: Block[]) =>
      executeHandoff(input, sourceId, target, turn),
    [input.enqueueHarnessEvent, input.flushHarnessEvents, input.openSessionBeside],
  );

  const onCompactContext = useCallback(
    (sessionId: string, options?: CompactOptions) =>
      executeCompactContext(input, sessionId, options),
    [input.enqueueHarnessEvent, input.flushHarnessEvents],
  );

  return { onHandoff, onCompactContext };
}
