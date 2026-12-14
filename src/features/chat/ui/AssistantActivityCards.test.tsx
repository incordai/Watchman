// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => null),
}));

const { AssistantActivityCards, formatCardTimestamp, parseStructuredCard } = await import("./AssistantActivityCards");

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const NOW_UNIX = 1_796_150_000;

interface MockCall {
  method: string;
  path: string;
  body?: unknown;
}

let host: HTMLDivElement;
let root: Root;

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("AssistantActivityCards", () => {
  it("renders brand icons, receipt countdown + Undo, draft Edit + Approve/Reject, watch/trend/calendar Ask-to-draft + Dismiss, and Earned Autonomy promotion", async () => {
    const calls: MockCall[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = (init?.method ?? "GET").toUpperCase();
        const body = typeof init?.body === "string" && init.body ? JSON.parse(init.body) : undefined;
        calls.push({ method, path: `${url.pathname}${url.search}`, body });

        if (url.pathname === "/v1/personal/feed") {
          return json({
            date: "2026-12-01",
            cards: [
              {
                id: "rcpt-1",
                kind: "receipt",
                connector: "whatsapp",
                status: "scheduled_undo",
                title: "Replied on WhatsApp to Rahul",
                body: "On my way, 10 mins out!",
                action_id: "act-wa-1",
                undo_until_unix: NOW_UNIX + 45,
                timestamp: "2026-12-01T15:10:00Z",
              },
              {
                id: "draft-1",
                card_id: 77,
                kind: "draft",
                connector: "gmail",
                status: "pending_approval",
                title: "Reply to Priya — Q4 Roadmap",
                body: "Hi Priya, Thursday at 2 PM works great.",
                payload_sha256: "sha256-priya-77",
              },
              {
                id: "draft-2",
                card_id: 78,
                kind: "draft",
                connector: "x",
                status: "pending_approval",
                title: "Reply on X to @dev",
                body: "Totally agree on Rust compile times.",
                payload_sha256: "sha256-x-78",
              },
              {
                id: "trend-1",
                kind: "trend",
                connector: "github",
                status: "open",
                title: "Rust async traits RFC landed",
                body: "Matches your Rust Systems DNA interest.",
              },
              {
                id: "cal-1",
                kind: "calendar",
                connector: "google_calendar",
                status: "open",
                title: "Design sync at 4:00 PM",
                body: "Open 30m slot with Carlos.",
              },
            ],
            earned_autonomy: [
              {
                id: "ea-rahul",
                connector: "whatsapp",
                contact_key: "rahul",
                contact_name: "Rahul",
                clean_approvals: 5,
                required_approvals: 5,
              },
            ],
          });
        }
        if (url.pathname === "/v1/personal/actions/act-wa-1/undo") {
          return json({ action_id: "act-wa-1", undone: true, status: "undone" });
        }
        if (url.pathname === "/v1/personal/approvals/77/decide") {
          return json({ card_id: 77, decision: "approve", status: "sent" });
        }
        if (url.pathname === "/v1/personal/approvals/78/decide") {
          return json({ card_id: 78, decision: "reject", status: "rejected" });
        }
        if (url.pathname === "/v1/personal/connectors/permissions/promote") {
          return json({
            connector: "whatsapp",
            contact_key: "rahul",
            accepted: true,
            new_policy: "auto_reply_with_undo",
          });
        }
        return json({ error: "not found" }, 404);
      }),
    );

    const onAskToDraft = vi.fn();
    act(() =>
      root.render(
        createElement(AssistantActivityCards, {
          date: "2026-12-01",
          onAskToDraft,
          nowUnix: () => NOW_UNIX,
        }),
      ),
    );
    await settle();

    // Cards render directly inline in the same Chat window (no separate collapsed toggle).
    expect(host.querySelector('[data-activity-cards-toggle]')).toBeNull();

    // Real brand icons rendered for WhatsApp, Gmail, X, GitHub, Google Calendar
    expect(host.querySelector('[data-connector-icon="whatsapp"]')).not.toBeNull();
    expect(host.querySelector('[data-connector-icon="gmail"]')).not.toBeNull();
    expect(host.querySelector('[data-connector-icon="x"]')).not.toBeNull();
    expect(host.querySelector('[data-connector-icon="github"]')).not.toBeNull();
    expect(host.querySelector('[data-connector-icon="google_calendar"]')).not.toBeNull();

    // Every card exposes a Sound icon to play its pre-recorded voice summary with 0 LLM tokens.
    expect(host.querySelector('[data-card-play-audio="rcpt-1"]')).not.toBeNull();
    expect(host.querySelector('[data-card-play-audio="draft-1"]')).not.toBeNull();
    expect(host.querySelector('[data-card-play-audio="trend-1"]')).not.toBeNull();
    expect(host.querySelector('[data-card-play-audio="cal-1"]')).not.toBeNull();

    // Receipt card shows countdown + Undo, and clicking Undo updates status to undone
    const undoBtn = host.querySelector<HTMLButtonElement>('[data-card-undo="rcpt-1"]')!;
    expect(undoBtn.textContent).toContain("Undo (45s)");
    act(() => undoBtn.click());
    await settle();
    expect(calls.some((c) => c.path === "/v1/personal/actions/act-wa-1/undo")).toBe(true);
    expect(host.querySelector('[data-activity-card="rcpt-1"]')?.getAttribute("data-activity-status")).toBe("undone");
    expect(host.querySelector('[data-card-undo="rcpt-1"]')).toBeNull();

    // Draft 1: inline Edit toggle -> modify text -> Approve & Send
    act(() => host.querySelector<HTMLButtonElement>('[data-card-edit-toggle="draft-1"]')!.click());
    const editBox = host.querySelector<HTMLTextAreaElement>('[data-card-edit-input="draft-1"]')!;
    expect(editBox.value).toBe("Hi Priya, Thursday at 2 PM works great.");
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        editBox,
        "Hi Priya, Thursday at 3 PM works great!",
      );
      editBox.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => host.querySelector<HTMLButtonElement>('[data-card-approve="draft-1"]')!.click());
    await settle();
    expect(calls).toContainEqual({
      method: "POST",
      path: "/v1/personal/approvals/77/decide",
      body: {
        decision: "approve",
        payload_sha256: "sha256-priya-77",
        edited_body: "Hi Priya, Thursday at 3 PM works great!",
      },
    });
    expect(host.querySelector('[data-activity-card="draft-1"]')?.getAttribute("data-activity-status")).toBe("sent");

    // Draft 2: Reject
    act(() => host.querySelector<HTMLButtonElement>('[data-card-reject="draft-2"]')!.click());
    await settle();
    expect(calls).toContainEqual({
      method: "POST",
      path: "/v1/personal/approvals/78/decide",
      body: {
        decision: "reject",
        payload_sha256: "sha256-x-78",
      },
    });
    expect(host.querySelector('[data-activity-card="draft-2"]')?.getAttribute("data-activity-status")).toBe("rejected");

    // Trend/Radar cards do NOT render redundant "Ask assistant to draft" (single-turn summary);
    // actionable calendar/inbox cards still offer draft CTA, and Dismiss still removes trend cards.
    expect(host.querySelector('[data-card-ask-draft="trend-1"]')).toBeNull();
    act(() => host.querySelector<HTMLButtonElement>('[data-card-ask-draft="cal-1"]')!.click());
    expect(onAskToDraft).toHaveBeenCalledWith(expect.stringContaining("Design sync at 4:00 PM"));
    act(() => host.querySelector<HTMLButtonElement>('[data-card-dismiss="trend-1"]')!.click());
    expect(host.querySelector('[data-activity-card="trend-1"]')).toBeNull();

    // Earned Autonomy Banner: Promote to Auto-Reply
    expect(host.querySelector('[data-earned-autonomy="ea-rahul"]')?.textContent).toContain("5/5 clean approvals");
    act(() => host.querySelector<HTMLButtonElement>('[data-autonomy-promote="ea-rahul"]')!.click());
    await settle();
    expect(calls).toContainEqual({
      method: "POST",
      path: "/v1/personal/connectors/permissions/promote",
      body: { connector: "whatsapp", contact_key: "rahul", accept: true },
    });
    expect(host.querySelector('[data-earned-autonomy="ea-rahul"]')).toBeNull();
  });

  it("renders TodayChannelStrip with 0 icon badges even when only a radar card exists and folds X trend cards into the unified X tab", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json({
          date: "2026-12-14",
          cards: [
            {
              id: "radar-only",
              kind: "trend",
              connector: "research",
              status: "open",
              title: "Markets & Global Radar",
              summary: "Global market snapshot",
              body: "",
              meta: {
                news: [
                  {
                    id: "tk-radar-1",
                    source: "TrendKia",
                    category: "Markets",
                    title: "Global stocks firm",
                    summary: "Major indices traded steady.",
                  },
                ],
              },
            },
            {
              id: "x-signal-1",
              kind: "trend",
              connector: "x",
              status: "open",
              title: "AI agents trending on X",
              summary: "Developers discussing local memory.",
              body: "Developers discussing local memory.",
            },
          ],
          earned_autonomy: [],
        }),
      ),
    );

    act(() => root.render(createElement(AssistantActivityCards, { date: "2026-12-14" })));
    await settle();

    // Compact icon strip renders with 0 badges for Email, WhatsApp, X, Calendar (not mixed into plain text)
    expect(host.querySelector('[data-today-channel-strip="true"]')).not.toBeNull();
    expect(host.querySelector('[data-today-channel="email"]')?.textContent).toContain("0");
    expect(host.querySelector('[data-today-channel="whatsapp"]')?.textContent).toContain("0");
    // Standalone X trend card is folded into the unified NewsBox under the "X" tab
    expect(host.querySelector('[data-activity-card="x-signal-1"]')).toBeNull();
    expect(host.querySelector('[data-activity-card="radar-only"]')?.textContent).toContain("X");
  });

  it("renders nothing when Inagent is offline or returns an empty daily feed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("connection refused");
      }),
    );

    act(() => root.render(createElement(AssistantActivityCards, { date: "2026-12-01" })));
    await settle();

    expect(host.querySelector("[data-assistant-activity-cards]")).toBeNull();
  });

  it("formats full date and time for email, WhatsApp, draft, and calendar cards without dropping the date", () => {
    const formatted = formatCardTimestamp({
      id: "mail-1",
      kind: "calendar",
      connector: "gmail",
      status: "pending_approval",
      title: "Meeting request",
      body: "Monday at 3pm",
      created_at_unix: 1_796_242_110, // 2026-12-02
    });
    expect(formatted).toContain("2026");
    expect(formatted).toMatch(/\d{1,2}:\d{2}/);
  });

  it("parses email From/Subject headers, calendar free slots, and image/media attachments cleanly", () => {
    const view = parseStructuredCard({
      id: "meeting-1",
      kind: "calendar",
      connector: "calendar",
      status: "pending_approval",
      title: "Meeting email from cryptobit chain: Meting Appointment",
      summary: "Cryptobit chain is requesting a meeting on Monday. — Calendar free slots: Today 15:30 - 16:00",
      body: "From: cryptobit chain <chaincryptobit@gmail.com>\nSubject: Meting Appointment\n\nHi Ravi, looking for a meeting Monday. https://example.com/agenda.png [Image]",
      created_at_unix: 1_796_396_400,
    });
    expect(view.partyLabel).toBe("From");
    expect(view.partyName).toBe("cryptobit chain");
    expect(view.partyAddress).toBe("chaincryptobit@gmail.com");
    expect(view.subject).toBe("Meting Appointment");
    expect(view.calendarSlots).toBe("Today 15:30 - 16:00");
    expect(view.cleanBody).not.toContain("From:");
    expect(view.cleanBody).not.toContain("Subject:");
    expect(view.imageUrls).toEqual(["https://example.com/agenda.png"]);
    expect(view.mediaBadges).toEqual([{ kind: "image", label: "Image attachment" }]);
  });

  it("deduplicates repeated tip/greeting text and duplicate morning briefing cards", async () => {
    const morningCard = {
      id: "morning-brief-2",
      kind: "watch" as const,
      connector: "briefing:morning",
      status: "open",
      title: "Good Morning · While you were sleeping (Love)",
      summary: "Tip of the day: Coffee turns caffeine into code; today let's ship the cleanest version yet.",
      body: "Good morning Ravi — Love here with what happened while you were sleeping:\n• Overnight inbox: 0 important email(s).\n✨ Tip of the day: Coffee turns caffeine into code; today let's ship the cleanest version yet.",
      timestamp: "2026-12-05T13:30:00Z",
      created_at_unix: 1_796_477_793,
    };

    const parsed = parseStructuredCard(morningCard);
    expect(parsed.subject).toBe("While you were sleeping (Love)");
    expect(parsed.summaryLine).toBeNull();
    expect(parsed.cleanBody).not.toContain("Tip of the day:");

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json({
          date: "2026-12-05",
          cards: [
            { ...morningCard, id: "morning-brief-1", created_at_unix: 1_796_477_100 },
            morningCard,
          ],
          earned_autonomy: [],
        }),
      ),
    );

    act(() => root.render(createElement(AssistantActivityCards, { date: "2026-12-05" })));
    await settle();

    expect(host.querySelectorAll('[data-activity-card^="morning-brief-"]')).toHaveLength(1);
    expect(host.querySelector('[data-activity-card="morning-brief-2"]')).not.toBeNull();
    const tipMatches = (host.textContent ?? "").match(/Coffee turns caffeine into code/g) ?? [];
    expect(tipMatches).toHaveLength(1);
  });
});
