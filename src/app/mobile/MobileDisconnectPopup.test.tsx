// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../platform/web/mode", () => ({
  isWebClient: () => true,
  PHONE_LINK_BUILD: true,
}));

vi.mock("../web/PhoneSetup", () => ({
  PhonePermissionRows: () => createElement("div", null, "Mock permissions"),
}));

import {
  registerMobileConnectionHandlers,
  resetMobileConnectionForTests,
  setMobileConnection,
} from "../../platform/link/mobileConnection";
import { PhonesPage } from "../../features/phones/ui/PhonesPage";
import { MobileDisconnectPopup } from "./MobileDisconnectPopup";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetMobileConnectionForTests();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  resetMobileConnectionForTests();
  vi.unstubAllGlobals();
});

describe("MobileDisconnectPopup & Settings > Devices connection actions", () => {
  it("shows a centered popup with Reconnect and Connect other device when disconnected, and parks above footer when dismissed", async () => {
    const reconnect = vi.fn();
    const connectOther = vi.fn();
    registerMobileConnectionHandlers({ reconnect, connectOther });
    setMobileConnection({
      mode: "link",
      desktopName: "MacBook Pro",
      disconnected: true,
      reconnecting: false,
      reason: "MacBook Pro is offline.",
    });

    await act(async () => {
      root.render(createElement(MobileDisconnectPopup));
    });

    const popup = host.querySelector("[data-mobile-disconnect-popup='true']");
    expect(popup).not.toBeNull();
    expect(popup!.className).toContain("place-items-center");
    expect(popup!.textContent).toContain("Desktop not connected");
    expect(popup!.textContent).toContain("MacBook Pro is offline.");

    // Click Reconnect
    const reconnectBtn = host.querySelector("[data-mobile-reconnect='true']") as HTMLButtonElement;
    await act(async () => {
      reconnectBtn.click();
    });
    expect(reconnect).toHaveBeenCalledTimes(1);

    // Click Connect other device
    const otherBtn = host.querySelector("[data-mobile-connect-other='true']") as HTMLButtonElement;
    await act(async () => {
      otherBtn.click();
    });
    expect(connectOther).toHaveBeenCalledTimes(1);

    // Dismissing parks a compact pill at the bottom (above footer), never covering the top.
    const closeBtn = host.querySelector("button[aria-label='Dismiss disconnect dialog']") as HTMLButtonElement;
    await act(async () => {
      closeBtn.click();
    });
    expect(host.querySelector("[data-mobile-disconnect-popup='true']")).toBeNull();
    const footerPill = host.querySelector("[data-mobile-disconnect-footer-pill='true']");
    expect(footerPill).not.toBeNull();
    expect(footerPill!.className).toContain("bottom-");
  });

  it("exposes Reconnect and Connect with another device in mobile Settings > Phones & devices", async () => {
    const reconnect = vi.fn();
    const connectOther = vi.fn();
    registerMobileConnectionHandlers({ reconnect, connectOther });
    setMobileConnection({
      mode: "link",
      desktopName: "MacBook Pro",
      disconnected: false,
      reconnecting: false,
      reason: null,
    });

    await act(async () => {
      root.render(createElement(PhonesPage));
    });

    expect(host.textContent).toContain("Desktop connection");
    expect(host.textContent).toContain("Connected to MacBook Pro");
    const buttons = Array.from(host.querySelectorAll("button"));
    const reconnectBtn = buttons.find((b) => b.textContent?.trim() === "Reconnect");
    const switchBtn = buttons.find((b) => b.textContent?.trim() === "Connect with another device");
    expect(reconnectBtn).toBeDefined();
    expect(switchBtn).toBeDefined();

    await act(async () => {
      reconnectBtn!.click();
      switchBtn!.click();
    });
    expect(reconnect).toHaveBeenCalledTimes(1);
    expect(connectOther).toHaveBeenCalledTimes(1);
  });
});
