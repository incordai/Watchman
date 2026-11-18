// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { invoke } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CloudBoxCard, CREATING_POLL_MS, PAIRING_POLL_MS } from "./CloudBoxCard";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn() }));

/** The box's paired phones, as the gateway lists them. */
let boxPhones: { device_id: string; name: string; created_at: number; last_seen: number | null; access: string | null }[];

let container: HTMLDivElement;
let root: Root;
/** The gateway's cloud box, as `cloud_call` hands back its answers. */
let box: { state: string; detail: string; updated_at: number | null };
/** The status a create answers with (202, or a refusal such as 402). */
let createStatus: number;
let calls: string[];

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  box = { state: "none", detail: "", updated_at: null };
  createStatus = 202;
  calls = [];
  boxPhones = [];
  vi.mocked(ask).mockReset();
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command !== "cloud_call") throw new Error(`unexpected command ${String(command)}`);
    const a = args as { path: string; method: string | null; body: { access?: string } | null };
    calls.push(`${a.method ?? "GET"} ${a.path}`);
    if (a.path === "/v1/me/cloud-box/devices") return { status: 200, body: { devices: boxPhones } };
    const allow = /^\/v1\/me\/cloud-box\/devices\/([^/]+)\/allow$/.exec(a.path);
    if (allow && a.method === "POST") {
      boxPhones = boxPhones.map((p) => (p.device_id === allow[1] ? { ...p, access: a.body?.access ?? null } : p));
      return { status: 200, body: { device_id: allow[1], access: a.body?.access } };
    }
    const device = /^\/v1\/me\/cloud-box\/devices\/([^/]+)$/.exec(a.path);
    if (device && a.method === "DELETE") {
      boxPhones = boxPhones.filter((p) => p.device_id !== device[1]);
      return { status: 200, body: { device_id: device[1], forgotten: true } };
    }
    if (a.path === "/v1/me/cloud-box" && a.method === "POST") {
      if (createStatus !== 202) {
        return { status: createStatus, body: { error: { type: "payment_required", message: "no plan" } } };
      }
      box = { state: "creating", detail: "", updated_at: 1 };
      return { status: 202, body: { state: "creating" } };
    }
    if (a.path === "/v1/me/cloud-box") return { status: 200, body: box };
    if (a.path === "/v1/me/cloud-box/pair") {
      return {
        status: 200,
        body: {
          url: "https://pair.example.test/#v=1&a=u1&c=BOX12345&k=key&e=box",
          account: "u1",
          code: "BOX12345",
          engine_id: "box",
          engine_name: "Cloud box",
          expires_at: Date.now() / 1000 + 600,
        },
      };
    }
    throw new Error(`unexpected path ${a.path}`);
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const settle = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });

const button = (label: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLButtonElement | undefined;

describe("Cloud box", () => {
  it("creates the box, waits while it is set up, then pairs a phone with it", async () => {
    await act(async () => root.render(createElement(CloudBoxCard)));
    await settle();
    expect(container.textContent).toContain("You don't have a cloud box yet");

    await act(async () => button("Create my cloud box")!.click());
    await settle();
    expect(container.textContent).toContain("Setting up your cloud box");
    expect(button("Pair a phone with it")).toBeUndefined();

    // The host finishes; the card notices on its next look.
    box = { state: "ready", detail: "", updated_at: 2 };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CREATING_POLL_MS);
    });
    expect(container.textContent).toContain("Your cloud box is ready");

    await act(async () => button("Pair a phone with it")!.click());
    await settle();
    expect(container.querySelector('[aria-label="Pairing code for your cloud box"]')).not.toBeNull();
    expect(container.textContent).toContain("BOX12345");
    expect(calls).toEqual([
      "GET /v1/me/cloud-box",
      "POST /v1/me/cloud-box",
      "GET /v1/me/cloud-box",
      "GET /v1/me/cloud-box/devices",
      "POST /v1/me/cloud-box/pair",
    ]);
  });

  it("lets in the phone that scanned the box's code only when the owner says so, and removes it", async () => {
    box = { state: "ready", detail: "", updated_at: 2 };
    await act(async () => root.render(createElement(CloudBoxCard)));
    await settle();
    expect(container.textContent).toContain("No phones paired with your cloud box yet");
    await act(async () => button("Pair a phone with it")!.click());
    await settle();

    // The phone redeems the code; the card notices on its next look.
    boxPhones = [{ device_id: "dev_42", name: "iPhone", created_at: 1, last_seen: null, access: null }];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PAIRING_POLL_MS);
    });
    expect(container.textContent).toContain("Paired, not let in yet");
    // Nothing is let in by pairing alone.
    expect(calls.some((c) => c.includes("/allow"))).toBe(false);

    await act(async () => button("Let in, full")!.click());
    await settle();
    expect(calls).toContain("POST /v1/me/cloud-box/devices/dev_42/allow");
    expect(boxPhones[0].access).toBe("full");
    expect(container.textContent).toContain("Full access");

    vi.mocked(ask).mockResolvedValue(true);
    await act(async () => button("Remove")!.click());
    await settle();
    expect(calls).toContain("DELETE /v1/me/cloud-box/devices/dev_42");
    expect(container.textContent).toContain("No phones paired with your cloud box yet");
  });

  it("stops asking once the box is no longer being set up", async () => {
    box = { state: "creating", detail: "", updated_at: 1 };
    await act(async () => root.render(createElement(CloudBoxCard)));
    await settle();
    box = { state: "failed", detail: "the host is full", updated_at: 2 };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CREATING_POLL_MS);
    });
    expect(container.textContent).toContain("couldn't be set up: the host is full");
    const asked = calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CREATING_POLL_MS * 3);
    });
    expect(calls.length).toBe(asked);
    expect(button("Try again")).toBeDefined();
  });

  it("says a box needs a memory plan when the gateway refuses for one", async () => {
    createStatus = 402;
    await act(async () => root.render(createElement(CloudBoxCard)));
    await settle();
    await act(async () => button("Create my cloud box")!.click());
    await settle();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("A cloud box needs an Incord memory plan.");
  });
});
