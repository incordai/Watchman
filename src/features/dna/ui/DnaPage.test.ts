// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The WebGL scene is replaced: happy-dom draws no WebGL, and what the page decides is what it hands the scene.
const helix = vi.hoisted(() => ({
  createHelixView: vi.fn((_canvas: HTMLCanvasElement, _options: { filled: boolean[]; still: boolean }) => ({
    setActive: vi.fn(),
    setTheme: vi.fn(),
    dispose: vi.fn(),
  })),
}));
vi.mock("./helixView", () => helix);

import { resetProfileForTests } from "../../profile/model/userProfile";
import { resetSpacesCache } from "../../spaces/model/spaces";
import { DNA_PRO_MESSAGE, USER_DNA_TEMPLATE } from "../model/dna";
import type {
  AiDnaExemplar,
  DnaAccessGrant,
  DnaAuditEntry,
  DnaSnapshot,
  ObserveRunReport,
} from "../model/dnaEngine";
import { DnaPage } from "./DnaPage";

/** Every User DNA field, in the helix's order. */
const USER_FIELDS = USER_DNA_TEMPLATE.flatMap((group) => group.fields.map((field) => field.id));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** The engine's saved profile (user_profile_api.rs `answer`): a name, a place and interests; no country, birthday or job. */
const PROFILE = {
  profile: { name: "Ravi", place: "Pune", interests: ["chess", "music"], updated_at_ms: Date.UTC(2026, 10, 23) },
  line: "Ravi · lives in Pune · interested in chess, music",
  saved: true,
};

const AGENTS = [
  { id: "agent-1", name: "Inbox", base: "email", instructions: "Answer within a day.", createdAt: 1, baseAt: 5, instructionsAt: 6 },
  { id: "agent-2", name: "Reviewer", base: "github", instructions: "Review every pull request the same morning.", createdAt: 2 },
];

function makeEmptySnapshot(): DnaSnapshot {
  return {
    dna_identity: [],
    dna_identity_archived: [],
    dna_platform_voice: [],
    dna_relationships: [],
    dna_interests_holdings: [],
    dna_learning_map: [],
    dna_events_episodic: [],
    dna_access_grants: [],
    counts: {},
    completion_pct: 0,
  };
}

interface MockDnaBackend {
  snapshot: DnaSnapshot;
  exemplars: AiDnaExemplar[];
  grants: DnaAccessGrant[];
  audit: DnaAuditEntry[];
  observerStatus: number;
  observerReport: ObserveRunReport;
  onObserve?: () => void;
  calls: { method: string; url: string; body?: unknown }[];
}

function createMockBackend(): MockDnaBackend {
  return {
    snapshot: makeEmptySnapshot(),
    exemplars: [
      {
        id: "care_rain_umbrella",
        category: "care_family",
        situation: "Owner heading out when rain probability is high",
        mood_cue: "warm_practical_caring",
        relationship_tier: "family",
        channel: "desktop_toast",
        persona_role: "care_partner",
        do_rules: ["Give a short warm reminder to grab an umbrella"],
        avoid_rules: ["Do not dump a 7-day forecast"],
        example_responses: ["Heads up — 80% chance of rain around 4 PM. Grab your umbrella!"],
        source: "base_pack",
        version: 1,
        updated_at: "2026-11-30T10:00:00Z",
      },
      {
        id: "friend_whatsapp_bilingual",
        category: "friend_casual",
        situation: "Replying casually to a close friend on WhatsApp",
        mood_cue: "relaxed_warm",
        relationship_tier: "friend",
        channel: "whatsapp",
        persona_role: "friend_voice",
        do_rules: ["Keep it to 1-2 natural lines"],
        avoid_rules: ["Never sound corporate"],
        example_responses: ["Dale! Viernes a las 4pm nos vemos."],
        source: "base_pack",
        version: 1,
        updated_at: "2026-11-30T10:00:00Z",
      },
    ],
    grants: [],
    audit: [
      {
        id: "aud-1",
        ts: "2026-11-30T15:00:00Z",
        grantee: "personal_assistant.reply_writer",
        session_id: "sess-1",
        query: "whatsapp tone for carlos",
        tables_touched: ["dna_platform_voice"],
        row_ids_returned: ["whatsapp"],
        denied_reason: null,
      },
      {
        id: "aud-2",
        ts: "2026-11-30T15:05:00Z",
        grantee: "unknown.agent",
        session_id: "sess-2",
        query: "holdings",
        tables_touched: ["dna_interests_holdings"],
        row_ids_returned: [],
        denied_reason: "No active grant for unknown.agent",
      },
    ],
    observerStatus: 200,
    observerReport: {
      scope_id: "personal",
      scanned: 12,
      accepted_owner_turns: 5,
      identity_updates: 1,
      secrets_scrubbed: 1,
    },
    calls: [],
  };
}

function installFetchMock(backend: MockDnaBackend) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const parsedBody =
        typeof init?.body === "string" && init.body.trim() ? JSON.parse(init.body) : undefined;
      backend.calls.push({ method, url, body: parsedBody });

      const parsedUrl = new URL(url, "http://127.0.0.1:9180");
      const path = parsedUrl.pathname;

      if (path === "/v1/memory/user/profile") {
        return json(PROFILE);
      }
      if (path === "/v1/memory/dna/snapshot" && method === "GET") {
        return json({ scope_id: "personal", snapshot: backend.snapshot });
      }
      if (path.startsWith("/v1/memory/dna/entry/")) {
        const [, , , , , rawTable, rawId] = path.split("/");
        const table = decodeURIComponent(rawTable ?? "");
        const id = decodeURIComponent(rawId ?? "");

        if (table === "dna_identity") {
          if (method === "PUT") {
            const entry = {
              field_id: id,
              group: parsedBody?.group ?? "",
              value: parsedBody?.value ?? "",
              confidence: parsedBody?.confidence ?? 1.0,
              locked_by_owner: Boolean(parsedBody?.locked_by_owner),
              sources: parsedBody?.sources ?? [],
              created_at: "2026-11-30T16:00:00Z",
              updated_at: "2026-11-30T16:00:00Z",
            };
            backend.snapshot.dna_identity = [
              ...backend.snapshot.dna_identity.filter((x) => x.field_id !== id),
              entry,
            ];
            return json({ table, id, entry });
          }
          if (method === "PATCH") {
            const existing = backend.snapshot.dna_identity.find((x) => x.field_id === id);
            if (!existing) return json({ error: "not found", guide: "Create entry first" }, 404);
            const updated = { ...existing, ...parsedBody, updated_at: "2026-11-30T16:05:00Z" };
            backend.snapshot.dna_identity = backend.snapshot.dna_identity.map((x) =>
              x.field_id === id ? updated : x,
            );
            return json({ table, id, entry: updated });
          }
          if (method === "DELETE") {
            const before = backend.snapshot.dna_identity.length;
            backend.snapshot.dna_identity = backend.snapshot.dna_identity.filter((x) => x.field_id !== id);
            return json({ table, id, deleted: before - backend.snapshot.dna_identity.length });
          }
        }

        if (table === "dna_interests_holdings") {
          if (method === "PUT") {
            const entry = {
              id,
              kind: parsedBody?.kind ?? "crypto",
              symbol: parsedBody?.symbol ?? "",
              name: parsedBody?.name ?? id,
              status: parsedBody?.status ?? "holding",
              watch_rules: parsedBody?.watch_rules ?? { breaking_news_alerts: false },
              notify_channels: parsedBody?.notify_channels ?? [],
              cooldown_minutes: parsedBody?.cooldown_minutes ?? 60,
              source: parsedBody?.source ?? "owner_edit",
              locked_by_owner: Boolean(parsedBody?.locked_by_owner),
              updated_at: "2026-11-30T16:00:00Z",
            };
            backend.snapshot.dna_interests_holdings = [
              ...backend.snapshot.dna_interests_holdings.filter((x) => x.id !== id),
              entry,
            ];
            return json({ table, id, entry });
          }
          if (method === "DELETE") {
            const before = backend.snapshot.dna_interests_holdings.length;
            backend.snapshot.dna_interests_holdings = backend.snapshot.dna_interests_holdings.filter(
              (x) => x.id !== id,
            );
            return json({ table, id, deleted: before - backend.snapshot.dna_interests_holdings.length });
          }
        }

        if (table === "dna_access_grants" && method === "DELETE") {
          const before = backend.grants.length;
          backend.grants = backend.grants.filter((g) => g.grantee !== id);
          return json({ table, id, deleted: before - backend.grants.length });
        }
      }

      if (path === "/v1/memory/dna/observe/run" && method === "POST") {
        if (backend.observerStatus !== 200) {
          return json(
            {
              error: "observer route not installed",
              guide: "Passive observer is not available on this build.",
              next_step: "Update Inmem to Phase 2.",
            },
            backend.observerStatus,
          );
        }
        backend.onObserve?.();
        return json(backend.observerReport);
      }

      if (path === "/v1/memory/dna/ai" && method === "GET") {
        return json({
          count: backend.exemplars.length,
          pack_version: "2026.11.30-v1",
          exemplars: backend.exemplars,
        });
      }

      if (path === "/v1/memory/dna/ai/refine" && method === "POST") {
        const targetId = parsedBody?.id as string | undefined;
        const existing = backend.exemplars.find((e) => e.id === targetId);
        if (existing) {
          const updated: AiDnaExemplar = {
            ...existing,
            do_rules: [...existing.do_rules, ...(parsedBody?.add_do_rules ?? [])],
            avoid_rules: [...existing.avoid_rules, ...(parsedBody?.add_avoid_rules ?? [])],
            example_responses: [
              ...existing.example_responses,
              ...(parsedBody?.add_example_responses ?? []),
            ],
            source: "owner_refined",
            version: existing.version + 1,
            updated_at: "2026-11-30T16:10:00Z",
          };
          backend.exemplars = backend.exemplars.map((e) => (e.id === existing.id ? updated : e));
          return json({ exemplar: updated });
        }
        const created: AiDnaExemplar = {
          id: "custom-rule-1",
          category: parsedBody?.category ?? "care_family",
          situation: parsedBody?.situation ?? "Custom situation",
          mood_cue: "",
          relationship_tier: "",
          channel: "",
          persona_role: "",
          do_rules: parsedBody?.add_do_rules ?? [],
          avoid_rules: parsedBody?.add_avoid_rules ?? [],
          example_responses: parsedBody?.add_example_responses ?? [],
          source: "owner_refined",
          version: 1,
          updated_at: "2026-11-30T16:10:00Z",
        };
        backend.exemplars = [created, ...backend.exemplars];
        return json({ exemplar: created });
      }

      if (path === "/v1/memory/dna/grants" && method === "GET") {
        return json({ count: backend.grants.length, grants: backend.grants });
      }

      if (path === "/v1/memory/dna/grants" && method === "PUT") {
        const saved: DnaAccessGrant = {
          grantee: parsedBody?.grantee ?? "",
          allowed_tables: parsedBody?.allowed_tables ?? [],
          denied_fields: parsedBody?.denied_fields ?? [],
          max_rows_per_query: parsedBody?.max_rows_per_query ?? 8,
          require_owner_approval_to_expand: Boolean(parsedBody?.require_owner_approval_to_expand ?? true),
          granted_by: "owner",
          granted_at: "2026-11-30T16:15:00Z",
        };
        backend.grants = [...backend.grants.filter((g) => g.grantee !== saved.grantee), saved];
        return json({ grant: saved });
      }

      if (path === "/v1/memory/dna/audit" && method === "GET") {
        return json({ count: backend.audit.length, entries: backend.audit });
      }

      return json({ error: `unhandled route ${method} ${path}` }, 404);
    }),
  );
}

function setInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("DnaPage", () => {
  let container: HTMLDivElement;
  let root: Root;
  let backend: MockDnaBackend;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    backend = createMockBackend();
    installFetchMock(backend);
    helix.createHelixView.mockClear();
    resetProfileForTests();
    localStorage.setItem("watchman.spaces.v1", JSON.stringify({ agents: AGENTS, companies: [] }));
    resetSpacesCache();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    localStorage.clear();
    resetSpacesCache();
    vi.unstubAllGlobals();
  });

  async function flush(ticks = 4) {
    for (let i = 0; i < ticks; i++) {
      await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
    }
  }

  async function render(props: { unlocked?: boolean } = {}) {
    await act(async () => root.render(createElement(DnaPage, { header: createElement("h1", null, "DNA"), ...props })));
    await flush(4);
  }

  const tabs = () => [...container.querySelectorAll<HTMLElement>("[role=tab]")];
  const field = (id: string) => container.querySelector<HTMLElement>(`[data-dna-field="${id}"]`)!;
  const known = () =>
    [...container.querySelectorAll<HTMLElement>("[data-dna-field][data-known=true]")].map((li) => li.dataset.dnaField);

  async function open(tab: "user" | "agent" | "company" | "privacy") {
    await act(async () => container.querySelector<HTMLElement>(`[data-dna-tab="${tab}"]`)!.click());
    await flush(4);
  }

  it("renders all four tabs (User DNA, Agent DNA, Company DNA, Privacy & Audit), with helix and field list on User and Agent", async () => {
    await render();
    expect(tabs().map((tab) => tab.textContent)).toEqual(["User DNA", "Agent DNA", "Company DNA", "Privacy & Audit"]);
    expect(tabs()[0]!.getAttribute("aria-selected")).toBe("true");
    expect(container.querySelector("[data-dna-helix]")).not.toBeNull();
    expect(container.querySelectorAll("[data-dna-field]")).toHaveLength(USER_FIELDS.length);
    await open("agent");
    expect(tabs()[1]!.getAttribute("aria-selected")).toBe("true");
    expect(container.querySelector("[data-dna-panel=agent] [data-dna-helix]")).not.toBeNull();
    expect(container.querySelectorAll("[data-dna-field]")).toHaveLength(6);
    // The agent's playbook is one plain list, with no group headers.
    expect(container.querySelector("[data-dna-group]")).toBeNull();
    // Shared behavioral playbook is embedded directly inside Agent DNA (no duplicate AI DNA tab).
    expect(container.querySelector("[data-dna-panel=agent] [data-ai-dna-panel]")).not.toBeNull();
  });

  it("shows Company DNA as Coming soon", async () => {
    await render();
    await open("company");
    expect(tabs()[2]!.getAttribute("aria-selected")).toBe("true");
    const panel = container.querySelector("[data-company-dna-coming-soon]")!;
    expect(panel).not.toBeNull();
    expect(panel.textContent).toMatch(/Company DNA/i);
    expect(panel.textContent).toMatch(/Coming soon/i);
  });

  // Fails if a field the profile does not hold is shown as known, or a known one is left out.
  it("fills exactly the profile's known fields on the User tab and says 'not known yet' for the rest", async () => {
    await render();
    expect(known()).toEqual(["name", "place", "interests"]);
    expect(field("name").querySelector("[data-dna-value]")!.textContent).toBe("Ravi");
    expect(field("interests").querySelector("[data-dna-value]")!.textContent).toBe("chess, music");
    expect(field("place").querySelector("[data-dna-source]")!.textContent).toMatch(/Your profile/);
    expect(field("place").querySelector("[data-dna-source]")!.textContent).toMatch(/2026/);
    for (const id of USER_FIELDS.filter((item) => !["name", "place", "interests"].includes(item))) {
      expect(field(id).querySelector("[data-dna-value]")!.textContent, id).toBe("not known yet");
      expect(field(id).querySelector("[data-dna-source]"), id).toBeNull();
    }
    // The helix has one base pair per field and lights the same fields the list calls known.
    const { filled } = helix.createHelixView.mock.calls.at(-1)![1];
    expect(filled).toHaveLength(USER_FIELDS.length);
    expect(USER_FIELDS.filter((_, index) => filled[index])).toEqual(["name", "place", "interests"]);
  });

  it("merges live dna_identity entries into User DNA fields and lights up DnaHelix", async () => {
    backend.snapshot.dna_identity = [
      {
        field_id: "skills",
        group: "work",
        value: "Rust, TypeScript, AI Agents",
        confidence: 0.95,
        locked_by_owner: true,
        sources: [{ kind: "chat_turn", ref: "personal/conv-1#3", at: "2026-11-30T12:00:00Z" }],
        created_at: "2026-11-30T12:00:00Z",
        updated_at: "2026-11-30T12:00:00Z",
      },
    ];
    await render();
    expect(known()).toEqual(["name", "place", "interests", "skills"]);
    expect(field("skills").querySelector("[data-dna-value]")!.textContent).toBe("Rust, TypeScript, AI Agents");
    expect(field("skills").querySelector("[data-dna-locked-badge]")).not.toBeNull();
    const { filled } = helix.createHelixView.mock.calls.at(-1)![1];
    expect(USER_FIELDS.filter((_, index) => filled[index])).toEqual(["name", "place", "interests", "skills"]);
  });

  it("supports inline Edit + Save (PUT), Lock toggle (PATCH), and Delete (DELETE) on a User DNA field", async () => {
    await render();
    // Edit 'skills' (currently unknown)
    await act(async () => field("skills").querySelector<HTMLButtonElement>("[data-dna-edit-btn]")!.click());
    const input = field("skills").querySelector<HTMLInputElement>("[data-dna-edit-input]")!;
    await act(async () => setInputValue(input, "Rust, React, Tauri"));
    await act(async () => field("skills").querySelector<HTMLButtonElement>("[data-dna-save-btn]")!.click());
    await flush();

    expect(
      backend.calls.some(
        (c) =>
          c.method === "PUT" &&
          c.url.includes("/v1/memory/dna/entry/dna_identity/skills?owner_override=true"),
      ),
    ).toBe(true);
    expect(field("skills").querySelector("[data-dna-value]")!.textContent).toBe("Rust, React, Tauri");
    expect(field("skills").dataset.locked).toBe("true");

    // Toggle Lock off (PATCH)
    await act(async () => field("skills").querySelector<HTMLButtonElement>("[data-dna-lock-btn]")!.click());
    await flush();
    expect(
      backend.calls.some(
        (c) =>
          c.method === "PATCH" &&
          c.url.includes("/v1/memory/dna/entry/dna_identity/skills") &&
          (c.body as Record<string, unknown>)?.locked_by_owner === false,
      ),
    ).toBe(true);
    expect(field("skills").dataset.locked).toBeUndefined();

    // Delete (DELETE)
    await act(async () => field("skills").querySelector<HTMLButtonElement>("[data-dna-delete-btn]")!.click());
    await flush();
    expect(
      backend.calls.some(
        (c) => c.method === "DELETE" && c.url.includes("/v1/memory/dna/entry/dna_identity/skills"),
      ),
    ).toBe(true);
    expect(field("skills").querySelector("[data-dna-value]")!.textContent).toBe("not known yet");
  });

  it("adds and deletes a Holding in dna_interests_holdings", async () => {
    await render();
    const sym = container.querySelector<HTMLInputElement>("[data-dna-holding-symbol]")!;
    const name = container.querySelector<HTMLInputElement>("[data-dna-holding-name]")!;
    const threshold = container.querySelector<HTMLInputElement>("[data-dna-holding-threshold]")!;
    await act(async () => {
      setInputValue(sym, "BTC");
      setInputValue(name, "Bitcoin");
      setInputValue(threshold, "5");
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>("[data-dna-holding-submit]")!.click();
    });
    await flush();

    expect(
      backend.calls.some(
        (c) =>
          c.method === "PUT" &&
          c.url.includes("/v1/memory/dna/entry/dna_interests_holdings/hold-btc"),
      ),
    ).toBe(true);
    const row = container.querySelector<HTMLElement>('[data-dna-holding-row="hold-btc"]')!;
    expect(row).not.toBeNull();
    expect(row.textContent).toMatch(/BTC/);
    expect(row.textContent).toMatch(/Bitcoin/);
    expect(row.textContent).toMatch(/24h ≥ 5%/);

    // Delete holding
    await act(async () => row.querySelector<HTMLButtonElement>("[data-dna-delete-btn]")!.click());
    await flush();
    expect(
      backend.calls.some(
        (c) =>
          c.method === "DELETE" &&
          c.url.includes("/v1/memory/dna/entry/dna_interests_holdings/hold-btc"),
      ),
    ).toBe(true);
    expect(container.querySelector('[data-dna-holding-row="hold-btc"]')).toBeNull();
  });

  it("triggers Run Observer (POST /v1/memory/dna/observe/run) and handles both success and 404 gracefully", async () => {
    backend.onObserve = () => {
      backend.snapshot.dna_identity.push({
        field_id: "skills",
        group: "work",
        value: "Observed Rust",
        confidence: 0.9,
        locked_by_owner: false,
        sources: [{ kind: "observer", ref: "personal/conv-9", at: "2026-11-30T16:20:00Z" }],
        created_at: "2026-11-30T16:20:00Z",
        updated_at: "2026-11-30T16:20:00Z",
      });
    };
    await render();
    await act(async () => container.querySelector<HTMLButtonElement>("[data-dna-observe-btn]")!.click());
    await flush();

    expect(
      backend.calls.some(
        (c) => c.method === "POST" && c.url.includes("/v1/memory/dna/observe/run"),
      ),
    ).toBe(true);
    expect(container.querySelector("[data-dna-observer-status]")!.textContent).toMatch(/scanned 12/i);
    expect(field("skills").querySelector("[data-dna-value]")!.textContent).toBe("Observed Rust");

    // 404 returns guided error without crashing
    backend.observerStatus = 404;
    await act(async () => container.querySelector<HTMLButtonElement>("[data-dna-observe-btn]")!.click());
    await flush();
    const errEl = container.querySelector("[data-dna-action-error]")!;
    expect(errEl).not.toBeNull();
    expect(errEl.textContent).toMatch(/observer route not installed/i);
    expect(errEl.textContent).toMatch(/Update Inmem/i);
  });

  it("shows shared Agent behavioral playbook exemplars inside Agent DNA and submits an ACE refinement (POST /v1/memory/dna/ai/refine)", async () => {
    await render();
    await open("agent");
    expect(container.querySelector("[data-ai-dna-panel]")).not.toBeNull();
    expect(container.querySelector('[data-ai-dna-exemplar="care_rain_umbrella"]')).not.toBeNull();
    expect(container.querySelector('[data-ai-dna-exemplar="friend_whatsapp_bilingual"]')).not.toBeNull();

    // Open refine form on care_rain_umbrella
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-ai-dna-refine-toggle="care_rain_umbrella"]')!.click();
    });
    const form = container.querySelector<HTMLFormElement>('[data-ai-dna-refine-form="care_rain_umbrella"]')!;
    const avoidInput = form.querySelector<HTMLInputElement>("[data-ai-dna-avoid-input]")!;
    await act(async () => setInputValue(avoidInput, "Never nag before 9 AM"));
    await act(async () => form.querySelector<HTMLButtonElement>("[data-ai-dna-refine-submit]")!.click());
    await flush();

    expect(
      backend.calls.some(
        (c) =>
          c.method === "POST" &&
          c.url.includes("/v1/memory/dna/ai/refine") &&
          (c.body as Record<string, unknown>)?.id === "care_rain_umbrella",
      ),
    ).toBe(true);
    const updatedCard = container.querySelector('[data-ai-dna-exemplar="care_rain_umbrella"]')!;
    expect(updatedCard.textContent).toMatch(/Never nag before 9 AM/);
    expect(updatedCard.textContent).toMatch(/Owner Refined/);
  });

  it("saves a Privacy Grant (PUT /v1/memory/dna/grants) and renders allowed and denied Audit log entries", async () => {
    await render();
    await open("privacy");
    expect(container.querySelector("[data-dna-privacy-panel]")).not.toBeNull();

    // Verify Audit log renders allowed and denied entries
    const aud1 = container.querySelector('[data-dna-audit-row="aud-1"]')!;
    const aud2 = container.querySelector('[data-dna-audit-row="aud-2"]')!;
    expect(aud1.textContent).toMatch(/Allowed \(1\)/);
    expect(aud1.textContent).toMatch(/personal_assistant\.reply_writer/);
    expect(aud2.textContent).toMatch(/Denied/);
    expect(aud2.textContent).toMatch(/No active grant/);

    // Submit a new grant
    const granteeInput = container.querySelector<HTMLInputElement>("[data-dna-grant-grantee]")!;
    await act(async () => setInputValue(granteeInput, "personal_assistant.reply_writer"));
    await act(async () => container.querySelector<HTMLButtonElement>("[data-dna-grant-submit]")!.click());
    await flush();

    expect(
      backend.calls.some(
        (c) =>
          c.method === "PUT" &&
          c.url.includes("/v1/memory/dna/grants") &&
          (c.body as Record<string, unknown>)?.grantee === "personal_assistant.reply_writer",
      ),
    ).toBe(true);
    const grantRow = container.querySelector('[data-dna-grant-row="personal_assistant.reply_writer"]')!;
    expect(grantRow).not.toBeNull();
    expect(grantRow.textContent).toMatch(/dna_platform_voice/);
  });

  it("lists the User DNA by group, each with its own count, and folds a group away and back", async () => {
    await render();
    const groups = () => [...container.querySelectorAll<HTMLElement>("[data-dna-group]")];
    expect(groups().map((group) => group.dataset.dnaGroup)).toEqual(USER_DNA_TEMPLATE.map((group) => group.id));
    const count = (id: string) => container.querySelector(`[data-dna-group="${id}"] [data-dna-group-count]`)!.textContent;
    expect(count("profile")).toBe("3 of 6");
    expect(count("people")).toBe("0 of 2");
    const toggle = () => container.querySelector<HTMLButtonElement>('[data-dna-group="food"] [data-dna-group-toggle]')!;
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    await act(async () => toggle().click());
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector('[data-dna-group="food"] [data-dna-field]')).toBeNull();
    // Folding a group hides its rows only: the helix keeps every base pair.
    expect(helix.createHelixView.mock.calls.at(-1)![1].filled).toHaveLength(USER_FIELDS.length);
    await act(async () => toggle().click());
    expect(container.querySelectorAll('[data-dna-group="food"] [data-dna-field]')).toHaveLength(3);
  });

  it("shows the picked agent's base and instructions on the Agent tab, and follows the picker", async () => {
    await render();
    await open("agent");
    expect(known()).toEqual(["base", "instructions"]);
    expect(field("base").querySelector("[data-dna-value]")!.textContent).toBe("Email");
    expect(field("instructions").querySelector("[data-dna-value]")!.textContent).toBe("Answer within a day.");
    expect(field("strengths").querySelector("[data-dna-value]")!.textContent).toBe("not known yet");

    const picker = container.querySelector<HTMLSelectElement>("[data-dna-agent-picker]")!;
    expect([...picker.options].map((option) => option.textContent)).toEqual(["Inbox", "Reviewer"]);
    await act(async () => {
      picker.value = "agent-2";
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(field("base").querySelector("[data-dna-value]")!.textContent).toBe("GitHub");
    expect(field("instructions").querySelector("[data-dna-value]")!.textContent).toBe("Review every pull request the same morning.");
    // An agent saved before the times were kept: its date is said to be unknown, never made up.
    expect(field("base").querySelector("[data-dna-source]")!.textContent).toMatch(/date not recorded/);
  });

  it("shows hover or focus: the chosen field's label and value under the helix", async () => {
    await render();
    await act(async () => field("place").focus());
    expect(container.querySelector("[data-dna-caption]")!.textContent).toBe("Where they live · Pune");
    await act(async () => field("skills").focus());
    expect(container.querySelector("[data-dna-caption]")!.textContent).toBe("Skills · not known yet");
  });

  // Fails if anything but the Pro message shows behind the gate.
  it("shows only the Pro message when DNA is locked", async () => {
    await render({ unlocked: false });
    expect(container.textContent).toBe(DNA_PRO_MESSAGE);
    expect(container.querySelector("[role=tab], [data-dna-helix], [data-dna-field], h1")).toBeNull();
    expect(helix.createHelixView).not.toHaveBeenCalled();
  });

  it("gives a still helix under reduced motion, and a turning one otherwise", async () => {
    await render();
    expect(container.querySelector<HTMLElement>("[data-dna-helix]")!.dataset.dnaMotion).toBe("spinning");
    expect(helix.createHelixView.mock.calls.at(-1)![1].still).toBe(false);

    act(() => root.unmount());
    root = createRoot(container);
    helix.createHelixView.mockClear();
    const reduce = vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string) =>
        ({
          matches: query.includes("prefers-reduced-motion"),
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList,
    );
    try {
      await render();
      expect(container.querySelector<HTMLElement>("[data-dna-helix]")!.dataset.dnaMotion).toBe("still");
      expect(helix.createHelixView).toHaveBeenCalledTimes(1);
      expect(helix.createHelixView.mock.calls[0]![1].still).toBe(true);
    } finally {
      reduce.mockRestore();
    }
  });
});
