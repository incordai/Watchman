// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiDnaExemplar, DnaSnapshot } from "../../dna/model/dnaEngine";
import { pickDailyPsychologyInsight } from "./dailyPsychology";
import {
  assistantFocusLabel,
  autoClassifyAssistantMode,
  buildAssistantSystemContext,
  classifyAssistantTurn,
  computeMissingDnaCues,
  DEFAULT_ASSISTANT_SETTINGS,
  fetchAssistantSettings,
  fetchWatcherAlerts,
  loadAssistantContext,
  queryAiDna,
  rankRelationshipsForContext,
  runWatcherCheck,
  sanitizeResearchText,
  saveAssistantSettings,
  summarizeDnaSnapshot,
  type AssistantSettings,
  type DnaContextSummary,
} from "./assistantModes";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const SAMPLE_DNA: DnaContextSummary = {
  identity: [
    { field_id: "basic.name", group: "basic", value: "Ravi" },
    { field_id: "communication.style", group: "communication", value: "Direct, concise, no fluff" },
    { field_id: "work.role", group: "work", value: "AI Systems Developer" },
  ],
  platform_voice: [
    {
      platform: "x",
      handle: "@ravi",
      avg_chars: 160,
      languages: ["en", "es"],
      formality: 0.3,
      directness: 0.9,
      punctuation_style: "short punchy lines",
      taboo_patterns: ["delve", "game-changer"],
    },
  ],
  relationships: [
    {
      contact_id: "c-carlos",
      display_name: "Carlos",
      relation: "friend",
      tier: "known",
      language: "es",
      tone_notes: "Casual short Spanish",
      may_book: true,
      reply_policy: "draft_always",
      owner_only: false,
    },
  ],
  holdings: [{ symbol: "BTC", name: "Bitcoin", status: "holding", kind: "crypto" }],
  learning_map: [
    {
      topic_id: "rust-async-pin",
      domain: "Rust Systems",
      level: "intermediate",
      goal: "Master Pin and Unpin for custom Futures",
      teaching_style: "code-first with real production bugs",
      completed_milestones: ["tokio select cancellation safety"],
      struggle_points: ["self-referential structs"],
      next_review_at: "2026-12-02T15:00:00Z",
    },
  ],
  episodic: [
    {
      ts: "2026-11-30T14:00:00Z",
      platform: "whatsapp",
      action_kind: "owner_reply",
      distilled_signal: "Confirmed Friday coffee in 1-line Spanish",
    },
  ],
};

const SAMPLE_EXEMPLAR: AiDnaExemplar = {
  id: "teacher_code_first",
  category: "teacher_guide",
  situation: "Teaching an async Rust concept",
  mood_cue: "focused_encouraging",
  relationship_tier: "owner",
  channel: "watchman_chat",
  persona_role: "mentor",
  do_rules: ["Show a small broken snippet first, then fix it together"],
  avoid_rules: ["Never dump walls of textbook theory"],
  example_responses: ["Let's try compiling a self-referential Future first and see what rustc rejects."],
  source: "base_pack",
  version: 1,
  updated_at: "2026-11-30T10:00:00Z",
};

describe("buildAssistantSystemContext", () => {
  it("returns empty string in plain mode so direct chats have zero extra overhead", () => {
    const out = buildAssistantSystemContext(
      "plain",
      { ...DEFAULT_ASSISTANT_SETTINGS, kill_all: true, killed_channels: ["whatsapp"] },
      SAMPLE_DNA,
      [SAMPLE_EXEMPLAR],
    );
    expect(out).toBe("");
  });

  it("compiles assistant mode with representative, platform-policy, approval, kill_all, and killed channel guards", () => {
    const settings: AssistantSettings = {
      ...DEFAULT_ASSISTANT_SETTINGS,
      kill_all: true,
      killed_channels: ["whatsapp", "x"],
      quiet_hours_start: "22:00",
      quiet_hours_end: "07:30",
      daily_nudge_cap: 3,
    };
    const out = buildAssistantSystemContext("assistant", settings, SAMPLE_DNA, [SAMPLE_EXEMPLAR]);

    expect(out).toContain("ASSISTANT (Owner Representative / Operator)");
    expect(out).toContain("owner's commanded representative");
    expect(out).toContain("NEVER as an unsolicited spam bot");
    expect(out).toContain("Platform Policy & Safety Rules ALWAYS override Owner Guard Controls and User DNA Voice");
    expect(out).toContain("Draft first and require explicit owner approval");
    expect(out).toContain("GLOBAL KILL SWITCH ACTIVE (kill_all = true)");
    expect(out).toContain("Paused / killed channels");
    expect(out).toContain("whatsapp, x");
    expect(out).toContain("22:00–07:30");
    expect(out).toContain("3/day");
    expect(out).toContain("Carlos");
    expect(out).toContain("BTC");
    expect(out).toContain("delve");
    expect(out).toContain("Confirmed Friday coffee in 1-line Spanish");
    expect(out).toContain("/v1/personal/email/cleanup");
    expect(out).toContain("Behavioral AI DNA guidance:");
  });

  it("omits global kill switch banner when kill_all is false and killed_channels is empty", () => {
    const out = buildAssistantSystemContext("assistant", DEFAULT_ASSISTANT_SETTINGS, SAMPLE_DNA);
    expect(out).not.toContain("GLOBAL KILL SWITCH ACTIVE");
    expect(out).not.toContain("Paused / killed channels");
  });

  it("compiles guide mode with dna_learning_map topics, code-first mentoring, and spaced repetition", () => {
    const out = buildAssistantSystemContext("guide", DEFAULT_ASSISTANT_SETTINGS, SAMPLE_DNA, [SAMPLE_EXEMPLAR]);

    expect(out).toContain("GUIDE / TEACHER");
    expect(out).toContain("code-first mentoring");
    expect(out).toContain("spaced-repetition");
    expect(out).toContain("rust-async-pin");
    expect(out).toContain("Master Pin and Unpin for custom Futures");
    expect(out).toContain("self-referential structs");
    expect(out).toContain("2026-12-02T15:00:00Z");
    expect(out).toContain("Show a small broken snippet first");
  });

  it("compiles friend mode with persona blend, proactive care, episodic memory, and zero-outbound guard", () => {
    const settings: AssistantSettings = {
      ...DEFAULT_ASSISTANT_SETTINGS,
      persona_blend: {
        ...DEFAULT_ASSISTANT_SETTINGS.persona_blend,
        warmth: 9,
        humor: 7,
        directness: 6,
        languages: ["en", "es"],
      },
    };
    const out = buildAssistantSystemContext("friend", settings, SAMPLE_DNA);

    expect(out).toContain("FRIEND / COMPANION");
    expect(out).toContain("warmth=9/10");
    expect(out).toContain("humor=7/10");
    expect(out).toContain("directness=6/10");
    expect(out).toContain("languages=en, es");
    expect(out).toContain("ZERO external social posts, emails, WhatsApp/Telegram sends, or calendar bookings");
    expect(out).toContain("Confirmed Friday coffee in 1-line Spanish");
  });
});

describe("summarizeDnaSnapshot", () => {
  it("strips private contact channels, holding quantities, and superseded identity fields", () => {
    const snapshot: DnaSnapshot = {
      dna_identity: [
        {
          field_id: "basic.city",
          group: "basic",
          value: "Old City",
          confidence: 0.7,
          locked_by_owner: false,
          sources: [],
          superseded_by: "basic.city.v2",
          created_at: "",
          updated_at: "",
        },
        {
          field_id: "basic.city",
          group: "basic",
          value: "Santa Rosa",
          confidence: 0.95,
          locked_by_owner: true,
          sources: [],
          superseded_by: null,
          created_at: "",
          updated_at: "",
        },
      ],
      dna_identity_archived: [],
      dna_platform_voice: [],
      dna_relationships: [
        {
          contact_id: "c-1",
          display_name: "Marjorie",
          relation: "family",
          tier: "vip",
          channels: { whatsapp: "+50499999999", email: "secret@example.com" },
          language: "es",
          tone_notes: "Warm",
          recent_context: [],
          may_book: true,
          reply_policy: "draft_always",
          owner_only: false,
          locked_by_owner: false,
          updated_at: "",
        },
      ],
      dna_interests_holdings: [
        {
          id: "hold-btc",
          kind: "crypto",
          symbol: "BTC",
          name: "Bitcoin",
          status: "holding",
          quantity: 12.5,
          avg_entry_usd: 42000,
          watch_rules: { breaking_news_alerts: true },
          notify_channels: ["desktop_toast"],
          cooldown_minutes: 60,
          source: "owner",
          locked_by_owner: false,
          updated_at: "",
        },
      ],
      dna_learning_map: [],
      dna_events_episodic: [],
      dna_access_grants: [],
      counts: {},
      completion_pct: 50,
    };

    const summary = summarizeDnaSnapshot(snapshot);
    expect(summary.identity).toEqual([{ field_id: "basic.city", group: "basic", value: "Santa Rosa" }]);
    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain("+50499999999");
    expect(serialized).not.toContain("secret@example.com");
    expect(serialized).not.toContain("12.5");
    expect(serialized).not.toContain("42000");
  });

  it("ranks VIP family ahead of raw phone numbers and preserves full Research Radar without pts clutter across modes", () => {
    const ranked = rankRelationshipsForContext(
      [
        { display_name: "+50432606288", relation: "contact", tier: "known" },
        { display_name: "152647466279022@lid", relation: "contact", tier: "known" },
        { display_name: "Aadhya Gupta", relation: "daughter", tier: "vip" },
        { display_name: "My Queen", relation: "wife", tier: "vip" },
      ],
      "Ravikash Gupta",
    );
    expect(ranked.map((r) => r.display_name)).toEqual(["Aadhya Gupta", "My Queen"]);
    expect(sanitizeResearchText("Bitcoin: Price drops below $50k (50 pts) and coding agents (4 pts)")).toBe(
      "Bitcoin: Price drops below $50k and coding agents",
    );

    const out = buildAssistantSystemContext(
      "friend",
      DEFAULT_ASSISTANT_SETTINGS,
      {
        identity: [{ field_id: "basic.name", group: "basic", value: "Ravikash Gupta" }],
        relationships: [
          {
            contact_id: "c-2",
            display_name: "Aadhya Gupta",
            relation: "daughter",
            tier: "vip",
            language: "en",
            tone_notes: "Warm",
            may_book: false,
            reply_policy: "draft_always",
            owner_only: true,
          },
        ],
        holdings: [{ symbol: "BTC", name: "Bitcoin", kind: "crypto", status: "watching" }],
      },
      [],
      [],
      null,
      [],
      null,
      null,
      {
        interval_hours: 4,
        chat_signals: [],
        items: [
          {
            id: "interest:bitcoin",
            kind: "interest",
            topic: "Bitcoin",
            query: "Bitcoin",
            source: "dna_interests",
            last_finding: "Bitcoin: Slid under $50k on encryption security concerns (50 pts)",
            last_finding_url: "https://example.com/btc",
          },
        ],
      },
    );
    expect(out).toContain("Aadhya Gupta (daughter; tier=vip");
    expect(out).toContain("Bitcoin: Slid under $50k on encryption security concerns");
    expect(out).not.toContain("(50 pts)");
    expect(out).toContain("NEVER read out raw news headlines verbatim");
  });

  it("injects active Incord coding projects, missing-DNA organic curiosity cues, and proactive marketing/content guidance", () => {
    const cues = computeMissingDnaCues(
      {
        identity: [{ field_id: "basic.name", group: "basic", value: "Ravikash Gupta" }],
        relationships: [
          {
            contact_id: "c-1",
            display_name: "Aadhya Gupta",
            relation: "daughter",
            tier: "vip",
            language: "en",
            tone_notes: "",
            may_book: false,
            reply_policy: "draft_always",
            owner_only: true,
          },
        ],
      },
      [{ id: "inveda-8sxwp9", name: "inveda", lastActivityMs: 1000, handoffSummary: "Retrieval & reranking", recentSessionLines: [] }],
    );
    expect(cues.some((c) => /friends|collaborators/i.test(c))).toBe(true);
    expect(cues.some((c) => /inveda/i.test(c))).toBe(true);

    const out = buildAssistantSystemContext(
      "assistant",
      DEFAULT_ASSISTANT_SETTINGS,
      { identity: [{ field_id: "basic.name", group: "basic", value: "Ravikash Gupta" }] },
      [],
      [],
      null,
      [],
      null,
      null,
      null,
      [
        {
          id: "inveda-8sxwp9",
          name: "inveda",
          lastActivityMs: 2000,
          handoffSummary: "Recovering 6 Dec 2 modules and zero-embedding retrieval",
          recentSessionLines: [],
        },
        {
          id: "trendkia-2fdphz",
          name: "trendkia",
          lastActivityMs: 1000,
          handoffSummary: "Auto-image pipeline audit",
          recentSessionLines: [],
        },
      ],
    );
    expect(out).toContain("Owner's active Incord coding projects & recent station work");
    expect(out).toContain("inveda");
    expect(out).toContain("trendkia");
    expect(out).toContain("Organic DNA curiosity cues");
    expect(out).toContain("PROACTIVE STRATEGY, MARKETING & CONTENT IDEAS");
    expect(out).toContain("KEEP THE CONVERSATION ALIVE, BUILD DNA & CHECK IN ON YOUR BEHAVIOR");
  });
});

describe("assistantModes API client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("handles offline engine, 404s, and empty responses gracefully with guided errors", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("Failed to fetch"); }));
    const offline = await fetchAssistantSettings();
    expect(offline.ok).toBe(false);
    if (!offline.ok) {
      expect(offline.error.code).toBe("engine_offline");
      expect(offline.error.next_step).toMatch(/Inmem/i);
    }

    vi.stubGlobal("fetch", vi.fn(async () => new Response("Not Found", { status: 404 })));
    const alerts404 = await fetchWatcherAlerts(5);
    expect(alerts404.ok).toBe(false);
    if (!alerts404.ok) {
      expect(alerts404.error.status).toBe(404);
      expect(alerts404.error.next_step).toMatch(/\/v1\/memory\/dna\/watch\/alerts/);
    }

    const run404 = await runWatcherCheck({ live_fetch: true });
    expect(run404.ok).toBe(false);
    if (!run404.ok) {
      expect(run404.error.status).toBe(404);
      expect(run404.error.next_step).toMatch(/\/v1\/memory\/dna\/watch\/run/);
    }

    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 200 })));
    const emptyAi = await queryAiDna({ situation: "hello" });
    expect(emptyAi.ok).toBe(false);
    if (!emptyAi.ok) {
      expect(emptyAi.error.code).toBe("empty_response");
    }
  });

  it("saves clamped AssistantSettings via PUT and degrades loadAssistantContext safely when offline", async () => {
    const fetchSpy = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const sent = JSON.parse(String(init?.body ?? "{}"));
      return json({ settings: sent });
    });
    vi.stubGlobal("fetch", fetchSpy);

    const saved = await saveAssistantSettings({
      ...DEFAULT_ASSISTANT_SETTINGS,
      kill_all: true,
      killed_channels: ["WhatsApp", "whatsapp", "X"],
      persona_blend: { ...DEFAULT_ASSISTANT_SETTINGS.persona_blend, warmth: 99, humor: -3 },
      daily_nudge_cap: 100,
    });
    expect(saved.ok).toBe(true);
    if (saved.ok) {
      expect(saved.data.kill_all).toBe(true);
      expect(saved.data.killed_channels).toEqual(["whatsapp", "x"]);
      expect(saved.data.persona_blend.warmth).toBe(10);
      expect(saved.data.persona_blend.humor).toBe(0);
      expect(saved.data.daily_nudge_cap).toBe(50);
    }

    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("connection refused"); }));
    const loaded = await loadAssistantContext("assistant");
    expect(loaded.engineAvailable).toBe(false);
    expect(loaded.settings).toEqual(DEFAULT_ASSISTANT_SETTINGS);
    expect(loaded.dnaSummary).toBeNull();
    expect(loaded.aiExemplars).toEqual([]);
  });
});

describe("autoClassifyAssistantMode and classifyAssistantTurn", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("deterministically auto-routes turns without manual mode buttons", () => {
    expect(autoClassifyAssistantMode("Reply to Rahul on WhatsApp")).toBe("assistant");
    expect(autoClassifyAssistantMode("Explain Rust borrow checker lifetimes with an example")).toBe("guide");
    expect(autoClassifyAssistantMode("Feeling tired today, want to chat about movies?")).toBe("friend");
    expect(autoClassifyAssistantMode("What should I prioritize today?")).toBe("assistant");
    expect(assistantFocusLabel("guide", "learning")).toBe("Guide");
    expect(assistantFocusLabel("friend", "companion")).toBe("Companion");
    expect(assistantFocusLabel("assistant", "communication")).toBe("Comms");
    expect(assistantFocusLabel("assistant", "general")).toBe("");
  });

  it("refines asynchronously via Inagent when available and falls back locally when offline", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ mode: "guide", focus: "learning", confidence: 0.94, reason: "code mentor" })));
    const remote = await classifyAssistantTurn("Help me debug this async Rust future");
    expect(remote.mode).toBe("guide");
    expect(remote.source).toBe("inagent");

    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const offline = await classifyAssistantTurn("Send an email to Carlos");
    expect(offline.mode).toBe("assistant");
    expect(offline.source).toBe("local_fallback");
  });

  it("preserves Permanent AI Soul and local 5-dataset AI KB guidance even in plain mode", () => {
    expect(buildAssistantSystemContext("plain")).toBe("");

    const ctx = buildAssistantSystemContext(
      "plain",
      DEFAULT_ASSISTANT_SETTINGS,
      null,
      [],
      [],
      null,
      [],
      "Permanent Soul: Warm, witty companion.",
      "Conversational RAG Guidance:\n1. [life_coach] Stay practical.",
    );
    expect(ctx).toContain("Permanent Soul: Warm, witty companion.");
    expect(ctx).toContain("Local Incord AI Knowledge Base (Inmem · 11,785+ hybrid-RAG cards");
    expect(ctx).toContain("1. [life_coach] Stay practical.");
  });

  it("weaves everyday psychology insights and expanded DNA curiosity cues without duplicating KB psychology", () => {
    const morning = pickDailyPsychologyInsight("morning", 0);
    const morningNext = pickDailyPsychologyInsight("morning", 1);
    expect(morning.text).toContain("Did you know");
    expect(morning.id).not.toBe(morningNext.id);

    const cues = computeMissingDnaCues({
      identity: [{ field_id: "basic.name", group: "basic", value: "Ravi" }],
      relationships: [],
    });
    expect(cues.length).toBeLessThanOrEqual(4);
    expect(cues.some((c) => /family|loved ones/i.test(c))).toBe(true);
    expect(cues.some((c) => /morning|coffee|exercise|sleep/i.test(c))).toBe(true);

    // Without KB psychology block, local fallback insight is injected.
    const withFallback = buildAssistantSystemContext("assistant", DEFAULT_ASSISTANT_SETTINGS, {
      identity: [{ field_id: "basic.name", group: "basic", value: "Ravi" }],
    });
    expect(withFallback).toContain('SHARE USEFUL EVERYDAY KNOWLEDGE ("Did you know...?")');
    expect(withFallback).toContain("Everyday Psychology & Habit Knowledge (");
    expect(withFallback).toContain("Did you know");

    // When KB already supplies Everyday Psychology & Habit Knowledge, no duplicate local fallback is added.
    const withKbPsych = buildAssistantSystemContext(
      "assistant",
      DEFAULT_ASSISTANT_SETTINGS,
      { identity: [{ field_id: "basic.name", group: "basic", value: "Ravi" }] },
      [],
      [],
      null,
      [],
      null,
      "Everyday Psychology & Habit Knowledge (weave ONE bite-sized 'Did you know?' naturally):\n1. [morning_habits] Wait 60–90 min before coffee.",
    );
    const occurrences = withKbPsych.match(/Everyday Psychology & Habit Knowledge/g) ?? [];
    expect(occurrences).toHaveLength(1);

    // When KB supplies Domain Knowledge or Coaching/Emotional Support, never tack on unrelated Did-you-know trivia.
    const withDomainKb = buildAssistantSystemContext(
      "assistant",
      DEFAULT_ASSISTANT_SETTINGS,
      { identity: [{ field_id: "basic.name", group: "basic", value: "Ravi" }] },
      [],
      [],
      null,
      [],
      null,
      "Domain Knowledge Reference (topic=marketing_growth):\n- [openstax_marketing] Enterprise GTM: Start with 3 design-partner logos.",
    );
    expect(withDomainKb).toContain("Domain Knowledge Reference");
    expect(withDomainKb).not.toContain("Everyday Psychology & Habit Knowledge (");
  });
});
