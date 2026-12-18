// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import {
  Bot,
  Building,
  Check,
  ChevronDown,
  Eye,
  Lock,
  Pencil,
  Play,
  RefreshCw,
  Shield,
  Trash2,
  User,
  X,
  type IconComponent,
} from "../../../shared/ui/icons";
import { PrivateText } from "../../../shared/ui/PrivateText";
import { useUserProfile } from "../../profile/ui/ProfilePage";
import type { ProfileState } from "../../profile/model/userProfile";
import { useSpaces } from "../../spaces/ui/spacesStore";
import {
  agentDna,
  dnaDate,
  dnaEntries,
  DNA_PRO_MESSAGE,
  dnaUnlocked,
  knownCount,
  userDna,
  type DnaEntry,
  type DnaSection,
} from "../model/dna";
import {
  deleteDnaEntry,
  EMPTY_DNA_SNAPSHOT,
  fetchDnaSnapshot,
  patchDnaEntry,
  putDnaEntry,
  runDnaObserver,
  type DnaApiError,
  type DnaSnapshot,
  type ObserveRunReport,
} from "../model/dnaEngine";
import { AiDnaPanel } from "./AiDnaPanel";
import { AgentOutreachDnaPanel } from "./AgentOutreachDnaPanel";
import { DnaHelix } from "./DnaHelix";
import { DnaPrivacyPanel } from "./DnaPrivacyPanel";
import { DnaTablesSection } from "./DnaTablesSection";

/*
 * SETTINGS › DNA (Doc 22 Phase 2): live, editable control center with four tabs:
 * - "User DNA": sticky 3D double helix + editable/lockable/deletable identity groups +
 *   passive observer trigger + 5 structured DNA tables (Holdings, Learning, Voice, Relationships, Episodic).
 * - "Agent DNA": per-agent helix & playbook list + shared behavioral playbook exemplars with inline ACE refinement.
 * - "Company DNA": placeholder (Coming soon) for shared company & department DNA.
 * - "Privacy & Audit": Data Protection Protocol grants (`dna_access_grants`) and live `dna_audit_log`.
 * Behind the Pro gate (`dnaUnlocked`): off, the page is the Pro message and nothing else.
 */

type Tab = "user" | "agent" | "company" | "privacy";

const TABS: { id: Tab; label: string; title: string; Icon: IconComponent }[] = [
  { id: "user", label: "User", title: "User DNA", Icon: User },
  { id: "agent", label: "Agent", title: "Agent DNA", Icon: Bot },
  { id: "company", label: "Company", title: "Company DNA", Icon: Building },
  { id: "privacy", label: "Policy", title: "Privacy & Audit policy", Icon: Shield },
];

function EyeOffIcon({ className = "size-3.5" }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" />
      <path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" />
      <path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" />
      <path d="m2 2 20 20" />
    </svg>
  );
}

/** `header` is the section's title and description (SettingsView.tsx), shown only while DNA is unlocked. */
export function DnaPage({ header, unlocked = dnaUnlocked() }: { header?: ReactNode; unlocked?: boolean }) {
  const [tab, setTab] = useState<Tab>("user");
  const id = useId();
  if (!unlocked) {
    return (
      <p data-dna-pro className="py-10 text-center text-[13px] text-content/70">
        {DNA_PRO_MESSAGE}
      </p>
    );
  }
  return (
    <div data-dna-page className="flex min-w-0 flex-col">
      {header}
      <div
        role="tablist"
        aria-label="Whose DNA"
        className="mb-5 inline-flex max-w-full flex-nowrap items-center gap-0.5 self-start overflow-x-auto rounded-lg border border-content/10 bg-content/[0.02] p-0.5 text-[12px] [scrollbar-width:none]"
      >
        {TABS.map((item) => {
          const selected = tab === item.id;
          const Icon = item.Icon;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`${id}-tab-${item.id}`}
              aria-selected={selected}
              aria-controls={`${id}-panel`}
              aria-label={item.label}
              title={item.title}
              data-dna-tab={item.id}
              onClick={() => setTab(item.id)}
              className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[6px] px-2.5 transition-colors max-sm:px-2 ${
                selected
                  ? "bg-selection font-medium text-content max-sm:text-accent"
                  : "text-content/55 hover:bg-content/5 hover:text-content"
              }`}
            >
              <Icon className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
              <span data-icon-tab-label className="max-sm:hidden">{item.label}</span>
            </button>
          );
        })}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${tab}`} data-dna-panel={tab} className="min-w-0">
        {tab === "user" ? (
          <UserDna />
        ) : tab === "agent" ? (
          <AgentDna />
        ) : tab === "company" ? (
          <CompanyDnaComingSoon />
        ) : (
          <DnaPrivacyPanel />
        )}
      </div>
    </div>
  );
}

/** What the User tab says above its fields while the profile is not there to fill them. */
function profileNote(state: ProfileState): string | null {
  if (state.status === "loading") return "Reading your profile…";
  if (state.status === "none") return "No profile is saved yet. Fill one in under Settings › Profile or edit any field below.";
  if (state.status === "unavailable") return "This memory engine keeps no profile, so nothing about you is known yet.";
  return null;
}

function formatObserverSummary(report: ObserveRunReport): string {
  const parts: string[] = [];
  if (typeof report.scanned === "number") parts.push(`scanned ${report.scanned}`);
  if (typeof report.accepted_owner_turns === "number") parts.push(`${report.accepted_owner_turns} owner turns`);
  if (typeof report.identity_updates === "number" && report.identity_updates > 0) {
    parts.push(`${report.identity_updates} identity updates`);
  }
  const holdings = typeof report.holding_updates === "number" ? report.holding_updates : report.holdings_updates;
  if (typeof holdings === "number" && holdings > 0) {
    parts.push(`${holdings} holdings`);
  }
  if (typeof report.voice_updates === "number" && report.voice_updates > 0) {
    parts.push(`${report.voice_updates} voice updates`);
  }
  if (typeof report.relationship_updates === "number" && report.relationship_updates > 0) {
    parts.push(`${report.relationship_updates} contacts`);
  }
  if (typeof report.learning_updates === "number" && report.learning_updates > 0) {
    parts.push(`${report.learning_updates} learning topics`);
  }
  if (typeof report.secrets_scrubbed === "number" && report.secrets_scrubbed > 0) {
    parts.push(`${report.secrets_scrubbed} secrets scrubbed`);
  }
  if (report.note) parts.push(report.note);
  return parts.length ? `Observer run complete: ${parts.join(" · ")}.` : "Observer run complete.";
}

function UserDna() {
  const profile = useUserProfile();
  const [snapshot, setSnapshot] = useState<DnaSnapshot>(EMPTY_DNA_SNAPSHOT);
  const [loadingSnapshot, setLoadingSnapshot] = useState(false);
  const [observing, setObserving] = useState(false);
  const [observerNotice, setObserverNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<DnaApiError | null>(null);
  const [revealAll, setRevealAll] = useState(false);

  const refreshSnapshot = useCallback(async (signal?: AbortSignal) => {
    setLoadingSnapshot(true);
    const res = await fetchDnaSnapshot(signal);
    if (signal?.aborted) return;
    setLoadingSnapshot(false);
    if (res.ok) {
      setSnapshot(res.data.snapshot);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void refreshSnapshot(controller.signal);
    return () => controller.abort();
  }, [refreshSnapshot]);

  const sections = userDna(profile, undefined, snapshot);
  const entries = dnaEntries(sections);
  const known = knownCount(entries);
  const completionPct = entries.length ? Math.round((known / entries.length) * 100) : 0;

  async function handleRunObserver() {
    setObserving(true);
    setActionError(null);
    setObserverNotice(null);
    const res = await runDnaObserver();
    setObserving(false);
    if (!res.ok) {
      setActionError(res.error);
      return;
    }
    setObserverNotice(formatObserverSummary(res.data));
    await refreshSnapshot();
  }

  async function handleEditSave(entry: DnaEntry, nextValue: string): Promise<boolean> {
    const trimmed = nextValue.trim();
    if (!trimmed) return false;
    setActionError(null);
    const targetId = entry.engineFieldId ?? entry.id;
    const res = await putDnaEntry(
      "dna_identity",
      targetId,
      {
        group: entry.groupId ?? "",
        value: trimmed,
        confidence: 1.0,
        locked_by_owner: entry.locked ?? true,
        sources: [{ kind: "owner_edit", ref: "watchman/settings/dna", at: new Date().toISOString() }],
      },
      true,
    );
    if (!res.ok) {
      setActionError(res.error);
      return false;
    }
    await refreshSnapshot();
    return true;
  }

  async function handleToggleLock(entry: DnaEntry) {
    if (entry.value === null) return;
    setActionError(null);
    const targetId = entry.engineFieldId ?? entry.id;
    const res = entry.fromEngine
      ? await patchDnaEntry("dna_identity", targetId, { locked_by_owner: !entry.locked })
      : await putDnaEntry(
          "dna_identity",
          targetId,
          {
            group: entry.groupId ?? "",
            value: entry.value,
            confidence: 1.0,
            locked_by_owner: true,
            sources: [{ kind: "owner_edit", ref: "watchman/settings/profile", at: new Date().toISOString() }],
          },
          true,
        );
    if (!res.ok) {
      setActionError(res.error);
      return;
    }
    await refreshSnapshot();
  }

  async function handleDelete(entry: DnaEntry) {
    setActionError(null);
    const targetId = entry.engineFieldId ?? entry.id;
    const res = await deleteDnaEntry("dna_identity", targetId);
    if (!res.ok) {
      setActionError(res.error);
      return;
    }
    await refreshSnapshot();
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div
        data-dna-action-bar
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-content/10 bg-content/[0.02] px-3.5 py-2"
      >
        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          <span
            data-dna-completion-badge
            className="rounded-full bg-accent/15 px-2.5 py-0.5 font-medium tabular-nums text-accent"
          >
            {completionPct}% complete
          </span>
          <span className="text-content/60 tabular-nums">
            {known} of {entries.length} identity fields known
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-pressed={revealAll}
            onClick={() => setRevealAll((v) => !v)}
            data-dna-reveal-all-btn
            className="inline-flex items-center gap-1 rounded-md border border-content/15 bg-content/5 px-2.5 py-1 text-[12px] text-content hover:bg-content/10"
          >
            {revealAll ? <EyeOffIcon className="size-3.5" /> : <Eye aria-hidden className="size-3.5" />}
            <span>{revealAll ? "Hide DNA" : "Show DNA"}</span>
          </button>
          <button
            type="button"
            disabled={observing}
            onClick={() => void handleRunObserver()}
            data-dna-observe-btn
            className="inline-flex items-center gap-1.5 rounded-md bg-accent px-2.5 py-1 text-[12px] font-medium text-accent-foreground disabled:opacity-50"
          >
            <Play aria-hidden className="size-3" />
            <span>{observing ? "Observing…" : "Run Observer"}</span>
          </button>
          <button
            type="button"
            disabled={loadingSnapshot}
            onClick={() => void refreshSnapshot()}
            data-dna-refresh-btn
            className="inline-flex items-center gap-1 rounded-md border border-content/15 bg-content/5 px-2.5 py-1 text-[12px] text-content hover:bg-content/10 disabled:opacity-50"
          >
            <RefreshCw aria-hidden className={`size-3.5 ${loadingSnapshot ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {observerNotice ? (
        <div
          role="status"
          data-dna-observer-status
          className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[12px] text-content"
        >
          {observerNotice}
        </div>
      ) : null}

      {actionError ? (
        <div
          role="alert"
          data-dna-action-error
          className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[12px] text-content"
        >
          <div className="font-medium text-rose-400">{actionError.error}</div>
          {actionError.guide ? <div className="mt-0.5 text-content/75">{actionError.guide}</div> : null}
          {actionError.next_step ? (
            <div className="mt-0.5 text-content/60">Next step: {actionError.next_step}</div>
          ) : null}
        </div>
      ) : null}

      <DnaView
        sections={sections}
        whose="Your DNA"
        note={profileNote(profile)}
        editable
        revealAll={revealAll}
        onSaveEntry={handleEditSave}
        onToggleLock={handleToggleLock}
        onDeleteEntry={handleDelete}
      />

      <DnaTablesSection snapshot={snapshot} onRefresh={refreshSnapshot} revealAll={revealAll} />
    </div>
  );
}

function AgentDna() {
  const { agents } = useSpaces();
  const [chosen, setChosen] = useState<string | null>(null);
  const [subTab, setSubTab] = useState<"playbook" | "outreach">("playbook");
  const pickerId = useId();
  const agent = agents.find((item) => item.id === chosen) ?? agents[0] ?? null;
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div
        role="tablist"
        aria-label="Agent DNA views"
        className="inline-flex items-center gap-0.5 self-start rounded-lg border border-content/10 bg-content/[0.02] p-0.5 text-[11.5px]"
      >
        <button
          type="button"
          role="tab"
          aria-selected={subTab === "playbook"}
          data-agent-dna-subtab="playbook"
          onClick={() => setSubTab("playbook")}
          className={`rounded-[6px] px-2.5 py-1 transition-colors ${
            subTab === "playbook"
              ? "bg-selection font-medium text-content"
              : "text-content/55 hover:bg-content/5 hover:text-content"
          }`}
        >
          Playbook &amp; Helix
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === "outreach"}
          data-agent-dna-subtab="outreach"
          onClick={() => setSubTab("outreach")}
          className={`rounded-[6px] px-2.5 py-1 transition-colors ${
            subTab === "outreach"
              ? "bg-selection font-medium text-content"
              : "text-content/55 hover:bg-content/5 hover:text-content"
          }`}
        >
          Outreach &amp; Leads DNA
        </button>
      </div>

      {subTab === "outreach" ? (
        <AgentOutreachDnaPanel />
      ) : (
        <div className="flex min-w-0 flex-col gap-6">
          {agent ? (
            <div className="flex min-w-0 flex-col gap-4">
              <label htmlFor={pickerId} className="flex min-w-0 flex-wrap items-center gap-2 text-[12px] text-content/55">
                Agent
                <select
                  id={pickerId}
                  data-dna-agent-picker
                  value={agent.id}
                  onChange={(event) => setChosen(event.target.value)}
                  className="min-w-0 max-w-full rounded-md border border-content/15 bg-content/5 px-2 py-1 text-[13px] text-content"
                >
                  {agents.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              {/* Keyed by the agent, so the chosen pair of one agent never carries over to the next. */}
              <DnaView key={agent.id} sections={agentDna(agent)} whose={`${agent.name}'s DNA`} note={null} />
            </div>
          ) : (
            <p data-dna-no-agents className="py-4 text-[13px] text-content/55">
              You have no custom agents yet. Make one from the Agents list in the sidebar, and its playbook shows here above the shared behavioral playbook.
            </p>
          )}
          <div className="border-t border-stroke pt-5">
            <AiDnaPanel />
          </div>
        </div>
      )}
    </div>
  );
}

function CompanyDnaComingSoon() {
  return (
    <section
      data-company-dna-coming-soon
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-content/10 bg-content/[0.02] p-6"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-[14px] font-semibold text-content">Company DNA</h2>
        <span
          data-company-dna-badge
          className="rounded-full bg-accent/15 px-2.5 py-0.5 text-[11px] font-medium text-accent"
        >
          Coming soon
        </span>
      </div>
      <p className="max-w-xl text-[13px] leading-relaxed text-content/65">
        Shared organization DNA for companies and departments — brand voice, compliance rules, team playbooks,
        and per-department memory boundaries — is coming soon.
      </p>
    </section>
  );
}

/**
 * One DNA: the helix and, beside it (below it on a narrow page), its fields as a list, by group where the template has groups.
 * The helix stays in view while a long list scrolls beside it.
 */
function DnaView({
  sections,
  whose,
  note,
  editable = false,
  revealAll = false,
  onSaveEntry,
  onToggleLock,
  onDeleteEntry,
}: {
  sections: readonly DnaSection[];
  whose: string;
  note: string | null;
  editable?: boolean;
  revealAll?: boolean;
  onSaveEntry?: (entry: DnaEntry, nextValue: string) => Promise<boolean>;
  onToggleLock?: (entry: DnaEntry) => Promise<void>;
  onDeleteEntry?: (entry: DnaEntry) => Promise<void>;
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const uid = useId();
  const entries = dnaEntries(sections);
  const active = hovered ?? focused;
  const known = knownCount(entries);
  const shown = active === null ? null : entries[active];
  const fold = (id: string) =>
    setFolded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  // Each section's entries keep their place in the helix: the first pair of a section is the count of all before it.
  const starts = sections.map((_, index) => sections.slice(0, index).reduce((sum, section) => sum + section.entries.length, 0));
  const row = (entry: DnaEntry, index: number) => (
    <FieldRow
      key={entry.id}
      entry={entry}
      active={active === index}
      editable={editable}
      revealAll={revealAll}
      onSaveEntry={onSaveEntry}
      onToggleLock={onToggleLock}
      onDeleteEntry={onDeleteEntry}
      onFocus={() => setFocused(index)}
      onBlur={() => setFocused((current) => (current === index ? null : current))}
      onEnter={() => setHovered(index)}
      onLeave={() => setHovered((current) => (current === index ? null : current))}
    />
  );
  return (
    <div data-dna-view className="grid min-w-0 gap-6 @min-[640px]/settings:grid-cols-[minmax(0,240px)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col items-center gap-2 @min-[640px]/settings:sticky @min-[640px]/settings:top-0 @min-[640px]/settings:self-start">
        <DnaHelix entries={entries} active={active} onHover={setHovered} label={`${whose}: ${known} of ${entries.length} fields known`} />
        {/* What the chosen pair holds: the one under the pointer on the helix, or the one focused in the list. */}
        <p data-dna-caption aria-live="polite" className="line-clamp-3 min-h-[2.5em] w-full min-w-0 break-words text-center text-[12px] leading-snug">
          {shown ? (
            <>
              <span className="font-medium text-content">{shown.label}</span>
              <span className="text-content/55">
                {" · "}
                {shown.value !== null ? (
                  <PrivateText value={shown.value} label={shown.label} forceRevealed={revealAll} wrap />
                ) : (
                  "not known yet"
                )}
              </span>
            </>
          ) : (
            <span className="text-content/45">
              {known} of {entries.length} known
            </span>
          )}
        </p>
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        {note ? <p data-dna-note className="text-[12px] text-content/55">{note}</p> : null}
        {sections.map((section, at) => {
          const rows = <ul className="flex min-w-0 flex-col divide-y divide-stroke">{section.entries.map((entry, i) => row(entry, starts[at]! + i))}</ul>;
          // A template with no groups (an agent's playbook) is one plain list.
          if (!section.label) {
            return (
              <div key={section.id || "fields"} data-dna-fields className="min-w-0 overflow-hidden rounded-xl border border-content/10">
                {rows}
              </div>
            );
          }
          const open = !folded.has(section.id);
          const panel = `${uid}-group-${section.id}`;
          return (
            <section key={section.id} data-dna-group={section.id} className="min-w-0 overflow-hidden rounded-xl border border-content/10">
              <button
                type="button"
                aria-expanded={open}
                aria-controls={panel}
                data-dna-group-toggle
                onClick={() => fold(section.id)}
                className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left"
              >
                <ChevronDown aria-hidden className={`size-3.5 shrink-0 text-content/45 transition-transform motion-reduce:transition-none ${open ? "" : "-rotate-90"}`} />
                <span className="min-w-0 flex-1 truncate text-[12.5px] font-semibold text-content">{section.label}</span>
                <span data-dna-group-count className="shrink-0 text-[11px] tabular-nums text-content/45">
                  {knownCount(section.entries)} of {section.entries.length}
                </span>
              </button>
              {open ? (
                <div id={panel} data-dna-fields className="border-t border-stroke">
                  {rows}
                </div>
              ) : null}
            </section>
          );
        })}
      </div>
    </div>
  );
}

/** One field: its label and value with where it came from and when, or "not known yet". Focus or hover chooses its base pair. */
function FieldRow({
  entry,
  active,
  editable,
  revealAll = false,
  onSaveEntry,
  onToggleLock,
  onDeleteEntry,
  onFocus,
  onBlur,
  onEnter,
  onLeave,
}: {
  entry: DnaEntry;
  active: boolean;
  editable: boolean;
  revealAll?: boolean;
  onSaveEntry?: (entry: DnaEntry, nextValue: string) => Promise<boolean>;
  onToggleLock?: (entry: DnaEntry) => Promise<void>;
  onDeleteEntry?: (entry: DnaEntry) => Promise<void>;
  onFocus: () => void;
  onBlur: () => void;
  onEnter: () => void;
  onLeave: () => void;
}) {
  const known = entry.value !== null;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(entry.value ?? "");
  const [busy, setBusy] = useState(false);

  async function submitEdit(e: FormEvent) {
    e.preventDefault();
    if (!onSaveEntry || !draft.trim()) return;
    setBusy(true);
    const saved = await onSaveEntry(entry, draft);
    setBusy(false);
    if (saved) setEditing(false);
  }

  return (
    <li
      tabIndex={0}
      data-dna-field={entry.id}
      data-known={known}
      data-locked={entry.locked ? "true" : undefined}
      data-active={active || undefined}
      onFocus={onFocus}
      onBlur={onBlur}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      className={`flex min-w-0 overflow-hidden gap-3 px-3 py-2.5 outline-none focus-visible:bg-content/5 ${active ? "bg-content/5" : ""}`}
    >
      <span aria-hidden className={`mt-1.5 size-2 shrink-0 rounded-full ${known ? "bg-accent shadow-[0_0_6px_var(--color-accent)]" : "bg-content/20"}`} />
      <div className="min-w-0 flex-1 overflow-hidden">
        <div className="flex items-start justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[12.5px] font-medium text-content">{entry.label}</span>
            {entry.locked ? (
              <span
                data-dna-locked-badge
                className="inline-flex items-center gap-0.5 rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-accent"
              >
                <Lock aria-hidden className="size-2.5" />
                <span>Locked</span>
              </span>
            ) : null}
          </div>
          {editable && !editing ? (
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                disabled={busy}
                aria-label={`Edit ${entry.label}`}
                title="Edit field"
                data-dna-edit-btn
                onClick={(e) => {
                  e.stopPropagation();
                  setDraft(entry.value ?? "");
                  setEditing(true);
                }}
                className="inline-flex items-center rounded p-1 text-content/45 hover:bg-content/5 hover:text-content"
              >
                <Pencil aria-hidden className="size-3.5" />
              </button>
              {known && onToggleLock ? (
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`${entry.locked ? "Unlock" : "Lock"} ${entry.label}`}
                  title={entry.locked ? "Unlock field" : "Lock field against observer overwrites"}
                  data-dna-lock-btn
                  onClick={async (e) => {
                    e.stopPropagation();
                    setBusy(true);
                    await onToggleLock(entry);
                    setBusy(false);
                  }}
                  className={`inline-flex items-center rounded p-1 ${
                    entry.locked ? "bg-accent/15 text-accent" : "text-content/45 hover:bg-content/5 hover:text-content"
                  }`}
                >
                  <Lock aria-hidden className="size-3.5" />
                </button>
              ) : null}
              {entry.fromEngine && onDeleteEntry ? (
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`Delete ${entry.label}`}
                  title="Delete from DNA store"
                  data-dna-delete-btn
                  onClick={async (e) => {
                    e.stopPropagation();
                    setBusy(true);
                    await onDeleteEntry(entry);
                    setBusy(false);
                  }}
                  className="inline-flex items-center rounded p-1 text-content/45 hover:bg-rose-500/10 hover:text-rose-400"
                >
                  <Trash2 aria-hidden className="size-3.5" />
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        {editing ? (
          <form onSubmit={submitEdit} className="mt-1.5 flex items-center gap-1.5">
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              aria-label={`Value for ${entry.label}`}
              data-dna-edit-input
              autoFocus
              className="min-w-0 flex-1 rounded-md border border-accent bg-content/5 px-2 py-1 text-[12.5px] text-content focus:outline-none"
            />
            <button
              type="submit"
              disabled={busy || !draft.trim()}
              aria-label={`Save ${entry.label}`}
              data-dna-save-btn
              className="inline-flex items-center rounded-md bg-accent p-1.5 text-accent-foreground disabled:opacity-45"
            >
              <Check aria-hidden className="size-3.5" />
            </button>
            <button
              type="button"
              disabled={busy}
              aria-label={`Cancel editing ${entry.label}`}
              data-dna-cancel-btn
              onClick={() => setEditing(false)}
              className="inline-flex items-center rounded-md border border-content/15 p-1.5 text-content/65 hover:text-content"
            >
              <X aria-hidden className="size-3.5" />
            </button>
          </form>
        ) : known ? (
          <>
            <div data-dna-value className="mt-0.5 min-w-0 max-w-full whitespace-pre-wrap break-words text-[12.5px] text-content/80">
              <PrivateText value={entry.value!} label={entry.label} showEye forceRevealed={revealAll} wrap />
            </div>
            <div data-dna-source className="mt-0.5 text-[11px] text-content/45">
              {entry.source} · {entry.at !== null ? dnaDate(entry.at) : "date not recorded"}
            </div>
          </>
        ) : (
          <div data-dna-value className="mt-0.5 text-[12.5px] text-content/40">
            not known yet
          </div>
        )}
      </div>
    </li>
  );
}
