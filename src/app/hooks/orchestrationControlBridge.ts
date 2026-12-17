// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect } from "react";
import { flushSync } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { sessionDraftBlock, type Session } from "../../features/sessions/model/session";
import {
  getSession,
  listSessionsByProject,
} from "../../features/sessions/data/sessionStore";
import {
  handleAgentApp,
  type AppSessionListing,
} from "../../features/agent-app/model/agentApp";
import { INCU_OPERATOR_SESSION_ID } from "../../features/agent-app/model/watchmanOperatorBridge";
import {
  handleAgentTool,
  isAgentToolAction,
} from "../../features/agent-app/model/agentTools";
import { orchestrator } from "../../features/orchestration/model/orchestrator";
import {
  createWorktree,
  listWorktrees,
} from "../../features/source-control/model/worktrees";
import { sameProjectPath } from "../../features/projects/model/recents";
import { NOTES_CHANGED_EVENT, upsertNote } from "../../features/notes";
import { appLaunchOpensTab } from "../model/quickLaunchSession";
import { buildAgentToolDeps } from "./orchestrationAgentToolsDeps";
import type { OrchestrationHostInput } from "./orchestrationHostTypes";

type AgentAppDeps = Parameters<typeof handleAgentApp>[4];

async function listAgentAppSessions(
  cwd: string,
  input: OrchestrationHostInput,
): Promise<AppSessionListing[]> {
  const stored = await listSessionsByProject(cwd);
  const byId = new Map<string, AppSessionListing>();
  for (const session of stored) {
    if (session.orchestrationLeadId) continue;
    byId.set(session.id, {
      id: session.id,
      title: session.title,
      harness: session.harness,
      model: session.model,
      busy: false,
      hasDraft: !!session.draft,
    });
  }
  for (const session of input.sessionsRef.current) {
    if (session.orchestrationLeadId || !sameProjectPath(session.cwd, cwd)) continue;
    byId.set(session.id, {
      id: session.id,
      title: session.title,
      harness: session.harness,
      model: session.model,
      busy: !!session.busy,
      hasDraft: !!sessionDraftBlock(session),
    });
  }
  return [...byId.values()];
}

async function resolveProjectTargetSession(
  id: string,
  sourceCwd: string,
  input: OrchestrationHostInput,
): Promise<Session> {
  const target = await input.ensureOpenSessionRef.current(id);
  if (
    !target ||
    target.orchestrationLeadId ||
    !sameProjectPath(target.cwd, sourceCwd) ||
    orchestrator.run(id)
  ) {
    throw new Error("Session is unavailable in this project");
  }
  return target;
}

function ensureSessionReadyForNewPrompt(target: Session) {
  if (target.busy) throw new Error("Session is busy; try again when it finishes");
  if (sessionDraftBlock(target)) {
    throw new Error("Session already has a draft; send or remove it first");
  }
}

async function startAgentAppSession(
  launch: Parameters<AgentAppDeps["start"]>[0],
  id: string,
  placement: Parameters<AgentAppDeps["start"]>[2],
  input: OrchestrationHostInput,
) {
  const open = input.sessionsRef.current.find((session) => session.id === id);
  const existing = open ?? (await getSession(id));
  const previous = existing?.blocks.find((block) => block.appRequestId === id);
  if (previous) {
    if (previous.text !== launch.prompt || (!launch.draft && !!previous.draft)) {
      throw new Error("Request ID was already used for another session launch");
    }
    return;
  }
  if (existing?.blocks.some((block) => block.role === "user" && !block.draft)) return;
  if (existing && sessionDraftBlock(existing)) {
    throw new Error("Session ID already has a different draft");
  }
  await input.launchQuickSessionRef.current(
    { ...launch, origin: "automated:agent_start" },
    id,
    placement,
    appLaunchOpensTab(launch, placement),
  );
}

function buildAgentAppDeps(source: Session, input: OrchestrationHostInput): AgentAppDeps {
  return {
    start: (launch, id, placement) => startAgentAppSession(launch, id, placement, input),
    sessions: (cwd) => listAgentAppSessions(cwd, input),
    session: async (id) => {
      const target =
        input.sessionsRef.current.find((s) => s.id === id) ?? (await getSession(id));
      return target && !target.orchestrationLeadId && sameProjectPath(target.cwd, source.cwd)
        ? target
        : null;
    },
    send: async (id, prompt, requestId) => {
      const target = await resolveProjectTargetSession(id, source.cwd, input);
      const previous = target.blocks.find((block) => block.appRequestId === requestId);
      if (previous) {
        if (previous.text !== prompt) {
          throw new Error("Request ID was already used with another prompt");
        }
        if (previous.draft) throw new Error("Request ID belongs to an unsent draft");
        return { alreadySubmitted: true };
      }
      ensureSessionReadyForNewPrompt(target);
      const accepted = await input.submitSessionRef.current(id, prompt, [], {
        appRequestId: requestId,
      });
      if (!accepted) throw new Error("Session could not accept the follow-up");
      return { alreadySubmitted: false };
    },
    draft: async (id, prompt, requestId) => {
      const target = await resolveProjectTargetSession(id, source.cwd, input);
      const previous = target.blocks.find((block) => block.appRequestId === requestId);
      if (previous) {
        if (previous.text !== prompt) {
          throw new Error("Request ID was already used with another prompt");
        }
        return { alreadySaved: true, draft: !!previous.draft };
      }
      ensureSessionReadyForNewPrompt(target);
      const saved = flushSync(() => input.saveDraftRef.current(id, prompt, [], requestId));
      if (!saved) throw new Error("Session could not accept a draft");
      return { alreadySaved: false, draft: true };
    },
    worktrees: (cwd) => listWorktrees(cwd),
    createWorktree: (cwd, branch, base, existing) => createWorktree(cwd, branch, base, existing),
    notes: () => invoke("notes_list"),
    note: (id) => invoke("notes_get", { id }),
    saveNote: async (note) => {
      const saved = await upsertNote(note);
      window.dispatchEvent(new Event(NOTES_CHANGED_EVENT));
      return saved;
    },
  };
}

type ControlPayload = {
  id: string;
  namespace: string;
  sessionId: string;
  requestId: string;
  action: string;
  input: Record<string, unknown>;
};

async function dispatchControlPayload(payload: ControlPayload, input: OrchestrationHostInput) {
  if (payload.namespace === "control") {
    return orchestrator.handle(
      payload.sessionId,
      payload.requestId,
      payload.action,
      payload.input,
    );
  }
  if (payload.namespace !== "app") throw new Error("Unknown CLI namespace");
  const isIncuOperator = payload.sessionId === INCU_OPERATOR_SESSION_ID;
  const source: Session | undefined = isIncuOperator
    ? ({
        id: INCU_OPERATOR_SESSION_ID,
        title: "Incu Watchman Operator",
        cwd: input.projectCwdRef.current || input.sessionsRef.current[0]?.cwd || "",
        harness: "claude",
        model: "",
        runtimeMode: "default",
        blocks: [],
        busy: false,
      } as unknown as Session)
    : input.sessionsRef.current.find((s) => s.id === payload.sessionId);
  if (!source || source.inboxAsk || source.orchestrationLeadId) {
    throw new Error("This session cannot use the Watchman app CLI");
  }
  const key = `${source.id}:${payload.requestId}`;
  const signature = JSON.stringify([payload.action, payload.input]);
  const previous = input.appReceipts.current.get(key);
  if (previous) {
    if (previous.signature !== signature) {
      throw new Error("Request ID was already used with different input");
    }
    return previous.promise;
  }
  const promise = isAgentToolAction(payload.action)
    ? handleAgentTool(source, payload.action, payload.input, buildAgentToolDeps(input))
    : handleAgentApp(
        source,
        payload.requestId,
        payload.action,
        payload.input,
        buildAgentAppDeps(source, input),
      );
  input.appReceipts.current.set(key, { signature, promise });
  void promise.catch(() => {
    if (input.appReceipts.current.get(key)?.promise === promise) {
      input.appReceipts.current.delete(key);
    }
  });
  if (input.appReceipts.current.size > 256) {
    const first = input.appReceipts.current.keys().next().value;
    if (first) input.appReceipts.current.delete(first);
  }
  return promise;
}

export function useWatchmanControlListener(input: OrchestrationHostInput) {
  useEffect(() => {
    const listening = listen<ControlPayload>("watchman-control-request", ({ payload }) => {
      void dispatchControlPayload(payload, input)
        .then(
          (result) =>
            invoke("control_reply", {
              id: payload.id,
              response: { ok: true, result },
            }),
          (error: unknown) =>
            invoke("control_reply", {
              id: payload.id,
              response: {
                ok: false,
                error: error instanceof Error ? error.message : String(error),
              },
            }),
        )
        .catch(console.error);
    });
    return () => {
      void listening.then((unlisten) => unlisten());
    };
  }, []);
}
