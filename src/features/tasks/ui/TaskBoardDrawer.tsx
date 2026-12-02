// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
} from "react";
import {
  CheckCircle,
  CircleAlert,
  FolderTree,
  ListBullet,
  Play,
  Plus,
  RefreshCw,
  Shield,
  X,
} from "../../../shared/ui/icons";
import {
  activeTaskIdForProject,
  appendTaskScratchpad,
  getTask,
  listTasks,
  openTask,
  refreshTaskRepoMap,
  setActiveTaskIdForProject,
  subscribeActiveTask,
  updateTaskState,
  type RealTestResult,
  type RealTestSpec,
  type TaskGateResult,
  type TaskHandoff,
  type TaskReview,
  type TaskScratchpadEntry,
  type TaskScratchpadKind,
  type TaskSnapshot,
  type TaskStage,
  type TaskSummary,
  type TaskTraceEvent,
} from "../model/taskBoard";

type BoardTab = "scratchpad" | "handoffs" | "reviews" | "trace";

const SCRATCHPAD_KINDS: readonly TaskScratchpadKind[] = [
  "note",
  "fact",
  "decision",
  "command",
  "blocker",
];

function stageTone(stage: TaskStage): string {
  switch (stage) {
    case "done":
      return "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300";
    case "escalated":
      return "bg-red-500/15 text-red-600 dark:text-red-300";
    case "approval":
      return "bg-amber-500/15 text-amber-700 dark:text-amber-300";
    case "review":
    case "gate":
      return "bg-sky-500/15 text-sky-700 dark:text-sky-300";
    default:
      return "bg-content/10 text-content/75";
  }
}

function kindTone(kind: TaskScratchpadKind): string {
  switch (kind) {
    case "blocker":
      return "bg-red-500/15 text-red-600 dark:text-red-300";
    case "decision":
      return "bg-violet-500/15 text-violet-600 dark:text-violet-300";
    case "command":
      return "bg-sky-500/15 text-sky-700 dark:text-sky-300";
    case "fact":
      return "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300";
    default:
      return "bg-content/10 text-content/65";
  }
}

function formatTs(ts: string | number | undefined): string {
  if (ts == null) return "";
  const date = typeof ts === "number" ? new Date(ts > 1e10 ? ts : ts * 1000) : new Date(ts);
  if (Number.isNaN(date.getTime())) return String(ts);
  return date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function formatCost(cost: number): string {
  return `$${cost.toFixed(cost >= 1 ? 2 : 3)}`;
}

function agentTag(agent?: string | null, account?: string | null): string {
  if (!agent) return "unassigned";
  return account ? `${agent} · ${account}` : agent;
}

export function TaskBoardDrawer({
  open,
  cwd,
  onClose,
}: {
  open: boolean;
  cwd: string;
  onClose: () => void;
}) {
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    activeTaskIdForProject(cwd),
  );
  const [snapshot, setSnapshot] = useState<TaskSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorGuide, setErrorGuide] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [emptyGuide, setEmptyGuide] = useState<string | null>(null);
  const [tab, setTab] = useState<BoardTab>("scratchpad");
  const [creating, setCreating] = useState(false);

  // New-task form state
  const [newTitle, setNewTitle] = useState("");
  const [newGoal, setNewGoal] = useState("");
  const [newAcceptance, setNewAcceptance] = useState("");

  // Scratchpad append form state
  const [padKind, setPadKind] = useState<TaskScratchpadKind>("note");
  const [padBody, setPadBody] = useState("");

  const showError = (message: string, guide?: string | null) => {
    const cleanGuide = guide?.trim() || null;
    if (cleanGuide) {
      const stripped = message
        .replace(/\s*—\s*Next step:\s*.*$/i, "")
        .trim();
      setError(stripped || message);
      setErrorGuide(cleanGuide);
    } else {
      setError(message);
      setErrorGuide(null);
    }
  };

  const clearError = () => {
    setError(null);
    setErrorGuide(null);
  };

  const loadBoard = useCallback(
    async (preferredId?: string | null) => {
      if (!cwd.trim()) return;
      setLoading(true);
      setError(null);
      setErrorGuide(null);
      try {
        const listed = await listTasks(cwd);
        if (listed.error) {
          const cleanGuide = listed.next_step?.trim() || null;
          setError(
            cleanGuide
              ? listed.error.replace(/\s*—\s*Next step:\s*.*$/i, "").trim()
              : listed.error,
          );
          setErrorGuide(cleanGuide);
          setTasks([]);
          setSnapshot(null);
          return;
        }
        setTasks(listed.tasks);
        setEmptyGuide(listed.next_step?.trim() || null);
        const target =
          preferredId !== undefined
            ? preferredId
            : activeTaskIdForProject(cwd) ?? listed.tasks[0]?.task_id ?? null;
        const resolved =
          target && listed.tasks.some((item) => item.task_id === target)
            ? target
            : listed.tasks[0]?.task_id ?? null;
        setSelectedId(resolved);
        if (resolved) {
          setActiveTaskIdForProject(cwd, resolved);
          const snap = await getTask(cwd, resolved);
          setSnapshot(snap);
        } else {
          setSnapshot(null);
        }
      } finally {
        setLoading(false);
      }
    },
    [cwd],
  );

  useEffect(() => {
    if (!open) return;
    void loadBoard();
  }, [loadBoard, open]);

  useEffect(() => {
    if (!open) return;
    return subscribeActiveTask(() => {
      const next = activeTaskIdForProject(cwd);
      setSelectedId((prev) => (prev === next ? prev : next));
    });
  }, [cwd, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, open]);

  if (!open) return null;

  const selectTask = async (taskId: string) => {
    const clean = taskId.trim() || null;
    setSelectedId(clean);
    setActiveTaskIdForProject(cwd, clean);
    if (!clean) {
      setSnapshot(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const snap = await getTask(cwd, clean);
      setSnapshot(snap);
    } finally {
      setLoading(false);
    }
  };

  const handleCreateTask = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const title = newTitle.trim();
    const goal = newGoal.trim();
    if (!title || !goal || busyAction) return;
    setBusyAction("create");
    clearError();
    setNotice(null);
    try {
      const acceptance = newAcceptance
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      const res = await openTask({
        cwd,
        title,
        goal,
        ...(acceptance.length > 0 ? { acceptance } : {}),
      });
      if (!res.ok || !res.state) {
        showError(res.error ?? "Could not create task", res.next_step);
        return;
      }
      setNewTitle("");
      setNewGoal("");
      setNewAcceptance("");
      setCreating(false);
      setActiveTaskIdForProject(cwd, res.state.task_id);
      await loadBoard(res.state.task_id);
    } finally {
      setBusyAction(null);
    }
  };

  const handleAppendScratchpad = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const body = padBody.trim();
    if (!selectedId || !body || busyAction) return;
    setBusyAction("scratchpad");
    clearError();
    try {
      const res = await appendTaskScratchpad(selectedId, {
        cwd,
        agent: "owner",
        kind: padKind,
        body,
      });
      if (!res.ok) {
        showError(res.error ?? "Could not append to scratchpad", res.next_step);
        return;
      }
      setPadBody("");
      const snap = await getTask(cwd, selectedId);
      if (snap) setSnapshot(snap);
    } finally {
      setBusyAction(null);
    }
  };

  const handleStateAction = async (action: "approve" | "resume") => {
    if (!selectedId || busyAction) return;
    setBusyAction(action);
    clearError();
    setNotice(null);
    try {
      const res = await updateTaskState(selectedId, { cwd, action });
      if (!res.ok) {
        showError(res.error ?? `Could not ${action} task`, res.next_step);
        return;
      }
      setNotice(action === "approve" ? "Task approved." : "Task resumed.");
      await loadBoard(selectedId);
    } finally {
      setBusyAction(null);
    }
  };

  const handleRepoMap = async () => {
    if (busyAction) return;
    setBusyAction("repo-map");
    clearError();
    setNotice(null);
    try {
      const res = await refreshTaskRepoMap(cwd);
      if (!res.ok) {
        showError(res.error ?? "Could not generate repo map", res.next_step);
        return;
      }
      setNotice(
        `Repo map updated${res.lines ? ` (${res.lines} lines)` : ""}${res.path ? ` · ${res.path}` : ""}.`,
      );
      if (selectedId) {
        const snap = await getTask(cwd, selectedId);
        if (snap) setSnapshot(snap);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const state = snapshot?.state ?? null;
  const needsDecision =
    state !== null &&
    (state.status === "waiting_approval" ||
      state.status === "escalated" ||
      state.stage === "approval" ||
      state.stage === "escalated");

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/45 p-3 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside
        role="dialog"
        aria-label="Task blackboard"
        data-task-board-drawer
        className="liquid-glass flex h-full w-full max-w-[540px] flex-col overflow-hidden rounded-2xl bg-[color-mix(in_srgb,var(--color-background-base)_86%,transparent)] text-content shadow-2xl"
      >
        {/* Top bar */}
        <div className="flex items-center gap-2 border-b border-stroke px-3.5 py-2.5">
          <ListBullet className="size-4 shrink-0 text-accent" strokeWidth={1.75} aria-hidden />
          <select
            aria-label="Select task"
            value={selectedId ?? ""}
            onChange={(event) => void selectTask(event.target.value)}
            className="min-w-0 flex-1 truncate rounded-md border border-content/10 bg-content/[0.04] px-2 py-1 text-[12px] font-medium text-content outline-none focus:border-accent"
          >
            {tasks.length === 0 ? (
              <option value="">No tasks yet</option>
            ) : (
              tasks.map((task) => (
                <option key={task.task_id} value={task.task_id}>
                  {task.title} ({task.stage})
                </option>
              ))
            )}
          </select>
          <button
            type="button"
            onClick={() => setCreating((v) => !v)}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-content/10 px-2 py-1 text-[11.5px] font-medium text-content/80 hover:bg-content/10 hover:text-content"
          >
            <Plus className="size-3" strokeWidth={1.75} aria-hidden />
            New task
          </button>
          <button
            type="button"
            disabled={Boolean(busyAction)}
            onClick={() => void handleRepoMap()}
            title="Refresh repo map"
            aria-label="Refresh repo map"
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-content/10 px-2 py-1 text-[11.5px] text-content/70 hover:bg-content/10 hover:text-content disabled:opacity-40"
          >
            <FolderTree className="size-3" strokeWidth={1.75} aria-hidden />
            Repo map
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadBoard(selectedId)}
            title="Refresh task blackboard"
            aria-label="Refresh task blackboard"
            className="grid size-7 shrink-0 place-items-center rounded-md text-content/55 hover:bg-content/10 hover:text-content disabled:opacity-40"
          >
            <RefreshCw
              className={`size-3.5 ${loading ? "animate-spin" : ""}`}
              strokeWidth={1.75}
              aria-hidden
            />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close task blackboard"
            className="grid size-7 shrink-0 place-items-center rounded-md text-content/55 hover:bg-content/10 hover:text-content"
          >
            <X className="size-3.5" strokeWidth={1.75} aria-hidden />
          </button>
        </div>

        {/* Inline + New task form */}
        {creating ? (
          <form
            onSubmit={(event) => void handleCreateTask(event)}
            className="space-y-2 border-b border-stroke bg-content/[0.025] px-3.5 py-3"
          >
            <div className="text-[11.5px] font-medium text-content/80">
              Create task blackboard
            </div>
            <input
              type="text"
              required
              value={newTitle}
              onChange={(event) => setNewTitle(event.target.value)}
              placeholder="Task title"
              className="w-full rounded-md border border-content/10 bg-content/[0.07] px-2.5 py-1.5 text-[12px] text-content outline-none focus:border-accent"
            />
            <textarea
              required
              rows={2}
              value={newGoal}
              onChange={(event) => setNewGoal(event.target.value)}
              placeholder="Goal & expected outcome"
              className="w-full rounded-md border border-content/10 bg-content/[0.07] px-2.5 py-1.5 text-[12px] text-content outline-none focus:border-accent"
            />
            <textarea
              rows={2}
              value={newAcceptance}
              onChange={(event) => setNewAcceptance(event.target.value)}
              placeholder="Acceptance criteria (one per line, optional)"
              className="w-full rounded-md border border-content/10 bg-content/[0.07] px-2.5 py-1.5 text-[11.5px] text-content outline-none focus:border-accent"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCreating(false)}
                className="rounded-md px-2.5 py-1 text-[11.5px] text-content/60 hover:bg-content/10"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyAction === "create"}
                className="rounded-md bg-accent px-3 py-1 text-[11.5px] font-medium text-white hover:opacity-90 disabled:opacity-40"
              >
                {busyAction === "create" ? "Creating…" : "Create task"}
              </button>
            </div>
          </form>
        ) : null}

        {/* Alerts */}
        {error ? (
          <div
            role="alert"
            className="flex items-start gap-2 border-b border-red-500/20 bg-red-500/10 px-3.5 py-2 text-[11.5px] text-red-600 dark:text-red-300"
          >
            <CircleAlert className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
            <div className="min-w-0 flex-1 space-y-0.5 break-words">
              <div>{error}</div>
              {errorGuide ? (
                <div
                  data-task-error-guide
                  className="text-[11px] font-medium text-content/80"
                >
                  Next step: {errorGuide}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
        {notice ? (
          <div className="border-b border-emerald-500/20 bg-emerald-500/10 px-3.5 py-1.5 text-[11.5px] text-emerald-700 dark:text-emerald-300">
            {notice}
          </div>
        ) : null}

        {/* Stage & Budget Strip */}
        {state ? (
          <div
            data-task-stage-strip
            className="space-y-2 border-b border-stroke bg-content/[0.02] px-3.5 py-2.5"
          >
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span
                data-task-stage-badge
                className={`rounded-full px-2 py-0.5 font-semibold uppercase tracking-wide ${stageTone(state.stage)}`}
              >
                {state.stage}
              </span>
              <span className="rounded-full bg-content/[0.07] px-2 py-0.5 text-content/75">
                {state.status}
              </span>
              <span className="rounded-full bg-content/[0.07] px-2 py-0.5 text-content/75">
                {agentTag(state.active_agent, state.active_account)}
              </span>
              <span className="ml-auto font-mono text-content/60 tabular-nums">
                iter {state.iteration}/{state.max_iterations} · {formatCost(state.cost_usd)}/{formatCost(state.max_cost_usd)}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-content/50">
              <span className="truncate font-mono">
                .incord/tasks/{state.task_id}/
              </span>
              {(state.repeated_failures ?? 0) > 0 ? (
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-medium text-amber-700 dark:text-amber-300">
                  {state.repeated_failures} repeated{" "}
                  {state.repeated_failures === 1 ? "failure" : "failures"}
                </span>
              ) : null}
            </div>
            {(state.project_id || state.lead_agent || state.orchestrator_run_id || state.updated_at) ? (
              <div
                data-task-provenance
                className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10.5px] text-content/55"
              >
                {state.project_id ? (
                  <span className="font-mono">project: {state.project_id}</span>
                ) : null}
                {state.lead_agent ? (
                  <span>
                    lead: {agentTag(state.lead_agent, state.lead_account)}
                  </span>
                ) : null}
                {state.orchestrator_run_id ? (
                  <span className="font-mono">
                    run: {state.orchestrator_run_id}
                  </span>
                ) : null}
                {state.updated_at ? (
                  <span className="ml-auto font-mono tabular-nums">
                    updated {formatTs(state.updated_at)}
                  </span>
                ) : null}
              </div>
            ) : null}
            {needsDecision ? (
              <div className="flex items-center gap-2 pt-0.5">
                <button
                  type="button"
                  disabled={Boolean(busyAction)}
                  onClick={() => void handleStateAction("approve")}
                  className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
                >
                  <CheckCircle className="size-3.5" strokeWidth={1.75} aria-hidden />
                  Approve
                </button>
                <button
                  type="button"
                  disabled={Boolean(busyAction)}
                  onClick={() => void handleStateAction("resume")}
                  className="inline-flex items-center gap-1 rounded-md border border-content/15 px-2.5 py-1 text-[11.5px] font-medium text-content/85 hover:bg-content/10 disabled:opacity-40"
                >
                  <Play className="size-3.5" strokeWidth={1.75} aria-hidden />
                  Resume
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Tabs */}
        {snapshot ? (
          <>
            <div
              role="tablist"
              aria-label="Task blackboard sections"
              className="flex items-center gap-1 border-b border-stroke px-3.5 pt-1.5"
            >
              {(
                [
                  ["scratchpad", `Scratchpad (${snapshot.scratchpad_tail.length})`],
                  ["handoffs", `Handoffs (${snapshot.handoffs.length})`],
                  [
                    "reviews",
                    `Reviews & Gates (${snapshot.real_tests.length + snapshot.reviews.length + snapshot.gates.length})`,
                  ],
                  ["trace", `Trace (${snapshot.recent_trace.length})`],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={tab === id}
                  onClick={() => setTab(id)}
                  className={`border-b-2 px-2.5 py-1.5 text-[11.5px] font-medium transition-colors ${
                    tab === id
                      ? "border-accent text-content"
                      : "border-transparent text-content/50 hover:text-content/80"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-3">
              {tab === "scratchpad" ? (
                <ScratchpadTab
                  entries={snapshot.scratchpad_tail}
                  kind={padKind}
                  body={padBody}
                  busy={busyAction === "scratchpad"}
                  onKindChange={setPadKind}
                  onBodyChange={setPadBody}
                  onSubmit={handleAppendScratchpad}
                />
              ) : null}
              {tab === "handoffs" ? (
                <HandoffsTab handoffs={snapshot.handoffs} />
              ) : null}
              {tab === "reviews" ? (
                <ReviewsAndGatesTab
                  realTests={snapshot.real_tests}
                  testResults={snapshot.test_results}
                  gates={snapshot.gates}
                  reviews={snapshot.reviews}
                />
              ) : null}
              {tab === "trace" ? (
                <TraceTab events={snapshot.recent_trace} />
              ) : null}
            </div>
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-[12px] text-content/50">
            {loading ? (
              <span>Loading task blackboard…</span>
            ) : (
              <>
                <p>No active task blackboard for this project yet.</p>
                {emptyGuide ? (
                  <p className="max-w-xs text-[11px] text-content/65">
                    {emptyGuide}
                  </p>
                ) : null}
                <button
                  type="button"
                  onClick={() => setCreating(true)}
                  className="inline-flex items-center gap-1 rounded-md border border-content/15 px-3 py-1.5 text-[12px] font-medium text-content/80 hover:bg-content/10"
                >
                  <Plus className="size-3.5" strokeWidth={1.75} aria-hidden />
                  Create first task
                </button>
              </>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}

function ScratchpadTab({
  entries,
  kind,
  body,
  busy,
  onKindChange,
  onBodyChange,
  onSubmit,
}: {
  entries: TaskScratchpadEntry[];
  kind: TaskScratchpadKind;
  body: string;
  busy: boolean;
  onKindChange: (kind: TaskScratchpadKind) => void;
  onBodyChange: (body: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => Promise<void>;
}) {
  return (
    <div className="space-y-3">
      <form
        onSubmit={(event) => void onSubmit(event)}
        className="space-y-2 rounded-lg border border-stroke bg-content/[0.025] p-2.5"
      >
        <div className="flex items-center gap-2">
          <select
            aria-label="Scratchpad entry kind"
            value={kind}
            onChange={(event) =>
              onKindChange(event.target.value as TaskScratchpadKind)
            }
            className="rounded-md border border-content/10 bg-content/[0.07] px-2 py-1 text-[11.5px] text-content outline-none focus:border-accent"
          >
            {SCRATCHPAD_KINDS.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
          <span className="text-[11px] text-content/45">
            Append directive or note for all agents
          </span>
        </div>
        <div className="flex gap-2">
          <input
            type="text"
            aria-label="Scratchpad note"
            value={body}
            onChange={(event) => onBodyChange(event.target.value)}
            placeholder="Write a note, decision, or blocker…"
            className="min-w-0 flex-1 rounded-md border border-content/10 bg-content/[0.07] px-2.5 py-1.5 text-[12px] text-content outline-none focus:border-accent"
          />
          <button
            type="submit"
            disabled={busy || !body.trim()}
            className="shrink-0 rounded-md bg-accent px-3 py-1.5 text-[11.5px] font-medium text-white hover:opacity-90 disabled:opacity-40"
          >
            {busy ? "Saving…" : "Append"}
          </button>
        </div>
      </form>

      {entries.length === 0 ? (
        <p className="py-6 text-center text-[12px] text-content/45">
          No scratchpad entries yet.
        </p>
      ) : (
        <ul className="space-y-2">
          {entries.map((entry, idx) => (
            <li
              key={entry.id ?? `${idx}-${entry.ts ?? ""}`}
              className="rounded-lg border border-stroke bg-content/[0.02] p-2.5 text-[12px]"
            >
              <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                <span
                  className={`rounded px-1.5 py-0.5 font-medium uppercase ${kindTone(entry.kind)}`}
                >
                  {entry.kind}
                </span>
                <span className="font-medium text-content/75">
                  {agentTag(entry.agent, entry.account)}
                </span>
                {entry.ts ? (
                  <span className="ml-auto font-mono text-[10.5px] text-content/40">
                    {formatTs(entry.ts)}
                  </span>
                ) : null}
              </div>
              <p className="whitespace-pre-wrap break-words leading-relaxed text-content/85">
                {entry.body}
              </p>
              {entry.refs && entry.refs.length > 0 ? (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {entry.refs.map((ref) => (
                    <span
                      key={ref}
                      className="rounded bg-content/[0.06] px-1.5 py-0.5 font-mono text-[10.5px] text-content/65"
                    >
                      {ref}
                    </span>
                  ))}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function HandoffsTab({ handoffs }: { handoffs: TaskHandoff[] }) {
  if (handoffs.length === 0) {
    return (
      <p className="py-6 text-center text-[12px] text-content/45">
        No structured handoffs recorded yet.
      </p>
    );
  }
  return (
    <div className="space-y-2.5">
      {handoffs.map((handoff, idx) => (
        <article
          key={handoff.id ?? `${idx}-${handoff.ts ?? ""}`}
          className="space-y-2 rounded-lg border border-stroke bg-content/[0.02] p-3 text-[12px]"
        >
          <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] font-medium">
            <span>{agentTag(handoff.from_agent, handoff.from_account)}</span>
            <span className="text-content/40">→</span>
            <span>{agentTag(handoff.to_agent, handoff.to_account)}</span>
            {handoff.ts ? (
              <span className="ml-auto font-mono text-[10.5px] font-normal text-content/40">
                {formatTs(handoff.ts)}
              </span>
            ) : null}
          </div>
          {handoff.requested_next_action ? (
            <div className="rounded-md bg-accent/10 px-2.5 py-1.5 text-[11.5px] text-content/90">
              <span className="font-semibold">Next: </span>
              {handoff.requested_next_action}
            </div>
          ) : null}
          <BulletList label="Facts" items={handoff.facts} />
          <BulletList label="Files touched" items={handoff.files_touched} mono />
          <BulletList label="Evidence" items={handoff.evidence} />
          <BulletList label="Uncertainties" items={handoff.uncertainties} />
        </article>
      ))}
    </div>
  );
}

function ReviewsAndGatesTab({
  realTests,
  testResults,
  gates,
  reviews,
}: {
  realTests: RealTestSpec[];
  testResults: RealTestResult[];
  gates: TaskGateResult[];
  reviews: TaskReview[];
}) {
  if (realTests.length === 0 && gates.length === 0 && reviews.length === 0) {
    return (
      <p className="py-6 text-center text-[12px] text-content/45">
        No functional tests, gate runs, or reviews yet.
      </p>
    );
  }
  const latestResultFor = (testId: string): RealTestResult | null => {
    for (let i = testResults.length - 1; i >= 0; i -= 1) {
      if (testResults[i]?.test_id === testId) return testResults[i]!;
    }
    return null;
  };
  return (
    <div className="space-y-3">
      {realTests.length > 0 ? (
        <section data-real-functional-tests className="space-y-2">
          <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-content/50">
            <CheckCircle className="size-3.5" strokeWidth={1.75} aria-hidden />
            Real Functional Tests ({realTests.length})
          </h3>
          {realTests.map((spec) => {
            const latest = latestResultFor(spec.id);
            const status = latest ? (latest.passed ? "PASS" : "FAIL") : "PENDING";
            const badgeClass =
              status === "PASS"
                ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                : status === "FAIL"
                  ? "bg-red-500/15 text-red-600 dark:text-red-300"
                  : "bg-amber-500/15 text-amber-700 dark:text-amber-300";
            return (
              <article
                key={spec.id}
                data-real-test-row={spec.id}
                className="space-y-1.5 rounded-lg border border-stroke bg-content/[0.02] p-2.5 text-[12px]"
              >
                <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold uppercase ${badgeClass}`}
                  >
                    {status}
                  </span>
                  <span className="font-medium text-content">{spec.title}</span>
                  {spec.target_component ? (
                    <span className="rounded bg-content/[0.07] px-1.5 py-0.5 font-mono text-[10.5px] text-content/65">
                      {spec.target_component}
                    </span>
                  ) : null}
                </div>
                <pre className="overflow-x-auto rounded bg-content/[0.05] px-2 py-1 font-mono text-[11px] text-content/85">
                  {spec.command}
                </pre>
                {spec.expected_behavior ? (
                  <p className="text-[11.5px] text-content/75">
                    <span className="font-semibold text-content/60">Expected: </span>
                    {spec.expected_behavior}
                  </p>
                ) : null}
                {latest ? (
                  <div className="space-y-1 rounded border border-stroke/60 bg-content/[0.02] px-2 py-1.5 text-[11px]">
                    <div className="flex flex-wrap items-center gap-1.5 text-content/55">
                      <span>
                        {agentTag(
                          latest.tested_by_agent,
                          latest.tested_by_account,
                        )}
                      </span>
                      <span className="font-mono">exit {latest.exit_code}</span>
                      {latest.ran_at ? (
                        <span className="ml-auto font-mono text-[10.5px]">
                          {formatTs(latest.ran_at)}
                        </span>
                      ) : null}
                    </div>
                    {latest.observed_output ? (
                      <pre className="max-h-24 overflow-auto whitespace-pre-wrap break-words font-mono text-[10.5px] text-content/80">
                        {latest.observed_output}
                      </pre>
                    ) : null}
                  </div>
                ) : null}
              </article>
            );
          })}
        </section>
      ) : null}

      {gates.length > 0 ? (
        <section className="space-y-2">
          <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-content/50">
            <Shield className="size-3.5" strokeWidth={1.75} aria-hidden />
            Gates ({gates.length})
          </h3>
          {gates.map((gate, idx) => (
            <div
              key={gate.id ?? `${idx}-${gate.ts ?? ""}`}
              className="space-y-1.5 rounded-lg border border-stroke bg-content/[0.02] p-2.5 text-[12px]"
            >
              <div className="flex items-center gap-2 text-[11.5px]">
                <span
                  className={`rounded-full px-2 py-0.5 font-semibold uppercase ${
                    gate.passed
                      ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                      : "bg-red-500/15 text-red-600 dark:text-red-300"
                  }`}
                >
                  {gate.passed ? "Passed" : "Blocked"}
                </span>
                {gate.observed_test_count != null ? (
                  <span className="font-mono text-[11px] text-content/60">
                    {gate.observed_test_count} tests
                  </span>
                ) : null}
                {gate.agent ? (
                  <span className="text-[11px] text-content/55">
                    {agentTag(gate.agent, gate.account)}
                  </span>
                ) : null}
              </div>
              {gate.summary ? (
                <p className="text-content/80">{gate.summary}</p>
              ) : null}
              <BulletList label="Violations" items={gate.violations} danger />
            </div>
          ))}
        </section>
      ) : null}

      {reviews.length > 0 ? (
        <section className="space-y-2">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-content/50">
            Reviews ({reviews.length})
          </h3>
          {reviews.map((review, idx) => (
            <article
              key={review.id ?? `${idx}-${review.ts ?? ""}`}
              className="space-y-1.5 rounded-lg border border-stroke bg-content/[0.02] p-2.5 text-[12px]"
            >
              <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                <span className="font-medium text-content">
                  {agentTag(review.reviewer_agent, review.reviewer_account)}
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold uppercase ${
                    review.verdict.toLowerCase() === "approve" ||
                    review.verdict.toLowerCase() === "approved"
                      ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                      : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                  }`}
                >
                  {review.verdict}
                </span>
                <span className="ml-auto font-mono text-[11px] text-content/65">
                  score {review.score}
                </span>
              </div>
              <BulletList
                label="Blocking issues"
                items={review.blocking_issues}
                danger
              />
              <BulletList
                label="Non-blocking"
                items={review.non_blocking_issues}
              />
              <BulletList
                label="Evidence checked"
                items={review.evidence_checked}
              />
              {review.recommended_next_step ? (
                <p className="text-[11.5px] text-content/75">
                  <span className="font-semibold">Next: </span>
                  {review.recommended_next_step}
                </p>
              ) : null}
            </article>
          ))}
        </section>
      ) : null}
    </div>
  );
}

function TraceTab({ events }: { events: TaskTraceEvent[] }) {
  if (events.length === 0) {
    return (
      <p className="py-6 text-center text-[12px] text-content/45">
        No trace events recorded yet.
      </p>
    );
  }
  return (
    <ol className="space-y-1.5">
      {events.map((event, idx) => (
        <li
          key={`${idx}-${event.ts ?? ""}-${event.event}`}
          className="flex flex-wrap items-center gap-2 rounded-md border border-stroke/70 bg-content/[0.015] px-2.5 py-1.5 text-[11.5px]"
        >
          <span className="font-mono text-[10.5px] text-content/40">
            {formatTs(event.ts)}
          </span>
          <span className="rounded bg-content/10 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-content/85">
            {event.event}
          </span>
          {event.agent ? (
            <span className="text-content/70">
              {agentTag(event.agent, event.account)}
            </span>
          ) : null}
          {event.model ? (
            <span className="font-mono text-[10.5px] text-content/50">
              {event.model}
            </span>
          ) : null}
          <span className="ml-auto font-mono text-[10.5px] text-content/45 tabular-nums">
            {[
              event.latency_ms != null ? `${event.latency_ms}ms` : null,
              event.cost_usd != null ? formatCost(event.cost_usd) : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </li>
      ))}
    </ol>
  );
}

function BulletList({
  label,
  items,
  mono = false,
  danger = false,
}: {
  label: string;
  items: string[];
  mono?: boolean;
  danger?: boolean;
}) {
  if (items.length === 0) return null;
  return (
    <div className="space-y-0.5">
      <div
        className={`text-[10.5px] font-semibold uppercase tracking-wide ${
          danger ? "text-red-500/80" : "text-content/45"
        }`}
      >
        {label}
      </div>
      <ul className="list-disc space-y-0.5 pl-4 text-[11.5px] text-content/80">
        {items.map((item, index) => (
          <li
            key={`${label}-${index}`}
            className={`${mono ? "font-mono text-[11px]" : ""} ${
              danger ? "text-red-600 dark:text-red-300" : ""
            }`}
          >
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}
