// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

const { invoke } = await import("@tauri-apps/api/core");
const {
  classifyTurn,
  classifyTurnLocally,
  decideApprovalCard,
  fetchConnectorPermissions,
  fetchDailyFeed,
  INAGENT_ORIGIN,
  promoteEarnedAutonomy,
  triggerWatchCollect,
  undoActionCard,
} = await import("./inagentClient");

const jsonResp = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValue(null);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("inagentClient transport", () => {
  it("uses Tauri inagent_http command first when available", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      status: 200,
      ok: true,
      body: JSON.stringify({
        date: "2026-12-01",
        cards: [
          {
            id: "act-1",
            kind: "receipt",
            connector: "whatsapp",
            status: "sent",
            title: "Replied on WhatsApp to Rahul",
            body: "See you at 5!",
          },
        ],
        earned_autonomy: [],
      }),
    });
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const res = await fetchDailyFeed("2026-12-01");
    expect(res.ok).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("inagent_http", {
      method: "GET",
      path: "/v1/personal/feed?date=2026-12-01",
      body: null,
    });
    if (res.ok) {
      expect(res.data.cards).toHaveLength(1);
      expect(res.data.cards[0]?.connector).toBe("whatsapp");
      expect(res.data.cards[0]?.title).toBe("Replied on WhatsApp to Rahul");
    }
  });

  it("falls back to direct fetch when Tauri invoke throws or returns null", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("not in tauri"));
    const fetchSpy = vi.fn(async () =>
      jsonResp({
        ok: true,
        collected: 4,
        cards_created: 2,
        ran_at: "2026-12-01T15:00:00Z",
      }),
    );
    vi.stubGlobal("fetch", fetchSpy);

    const res = await triggerWatchCollect({ force: true });
    expect(res.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledWith(
      `${INAGENT_ORIGIN}/v1/personal/collect/run`,
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ force: true }),
      }),
    );
    if (res.ok) {
      expect(res.data.collected).toBe(4);
      expect(res.data.cards_created).toBe(2);
    }
  });

  it("degrades gracefully without throwing when Inagent is offline", async () => {
    vi.mocked(invoke).mockRejectedValue(new Error("no tauri"));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("ECONNREFUSED");
      }),
    );

    const feed = await fetchDailyFeed("2026-12-01");
    expect(feed.ok).toBe(false);
    if (!feed.ok) {
      expect(feed.offline).toBe(true);
      expect(feed.error).toContain("ECONNREFUSED");
    }

    const perms = await fetchConnectorPermissions();
    expect(perms.ok).toBe(false);
    if (!perms.ok) expect(perms.offline).toBe(true);
  });
});

describe("classifyTurn and classifyTurnLocally", () => {
  it("routes learning/code prompts to guide, personal check-ins to friend, and outbound/tasks to assistant", () => {
    expect(classifyTurnLocally("Explain how Rust Pin and Unpin work with async Futures").mode).toBe("guide");
    expect(classifyTurnLocally("Hey, feeling stressed out after a long day, want to chat?").mode).toBe("friend");
    expect(classifyTurnLocally("Reply to Rahul on WhatsApp saying I am 10 minutes late").mode).toBe("assistant");
    expect(classifyTurnLocally("Reply to Rahul on WhatsApp saying I am 10 minutes late").connector).toBe("whatsapp");
    expect(classifyTurnLocally("Draft a LinkedIn post explaining Rust async").mode).toBe("assistant");
    expect(classifyTurnLocally("").mode).toBe("assistant");
  });

  it("uses remote Inagent /v1/personal/classify when online and falls back locally when offline", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResp({
          mode: "guide",
          focus: "learning",
          confidence: 0.96,
          reason: "Remote Rust mentor match",
        }),
      ),
    );
    const online = await classifyTurn("Walk me through tokio select cancellation safety");
    expect(online.source).toBe("inagent");
    expect(online.mode).toBe("guide");
    expect(online.confidence).toBe(0.96);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    const offline = await classifyTurn("Schedule a Google Calendar meeting with Carlos tomorrow");
    expect(offline.source).toBe("local_fallback");
    expect(offline.mode).toBe("assistant");
    expect(offline.focus).toBe("planning");
    expect(offline.connector).toBe("calendar");
  });
});

describe("personal action routes", () => {
  it("calls decideApprovalCard, undoActionCard, fetchConnectorPermissions, and promoteEarnedAutonomy with expected payloads", async () => {
    const seen: { url: string; method: string; body?: unknown }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
        seen.push({ url, method, body });

        if (url.endsWith("/v1/personal/approvals/42/decide")) {
          return jsonResp({
            card_id: 42,
            decision: "approve",
            status: "scheduled_undo",
            action_id: "act-42",
            undo_until_unix: 1900000120,
          });
        }
        if (url.endsWith("/v1/personal/actions/act-42/undo")) {
          return jsonResp({ action_id: "act-42", undone: true, status: "undone" });
        }
        if (url.endsWith("/v1/personal/connectors/permissions")) {
          return jsonResp({
            connectors: [
              {
                connector: "whatsapp",
                enabled: true,
                default_policy: "draft_always",
                contacts: [{ contact_key: "rahul", policy: "draft_always", clean_approvals: 5 }],
              },
            ],
            earned_autonomy: [
              {
                connector: "whatsapp",
                contact_key: "rahul",
                contact_name: "Rahul",
                clean_approvals: 5,
                required_approvals: 5,
              },
            ],
          });
        }
        if (url.endsWith("/v1/personal/connectors/permissions/promote")) {
          return jsonResp({
            connector: "whatsapp",
            contact_key: "rahul",
            accepted: true,
            new_policy: "auto_reply_with_undo",
          });
        }
        return jsonResp({ error: "not found" }, 404);
      }),
    );

    const decided = await decideApprovalCard(42, "approve", "sha256-abc", "Updated reply");
    expect(decided.ok).toBe(true);
    if (decided.ok) {
      expect(decided.data.status).toBe("scheduled_undo");
      expect(decided.data.action_id).toBe("act-42");
    }

    const undone = await undoActionCard("act-42");
    expect(undone.ok).toBe(true);
    if (undone.ok) {
      expect(undone.data.undone).toBe(true);
      expect(undone.data.status).toBe("undone");
    }

    const perms = await fetchConnectorPermissions();
    expect(perms.ok).toBe(true);
    if (perms.ok) {
      expect(perms.data.connectors).toHaveLength(1);
      expect(perms.data.earned_autonomy[0]?.contact_name).toBe("Rahul");
    }

    const promoted = await promoteEarnedAutonomy("whatsapp", "rahul", true);
    expect(promoted.ok).toBe(true);
    if (promoted.ok) {
      expect(promoted.data.accepted).toBe(true);
      expect(promoted.data.new_policy).toBe("auto_reply_with_undo");
    }

    expect(seen[0]).toEqual({
      url: `${INAGENT_ORIGIN}/v1/personal/approvals/42/decide`,
      method: "POST",
      body: { decision: "approve", payload_sha256: "sha256-abc", edited_body: "Updated reply" },
    });
    expect(seen[1]).toEqual({
      url: `${INAGENT_ORIGIN}/v1/personal/actions/act-42/undo`,
      method: "POST",
      body: {},
    });
    expect(seen[3]).toEqual({
      url: `${INAGENT_ORIGIN}/v1/personal/connectors/permissions/promote`,
      method: "POST",
      body: { connector: "whatsapp", contact_key: "rahul", accept: true },
    });
  });
});
