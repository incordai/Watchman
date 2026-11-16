import { useEffect, useState, useSyncExternalStore } from "react";
import {
  orchestrationByEngine,
  setOrchestrationByEngine,
} from "../../orchestration/engine/engineProposal";
import {
  HEARTBEAT_CHOICES,
  heartbeatLabel,
  loadHeartbeatMinutes,
  loadQuestionPopups,
  loadRoadmapContinuation,
  saveHeartbeatMinutes,
  saveQuestionPopups,
  saveRoadmapContinuation,
  subscribeAgentSettings,
} from "../model/agentSettings";
import { backgroundJobCoverage } from "../../sessions/model/heartbeat";
import { fetchRoadmapContinuation, saveRoadmapContinuationOnEngine } from "../model/roadmapContinuation";
import { loadAutoWorktree, saveAutoWorktree, subscribeAutoWorktree } from "../model/settings";
import {
  fetchSubagentLimit,
  saveSubagentLimit,
  SUBAGENT_LIMIT_WHY,
  type SubagentLimit,
} from "../model/subagentLimit";
import { Group, Row, Select, Toggle } from "./settingsControls";

/*
 * SETTINGS › AGENTS (the owner, 2026-11-15): every agent-related setting on one page, each with its one
 * line. The heartbeat and question popups are the desktop's own (`model/agentSettings.ts`); the sub-agent
 * limit and the roadmap's continuation are the engine's and are read from and saved to it
 * (`model/subagentLimit.ts`, `model/roadmapContinuation.ts`); the Orchestrator's runner and the new-agent
 * worktree switch moved here from Chat and Worktrees.
 */

export function AgentsPage() {
  return (
    <>
      <HeartbeatSetting />
      <SubagentLimitSetting />
      <AgentFlowSettings />
      <OrchestratorSetting />
      <NewAgentSetting />
    </>
  );
}

function HeartbeatSetting() {
  const minutes = useSyncExternalStore(subscribeAgentSettings, loadHeartbeatMinutes);
  const choices = HEARTBEAT_CHOICES.includes(minutes)
    ? HEARTBEAT_CHOICES
    : [...HEARTBEAT_CHOICES, minutes].sort((a, b) => a - b);
  return (
    <Group
      title="Heartbeat"
      description="Watchman checks on every agent at work in this window, so none sits idle with work left."
    >
      <Row
        id="agent-heartbeat"
        label="Heartbeat"
        description={`This often, an idle agent with a finished background job, an open roadmap or a card you just answered is told, once, exactly what to continue; one that has not moved over two checks raises a card saying what blocks it. ${backgroundJobCoverage()}`}
      >
        <Select
          label="Heartbeat"
          value={String(minutes)}
          options={choices.map((value) => ({ value: String(value), label: heartbeatLabel(value) }))}
          onChange={(value) => saveHeartbeatMinutes(Number(value))}
        />
      </Row>
    </Group>
  );
}

type LimitState = { kind: "loading" } | { kind: "ready"; limit: SubagentLimit } | { kind: "failed"; why: string };

function SubagentLimitSetting() {
  const [state, setState] = useState<LimitState>({ kind: "loading" });
  useEffect(() => {
    let current = true;
    fetchSubagentLimit().then(
      (limit) => {
        if (current) setState({ kind: "ready", limit });
      },
      () => {
        if (current) setState({ kind: "failed", why: "The memory engine did not answer, so the limit cannot be read." });
      },
    );
    return () => {
      current = false;
    };
  }, []);
  const change = (value: number) => {
    if (state.kind !== "ready") return;
    setState({ kind: "ready", limit: { ...state.limit, value } });
    saveSubagentLimit(value).then(
      (limit) => setState({ kind: "ready", limit }),
      (error: unknown) =>
        setState({ kind: "failed", why: error instanceof Error ? error.message : "The engine refused the change." }),
    );
  };
  const options =
    state.kind === "ready"
      ? Array.from({ length: state.limit.max - state.limit.min + 1 }, (_, index) => state.limit.min + index)
      : [];
  return (
    <Group title="Sub-agents" description="How many helpers one agent may run at the same time.">
      <Row id="subagent-limit" label="Sub-agents at once" description={`${SUBAGENT_LIMIT_WHY} The engine refuses the next one past this limit.`}>
        {state.kind === "ready" ? (
          <Select
            label="Sub-agents at once"
            value={String(state.limit.value)}
            options={options.map((value) => ({
              value: String(value),
              label: value === state.limit.fallback ? `${value} (default)` : String(value),
            }))}
            onChange={(value) => change(Number(value))}
          />
        ) : (
          <span className="text-[12px] text-content/45">{state.kind === "loading" ? "Reading…" : state.why}</span>
        )}
      </Row>
    </Group>
  );
}

function AgentFlowSettings() {
  const continuation = useSyncExternalStore(subscribeAgentSettings, loadRoadmapContinuation);
  const popups = useSyncExternalStore(subscribeAgentSettings, loadQuestionPopups);
  // The engine holds the switch (`model/roadmapContinuation.ts`): read once, and each change saved there.
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    fetchRoadmapContinuation().then(
      () => {
        if (current) setNote(null);
      },
      () => {
        if (current) setNote("The memory engine did not answer: this is this window's last copy of the switch.");
      },
    );
    return () => {
      current = false;
    };
  }, []);
  const switchContinuation = (on: boolean) => {
    saveRoadmapContinuation(on);
    saveRoadmapContinuationOnEngine(on).then(
      () => setNote(null),
      (error: unknown) => {
        saveRoadmapContinuation(!on);
        setNote(error instanceof Error ? error.message : "The memory engine refused the change.");
      },
    );
  };
  return (
    <Group title="Roadmap and questions" description="How an agent keeps going, and how it asks you things.">
      <Row
        id="roadmap-continuation"
        label="Roadmap continuation"
        description="An agent in a project with a roadmap is sent on to the next milestone until the roadmap is done. The memory engine keeps this switch: turned off, no agent is sent on, neither by its own CLI's stop hook nor by Watchman."
      >
        <Toggle label="Roadmap continuation" on={continuation} onChange={switchContinuation} />
        {note ? <span className="text-[12px] text-content/45">{note}</span> : null}
      </Row>
      <Row
        id="question-popups"
        label="Agent questions as popup cards"
        description="Every question an agent asks pops up as a card with its choices, wherever you are. Turned off, you answer it in its chat."
      >
        <Toggle label="Agent questions as popup cards" on={popups} onChange={saveQuestionPopups} />
      </Row>
    </Group>
  );
}

/**
 * Who runs the Orchestrator: Watchman, or the memory engine (M7, `features/orchestration/engine`). Read
 * when a plan starts, so a run keeps the choice it began with.
 */
function OrchestratorSetting() {
  const [byEngine, setByEngine] = useState(orchestrationByEngine);
  return (
    <Group
      title="Orchestrator"
      description="The lead you pick plans the work, then hands it to agents of its own."
    >
      <Row
        id="orchestration-engine"
        label="Let the memory engine run the Orchestrator"
        description="The memory engine plans from the project's memory, schedules the agents and decides what happens next; Watchman starts the agents, runs their turns and reports back. Only for a project the engine knows; elsewhere Watchman runs it as before."
      >
        <Toggle
          label="Let the memory engine run the Orchestrator"
          on={byEngine}
          onChange={(on) => {
            setOrchestrationByEngine(on);
            setByEngine(on);
          }}
        />
      </Row>
    </Group>
  );
}

/** Whether a second agent in a Git project starts in a worktree of its own. */
function NewAgentSetting() {
  const on = useSyncExternalStore(subscribeAutoWorktree, loadAutoWorktree);
  return (
    <Group
      title="New agents"
      description="Several agents can work on the same code at once without touching each other's files."
    >
      <Row
        id="auto-worktree"
        label="A second agent gets its own worktree"
        description="An agent working alone edits the project folder directly. An agent you start while another is working (or waiting on you) in the project folder gets a worktree and branch of its own, made when you send its first message. Pick Current checkout in the composer to keep it in the project folder. Automations and the Orchestrator keep their own choice."
      >
        <Toggle label="A second agent gets its own worktree" on={on} onChange={saveAutoWorktree} />
      </Row>
    </Group>
  );
}
