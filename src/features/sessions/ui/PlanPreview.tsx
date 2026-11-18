// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { AiIdea, CircleDashed, PanelRight, Play } from "../../../shared/ui/icons";
import { planSummary, planTitle } from "../model/plan";
import type { HarnessId, PlanBlockMeta, PlanBuildTarget } from "../model/session";
import { BuildTargetButton } from "./SecondOpinionButton";

type Props = {
  text: string;
  streaming?: boolean;
  busy?: boolean;
  plan?: PlanBlockMeta;
  harness?: HarnessId;
  model?: string;
  modelSettings?: Record<string, string>;
  onOpen?: () => void;
  onBuild?: (target?: PlanBuildTarget) => void;
};

export function PlanPreview({
  text,
  streaming,
  busy,
  plan,
  harness,
  model,
  modelSettings,
  onOpen,
  onBuild,
}: Props) {
  const title = planTitle(text);
  const summary = planSummary(text);
  const buildDisabled =
    busy ||
    streaming ||
    !text.trim() ||
    plan?.status === "streaming" ||
    plan?.status === "building" ||
    plan?.status === "built";
  const buildLabel =
    plan?.status === "building"
      ? "Building…"
      : plan?.status === "built"
        ? "Built"
        : "Build";

  return (
    <div className="mb-2 overflow-hidden rounded-[12px] border border-content/10 bg-content/7">
      <div className="flex items-start gap-2.5 px-3 py-2.5">
        {streaming ? (
          <CircleDashed
            className="mt-0.5 size-4 shrink-0 text-content/40"
            strokeWidth={1.75}
          />
        ) : (
          <AiIdea
            className="mt-0.5 size-4 shrink-0 text-content/40"
            strokeWidth={1.75}
          />
        )}
        <div className="min-w-0 flex-1">
          {onOpen ? (
            <button
              type="button"
              className="block w-full truncate text-left font-sans text-[13px] font-medium text-content/90 hover:text-yellow-100"
              title={title}
              onClick={onOpen}
            >
              {title}
            </button>
          ) : (
            <span
              className="block truncate font-sans text-[13px] font-medium text-content/90"
              title={title}
            >
              {title}
            </span>
          )}
          {summary ? (
            <p className="mt-0.5 line-clamp-3 font-sans text-[12px] leading-4.5 text-content/50">
              {summary}
            </p>
          ) : null}
          {onOpen || onBuild ? (
            <div className="mt-2 flex items-center justify-end gap-1.5">
              {onOpen ? (
                <button
                  type="button"
                  title="Open in pane"
                  aria-label="Open plan in pane"
                  className="btn btn-xs font-sans"
                  onClick={onOpen}
                >
                  <PanelRight className="size-3" strokeWidth={1.75} />
                  Open
                </button>
              ) : null}
              {onBuild ? (
                <div className="flex items-center font-sans">
                  <button
                    type="button"
                    title="Build this plan"
                    disabled={buildDisabled}
                    className={`btn btn-primary btn-xs font-sans ${harness ? "rounded-r-none" : ""}`}
                    onClick={() => onBuild()}
                  >
                    <Play className="size-3" strokeWidth={1.75} />
                    {buildLabel}
                  </button>
                  {harness ? (
                    <BuildTargetButton
                      from={harness}
                      model={model}
                      settings={modelSettings}
                      disabled={buildDisabled}
                      onPick={onBuild}
                    />
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
