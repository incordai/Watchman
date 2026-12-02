// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type MutableRefObject,
} from "react";
import type { Session } from "../../features/sessions/model/session";
import { upsertSession } from "../../features/sessions/data/sessionStore";
import { orchestrator } from "../../features/orchestration/model/orchestrator";
import { goRefusalReason, goRefusedPrompt } from "../../features/orchestration/model/goRefusal";
import {
  replacedByResearch,
  TALK_MORE_PROMPT,
  validateOrchestrationSettings,
  withOrchestrationProposal,
  type OrchestrationProposal,
} from "../../features/orchestration/model/orchestrationPlan";
import { prepareOrchestrationWorkerDetails } from "../../features/orchestration/model/orchestrationWorkspace";
import type { OrchestrationWorkerDetail } from "../../features/orchestration/ui/OrchestrationActions";
import {
  leafIds,
  newAgentTab,
  openEditorTab,
} from "../../features/workspace/model/layout";
import type { OrchestrationHostInput } from "./orchestrationHostTypes";

async function confirmOrchestrationCard(
  leadId: string,
  blockId: string,
  confirming: MutableRefObject<Set<string>>,
  sessionsRef: MutableRefObject<Session[]>,
  updateOrchestrationCard: (
    leadId: string,
    blockId: string,
    proposal: OrchestrationProposal,
  ) => Session | undefined,
  onSubmit: OrchestrationHostInput["onSubmit"],
) {
  if (confirming.current.has(leadId)) return;
  confirming.current.add(leadId);
  let proposal: OrchestrationProposal | undefined;
  try {
    await orchestrator.hydrate(leadId);
    const session = sessionsRef.current.find((entry) => entry.id === leadId);
    proposal = session?.blocks.find((block) => block.id === blockId)?.orchestration;
    if (!session || session.busy || proposal?.status !== "ready") {
      throw new Error("Wait for the proposal to finish before confirming.");
    }
    if (
      session.harness !== proposal.author.harness ||
      session.model !== proposal.author.model
    ) {
      throw new Error(
        "The lead model has changed. Switch back to the model shown on this card, or generate a new proposal.",
      );
    }
    const starting = updateOrchestrationCard(leadId, blockId, {
      ...proposal,
      status: "starting",
    })!;
    await upsertSession(starting);
    await orchestrator.startApproved(leadId, proposal);
    updateOrchestrationCard(leadId, blockId, { ...proposal, status: "approved" });
  } catch (error) {
    if (proposal) {
      updateOrchestrationCard(leadId, blockId, { ...proposal, status: "ready" });
    }
    const refused = goRefusalReason(error);
    if (refused !== null) {
      onSubmit(leadId, goRefusedPrompt(refused), [], { origin: "automated:orchestration" });
      return;
    }
    throw error;
  } finally {
    confirming.current.delete(leadId);
  }
}

function researchMoreOrchestrationCard(
  leadId: string,
  blockId: string,
  sessionsRef: MutableRefObject<Session[]>,
  updateOrchestrationCard: (
    leadId: string,
    blockId: string,
    proposal: OrchestrationProposal,
  ) => Session | undefined,
  onSubmit: OrchestrationHostInput["onSubmit"],
) {
  const session = sessionsRef.current.find((entry) => entry.id === leadId);
  const proposal = session?.blocks.find((block) => block.id === blockId)?.orchestration;
  if (!session || session.busy || !proposal) return;
  const replaced = replacedByResearch(proposal);
  if (!replaced) return;
  const closed = updateOrchestrationCard(leadId, blockId, replaced);
  if (closed) void upsertSession(closed).catch(console.error);
  const reopen = () => updateOrchestrationCard(leadId, blockId, proposal);
  try {
    void Promise.resolve(
      onSubmit(leadId, proposal.request, [], {
        origin: "automated:orchestration",
        intent: "orchestrate",
        orchestrationResearch: proposal,
      }),
    ).then((taken) => {
      if (!taken) reopen();
    }, reopen);
  } catch (error) {
    reopen();
    throw error;
  }
}

function useWorkerDetailTabOpener(input: OrchestrationHostInput) {
  const {
    tabs,
    setTabs,
    setActiveTabId,
    setComposerFocused,
    sessionsRef,
    projectCwdRef,
    workerDetailRequest,
    setWorkerDetailRequest,
  } = input;

  useEffect(() => {
    if (!workerDetailRequest) return;
    const { leadId, workers } = workerDetailRequest;
    const tab = tabs.find((entry) => leafIds(entry.layout).includes(leadId));
    if (!tab) {
      if (!sessionsRef.current.some((entry) => entry.id === leadId)) {
        setWorkerDetailRequest(null);
      }
      return;
    }
    setWorkerDetailRequest(null);
    const cwd =
      sessionsRef.current.find((entry) => entry.id === leadId)?.cwd ??
      projectCwdRef.current;
    const files = workers.map((worker) =>
      newAgentTab(worker.title, cwd, {
        sessionId: worker.sessionId,
        leadId,
        harness: worker.harness,
      }),
    );
    setTabs((prev) =>
      prev.map((entry) => {
        if (entry.id !== tab.id) return entry;
        const opened = files.reduce((next, file) => openEditorTab(next, file), entry);
        return files[0] ? openEditorTab(opened, files[0]) : opened;
      }),
    );
    setActiveTabId(tab.id);
    setComposerFocused(false);
  }, [tabs, workerDetailRequest]);
}

function editReadyOrchestrationCard(
  leadId: string,
  blockId: string,
  edited: OrchestrationProposal,
  confirming: MutableRefObject<Set<string>>,
  sessionsRef: MutableRefObject<Session[]>,
  updateOrchestrationCard: (
    leadId: string,
    blockId: string,
    proposal: OrchestrationProposal,
  ) => Session | undefined,
) {
  const session = sessionsRef.current.find((entry) => entry.id === leadId);
  const proposal = session?.blocks.find((block) => block.id === blockId)?.orchestration;
  if (
    !session ||
    session.busy ||
    proposal?.status !== "ready" ||
    confirming.current.has(leadId)
  ) {
    return;
  }
  const settings = validateOrchestrationSettings({
    ...proposal.settings,
    maxWorkers: edited.settings.maxWorkers,
  });
  updateOrchestrationCard(leadId, blockId, { ...proposal, settings, tasks: edited.tasks });
}

export function useOrchestrationWorkerAndProposalActions(input: OrchestrationHostInput) {
  const {
    sessionsRef, setSessions, inspectedWorkerId, setInspectedWorkerId,
    setWorkerDetailRequest, focusOpenSession, ensureOpenSession,
    onSelectHistorySession, onOpenApprovalSession, onSubmit,
  } = input;
  const confirmingOrchestration = useRef(new Set<string>());

  const queueWorkerPanes = useCallback(
    (workers: OrchestrationWorkerDetail[]) => {
      void prepareOrchestrationWorkerDetails(workers, {
        openLead: async (leadId) => {
          if (!focusOpenSession(leadId)) await onSelectHistorySession(leadId);
        },
        openWorker: ensureOpenSession,
        hasSession: (id) => sessionsRef.current.some((session) => session.id === id),
      })
        .then((request) => {
          if (request?.workers.length) setWorkerDetailRequest(request);
        })
        .catch(console.error);
    },
    [ensureOpenSession, focusOpenSession, onSelectHistorySession],
  );

  const onOpenWorkerDetails = useCallback(
    (worker: OrchestrationWorkerDetail) => {
      setInspectedWorkerId(worker.sessionId);
      queueWorkerPanes([worker]);
    },
    [queueWorkerPanes],
  );

  useWorkerDetailTabOpener(input);

  const orchestrationWorkers = useMemo(
    () => ({
      selectedId: inspectedWorkerId,
      inspect: setInspectedWorkerId,
      sessions: input.sessions,
      openDetails: onOpenWorkerDetails,
    }),
    [inspectedWorkerId, input.sessions, onOpenWorkerDetails],
  );

  const updateOrchestrationCard = useCallback(
    (leadId: string, blockId: string, proposal: OrchestrationProposal) => {
      const next = sessionsRef.current.map((session) =>
        session.id === leadId ? withOrchestrationProposal(session, blockId, proposal) : session,
      );
      sessionsRef.current = next;
      setSessions(next);
      return next.find((session) => session.id === leadId);
    },
    [],
  );

  const orchestrationActions = useMemo(
    () => ({
      open: onOpenApprovalSession,
      openAgents: queueWorkerPanes,
      update: (leadId: string, blockId: string, edited: OrchestrationProposal) =>
        editReadyOrchestrationCard(
          leadId, blockId, edited, confirmingOrchestration, sessionsRef, updateOrchestrationCard,
        ),
      confirm: (leadId: string, blockId: string) =>
        confirmOrchestrationCard(
          leadId, blockId, confirmingOrchestration, sessionsRef, updateOrchestrationCard, onSubmit,
        ),
      retry: (leadId: string, blockId: string) => {
        const session = sessionsRef.current.find((entry) => entry.id === leadId);
        const proposal = session?.blocks.find((block) => block.id === blockId)?.orchestration;
        if (!session || session.busy || !proposal) return;
        onSubmit(leadId, proposal.request, [], {
          origin: "automated:orchestration",
          intent: "orchestrate",
          orchestrationRetry: proposal,
        });
      },
      talkMore: (leadId: string, blockId: string) => {
        const session = sessionsRef.current.find((entry) => entry.id === leadId);
        const proposal = session?.blocks.find((block) => block.id === blockId)?.orchestration;
        if (!session || session.busy || proposal?.status !== "ready") return;
        onSubmit(leadId, TALK_MORE_PROMPT, [], { origin: "automated:orchestration" });
      },
      researchMore: (leadId: string, blockId: string) =>
        researchMoreOrchestrationCard(
          leadId, blockId, sessionsRef, updateOrchestrationCard, onSubmit,
        ),
    }),
    [onOpenApprovalSession, queueWorkerPanes, onSubmit, updateOrchestrationCard],
  );

  return { orchestrationWorkers, orchestrationActions };
}
