// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatSessionTitle } from "../../features/sessions/model/session";
import { Sidebar } from "./Sidebar";

// The engine's session listing (`GET /v1/memory/sessions`): one record of a
// session Watchman did not open, and one of the running session below.
const engine = vi.hoisted(() => ({ paths: [] as string[] }));
vi.mock("../../features/memory/model/memoryEngine", async (actual) => ({
  ...(await actual<typeof import("../../features/memory/model/memoryEngine")>()),
  engineJson: vi.fn(async (path: string) => {
    engine.paths.push(path);
    // The session's memory record (`GET /v1/memory/session/packet`), for the mark.
    if (path.startsWith("/v1/memory/session/packet"))
      return {
        packet: "## Session record\nOPEN: give the relay its own pacer",
        session_id: "claude-run-7",
        project: "project-1",
        record: true,
        handoff: false,
      };
    return {
      project: "project-1",
      sessions: [
        { agent_session: "d49ed2f8-bc4", title: "", touched: 5, entries: [] },
        { agent_session: "claude-run-7", title: "Relay pacer starvation", touched: 6, entries: [] },
      ],
    };
  }),
}));
// Keep native services out of this rendering test.
vi.mock("../../features/source-control/hooks/useProjectDiffStats", () => ({
  useProjectDiffStats: vi.fn(() => null),
}));
vi.mock("../../features/source-control/hooks/useGitFileStatuses", () => ({
  useGitFileStatuses: () => ({ files: new Map(), dirs: new Map() }),
}));
vi.mock("./SidebarUpdate", () => ({ SidebarUpdateFooter: () => null }));
vi.mock("../../features/files/ui/FileTree", () => ({ FileTree: () => null }));

let container: HTMLDivElement;
let root: Root;
let props: ComponentProps<typeof Sidebar>;

const summary = (id: string, title: string) => ({
  id,
  cwd: "/workspace/project",
  harness: "claude" as const,
  model: "",
  runtimeMode: "supervised" as const,
  title: formatSessionTitle("claude", title),
  createdAt: 1,
  updatedAt: 2,
});

async function render() {
  await act(async () => {
    root.render(createElement(Sidebar, props));
  });
  // Let the engine read answer and its effect run.
  await act(async () => {
    await Promise.resolve();
  });
}

const cardOf = (id: string) => container.querySelector<HTMLElement>(`[data-session-card="${id}"]`)!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
    clear: () => stored.clear(),
  });
  engine.paths = [];
  props = {
    cwd: "/workspace/project",
    open: true,
    sessions: [summary("linked", "Linked work"), summary("plain", "Plain work")],
    // The running sessions: only "linked" has a memory link.
    linkedSessions: [
      { id: "linked", memoryLink: { sessions: ["claude-run-6", "wsession-linked", "claude-run-7"] } },
      { id: "plain" },
    ],
    onEngineSessions: vi.fn(),
    busySessionIds: new Set(),
    approvalSessionIds: new Set(),
    status: "idle",
    pending: false,
    tab: "sessions",
    filesSearchOpen: false,
    onSelectSession: vi.fn(),
    onOpenFile: vi.fn(),
    onTabChange: vi.fn(),
    onFilesSearchOpenChange: vi.fn(),
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a running session's link to memory (the owner, 2026-10-25)", () => {
  it("lists no separate memory sessions: an engine record Watchman did not open is not shown", async () => {
    await render();
    expect(engine.paths).toEqual(["/v1/memory/sessions?cwd=%2Fworkspace%2Fproject&limit=20"]);
    expect(container.querySelector('[aria-label="Sessions from memory"]')).toBeNull();
    expect(container.textContent).not.toContain("From memory");
    expect(container.textContent).not.toContain("Memory only");
    expect(container.textContent).not.toContain("d49ed2f8-bc4");
    expect(container.querySelectorAll("[data-session-card]")).toHaveLength(2);
  });

  it("marks the linked running session's row and names its engine session ids, newest first", async () => {
    await render();
    const badge = cardOf("linked").querySelector<HTMLElement>("[data-memory-link]");
    expect(badge?.getAttribute("aria-label")).toBe("Open this session's memory");
    expect(badge?.title).toBe("Linked to Incord memory · engine session claude-run-7, wsession-linked, claude-run-6");
    expect(cardOf("plain").querySelector("[data-memory-link]")).toBeNull();
  });

  it("opens the session's memory record from the mark: the engine's packet for its newest engine session", async () => {
    await render();
    engine.paths = [];
    const badge = cardOf("linked").querySelector<HTMLButtonElement>("[data-memory-link]")!;
    await act(async () => {
      badge.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(engine.paths.filter((path) => path.startsWith("/v1/memory/session/packet"))).toEqual([
      "/v1/memory/session/packet?session_id=claude-run-7&cwd=%2Fworkspace%2Fproject&budget_tokens=1500",
    ]);
    const record = document.body.querySelector<HTMLElement>("[data-session-memory]");
    expect(record?.textContent).toContain("OPEN: give the relay its own pacer");
    expect(record?.textContent).toContain("engine session claude-run-7");
    // The click opens the record; it does not select the row.
    expect(props.onSelectSession).not.toHaveBeenCalled();
  });

  it("hands the engine's records to App.tsx so a running session can wear the engine's title", async () => {
    await render();
    expect(props.onEngineSessions).toHaveBeenCalledWith([
      { id: "d49ed2f8-bc4", title: "" },
      { id: "claude-run-7", title: "Relay pacer starvation" },
    ]);
  });
});
