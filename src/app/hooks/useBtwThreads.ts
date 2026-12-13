// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { runHarnessTextPrompt } from "../../integrations/harness";
import { canResearch } from "../../features/chat/model/research";
import {
  dropAside,
  failAside,
  finishAside,
  observeAsideEvent,
} from "../../features/voice/model/turnSpeech";
import {
  HARNESS_TITLE,
  sessionWorkCwd,
  type Block,
  type BtwThread,
  type HarnessId,
  type Session,
} from "../../features/sessions/model/session";
import {
  applyBtwHarnessEvent,
  btwTurnHarness,
  buildBtwPrompt,
  replaceBtwThread,
  sealBtwResponseBlocks,
  supportsBtwHarness,
} from "../../features/sessions/model/btw";
import { btwStartModel, withBtwEffort } from "../../features/sessions/model/btwPrefs";
import {
  nativeModelId,
  preferredModelSettings,
  resolveModel,
} from "../../features/sessions/model/models";
import { harnessForTurn } from "../../features/sessions/model/secondOpinion";
import { btwLogLine } from "../../features/sessions/model/submitMode";
import { appLog } from "../../shared/appLog";

/*
 * SIDE QUESTIONS ("btw", `App.tsx` Workspace): a question asked beside a
 * finished turn, answered by the turn's agent in a separate text prompt
 * (`runHarnessTextPrompt`) without touching the session's thread. Threads
 * live on the turn's user block (`btw.ts`) and are saved with the session
 * (`persistSession`); a running answer can be stopped, retried or deleted.
 * The transcript's side-question panel calls the returned handlers.
 */

export type BtwThreadsInput = {
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  persistSession: (session: Session | undefined) => void;
  btwRequestsRef: MutableRefObject<
    Map<string, { sessionId: string; controller: AbortController }>
  >;
};

type UpdateBtwThreadFn = (
  sessionId: string,
  userBlockId: string,
  threadId: string,
  update: (thread: BtwThread | undefined) => BtwThread | undefined,
) => Session | undefined;

type BtwRequestInput = {
  sessionId: string;
  userBlockId: string;
  source: Session;
  thread: BtwThread;
  harness: HarnessId;
};

function applyBtwThreadUpdate(
  store: Pick<BtwThreadsInput, "sessionsRef" | "setSessions" | "persistSession">,
  sessionId: string,
  userBlockId: string,
  threadId: string,
  update: (thread: BtwThread | undefined) => BtwThread | undefined,
): Session | undefined {
  let updatedSession: Session | undefined;
  const next = store.sessionsRef.current.map((session) => {
    if (session.id !== sessionId) return session;
    const blockIndex = session.blocks.findIndex(
      (block) => block.id === userBlockId && block.role === "user",
    );
    if (blockIndex < 0) return session;
    const block = session.blocks[blockIndex];
    const current = block.btwThreads?.find((thread) => thread.id === threadId);
    const nextThread = update(current);
    if (!nextThread) return session;
    const nextBlock = current
      ? replaceBtwThread(block, nextThread)
      : { ...block, btwThreads: [...(block.btwThreads ?? []), nextThread] };
    const blocks = session.blocks.slice();
    blocks[blockIndex] = nextBlock;
    updatedSession = { ...session, blocks };
    return updatedSession;
  });
  if (!updatedSession) return undefined;
  store.sessionsRef.current = next;
  store.setSessions(next);
  store.persistSession(updatedSession);
  return updatedSession;
}

function applyBtwThreadRemoval(
  store: Pick<BtwThreadsInput, "sessionsRef" | "setSessions" | "persistSession">,
  sessionId: string,
  userBlockId: string,
  threadId: string,
): Session | undefined {
  let updatedSession: Session | undefined;
  const next = store.sessionsRef.current.map((session) => {
    if (session.id !== sessionId) return session;
    const blockIndex = session.blocks.findIndex(
      (block) => block.id === userBlockId && block.role === "user",
    );
    if (blockIndex < 0) return session;
    const block = session.blocks[blockIndex];
    const threads = block.btwThreads ?? [];
    if (!threads.some((thread) => thread.id === threadId)) return session;
    const nextThreads = threads.filter((thread) => thread.id !== threadId);
    const blocks = session.blocks.slice();
    blocks[blockIndex] = {
      ...block,
      btwThreads: nextThreads.length > 0 ? nextThreads : undefined,
    };
    updatedSession = { ...session, blocks };
    return updatedSession;
  });
  if (!updatedSession) return undefined;
  store.sessionsRef.current = next;
  store.setSessions(next);
  store.persistSession(updatedSession);
  return updatedSession;
}

function failBtwThread(
  updateBtwThread: UpdateBtwThreadFn,
  req: BtwRequestInput,
  message: string,
  clearPending = false,
): void {
  failAside(req.thread.id);
  updateBtwThread(req.sessionId, req.userBlockId, req.thread.id, (thread) =>
    thread
      ? {
          ...thread,
          status: "error",
          updatedAt: Date.now(),
          ...(clearPending ? { pendingBlocks: undefined } : {}),
          error: message,
        }
      : undefined,
  );
}

function prepareBtwExecution(
  req: BtwRequestInput,
  updateBtwThread: UpdateBtwThreadFn,
): { cwd: string; model: string; prompt: string } | null {
  if (!supportsBtwHarness(req.harness)) {
    failAside(req.thread.id);
    return null;
  }
  const cwd = sessionWorkCwd(req.source);
  const model = nativeModelId(req.thread.model ?? req.source.model).trim();
  if (!cwd || cwd === "~") {
    failBtwThread(
      updateBtwThread,
      req,
      "A project working directory is required for this question.",
    );
    return null;
  }
  if (!model && req.harness === "codex") {
    failBtwThread(updateBtwThread, req, "The selected Codex model is unavailable.");
    return null;
  }
  try {
    const prompt = buildBtwPrompt({ blocks: req.source.blocks, thread: req.thread, cwd });
    return { cwd, model, prompt };
  } catch (error) {
    failBtwThread(
      updateBtwThread,
      req,
      error instanceof Error ? error.message : "The completed turn is no longer available.",
    );
    return null;
  }
}

function settleBtwOutput(
  req: BtwRequestInput,
  output: string,
  responseModel: string,
  userMessageId: string,
  updateBtwThread: UpdateBtwThreadFn,
): void {
  const text = output.trim();
  if (!text) {
    throw new Error(`${HARNESS_TITLE[req.harness]} returned an empty side answer.`);
  }
  finishAside(req.thread.id, text);
  updateBtwThread(req.sessionId, req.userBlockId, req.thread.id, (thread) => {
    if (!thread) return undefined;
    const pendingBlocks = thread.pendingBlocks ?? [];
    const blocks =
      pendingBlocks.length > 0
        ? sealBtwResponseBlocks(pendingBlocks, req.harness, responseModel, userMessageId)
        : undefined;
    return {
      ...thread,
      status: "ready",
      updatedAt: Date.now(),
      pendingBlocks: undefined,
      messages: [
        ...thread.messages,
        {
          id: crypto.randomUUID(),
          role: "assistant",
          text,
          createdAt: Date.now(),
          ...(blocks?.length ? { blocks } : {}),
        },
      ],
      error: undefined,
    };
  });
}

export type QueuedBtwSubmission = {
  sessionId: string;
  turn: Block[];
  threadId: string;
  messageId: string;
  text: string;
  model?: string;
  modelSettings?: Record<string, string>;
};

function executeBtwRequest(
  req: BtwRequestInput,
  btwRequestsRef: BtwThreadsInput["btwRequestsRef"],
  updateBtwThread: UpdateBtwThreadFn,
  onSettled?: (key: string) => void,
): void {
  const prepared = prepareBtwExecution(req, updateBtwThread);
  if (!prepared) return;

  const key = `${req.sessionId}:${req.thread.id}`;
  const controller = new AbortController();
  btwRequestsRef.current.set(key, { sessionId: req.sessionId, controller });

  const userMessageId =
    req.thread.messages[req.thread.messages.length - 1]?.id ?? req.thread.id;
  const responseModel = prepared.model || req.source.model;

  void runHarnessTextPrompt({
    harness: req.harness,
    cwd: prepared.cwd,
    providerAccountId: req.source.providerAccountId,
    model: prepared.model || undefined,
    modelSettings: req.thread.modelSettings ?? req.source.modelSettings,
    threadId: req.thread.providerThreadId,
    onThreadId: (providerThreadId) => {
      if (controller.signal.aborted) return;
      updateBtwThread(req.sessionId, req.userBlockId, req.thread.id, (thread) =>
        thread && thread.providerThreadId !== providerThreadId
          ? { ...thread, providerThreadId, updatedAt: Date.now() }
          : thread,
      );
    },
    onEvent: (event) => {
      if (controller.signal.aborted) return;
      // A thread voice asked is answered aloud as it is written (chat mode).
      observeAsideEvent(req.thread.id, event);
      updateBtwThread(req.sessionId, req.userBlockId, req.thread.id, (thread) =>
        thread?.status === "running"
          ? {
              ...thread,
              updatedAt: Date.now(),
              pendingBlocks: applyBtwHarnessEvent(
                thread.pendingBlocks ?? [],
                event,
                req.harness,
                responseModel,
                userMessageId,
              ),
            }
          : undefined,
      );
    },
    intent: "plan",
    // A side question can look things up, on the web and in the owner's
    // sources, where the agent has that; it stays unable to change anything.
    research: canResearch(req.harness),
    readFiles: true,
    prompt: prepared.prompt,
    signal: controller.signal,
  })
    .then((output) => {
      if (controller.signal.aborted) return;
      settleBtwOutput(req, output, responseModel, userMessageId, updateBtwThread);
    })
    .catch((error: unknown) => {
      if (controller.signal.aborted) return;
      const message =
        error instanceof Error
          ? error.message
          : `${HARNESS_TITLE[req.harness]} could not answer this side question.`;
      failBtwThread(updateBtwThread, req, message, true);
    })
    .finally(() => {
      dropAside(req.thread.id);
      if (btwRequestsRef.current.get(key)?.controller === controller) {
        btwRequestsRef.current.delete(key);
        if (!controller.signal.aborted) {
          onSettled?.(key);
        }
      }
    });
}

function resolveTurnTarget(
  sessions: Session[],
  sessionId: string,
  turn: Block[],
  threadId: string,
) {
  const source = sessions.find((session) => session.id === sessionId);
  const userBlock = turn.find((block) => block.role === "user");
  const sourceUserId = userBlock?.id;
  const sourceEndBlockId = turn[turn.length - 1]?.id;
  if (!source || source.worktreeRemoved || !sourceUserId) return null;
  const sourceBlock = source.blocks.find(
    (block) => block.id === sourceUserId && block.role === "user",
  );
  if (!sourceBlock) return null;
  const turnHarness = harnessForTurn(source.blocks, turn, source.harness);
  const existing = sourceBlock.btwThreads?.find((thread) => thread.id === threadId);
  const fallbackHarness = btwTurnHarness(source.blocks, turn, source.harness);
  const threadHarness = existing?.harness ?? fallbackHarness ?? turnHarness;
  const requestHarness = supportsBtwHarness(turnHarness)
    ? turnHarness
    : (existing?.harness ?? fallbackHarness);
  return {
    source,
    sourceUserId,
    sourceEndBlockId,
    turnModel: userBlock?.turnModel?.id,
    turnHarness,
    existing,
    threadHarness,
    requestHarness,
  };
}

function buildSubmittedBtwThread(params: {
  target: NonNullable<ReturnType<typeof resolveTurnTarget>>;
  requestHarness: HarnessId;
  sourceEndBlockId: string;
  threadId: string;
  messageId: string;
  text: string;
  model?: string;
  modelSettings?: Record<string, string>;
}): BtwThread | null {
  const { target, requestHarness, sourceEndBlockId, threadId, messageId, text } = params;
  const { source, existing, turnModel, turnHarness } = target;
  if (existing?.status === "running") return null;
  if (existing && existing.sourceEndBlockId !== sourceEndBlockId) return null;
  // A question sent with no model (voice asks one so) starts on the side
  // questions' own model for its agent (`btwPrefs.ts`), else the turn's.
  const selectedModel =
    params.model?.trim() ||
    existing?.model ||
    btwStartModel(requestHarness) ||
    turnModel ||
    nativeModelId(source.model).trim();
  const resolvedModel = resolveModel(requestHarness, selectedModel || source.model);
  const selectedModelSettings =
    params.modelSettings ??
    existing?.modelSettings ??
    withBtwEffort(
      requestHarness,
      resolvedModel,
      preferredModelSettings(resolvedModel, source.modelSettings),
    );
  const now = Date.now();
  const userMessage = { id: messageId, role: "user" as const, text, createdAt: now };
  if (existing) {
    return {
      ...existing,
      harness: existing.harness ?? turnHarness,
      model: selectedModel || undefined,
      modelSettings: selectedModelSettings,
      status: "running",
      updatedAt: now,
      error: undefined,
      pendingBlocks: [],
      messages: [...existing.messages, userMessage],
    };
  }
  return {
    id: threadId,
    sourceEndBlockId,
    createdAt: now,
    updatedAt: now,
    status: "running",
    pendingBlocks: [],
    harness: requestHarness,
    ...(selectedModel ? { model: selectedModel } : {}),
    modelSettings: selectedModelSettings,
    messages: [userMessage],
  };
}

function sealStoppedThread(thread: BtwThread | undefined): BtwThread | undefined {
  if (!thread || thread.status !== "running") return thread;
  const harness = thread.harness;
  const userMessageId = thread.messages[thread.messages.length - 1]?.id ?? thread.id;
  const pending = thread.pendingBlocks ?? [];
  const blocks =
    pending.length > 0 && harness
      ? sealBtwResponseBlocks(pending, harness, thread.model ?? "", userMessageId)
      : [];
  const text = blocks
    .filter((block) => block.role === "assistant")
    .map((block) => block.text)
    .join("\n\n")
    .trim();
  const now = Date.now();
  return {
    ...thread,
    status: "ready",
    updatedAt: now,
    pendingBlocks: undefined,
    error: undefined,
    messages: blocks.length
      ? [
          ...thread.messages,
          { id: crypto.randomUUID(), role: "assistant", text, createdAt: now, blocks },
        ]
      : thread.messages,
  };
}

function submitBtwTurn(
  sessions: Session[],
  updateBtwThread: UpdateBtwThreadFn,
  runBtwRequest: (req: BtwRequestInput) => void,
  params: {
    sessionId: string;
    turn: Block[];
    threadId: string;
    messageId: string;
    text: string;
    model?: string;
    modelSettings?: Record<string, string>;
  },
): boolean {
  const { sessionId, turn, threadId, messageId, text, model, modelSettings } = params;
  const target = resolveTurnTarget(sessions, sessionId, turn, threadId);
  if (!target || !supportsBtwHarness(target.requestHarness) || !target.sourceEndBlockId) {
    return false;
  }
  const submitLog = btwLogLine(sessionId);
  appLog(submitLog.event, submitLog.detail);
  const thread = buildSubmittedBtwThread({
    target,
    requestHarness: target.requestHarness,
    sourceEndBlockId: target.sourceEndBlockId,
    threadId,
    messageId,
    text,
    model,
    modelSettings,
  });
  if (!thread || !updateBtwThread(sessionId, target.sourceUserId, threadId, () => thread)) {
    return false;
  }
  runBtwRequest({
    sessionId,
    userBlockId: target.sourceUserId,
    source: target.source,
    thread,
    harness: thread.harness ?? target.requestHarness,
  });
  return true;
}

function retryBtwTurn(
  sessions: Session[],
  updateBtwThread: UpdateBtwThreadFn,
  runBtwRequest: (req: BtwRequestInput) => void,
  sessionId: string,
  turn: Block[],
  threadId: string,
): void {
  const target = resolveTurnTarget(sessions, sessionId, turn, threadId);
  if (!target || !supportsBtwHarness(target.threadHarness) || target.existing?.status !== "error") {
    return;
  }
  const thread: BtwThread = {
    ...target.existing,
    status: "running",
    updatedAt: Date.now(),
    error: undefined,
    pendingBlocks: [],
  };
  const updated = updateBtwThread(sessionId, target.sourceUserId, threadId, () => thread);
  if (!updated) return;
  runBtwRequest({
    sessionId,
    userBlockId: target.sourceUserId,
    source: updated,
    thread,
    harness: thread.harness ?? target.threadHarness,
  });
}

export function useBtwThreads(input: BtwThreadsInput) {
  const { sessionsRef, setSessions, persistSession, btwRequestsRef } = input;
  const btwQueuesRef = useRef<Map<string, QueuedBtwSubmission[]>>(new Map());

  const updateBtwThread = useCallback<UpdateBtwThreadFn>(
    (sessionId, userBlockId, threadId, update) =>
      applyBtwThreadUpdate({ sessionsRef, setSessions, persistSession }, sessionId, userBlockId, threadId, update),
    [persistSession, sessionsRef, setSessions],
  );

  const removeBtwThread = useCallback(
    (sessionId: string, userBlockId: string, threadId: string) =>
      applyBtwThreadRemoval({ sessionsRef, setSessions, persistSession }, sessionId, userBlockId, threadId),
    [persistSession, sessionsRef, setSessions],
  );

  const drainNextRef = useRef<(key: string) => void>(() => undefined);

  const runBtwRequest = useCallback(
    (req: BtwRequestInput) =>
      executeBtwRequest(req, btwRequestsRef, updateBtwThread, (key) => drainNextRef.current(key)),
    [btwRequestsRef, updateBtwThread],
  );

  drainNextRef.current = (key: string) => {
    const queued = btwQueuesRef.current.get(key);
    if (!queued || queued.length === 0) return;
    const next = queued.shift()!;
    if (queued.length === 0) btwQueuesRef.current.delete(key);
    submitBtwTurn(sessionsRef.current, updateBtwThread, runBtwRequest, next);
  };

  const onBtwSubmit = useCallback(
    (
      sessionId: string,
      turn: Block[],
      threadId: string,
      messageId: string,
      text: string,
      model?: string,
      modelSettings?: Record<string, string>,
    ) => {
      const submission: QueuedBtwSubmission = {
        sessionId,
        turn,
        threadId,
        messageId,
        text,
        model,
        modelSettings,
      };
      const key = `${sessionId}:${threadId}`;
      if (btwRequestsRef.current.has(key)) {
        const list = btwQueuesRef.current.get(key) ?? [];
        list.push(submission);
        btwQueuesRef.current.set(key, list);
        return true;
      }
      return submitBtwTurn(sessionsRef.current, updateBtwThread, runBtwRequest, submission);
    },
    [btwRequestsRef, runBtwRequest, sessionsRef, updateBtwThread],
  );

  const onBtwModelChange = useCallback(
    (sessionId: string, turn: Block[], threadId: string, model: string, modelSettings: Record<string, string>) => {
      const nextModel = model.trim();
      const target = resolveTurnTarget(sessionsRef.current, sessionId, turn, threadId);
      if (!target || !supportsBtwHarness(target.threadHarness) || !nextModel) return;
      updateBtwThread(sessionId, target.sourceUserId, threadId, (thread) =>
        thread ? { ...thread, model: nextModel, modelSettings, updatedAt: Date.now() } : undefined,
      );
    },
    [sessionsRef, updateBtwThread],
  );

  const onBtwDelete = useCallback(
    (sessionId: string, turn: Block[], threadId: string) => {
      const target = resolveTurnTarget(sessionsRef.current, sessionId, turn, threadId);
      if (!target || !supportsBtwHarness(target.threadHarness)) return;
      const requestKey = `${sessionId}:${threadId}`;
      btwQueuesRef.current.delete(requestKey);
      btwRequestsRef.current.get(requestKey)?.controller.abort();
      btwRequestsRef.current.delete(requestKey);
      removeBtwThread(sessionId, target.sourceUserId, threadId);
    },
    [btwRequestsRef, removeBtwThread, sessionsRef],
  );

  const onBtwStop = useCallback(
    (sessionId: string, turn: Block[], threadId: string) => {
      const sourceUserId = turn.find((block) => block.role === "user")?.id;
      if (!sourceUserId) return;
      const key = `${sessionId}:${threadId}`;
      btwQueuesRef.current.delete(key);
      btwRequestsRef.current.get(key)?.controller.abort();
      btwRequestsRef.current.delete(key);
      updateBtwThread(sessionId, sourceUserId, threadId, sealStoppedThread);
    },
    [btwRequestsRef, updateBtwThread],
  );

  const onBtwRetry = useCallback(
    (sessionId: string, turn: Block[], threadId: string) =>
      retryBtwTurn(sessionsRef.current, updateBtwThread, runBtwRequest, sessionId, turn, threadId),
    [runBtwRequest, sessionsRef, updateBtwThread],
  );

  return { onBtwSubmit, onBtwModelChange, onBtwDelete, onBtwStop, onBtwRetry };
}
