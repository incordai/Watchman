// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  listAutomations,
  newAutomationDraft,
  notifyAutomationsChanged,
  peekAutomations,
  type Automation,
} from "../model/automations";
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
  // The view reads the proxy and jobs settings from the engine on mount; this
  // test is about the automation list, so the engine answers "not here".
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 503 })),
  );
  notifyAutomationsChanged();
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

it("shows the cached automation list immediately and refreshes it without a loading screen", async () => {
  const automation: Automation = {
    ...newAutomationDraft("/work/project", "codex", "model"),
    id: "test-automation",
    name: "Daily review",
    nextRunAt: 0,
    createdAt: 1,
    updatedAt: 1,
  };
  invoke.mockResolvedValue([automation]);
  await listAutomations();
  let finish!: (automations: Automation[]) => void;
  const refresh = new Promise<Automation[]>((resolve) => {
    finish = resolve;
  });
  invoke.mockReturnValue(refresh);
  await act(async () =>
    root.render(
      createElement(AutomationsView, {
        cwd: "/work/project",
        recents: [],
        onClose: vi.fn(),
        onLaunch: vi.fn(),
        onOpenSession: vi.fn(),
      }),
    ),
  );
  expect(
    container.querySelector('[aria-label="Open Daily review"]'),
  ).not.toBeNull();
  expect(container.querySelector(".animate-spin")).toBeNull();

  await act(async () => finish([{ ...automation, name: "Updated review" }]));
  expect(
    container.querySelector('[aria-label="Open Updated review"]'),
  ).not.toBeNull();
  expect(
    container.querySelector('[aria-label="Open Daily review"]'),
  ).toBeNull();
});

it("invalidates the cached list when an automation changes", async () => {
  invoke.mockResolvedValue([]);
  await listAutomations();
  expect(peekAutomations()).toEqual([]);
  notifyAutomationsChanged();
  expect(peekAutomations()).toBeNull();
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
      createElement(AutomationsView, { cwd: "/w/shop", recents: [], onClose: vi.fn(), onLaunch: vi.fn(), onOpenSession: vi.fn() }),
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

/*
 * ONE CARD PER PROJECT, BOTH SWITCHES SIDE BY SIDE (the owner, 2026-11-17: "every project, both, the user just turns
 * them on or off"). The engine holds what it saves, so a reload after a switch shows what it now says.
 */
it("shows one card per project with its auditor and proxy switches, each flipped on its own", async () => {
  invoke.mockResolvedValue([]);
  const saves: string[] = [];
  let auditSettings: Record<string, unknown> = {
    enabled: true,
    folders: ["/w/shop", "/w/blog"],
    paused_folders: ["/w/shop", "/w/blog"],
    agent: "",
    audit_model: "",
    cadence: "hourly",
  };
  let proxy: Record<string, unknown> = {
    briefs: [
      { project: "/w/shop", scope: "proj-shop", paused: true, decision: null },
      { project: "/w/blog", scope: "proj-blog", paused: true, decision: null },
    ],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url);
      const post = (init?.method ?? "GET") === "POST";
      const body = post ? (JSON.parse(String(init?.body)) as Record<string, unknown>) : {};
      if (path.includes("/v1/memory/settings/audit")) {
        if (post) {
          saves.push("audit");
          auditSettings = { ...auditSettings, ...body };
        }
        return Response.json(post ? { ok: true, settings: auditSettings } : { settings: auditSettings, resolved: { agent: "codex", model: "gpt-6-sol" } });
      }
      if (path.includes("/v1/owner/proxy")) {
        if (post) {
          saves.push("proxy");
          proxy = { ...proxy, ...body };
        }
        return Response.json(post ? { ok: true } : proxy);
      }
      return new Response("{}", { status: 503 });
    }),
  );
  await act(async () =>
    root.render(
      createElement(AutomationsView, { cwd: "/w/shop", recents: [], onClose: vi.fn(), onLaunch: vi.fn(), onOpenSession: vi.fn() }),
    ),
  );
  const settle = async () => {
    for (let i = 0; i < 8; i += 1) await act(async () => await Promise.resolve());
  };
  await settle();
  const cards = [...container.querySelectorAll<HTMLElement>("[data-builtin-project]")];
  // Fails if a project's auditor and proxy are on two cards, or a project is missing.
  expect(cards.map((c) => c.getAttribute("data-builtin-project"))).toEqual(["/w/shop", "/w/blog"]);
  const switchOf = (project: string, kind: string) =>
    container
      .querySelector(`[data-builtin-project="${project}"]`)
      ?.querySelector<HTMLButtonElement>(`[data-builtin-kind="${kind}"] [role="switch"]`);
  // Fails if a card does not carry both switches.
  for (const card of cards) expect(card.querySelectorAll('[role="switch"]').length).toBe(2);
  // Fails if the auditor's resolved model is not shown, or is repeated on every card instead of once.
  const modelName = resolveModel("codex", "gpt-6-sol").name;
  expect(container.textContent?.split(modelName).length).toBe(2);

  // Fails if flipping the auditor also saves or switches the proxy (or another project).
  await act(async () => switchOf("/w/shop", "auditor")!.click());
  await settle();
  expect(saves).toEqual(["audit"]);
  expect(switchOf("/w/shop", "auditor")?.getAttribute("aria-checked")).toBe("true");
  expect(switchOf("/w/shop", "proxy")?.getAttribute("aria-checked")).toBe("false");
  expect(switchOf("/w/blog", "auditor")?.getAttribute("aria-checked")).toBe("false");

  // Fails if flipping the proxy also saves or switches the auditor.
  await act(async () => switchOf("/w/shop", "proxy")!.click());
  await settle();
  expect(saves).toEqual(["audit", "proxy"]);
  expect(switchOf("/w/shop", "proxy")?.getAttribute("aria-checked")).toBe("true");
  expect(switchOf("/w/shop", "auditor")?.getAttribute("aria-checked")).toBe("true");
  expect(switchOf("/w/blog", "proxy")?.getAttribute("aria-checked")).toBe("false");
});
