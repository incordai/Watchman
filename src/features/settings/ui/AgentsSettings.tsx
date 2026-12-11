// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState, useSyncExternalStore } from "react";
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
import {
  ALL_AGENTS,
  formatMemory,
  MEMORY_NOT_COUNTED,
  memoryAdvice,
  memoryTotals,
  useAgentMemory,
  useAgentMemoryWatch,
} from "../../sessions/model/agentMemory";
import {
  loadAutoWorktree,
  loadCacheExpiryAction,
  saveAutoWorktree,
  saveCacheExpiryAction,
  subscribeAutoWorktree,
  type CacheExpiryAction,
} from "../model/settings";
import {
  fetchSubagentLimit,
  saveSubagentLimit,
  SUBAGENT_LIMIT_WHY,
  type SubagentLimit,
} from "../model/subagentLimit";
import {
  fetchHeartbeatTimeout,
  HEARTBEAT_EXTEND_CHOICES,
  HEARTBEAT_IDLE_CHOICES,
  HEARTBEAT_RETRY_CHOICES,
  retriesLabel,
  saveHeartbeatTimeout,
  secondsLabel,
  type HeartbeatTimeoutConfig,
} from "../model/heartbeatTimeout";
import { Group, Row, Segmented, Select, SettingsTabs, Toggle } from "./settingsControls";
import { AgentTokenLimitsSettings } from "./AgentTokenLimitsSettings";
import { OrchestratorRoles } from "./OrchestratorRolesSettings";
import { ModelTableSettings } from "./ModelTableSettings";
import { AgentModelsSettings } from "./AgentModelsSettings";
import { SubagentSettings } from "./SubagentSettings";
import { BtwSettings } from "./BtwSettings";
import { WorkloadIdentitySettings } from "./WorkloadIdentitySettings";
import { TOOLS_NOT_REACHED } from "../../agent-app/model/agentTools";
import { cacheLifetimeCoverage } from "../../sessions/model/cacheGuard";
import { sandboxPoolAvailable, sandboxPoolCanSetUp } from "../../../integrations/harness/core/sandboxPool";
import { setUpSandboxFromSettings } from "../../orchestration/model/sandboxSetup";

/*
 * SETTINGS › AGENTS (the owner, 2026-11-15): every agent-related setting on one page, each with its one
 * line. The heartbeat and question popups are the desktop's own (`model/agentSettings.ts`); the sub-agent
 * limit and the roadmap's continuation are the engine's and are read from and saved to it
 * (`model/subagentLimit.ts`, `model/roadmapContinuation.ts`); the Orchestrator's runner and the new-agent
 * worktree switch moved here from Chat and Worktrees.
 */

export function AgentsPage() {
  // Every running agent's memory, every few seconds while this page is open (`agentMemory.ts`).
  useAgentMemoryWatch("settings-agents", ALL_AGENTS);
  return (
    <SettingsTabs
      label="Agent sections"
      tabs={[
        {
          id: "sessions",
          label: "Sessions",
          description: "Heartbeat, live agent memory, prompt cache, and how agents ask questions.",
          settingIds: [
            "agent-heartbeat",
            "agent-memory",
            "machine-memory",
            "cache-expiry",
            "roadmap-continuation",
            "question-popups",
          ],
          content: (
            <>
              <HeartbeatSetting />
              <AgentMemorySetting />
              <CacheSetting />
              <AgentFlowSettings />
            </>
          ),
        },
        {
          id: "limits",
          label: "Limits",
          description: "Coding reply limits (Max by default), Chat reply limit (30K by default), context window, unfolded code turns, and tool steps per turn.",
          settingIds: [
            "incode-max-tokens",
            "incode-sub-max-tokens",
            "chat-max-tokens",
            "incode-context-window",
            "incode-max-steps",
            "incode-keep-tool-turns",
            "incode-cli-fold",
          ],
          content: <AgentTokenLimitsSettings />,
        },
        {
          id: "subagents",
          label: "Helpers",
          description: "How many helpers an agent runs at once, and which models sub-agents and side questions use.",
          settingIds: ["subagent-limit", "subagents", "subagents-cli", "btw", "btw-cli"],
          content: (
            <>
              <SubagentLimitSetting />
              <SubagentSettings />
              <BtwSettings />
            </>
          ),
        },
        {
          id: "models",
          label: "Models",
          description: "Model prices and scores.",
          settingIds: ["agent-models"],
          content: <ModelTableSetting />,
        },
        {
          // The background jobs' models in a tab of their own (the owner, 2026-11-27), a tab per agent and API service.
          id: "background",
          label: "Background",
          description: "Which model each background job uses: titles, the prompt reader, the auditor and Insi, the proxy.",
          settingIds: ["background-model", "job-model-background", "job-model-titles", "job-models-cli"],
          content: <AgentModelsSettings />,
        },
        {
          id: "orchestrator",
          label: "Orchestrator",
          description: "Lead planner, builder, code reader, sandbox, and new-agent worktrees.",
          settingIds: [
            "orchestrator-lead",
            "orchestrator-planner",
            "orchestrator-builder",
            "orchestrator-reader",
            "agy-sandbox",
            "auto-worktree",
          ],
          content: (
            <>
              <OrchestratorSetting />
              <SandboxSetting />
              <NewAgentSetting />
            </>
          ),
        },
        {
          id: "identity",
          label: "Identity",
          description: "Open-standard Workload Authorization Grants (Ed25519 JWKS, per-agent tokens, and external IdP exchange — free).",
          settingIds: ["wag-issuer", "wag-jwks", "wag-token-endpoint"],
          content: <WorkloadIdentitySettings />,
        },
        {
          id: "coverage",
          label: "Coverage",
          description: "What each of these works with, and where a provider is not covered.",
          settingIds: ["coverage-tools", "coverage-memory", "coverage-cache"],
          content: <EveryAgentCoverage />,
        },
      ]}
    />
  );
}

/**
 * EVERY AGENT, OR SAID WHERE NOT (the owner, 2026-11-15: everything built works for every agent
 * Watchman runs, and a provider that cannot be covered is named here, never silently left out).
 */
function EveryAgentCoverage() {
  const lifetimes = cacheLifetimeCoverage();
  const known = lifetimes.filter((entry) => !entry.says.startsWith("not known")).map((entry) => `${entry.name}: ${entry.says}`);
  const unknown = lifetimes.filter((entry) => entry.says.startsWith("not known")).map((entry) => entry.name);
  return (
    <Group title="Every agent" description="What each of these works with, and where a provider is not covered.">
      <Row id="coverage-tools" label="Watchman's terminal, browser and research" description={`Every provider's sessions are told of them and can call them. ${TOOLS_NOT_REACHED}`} />
      <Row id="coverage-memory" label="Memory per agent" description={`Counted for every provider's sessions. ${MEMORY_NOT_COUNTED}`} />
      <Row
        id="coverage-cache"
        label="Cache lifetime"
        description={`${known.join("; ")}. Not known for ${unknown.join(", ")}: their sessions get no cold notice, and the cache circle says the lifetime is not known.`}
      />
    </Group>
  );
}

type HeartbeatTimeoutState =
  | { kind: "loading" }
  | { kind: "ready"; config: HeartbeatTimeoutConfig }
  | { kind: "failed"; why: string };

function HeartbeatSetting() {
  const minutes = useSyncExternalStore(subscribeAgentSettings, loadHeartbeatMinutes);
  const choices = HEARTBEAT_CHOICES.includes(minutes)
    ? HEARTBEAT_CHOICES
    : [...HEARTBEAT_CHOICES, minutes].sort((a, b) => a - b);
  const [timeoutState, setTimeoutState] = useState<HeartbeatTimeoutState>({ kind: "loading" });
  const [fallbackDraft, setFallbackDraft] = useState("");

  useEffect(() => {
    let live = true;
    fetchHeartbeatTimeout().then(
      (config) => {
        if (!live) return;
        setTimeoutState({ kind: "ready", config });
        setFallbackDraft(config.fallbackModel);
      },
      () => {
        if (live) {
          setTimeoutState({
            kind: "failed",
            why: "The memory engine did not answer, so activity timeout settings cannot be read.",
          });
        }
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const updateTimeout = (patch: Partial<HeartbeatTimeoutConfig>) => {
    if (timeoutState.kind !== "ready") return;
    const optimistic: HeartbeatTimeoutConfig = { ...timeoutState.config, ...patch };
    setTimeoutState({ kind: "ready", config: optimistic });
    saveHeartbeatTimeout(patch).then(
      (saved) => {
        setTimeoutState({ kind: "ready", config: saved });
        setFallbackDraft(saved.fallbackModel);
      },
      (error: unknown) =>
        setTimeoutState({
          kind: "failed",
          why: error instanceof Error ? error.message : "The engine refused the change.",
        }),
    );
  };

  const idleChoices =
    timeoutState.kind === "ready" && !HEARTBEAT_IDLE_CHOICES.includes(timeoutState.config.idleTimeoutSecs)
      ? [...HEARTBEAT_IDLE_CHOICES, timeoutState.config.idleTimeoutSecs].sort((a, b) => a - b)
      : HEARTBEAT_IDLE_CHOICES;
  const extendChoices =
    timeoutState.kind === "ready" && !HEARTBEAT_EXTEND_CHOICES.includes(timeoutState.config.extendSecs)
      ? [...HEARTBEAT_EXTEND_CHOICES, timeoutState.config.extendSecs].sort((a, b) => a - b)
      : HEARTBEAT_EXTEND_CHOICES;

  return (
    <Group
      title="Heartbeat"
      description="Watchman checks on every agent at work in this window and extends live runs automatically instead of killing active models on a fixed clock."
    >
      <Row
        id="agent-heartbeat"
        label="Session check-in"
        description={`This often, an idle agent with a finished background job, an open roadmap or a card you just answered is told, once, exactly what to continue; one that has not moved over two checks raises a card saying what blocks it. ${backgroundJobCoverage()}`}
      >
        <Select
          label="Session check-in"
          value={String(minutes)}
          options={choices.map((value) => ({ value: String(value), label: heartbeatLabel(value) }))}
          onChange={(value) => saveHeartbeatMinutes(Number(value))}
        />
      </Row>
      <Row
        id="heartbeat-idle-timeout"
        label="Activity stall timeout"
        description="While an agent is actively streaming output or tool calls, Watchman keeps extending its run. It only stops and recovers after this much consecutive silence."
      >
        {timeoutState.kind === "ready" ? (
          <Select
            label="Activity stall timeout"
            value={String(timeoutState.config.idleTimeoutSecs)}
            options={idleChoices.map((value) => ({ value: String(value), label: secondsLabel(value) }))}
            onChange={(value) => updateTimeout({ idleTimeoutSecs: Number(value) })}
          />
        ) : (
          <span className="text-[12px] text-content/45">
            {timeoutState.kind === "loading" ? "Reading…" : timeoutState.why}
          </span>
        )}
      </Row>
      <Row
        id="heartbeat-extend-step"
        label="Auto-extend step"
        description="Extra budget added each time an active agent reaches its soft timer while still producing output."
      >
        {timeoutState.kind === "ready" ? (
          <Select
            label="Auto-extend step"
            value={String(timeoutState.config.extendSecs)}
            options={extendChoices.map((value) => ({ value: String(value), label: secondsLabel(value) }))}
            onChange={(value) => updateTimeout({ extendSecs: Number(value) })}
          />
        ) : (
          <span className="text-[12px] text-content/45">
            {timeoutState.kind === "loading" ? "Reading…" : "Unavailable"}
          </span>
        )}
      </Row>
      <Row
        id="heartbeat-stall-retries"
        label="Stall retries"
        description="How many times Watchman automatically restarts a stalled or failed run before giving up (inmem timeout --retries)."
      >
        {timeoutState.kind === "ready" ? (
          <Select
            label="Stall retries"
            value={String(timeoutState.config.retries)}
            options={HEARTBEAT_RETRY_CHOICES.map((value) => ({ value: String(value), label: retriesLabel(value) }))}
            onChange={(value) => updateTimeout({ retries: Number(value) })}
          />
        ) : (
          <span className="text-[12px] text-content/45">
            {timeoutState.kind === "loading" ? "Reading…" : "Unavailable"}
          </span>
        )}
      </Row>
      <Row
        id="heartbeat-fallback-model"
        label="Fallback model on retry"
        description="Optional model to re-allocate to if the first attempt stalls or fails (leave blank to retry the same model)."
      >
        {timeoutState.kind === "ready" ? (
          <div className="flex items-center gap-2">
            <input
              type="text"
              aria-label="Fallback model on retry"
              value={fallbackDraft}
              onChange={(e) => setFallbackDraft(e.target.value)}
              onBlur={() => {
                if (fallbackDraft.trim() !== timeoutState.config.fallbackModel) {
                  updateTimeout({ fallbackModel: fallbackDraft.trim() });
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.currentTarget.blur();
                }
              }}
              placeholder="Same model (or e.g. gemini-4-carbon)"
              className="h-7 w-56 rounded-md border border-content/10 bg-transparent px-2 text-[12px] text-content outline-none focus:border-content/25"
            />
          </div>
        ) : (
          <span className="text-[12px] text-content/45">
            {timeoutState.kind === "loading" ? "Reading…" : "Unavailable"}
          </span>
        )}
      </Row>
    </Group>
  );
}

/**
 * What the agents running in this window use now, and what the machine has free (the owner,
 * 2026-11-15: RAM is the real limit on an 8 GB Mac). Read only while this page is open.
 */
function AgentMemorySetting() {
  const reading = useAgentMemory();
  const { total, agents } = memoryTotals(reading);
  const free =
    reading?.freeBytes != null
      ? `${formatMemory(reading.freeBytes)}${reading.totalBytes ? ` of ${formatMemory(reading.totalBytes)}` : ""}`
      : reading
        ? "it could not be read on this machine"
        : "reading…";
  return (
    <Group
      title="Memory"
      description="What the agents running in this window use, read every few seconds while this page is open: each agent with its helpers and tool servers."
    >
      <Row
        id="agent-memory"
        label="Agents running now"
        description="Total memory used by agents currently running in this window."
        status={
          agents
            ? `${agents} ${agents === 1 ? "agent uses" : "agents use"} ${formatMemory(total)} in all. Each session in the list shows its own while it is on screen.`
            : "No agent is running in this window."
        }
      />
      <Row
        id="machine-memory"
        label="This machine's free memory"
        description="What this computer can give a new agent without slowing down."
        status={free}
      />
    </Group>
  );
}

type LimitState = { kind: "loading" } | { kind: "ready"; limit: SubagentLimit } | { kind: "failed"; why: string };

function SubagentLimitSetting() {
  const reading = useAgentMemory();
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
      <Row
        id="subagent-limit"
        label="Sub-agents at once"
        description={`${SUBAGENT_LIMIT_WHY} The engine refuses the next one past this limit. ${memoryAdvice(
          reading,
          state.kind === "ready" ? state.limit : undefined,
        )}`}
      >
        {state.kind === "ready" ? (
          <Select
            label="Sub-agents at once"
            value={String(state.limit.value)}
            options={options.map((value) => ({
              value: String(value),
              label: String(value),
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

/**
 * The cache guard's setting (`sessions/model/cacheGuard.ts` expiryAction, moved here from General
 * with the guard's cold notice, 2026-11-15): what happens to an idle session just before its prompt
 * cache runs out.
 */
function CacheSetting() {
  const [action, setAction] = useState<CacheExpiryAction>(loadCacheExpiryAction);
  return (
    <Group
      title="Prompt cache"
      description="An agent's provider keeps its conversation cached for a while after each message; a session idle past that sends all of it again, slower and at full price, and says so above the composer before you send."
    >
      <Row
        id="cache-expiry"
        label="Before the cache expires"
        description="5 minutes before an idle agent session's prompt cache runs out: save a handoff to memory and clear the context, so your next message starts fresh from it; or compact the context; or do nothing."
      >
        <Segmented
          label="Before the cache expires"
          value={action}
          options={[
            { value: "handoff", label: "Handoff + clear" },
            { value: "compact", label: "Compact" },
            { value: "off", label: "Off" },
          ]}
          onChange={(next) => {
            saveCacheExpiryAction(next);
            setAction(next);
          }}
        />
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
 * The Orchestrator's roles. The memory engine runs the one orchestrator (the owner, 2026-11-18): it plans from the
 * project's memory and decides what happens next; Watchman starts the agents and runs their turns. There is no
 * choice of who runs it.
 */
function OrchestratorSetting() {
  return (
    <Group
      title="Orchestrator"
      description="The lead you pick plans the work with the memory engine, then hands each module to an agent of its own."
    >
      <OrchestratorRoles />
    </Group>
  );
}

/**
 * Our sandbox for Antigravity's workers (the owner, 2026-11-25: the first-use question has a Settings button too;
 * `orchestration/model/sandboxSetup.ts`). Says whether it is ready and sets it up through Windows' permission prompt;
 * where it cannot be set up (off Windows, or no insbx) the button is off and the row says why.
 */
function SandboxSetting() {
  const [canSetUp, setCanSetUp] = useState<boolean | null>(null);
  const [ready, setReady] = useState<boolean | null>(null);
  const [working, setWorking] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void sandboxPoolCanSetUp().then((yes) => live && setCanSetUp(yes));
    void sandboxPoolAvailable().then((yes) => live && setReady(yes));
    return () => {
      live = false;
    };
  }, []);
  const setUp = async () => {
    setWorking(true);
    setNote(null);
    const result = await setUpSandboxFromSettings();
    setWorking(false);
    if (result.outcome === "ready") setReady(true);
    else if (result.outcome === "declined") setNote("Windows' permission was not given, so nothing changed.");
    else setNote(`The setup did not finish: ${result.detail}`);
  };
  return (
    <Group
      title="Sandbox"
      description="Antigravity's command line never asks before an edit; inside this sandbox its workers can change only their own worktree."
    >
      <Row
        id="agy-sandbox"
        label={ready ? "Sandbox is set up" : "Set up the sandbox"}
        description={
          note ??
          (canSetUp === false
            ? "Only on Windows: on this system Antigravity's workers already ask before their edits."
            : ready
              ? "Antigravity's workers edit in Supervised and Auto, each confined to its worktree."
              : "Needs administrator rights once: Windows will ask. Until then Antigravity plans, and Codex or Claude make the edits.")
        }
      >
        <button type="button" className="btn btn-ghost btn-sm" disabled={working || !canSetUp} onClick={() => void setUp()}>
          {working ? "Setting up…" : ready ? "Set up again" : "Set up"}
        </button>
      </Row>
    </Group>
  );
}

/**
 * The model table the orchestrator prices every task from (the owner, 2026-11-23), with the owner's corrections; its
 * figures drawn as charts (2026-11-27), each in a card of its own (`ModelTableSettings.tsx`).
 */
function ModelTableSetting() {
  return <ModelTableSettings />;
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
        description="An agent working alone edits the project folder directly. An agent you start while another is working (or waiting on you) in the project folder gets a worktree and branch of its own, made when you send its first message. Pick Current checkout in the composer to keep it in the project folder. The Orchestrator keeps its own choice."
      >
        <Toggle label="A second agent gets its own worktree" on={on} onChange={saveAutoWorktree} />
      </Row>
    </Group>
  );
}
