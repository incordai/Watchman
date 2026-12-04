// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_ASSISTANT_SETTINGS,
  type AssistantSettings,
  type ChatAssistantMode,
  type WatchAlert,
} from "../model/assistantModes";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => null),
}));

const { AssistantModeBar, useAssistantComposerControls } = await import("./AssistantModeBar");

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

interface MockAssistantBackend {
  settings: AssistantSettings;
  alerts: WatchAlert[];
  watchRunStatus: number;
  watchRunAlerts: WatchAlert[];
  collectCardsCreated: number;
  calls: { method: string; path: string; body?: unknown }[];
}

function createBackend(): MockAssistantBackend {
  return {
    settings: { ...DEFAULT_ASSISTANT_SETTINGS, killed_channels: [], watchers_enabled: { ...DEFAULT_ASSISTANT_SETTINGS.watchers_enabled } },
    alerts: [
      {
        id: "alert-btc",
        ts: "2026-11-30T16:00:00Z",
        category: "markets",
        severity: "urgent",
        title: "BTC dropped 7.2% in 24h",
        body: "Bitcoin is trading near $88,400 (-7.2% 24h).",
        symbol: "BTC",
        dedup_key: "market:BTC:24h",
        notify_channels: ["desktop_toast"],
        source: "coingecko",
      },
      {
        id: "alert-rain",
        ts: "2026-11-30T16:05:00Z",
        category: "plans_weather",
        severity: "warning",
        title: "80% chance of rain around 4 PM",
        body: "Grab your umbrella before heading out in Santa Rosa.",
        symbol: null,
        dedup_key: "weather:rain",
        notify_channels: ["desktop_toast"],
        source: "open-meteo",
      },
    ],
    watchRunStatus: 200,
    watchRunAlerts: [
      {
        id: "alert-eth",
        ts: "2026-11-30T16:15:00Z",
        category: "markets",
        severity: "warning",
        title: "ETH moved +5.4% in 1h",
        body: "Ethereum jumped +5.4% in the last hour.",
        symbol: "ETH",
        dedup_key: "market:ETH:1h",
        notify_channels: ["desktop_toast"],
        source: "coingecko",
      },
    ],
    collectCardsCreated: 3,
    calls: [],
  };
}

function installFetch(backend: MockAssistantBackend) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" && init.body.trim() ? JSON.parse(init.body) : undefined;
      const parsed = new URL(url, "http://127.0.0.1:9180");
      backend.calls.push({ method, path: parsed.pathname, body });

      if (parsed.pathname === "/v1/memory/assistant/settings" && method === "GET") {
        return json({ settings: backend.settings });
      }
      if (parsed.pathname === "/v1/memory/assistant/settings" && method === "PUT") {
        backend.settings = { ...backend.settings, ...(body as AssistantSettings) };
        return json({ settings: backend.settings });
      }
      if (parsed.pathname === "/v1/memory/dna/watch/alerts" && method === "GET") {
        return json({
          scope_id: "personal",
          count: backend.alerts.length,
          status: {
            last_run_at: "2026-11-30T16:05:00Z",
            total_runs: 2,
            total_alerts_fired: backend.alerts.length,
            daily_date: "2026-11-30",
            daily_nudges_used: 1,
          },
          alerts: backend.alerts,
        });
      }
      if (parsed.pathname === "/v1/memory/dna/watch/run" && method === "POST") {
        if (backend.watchRunStatus !== 200) {
          return json(
            {
              error: "watcher route unavailable",
              guide: "Proactive watchers require an updated memory engine.",
              next_step: "Update Inmem and click Check Now again.",
            },
            backend.watchRunStatus,
          );
        }
        return json({
          scope_id: "personal",
          evaluated_holdings: 2,
          evaluated_weather: true,
          alerts_fired: backend.watchRunAlerts.length,
          alerts_suppressed: 0,
          alerts: backend.watchRunAlerts,
          suppressed: [],
          daily_nudges_used: 2,
          daily_nudge_cap: backend.settings.daily_nudge_cap,
          ran_at: "2026-11-30T16:15:00Z",
        });
      }
      if (parsed.pathname === "/v1/personal/collect/run" && method === "POST") {
        return json({
          ok: true,
          collected: 5,
          cards_created: backend.collectCardsCreated,
          ran_at: "2026-12-01T16:00:00Z",
        });
      }
      return json({ error: "not found" }, 404);
    }),
  );
}

function Harness({
  mode = "assistant",
  activeFocus,
  onSettingsChange,
  onSyncComplete,
}: {
  mode?: ChatAssistantMode;
  activeFocus?: string | null;
  onSettingsChange?: (settings: AssistantSettings) => void;
  onSyncComplete?: () => void;
}) {
  return createElement(AssistantModeBar, {
    mode,
    activeFocus,
    onSettingsChange,
    onSyncComplete,
  });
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

describe("AssistantModeBar", () => {
  it("renders Autonomous auto-routing status pill with active focus badge and NO manual mode selector buttons", async () => {
    const backend = createBackend();
    installFetch(backend);

    act(() => root.render(createElement(Harness, { mode: "guide", activeFocus: "learning" })));
    await settle();

    // No manual segmented mode buttons
    expect(host.querySelector('[role="radiogroup"]')).toBeNull();
    expect(host.querySelector('[data-assistant-mode="plain"]')).toBeNull();
    expect(host.querySelector('[data-assistant-mode="assistant"]')).toBeNull();
    expect(host.querySelector('[data-assistant-mode="guide"]')).toBeNull();
    expect(host.querySelector('[data-assistant-mode="friend"]')).toBeNull();

    // Autonomous status pill + active detected focus badge
    expect(host.querySelector("[data-assistant-autonomous-pill]")?.textContent).toContain("Autonomous · Auto-routing");
    expect(host.querySelector("[data-assistant-focus-badge]")?.textContent).toBe("Guide");
  });

  it("omits manual Sync Watch & DNA button and slides in Controls & Alerts from compact composer icons", async () => {
    const backend = createBackend();
    installFetch(backend);

    function DockHarness() {
      const dock = useAssistantComposerControls({ enabled: true });
      return createElement("div", null, dock.slideInPanel, dock.toolbarIcons);
    }

    act(() => root.render(createElement(DockHarness)));
    await settle();

    // No manual Sync Watch & DNA button anywhere
    expect(host.querySelector("[data-assistant-sync-button]")).toBeNull();
    // Both compact icons exist in the input toolbar slot
    expect(host.querySelector("[data-assistant-composer-icons]")).not.toBeNull();
    expect(host.querySelector("[data-assistant-slide-panel]")).toBeNull();

    // Click Controls icon -> slides open Controls panel
    act(() => host.querySelector<HTMLButtonElement>("[data-assistant-settings-toggle]")!.click());
    expect(host.querySelector('[data-assistant-slide-panel="controls"]')).not.toBeNull();
    expect(host.querySelector("[data-assistant-settings-drawer]")).not.toBeNull();

    // Click Alerts icon -> switches smoothly to Alerts panel
    act(() => host.querySelector<HTMLButtonElement>("[data-assistant-alerts-toggle]")!.click());
    expect(host.querySelector('[data-assistant-slide-panel="alerts"]')).not.toBeNull();
    expect(host.querySelector("[data-assistant-alerts]")).not.toBeNull();

    // Click Alerts icon again -> closes slide-in panel
    act(() => host.querySelector<HTMLButtonElement>("[data-assistant-alerts-toggle]")!.click());
    expect(host.querySelector("[data-assistant-slide-panel]")).toBeNull();
  });

  it("toggles global kill switch and per-channel whatsapp kill switch via PUT /v1/memory/assistant/settings", async () => {
    const backend = createBackend();
    installFetch(backend);
    const latestSettings = vi.fn();

    act(() => root.render(createElement(Harness, { onSettingsChange: latestSettings })));
    await settle();

    expect(host.querySelector("[data-assistant-kill-badge]")).toBeNull();

    // Open inline controls drawer
    act(() => host.querySelector<HTMLButtonElement>("[data-assistant-settings-toggle]")!.click());
    expect(host.querySelector("[data-assistant-settings-drawer]")).not.toBeNull();

    // Toggle global kill switch ON
    act(() => host.querySelector<HTMLButtonElement>("[data-assistant-kill-all]")!.click());
    await settle();

    const killPut = backend.calls.find(
      (c) => c.method === "PUT" && c.path === "/v1/memory/assistant/settings",
    );
    expect(killPut).toBeDefined();
    expect((killPut?.body as AssistantSettings).kill_all).toBe(true);
    expect(host.querySelector("[data-assistant-kill-all]")?.getAttribute("aria-checked")).toBe("true");
    expect(host.querySelector("[data-assistant-kill-badge]")?.textContent).toContain("Actions paused");

    // Toggle whatsapp per-channel kill switch ON
    act(() => host.querySelector<HTMLButtonElement>('[data-assistant-channel-kill="whatsapp"]')!.click());
    await settle();

    const channelPuts = backend.calls.filter(
      (c) => c.method === "PUT" && c.path === "/v1/memory/assistant/settings",
    );
    const lastPutBody = channelPuts[channelPuts.length - 1]?.body as AssistantSettings;
    expect(lastPutBody.killed_channels).toContain("whatsapp");
    expect(host.querySelector('[data-assistant-channel-kill="whatsapp"]')?.getAttribute("aria-pressed")).toBe("true");

    // Toggle markets watcher off
    act(() => host.querySelector<HTMLButtonElement>('[data-assistant-watcher="markets"]')!.click());
    await settle();
    const afterWatcher = backend.calls.filter(
      (c) => c.method === "PUT" && c.path === "/v1/memory/assistant/settings",
    );
    expect((afterWatcher[afterWatcher.length - 1]?.body as AssistantSettings).watchers_enabled.markets).toBe(false);
    expect(latestSettings).toHaveBeenCalled();
  });

  it("renders proactive alerts, dismisses an alert, and triggers Check Now with live_fetch: true", async () => {
    const backend = createBackend();
    installFetch(backend);

    act(() => root.render(createElement(Harness)));
    await settle();

    const strip = host.querySelector("[data-assistant-alerts]");
    expect(strip).not.toBeNull();
    expect(strip?.textContent).toContain("BTC dropped 7.2% in 24h");
    expect(strip?.textContent).toContain("80% chance of rain around 4 PM");

    // Dismiss BTC alert; rain alert remains
    act(() => host.querySelector<HTMLButtonElement>('[data-assistant-alert-dismiss="alert-btc"]')!.click());
    expect(host.querySelector('[data-assistant-alert="alert-btc"]')).toBeNull();
    expect(host.querySelector('[data-assistant-alert="alert-rain"]')).not.toBeNull();

    // Click Check Now -> POST /v1/memory/dna/watch/run { live_fetch: true }
    act(() => host.querySelector<HTMLButtonElement>("[data-assistant-check-now]")!.click());
    await settle();

    const runCall = backend.calls.find(
      (c) => c.method === "POST" && c.path === "/v1/memory/dna/watch/run",
    );
    expect(runCall).toBeDefined();
    expect(runCall?.body).toEqual({ live_fetch: true });
    expect(host.querySelector('[data-assistant-alert="alert-eth"]')?.textContent).toContain("ETH moved +5.4% in 1h");
  });

  it("shows a clear guided message if Check Now returns 404 without crashing", async () => {
    const backend = createBackend();
    backend.watchRunStatus = 404;
    installFetch(backend);

    act(() => root.render(createElement(Harness)));
    await settle();

    act(() => host.querySelector<HTMLButtonElement>("[data-assistant-check-now]")!.click());
    await settle();

    const err = host.querySelector("[data-assistant-alerts-error]");
    expect(err).not.toBeNull();
    expect(err?.textContent).toContain("watcher route unavailable");
    expect(err?.textContent).toContain("Update Inmem and click Check Now again.");
  });
});
