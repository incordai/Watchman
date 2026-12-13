// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Lock, Plus, RefreshCw, Search, Sparkles, User } from "../../../shared/ui/icons";
import {
  DEFAULT_ASSISTANT_NAME,
  formatPronunciationInput,
  loadWakeIdentity,
  parsePronunciationInput,
  saveWakeIdentity,
} from "../../voice/model/wakeWord";
import {
  ASSISTANT_GENDER_OPTIONS,
  DEFAULT_ASSISTANT_SETTINGS,
  fetchAssistantSettings,
  saveAssistantSettings,
  type AssistantSettings,
} from "../../chat/model/assistantModes";
import {
  fetchAiDna,
  fetchAiKbStatus,
  fetchAiSoul,
  queryAiKb,
  refineAiDna,
  saveAiSoul,
  type AiDnaExemplar,
  type AiKbQueryResponse,
  type AiKbStatus,
  type DnaApiError,
  type PermanentSoul,
  type SoulEmotionalState,
} from "../model/dnaEngine";

const CATEGORIES: { id: string; label: string }[] = [
  { id: "all", label: "All" },
  { id: "care_family", label: "Care & Family" },
  { id: "friend_casual", label: "Friend Casual" },
  { id: "public_social", label: "Public Social" },
  { id: "work_github", label: "Work & GitHub" },
  { id: "urgent_alerts", label: "Urgent Alerts" },
  { id: "teacher_guide", label: "Teacher & Guide" },
];

function categoryLabel(id: string): string {
  return CATEGORIES.find((c) => c.id === id)?.label ?? id.replace(/_/g, " ");
}

/**
 * AI DNA tab: displays downloaded & locally embedded behavioral exemplars
 * grouped/filtered by category and provides inline ACE incremental rule refinement
 * (`POST /v1/memory/dna/ai/refine`).
 */
export function AiDnaPanel() {
  const [exemplars, setExemplars] = useState<AiDnaExemplar[]>([]);
  const [packVersion, setPackVersion] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<DnaApiError | null>(null);
  const [category, setCategory] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [refiningId, setRefiningId] = useState<string | null>(null);
  const [showNewForm, setShowNewForm] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [aiSettings, setAiSettings] = useState<AssistantSettings>(DEFAULT_ASSISTANT_SETTINGS);
  const [aiNameDraft, setAiNameDraft] = useState(
    () => loadWakeIdentity().name || DEFAULT_ASSISTANT_NAME,
  );
  const [pronunciationsDraft, setPronunciationsDraft] = useState(
    () => formatPronunciationInput(loadWakeIdentity().pronunciations),
  );
  const [aiGenderDraft, setAiGenderDraft] = useState("neutral");
  const [soul, setSoul] = useState<PermanentSoul | null>(null);
  const [emotion, setEmotion] = useState<SoulEmotionalState | null>(null);
  const [coreIdentityDraft, setCoreIdentityDraft] = useState("");
  const [worldviewDraft, setWorldviewDraft] = useState("");
  const [voiceStyleDraft, setVoiceStyleDraft] = useState("");
  const [soulExpanded, setSoulExpanded] = useState(false);
  const [savingIdentity, setSavingIdentity] = useState(false);

  const [kbStatus, setKbStatus] = useState<AiKbStatus | null>(null);
  const [kbTestQuery, setKbTestQuery] = useState("");
  const [kbTesting, setKbTesting] = useState(false);
  const [kbTestResult, setKbTestResult] = useState<AiKbQueryResponse | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    const [res, settingsRes, soulRes, kbRes] = await Promise.all([
      fetchAiDna(undefined, signal),
      fetchAssistantSettings(signal),
      fetchAiSoul(signal),
      fetchAiKbStatus(signal),
    ]);
    if (signal?.aborted) return;
    setLoading(false);
    if (settingsRes.ok) {
      setAiSettings(settingsRes.data);
      const resolved = (settingsRes.data.assistant_name ?? "").trim() || DEFAULT_ASSISTANT_NAME;
      setAiNameDraft(resolved);
      setAiGenderDraft(settingsRes.data.assistant_gender ?? "neutral");
      setPronunciationsDraft(formatPronunciationInput(loadWakeIdentity().pronunciations));
    }
    if (soulRes.ok) {
      setSoul(soulRes.data.soul);
      setEmotion(soulRes.data.emotion);
      if (soulRes.data.soul.name?.trim()) {
        setAiNameDraft(soulRes.data.soul.name.trim());
      }
      if (soulRes.data.soul.gender) setAiGenderDraft(soulRes.data.soul.gender);
      setCoreIdentityDraft(soulRes.data.soul.core_identity);
      setWorldviewDraft(soulRes.data.soul.worldview);
      setVoiceStyleDraft(soulRes.data.soul.voice_style);
    }
    if (kbRes.ok) {
      setKbStatus(kbRes.data);
    }
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setExemplars(res.data.exemplars);
    setPackVersion(res.data.pack_version);
  }, []);

  const handleSaveIdentity = async (e: FormEvent) => {
    e.preventDefault();
    setSavingIdentity(true);
    const trimmedName = aiNameDraft.trim() || DEFAULT_ASSISTANT_NAME;
    const parsedPronunciations = parsePronunciationInput(pronunciationsDraft);
    const wakeSaved = saveWakeIdentity(
      trimmedName,
      parsedPronunciations.length > 0 ? parsedPronunciations : null,
    );
    setPronunciationsDraft(formatPronunciationInput(wakeSaved.pronunciations));
    const nextGender = aiGenderDraft || "neutral";
    const next: AssistantSettings = {
      ...aiSettings,
      assistant_name: trimmedName,
      assistant_gender: nextGender,
      onboarding_completed: true,
    };
    const [settingsRes, soulRes] = await Promise.all([
      saveAssistantSettings(next),
      saveAiSoul({
        name: trimmedName,
        gender: nextGender,
        ...(coreIdentityDraft.trim() ? { core_identity: coreIdentityDraft.trim() } : {}),
        ...(worldviewDraft.trim() ? { worldview: worldviewDraft.trim() } : {}),
        ...(voiceStyleDraft.trim() ? { voice_style: voiceStyleDraft.trim() } : {}),
        core_locked: true,
        reason: "Updated from Watchman AI DNA panel",
      }),
    ]);
    setSavingIdentity(false);
    if (!settingsRes.ok && !soulRes.ok) {
      setError(settingsRes.error);
      return;
    }
    if (settingsRes.ok) {
      setAiSettings(settingsRes.data);
    }
    if (soulRes.ok) {
      setSoul(soulRes.data.soul);
      setEmotion(soulRes.data.emotion);
    }
    const label = trimmedName || DEFAULT_ASSISTANT_NAME;
    const gLabel =
      ASSISTANT_GENDER_OPTIONS.find((o) => o.id === nextGender)?.label ?? nextGender;
    setNotice(
      `Saved Permanent AI Soul: ${label} (${gLabel}) · Wake pronunciations: ${wakeSaved.pronunciations.join(", ")} · Core locked against drift.`,
    );
  };

  const handleTestKbRag = async (e: FormEvent) => {
    e.preventDefault();
    const q = kbTestQuery.trim();
    if (!q) return;
    setKbTesting(true);
    const res = await queryAiKb(q, { top_k: 3, use_haru: true });
    setKbTesting(false);
    if (res.ok) {
      setKbTestResult(res.data);
      if (res.data.emotion) setEmotion(res.data.emotion);
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const query = search.trim().toLowerCase();
  const visible = exemplars.filter((ex) => {
    if (category !== "all" && ex.category !== category) return false;
    if (!query) return true;
    return (
      ex.situation.toLowerCase().includes(query) ||
      ex.id.toLowerCase().includes(query) ||
      ex.do_rules.some((r) => r.toLowerCase().includes(query)) ||
      ex.avoid_rules.some((r) => r.toLowerCase().includes(query))
    );
  });

  function applyUpdatedExemplar(updated: AiDnaExemplar) {
    setExemplars((prev) => {
      const idx = prev.findIndex((item) => item.id === updated.id);
      if (idx === -1) return [updated, ...prev];
      const next = [...prev];
      next[idx] = updated;
      return next;
    });
  }

  return (
    <div data-ai-dna-panel className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <Sparkles aria-hidden className="size-4 text-accent" />
            <h2 className="text-[13.5px] font-semibold text-content">Shared Agent Behavioral Playbook</h2>
            {packVersion ? (
              <span className="rounded-full bg-content/5 px-2 py-0.5 text-[11px] text-content/55">
                pack {packVersion}
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 text-[12px] text-content/55">
            Embedded situational rules retrieved on every turn. Refine any exemplar with ACE feedback without losing the base pack.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowNewForm((prev) => !prev)}
            data-ai-dna-new-btn
            className="inline-flex items-center gap-1 rounded-md border border-content/15 bg-content/5 px-2.5 py-1 text-[12px] text-content hover:bg-content/10"
          >
            <Plus aria-hidden className="size-3.5" />
            <span>New Rule</span>
          </button>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            data-ai-dna-refresh
            className="inline-flex items-center gap-1 rounded-md border border-content/15 bg-content/5 px-2.5 py-1 text-[12px] text-content hover:bg-content/10 disabled:opacity-50"
          >
            <RefreshCw aria-hidden className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {notice ? (
        <div
          role="status"
          data-ai-dna-notice
          className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[12px] text-content"
        >
          {notice}
        </div>
      ) : null}

      <form
        data-ai-dna-identity
        onSubmit={(e) => void handleSaveIdentity(e)}
        className="space-y-3 rounded-xl border border-content/10 bg-content/[0.025] p-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <User aria-hidden className="size-3.5 text-accent" />
            <h3 className="text-[12.5px] font-semibold text-content">
              Permanent AI Soul (Identity, Name &amp; Gender)
            </h3>
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-500">
              <Lock aria-hidden className="size-2.5" />
              <span>Core Locked · Anti-Drift</span>
            </span>
          </div>
          {emotion?.current_mood ? (
            <div data-ai-soul-emotion className="flex flex-wrap items-center gap-1.5 text-[11px] text-content/60">
              <span className="rounded bg-accent/15 px-1.5 py-0.5 font-medium text-accent">
                mood: {emotion.current_mood}
              </span>
              <span className="rounded bg-content/5 px-1.5 py-0.5">
                strategy: {emotion.active_strategy}
              </span>
              <span className="rounded bg-content/5 px-1.5 py-0.5">
                trust: {Math.round((emotion.trust_score ?? 0.4) * 100)}%
              </span>
            </div>
          ) : (
            <span className="text-[11px] text-content/50">
              Grounded permanent identity — never drifts across conversations
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-[11.5px] text-content/70">
            <span>Assistant Name</span>
            <input
              type="text"
              data-ai-dna-name-input
              value={aiNameDraft}
              onChange={(e) => setAiNameDraft(e.target.value)}
              placeholder="Uma"
              className="w-40 rounded-md border border-content/15 bg-content/5 px-2.5 py-1 text-[12.5px] text-content placeholder:text-content/35 focus:border-accent focus:outline-none"
            />
          </label>
          <label className="flex flex-col gap-1 text-[11.5px] text-content/70">
            <span>Wake Pronunciations (comma-separated, ~3 variants)</span>
            <input
              type="text"
              data-ai-dna-pronunciations-input
              value={pronunciationsDraft}
              onChange={(e) => setPronunciationsDraft(e.target.value)}
              placeholder="uma, ooma, oooma"
              className="w-60 rounded-md border border-content/15 bg-content/5 px-2.5 py-1 text-[12.5px] text-content placeholder:text-content/35 focus:border-accent focus:outline-none"
            />
          </label>
          <div className="flex flex-col gap-1 text-[11.5px] text-content/70">
            <span>Gender</span>
            <div role="group" aria-label="AI DNA Gender" className="inline-flex items-center gap-1.5">
              {ASSISTANT_GENDER_OPTIONS.map((opt) => {
                const active = aiGenderDraft === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-ai-dna-gender={opt.id}
                    aria-pressed={active}
                    onClick={() => setAiGenderDraft(opt.id)}
                    className={`rounded-md border px-2.5 py-1 text-[12px] transition-colors ${
                      active
                        ? "border-accent bg-accent/15 font-medium text-accent"
                        : "border-content/15 bg-content/5 text-content/65 hover:text-content"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
          <button
            type="submit"
            data-ai-dna-identity-save
            disabled={savingIdentity}
            className="rounded-md border border-accent bg-accent/15 px-3 py-1 text-[12px] font-medium text-accent hover:bg-accent/25 disabled:opacity-50"
          >
            {savingIdentity ? "Saving…" : "Save Soul"}
          </button>
          <button
            type="button"
            onClick={() => setSoulExpanded((v) => !v)}
            className="rounded-md border border-content/15 bg-content/5 px-2.5 py-1 text-[11.5px] text-content/70 hover:text-content"
          >
            {soulExpanded ? "Hide Core Soul" : "Edit Core Soul"}
          </button>
        </div>

        <p className="text-[11px] text-content/50">
          Tip: Add ~3 pronunciation spellings (e.g. <code className="text-content/75">uma, ooma, oooma</code>) so &ldquo;Hey {aiNameDraft.trim() || DEFAULT_ASSISTANT_NAME}&rdquo; / &ldquo;Hi&rdquo; / &ldquo;OK&rdquo; wake-word activation understands your voice cleanly for Uma or any new name.
        </p>

        {soulExpanded ? (
          <div data-ai-soul-editor className="grid gap-2.5 border-t border-content/10 pt-2.5 text-[12px]">
            <label className="flex flex-col gap-1 text-content/70">
              <span>Core Identity (Locked Anchor)</span>
              <textarea
                rows={2}
                value={coreIdentityDraft}
                onChange={(e) => setCoreIdentityDraft(e.target.value)}
                className="rounded-md border border-content/15 bg-content/5 px-2.5 py-1.5 text-[12px] text-content focus:border-accent focus:outline-none"
              />
            </label>
            <div className="grid gap-2.5 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-content/70">
                <span>Worldview</span>
                <textarea
                  rows={2}
                  value={worldviewDraft}
                  onChange={(e) => setWorldviewDraft(e.target.value)}
                  className="rounded-md border border-content/15 bg-content/5 px-2.5 py-1.5 text-[12px] text-content focus:border-accent focus:outline-none"
                />
              </label>
              <label className="flex flex-col gap-1 text-content/70">
                <span>Voice Style</span>
                <textarea
                  rows={2}
                  value={voiceStyleDraft}
                  onChange={(e) => setVoiceStyleDraft(e.target.value)}
                  className="rounded-md border border-content/15 bg-content/5 px-2.5 py-1.5 text-[12px] text-content focus:border-accent focus:outline-none"
                />
              </label>
            </div>
            {soul?.core_values?.length ? (
              <div className="flex flex-wrap gap-1.5 text-[11px]">
                {soul.core_values.map((val, idx) => (
                  <span key={idx} className="rounded bg-content/5 px-2 py-0.5 text-content/75">
                    • {val}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </form>

      {kbStatus ? (
        <section
          data-ai-kb-panel
          className="space-y-2.5 rounded-xl border border-content/10 bg-content/[0.025] p-3.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-[12.5px] font-semibold text-content">
                  Conversational Knowledge Base (Hybrid RAG)
                </h3>
                <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[10.5px] font-medium text-accent">
                  {kbStatus.total_cards.toLocaleString()} cards
                </span>
                <span className="rounded-full bg-content/5 px-2 py-0.5 text-[10.5px] text-content/65">
                  redb · Tantivy {kbStatus.tantivy_ready ? "BM25 Ready" : "Building"} · Vectors {kbStatus.embed_coverage_pct}%
                </span>
              </div>
              <p className="mt-0.5 text-[11.5px] text-content/55">
                Guides the model per-turn via Haru topic routing + Tantivy keyword search + local embeddings + Dreaming backfill.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5 text-[11px]">
            {Object.entries(kbStatus.by_source).map(([src, count]) => (
              <span
                key={src}
                className="rounded-md border border-content/10 bg-content/[0.04] px-2 py-0.5 text-content/75"
              >
                {src}: <strong className="font-semibold text-content">{count.toLocaleString()}</strong>
              </span>
            ))}
          </div>

          <form onSubmit={(e) => void handleTestKbRag(e)} className="flex flex-wrap items-center gap-2 pt-0.5">
            <input
              type="text"
              data-ai-kb-test-input
              value={kbTestQuery}
              onChange={(e) => setKbTestQuery(e.target.value)}
              placeholder="Test RAG guidance (e.g. I feel burnt out and anxious about deadlines)…"
              className="min-w-[240px] flex-1 rounded-md border border-content/15 bg-content/5 px-2.5 py-1 text-[12px] text-content placeholder:text-content/35 focus:border-accent focus:outline-none"
            />
            <button
              type="submit"
              data-ai-kb-test-btn
              disabled={kbTesting || !kbTestQuery.trim()}
              className="inline-flex items-center gap-1 rounded-md border border-content/15 bg-content/5 px-2.5 py-1 text-[12px] text-content hover:border-accent disabled:opacity-50"
            >
              <Search aria-hidden className="size-3.5" />
              <span>{kbTesting ? "Searching…" : "Test RAG"}</span>
            </button>
          </form>

          {kbTestResult ? (
            <div data-ai-kb-test-result className="space-y-1.5 rounded-lg border border-content/10 bg-content/[0.03] p-2.5 text-[11.5px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded bg-accent/15 px-1.5 py-0.5 font-medium text-accent">
                  topic: {kbTestResult.classification.topic}
                </span>
                <span className="rounded bg-content/5 px-1.5 py-0.5 text-content/75">
                  emotion: {kbTestResult.classification.emotion}
                </span>
                <span className="rounded bg-content/5 px-1.5 py-0.5 text-content/75">
                  strategy: {kbTestResult.classification.strategy}
                </span>
                <span className="text-content/45">({kbTestResult.classification.classifier})</span>
              </div>
              {kbTestResult.matches.map((m) => (
                <div key={m.card.id} className="rounded border border-content/10 bg-content/[0.02] px-2 py-1.5">
                  <div className="flex items-center justify-between gap-2 text-[10.5px] text-content/55">
                    <span>
                      {m.card.source} · {m.card.strategy}
                    </span>
                    <span>score {m.score.toFixed(2)}</span>
                  </div>
                  <p className="mt-0.5 text-content/85">{m.card.guidance}</p>
                  {m.card.example_reply ? (
                    <p className="mt-0.5 italic text-content/60">&ldquo;{m.card.example_reply}&rdquo;</p>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}

      {error ? (
        <div
          role="alert"
          data-ai-dna-error
          className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[12px] text-content"
        >
          <div className="font-medium text-rose-400">{error.error}</div>
          {error.guide ? <div className="mt-0.5 text-content/75">{error.guide}</div> : null}
          {error.next_step ? <div className="mt-0.5 text-content/60">Next step: {error.next_step}</div> : null}
        </div>
      ) : null}

      {showNewForm ? (
        <RefineForm
          mode="create"
          onCancel={() => setShowNewForm(false)}
          onSaved={(ex) => {
            applyUpdatedExemplar(ex);
            setShowNewForm(false);
            setNotice(`Saved custom AI DNA rule "${ex.id}".`);
          }}
          onError={setError}
        />
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="AI DNA category filter" className="flex flex-wrap gap-1.5">
          {CATEGORIES.map((cat) => {
            const count =
              cat.id === "all"
                ? exemplars.length
                : exemplars.filter((e) => e.category === cat.id).length;
            const active = category === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                data-ai-dna-category={cat.id}
                aria-pressed={active}
                onClick={() => setCategory(cat.id)}
                className={`rounded-full border px-2.5 py-0.5 text-[11.5px] transition-colors ${
                  active
                    ? "border-accent bg-accent/15 font-medium text-content"
                    : "border-content/15 bg-content/5 text-content/60 hover:text-content"
                }`}
              >
                {cat.label} ({count})
              </button>
            );
          })}
        </div>
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search situations or rules…"
          aria-label="Search AI DNA exemplars"
          className="w-52 rounded-md border border-content/15 bg-content/5 px-2.5 py-1 text-[12px] text-content placeholder:text-content/40 focus:border-accent focus:outline-none"
        />
      </div>

      {loading && exemplars.length === 0 ? (
        <p className="py-6 text-center text-[12.5px] text-content/50">Loading AI DNA exemplars…</p>
      ) : visible.length === 0 ? (
        <p className="rounded-xl border border-content/10 py-6 text-center text-[12.5px] text-content/50">
          No exemplars match this filter.
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {visible.map((ex) => (
            <article
              key={ex.id}
              data-ai-dna-exemplar={ex.id}
              className="rounded-xl border border-content/10 p-3.5"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[10.5px] font-medium text-accent">
                      {categoryLabel(ex.category)}
                    </span>
                    <span className="rounded bg-content/5 px-1.5 py-0.5 text-[10.5px] text-content/60">
                      {ex.source === "owner_refined" ? "Owner Refined" : "Base Pack"} · v{ex.version}
                    </span>
                    {ex.channel ? (
                      <span className="text-[11px] text-content/45">channel: {ex.channel}</span>
                    ) : null}
                    {ex.mood_cue ? (
                      <span className="text-[11px] text-content/45">· {ex.mood_cue}</span>
                    ) : null}
                  </div>
                  <p className="mt-1.5 text-[12.5px] font-medium text-content">{ex.situation}</p>
                </div>
                <button
                  type="button"
                  data-ai-dna-refine-toggle={ex.id}
                  onClick={() => setRefiningId((cur) => (cur === ex.id ? null : ex.id))}
                  className="shrink-0 rounded-md border border-content/15 bg-content/5 px-2.5 py-1 text-[11.5px] text-content hover:border-accent"
                >
                  {refiningId === ex.id ? "Close" : "Refine Rule (ACE)"}
                </button>
              </div>

              <div className="mt-3 grid gap-3 @min-[640px]/settings:grid-cols-2">
                <div className="rounded-lg bg-content/[0.03] p-2.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-500">
                    Do Rules
                  </div>
                  {ex.do_rules.length ? (
                    <ul className="mt-1.5 space-y-1 text-[12px] text-content/80">
                      {ex.do_rules.map((rule, idx) => (
                        <li key={idx} className="flex gap-1.5">
                          <span aria-hidden className="text-emerald-500">
                            •
                          </span>
                          <span>{rule}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-1 text-[11.5px] text-content/40">None listed</p>
                  )}
                </div>

                <div className="rounded-lg bg-content/[0.03] p-2.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-rose-400">
                    Avoid Rules
                  </div>
                  {ex.avoid_rules.length ? (
                    <ul className="mt-1.5 space-y-1 text-[12px] text-content/80">
                      {ex.avoid_rules.map((rule, idx) => (
                        <li key={idx} className="flex gap-1.5">
                          <span aria-hidden className="text-rose-400">
                            •
                          </span>
                          <span>{rule}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-1 text-[11.5px] text-content/40">None listed</p>
                  )}
                </div>
              </div>

              {ex.example_responses.length ? (
                <div className="mt-2.5 rounded-lg border border-stroke px-2.5 py-2">
                  <div className="text-[11px] font-medium text-content/50">Example Responses</div>
                  <ul className="mt-1 space-y-1 text-[12px] italic text-content/75">
                    {ex.example_responses.map((resp, idx) => (
                      <li key={idx}>“{resp}”</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {refiningId === ex.id ? (
                <div className="mt-3 border-t border-stroke pt-3">
                  <RefineForm
                    mode="refine"
                    exemplar={ex}
                    onCancel={() => setRefiningId(null)}
                    onSaved={(updated) => {
                      applyUpdatedExemplar(updated);
                      setRefiningId(null);
                      setNotice(`Refined "${updated.id}" to v${updated.version}.`);
                    }}
                    onError={setError}
                  />
                </div>
              ) : null}
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

function RefineForm({
  mode,
  exemplar,
  onCancel,
  onSaved,
  onError,
}: {
  mode: "refine" | "create";
  exemplar?: AiDnaExemplar;
  onCancel: () => void;
  onSaved: (ex: AiDnaExemplar) => void;
  onError: (err: DnaApiError) => void;
}) {
  const [category, setCategory] = useState(exemplar?.category ?? "care_family");
  const [situation, setSituation] = useState("");
  const [doRule, setDoRule] = useState("");
  const [avoidRule, setAvoidRule] = useState("");
  const [example, setExample] = useState("");
  const [saving, setSaving] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const addDo = doRule.trim() ? [doRule.trim()] : [];
    const addAvoid = avoidRule.trim() ? [avoidRule.trim()] : [];
    const addExamples = example.trim() ? [example.trim()] : [];
    if (mode === "create" && !situation.trim()) return;
    if (mode === "refine" && addDo.length === 0 && addAvoid.length === 0 && addExamples.length === 0) return;

    setSaving(true);
    const res = await refineAiDna({
      ...(mode === "refine" && exemplar ? { id: exemplar.id } : { category, situation: situation.trim() }),
      ...(addDo.length ? { add_do_rules: addDo } : {}),
      ...(addAvoid.length ? { add_avoid_rules: addAvoid } : {}),
      ...(addExamples.length ? { add_example_responses: addExamples } : {}),
    });
    setSaving(false);
    if (!res.ok) {
      onError(res.error);
      return;
    }
    onSaved(res.data.exemplar);
  }

  return (
    <form
      onSubmit={submit}
      data-ai-dna-refine-form={exemplar?.id ?? "new"}
      className="flex flex-col gap-2.5 rounded-lg border border-content/15 bg-content/[0.03] p-3"
    >
      <div className="text-[12px] font-semibold text-content">
        {mode === "create" ? "Add Custom AI DNA Exemplar" : `Refine "${exemplar?.id}" (ACE)`}
      </div>

      {mode === "create" ? (
        <div className="grid gap-2 @min-[640px]/settings:grid-cols-[160px_1fr]">
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            aria-label="Rule category"
            className="rounded-md border border-content/15 bg-content/5 px-2 py-1 text-[12px] text-content"
          >
            {CATEGORIES.filter((c) => c.id !== "all").map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
          <input
            type="text"
            value={situation}
            onChange={(e) => setSituation(e.target.value)}
            placeholder="Describe the situation (e.g. Owner coding early morning)"
            aria-label="Situation"
            data-ai-dna-situation
            className="rounded-md border border-content/15 bg-content/5 px-2.5 py-1 text-[12px] text-content placeholder:text-content/40 focus:border-accent focus:outline-none"
          />
        </div>
      ) : null}

      <input
        type="text"
        value={doRule}
        onChange={(e) => setDoRule(e.target.value)}
        placeholder="Add a Do rule (e.g. Keep WhatsApp replies under 2 lines)"
        aria-label="Add do rule"
        data-ai-dna-do-input
        className="rounded-md border border-content/15 bg-content/5 px-2.5 py-1 text-[12px] text-content placeholder:text-content/40 focus:border-accent focus:outline-none"
      />
      <input
        type="text"
        value={avoidRule}
        onChange={(e) => setAvoidRule(e.target.value)}
        placeholder="Add an Avoid rule (e.g. Do not nag during morning coding)"
        aria-label="Add avoid rule"
        data-ai-dna-avoid-input
        className="rounded-md border border-content/15 bg-content/5 px-2.5 py-1 text-[12px] text-content placeholder:text-content/40 focus:border-accent focus:outline-none"
      />
      <input
        type="text"
        value={example}
        onChange={(e) => setExample(e.target.value)}
        placeholder="Optional example response"
        aria-label="Add example response"
        data-ai-dna-example-input
        className="rounded-md border border-content/15 bg-content/5 px-2.5 py-1 text-[12px] text-content placeholder:text-content/40 focus:border-accent focus:outline-none"
      />

      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-md px-2.5 py-1 text-[12px] text-content/60 hover:text-content"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving}
          data-ai-dna-refine-submit
          className="rounded-md bg-accent px-3 py-1 text-[12px] font-medium text-accent-foreground disabled:opacity-45"
        >
          {saving ? "Saving…" : "Save Refinement"}
        </button>
      </div>
    </form>
  );
}
