// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Eye, X } from "../../../shared/ui/icons";
import {
  addApprovedEdit,
  armGuardOnce,
  fetchApprovedEdits,
  fetchGuardState,
  revokeApprovedEdit,
  setAllGuardChecks,
  setAutopilot,
  setGuardCheck,
  setGuardEscalationLimits,
  setOwnerApprovalOff,
  type ApprovedEditEntry,
  type GuardCheck,
  type GuardState,
} from "../model/guardRules";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { MEMORY_ENGINE_ORIGIN } from "../model/memoryEngine";
import {
  Badge,
  FilterBox,
  ICON_BUTTON,
  LIST_FRAME,
  LIST_ROW,
  ListPageFrame,
  RefreshButton,
  sidePanelClass,
  TOOLBAR_BUTTON,
} from "./settingsList";
import { Switch } from "./Switch";

const effectOf = (check: GuardCheck) =>
  check.always
    ? "The terminal won't ask. It still goes to the Owner Console: your proxy answers it for a project it watches, otherwise you do."
    : "The agent is blocked: it must stop and ask you before running it.";

function useGuardsState() {
  const [state, setState] = useState<GuardState | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(
    () =>
      fetchGuardState()
        .then((next) => {
          setState(next);
          setFailed(false);
          clearError("memory:guards");
        })
        .catch((reason: unknown) => {
          setFailed(true);
          reportError("memory:guards", "Couldn't read the guard checks", {
            say: "The guard checks could not be loaded. Check that Incord is running, then try again.",
            details: `Watchman reads them from Incord at ${MEMORY_ENGINE_ORIGIN} — is Incord running? (${reasonText(reason)})`,
          });
        }),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const run = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await action();
      clearError("memory:guards-change");
      await load();
      setMessage(done);
    } catch (reason) {
      reportError("memory:guards-change", "Couldn't change the guard checks", {
        say: "The guard checks were not changed. Try again in a moment.",
        details: reasonText(reason),
      });
    } finally {
      setBusy(false);
    }
  };

  return { state, failed, busy, message, load, run };
}

/**
 * The pre-tool guard: every risky action an agent attempts is checked before
 * it runs. Each check is strict (the agent must stop and ask) or allow-always.
 * Hard blocks — a recursive delete of a critical path, secret files,
 * `curl | bash` — are never listed and never bypassable.
 */
export function GuardsPage({ header, cwd = "" }: { header?: ReactNode; cwd?: string }) {
  const { state, failed, busy, message, load, run } = useGuardsState();
  const [query, setQuery] = useState("");
  const [viewKey, setViewKey] = useState<string | null>(null);
  const [approvals, setApprovals] = useState<ApprovedEditEntry[]>([]);
  const [newPath, setNewPath] = useState("");
  const [newSymbol, setNewSymbol] = useState("");
  const [newGate, setNewGate] = useState("*");

  const loadApprovals = useCallback(() => {
    if (!cwd.trim()) {
      setApprovals([]);
      return;
    }
    void fetchApprovedEdits(cwd)
      .then(setApprovals)
      .catch(() => setApprovals([]));
  }, [cwd]);

  useEffect(() => {
    loadApprovals();
  }, [loadApprovals]);

  const onAddApproval = () => {
    const cleanPath = newPath.trim();
    if (!cwd.trim() || !cleanPath) return;
    void run(
      async () => {
        await addApprovedEdit({
          cwd,
          path: cleanPath,
          symbol: newSymbol.trim() || undefined,
          gate: newGate,
          note: "Remembered from Settings > Guards",
        });
        setNewPath("");
        setNewSymbol("");
        await fetchApprovedEdits(cwd).then(setApprovals).catch(() => undefined);
      },
      `Remembered edit approval for ${cleanPath}.`,
    );
  };

  const onRevokeApproval = (entry: ApprovedEditEntry) => {
    if (!cwd.trim()) return;
    void run(
      async () => {
        await revokeApprovedEdit(cwd, entry.id);
        await fetchApprovedEdits(cwd).then(setApprovals).catch(() => undefined);
      },
      `Revoked remembered approval for ${entry.path}.`,
    );
  };

  const toggle = (check: GuardCheck, always: boolean) =>
    void run(() => setGuardCheck(check.key, always), `${check.title}: ${always ? "allow-always" : "strict"}.`);

  const checks = state?.checks ?? [];
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? checks.filter((c) => `${c.title} ${c.desc} ${c.key}`.toLowerCase().includes(q)) : checks;
  }, [checks, query]);
  const viewed = checks.find((c) => c.key === viewKey) ?? null;

  useEffect(() => {
    if (!viewed) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setViewKey(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [viewed]);

  return (
    <ListPageFrame
      container="guards"
      panel={viewed ? <GuardSidePanel viewed={viewed} busy={busy} onClose={() => setViewKey(null)} onToggle={toggle} /> : null}
    >
      {header}
      <GuardsToolbar
        state={state}
        filteredCount={filtered.length}
        query={query}
        busy={busy}
        allAllowed={checks.length > 0 && checks.every((c) => c.always)}
        anyAllowed={checks.some((c) => c.always)}
        onQueryChange={setQuery}
        onReload={() => void load()}
        onStrictAll={() => void run(() => setAllGuardChecks(false), "All strict.")}
        onAllowAll={() => void run(() => setAllGuardChecks(true), "All allow-always.")}
        onArmOnce={() => void run(() => armGuardOnce(), "Armed: the next confirmable action passes once.")}
      />
      {message ? (
        <p role="status" className="pb-3 text-[12px] text-emerald-400">
          {message}
        </p>
      ) : null}
      {failed && !state ? (
        <p className="text-[12px] text-content/45">Not available</p>
      ) : !state ? (
        <p className="text-[12px] text-content/45">Loading guard checks…</p>
      ) : (
        <GuardsListBody
          state={state}
          checksTotal={checks.length}
          filtered={filtered}
          viewKey={viewKey}
          busy={busy}
          cwd={cwd}
          approvals={approvals}
          newPath={newPath}
          newSymbol={newSymbol}
          newGate={newGate}
          onNewPathChange={setNewPath}
          onNewSymbolChange={setNewSymbol}
          onNewGateChange={setNewGate}
          onAddApproval={onAddApproval}
          onRevokeApproval={onRevokeApproval}
          onView={setViewKey}
          onToggle={toggle}
          onAutopilot={(on) => void run(() => setAutopilot(on), `Autopilot ${on ? "on" : "off"}.`)}
          onOwnerApproval={(on) =>
            void run(
              () => setOwnerApprovalOff(!on),
              on
                ? "Owner approval popups on — confirmable actions escalate to Owner Console."
                : "Owner approval popups off — hard guards stay enforced; unattended runs won't pause for popups.",
            )
          }
          onRepeatBlockLimit={(n) =>
            void run(
              () => setGuardEscalationLimits({ repeatBlockLimit: n }),
              `Repeat guard-block escalation limit set to ${n}.`,
            )
          }
          onMaxReviseRounds={(n) =>
            void run(
              () => setGuardEscalationLimits({ maxReviseRounds: n }),
              `Proxy revise-round cap set to ${n} before escalating to Owner.`,
            )
          }
        />
      )}
    </ListPageFrame>
  );
}

function GuardSidePanel({
  viewed,
  busy,
  onClose,
  onToggle,
}: {
  viewed: GuardCheck;
  busy: boolean;
  onClose: () => void;
  onToggle: (check: GuardCheck, always: boolean) => void;
}) {
  return (
    <aside aria-label="Guard check" className={sidePanelClass("guards")}>
      <header className="flex shrink-0 items-start gap-2 px-4 pt-4 pb-2">
        <h2 className="min-w-0 flex-1 break-words text-[16px] font-semibold text-content">{viewed.title}</h2>
        <button type="button" aria-label="Close check view" title="Close (Escape)" onClick={onClose} className={ICON_BUTTON}>
          <X className="size-3.5" strokeWidth={1.75} />
        </button>
      </header>
      <div className="space-y-4 px-4 pt-1 pb-4 text-[12px]">
        <p className="select-text font-mono text-[11px] text-content/50">{viewed.key}</p>
        <div className="flex items-center gap-2">
          {viewed.always ? <Badge tone="warn">Allow always</Badge> : <Badge tone="ok">Strict</Badge>}
          <span className="mr-auto text-content/50">
            {viewed.always ? "Runs without a terminal prompt" : "Must be confirmed"}
          </span>
          <Switch
            label={`${viewed.title}: allow always`}
            on={viewed.always}
            tone="warn"
            disabled={busy}
            onChange={(always) => onToggle(viewed, always)}
          />
        </div>
        <section>
          <h3 className="mb-1 text-[11px] font-medium uppercase tracking-wide text-content/45">Guards</h3>
          <p className="select-text leading-relaxed text-content/80">{viewed.desc}</p>
        </section>
        <section>
          <h3 className="mb-1 text-[11px] font-medium uppercase tracking-wide text-content/45">What the agent does now</h3>
          <p className="select-text leading-relaxed text-content/80">{effectOf(viewed)}</p>
        </section>
      </div>
    </aside>
  );
}

function GuardsToolbar(props: {
  state: GuardState | null;
  filteredCount: number;
  query: string;
  busy: boolean;
  allAllowed: boolean;
  anyAllowed: boolean;
  onQueryChange: (q: string) => void;
  onReload: () => void;
  onStrictAll: () => void;
  onAllowAll: () => void;
  onArmOnce: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 pb-3">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="shrink-0 text-[12px] text-content/40 tabular-nums">
          {props.state ? `${props.filteredCount} ${props.filteredCount === 1 ? "check" : "checks"}` : "…"}
        </span>
        <FilterBox value={props.query} onChange={props.onQueryChange} label="Filter guard checks" />
        <RefreshButton label="Reload guard checks" onClick={props.onReload} />
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <button type="button" className={TOOLBAR_BUTTON} disabled={props.busy || !props.anyAllowed} onClick={props.onStrictAll}>
          Strict all
        </button>
        <button
          type="button"
          className={TOOLBAR_BUTTON}
          disabled={props.busy || props.allAllowed || !props.state}
          onClick={props.onAllowAll}
        >
          Allow all
        </button>
        <button
          type="button"
          className={TOOLBAR_BUTTON}
          disabled={props.busy || !props.state}
          title="The next confirmable action passes once"
          onClick={props.onArmOnce}
        >
          {props.state?.onceArmed ? "Armed once" : "Allow next once"}
        </button>
      </div>
    </div>
  );
}

function GuardsListBody(props: {
  state: GuardState;
  checksTotal: number;
  filtered: GuardCheck[];
  viewKey: string | null;
  busy: boolean;
  cwd: string;
  approvals: ApprovedEditEntry[];
  newPath: string;
  newSymbol: string;
  newGate: string;
  onNewPathChange: (v: string) => void;
  onNewSymbolChange: (v: string) => void;
  onNewGateChange: (v: string) => void;
  onAddApproval: () => void;
  onRevokeApproval: (entry: ApprovedEditEntry) => void;
  onView: (key: string) => void;
  onToggle: (check: GuardCheck, always: boolean) => void;
  onAutopilot: (on: boolean) => void;
  onOwnerApproval: (on: boolean) => void;
  onRepeatBlockLimit: (n: number) => void;
  onMaxReviseRounds: (n: number) => void;
}) {
  const {
    state,
    checksTotal,
    filtered,
    viewKey,
    busy,
    cwd,
    approvals,
    newPath,
    newSymbol,
    newGate,
    onNewPathChange,
    onNewSymbolChange,
    onNewGateChange,
    onAddApproval,
    onRevokeApproval,
    onView,
    onToggle,
    onAutopilot,
    onOwnerApproval,
    onRepeatBlockLimit,
    onMaxReviseRounds,
  } = props;
  return (
    <>
      <div className={`mb-3 ${LIST_FRAME}`}>
        <div className={LIST_ROW}>
          <div className="flex items-center gap-2">
            <span className="mr-auto min-w-0 truncate text-[12px] text-content">Autopilot</span>
            {state.autopilot ? <Badge tone="accent">On</Badge> : <Badge>Off</Badge>}
            <Switch label="Autopilot" on={state.autopilot} disabled={busy} onChange={onAutopilot} />
          </div>
          <p className="mt-0.5 text-[12px] text-content/55">
            {state.autopilot
              ? "Routine, checked-safe calls run without asking you. Risky decisions still go to your phone; hard blocks still block."
              : "You confirm routine calls in the terminal yourself. Turn on so only the important decisions reach you."}
          </p>
        </div>
        <div className={LIST_ROW}>
          <div className="flex items-center gap-2">
            <span className="mr-auto min-w-0 truncate text-[12px] text-content">Owner approval popups</span>
            {state.ownerApprovalOff ? <Badge tone="warn">Off (hard guards only)</Badge> : <Badge tone="ok">On</Badge>}
            <Switch
              label="Owner approval popups"
              on={!state.ownerApprovalOff}
              disabled={busy}
              onChange={onOwnerApproval}
            />
          </div>
          <p className="mt-0.5 text-[12px] text-content/55">
            {state.ownerApprovalOff
              ? "Interactive accept/reject popup cards are off for unattended runs and tests. Hard blocks (secrets, credentials, destructive commands) still enforce."
              : "Confirmable operations escalate to your Owner Console popup for approval. Turn off for unattended runs while keeping hard guards enforced."}
          </p>
        </div>
        <div className={LIST_ROW}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-auto min-w-0 truncate text-[12px] text-content">
              Repeat guard-block escalation limit
            </span>
            <div className="flex items-center gap-1">
              {[2, 4].map((preset) => (
                <button
                  key={`repeat-${preset}`}
                  type="button"
                  disabled={busy}
                  onClick={() => onRepeatBlockLimit(preset)}
                  className={`${TOOLBAR_BUTTON} ${state.repeatBlockLimit === preset ? "border-accent text-accent" : ""}`}
                >
                  {preset}
                </button>
              ))}
              <input
                aria-label="Repeat guard-block escalation limit"
                type="number"
                min={1}
                max={10}
                disabled={busy}
                value={state.repeatBlockLimit}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n) && n >= 1 && n <= 10) onRepeatBlockLimit(Math.round(n));
                }}
                className="w-14 rounded border border-border bg-surface px-2 py-0.5 text-center font-mono text-[12px] text-content"
              />
            </div>
          </div>
          <p className="mt-0.5 text-[12px] text-content/55">
            After this many identical guard blocks on the same task (default 2, range 1–10), Proxy steps in with a final ruling or escalates to Owner.
          </p>
        </div>
        <div className={LIST_ROW}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-auto min-w-0 truncate text-[12px] text-content">
              Proxy revise rounds before Owner escalation
            </span>
            <div className="flex items-center gap-1">
              {[2, 4].map((preset) => (
                <button
                  key={`revise-${preset}`}
                  type="button"
                  disabled={busy}
                  onClick={() => onMaxReviseRounds(preset)}
                  className={`${TOOLBAR_BUTTON} ${state.maxReviseRounds === preset ? "border-accent text-accent" : ""}`}
                >
                  {preset}
                </button>
              ))}
              <input
                aria-label="Proxy revise rounds before Owner escalation"
                type="number"
                min={1}
                max={10}
                disabled={busy}
                value={state.maxReviseRounds}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n) && n >= 1 && n <= 10) onMaxReviseRounds(Math.round(n));
                }}
                className="w-14 rounded border border-border bg-surface px-2 py-0.5 text-center font-mono text-[12px] text-content"
              />
            </div>
          </div>
          <p className="mt-0.5 text-[12px] text-content/55">
            Maximum Proxy revision rounds on a guarded card (default 2, range 1–10) before escalating straight to the Owner Console.
          </p>
        </div>
      </div>

      <div className={LIST_FRAME}>
        {filtered.length === 0 ? (
          <p className="px-3 py-3 text-[12px] text-content/45">
            {checksTotal === 0 ? "No guard checks reported." : "No matching checks"}
          </p>
        ) : (
          filtered.map((check) => (
            <div key={check.key} className={`${LIST_ROW} ${viewKey === check.key ? "bg-content/5" : ""}`}>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  title={`View ${check.title}`}
                  aria-expanded={viewKey === check.key}
                  onClick={() => onView(check.key)}
                  className="mr-auto min-w-0 truncate rounded text-left text-[12px] text-content hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  {check.title}
                </button>
                {check.always ? <Badge tone="warn">Allow always</Badge> : <Badge tone="ok">Strict</Badge>}
                <Switch
                  label={`${check.title}: allow always`}
                  on={check.always}
                  tone="warn"
                  disabled={busy}
                  onChange={(always) => onToggle(check, always)}
                />
              </div>
              <p className="mt-0.5 truncate text-[12px] text-content/55" title={check.desc}>
                {check.desc}
              </p>
              <div className="mt-0.5 flex items-center gap-1">
                <p className="min-w-0 flex-1 truncate text-[11px] text-content/35" title={effectOf(check)}>
                  {effectOf(check)}
                </p>
                <button
                  type="button"
                  aria-label={`View ${check.title}`}
                  title="View check"
                  onClick={() => onView(check.key)}
                  className="grid size-5 shrink-0 place-items-center rounded text-content/40 hover:bg-content/10 hover:text-content"
                >
                  <Eye className="size-3" strokeWidth={1.75} aria-hidden="true" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {cwd.trim() ? (
        <div className={`mt-4 ${LIST_FRAME}`}>
          <div className={LIST_ROW}>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-medium text-content">
                Remembered project file approvals ({approvals.length})
              </span>
              <span className="truncate font-mono text-[11px] text-content/45">{cwd}</span>
            </div>
            <p className="mt-0.5 text-[11.5px] text-content/55">
              Once approved for a file or function here, non-security edit gates and redundant edit-rule reminders won&apos;t stop the agent on it again. Read-before-edit and secret-file blocks always remain enforced.
            </p>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={newPath}
                onChange={(e) => onNewPathChange(e.target.value)}
                placeholder="File or prefix (e.g. src/features/chat/*)"
                className="h-7 min-w-[200px] flex-1 rounded-md border border-content/10 bg-transparent px-2 text-[12px] text-content outline-none focus:border-content/25"
              />
              <input
                type="text"
                value={newSymbol}
                onChange={(e) => onNewSymbolChange(e.target.value)}
                placeholder="Function / symbol (optional)"
                className="h-7 w-44 rounded-md border border-content/10 bg-transparent px-2 text-[12px] text-content outline-none focus:border-content/25"
              />
              <select
                value={newGate}
                onChange={(e) => onNewGateChange(e.target.value)}
                className="h-7 rounded-md border border-content/10 bg-surface px-2 text-[11.5px] text-content outline-none"
              >
                <option value="*">All non-security edit gates</option>
                <option value="comment_gate">Comment gate</option>
                <option value="style_gate">Style gate</option>
                <option value="docs_gate">Docs gate</option>
                <option value="project_layout">Layout gate</option>
                <option value="commit_gate">Commit gate</option>
              </select>
              <button
                type="button"
                className={TOOLBAR_BUTTON}
                disabled={busy || !newPath.trim()}
                onClick={onAddApproval}
              >
                Remember
              </button>
            </div>
          </div>
          {approvals.length === 0 ? (
            <p className="px-3 py-2.5 text-[11.5px] text-content/45">
              No remembered file approvals in this project yet. Approving an edit card or adding a path above saves it here.
            </p>
          ) : (
            approvals.map((entry) => (
              <div key={entry.id} className={`${LIST_ROW} flex items-center justify-between gap-2`}>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-content">
                    <span className="truncate font-mono">{entry.path}</span>
                    {entry.symbol ? <Badge tone="accent">fn: {entry.symbol}</Badge> : null}
                    <Badge>{entry.gate === "*" ? "all edit gates" : entry.gate}</Badge>
                  </div>
                  {entry.note ? <p className="mt-0.5 truncate text-[11px] text-content/45">{entry.note}</p> : null}
                </div>
                <button
                  type="button"
                  className={TOOLBAR_BUTTON}
                  disabled={busy}
                  onClick={() => onRevokeApproval(entry)}
                >
                  Revoke
                </button>
              </div>
            ))
          )}
        </div>
      ) : null}

      <p className="pt-3 text-[12px] text-content/40">
        Hard blocks (recursive delete of a critical path, secret files, <span className="font-mono">curl | bash</span>) are
        never listed and never bypassable.
        {state.dir ? (
          <>
            {" "}Flags live in <span className="select-text font-mono">{state.dir}</span>; the CLI is{" "}
            <span className="font-mono">inmem guard allow|block|once|autopilot|owner-approval|status</span>.
          </>
        ) : null}
      </p>
    </>
  );
}
