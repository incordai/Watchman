// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useSyncExternalStore } from "react";
import {
  CHAT_REPLY_TOKEN_STOPS,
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

type LimitsSnapshot = ReturnType<typeof loadIncodeTokenLimits>;

function ReplyTokenLimitsGroup({ limits }: { limits: LimitsSnapshot }) {
  return (
    <Group
      title="Reply token limits"
      description="Coding sessions default to Max so full file writes never cut off mid-file; plain Chat replies have their own 30K cap by default."
    >
      <Row
        id="incode-max-tokens"
        label="Coding reply token limit"
        description="Maximum output tokens Incode asks for per coding reply when reading or writing files (defaults to Max at the right end of the bar)."
      >
        <SteppedLimitSlider
          label="Coding reply token limit"
          stops={REPLY_TOKEN_STOPS}
          value={limits.maxTokens}
          format={formatTokenStop}
          scaleHint="30K · 50K · 100K · Max"
          onSelectValue={(maxTokens) => void saveIncodeTokenLimits({ maxTokens })}
        />
      </Row>

      <Row
        id="incode-sub-max-tokens"
        label="Sub-agent reply token limit"
        description="Maximum output tokens delegated Incode sub-agents may generate per coding reply (defaults to Max)."
      >
        <SteppedLimitSlider
          label="Sub-agent reply token limit"
          stops={REPLY_TOKEN_STOPS}
          value={limits.subMaxTokens}
          format={formatTokenStop}
          scaleHint="30K · 50K · 100K · Max"
          onSelectValue={(subMaxTokens) => void saveIncodeTokenLimits({ subMaxTokens })}
        />
      </Row>

      <Row
        id="chat-max-tokens"
        label="Chat reply token limit"
        description="Separate output token limit for plain Chat replies on API models (defaults to 30K so casual chat stays bounded while coding runs at Max)."
      >
        <SteppedLimitSlider
          label="Chat reply token limit"
          stops={CHAT_REPLY_TOKEN_STOPS}
          value={limits.chatMaxTokens}
          format={formatTokenStop}
          scaleHint="8K · 16K · 30K · 50K · Max"
          onSelectValue={(chatMaxTokens) => void saveIncodeTokenLimits({ chatMaxTokens })}
        />
      </Row>
    </Group>
  );
}

function ContextCeilingsGroup({ limits }: { limits: LimitsSnapshot }) {
  return (
    <Group
      title="Context & codebase-reading ceilings"
      description="Control when Incode compacts context, folds earlier file reads, or caps tool rounds within a single turn."
    >
      <Row
        id="incode-context-window"
        label="Auto-compact context window"
        description="Conversation size before Incode automatically summarizes older turns; drag to Max to never auto-compact on its own."
      >
        <SteppedLimitSlider
          label="Auto-compact context window"
          stops={CONTEXT_WINDOW_STOPS}
          value={limits.contextWindow}
          format={formatTokenStop}
          scaleHint="128K · 200K · 500K · 1M · Max"
          onSelectValue={(contextWindow) => void saveIncodeTokenLimits({ contextWindow })}
        />
      </Row>

      <Row
        id="incode-max-steps"
        label="Tool steps per turn"
        description="How many tool calls an Incode session may run in a single turn before stopping; Max removes the step ceiling for large codebase reads."
      >
        <SteppedLimitSlider
          label="Tool steps per turn"
          stops={MAX_STEPS_STOPS}
          value={limits.maxSteps}
          format={formatStepsStop}
          scaleHint="40 · 80 · 150 · 300 · Max"
          onSelectValue={(maxSteps) => void saveIncodeTokenLimits({ maxSteps })}
        />
      </Row>

      <Row
        id="incode-keep-tool-turns"
        label="Unfolded code-read turns"
        description="How many recent turns keep their full file-read and tool outputs in context instead of folding them to tool names; Max keeps every turn unfolded."
      >
        <SteppedLimitSlider
          label="Unfolded code-read turns"
          stops={KEEP_TOOL_TURNS_STOPS}
          value={limits.keepToolTurns}
          format={formatKeepTurnsStop}
          scaleHint="1 · 3 · 5 · 10 · Max"
          onSelectValue={(keepToolTurns) => void saveIncodeTokenLimits({ keepToolTurns })}
        />
      </Row>

      <Row
        id="incode-cli-fold"
        label="CLI context fold threshold"
        description="How full an agent CLI's context window may get before Incode starts a fresh folded continuation; Max never folds CLI sessions automatically."
      >
        <SteppedLimitSlider
          label="CLI context fold threshold"
          stops={CLI_FOLD_PERCENT_STOPS}
          value={limits.cliFoldAtPercent}
          format={formatCliFoldStop}
          scaleHint="60% · 75% · 85% · 95% · Max"
          onSelectValue={(cliFoldAtPercent) => void saveIncodeTokenLimits({ cliFoldAtPercent })}
        />
      </Row>
    </Group>
  );
}

export function AgentTokenLimitsSettings() {
  const limits = useSyncExternalStore(subscribeIncodeTokenLimits, loadIncodeTokenLimits);

  useEffect(() => {
    void syncIncodeTokenLimits();
  }, []);

  return (
    <>
      <ReplyTokenLimitsGroup limits={limits} />
      <ContextCeilingsGroup limits={limits} />
    </>
  );
}
