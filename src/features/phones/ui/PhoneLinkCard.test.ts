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
import { PhoneLinkCard } from "./PhoneLinkCard";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn() }));

type Phone = { device_id: string; name: string; created_at: number; last_seen: number | null };

let container: HTMLDivElement;
let root: Root;
/** The relay's phones, as the engine lists them. */
let relay: Phone[];
/** What Watchman lets each in with (`link_devices.rs`). */
let allowed: { id: string; name: string; access: string; addedAt: number }[];
/** The engine's link status (`phone_link_engine_status`). */
let engineStatus: Record<string, unknown>;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  relay = [];
  allowed = [];
  engineStatus = { connected: true, account: "u1", engine_id: "pc", relay: "api.cloud.example.test", last_error: null };
  vi.mocked(ask).mockReset();
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    const a = args as Record<string, string>;
    switch (command) {
      case "phone_link_engine_status":
        return engineStatus;
      case "phone_link_relay_devices":
        return { devices: relay };
      case "phone_link_pair_start":
        return { url: "https://pair.example.test/#v=1&a=u1&c=K7M2Q9XA&k=key&e=pc", account: "u1", code: "K7M2Q9XA", engine_id: "pc", engine_name: "Home PC", expires_at: Date.now() / 1000 + 600 };
      case "phone_link_remove":
        allowed = allowed.filter((d) => d.id !== a.id);
        relay = relay.filter((p) => p.device_id !== a.id);
        return null;
      case "phone_link_status":
        return { connected: true, lastError: null };
      case "phone_link_devices":
        return allowed;
      case "phone_link_allow": {
        allowed = [...allowed.filter((d) => d.id !== a.id), { id: a.id, name: a.name, access: a.access, addedAt: 1 }];
        return allowed.at(-1);
      }
      default:
        throw new Error(`unexpected command ${String(command)}`);
    }
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const settle = () => act(async () => {
  await vi.advanceTimersByTimeAsync(0);
});

const button = (label: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLButtonElement | undefined;

describe("Away from home", () => {
  it("pairs a phone, and lets it in with the access chosen before pairing", async () => {
    await act(async () => root.render(createElement(PhoneLinkCard)));
    await settle();
    expect(container.textContent).toContain("Linked through api.cloud.example.test");
    // Read only is chosen before the code is shown.
    act(() => button("Read only")!.click());
    await act(async () => button("Pair a phone")!.click());
    await settle();
    expect(container.textContent).not.toContain("https://pair.example.test/#v=1&a=u1&c=K7M2Q9XA");
    const revealPairing = container.querySelector<HTMLButtonElement>('[aria-label="Reveal pairing link"]');
    expect(revealPairing).not.toBeNull();
    act(() => revealPairing!.click());
    expect(container.textContent).toContain("https://pair.example.test/#v=1&a=u1&c=K7M2Q9XA");
    expect(container.querySelector('svg[aria-label="Pairing code for your phone"] path')?.getAttribute("d")).toBeTruthy();
    expect(container.textContent).toContain("Waiting for the phone");

    // The phone redeems the code: the relay lists it on the next poll.
    relay = [{ device_id: "dev_new", name: "Ravi's phone", created_at: 1, last_seen: null }];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    await settle();
    expect(invoke).toHaveBeenCalledWith("phone_link_allow", { id: "dev_new", name: "Ravi's phone", access: "read" });
    expect(container.textContent).toContain("Ravi's phone is paired.");
    expect(container.textContent).toContain("Read only");
    expect(container.textContent).not.toContain("Waiting for the phone");
  });

  it("does not let in a phone that was already paired before the code was shown", async () => {
    relay = [{ device_id: "dev_old", name: "Old phone", created_at: 1, last_seen: null }];
    await act(async () => root.render(createElement(PhoneLinkCard)));
    await settle();
    expect(container.textContent).toContain("Not let in on this computer");
    await act(async () => button("Pair a phone")!.click());
    await settle();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    expect(invoke).not.toHaveBeenCalledWith("phone_link_allow", expect.anything());
  });

  it("removes a phone here and at the relay after asking", async () => {
    relay = [{ device_id: "dev_1", name: "Phone", created_at: 1, last_seen: 1_700_000_000 }];
    allowed = [{ id: "dev_1", name: "Phone", access: "full", addedAt: 1 }];
    vi.mocked(ask).mockResolvedValue(true);
    await act(async () => root.render(createElement(PhoneLinkCard)));
    await settle();
    expect(container.textContent).toContain("Full access");
    await act(async () => button("Remove")!.click());
    await settle();
    expect(invoke).toHaveBeenCalledWith("phone_link_remove", { id: "dev_1" });
    expect(container.textContent).toContain("No phones paired yet.");
  });

  it("signs the phone link in with the Incord sign-in, through the engine's link route only", async () => {
    engineStatus = { linked: false, connected: false, account: "", engine_id: "pc", relay: "", last_error: null };
    const base = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "cloud_session_status") return { signedIn: true };
      if (command === "cloud_link_engine") {
        engineStatus = { linked: true, connected: true, account: "u1", engine_id: "pc", relay: "api.cloud.example.test", last_error: null };
        return { linked: true, account: "u1", email: "owner@example.test" };
      }
      return base(command, args);
    });
    await act(async () => root.render(createElement(PhoneLinkCard)));
    await settle();
    expect(button("Pair a phone")!.disabled).toBe(true);
    await act(async () => button("Sign in to Incord")!.click());
    await settle();
    expect(invoke).toHaveBeenCalledWith("cloud_link_engine", expect.objectContaining({ linkPath: "/v1/link/account" }));
    expect(invoke).not.toHaveBeenCalledWith("cloud_link_engine", expect.objectContaining({ linkPath: "/v1/memory/link-account" }));
    expect(container.textContent).toContain("Linked through api.cloud.example.test");
    expect(button("Pair a phone")!.disabled).toBe(false);
    expect(button("Sign out of away from home")).toBeTruthy();
  });

  it("drops Watchman's own connection error once its link to the engine has come back", async () => {
    let local = { connected: false, lastError: "the memory engine isn't answering" };
    const base = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (command, args) =>
      command === "phone_link_status" ? local : base(command, args),
    );
    await act(async () => root.render(createElement(PhoneLinkCard)));
    await settle();
    expect(container.textContent).toContain("Watchman: the memory engine isn't answering");
    local = { connected: true, lastError: null as unknown as string };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(container.textContent).not.toContain("isn't answering");
  });

  it("stops saying it is checking once the engine has answered that it has no link", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "phone_link_engine_status") throw "this memory engine has no phone link yet; update it";
      if (command === "phone_link_relay_devices") throw "this memory engine has no phone link yet; update it";
      if (command === "phone_link_status") return { connected: false, lastError: null };
      if (command === "phone_link_devices") return [];
      throw new Error(`unexpected command ${String(command)}`);
    });
    await act(async () => root.render(createElement(PhoneLinkCard)));
    await settle();
    expect(container.textContent).not.toContain("Checking the link");
    expect(container.textContent).toContain("Not linked.");
    expect(container.textContent).toContain("no phone link yet");
    expect(button("Pair a phone")!.disabled).toBe(true);
  });

  it("can't pair while this computer isn't linked, and says why", async () => {
    engineStatus = { connected: false, account: null, engine_id: null, relay: null, last_error: "Sign in to Incord to link this computer." };
    await act(async () => root.render(createElement(PhoneLinkCard)));
    await settle();
    expect(container.textContent).toContain("Sign in to Incord to link this computer.");
    expect(button("Pair a phone")!.disabled).toBe(true);
  });
});
