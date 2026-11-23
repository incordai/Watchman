// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useId, useState, type ReactNode } from "react";
import { ChevronDown } from "../../../shared/ui/icons";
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
import { DnaHelix } from "./DnaHelix";

/*
 * SETTINGS › DNA (the owner, 2026-11-23, .incord/plans/dna-page.md step 1): two tabs, "User DNA" and "Agent DNA" (with a
 * picker of Watchman's agents). Each shows its template as an animated double helix, one base pair per field, and beside it the
 * same fields as a plain list with each value, where it came from and when, or "not known yet". The User DNA is the owner's
 * whole life, so its list is shown by GROUP (people, food and drink, travel, ...), each collapsible with its own count.
 * Read-only, and filled only from what Watchman already keeps (model/dna.ts). Behind the Pro gate (`dnaUnlocked`): off, the
 * page is the Pro message and nothing else.
 */

type Tab = "user" | "agent";

const TABS: { id: Tab; label: string }[] = [
  { id: "user", label: "User DNA" },
  { id: "agent", label: "Agent DNA" },
];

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
      <div role="tablist" aria-label="Whose DNA" className="mb-5 flex gap-1 border-b border-stroke">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={`${id}-tab-${item.id}`}
            aria-selected={tab === item.id}
            aria-controls={`${id}-panel`}
            data-dna-tab={item.id}
            onClick={() => setTab(item.id)}
            className={`-mb-px border-b-2 px-3 py-1.5 text-[13px] ${
              tab === item.id ? "border-accent font-medium text-content" : "border-transparent text-content/55 hover:text-content"
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${tab}`} data-dna-panel={tab} className="min-w-0">
        {tab === "user" ? <UserDna /> : <AgentDna />}
      </div>
    </div>
  );
}

/** What the User tab says above its fields while the profile is not there to fill them. */
function profileNote(state: ProfileState): string | null {
  if (state.status === "loading") return "Reading your profile…";
  if (state.status === "none") return "No profile is saved yet. Fill one in under Settings › Profile and its fields light up here.";
  if (state.status === "unavailable") return "This memory engine keeps no profile, so nothing about you is known yet.";
  return null;
}

function UserDna() {
  const profile = useUserProfile();
  return <DnaView sections={userDna(profile)} whose="Your DNA" note={profileNote(profile)} />;
}

function AgentDna() {
  const { agents } = useSpaces();
  const [chosen, setChosen] = useState<string | null>(null);
  const pickerId = useId();
  const agent = agents.find((item) => item.id === chosen) ?? agents[0] ?? null;
  if (!agent) {
    return (
      <p data-dna-no-agents className="py-6 text-[13px] text-content/55">
        You have no agents yet. Make one from the Agents list in the sidebar, and its DNA shows here.
      </p>
    );
  }
  return (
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
  );
}

/**
 * One DNA: the helix and, beside it (below it on a narrow page), its fields as a list, by group where the template has groups.
 * The helix stays in view while a long list scrolls beside it.
 */
function DnaView({ sections, whose, note }: { sections: readonly DnaSection[]; whose: string; note: string | null }) {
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
              <span className="text-content/55"> · {shown.value ?? "not known yet"}</span>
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
              <div key={section.id || "fields"} data-dna-fields className="min-w-0 rounded-xl border border-content/10">
                {rows}
              </div>
            );
          }
          const open = !folded.has(section.id);
          const panel = `${uid}-group-${section.id}`;
          return (
            <section key={section.id} data-dna-group={section.id} className="min-w-0 rounded-xl border border-content/10">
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
  onFocus,
  onBlur,
  onEnter,
  onLeave,
}: {
  entry: DnaEntry;
  active: boolean;
  onFocus: () => void;
  onBlur: () => void;
  onEnter: () => void;
  onLeave: () => void;
}) {
  const known = entry.value !== null;
  return (
    <li
      tabIndex={0}
      data-dna-field={entry.id}
      data-known={known}
      data-active={active || undefined}
      onFocus={onFocus}
      onBlur={onBlur}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      className={`flex min-w-0 gap-3 px-3 py-2.5 outline-none focus-visible:bg-content/5 ${active ? "bg-content/5" : ""}`}
    >
      <span aria-hidden className={`mt-1.5 size-2 shrink-0 rounded-full ${known ? "bg-accent shadow-[0_0_6px_var(--color-accent)]" : "bg-content/20"}`} />
      <div className="min-w-0 flex-1">
        <div className="text-[12.5px] font-medium text-content">{entry.label}</div>
        {known ? (
          <>
            <div data-dna-value className="mt-0.5 whitespace-pre-wrap break-words text-[12.5px] text-content/80">
              {entry.value}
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
