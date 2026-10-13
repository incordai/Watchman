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

import { setDecisionFooterSlot } from "../model/decisionFooterSlot";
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

const card = (token: string, project: string, title: string, expiresIn = 43200) => ({
  token,
  title,
  detail: `project: ${project}\ncommand: git push`,
  severity: 3,
  source: "guard",
  project,
  created_at: Math.floor(Date.now() / 1000),
  expires_at: Math.floor(Date.now() / 1000) + expiresIn,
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

  it("puts the owner's call in front of a card the proxy is still on, counts the rest, and announces only the owner's", async () => {
    engine.pending = [
      card("t-chat", "D:/Projects/Chat", "Watched card"),
      card("t-other", "D:/Projects/ball-game", "Owner card"),
    ];
    await mount();
    const titles = [...document.body.querySelectorAll("h3")].map((h) => h.textContent);
    expect(titles).toEqual(["Owner card"]);
    expect(document.body.textContent).toContain("1 more waiting");
    expect(announced).toEqual(["card:t-other"]);
  });

  it("never shows a card past its deadline, and brings the next one forward when the front one runs out", async () => {
    engine.pending = [
      card("t-old", "D:/Projects/ball-game", "Already expired", -5),
      card("t-soon", "D:/Projects/ball-game", "About to expire", 2),
      { ...card("t-next", "D:/Projects/ball-game", "Next in line"), created_at: Math.floor(Date.now() / 1000) + 1 },
    ];
    await mount();
    expect(document.body.textContent).not.toContain("Already expired");
    expect(document.body.querySelector("h3")?.textContent).toBe("About to expire");
    expect(document.body.textContent).toContain("1 more waiting");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 2600)));
    expect(document.body.querySelector("h3")?.textContent).toBe("Next in line");
    expect(document.body.textContent).not.toContain("more waiting");
  });

  it("takes a card down when the agent stops waiting, long before the engine's expiry", async () => {
    engine.pending = [{ ...card("t-wait", "D:/Projects/ball-game", "Agent waiting"), wait_until: Math.floor(Date.now() / 1000) + 2 }];
    await mount();
    expect(document.body.textContent).toContain("agent waits 0:0");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 2600)));
    expect(document.body.textContent).not.toContain("Agent waiting");
  });

  it("minimizes into the footer's slot as one chip, and the chip brings the cards back", async () => {
    const slot = document.createElement("span");
    document.body.append(slot);
    setDecisionFooterSlot(slot);
    try {
      engine.pending = [
        card("t-chat", "D:/Projects/Chat", "Watched card"),
        card("t-other", "D:/Projects/ball-game", "Owner card"),
      ];
      await mount();
      const minimize = [...document.body.querySelectorAll("button")].find((b) => b.textContent === "Minimize");
      await act(async () => minimize!.click());
      expect(document.body.querySelector("h3")).toBeNull();
      expect(slot.textContent).toBe("2 decisions · 1 yours");
      await act(async () => slot.querySelector("button")!.click());
      expect(document.body.querySelector("h3")?.textContent).toBe("Owner card");
      expect(slot.textContent).toBe("");
    } finally {
      setDecisionFooterSlot(null);
    }
  });

  it("keeps the chip in the corner on a page with no footer", async () => {
    engine.pending = [card("t-other", "D:/Projects/ball-game", "Owner card")];
    await mount();
    const minimize = [...document.body.querySelectorAll("button")].find((b) => b.textContent === "Minimize");
    await act(async () => minimize!.click());
    expect(document.body.querySelector("h3")).toBeNull();
    expect(document.body.textContent).toContain("1 decision · 1 yours");
  });
});
