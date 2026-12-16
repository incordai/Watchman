// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PhonePermissions } from "../../platform/web/phonePermissions";

const web = { client: true };
vi.mock("../../platform/web/mode", () => ({ isWebClient: () => web.client }));

const permissions: { now: PhonePermissions } = {
  now: { notifications: "default", microphone: "granted", camera: "default", audio: "default" },
};
const askDevice = vi.fn((_kind: string) => Promise.resolve("granted"));
const askCameraAndMic = vi.fn(() => Promise.resolve({ microphone: "granted", camera: "granted" }));
const unlockVoiceAudio = vi.fn(() => Promise.resolve("granted"));
const enableNotifications = vi.fn(() => Promise.resolve("granted"));
const renewPush = vi.fn(() => Promise.resolve());
vi.mock("../../platform/web/phonePermissions", () => ({
  readPermissions: () => Promise.resolve(permissions.now),
  askDevice: (kind: string) => askDevice(kind),
  askCameraAndMic: () => askCameraAndMic(),
  unlockVoiceAudio: () => unlockVoiceAudio(),
  enableNotifications: () => enableNotifications(),
  renewPush: () => renewPush(),
}));

const { PhoneSetup } = await import("./PhoneSetup");

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  web.client = true;
  permissions.now = { notifications: "default", microphone: "granted", camera: "default", audio: "default" };
  askDevice.mockClear();
  askCameraAndMic.mockClear();
  unlockVoiceAudio.mockClear();
  enableNotifications.mockClear();
  renewPush.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function mount() {
  await act(async () => root.render(createElement(PhoneSetup)));
}

const sheet = () => document.querySelector('[role="dialog"][aria-label="Set up this phone"]');

function rowButton(title: string): HTMLButtonElement | null {
  const row = Array.from(document.querySelectorAll('[role="dialog"] .flex.items-start.gap-3')).find(
    (item) => item.querySelector(":scope > div > .font-medium")?.textContent === title,
  );
  return row?.querySelector("button") ?? null;
}

describe("Set up this phone", () => {
  it("comes up on the phone app and asks for each one from its own button", async () => {
    await mount();
    expect(sheet()).not.toBeNull();
    expect(renewPush).toHaveBeenCalledTimes(1);
    // The microphone is already on: no button for it.
    expect(rowButton("Microphone")).toBeNull();
    expect(sheet()?.textContent).toContain("On");

    await act(async () => rowButton("Camera")!.click());
    expect(askDevice).toHaveBeenCalledWith("camera");
    await act(async () => rowButton("Notifications")!.click());
    expect(enableNotifications).toHaveBeenCalledTimes(1);
  });

  it("stays closed once closed", async () => {
    await mount();
    const close = document.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="Close"]')!;
    await act(async () => close.click());
    expect(sheet()).toBeNull();

    act(() => root.unmount());
    root = createRoot(container);
    await mount();
    expect(sheet()).toBeNull();
  });

  it("doesn't come up when everything is answered", async () => {
    permissions.now = { notifications: "granted", microphone: "granted", camera: "denied", audio: "granted" };
    await mount();
    expect(sheet()).toBeNull();
  });

  it("does nothing in the desktop window", async () => {
    web.client = false;
    await mount();
    expect(sheet()).toBeNull();
    expect(renewPush).not.toHaveBeenCalled();
  });
});
