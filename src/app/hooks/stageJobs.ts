// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { Dispatch, SetStateAction } from "react";
import { applyHarnessEvent, appendUser, type HarnessEvent } from "../../integrations/harness";
import { appLog } from "../../shared/appLog";
import { postToProxy } from "../../features/memory/model/ownerConsole";
import { hasProvenFindings, researchWithProof, type ProvenResearch } from "../../features/memory/model/proxyResearch";
import {
  planningMessage,
  researchQuestionFor,
  STAGE_LABEL,
  type StageJob,
} from "../../features/orchestration/model/orchestrationStage";
import type { Session } from "../../features/sessions/model/session";

/*
 * THE ORCHESTRATOR'S SMALL JOBS THAT DO NOT RUN AN AGENT TURN (`orchestrationStage.ts`): Planning (the PRD, with the
 * proxy) and Research (the proxy as the research agent). Each does exactly its job and stops: it never opens an
 * orchestration card, never starts a worker and never sends the session's agent a turn. The third stage, Drafting, is
 * the orchestrator's own documents-only card and runs through `useSubmitSession.ts`. Called by it, from the composer's
 * choice; every step is logged (`session.stage …`) and a failure is said in plain words in the transcript.
 */

export type StageJobDeps = {
  setSessions: Dispatch<SetStateAction<Session[]>>;
  /** The proxy's belief conversation (`ownerConsole.ts` postToProxy). */
  post?: typeof postToProxy;
  /** The proxy's research (`proxyResearch.ts` researchWithProof). */
  research?: typeof researchWithProof;
  log?: (event: string, detail: string) => void;
};

const say = (session: Session, text: string): Session => applyHarnessEvent(session, { type: "status", text } as HarnessEvent);

/** The owner's message in the transcript, as an Orchestrator message; the session is not marked busy (no agent runs). */
export function withStageMessage(session: Session, text: string): Session {
  const busy = session.busy;
  return { ...appendUser(session, text, [], { intent: "orchestrate" }), busy };
}

/** A written answer in the transcript: one assistant message. */
export function withStageAnswer(session: Session, text: string): Session {
  const streamed = applyHarnessEvent(session, { type: "message.delta", text } as HarnessEvent);
  return applyHarnessEvent(streamed, { type: "message.completed" } as HarnessEvent);
}

/** A failure, in plain words and with what to do. */
export function withStageFailure(session: Session, stage: StageJob, why: string): Session {
  return applyHarnessEvent(session, {
    type: "session.error",
    message: `${STAGE_LABEL[stage]} could not run: ${why}`,
  } as HarnessEvent);
}

const update = (set: StageJobDeps["setSessions"], id: string, change: (session: Session) => Session) =>
  set((all) => all.map((session) => (session.id === id ? change(session) : session)));

const plain = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

/** What the owner is told after a research: the findings, and where they were kept. */
export function researchAnswer(proven: ProvenResearch): string {
  if (!hasProvenFindings(proven)) {
    return `${proven.markdown}\nNothing could be proven with a source and a quote, so nothing was filed in the project's memory.`;
  }
  const kept = proven.filed
    ? `\nFiled in the project's memory: ${proven.filed} finding${proven.filed === 1 ? "" : "s"}, each with its sources and quotes, so every agent in this project finds them.`
    : "";
  return `${proven.markdown}${kept}`;
}

/**
 * Starts Planning or Research for `text` in `sessionId`, in the project `project`. Resolves when the job is over
 * (never rejects: a failure is shown in the transcript and logged).
 */
export async function runStageJob(
  stage: Exclude<StageJob, "drafting">,
  input: { sessionId: string; project: string; text: string },
  deps: StageJobDeps,
): Promise<void> {
  const log = deps.log ?? appLog;
  const { sessionId, project, text } = input;
  log("session.stage", `session=${sessionId} stage=${stage} start`);
  update(deps.setSessions, sessionId, (session) => withStageMessage(session, text));
  try {
    if (stage === "planning") {
      update(deps.setSessions, sessionId, (session) =>
        say(session, "Planning: asking the proxy to research and plan the PRD with you…"),
      );
      await (deps.post ?? postToProxy)(planningMessage(text), project, "prd");
      update(deps.setSessions, sessionId, (session) =>
        withStageAnswer(
          session,
          "The proxy has the request. It reads real sources first, then drafts the product document and roadmap, and asks you one question at a time. " +
            "Follow and answer it in Chat (the project's proxy), and see the result under Automations › Proxy › Documents. Nothing was built and no agent was started.",
        ),
      );
    } else {
      update(deps.setSessions, sessionId, (session) =>
        say(session, "Research: the proxy is reading pages and comparing their quality. This can take several minutes…"),
      );
      const proven = await (deps.research ?? researchWithProof)(project, researchQuestionFor(text));
      update(deps.setSessions, sessionId, (session) => withStageAnswer(session, researchAnswer(proven)));
      log("session.stage", `session=${sessionId} stage=research done findings=${proven.report.findings.length} filed=${proven.filed}`);
    }
    log("session.stage", `session=${sessionId} stage=${stage} done`);
  } catch (reason) {
    const why = plain(reason);
    log("session.stage", `session=${sessionId} stage=${stage} error=${why.replace(/\s+/g, " ").slice(0, 400)}`);
    update(deps.setSessions, sessionId, (session) => withStageFailure(session, stage, why));
  }
}
