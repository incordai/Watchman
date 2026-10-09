// @vitest-environment happy-dom
import { invoke } from "@tauri-apps/api/core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PhoneApp } from "./PhoneApp";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "session_list_projects") return [];
    if (command === "notes_list") return [];
    throw new Error(`not carried by the web bridge: ${command}`);
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function footer(): HTMLButtonElement[] {
  return Array.from(container.querySelectorAll("nav button"));
}

function shown(): string {
  return Array.from(container.querySelectorAll("main > section"))
    .filter((section) => section.getAttribute("aria-hidden") === "false")
    .map((section) => section.querySelector("h1")?.textContent ?? "")
    .join(",");
}

describe("phone app", () => {
  it("shows one screen at a time, chosen from the footer menu", async () => {
    await act(async () => root.render(createElement(PhoneApp)));
    expect(footer().map((button) => button.textContent)).toEqual([
      "Sessions",
      "Terminal",
      "Notes",
      "More",
    ]);
    expect(shown()).toBe("Sessions");

    await act(async () => footer()[2].click());
    expect(shown()).toBe("Notes");
    expect(footer()[2].getAttribute("aria-current")).toBe("page");
    expect(footer()[0].getAttribute("aria-current")).toBeNull();
  });

  it("opens on the screen it was left on", async () => {
    await act(async () => root.render(createElement(PhoneApp)));
    await act(async () => footer()[3].click());
    act(() => root.unmount());

    root = createRoot(container);
    await act(async () => root.render(createElement(PhoneApp)));
    expect(shown()).toBe("More");
  });
});
