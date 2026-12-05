// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState, type FormEvent, type ReactNode } from "react";
import { Check, ChevronDown, Lock, Pencil, Plus, Search, Trash2, X } from "../../../shared/ui/icons";
import { PrivateText } from "../../../shared/ui/PrivateText";
import {
  deleteDnaEntry,
  patchDnaEntry,
  putDnaEntry,
  type DnaApiError,
  type DnaEpisodicEvent,
  type DnaInterestHolding,
  type DnaLearningTopic,
  type DnaPlatformVoice,
  type DnaRelationship,
  type DnaSnapshot,
  type DnaTableName,
} from "../model/dnaEngine";
import {
  RELATIONSHIP_GROUPS,
  formatRelationLabel,
  isAssignedRelation,
  normalizeRelationValue,
  relationCategory,
  tierForRelation,
  type RelationshipCategoryId,
} from "../model/relationshipCatalog";
import {
  readMediaSharingPolicy,
  readRelationshipAliases,
  stripStructuredRelationshipNotes,
  writeMediaSharingPolicy,
  writeRelationshipAliases,
} from "../model/dna";

function slugId(prefix: string, raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${prefix}-${cleaned || Date.now().toString(36)}`;
}

function shortDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

interface DnaTablesSectionProps {
  snapshot: DnaSnapshot;
  onRefresh: () => Promise<void> | void;
  revealAll?: boolean;
}

/**
 * Collapsible, filterable cards under the User DNA tab for the 5 structured tables
 * beyond `dna_identity`: Platform Voice, Relationships, Holdings & Watchlist,
 * Learning Map, and Episodic Stream.
 */
export function DnaTablesSection({ snapshot, onRefresh, revealAll = false }: DnaTablesSectionProps) {
  const [filter, setFilter] = useState("");
  const [openCards, setOpenCards] = useState<ReadonlySet<string>>(
    () => new Set(["holdings", "learning", "voice", "relationships", "episodic"]),
  );
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<DnaApiError | null>(null);
  const [relCategoryFilter, setRelCategoryFilter] = useState<"all" | RelationshipCategoryId | "unassigned">("all");

  const query = filter.trim().toLowerCase();

  const toggleCard = (id: string) =>
    setOpenCards((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  async function handleToggleLock(table: DnaTableName, id: string, currentlyLocked: boolean) {
    setBusyKey(`lock:${table}:${id}`);
    setError(null);
    const res = await patchDnaEntry(table, id, { locked_by_owner: !currentlyLocked });
    setBusyKey(null);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    await onRefresh();
  }

  async function syncPeopleIdentity(nextRelationships: readonly DnaRelationship[]) {
    const labelOf = (r: DnaRelationship) => {
      const aliases = readRelationshipAliases(r.tone_notes);
      const aka = aliases.length ? ` / aka ${aliases.join(", ")}` : "";
      return `${r.display_name}${aka} (${formatRelationLabel(r.relation)})`;
    };
    const family = nextRelationships
      .filter((r) => isAssignedRelation(r.relation) && relationCategory(r.relation) === "family")
      .map(labelOf);
    const friends = nextRelationships
      .filter((r) => isAssignedRelation(r.relation) && relationCategory(r.relation) === "friends")
      .map(labelOf);
    const now = new Date().toISOString();
    await Promise.all([
      family.length
        ? putDnaEntry("dna_identity", "people.family", {
            group: "people",
            value: family.join(", "),
            confidence: 0.95,
            locked_by_owner: false,
            sources: [{ kind: "relationships", ref: "watchman/dna/relationships", at: now }],
          })
        : Promise.resolve(null),
      friends.length
        ? putDnaEntry("dna_identity", "people.friends", {
            group: "people",
            value: friends.join(", "),
            confidence: 0.95,
            locked_by_owner: false,
            sources: [{ kind: "relationships", ref: "watchman/dna/relationships", at: now }],
          })
        : Promise.resolve(null),
    ]);
  }

  async function handleUpdateRelation(rel: DnaRelationship, nextRelation: string) {
    setBusyKey(`rel:${rel.contact_id}`);
    setError(null);
    const res = await patchDnaEntry("dna_relationships", rel.contact_id, {
      relation: nextRelation,
      tier: tierForRelation(nextRelation),
      locked_by_owner: true,
    });
    if (!res.ok) {
      setBusyKey(null);
      setError(res.error);
      return;
    }
    const updated = snapshot.dna_relationships.map((r) =>
      r.contact_id === rel.contact_id ? { ...r, relation: nextRelation, tier: tierForRelation(nextRelation) } : r,
    );
    await syncPeopleIdentity(updated).catch(() => undefined);
    setBusyKey(null);
    await onRefresh();
  }

  async function handleUpdateMediaSharing(rel: DnaRelationship, nextPolicy: "allow" | "ask" | "deny") {
    setBusyKey(`rel:${rel.contact_id}`);
    setError(null);
    const nextNotes = writeMediaSharingPolicy(rel.tone_notes, nextPolicy);
    const res = await patchDnaEntry("dna_relationships", rel.contact_id, {
      tone_notes: nextNotes,
      locked_by_owner: true,
    });
    setBusyKey(null);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    await onRefresh();
  }

  async function handleUpdateContactName(rel: DnaRelationship, nextName: string, nextAliasesRaw: string): Promise<boolean> {
    const trimmedName = nextName.trim();
    if (!trimmedName) return false;
    setBusyKey(`rel:${rel.contact_id}`);
    setError(null);
    const nextNotes = writeRelationshipAliases(rel.tone_notes, nextAliasesRaw);
    const res = await patchDnaEntry("dna_relationships", rel.contact_id, {
      display_name: trimmedName,
      tone_notes: nextNotes,
      locked_by_owner: true,
    });
    if (!res.ok) {
      setBusyKey(null);
      setError(res.error);
      return false;
    }
    const updated = snapshot.dna_relationships.map((r) =>
      r.contact_id === rel.contact_id ? { ...r, display_name: trimmedName, tone_notes: nextNotes } : r,
    );
    await syncPeopleIdentity(updated).catch(() => undefined);
    setBusyKey(null);
    await onRefresh();
    return true;
  }

  async function handleDelete(table: DnaTableName, id: string) {
    setBusyKey(`del:${table}:${id}`);
    setError(null);
    const res = await deleteDnaEntry(table, id);
    setBusyKey(null);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    await onRefresh();
  }

  const voices = snapshot.dna_platform_voice.filter(
    (v) =>
      !query ||
      v.platform.toLowerCase().includes(query) ||
      (v.handle ?? "").toLowerCase().includes(query) ||
      v.punctuation_style.toLowerCase().includes(query) ||
      v.typical_topics.some((t) => t.toLowerCase().includes(query)),
  );

  const relationships = snapshot.dna_relationships.filter((r) => {
    const matchesSearch =
      !query ||
      r.display_name.toLowerCase().includes(query) ||
      r.relation.toLowerCase().includes(query) ||
      r.tier.toLowerCase().includes(query) ||
      r.tone_notes.toLowerCase().includes(query);
    if (!matchesSearch) return false;
    if (relCategoryFilter === "all") return true;
    if (relCategoryFilter === "unassigned") return !isAssignedRelation(r.relation);
    return isAssignedRelation(r.relation) && relationCategory(r.relation) === relCategoryFilter;
  });

  const holdings = snapshot.dna_interests_holdings.filter(
    (h) =>
      !query ||
      h.symbol.toLowerCase().includes(query) ||
      h.name.toLowerCase().includes(query) ||
      h.kind.toLowerCase().includes(query) ||
      h.status.toLowerCase().includes(query),
  );

  const learning = snapshot.dna_learning_map.filter(
    (l) =>
      !query ||
      l.topic_id.toLowerCase().includes(query) ||
      l.domain.toLowerCase().includes(query) ||
      l.goal.toLowerCase().includes(query) ||
      l.level.toLowerCase().includes(query),
  );

  const episodic = snapshot.dna_events_episodic.filter(
    (e) =>
      !query ||
      e.platform.toLowerCase().includes(query) ||
      e.action_kind.toLowerCase().includes(query) ||
      e.distilled_signal.toLowerCase().includes(query),
  );

  return (
    <div data-dna-tables className="mt-6 flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-[13px] font-semibold text-content">Structured DNA Tables</h2>
          <p className="text-[11.5px] text-content/50">
            Voice profiles, contacts, market watchlist, learning goals, and observed signals stored locally.
          </p>
        </div>
        <label className="relative flex items-center">
          <Search aria-hidden className="pointer-events-none absolute left-2.5 size-3.5 text-content/40" />
          <input
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter DNA tables…"
            aria-label="Filter DNA tables"
            data-dna-tables-filter
            className="w-48 rounded-md border border-content/15 bg-content/5 py-1 pl-8 pr-2.5 text-[12px] text-content placeholder:text-content/40 focus:border-accent focus:outline-none"
          />
        </label>
      </div>

      {error ? (
        <div
          role="alert"
          data-dna-tables-error
          className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[12px] text-content"
        >
          <div className="font-medium text-rose-400">{error.error}</div>
          {error.guide ? <div className="mt-0.5 text-content/75">{error.guide}</div> : null}
          {error.next_step ? <div className="mt-0.5 text-content/60">Next step: {error.next_step}</div> : null}
        </div>
      ) : null}

      <CollapsibleTableCard
        id="holdings"
        title="Holdings & Watchlist"
        count={holdings.length}
        open={openCards.has("holdings")}
        onToggle={() => toggleCard("holdings")}
      >
        <HoldingsQuickAdd
          busy={busyKey === "add:holding"}
          onAdd={async (payload, id) => {
            setBusyKey("add:holding");
            setError(null);
            const res = await putDnaEntry("dna_interests_holdings", id, payload, true);
            setBusyKey(null);
            if (!res.ok) {
              setError(res.error);
              return false;
            }
            await onRefresh();
            return true;
          }}
        />
        {holdings.length === 0 ? (
          <EmptyTableNote text="No holdings or watchlist items yet. Add BTC, ETH, or a stock above to enable proactive alerts." />
        ) : (
          <ul className="divide-y divide-stroke">
            {holdings.map((item) => (
              <HoldingRow
                key={item.id}
                item={item}
                revealAll={revealAll}
                busy={busyKey === `lock:dna_interests_holdings:${item.id}` || busyKey === `del:dna_interests_holdings:${item.id}`}
                onToggleLock={() => handleToggleLock("dna_interests_holdings", item.id, item.locked_by_owner)}
                onDelete={() => handleDelete("dna_interests_holdings", item.id)}
              />
            ))}
          </ul>
        )}
      </CollapsibleTableCard>

      <CollapsibleTableCard
        id="learning"
        title="Learning Map"
        count={learning.length}
        open={openCards.has("learning")}
        onToggle={() => toggleCard("learning")}
      >
        <LearningQuickAdd
          busy={busyKey === "add:learning"}
          onAdd={async (payload, id) => {
            setBusyKey("add:learning");
            setError(null);
            const res = await putDnaEntry("dna_learning_map", id, payload, true);
            setBusyKey(null);
            if (!res.ok) {
              setError(res.error);
              return false;
            }
            await onRefresh();
            return true;
          }}
        />
        {learning.length === 0 ? (
          <EmptyTableNote text="No learning tracks recorded yet. Add a topic and goal above for Guide / Teacher mode." />
        ) : (
          <ul className="divide-y divide-stroke">
            {learning.map((topic) => (
              <LearningRow
                key={topic.topic_id}
                topic={topic}
                revealAll={revealAll}
                busy={busyKey === `lock:dna_learning_map:${topic.topic_id}` || busyKey === `del:dna_learning_map:${topic.topic_id}`}
                onToggleLock={() => handleToggleLock("dna_learning_map", topic.topic_id, topic.locked_by_owner)}
                onDelete={() => handleDelete("dna_learning_map", topic.topic_id)}
              />
            ))}
          </ul>
        )}
      </CollapsibleTableCard>

      <CollapsibleTableCard
        id="voice"
        title="Platform Voice"
        count={voices.length}
        open={openCards.has("voice")}
        onToggle={() => toggleCard("voice")}
      >
        {voices.length === 0 ? (
          <EmptyTableNote text="No platform voice fingerprints observed yet. Run the observer or connect social accounts." />
        ) : (
          <ul className="divide-y divide-stroke">
            {voices.map((voice) => (
              <VoiceRow
                key={voice.platform}
                voice={voice}
                revealAll={revealAll}
                busy={busyKey === `lock:dna_platform_voice:${voice.platform}` || busyKey === `del:dna_platform_voice:${voice.platform}`}
                onToggleLock={() => handleToggleLock("dna_platform_voice", voice.platform, voice.locked_by_owner)}
                onDelete={() => handleDelete("dna_platform_voice", voice.platform)}
              />
            ))}
          </ul>
        )}
      </CollapsibleTableCard>

      <CollapsibleTableCard
        id="relationships"
        title="Relationships"
        count={relationships.length}
        open={openCards.has("relationships")}
        onToggle={() => toggleCard("relationships")}
      >
        <div className="flex flex-wrap items-center gap-1.5 border-b border-stroke px-3 py-2 text-[11px]">
          {(
            [
              ["all", "All"],
              ["family", "Family"],
              ["friends", "Friends"],
              ["business", "Business"],
              ["services", "Home & Services"],
              ["unassigned", "Unassigned"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setRelCategoryFilter(id)}
              className={`rounded-full px-2 py-0.5 transition-colors ${
                relCategoryFilter === id
                  ? "bg-accent text-accent-foreground font-medium"
                  : "bg-content/5 text-content/65 hover:bg-content/10"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        {relationships.length === 0 ? (
          <EmptyTableNote text="No matching contacts in this category yet. Select a relationship on any contact to add them to your Profile." />
        ) : (
          <ul className="divide-y divide-stroke">
            {relationships.map((rel) => (
              <RelationshipRow
                key={rel.contact_id}
                rel={rel}
                revealAll={revealAll}
                busy={
                  busyKey === `rel:${rel.contact_id}` ||
                  busyKey === `lock:dna_relationships:${rel.contact_id}` ||
                  busyKey === `del:dna_relationships:${rel.contact_id}`
                }
                onChangeRelation={(nextRelation) => void handleUpdateRelation(rel, nextRelation)}
                onChangeMediaSharing={(nextPolicy) => void handleUpdateMediaSharing(rel, nextPolicy)}
                onSaveIdentity={(nextName, nextAliases) => handleUpdateContactName(rel, nextName, nextAliases)}
                onToggleLock={() => handleToggleLock("dna_relationships", rel.contact_id, rel.locked_by_owner)}
                onDelete={() => handleDelete("dna_relationships", rel.contact_id)}
              />
            ))}
          </ul>
        )}
      </CollapsibleTableCard>

      <CollapsibleTableCard
        id="episodic"
        title="Episodic Stream"
        count={episodic.length}
        open={openCards.has("episodic")}
        onToggle={() => toggleCard("episodic")}
      >
        {episodic.length === 0 ? (
          <EmptyTableNote text="No distilled behavioral signals yet. The passive observer records compact owner signals here." />
        ) : (
          <ul className="divide-y divide-stroke">
            {episodic.map((ev) => (
              <EpisodicRow
                key={ev.event_id}
                event={ev}
                revealAll={revealAll}
                busy={busyKey === `del:dna_events_episodic:${ev.event_id}`}
                onDelete={() => handleDelete("dna_events_episodic", ev.event_id)}
              />
            ))}
          </ul>
        )}
      </CollapsibleTableCard>
    </div>
  );
}

function CollapsibleTableCard({
  id,
  title,
  count,
  open,
  onToggle,
  children,
}: {
  id: string;
  title: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section data-dna-table-card={id} className="min-w-0 overflow-hidden rounded-xl border border-content/10">
      <button
        type="button"
        aria-expanded={open}
        data-dna-table-toggle={id}
        onClick={onToggle}
        className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left"
      >
        <ChevronDown
          aria-hidden
          className={`size-3.5 shrink-0 text-content/45 transition-transform motion-reduce:transition-none ${open ? "" : "-rotate-90"}`}
        />
        <span className="min-w-0 flex-1 truncate text-[12.5px] font-semibold text-content">{title}</span>
        <span className="shrink-0 rounded-full bg-content/5 px-2 py-0.5 text-[11px] tabular-nums text-content/55">
          {count}
        </span>
      </button>
      {open ? <div className="border-t border-stroke">{children}</div> : null}
    </section>
  );
}

function EmptyTableNote({ text }: { text: string }) {
  return <p className="px-3 py-3 text-[12px] text-content/45">{text}</p>;
}

function RowActions({
  locked,
  busy,
  onToggleLock,
  onDelete,
  label,
}: {
  locked?: boolean;
  busy: boolean;
  onToggleLock?: () => void;
  onDelete: () => void;
  label: string;
}) {
  return (
    <div className="flex shrink-0 items-center gap-1">
      {onToggleLock ? (
        <button
          type="button"
          disabled={busy}
          onClick={onToggleLock}
          aria-label={`${locked ? "Unlock" : "Lock"} ${label}`}
          title={locked ? "Locked by owner (click to unlock)" : "Lock entry against observer overwrites"}
          data-dna-lock-btn
          className={`inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] transition-colors ${
            locked
              ? "bg-accent/15 text-accent"
              : "text-content/45 hover:bg-content/5 hover:text-content"
          }`}
        >
          <Lock aria-hidden className="size-3" />
          <span>{locked ? "Locked" : "Lock"}</span>
        </button>
      ) : null}
      <button
        type="button"
        disabled={busy}
        onClick={onDelete}
        aria-label={`Delete ${label}`}
        title="Delete entry (right to forget)"
        data-dna-delete-btn
        className="inline-flex items-center rounded p-1 text-content/45 transition-colors hover:bg-rose-500/10 hover:text-rose-400"
      >
        <Trash2 aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}

function HoldingsQuickAdd({
  busy,
  onAdd,
}: {
  busy: boolean;
  onAdd: (payload: Record<string, unknown>, id: string) => Promise<boolean>;
}) {
  const [symbol, setSymbol] = useState("");
  const [name, setName] = useState("");
  const [kind, setKind] = useState("crypto");
  const [status, setStatus] = useState("holding");
  const [pct24h, setPct24h] = useState("6");

  async function submit(e: FormEvent) {
    e.preventDefault();
    const sym = symbol.trim().toUpperCase();
    const label = name.trim() || sym;
    if (!label) return;
    const pct = Number.parseFloat(pct24h);
    const id = slugId("hold", sym || label);
    const ok = await onAdd(
      {
        kind,
        symbol: sym,
        name: label,
        status,
        watch_rules: {
          pct_move_24h: Number.isFinite(pct) && pct > 0 ? pct : 6,
          breaking_news_alerts: true,
        },
        notify_channels: ["desktop_toast", "os_banner"],
        cooldown_minutes: 60,
        source: "owner_edit",
        locked_by_owner: true,
      },
      id,
    );
    if (ok) {
      setSymbol("");
      setName("");
    }
  }

  return (
    <form
      onSubmit={submit}
      data-dna-add-holding-form
      className="flex flex-wrap items-center gap-2 border-b border-stroke bg-content/[0.02] px-3 py-2"
    >
      <input
        type="text"
        value={symbol}
        onChange={(e) => setSymbol(e.target.value)}
        placeholder="Symbol (BTC, AAPL)"
        aria-label="Holding symbol"
        data-dna-holding-symbol
        className="w-28 rounded-md border border-content/15 bg-content/5 px-2 py-1 text-[12px] text-content placeholder:text-content/40 focus:border-accent focus:outline-none"
      />
      <input
        type="text"
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Name (Bitcoin)"
        aria-label="Holding name"
        data-dna-holding-name
        className="min-w-[120px] flex-1 rounded-md border border-content/15 bg-content/5 px-2 py-1 text-[12px] text-content placeholder:text-content/40 focus:border-accent focus:outline-none"
      />
      <select
        value={kind}
        onChange={(e) => setKind(e.target.value)}
        aria-label="Holding kind"
        className="rounded-md border border-content/15 bg-content/5 px-2 py-1 text-[12px] text-content"
      >
        <option value="crypto">Crypto</option>
        <option value="stock">Stock</option>
        <option value="etf">ETF</option>
        <option value="interest">Interest</option>
      </select>
      <select
        value={status}
        onChange={(e) => setStatus(e.target.value)}
        aria-label="Holding status"
        className="rounded-md border border-content/15 bg-content/5 px-2 py-1 text-[12px] text-content"
      >
        <option value="holding">Holding</option>
        <option value="watching">Watching</option>
      </select>
      <input
        type="number"
        step="0.5"
        min="0.1"
        value={pct24h}
        onChange={(e) => setPct24h(e.target.value)}
        aria-label="24h alert threshold percent"
        data-dna-holding-threshold
        title="Alert threshold (% move in 24h)"
        className="w-20 rounded-md border border-content/15 bg-content/5 px-2 py-1 text-[12px] text-content focus:border-accent focus:outline-none"
      />
      <button
        type="submit"
        disabled={busy || (!symbol.trim() && !name.trim())}
        data-dna-holding-submit
        className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-[12px] font-medium text-accent-foreground disabled:opacity-45"
      >
        <Plus aria-hidden className="size-3.5" />
        <span>Add</span>
      </button>
    </form>
  );
}

function HoldingRow({
  item,
  revealAll,
  busy,
  onToggleLock,
  onDelete,
}: {
  item: DnaInterestHolding;
  revealAll: boolean;
  busy: boolean;
  onToggleLock: () => void;
  onDelete: () => void;
}) {
  const rules: string[] = [];
  if (typeof item.watch_rules?.pct_move_1h === "number") rules.push(`1h ≥ ${item.watch_rules.pct_move_1h}%`);
  if (typeof item.watch_rules?.pct_move_24h === "number") rules.push(`24h ≥ ${item.watch_rules.pct_move_24h}%`);
  if (typeof item.watch_rules?.price_below_usd === "number") rules.push(`< $${item.watch_rules.price_below_usd}`);
  if (typeof item.watch_rules?.price_above_usd === "number") rules.push(`> $${item.watch_rules.price_above_usd}`);
  if (item.watch_rules?.breaking_news_alerts) rules.push("news alerts");

  return (
    <li data-dna-holding-row={item.id} className="flex min-w-0 overflow-hidden items-start justify-between gap-3 px-3 py-2.5">
      <div className="min-w-0 flex-1 overflow-hidden">
        <div className="flex flex-wrap items-center gap-1.5">
          {item.symbol ? (
            <span className="max-w-full rounded bg-accent/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-accent">
              <PrivateText value={item.symbol} label="holding symbol" forceRevealed={revealAll} />
            </span>
          ) : null}
          <span className="min-w-0 max-w-full text-[12.5px] font-medium text-content">
            <PrivateText value={item.name} label="holding name" showEye forceRevealed={revealAll} wrap />
          </span>
          <span className="rounded bg-content/5 px-1.5 py-0.5 text-[10.5px] text-content/55">
            {item.kind || "asset"} · {item.status}
          </span>
        </div>
        <div className="mt-0.5 break-words text-[11.5px] text-content/55">
          {rules.length ? `Watch: ${rules.join(" · ")}` : "No price alert thresholds set"}
          {item.source ? ` · ${item.source}` : ""}
        </div>
      </div>
      <RowActions
        locked={item.locked_by_owner}
        busy={busy}
        onToggleLock={onToggleLock}
        onDelete={onDelete}
        label={item.name || item.symbol}
      />
    </li>
  );
}

function LearningQuickAdd({
  busy,
  onAdd,
}: {
  busy: boolean;
  onAdd: (payload: Record<string, unknown>, id: string) => Promise<boolean>;
}) {
  const [domain, setDomain] = useState("");
  const [goal, setGoal] = useState("");
  const [level, setLevel] = useState("intermediate");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!domain.trim()) return;
    const id = slugId("learn", domain);
    const ok = await onAdd(
      {
        domain: domain.trim(),
        level,
        goal: goal.trim(),
        teaching_style: "code-first with concise checks",
        completed_milestones: [],
        struggle_points: [],
        locked_by_owner: true,
      },
      id,
    );
    if (ok) {
      setDomain("");
      setGoal("");
    }
  }

  return (
    <form
      onSubmit={submit}
      data-dna-add-learning-form
      className="flex flex-wrap items-center gap-2 border-b border-stroke bg-content/[0.02] px-3 py-2"
    >
      <input
        type="text"
        value={domain}
        onChange={(e) => setDomain(e.target.value)}
        placeholder="Topic (e.g. Rust Async)"
        aria-label="Learning topic"
        data-dna-learning-domain
        className="w-40 rounded-md border border-content/15 bg-content/5 px-2 py-1 text-[12px] text-content placeholder:text-content/40 focus:border-accent focus:outline-none"
      />
      <input
        type="text"
        value={goal}
        onChange={(e) => setGoal(e.target.value)}
        placeholder="Goal (e.g. Master Pin & Futures)"
        aria-label="Learning goal"
        data-dna-learning-goal
        className="min-w-[140px] flex-1 rounded-md border border-content/15 bg-content/5 px-2 py-1 text-[12px] text-content placeholder:text-content/40 focus:border-accent focus:outline-none"
      />
      <select
        value={level}
        onChange={(e) => setLevel(e.target.value)}
        aria-label="Learning level"
        className="rounded-md border border-content/15 bg-content/5 px-2 py-1 text-[12px] text-content"
      >
        <option value="beginner">Beginner</option>
        <option value="intermediate">Intermediate</option>
        <option value="advanced">Advanced</option>
      </select>
      <button
        type="submit"
        disabled={busy || !domain.trim()}
        data-dna-learning-submit
        className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-[12px] font-medium text-accent-foreground disabled:opacity-45"
      >
        <Plus aria-hidden className="size-3.5" />
        <span>Add</span>
      </button>
    </form>
  );
}

function LearningRow({
  topic,
  revealAll,
  busy,
  onToggleLock,
  onDelete,
}: {
  topic: DnaLearningTopic;
  revealAll: boolean;
  busy: boolean;
  onToggleLock: () => void;
  onDelete: () => void;
}) {
  return (
    <li data-dna-learning-row={topic.topic_id} className="flex min-w-0 overflow-hidden items-start justify-between gap-3 px-3 py-2.5">
      <div className="min-w-0 flex-1 overflow-hidden">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="min-w-0 max-w-full text-[12.5px] font-medium text-content">
            <PrivateText value={topic.domain || topic.topic_id} label="learning topic" showEye forceRevealed={revealAll} wrap />
          </span>
          {topic.level ? (
            <span className="rounded bg-content/5 px-1.5 py-0.5 text-[10.5px] text-content/55">{topic.level}</span>
          ) : null}
        </div>
        {topic.goal ? (
          <div className="mt-0.5 min-w-0 max-w-full break-words text-[12px] text-content/75">
            <PrivateText value={topic.goal} label="learning goal" forceRevealed={revealAll} wrap />
          </div>
        ) : null}
        {topic.teaching_style ? (
          <div className="mt-0.5 min-w-0 max-w-full break-words text-[11px] text-content/45">
            Style: <PrivateText value={topic.teaching_style} label="teaching style" forceRevealed={revealAll} wrap />
          </div>
        ) : null}
      </div>
      <RowActions
        locked={topic.locked_by_owner}
        busy={busy}
        onToggleLock={onToggleLock}
        onDelete={onDelete}
        label={topic.domain || topic.topic_id}
      />
    </li>
  );
}

function VoiceRow({
  voice,
  revealAll,
  busy,
  onToggleLock,
  onDelete,
}: {
  voice: DnaPlatformVoice;
  revealAll: boolean;
  busy: boolean;
  onToggleLock: () => void;
  onDelete: () => void;
}) {
  return (
    <li data-dna-voice-row={voice.platform} className="flex min-w-0 overflow-hidden items-start justify-between gap-3 px-3 py-2.5">
      <div className="min-w-0 flex-1 overflow-hidden">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[12.5px] font-semibold uppercase tracking-wide text-content">{voice.platform}</span>
          {voice.handle ? (
            <span className="min-w-0 max-w-full text-[12px] text-content/55">
              <PrivateText value={voice.handle} label={`${voice.platform} handle`} showEye forceRevealed={revealAll} wrap />
            </span>
          ) : null}
          {voice.languages.length ? (
            <span className="rounded bg-content/5 px-1.5 py-0.5 text-[10.5px] text-content/55">
              {voice.languages.join(", ")}
            </span>
          ) : null}
          <span className="text-[11px] text-content/45">
            avg {voice.avg_chars} chars · {voice.observed_count} samples
          </span>
        </div>
        {voice.punctuation_style ? (
          <div className="mt-0.5 break-words text-[12px] text-content/75">{voice.punctuation_style}</div>
        ) : null}
        <div className="mt-0.5 text-[11px] text-content/45">
          Formality {Math.round(voice.formality * 100)}% · Directness {Math.round(voice.directness * 100)}% · Emoji{" "}
          {Math.round(voice.emoji_rate * 100)}%
        </div>
      </div>
      <RowActions
        locked={voice.locked_by_owner}
        busy={busy}
        onToggleLock={onToggleLock}
        onDelete={onDelete}
        label={voice.platform}
      />
    </li>
  );
}

function RelationshipRow({
  rel,
  revealAll,
  busy,
  onChangeRelation,
  onChangeMediaSharing,
  onSaveIdentity,
  onToggleLock,
  onDelete,
}: {
  rel: DnaRelationship;
  revealAll: boolean;
  busy: boolean;
  onChangeRelation: (nextRelation: string) => void;
  onChangeMediaSharing: (nextPolicy: "allow" | "ask" | "deny") => void;
  onSaveIdentity: (nextName: string, nextAliases: string) => Promise<boolean>;
  onToggleLock: () => void;
  onDelete: () => void;
}) {
  const normVal = normalizeRelationValue(rel.relation);
  const hasKnownOption = RELATIONSHIP_GROUPS.some((g) => g.options.some((o) => o.value === normVal));
  const mediaPolicy = readMediaSharingPolicy(rel.tone_notes);
  const aliases = readRelationshipAliases(rel.tone_notes);
  const channelNames = Object.keys(rel.channels ?? {}).filter((c) => c.trim().length > 0);
  const displayNotes = stripStructuredRelationshipNotes(rel.tone_notes);
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(rel.display_name);
  const [draftAliases, setDraftAliases] = useState(aliases.join(", "));

  async function submitIdentity(e: FormEvent) {
    e.preventDefault();
    if (!draftName.trim()) return;
    const ok = await onSaveIdentity(draftName, draftAliases);
    if (ok) setEditing(false);
  }

  return (
    <li data-dna-relationship-row={rel.contact_id} className="flex min-w-0 overflow-hidden items-start justify-between gap-3 px-3 py-2.5">
      <div className="min-w-0 flex-1 overflow-hidden">
        {editing ? (
          <form onSubmit={(e) => void submitIdentity(e)} data-dna-relationship-edit-form={rel.contact_id} className="flex flex-wrap items-center gap-1.5 pb-1.5">
            <input
              type="text"
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              placeholder="Contact name"
              aria-label={`Edit contact name for ${rel.display_name}`}
              data-dna-relationship-name-input={rel.contact_id}
              autoFocus
              className="min-w-[130px] flex-1 rounded-md border border-accent bg-content/5 px-2 py-1 text-[12px] text-content focus:outline-none"
            />
            <input
              type="text"
              value={draftAliases}
              onChange={(e) => setDraftAliases(e.target.value)}
              placeholder="Nickname / 2nd name for AI (e.g. Marjorie)"
              aria-label={`Nickname or 2nd name for ${rel.display_name}`}
              data-dna-relationship-alias-input={rel.contact_id}
              className="min-w-[180px] flex-1 rounded-md border border-content/15 bg-content/5 px-2 py-1 text-[12px] text-content placeholder:text-content/40 focus:border-accent focus:outline-none"
            />
            <button
              type="submit"
              disabled={busy || !draftName.trim()}
              aria-label={`Save contact name for ${rel.display_name}`}
              data-dna-relationship-save={rel.contact_id}
              className="inline-flex items-center rounded-md bg-accent p-1.5 text-accent-foreground disabled:opacity-45"
            >
              <Check aria-hidden className="size-3.5" />
            </button>
            <button
              type="button"
              disabled={busy}
              aria-label={`Cancel editing ${rel.display_name}`}
              onClick={() => setEditing(false)}
              className="inline-flex items-center rounded-md border border-content/15 p-1.5 text-content/65 hover:text-content"
            >
              <X aria-hidden className="size-3.5" />
            </button>
          </form>
        ) : null}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="min-w-0 max-w-full text-[12.5px] font-medium text-content">
            <PrivateText value={rel.display_name} label="contact name" showEye forceRevealed={revealAll} wrap />
          </span>
          {aliases.length > 0 ? (
            <span
              data-dna-relationship-aliases={rel.contact_id}
              className="inline-flex max-w-full items-center gap-1 rounded bg-content/8 px-1.5 py-0.5 text-[10.5px] text-content/75"
              title="Nickname / 2nd name used by AI"
            >
              <span className="shrink-0 text-content/45">aka</span>
              <PrivateText value={aliases.join(", ")} label="contact nickname" forceRevealed={revealAll} wrap />
            </span>
          ) : null}
          <select
            aria-label={`Relationship for ${rel.display_name}`}
            data-dna-relationship-select={rel.contact_id}
            value={normVal}
            disabled={busy}
            onChange={(e) => onChangeRelation(e.target.value)}
            className="rounded border border-content/15 bg-panel px-1.5 py-0.5 text-[11px] text-content focus:border-accent focus:outline-none disabled:opacity-50"
          >
            {!hasKnownOption ? <option value={normVal}>{rel.relation}</option> : null}
            {RELATIONSHIP_GROUPS.map((group) => (
              <optgroup key={group.id} label={group.label}>
                {group.options.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <select
            aria-label={`Media sharing for ${rel.display_name}`}
            data-dna-media-sharing-select={rel.contact_id}
            value={mediaPolicy}
            disabled={busy}
            onChange={(e) => onChangeMediaSharing(e.target.value as "allow" | "ask" | "deny")}
            className="rounded border border-content/15 bg-panel px-1.5 py-0.5 text-[11px] text-content/80 focus:border-accent focus:outline-none disabled:opacity-50"
          >
            <option value="ask">Media: Ask</option>
            <option value="allow">Media: Allow</option>
            <option value="deny">Media: Deny</option>
          </select>
          {channelNames.map((ch) => (
            <span key={ch} className="rounded bg-content/8 px-1.5 py-0.5 text-[10.5px] text-content/70">
              <PrivateText value={ch} label="contact channel" forceRevealed={revealAll} />
            </span>
          ))}
          {rel.tier ? (
            <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[10.5px] font-medium text-accent">{rel.tier}</span>
          ) : null}
          {rel.language ? <span className="text-[11px] text-content/45">{rel.language}</span> : null}
          <span className="text-[11px] text-content/45">policy: {rel.reply_policy}</span>
        </div>
        {displayNotes ? (
          <div className="mt-0.5 min-w-0 max-w-full break-words text-[12px] text-content/75">
            <PrivateText value={displayNotes} label="contact notes" forceRevealed={revealAll} wrap />
          </div>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {!editing ? (
          <button
            type="button"
            disabled={busy}
            aria-label={`Edit name or nickname for ${rel.display_name}`}
            title="Edit name & nickname / 2nd name for AI"
            data-dna-relationship-edit={rel.contact_id}
            onClick={() => {
              setDraftName(rel.display_name);
              setDraftAliases(aliases.join(", "));
              setEditing(true);
            }}
            className="inline-flex items-center rounded p-1 text-content/45 hover:bg-content/5 hover:text-content disabled:opacity-45"
          >
            <Pencil aria-hidden className="size-3.5" />
          </button>
        ) : null}
        <RowActions
          locked={rel.locked_by_owner}
          busy={busy}
          onToggleLock={onToggleLock}
          onDelete={onDelete}
          label={rel.display_name}
        />
      </div>
    </li>
  );
}

function EpisodicRow({
  event,
  revealAll,
  busy,
  onDelete,
}: {
  event: DnaEpisodicEvent;
  revealAll: boolean;
  busy: boolean;
  onDelete: () => void;
}) {
  return (
    <li data-dna-episodic-row={event.event_id} className="flex min-w-0 overflow-hidden items-start justify-between gap-3 px-3 py-2.5">
      <div className="min-w-0 flex-1 overflow-hidden">
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-content/50">
          <span className="rounded bg-content/5 px-1.5 py-0.5 font-medium text-content/75">{event.platform || "chat"}</span>
          <span>{event.action_kind || "signal"}</span>
          {event.ts ? <span>· {shortDate(event.ts)}</span> : null}
        </div>
        <div className="mt-0.5 min-w-0 max-w-full break-words text-[12px] text-content/80">
          <PrivateText value={event.distilled_signal} label="episodic signal" showEye forceRevealed={revealAll} wrap />
        </div>
      </div>
      <RowActions busy={busy} onDelete={onDelete} label={event.event_id} />
    </li>
  );
}
