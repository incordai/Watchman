// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ConnectorAssistantPermissions,
  LINKEDIN_REPLY_LOCK_REASON,
  PERMISSIONS_PATH,
  PROMOTE_PATH,
  defaultInagentTransport,
  type InagentHttpResponse,
  type InagentTransport,
} from "./ConnectorAssistantPermissions";

const EXPECTED_CONNECTORS = [
  { id: "whatsapp", label: "WhatsApp" },
  { id: "gmail", label: "Gmail" },
  { id: "email", label: "Email" },
  { id: "x", label: "X" },
  { id: "github", label: "GitHub" },
  { id: "linkedin", label: "LinkedIn" },
  { id: "telegram", label: "Telegram" },
  { id: "discord", label: "Discord" },
  { id: "calendar", label: "Calendar" },
] as const;

const SAMPLE_PAYLOAD = {
  ok: true,
  connectors: [
    { connector: "whatsapp", watch: true, draft: true, reply: false, undo_window_secs: 30, reply_locked_reason: null, per_contact_reply: [] },
    { connector: "gmail", watch: true, draft: false, reply: false, undo_window_secs: 30, reply_locked_reason: null, per_contact_reply: [] },
    { connector: "email", watch: false, draft: false, reply: false, undo_window_secs: 30, reply_locked_reason: null, per_contact_reply: [] },
    { connector: "x", watch: true, draft: true, reply: false, undo_window_secs: 30, reply_locked_reason: null, per_contact_reply: [] },
    { connector: "github", watch: true, draft: true, reply: true, undo_window_secs: 30, reply_locked_reason: null, per_contact_reply: [] },
    // Even if backend claims reply: true on LinkedIn, UI must enforce policy lock.
    {
      connector: "linkedin",
      watch: true,
      draft: true,
      reply: true,
      undo_window_secs: 30,
      reply_locked_reason: LINKEDIN_REPLY_LOCK_REASON,
      per_contact_reply: [],
    },
    { connector: "telegram", watch: false, draft: false, reply: false, undo_window_secs: 30, reply_locked_reason: null, per_contact_reply: [] },
    { connector: "discord", watch: true, draft: true, reply: false, undo_window_secs: 30, reply_locked_reason: null, per_contact_reply: [] },
    { connector: "calendar", watch: true, draft: true, reply: false, undo_window_secs: 30, reply_locked_reason: null, per_contact_reply: [] },
  ],
  earned_autonomy: [
    {
      id: "rec-whatsapp-mom",
      connector: "whatsapp",
      contact_key: "mom",
      contact_name: "Mom",
      consecutive_clean_approvals: 5,
      suggested_level: "reply",
    },
    {
      id: "rec-gmail-alex",
      connector: "gmail",
      contact_key: "alex@example.com",
      contact_name: "Alex",
      consecutive_clean_approvals: 6,
      suggested_level: "reply",
    },
  ],
};

function okJson(data: unknown): InagentHttpResponse {
  return { status: 200, ok: true, body: JSON.stringify(data) };
}

describe("ConnectorAssistantPermissions", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function renderWith(transport: InagentTransport) {
    await act(async () => {
      root.render(createElement(ConnectorAssistantPermissions, { transport }));
    });
    await act(async () => {
      await Promise.resolve();
    });
  }

  function switchFor(connector: string, field: "watch" | "draft" | "reply"): HTMLButtonElement {
    const btn = container.querySelector<HTMLButtonElement>(
      `button[role="switch"][data-connector="${connector}"][data-permission="${field}"]`,
    );
    if (!btn) {
      throw new Error(`missing switch for ${connector}:${field}`);
    }
    return btn;
  }

  it("renders all 8 connectors with real brand icons and Watch/Draft/Reply switches", async () => {
    const calls: Array<{ method: string; path: string; body?: string }> = [];
    const transport: InagentTransport = async (req) => {
      calls.push(req);
      return okJson(SAMPLE_PAYLOAD);
    };

    await renderWith(transport);

    expect(calls).toEqual([{ method: "GET", path: PERMISSIONS_PATH }]);

    for (const entry of EXPECTED_CONNECTORS) {
      const row = container.querySelector<HTMLElement>(`[data-connector-row="${entry.id}"]`);
      expect(row, `row for ${entry.id}`).not.toBeNull();
      expect(row?.textContent).toContain(entry.label);

      const icon = row?.querySelector(`svg[data-connector-icon="${entry.id}"]`);
      expect(icon, `brand icon SVG for ${entry.id}`).not.toBeNull();

      expect(switchFor(entry.id, "watch")).toBeDefined();
      expect(switchFor(entry.id, "draft")).toBeDefined();
      expect(switchFor(entry.id, "reply")).toBeDefined();
    }

    expect(switchFor("whatsapp", "watch").getAttribute("aria-checked")).toBe("true");
    expect(switchFor("whatsapp", "draft").getAttribute("aria-checked")).toBe("true");
    expect(switchFor("whatsapp", "reply").getAttribute("aria-checked")).toBe("false");
    expect(switchFor("github", "reply").getAttribute("aria-checked")).toBe("true");
  });

  it("persists Watch, Draft, and Reply toggles via PUT and rolls back with error on failure", async () => {
    const putBodies: Array<Record<string, unknown>> = [];
    let failNextPut = false;

    const transport: InagentTransport = async (req) => {
      if (req.method === "GET") return okJson(SAMPLE_PAYLOAD);
      if (req.method === "PUT") {
        if (failNextPut) {
          return {
            status: 500,
            ok: false,
            body: JSON.stringify({
              error: "Storage unavailable",
              guide: "Start Inmem and retry.",
            }),
          };
        }
        putBodies.push(JSON.parse(req.body ?? "{}") as Record<string, unknown>);
        return okJson({ ok: true });
      }
      return okJson({ ok: true });
    };

    await renderWith(transport);

    // Toggle Gmail Draft ON
    await act(async () => {
      switchFor("gmail", "draft").click();
    });
    expect(switchFor("gmail", "draft").getAttribute("aria-checked")).toBe("true");
    expect(putBodies).toHaveLength(1);
    expect(putBodies[0]).toMatchObject({
      connector: "gmail",
      watch: true,
      draft: true,
      reply: false,
    });

    // Toggle Telegram Watch ON
    await act(async () => {
      switchFor("telegram", "watch").click();
    });
    expect(switchFor("telegram", "watch").getAttribute("aria-checked")).toBe("true");
    expect(putBodies[1]).toMatchObject({
      connector: "telegram",
      watch: true,
      draft: false,
      reply: false,
    });

    // Toggle WhatsApp Reply ON, then fail server save -> must roll back to false and show error
    failNextPut = true;
    await act(async () => {
      switchFor("whatsapp", "reply").click();
    });
    expect(switchFor("whatsapp", "reply").getAttribute("aria-checked")).toBe("false");
    const alert = container.querySelector('[data-permissions-error]');
    expect(alert?.textContent).toContain("Storage unavailable");
    expect(alert?.textContent).toContain("Start Inmem and retry.");
  });

  it("keeps LinkedIn Reply locked with policy tooltip and never sends PUT for it", async () => {
    const putCalls: string[] = [];
    const transport: InagentTransport = async (req) => {
      if (req.method === "GET") return okJson(SAMPLE_PAYLOAD);
      putCalls.push(`${req.method} ${req.path}`);
      return okJson({ ok: true });
    };

    await renderWith(transport);

    const linkedinReply = switchFor("linkedin", "reply");
    expect(linkedinReply.disabled).toBe(true);
    expect(linkedinReply.getAttribute("aria-checked")).toBe("false");
    expect(linkedinReply.title).toContain("LinkedIn prohibits automated replies");
    expect(linkedinReply.title).toBe(LINKEDIN_REPLY_LOCK_REASON);

    await act(async () => {
      linkedinReply.click();
    });
    expect(linkedinReply.getAttribute("aria-checked")).toBe("false");
    expect(putCalls).toHaveLength(0);

    // Watch and Draft on LinkedIn remain toggleable
    expect(switchFor("linkedin", "watch").disabled).toBe(false);
    expect(switchFor("linkedin", "draft").disabled).toBe(false);
  });

  it("displays Earned Autonomy recommendations and handles Promote and Keep Draft actions", async () => {
    const promoteRequests: Array<Record<string, unknown>> = [];
    const transport: InagentTransport = async (req) => {
      if (req.method === "GET") return okJson(SAMPLE_PAYLOAD);
      if (req.method === "POST" && req.path === PROMOTE_PATH) {
        promoteRequests.push(JSON.parse(req.body ?? "{}") as Record<string, unknown>);
        return okJson({ ok: true });
      }
      return okJson({ ok: true });
    };

    await renderWith(transport);

    const section = container.querySelector("[data-earned-autonomy]");
    expect(section).not.toBeNull();
    expect(section?.textContent).toContain(
      "5/5 WhatsApp drafts to Mom approved unchanged — Promote to Auto-Reply?",
    );

    // Click Promote on Mom recommendation
    const momCard = container.querySelector<HTMLElement>(
      '[data-earned-autonomy-item="rec-whatsapp-mom"]',
    )!;
    const promoteBtn = [...momCard.querySelectorAll("button")].find(
      (b) => b.textContent === "Promote",
    )!;
    await act(async () => {
      promoteBtn.click();
    });

    expect(promoteRequests[0]).toEqual({
      connector: "whatsapp",
      contact_key: "mom",
      accept: true,
    });
    expect(container.querySelector('[data-earned-autonomy-item="rec-whatsapp-mom"]')).toBeNull();
    expect(container.querySelector('[data-per-contact-reply="whatsapp"]')?.textContent).toContain("mom");
    expect(container.querySelector("[data-permissions-notice]")?.textContent).toContain(
      "Promoted WhatsApp (Mom) to Auto-Reply",
    );

    // Click Keep Draft on Alex recommendation
    const alexCard = container.querySelector<HTMLElement>(
      '[data-earned-autonomy-item="rec-gmail-alex"]',
    )!;
    const keepDraftBtn = [...alexCard.querySelectorAll("button")].find(
      (b) => b.textContent === "Keep Draft",
    )!;
    await act(async () => {
      keepDraftBtn.click();
    });

    expect(promoteRequests[1]).toEqual({
      connector: "gmail",
      contact_key: "alex@example.com",
      accept: false,
    });
    expect(container.querySelector("[data-earned-autonomy]")).toBeNull();
    expect(container.querySelector('[data-per-contact-reply="gmail"]')).toBeNull();
  });

  it("falls back to local fetch when Tauri invoke is unavailable", async () => {
    const fetchMock = vi.fn(async () => ({
      status: 200,
      ok: true,
      text: async () => JSON.stringify({ connectors: [] }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const res = await defaultInagentTransport({ method: "GET", path: PERMISSIONS_PATH });
    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith(
      `http://127.0.0.1:9186${PERMISSIONS_PATH}`,
      expect.objectContaining({ method: "GET" }),
    );
  });
});
