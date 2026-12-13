// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type {
  Attachment,
  ComposerTurnOptions,
  PlanBuildTarget,
  SecondOpinionMeta,
} from "../features/sessions/model/session";
import type { CiRepairRequest } from "../features/inbox/model/ciRepair";
import type { FollowUpBehavior } from "../features/settings/model/settings";
import type { NoteComposerCard } from "../features/notes";
import type { HandoffComposerCard } from "../features/sessions/model/handoff";
import type { OrchestrationProposal } from "../features/orchestration/model/orchestrationPlan";
import type { ControlOutcome } from "../features/orchestration/model/orchestration";
import type { SubmissionAcceptance } from "./model/submissionAcceptance";

/*
 * How a turn is sent to a session (`App.tsx` Workspace `submitSession`, and
 * `hooks/useSessionLaunch.ts` around it).
 */

export type SubmitOptions = ComposerTurnOptions & {
  ciRepair?: CiRepairRequest;
  /** Saved alongside the user turn; does not replace the submitted prompt. */
  ciContext?: string;
  secondOpinion?: SecondOpinionMeta;
  followUpBehavior?: FollowUpBehavior;
  noteCard?: NoteComposerCard;
  handoffCard?: HandoffComposerCard;
  queuedMessageId?: string;
  planBlockId?: string;
  buildTarget?: PlanBuildTarget;
  managed?: boolean;
  orchestrationRetry?: OrchestrationProposal;
  /** The card the owner pressed Research more on: the plan is made again from it (`researchMoreNote`). */
  orchestrationResearch?: OrchestrationProposal;
  appRequestId?: string;
  onSettled?: (outcome: ControlOutcome) => void;
  /** Generate a fresh title even when this is not the session's first turn. */
  refreshTitle?: boolean;
  /** Internal guard for the retry after resolving a renamed project. */
  projectLocationReady?: boolean;
  /** Bypass Haru read-only direct answers and force dispatch to the main coding model. */
  forceCoder?: boolean;
  /** Skip Haru intake packing for internal/automated turns. */
  skipHaruIntake?: boolean;
};

export type Submit = (
  sessionId: string,
  text: string,
  attachments?: Attachment[],
  options?: SubmitOptions,
) => SubmissionAcceptance;
