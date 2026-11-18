// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLOUD_API } from "../../../config/engineApi";
import { feedbackMessage, looksLikeEmail } from "../model/feedback";
import { FeedbackButton } from "./FeedbackButton";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("../../../app/model/updater", () => ({ readAppVersion: async () => "1.0.5-test" }));

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.invoke.mockReset().mockResolvedValue(undefined);
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const byLabel = <T extends Element>(label: string) => document.querySelector<T>(`[aria-label="${label}"]`)!;
const buttonNamed = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent === name)!;

function type(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!;
  setter.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("Report an issue", () => {
  it("builds the team's message from the kind, the text and the system", () => {
    expect(feedbackMessage("bug", "  It froze  ", { version: "1.0.5", platform: "Windows" })).toBe(
      "[Watchman · Problem]\n\nIt froze\n\n— Watchman 1.0.5 on Windows",
    );
    expect(feedbackMessage("idea", "Dark tabs", null)).toBe("[Watchman · Idea]\n\nDark tabs");
  });

  it("checks an address the way the gateway does", () => {
    expect(looksLikeEmail("owner@example.test")).toBe(true);
    for (const bad of ["", "owner", "a@b", "a b@c.test", "a@@c.test", "a@.test", "a@c."]) {
      expect(looksLikeEmail(bad), bad).toBe(false);
    }
  });

  it("sends the report to the gateway's contact route through the shell, and remembers the address", async () => {
    await act(async () => root.render(createElement(FeedbackButton)));
    await act(async () => byLabel<HTMLButtonElement>("Report an issue").click());
    await act(async () => buttonNamed("Idea").click());
    await act(async () => type(byLabel<HTMLTextAreaElement>("What happened"), "Tabs could be smaller"));
    expect(buttonNamed("Send").disabled, "no address yet").toBe(true);
    await act(async () => type(byLabel<HTMLInputElement>("Your email"), "owner@example.test"));
    await act(async () => buttonNamed("Send").click());

    expect(mocks.invoke).toHaveBeenCalledWith(
      "cloud_contact",
      expect.objectContaining({
        path: CLOUD_API.contact,
        name: "",
        email: "owner@example.test",
      }),
    );
    const sent = mocks.invoke.mock.calls.find(([command]) => command === "cloud_contact")![1];
    expect(sent.message).toMatch(/^\[Watchman · Idea\]\n\nTabs could be smaller\n\n— Watchman 1\.0\.5-test on /);
    expect(document.querySelector('[role="status"]')?.textContent).toContain("owner@example.test");
    expect(localStorage.getItem("watchman.feedbackEmail")).toBe("owner@example.test");
  });

  it("shows why a report was not sent, and keeps the form", async () => {
    mocks.invoke.mockRejectedValue("Too many requests");
    await act(async () => root.render(createElement(FeedbackButton)));
    await act(async () => byLabel<HTMLButtonElement>("Report an issue").click());
    await act(async () => type(byLabel<HTMLTextAreaElement>("What happened"), "It froze"));
    await act(async () => type(byLabel<HTMLInputElement>("Your email"), "owner@example.test"));
    await act(async () => buttonNamed("Send").click());
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Too many requests");
    expect(byLabel<HTMLTextAreaElement>("What happened").value).toBe("It froze");
  });
});
