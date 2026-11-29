// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Eye, X } from "../../../shared/ui/icons";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import {
  addRule,
  deleteRule,
  editRule,
  fetchRules,
  parseRuleTags,
  RULE_ACTIONS,
  ruleBody,
  ruleHeading,
  testRules,
  withRuleTags,
  type RuleItem,
  type RuleTestResult,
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
  PANEL_BOX,
  RefreshButton,
  sidePanelClass,
  TOOLBAR_BUTTON,
} from "./settingsList";

/** The page's main action: the app's button (`.btn`, styles/index.css). */
const FILLED_BUTTON = "btn btn-primary btn-sm";

const actionLabel = (key: string) =>
  RULE_ACTIONS.find((a) => a.key === key)?.label ?? key;

function deliveryBadge(text: string) {
  const { always, actions } = parseRuleTags(text);
  if (always) return <Badge tone="accent">Always</Badge>;
  if (actions.length) return <Badge>Pinned</Badge>;
  return <Badge>When relevant</Badge>;
}

function deliverySentence(always: boolean, actions: string[]): string {
  if (always) return "Sent on every turn and with every action.";
  if (actions.length) {
    return `Sent when ${actions.map(actionLabel).join(", ")} is attempted, and whenever it is relevant to the task.`;
  }
  return "Sent whenever it is relevant to the task.";
}

function useRulesData() {
  const [rules, setRules] = useState<RuleItem[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(
    () =>
      fetchRules()
        .then((next) => {
          setRules(next);
          setFailed(false);
          clearError("memory:rules");
        })
        .catch((reason: unknown) => {
          setFailed(true);
          reportError("memory:rules", "Couldn't read the rules", {
            say: "The rules could not be loaded. Check that Incord is running, then try again.",
            details: `Watchman reads them from Incord at ${MEMORY_ENGINE_ORIGIN} — is Incord running? (${reasonText(reason)})`,
          });
        }),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  return { rules, failed, load };
}

/**
 * The working rules delivered to every agent at the start of each session and
 * turn. Each is sent always, when a pinned action is attempted, or when it is
 * relevant to the task.
 */
export function RulesPage({ header }: { header?: ReactNode }) {
  const { rules, failed, load } = useRulesData();
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [viewId, setViewId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const all = rules ?? [];
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? all.filter((r) => r.text.toLowerCase().includes(q)) : all;
  }, [all, query]);
  const viewed = all.find((r) => r.id === viewId) ?? null;

  const done = (text: string) => {
    setNotice(text);
    void load();
  };

  return (
    <ListPageFrame
      container="rules"
      panel={
        viewed ? (
          <RulePanel
            key={viewed.id}
            rule={viewed}
            onClose={() => setViewId(null)}
            onChanged={(text, removed) => {
              if (removed) setViewId(null);
              done(text);
            }}
          />
        ) : null
      }
    >
      {header}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span className="shrink-0 text-[12px] text-content/40 tabular-nums">
            {rules ? `${filtered.length} ${filtered.length === 1 ? "rule" : "rules"}` : "…"}
          </span>
          <FilterBox value={query} onChange={setQuery} label="Filter rules" />
          <RefreshButton label="Reload rules" onClick={() => void load()} />
        </div>
        <button
          type="button"
          className={TOOLBAR_BUTTON}
          aria-label={adding ? "Close rule form" : "Add rule"}
          onClick={() => {
            setAdding((open) => !open);
            setNotice(null);
          }}
        >
          {adding ? "Close" : "Add rule"}
        </button>
      </div>

      {adding ? (
        <div className={`mb-4 ${PANEL_BOX}`}>
          <RuleForm
            initialText=""
            submitLabel="Add rule"
            onCancel={() => setAdding(false)}
            onSubmit={async (text) => {
              await addRule(text);
              setAdding(false);
              done("Rule added.");
            }}
          />
        </div>
      ) : null}

      {notice ? (
        <p role="status" className="pb-3 text-[12px] text-emerald-400">
          {notice}
        </p>
      ) : null}

      <RulesListSection rules={rules} failed={failed} allCount={all.length} filtered={filtered} viewId={viewId} onView={setViewId} />
      {rules ? <RuleTester total={all.length} /> : null}

      <p className="pt-3 text-[12px] text-content/40">
        Rules live in the Incord engine and every agent's hooks read them live, so a saved change applies on the next
        turn, with no restart.
      </p>
    </ListPageFrame>
  );
}

function RulesListSection({
  rules,
  failed,
  allCount,
  filtered,
  viewId,
  onView,
}: {
  rules: RuleItem[] | null;
  failed: boolean;
  allCount: number;
  filtered: RuleItem[];
  viewId: string | null;
  onView: (id: string) => void;
}) {
  if (failed && !rules) return <p className="text-[12px] text-content/45">Not available</p>;
  if (!rules) return <p className="text-[12px] text-content/45">Loading rules…</p>;
  return (
    <div className={LIST_FRAME}>
      {filtered.length === 0 ? (
        <p className="px-3 py-3 text-[12px] text-content/45">
          {allCount === 0 ? "No rules yet. Add rule creates one." : "No matching rules"}
        </p>
      ) : (
        filtered.map((rule) => {
          const { badge, title } = ruleHeading(rule.text);
          const { actions } = parseRuleTags(rule.text);
          const body = ruleBody(rule.text);
          return (
            <div key={rule.id} className={`${LIST_ROW} ${viewId === rule.id ? "bg-content/5" : ""}`}>
              <div className="flex items-center gap-2">
                <span className="w-6 shrink-0 text-right text-[11px] text-content/40 tabular-nums">{badge}</span>
                <button
                  type="button"
                  title="View rule"
                  aria-expanded={viewId === rule.id}
                  onClick={() => onView(rule.id)}
                  className="mr-auto min-w-0 truncate rounded text-left text-[12px] text-content hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  {title || "rule"}
                </button>
                {deliveryBadge(rule.text)}
              </div>
              <p className="mt-0.5 truncate pl-8 text-[12px] text-content/55" title={body}>
                {body}
              </p>
              <div className="mt-0.5 flex items-center gap-1 pl-8">
                <p className="min-w-0 flex-1 truncate text-[11px] text-content/35">
                  {actions.length ? `On: ${actions.map(actionLabel).join(", ")}` : " "}
                </p>
                <button
                  type="button"
                  aria-label={`View rule ${badge}`}
                  title="View rule"
                  onClick={() => onView(rule.id)}
                  className="grid size-5 shrink-0 place-items-center rounded text-content/40 hover:bg-content/10 hover:text-content"
                >
                  <Eye className="size-3" strokeWidth={1.75} aria-hidden="true" />
                </button>
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}

function RulePanel({
  rule,
  onClose,
  onChanged,
}: {
  rule: RuleItem;
  onClose: () => void;
  onChanged: (notice: string, removed: boolean) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const { badge, title } = ruleHeading(rule.text);
  const { always, actions } = parseRuleTags(rule.text);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      if (editing) setEditing(false);
      else onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [editing, onClose]);

  const remove = async () => {
    setBusy(true);
    const key = `memory:rule-remove:${rule.id}`;
    try {
      await deleteRule(rule.id);
      clearError(key);
      onChanged("Rule removed.", true);
    } catch (reason) {
      reportError(key, "Couldn't remove the rule", {
        say: "Your rule was not removed. Try again in a moment.",
        details: reasonText(reason),
      });
      setBusy(false);
    }
  };

  return (
    <aside aria-label="Rule" className={sidePanelClass("rules")}>
      <header className="flex shrink-0 items-start gap-2 px-4 pt-4 pb-2">
        <h2 className="min-w-0 flex-1 break-words text-[16px] font-semibold text-content">
          <span className="mr-1.5 text-content/40 tabular-nums">{badge}</span>
          {title || "rule"}
        </h2>
        <button type="button" aria-label="Close rule view" title="Close (Escape)" onClick={onClose} className={ICON_BUTTON}>
          <X className="size-3.5" strokeWidth={1.75} />
        </button>
      </header>
      {editing ? (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-none">
          <RuleForm
            initialText={rule.text}
            submitLabel="Save"
            onCancel={() => setEditing(false)}
            onSubmit={async (text) => {
              await editRule(rule.id, text);
              setEditing(false);
              onChanged("Rule saved.", false);
            }}
          />
        </div>
      ) : (
        <RulePanelReadView
          rule={rule}
          always={always}
          actions={actions}
          busy={busy}
          onEdit={() => setEditing(true)}
          onRemove={() => void remove()}
        />
      )}
    </aside>
  );
}

function RulePanelReadView({
  rule,
  always,
  actions,
  busy,
  onEdit,
  onRemove,
}: {
  rule: RuleItem;
  always: boolean;
  actions: string[];
  busy: boolean;
  onEdit: () => void;
  onRemove: () => void;
}) {
  return (
    <>
      <div className="shrink-0 space-y-2 border-b border-stroke px-4 pt-1 pb-3">
        <div className="flex items-center gap-2">
          {deliveryBadge(rule.text)}
          <span className="text-[12px] text-content/50">{deliverySentence(always, actions)}</span>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className={TOOLBAR_BUTTON} onClick={onEdit}>
            Edit
          </button>
          <button
            type="button"
            className={`${TOOLBAR_BUTTON} text-red-400 hover:text-red-300`}
            disabled={busy}
            onClick={onRemove}
          >
            Remove
          </button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-none px-4 py-4">
        <p className="select-text whitespace-pre-wrap break-words text-[13px] leading-relaxed text-content/85">
          {ruleBody(rule.text)}
        </p>
      </div>
    </>
  );
}

function RuleTriggerPicker({
  always,
  actions,
  onAlwaysChange,
  onToggleAction,
}: {
  always: boolean;
  actions: string[];
  onAlwaysChange: (next: boolean) => void;
  onToggleAction: (key: string) => void;
}) {
  const hint = always
    ? "Sent on every turn and with every action."
    : actions.length
      ? "Sent when a selected action is attempted, and whenever it is relevant to the task."
      : "Sent whenever it is relevant to the task. Pick actions to also pin it to specific operations.";
  return (
    <div>
      <div className="mb-1 flex items-center gap-2">
        <span className="text-[12px] text-content">When does this apply?</span>
        <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-[12px] text-content/70">
          <input
            type="checkbox"
            checked={always}
            onChange={(event) => onAlwaysChange(event.target.checked)}
            className="accent-accent"
          />
          Always
        </label>
      </div>
      <p className="mb-2 text-[11.5px] text-content/45">{hint}</p>
      <div className="flex flex-wrap gap-1.5">
        {RULE_ACTIONS.map((action) => {
          const on = actions.includes(action.key);
          return (
            <button
              key={action.key}
              type="button"
              aria-pressed={on}
              onClick={() => onToggleAction(action.key)}
              className={`rounded-full px-2 py-0.5 text-[11px] ${
                on
                  ? "primary-action font-medium"
                  : "bg-content/10 text-content/60 hover:bg-content/15 hover:text-content"
              }`}
            >
              {action.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** A rule's text plus when it is delivered; used to add and to edit. */
function RuleForm({
  initialText,
  submitLabel,
  onCancel,
  onSubmit,
}: {
  initialText: string;
  submitLabel: string;
  onCancel: () => void;
  onSubmit: (text: string) => Promise<void>;
}) {
  const initial = parseRuleTags(initialText);
  const [draft, setDraft] = useState(ruleBody(initialText));
  const [always, setAlways] = useState(initial.always);
  const [actions, setActions] = useState<string[]>(initial.actions);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const text = draft.trim();
    if (!text) return;
    setBusy(true);
    try {
      await onSubmit(withRuleTags(text, always, actions));
      clearError("memory:rule-save");
    } catch (reason) {
      reportError("memory:rule-save", "Couldn't save the rule", {
        say: "Your rule was not saved. Try again in a moment.",
        details: reasonText(reason),
      });
      setBusy(false);
    }
  };

  const toggleAction = (key: string) =>
    setActions((current) =>
      current.includes(key) ? current.filter((k) => k !== key) : [...current, key],
    );

  return (
    <div className="flex flex-col gap-3 p-3">
      <textarea
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        rows={7}
        autoFocus
        spellCheck={false}
        aria-label="Rule text"
        placeholder="e.g. GLOBAL RULE 22 — Always write a test for every bug fix before closing it."
        className="min-h-[150px] w-full resize-y rounded-md border border-content/10 bg-transparent px-2.5 py-2 text-[12.5px] leading-relaxed text-content outline-none select-text placeholder:text-content/35 focus:border-content/20"
      />
      <RuleTriggerPicker
        always={always}
        actions={actions}
        onAlwaysChange={setAlways}
        onToggleAction={toggleAction}
      />
      <div className="flex items-center gap-2">
        <div className="ml-auto flex gap-2">
          <button type="button" className={TOOLBAR_BUTTON} onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className={FILLED_BUTTON}
            disabled={busy || !draft.trim()}
            onClick={() => void submit()}
          >
            {submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Which rules would fire right now: the same selection the agent hooks run,
 * against the live engine, so a rule can be checked the moment it is saved.
 */
function RuleTester({ total }: { total: number }) {
  const [query, setQuery] = useState("");
  const [action, setAction] = useState("");
  const [result, setResult] = useState<RuleTestResult | null>(null);
  const [busy, setBusy] = useState(false);
  const canRun = query.trim() !== "" || action !== "";

  const run = async () => {
    if (!canRun) return;
    setBusy(true);
    setResult(null);
    try {
      setResult(await testRules(query.trim() || action, action));
      clearError("memory:rules-test");
    } catch (reason) {
      reportError("memory:rules-test", "Couldn't test the rules", {
        say: "The rules were not tested. Try again in a moment.",
        details: reasonText(reason),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`mt-4 ${PANEL_BOX} px-3 py-2.5`}>
      <div className="mb-2 flex flex-wrap items-baseline gap-2">
        <span className="text-[12px] text-content">Test which rules fire</span>
        <span className="text-[11px] text-content/40">
          the same selection the agent hooks use
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void run();
          }}
          placeholder="describe a task, e.g. commit my work and push it"
          aria-label="Task to test"
          spellCheck={false}
          className="h-7 min-w-[200px] flex-1 rounded-md border border-content/10 bg-transparent px-2 text-[12px] text-content outline-none select-text placeholder:text-content/35 focus:border-content/20"
        />
        <div className="w-[190px]">
          <SearchableSelect
            label="Action"
            value={action}
            options={[
              { value: "", label: "any action" },
              ...RULE_ACTIONS.map((a) => ({ value: a.key, label: a.label })),
            ]}
            onChange={setAction}
            searchPlaceholder="Search actions…"
          />
        </div>
        <button
          type="button"
          className={TOOLBAR_BUTTON}
          disabled={busy || !canRun}
          onClick={() => void run()}
        >
          {busy ? "Testing…" : "Test"}
        </button>
      </div>
      {result ? (
        <div className="mt-2.5">
          <p className="mb-1.5 text-[11.5px] text-content/50">
            {result.complete
              ? "Could not rank, so the complete set would be sent (never fewer rules)."
              : `${result.rules.length} of ${total} rules would be delivered.`}
          </p>
          {result.rules.length === 0 ? (
            <p className="text-[11.5px] text-content/45">No rules matched.</p>
          ) : (
            <div className="grid gap-1">
              {result.rules.map((text, i) => {
                const { badge, title } = ruleHeading(text);
                return (
                  <div key={i} className="flex items-center gap-2 text-[12px]">
                    <span className="w-6 shrink-0 text-right text-[11px] text-content/40 tabular-nums">
                      {badge}
                    </span>
                    <span className="min-w-0 truncate text-content/75">
                      {title || text.slice(0, 80)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
