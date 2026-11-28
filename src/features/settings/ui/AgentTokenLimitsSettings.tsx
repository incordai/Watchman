// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useSyncExternalStore } from "react";
import {
  CLI_FOLD_PERCENT_STOPS,
  CONTEXT_WINDOW_STOPS,
  formatCliFoldStop,
  formatKeepTurnsStop,
  formatStepsStop,
  formatTokenStop,
  KEEP_TOOL_TURNS_STOPS,
  loadIncodeTokenLimits,
  MAX_STEPS_STOPS,
  REPLY_TOKEN_STOPS,
  saveIncodeTokenLimits,
  stopIndexFor,
  subscribeIncodeTokenLimits,
  syncIncodeTokenLimits,
} from "../model/incodeTokenLimits";
import { Group, Row, Slider } from "./settingsControls";

function SteppedLimitSlider({
  label,
  stops,
  value,
  format,
  scaleHint,
  onSelectValue,
}: {
  label: string;
  stops: readonly number[];
  value: number;
  format: (value: number) => string;
  scaleHint: string;
  onSelectValue: (next: number) => void;
}) {
  const idx = stopIndexFor(stops, value);
  const shown = stops[idx] ?? value;
  return (
    <div className="flex flex-col items-end gap-1">
      <Slider
        label={label}
        value={idx}
        min={0}
        max={stops.length - 1}
        step={1}
        display={format(shown)}
        onChange={(nextIdx) => {
          const picked = stops[nextIdx];
          if (picked !== undefined) onSelectValue(picked);
        }}
      />
      <span className="text-[10.5px] text-content/40">{scaleHint}</span>
    </div>
  );
}

export function AgentTokenLimitsSettings() {
  const limits = useSyncExternalStore(subscribeIncodeTokenLimits, loadIncodeTokenLimits);

  useEffect(() => {
    void syncIncodeTokenLimits();
  }, []);

  return (
    <>
      <Group
        title="Reply token limits"
        description="How much code or analysis Incode and its delegated sub-agents may generate in one reply. Drag to the right end for Unlimited."
      >
        <Row
          id="incode-max-tokens"
          label="Reply token limit"
          description="Maximum output tokens Incode asks for per reply when reading or writing full files (30K, 50K, 100K, or Unlimited at the right end of the bar)."
        >
          <SteppedLimitSlider
            label="Reply token limit"
            stops={REPLY_TOKEN_STOPS}
            value={limits.maxTokens}
            format={formatTokenStop}
            scaleHint="30K · 50K · 100K · Unlimited"
            onSelectValue={(maxTokens) => void saveIncodeTokenLimits({ maxTokens })}
          />
        </Row>

        <Row
          id="incode-sub-max-tokens"
          label="Sub-agent reply token limit"
          description="Maximum output tokens delegated Incode sub-agents may generate per reply (30K, 50K, 100K, or Unlimited at the right end of the bar)."
        >
          <SteppedLimitSlider
            label="Sub-agent reply token limit"
            stops={REPLY_TOKEN_STOPS}
            value={limits.subMaxTokens}
            format={formatTokenStop}
            scaleHint="30K · 50K · 100K · Unlimited"
            onSelectValue={(subMaxTokens) => void saveIncodeTokenLimits({ subMaxTokens })}
          />
        </Row>
      </Group>

      <Group
        title="Context & codebase-reading ceilings"
        description="Control when Incode compacts context, folds earlier file reads, or caps tool rounds within a single turn."
      >
        <Row
          id="incode-context-window"
          label="Auto-compact context window"
          description="Conversation size before Incode automatically summarizes older turns; drag to Unlimited to never auto-compact on its own."
        >
          <SteppedLimitSlider
            label="Auto-compact context window"
            stops={CONTEXT_WINDOW_STOPS}
            value={limits.contextWindow}
            format={formatTokenStop}
            scaleHint="128K · 200K · 500K · 1M · Unlimited"
            onSelectValue={(contextWindow) => void saveIncodeTokenLimits({ contextWindow })}
          />
        </Row>

        <Row
          id="incode-max-steps"
          label="Tool steps per turn"
          description="How many tool calls an Incode session may run in a single turn before stopping; Unlimited removes the 40-step ceiling for large codebase reads."
        >
          <SteppedLimitSlider
            label="Tool steps per turn"
            stops={MAX_STEPS_STOPS}
            value={limits.maxSteps}
            format={formatStepsStop}
            scaleHint="40 · 80 · 150 · 300 · Unlimited"
            onSelectValue={(maxSteps) => void saveIncodeTokenLimits({ maxSteps })}
          />
        </Row>

        <Row
          id="incode-keep-tool-turns"
          label="Unfolded code-read turns"
          description="How many recent turns keep their full file-read and tool outputs in context instead of folding them to tool names; Unlimited keeps every turn unfolded."
        >
          <SteppedLimitSlider
            label="Unfolded code-read turns"
            stops={KEEP_TOOL_TURNS_STOPS}
            value={limits.keepToolTurns}
            format={formatKeepTurnsStop}
            scaleHint="1 · 3 · 5 · 10 · Unlimited"
            onSelectValue={(keepToolTurns) => void saveIncodeTokenLimits({ keepToolTurns })}
          />
        </Row>

        <Row
          id="incode-cli-fold"
          label="CLI context fold threshold"
          description="How full an agent CLI's context window may get before Incode starts a fresh folded continuation; Unlimited never folds CLI sessions automatically."
        >
          <SteppedLimitSlider
            label="CLI context fold threshold"
            stops={CLI_FOLD_PERCENT_STOPS}
            value={limits.cliFoldAtPercent}
            format={formatCliFoldStop}
            scaleHint="60% · 75% · 85% · 95% · Unlimited"
            onSelectValue={(cliFoldAtPercent) => void saveIncodeTokenLimits({ cliFoldAtPercent })}
          />
        </Row>
      </Group>
    </>
  );
}
