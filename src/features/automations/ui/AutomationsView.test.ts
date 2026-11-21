// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AutomationsView } from "./AutomationsView";
import { resolveModel } from "../../sessions/model/models";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: async () => false,
    onResized: async () => () => {},
  }),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  // The view reads the proxy, auditor and jobs settings from the engine on mount; a test that is not about
  // them has the engine answer "not here".
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 503 })),
  );
  invoke.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

/*
 * THE PAGE KEEPS ONLY THE ENGINE'S BUILT-INS (the owner, 2026-11-20): the user-made, prompt-based automations
 * (templates, "Start from scratch", schedules, inbox triggers, Run now, run history) are gone from it. With
 * the engine unreachable it still offers the three built-ins to set up, and nothing else.
 */
it("offers exactly the three built-ins and none of the prompt-based automation controls", async () => {
  invoke.mockResolvedValue(null);
  await act(async () =>
    root.render(createElement(AutomationsView, { cwd: "/work/project", recents: [], onClose: vi.fn() })),
  );
  for (let i = 0; i < 5; i += 1) await act(async () => await Promise.resolve());
  const text = container.textContent ?? "";
  // Fails if a built-in is missing from what the page offers.
  for (const name of ["Background jobs", "Proxy", "Auditor"]) expect(text).toContain(name);
  // Fails if a user-automation control is still on the page.
  for (const gone of ["Start from scratch", "Run now", "New automation", "Missed runs", "Pick an example"]) {
    expect(text).not.toContain(gone);
  }
  expect(container.querySelector('[aria-label="New automation"]')).toBeNull();
  // The three picker cards are the only ones.
  const cards = [...container.querySelectorAll("main button")].filter((b) => b.textContent?.match(/Set up per project|One setup for every project/));
  expect(cards).toHaveLength(3);
  // The invoke bridge is never asked for a removed automation command.
  const asked = invoke.mock.calls.map((call) => String(call[0]));
  expect(asked.filter((name) => name.startsWith("automation"))).toEqual([]);
});

/*
 * EVERY PROJECT THE ENGINE ADDED SHOWS, OFF, WITH ITS TWO SWITCHES (the owner, 2026-11-17). The engine answers as it
 * does for a project it added on its own: an audit folder that is paused (with the agent and model it resolved), and
 * a proxy brief that is paused with no decision of its own. Nothing about it is recorded on this machine.
 */
it("shows an engine-added project's auditor and proxy switches off, and each switch saves through the existing path", async () => {
  invoke.mockResolvedValue([]);
  const saves: { what: string; body: Record<string, unknown> }[] = [];
  const audit = {
    settings: { enabled: true, folders: ["/w/shop"], paused_folders: ["/w/shop"], agent: "", audit_model: "", cadence: "hourly" },
    resolved: { agent: "codex", model: "gpt-6-sol" },
  };
  const proxy = { briefs: [{ project: "/w/shop", scope: "proj-shop", paused: true, decision: null }] };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url);
      const post = (init?.method ?? "GET") === "POST";
      const body = post ? (JSON.parse(String(init?.body)) as Record<string, unknown>) : {};
      if (path.includes("/v1/memory/settings/audit")) {
        if (post) saves.push({ what: "audit", body });
        return Response.json(post ? { ok: true, settings: body } : audit);
      }
      if (path.includes("/v1/owner/proxy")) {
        if (post) saves.push({ what: "proxy", body });
        return Response.json(post ? { ok: true } : proxy);
      }
      return new Response("{}", { status: 503 });
    }),
  );
  await act(async () =>
    root.render(
      createElement(AutomationsView, { cwd: "/w/shop", recents: [], onClose: vi.fn() }),
    ),
  );
  for (let i = 0; i < 5; i += 1) await act(async () => await Promise.resolve());
  const switchFor = (kind: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find((s) =>
      (s.getAttribute("aria-label") ?? "").startsWith(`Turn on the ${kind} for`),
    );
  const auditor = switchFor("auditor");
  const proxySwitch = switchFor("proxy");
  // Fails if the engine-added project is missing, or shows switched on.
  expect(auditor?.getAttribute("aria-checked")).toBe("false");
  expect(proxySwitch?.getAttribute("aria-checked")).toBe("false");
  // Fails if the auditor's card does not show the engine's resolved model (by the name the card gives it).
  expect(container.textContent).toContain(resolveModel("codex", "gpt-6-sol").name);

  // Fails if a switch does not save through the existing per-project path (withFolderAudit, withProjectProxy).
  await act(async () => auditor!.click());
  for (let i = 0; i < 5; i += 1) await act(async () => await Promise.resolve());
  const auditSave = saves.find((s) => s.what === "audit");
  expect(auditSave?.body).toMatchObject({ enabled: true, paused_folders: [] });

  await act(async () => switchFor("proxy")!.click());
  for (let i = 0; i < 5; i += 1) await act(async () => await Promise.resolve());
  const proxySave = saves.find((s) => s.what === "proxy");
  const brief = (proxySave?.body.briefs as { paused: boolean; decision: { mode: string } }[] | undefined)?.[0];
  expect(brief).toMatchObject({ paused: false, decision: { mode: "recommend" } });
});
