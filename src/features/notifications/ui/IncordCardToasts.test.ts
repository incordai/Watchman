// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const engine = vi.hoisted(() => ({ pending: [] as unknown[], proxy: {} as unknown }));
const announced = vi.hoisted(() => [] as string[]);

vi.mock("../../memory/model/memoryEngine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../memory/model/memoryEngine")>();
  return {
    ...actual,
    engineJson: vi.fn(async (path: string) => {
      if (path === "/v1/owner/pending") return engine.pending;
      if (path === "/v1/owner/proxy") return engine.proxy;
      throw new Error(`unexpected ${path}`);
    }),
  };
});
vi.mock("../model/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../model/notifications")>();
  return { ...actual, announceIncord: vi.fn(async (id: string) => void announced.push(id)) };
});
vi.mock("../../voice/model/readAloud", () => ({ readCardAloud: vi.fn(async () => undefined) }));

import { IncordCardToasts } from "./IncordCardToasts";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // No EventSource: the toasts read once and on the backstop timer.
  vi.stubGlobal("EventSource", undefined);
  // A machine where no Proxy or Auditor was ever created in Watchman.
  localStorage.clear();
  announced.length = 0;
  engine.proxy = { mode: "recommend", briefs: [{ project: "Chat", paused: false }] };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const card = (token: string, project: string, title: string) => ({
  token,
  title,
  detail: `project: ${project}\ncommand: git push`,
  severity: 3,
  source: "guard",
  project,
  created_at: Math.floor(Date.now() / 1000),
});

async function mount() {
  await act(async () => root.render(createElement(IncordCardToasts)));
  // Let both reads settle and the announcement effect run.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

describe("decision cards over the app", () => {
  it("shows a terminal agent's card with no Proxy or Auditor set up here, as the owner's call", async () => {
    engine.pending = [card("t-other", "D:/Projects/ball-game", "Guard blocked: push")];
    await mount();
    expect(document.body.textContent).toContain("Guard blocked: push");
    expect(document.body.textContent).toContain("Your call");
    expect(announced).toEqual(["card:t-other"]);
  });

  it("says the proxy is on a card in a project it watches, lists it after the owner's, and does not announce it", async () => {
    engine.pending = [
      card("t-chat", "D:/Projects/Chat", "Watched card"),
      card("t-other", "D:/Projects/ball-game", "Owner card"),
    ];
    await mount();
    const titles = [...document.body.querySelectorAll("h3")].map((h) => h.textContent);
    expect(titles).toEqual(["Owner card", "Watched card"]);
    expect(document.body.textContent).toContain("Proxy is on it");
    expect(announced).toEqual(["card:t-other"]);
  });
});
