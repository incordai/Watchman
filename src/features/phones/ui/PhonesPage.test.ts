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
import { PhonesPage } from "./PhonesPage";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn() }));
// Pairing over the relay has its own test (`PhoneLinkCard.test.ts`); here, the
// network cards only.
vi.mock("./PhoneLinkCard", () => ({ PhoneLinkCard: () => null }));

const TOKEN = `wmd_${"a".repeat(64)}`;

let container: HTMLDivElement;
let root: Root;
let enabled: boolean;
let devices: { id: string; name: string; createdAt: number; access: string }[];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  enabled = false;
  devices = [];
  vi.mocked(ask).mockReset();
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    const status = () => ({
      enabled,
      port: 6768,
      listening: enabled,
      error: null,
      urls: enabled ? ["http://192.168.1.20:6768/"] : [],
    });
    switch (command) {
      case "phone_access_status":
        return status();
      case "phone_access_set":
        enabled = (args as { enabled: boolean }).enabled;
        return status();
      case "phone_devices_list":
        return devices;
      case "phone_devices_add": {
        const { name, access } = args as { name: string; access: string };
        const device = { id: "d-1", name, createdAt: 1, access };
        devices = [device];
        return { device, token: TOKEN };
      }
      case "phone_devices_revoke":
        devices = devices.filter((d) => d.id !== (args as { id: string }).id);
        return true;
      // The Cloud box card asks the gateway; this account has no box.
      case "cloud_call":
        return { status: 200, body: { state: "none", detail: "", updated_at: null } };
      default:
        throw new Error(`unexpected command ${command}`);
    }
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function button(text: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll("button")).find(
    (item) => item.getAttribute("aria-label") === text || item.textContent?.trim() === text,
  );
  if (!found) throw new Error(`no button "${text}"`);
  return found;
}

function type(selector: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(selector)!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function openLocalTab() {
  await act(async () => {
    button("Local network & devices").click();
  });
  await settle();
}

describe("Phones & devices", () => {
  it("turns phone access on and shows where a phone opens Watchman", async () => {
    act(() => root.render(createElement(PhonesPage)));
    await settle();
    await openLocalTab();
    const toggle = button("Let phones on this network connect");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(container.textContent).not.toContain("http://");

    act(() => toggle.click());
    await settle();
    expect(invoke).toHaveBeenCalledWith("phone_access_set", { enabled: true, port: 6768 });
    expect(button("Let phones on this network connect").getAttribute("aria-checked")).toBe("true");
    expect(container.textContent).toContain("http://192.168.1.20:6768/");
    expect(container.textContent).toContain("not encrypted");
  });

  it("refuses a port out of range before asking for it", async () => {
    act(() => root.render(createElement(PhonesPage)));
    await settle();
    await openLocalTab();
    type('input[aria-label="Port"]', "80");
    expect(button("Apply").disabled).toBe(true);
    type('input[aria-label="Port"]', "7000");
    expect(button("Apply").disabled).toBe(false);
  });

  it("says why phone access couldn't be turned on", async () => {
    act(() => root.render(createElement(PhonesPage)));
    await settle();
    await openLocalTab();
    vi.mocked(invoke).mockRejectedValueOnce("Couldn't open port 6768: in use");
    act(() => button("Let phones on this network connect").click());
    await settle();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("port 6768");
    expect(button("Let phones on this network connect").getAttribute("aria-checked")).toBe("false");
  });

  it("adds a device, shows its token once, and revokes it after asking", async () => {
    act(() => root.render(createElement(PhonesPage)));
    await settle();
    await openLocalTab();
    expect(container.textContent).toContain("No devices yet.");

    type('input[aria-label="Device name"]', "  My phone ");
    act(() => button("Read only").click());
    act(() => button("Add device").click());
    await settle();
    expect(invoke).toHaveBeenCalledWith("phone_devices_add", { name: "My phone", access: "read" });
    expect(container.textContent).toContain(TOKEN);
    expect(container.textContent).toContain("Read only · added");

    act(() => button("Done").click());
    expect(container.textContent).not.toContain(TOKEN);

    vi.mocked(ask).mockResolvedValueOnce(false);
    act(() => button("Revoke").click());
    await settle();
    expect(invoke).not.toHaveBeenCalledWith("phone_devices_revoke", expect.anything());

    vi.mocked(ask).mockResolvedValueOnce(true);
    act(() => button("Revoke").click());
    await settle();
    expect(invoke).toHaveBeenCalledWith("phone_devices_revoke", { id: "d-1" });
    expect(container.textContent).toContain("No devices yet.");
  });
});
