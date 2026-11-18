// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  sent: [] as Array<{ path: string; json?: unknown }>,
  servers: [] as unknown[],
  openUrl: vi.fn(),
  invoke: vi.fn(async (..._args: unknown[]) => undefined),
}));
vi.mock("../../memory/model/memoryEngine", async (actual) => ({
  ...(await actual<typeof import("../../memory/model/memoryEngine")>()),
  engineJson: vi.fn(async (path: string, init?: { json?: unknown }) => {
    mocks.sent.push({ path, json: init?.json });
    const body = (init?.json ?? {}) as { server?: string; value?: string };
    const entry = () => mocks.servers.find((s) => (s as { server: string }).server === body.server);
    if (path.endsWith("/plugins/auth")) return { servers: mocks.servers };
    if (path.endsWith("/plugins/auth/key")) {
      const e = entry() as { keys: { set: boolean; from: string | null }[]; sign_in: string | null };
      e.keys[0] = { ...e.keys[0], set: !!body.value, from: body.value ? "engine" : null };
      e.sign_in = body.value ? null : e.sign_in;
      return { ok: true, server: e };
    }
    if (path.endsWith("/plugins/auth/oauth")) return { url: "https://auth.example/authorize?client_id=c" };
    if (path.endsWith("/plugins/auth/sign-out")) return { ok: true, server: entry() };
    throw new Error(`unexpected ${path}`);
  }),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: mocks.openUrl }));
vi.mock("@tauri-apps/api/core", async (actual) => ({
  ...(await actual<typeof import("@tauri-apps/api/core")>()),
  invoke: mocks.invoke,
}));

import { saveOpenLinksInWatchman } from "../../settings/model/displayPrefs";
import { keyState, parsePluginSignIn, signInBadge } from "../model/pluginSignIn";
import { PluginSignIn } from "./PluginSignIn";

const github = () => ({
  server: "github",
  plugin: "github@claude-plugins-official",
  category: "development",
  transport: "http",
  keys: [{ name: "GITHUB_PERSONAL_ACCESS_TOKEN", set: false, from: null }],
  oauth: { possible: false, signed_in: false, needed: false, expires_at_ms: null, waiting: false, error: null },
  sign_in: "needs sign-in: the key GITHUB_PERSONAL_ACCESS_TOKEN (give it in Watchman Settings › Plugins)",
});
const context7 = () => ({
  server: "context7",
  plugin: "context7@claude-plugins-official",
  category: "development",
  transport: "http",
  keys: [],
  oauth: { possible: true, signed_in: false, needed: true, expires_at_ms: null, waiting: false, error: null },
  sign_in: "needs sign-in: an OAuth sign-in (give it in Watchman Settings › Plugins)",
});

let root: Root;
let host: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.sent.length = 0;
  mocks.servers = [github(), context7()];
  mocks.openUrl.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(PluginSignIn)));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const button = (label: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLButtonElement;

async function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("plugin sign-in", () => {
  it("shows each server's state and what it needs, never a value", () => {
    expect(host.textContent).toContain("github");
    expect(host.textContent).toContain("Needs sign-in");
    expect(host.textContent).toContain("needs sign-in: the key GITHUB_PERSONAL_ACCESS_TOKEN");
    expect(host.textContent).toContain("not set");
    expect(button("Sign in")).toBeTruthy();
  });

  it("sends a pasted key once and keeps nothing of it", async () => {
    const field = host.querySelector<HTMLInputElement>('input[aria-label="GITHUB_PERSONAL_ACCESS_TOKEN for github"]')!;
    expect(field.type).toBe("password");
    await type(field, "  pasted-value-123  ");
    await act(async () => button("Save").click());
    expect(mocks.sent.at(-1)).toEqual({
      path: "/v1/memory/plugins/auth/key",
      json: { server: "github", name: "GITHUB_PERSONAL_ACCESS_TOKEN", value: "  pasted-value-123  " },
    });
    expect(field.value).toBe("");
    expect(host.innerHTML).not.toContain("pasted-value-123");
    expect(host.textContent).toContain("Key set");
    expect(button("Remove")).toBeTruthy();
  });

  it("opens the engine's browser sign-in for an OAuth server", async () => {
    // Even with chat links going to Watchman Browser: sign-in needs the system browser.
    saveOpenLinksInWatchman(true);
    await act(async () => button("Sign in").click());
    expect(mocks.invoke).not.toHaveBeenCalledWith("browser_open", expect.anything());
    expect(mocks.sent.some((s) => s.path === "/v1/memory/plugins/auth/oauth" && (s.json as { server: string }).server === "context7")).toBe(true);
    expect(mocks.openUrl).toHaveBeenCalledWith("https://auth.example/authorize?client_id=c");
  });
});

describe("reading the engine's answer", () => {
  it("never reads a value field and says where a key comes from", () => {
    const entry = parsePluginSignIn({ ...github(), keys: [{ name: "K", set: true, from: "environment", value: "leak" }] });
    expect(JSON.stringify(entry)).not.toContain("leak");
    expect(keyState(entry.keys[0])).toBe("set (from the environment)");
    expect(signInBadge(parsePluginSignIn({ ...context7(), sign_in: null, oauth: { ...context7().oauth, signed_in: true } }))).toEqual({
      label: "Signed in",
      ok: true,
    });
  });
});
