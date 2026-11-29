// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ReactNode, RefObject } from "react";
import { worksHere } from "../../../platform/web/surface";
import {
  AiIdea,
  Check,
  CircleDashed,
  CursorMagicSelection,
  FilePlus,
  Globe,
  Plus,
  Share,
  X,
} from "../../../shared/ui/icons";
import { HARNESSES, HARNESS_TITLE, type HarnessId } from "../model/session";
import { modelsFor } from "../model/models";
import { leadSwitch, plannerPick } from "../../orchestration/model/orchestratorRoles";
import { Popover } from "../../../shared/ui/Popover";
import { PLAN_COMMAND } from "../model/plan";
import { WhiteboardChip, WhiteboardMenuItem } from "../../whiteboard/ui/WhiteboardModeSwitch";
import { whiteboardMode } from "../../whiteboard/model/whiteboardMode";
import { OPERATOR_COMMAND } from "../model/operatorCommand";
import { ORCHESTRATOR_COMMAND } from "../model/orchestratorCommand";
import { DRAFT_COMMAND } from "../model/draftCommand";
import {
  STAGE_DESCRIPTION,
  STAGE_PILL,
  type StageJob,
} from "../../orchestration/model/orchestrationStage";
import { ModeCommandPill } from "./modeCommands";
import { markIntroDone } from "../../explain/model/orchestratorIntro";
import { ToolButton } from "./ComposerMessageQueue";

type PlusModeActions = {
  hideTopBar: boolean;
  sessionId?: string;
  harness: HarnessId;
  model: string;
  draftWorkspace: boolean;
  modelHarnessAvailable?: (id: HarnessId) => boolean;
  onModelChange: (harness: HarnessId, model: string, userPick?: boolean) => void;
  stageRows: boolean;
  orchestrationActive: boolean;
  orchestrationStage: StageJob | null;
  planActive: boolean;
  operatorActive: boolean;
  draftActive: boolean;
  researchSelected: boolean;
  researchAvailable: boolean;
  canSaveDraft: boolean;
  hasSaveDraftHandler: boolean;
  whiteboardKey: Parameters<typeof whiteboardMode.set>[0] | null;
  whiteboardOn: boolean;
  pickStage: (job: StageJob) => void;
  setOrchestrationStage: (stage: StageJob | null) => void;
  setOrchestrationOff: (off: boolean) => void;
  setPlanSelected: (next: boolean) => void;
  setOperatorSelected: (next: boolean) => void;
  setDraftSelected: (next: boolean) => void;
  setResearchSelected: (updater: boolean | ((prev: boolean) => boolean)) => void;
  setPlusOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  clearLeadingMode: (name: string) => void;
  onRefocus: () => void;
};

function OrchestratorMenuRow({ a }: { a: PlusModeActions }) {
  return (
    <button
      type="button"
      aria-pressed={a.orchestrationActive}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        if (a.orchestrationActive && a.orchestrationStage) {
          a.setOrchestrationStage(null);
          a.setPlusOpen(false);
          a.onRefocus();
          return;
        }
        a.setOrchestrationOff(a.orchestrationActive);
        a.setOrchestrationStage(null);
        if (a.orchestrationActive) {
          a.clearLeadingMode(ORCHESTRATOR_COMMAND.name);
          if (a.sessionId) markIntroDone(a.sessionId);
        } else {
          const installed = HARNESSES.filter((id) => a.modelHarnessAvailable?.(id) ?? true);
          const next = leadSwitch(
            plannerPick(installed, modelsFor, a.harness),
            { harness: a.harness, model: a.model },
            a.draftWorkspace,
          );
          if (next) a.onModelChange(next.harness, next.model);
        }
        a.setPlanSelected(false);
        a.setOperatorSelected(false);
        a.setDraftSelected(false);
        a.setPlusOpen(false);
        a.onRefocus();
      }}
      className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left text-content hover:bg-content/10"
    >
      <Share className="mt-0.5 size-4 shrink-0 text-fuchsia-300/65" />
      <span className="min-w-0 flex-1">
        <span className="block text-[13px]">Orchestrator</span>
        <span className="block truncate whitespace-nowrap text-[11px] leading-4 text-content/45">
          Plan and coordinate agent work
        </span>
      </span>
      {a.orchestrationActive && !a.orchestrationStage ? (
        <Check className="mt-0.5 size-3.5 shrink-0 text-fuchsia-300/80" />
      ) : null}
    </button>
  );
}

function DraftResearchAndWhiteboardRows({ a }: { a: PlusModeActions }) {
  const draftChecked = a.stageRows ? a.orchestrationStage === "drafting" : a.draftActive;
  const researchChecked = a.stageRows ? a.orchestrationStage === "research" : a.researchSelected;
  return (
    <>
      {a.stageRows || (a.canSaveDraft && a.hasSaveDraftHandler) ? (
        <button
          type="button"
          aria-pressed={draftChecked}
          data-orchestration-stage={a.stageRows ? "drafting" : undefined}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (a.stageRows) return a.pickStage("drafting");
            a.setDraftSelected(!a.draftActive);
            if (a.draftActive) a.clearLeadingMode(DRAFT_COMMAND.name);
            a.setPlanSelected(false);
            a.setOperatorSelected(false);
            a.setPlusOpen(false);
            a.onRefocus();
          }}
          className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left text-content hover:bg-content/10"
        >
          <CircleDashed className="mt-0.5 size-4 shrink-0 text-content/60" />
          <span className="min-w-0 flex-1">
            <span className="block text-[13px]">Draft</span>
            <span className="block truncate whitespace-nowrap text-[11px] leading-4 text-content/45">
              {a.stageRows
                ? STAGE_DESCRIPTION.drafting
                : "Save this message without starting the agent"}
            </span>
          </span>
          {draftChecked ? <Check className="mt-0.5 size-3.5 shrink-0 text-accent" /> : null}
        </button>
      ) : null}
      {a.stageRows || a.researchAvailable ? (
        <button
          type="button"
          aria-pressed={researchChecked}
          data-orchestration-stage={a.stageRows ? "research" : undefined}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (a.stageRows) return a.pickStage("research");
            a.setResearchSelected((selected) => !selected);
            a.setDraftSelected(false);
            a.setPlusOpen(false);
            a.onRefocus();
          }}
          className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left text-content hover:bg-content/10"
        >
          <Globe className="mt-0.5 size-4 shrink-0 text-accent/80" />
          <span className="min-w-0 flex-1">
            <span className="block text-[13px]">Research</span>
            <span className="block truncate whitespace-nowrap text-[11px] leading-4 text-content/45">
              {a.stageRows
                ? STAGE_DESCRIPTION.research
                : "Small models search the web before the turn"}
            </span>
          </span>
          {researchChecked ? <Check className="mt-0.5 size-3.5 shrink-0 text-accent/80" /> : null}
        </button>
      ) : null}
      {a.whiteboardKey ? (
        <WhiteboardMenuItem
          on={a.whiteboardOn}
          onToggle={() => {
            whiteboardMode.set(a.whiteboardKey!, !a.whiteboardOn);
            a.setPlusOpen(false);
            a.onRefocus();
          }}
        />
      ) : null}
    </>
  );
}

function DefaultPlusMenuRows({
  uploadRow,
  a,
}: {
  uploadRow: ReactNode;
  a: PlusModeActions;
}) {
  const planChecked = a.stageRows ? a.orchestrationStage === "planning" : a.planActive;
  return (
    <>
      <p className="px-2 pb-1 pt-0.5 text-[10px] font-medium uppercase tracking-wide text-content/40">
        Add to message
      </p>
      {uploadRow}
      <button
        type="button"
        aria-pressed={planChecked}
        data-orchestration-stage={a.stageRows ? "planning" : undefined}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (a.stageRows) return a.pickStage("planning");
          a.setPlanSelected(!a.planActive);
          if (a.planActive) a.clearLeadingMode(PLAN_COMMAND.name);
          a.setOperatorSelected(false);
          a.setDraftSelected(false);
          a.setPlusOpen(false);
          a.onRefocus();
        }}
        className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left text-content hover:bg-content/10"
      >
        <AiIdea className="mt-0.5 size-4 shrink-0 text-yellow-300/80" />
        <span className="min-w-0 flex-1">
          <span className="block text-[13px]">Plan mode</span>
          <span className="block truncate whitespace-nowrap text-[11px] leading-4 text-content/45">
            {a.stageRows ? STAGE_DESCRIPTION.planning : "Review a plan before building"}
          </span>
        </span>
        {planChecked ? <Check className="mt-0.5 size-3.5 shrink-0 text-accent" /> : null}
      </button>
      <button
        type="button"
        aria-pressed={a.operatorActive}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          a.setOperatorSelected(!a.operatorActive);
          if (a.operatorActive) a.clearLeadingMode(OPERATOR_COMMAND.name);
          a.setPlanSelected(false);
          a.setDraftSelected(false);
          a.setPlusOpen(false);
          a.onRefocus();
        }}
        className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left text-content hover:bg-content/10"
      >
        <CursorMagicSelection className="mt-0.5 size-4 shrink-0 text-accent/80" />
        <span className="min-w-0 flex-1">
          <span className="block text-[13px]">Operator</span>
          <span className="block truncate whitespace-nowrap text-[11px] leading-4 text-content/45">
            Give this thread access to Watchman
          </span>
        </span>
        {a.operatorActive ? <Check className="mt-0.5 size-3.5 shrink-0 text-accent/80" /> : null}
      </button>
      {!a.hideTopBar ? <OrchestratorMenuRow a={a} /> : null}
      <DraftResearchAndWhiteboardRows a={a} />
    </>
  );
}

export function ComposerPlusAndModePills({
  plusRef,
  compact,
  plusOpen,
  plusMenu,
  plusLabel,
  plusChip,
  attachmentsSupported,
  attachFromPicker,
  actions: a,
}: {
  plusRef: RefObject<HTMLDivElement | null>;
  compact: boolean;
  plusOpen: boolean;
  plusMenu?: (close: () => void) => ReactNode;
  plusLabel?: string;
  plusChip?: ReactNode;
  attachmentsSupported: boolean;
  attachFromPicker: () => void;
  actions: PlusModeActions;
}) {
  const uploadRow = worksHere("composer:upload-file") ? (
    <button
      type="button"
      disabled={!attachmentsSupported}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        a.setPlusOpen(false);
        attachFromPicker();
      }}
      className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left text-content hover:bg-content/10 disabled:cursor-not-allowed disabled:opacity-40"
    >
      <FilePlus className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0">
        <span className="block text-[13px]">Upload file</span>
        <span className="block truncate whitespace-nowrap text-[11px] leading-4 text-content/45">
          {attachmentsSupported
            ? "Attach files or images"
            : `${HARNESS_TITLE[a.harness]} does not support attachments`}
        </span>
      </span>
    </button>
  ) : null;

  return (
    <>
      <div ref={plusRef} className={compact && !plusMenu ? "hidden" : "relative shrink-0"}>
        <ToolButton
          label={plusLabel ?? (plusMenu ? "Choose who to talk to" : "Add files or choose a mode")}
          active={plusOpen}
          onClick={() => a.setPlusOpen((open) => !open)}
        >
          <Plus className="size-3.5" strokeWidth={1.5} />
        </ToolButton>
        {plusOpen && plusMenu ? (
          <Popover
            anchor={plusRef}
            side="top"
            align="start"
            width={250}
            onDismiss={() => a.setPlusOpen(false)}
            ignore="[data-composer-plus]"
            data-composer-plus
            className="p-1.5"
          >
            {plusMenu(() => a.setPlusOpen(false))}
            {uploadRow}
          </Popover>
        ) : plusOpen ? (
          <Popover
            anchor={plusRef}
            side="top"
            align="start"
            width={250}
            onDismiss={() => a.setPlusOpen(false)}
            data-composer-plus
            className="p-1.5"
          >
            <DefaultPlusMenuRows uploadRow={uploadRow} a={a} />
          </Popover>
        ) : null}
      </div>
      {plusChip}
      {!compact ? <ComposerActiveModePills a={a} /> : null}
    </>
  );
}

function ComposerActiveModePills({ a }: { a: PlusModeActions }) {
  return (
    <>
      {a.operatorActive ? (
        <ModeCommandPill
          name={OPERATOR_COMMAND.name}
          onClear={() => {
            a.setOperatorSelected(false);
            a.clearLeadingMode(OPERATOR_COMMAND.name);
            a.onRefocus();
          }}
        />
      ) : null}
      {a.orchestrationActive ? (
        <ModeCommandPill
          name={ORCHESTRATOR_COMMAND.name}
          stage={a.orchestrationStage ? STAGE_PILL[a.orchestrationStage] : undefined}
          onClear={() => {
            if (a.orchestrationStage) {
              a.setOrchestrationStage(null);
            } else {
              a.setOrchestrationOff(true);
              a.clearLeadingMode(ORCHESTRATOR_COMMAND.name);
              if (a.sessionId) markIntroDone(a.sessionId);
            }
            a.onRefocus();
          }}
        />
      ) : null}
      {a.planActive ? (
        <ModeCommandPill
          name={PLAN_COMMAND.name}
          onClear={() => {
            a.setPlanSelected(false);
            a.clearLeadingMode(PLAN_COMMAND.name);
            a.onRefocus();
          }}
        />
      ) : null}
      {a.draftActive ? (
        <ModeCommandPill
          name={DRAFT_COMMAND.name}
          onClear={() => {
            a.setDraftSelected(false);
            a.clearLeadingMode(DRAFT_COMMAND.name);
            a.onRefocus();
          }}
        />
      ) : null}
      {a.whiteboardKey ? (
        <WhiteboardChip
          on={a.whiteboardOn}
          onClear={() => {
            whiteboardMode.set(a.whiteboardKey!, false);
            a.onRefocus();
          }}
        />
      ) : null}
      {a.researchSelected && a.researchAvailable ? (
        <button
          type="button"
          title="Turn off Research"
          aria-label="Turn off Research"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            a.setResearchSelected(false);
            a.onRefocus();
          }}
          className="flex h-6.5 shrink-0 items-center gap-1 rounded-md bg-accent/15 px-1.5 text-[11px] font-medium text-accent hover:bg-accent/20"
        >
          <Globe className="size-3.5" />
          Research
          <X className="size-3" />
        </button>
      ) : null}
    </>
  );
}
