// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; json?: unknown }>,
  /** What GET status answers, as the engine's JSON. */
  status: {} as Record<string, unknown>,
  /** What the next polls answer, in order; "pending" once empty. */
  polls: [] as Array<Record<string, unknown>>,
  /** The engine refuses every call (an engine without GitHub sign-in). */
  missing: false,
  /** What start answers, or its refusal. */
  start: { user_code: "WDJB-MJHT", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5 } as
    | Record<string, unknown>
    | Error,
  openUrl: vi.fn(),
  copyText: vi.fn(async (_text: string) => undefined),
}));

vi.mock("../../../memory/model/memoryEngine", async (actual) => ({
  ...(await actual<typeof import("../../../memory/model/memoryEngine")>()),
  engineJson: vi.fn(async (path: string, init?: { json?: unknown }) => {
    mocks.calls.push({ path, json: init?.json });
    if (mocks.missing) throw new Error("the engine answered 404");
    if (path === "/v1/memory/github") return mocks.status;
    if (path === "/v1/memory/github/device/start") {
      if (mocks.start instanceof Error) throw mocks.start;
      mocks.status = { ...mocks.status, signin: mocks.start };
      return mocks.start;
    }
    if (path === "/v1/memory/github/device/poll") {
      const next = mocks.polls.shift() ?? { status: "pending", interval: 5, slow_down: false };
      if (next.status !== "pending") mocks.status = { ...mocks.status, signin: null };
      if (next.status === "connected") mocks.status = { ...mocks.status, connected: true, login: next.login };
      return next;
    }
    if (path === "/v1/memory/github/disconnect") {
      mocks.status = { ...mocks.status, connected: false, login: null, signin: null };
      return { ok: true };
    }
    throw new Error(`unexpected ${path}`);
  }),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: mocks.openUrl }));
vi.mock("../../../../platform/tauri/clipboard", () => ({ copyText: mocks.copyText }));

import { parseGithubPoll, parseGithubStatus } from "../../../memory/model/githubSignin";
import { GithubConnect } from "./GithubConnect";

let root: Root;
let host: HTMLDivElement;

const idle = () => ({
  client_id_set: true,
  connected: false,
  login: null,
  signin: null,
  install_url: "https://github.com/apps/incordai/installations/new",
  error: null,
});

async function mount() {
  await act(async () => root.render(createElement(GithubConnect)));
}
/** Let the clock run `ms` and the engine's answers land. */
async function wait(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
const button = (label: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(label)) as HTMLButtonElement | undefined;
const polls = () => mocks.calls.filter((c) => c.path.endsWith("/device/poll")).length;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.calls.length = 0;
  mocks.status = idle();
  mocks.polls = [];
  mocks.missing = false;
  mocks.start = { user_code: "WDJB-MJHT", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5 };
  mocks.openUrl.mockReset();
  mocks.copyText.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Connect GitHub", () => {
  it("shows nothing against an engine that has no GitHub sign-in", async () => {
    mocks.missing = true;
    await mount();
    expect(host.textContent).toBe("");
  });

  it("says what is missing when the engine has no client id, and offers no sign-in", async () => {
    mocks.status = { ...idle(), client_id_set: false };
    await mount();
    expect(host.textContent).toContain("GitHub isn't set up in this engine");
    expect(host.textContent).toContain("github_client_id");
    expect(button("Connect GitHub")).toBeUndefined();
  });

  it("starts a sign-in, shows the code big with Copy, opens GitHub and polls until connected", async () => {
    await mount();
    expect(host.textContent).toContain("Connect GitHub");
    await act(async () => button("Connect GitHub")!.click());

    expect(mocks.calls.some((c) => c.path === "/v1/memory/github/device/start")).toBe(true);
    expect(mocks.openUrl).toHaveBeenCalledWith("https://github.com/login/device");
    const code = host.querySelector('[aria-label="GitHub code"]')!;
    expect(code.textContent).toBe("WDJB-MJHT");
    expect(code.className).toContain("text-[22px]");
    expect(host.textContent).toContain("Waiting for you to enter the code at github.com/login/device");

    // Copy puts the code on the clipboard and says so.
    await act(async () => button("Copy")!.click());
    expect(mocks.copyText).toHaveBeenCalledWith("WDJB-MJHT");
    expect(button("Copied")).toBeTruthy();
    await act(async () => button("Open GitHub")!.click());
    expect(mocks.openUrl).toHaveBeenCalledTimes(2);

    // Not asked sooner than the interval; pending keeps the code up.
    await wait(4000);
    expect(polls()).toBe(0);
    await wait(1500);
    expect(polls()).toBe(1);
    expect(host.querySelector('[aria-label="GitHub code"]')).not.toBeNull();

    // The user enters the code: connected, the code is gone, who is shown, Disconnect offered.
    mocks.polls = [{ status: "connected", login: "octocat" }];
    await wait(5000);
    expect(polls()).toBe(2);
    expect(host.querySelector('[aria-label="GitHub code"]')).toBeNull();
    expect(host.textContent).toContain("Connected as @octocat");
    expect(button("Disconnect")).toBeTruthy();
    expect(button("Connect GitHub")).toBeUndefined();
    await wait(30000);
    expect(polls()).toBe(2);
  });

  it("slows down when GitHub says so", async () => {
    await mount();
    await act(async () => button("Connect GitHub")!.click());
    mocks.polls = [{ status: "pending", interval: 10, slow_down: true }];
    await wait(5000);
    expect(polls()).toBe(1);
    await wait(5000);
    expect(polls()).toBe(1);
    await wait(5100);
    expect(polls()).toBe(2);
  });

  it("says when the code ran out, was cancelled or failed, and offers a new try", async () => {
    for (const [answer, words] of [
      [{ status: "expired" }, "The code ran out before it was entered"],
      [{ status: "denied" }, "GitHub sign-in was cancelled"],
      [{ status: "failed", reason: "Device sign-in is not enabled for the Incord GitHub App." }, "Device sign-in is not enabled"],
    ] as const) {
      mocks.polls = [{ ...answer }];
      mocks.status = idle();
      await mount();
      await act(async () => button("Connect GitHub")!.click());
      await wait(5500);
      expect(host.querySelector('[aria-label="GitHub code"]')).toBeNull();
      expect(host.textContent).toContain(words);
      expect(button("Connect GitHub")).toBeTruthy();
      act(() => root.unmount());
      root = createRoot(host);
    }
  });

  it("shows the engine's reason when it will not start a sign-in", async () => {
    mocks.start = new Error("Device sign-in is not enabled for the Incord GitHub App: tick \"Enable Device Flow\".");
    await mount();
    await act(async () => button("Connect GitHub")!.click());
    expect(host.textContent).toContain("Enable Device Flow");
    expect(host.querySelector('[aria-label="GitHub code"]')).toBeNull();
    expect(mocks.openUrl).not.toHaveBeenCalled();
  });

  it("goes on with a sign-in that was waiting when the page opened", async () => {
    mocks.status = { ...idle(), signin: { user_code: "AAAA-BBBB", verification_uri: "https://github.com/login/device", expires_in: 600, interval: 5 } };
    await mount();
    expect(host.querySelector('[aria-label="GitHub code"]')?.textContent).toBe("AAAA-BBBB");
    mocks.polls = [{ status: "connected", login: "octocat" }];
    await wait(5500);
    expect(host.textContent).toContain("Connected as @octocat");
  });

  it("starts connected, and Disconnect forgets the sign-in", async () => {
    mocks.status = { ...idle(), connected: true, login: "octocat" };
    await mount();
    expect(host.textContent).toContain("Connected as @octocat");
    await act(async () => button("Disconnect")!.click());
    expect(mocks.calls.some((c) => c.path === "/v1/memory/github/disconnect")).toBe(true);
    expect(host.textContent).not.toContain("Connected as");
    expect(button("Connect GitHub")).toBeTruthy();
  });

  it("links to installing the app on the user's repositories, as far as the engine knows where", async () => {
    await mount();
    await act(async () => button("Install incordai on your repositories")!.click());
    expect(mocks.openUrl).toHaveBeenCalledWith("https://github.com/apps/incordai/installations/new");

    act(() => root.unmount());
    root = createRoot(host);
    mocks.status = { ...idle(), install_url: null };
    await mount();
    expect(button("Install incordai on your repositories")).toBeUndefined();
    expect(host.textContent).toContain("Install incordai on your repositories");
  });

  it("never shows a token: only what the engine answers for the page", async () => {
    mocks.status = { ...idle(), connected: true, login: "octocat", access_token: "ghu_secretvalue" };
    await mount();
    expect(host.innerHTML).not.toContain("ghu_");
  });
});

describe("reading the engine's answers", () => {
  it("reads the status, the waiting code and the polls", () => {
    expect(parseGithubStatus({})).toEqual({ clientIdSet: false, connected: false, login: null, signin: null, installUrl: null, error: null });
    const waiting = parseGithubStatus({ client_id_set: true, signin: { user_code: "X", verification_uri: "https://github.com/login/device" } });
    expect(waiting.signin).toEqual({ userCode: "X", verificationUri: "https://github.com/login/device", expiresIn: 900, interval: 5 });
    expect(parseGithubStatus({ signin: { user_code: "X" } }).signin).toBeNull();
    expect(parseGithubPoll({ status: "pending", interval: 10, slow_down: true })).toEqual({ status: "pending", interval: 10, slowDown: true });
    expect(parseGithubPoll({ status: "connected", login: "o" })).toEqual({ status: "connected", login: "o" });
    expect(parseGithubPoll({ status: "failed", reason: "no" })).toEqual({ status: "failed", reason: "no" });
    expect(parseGithubPoll({ status: "surprise" })).toEqual({ status: "failed", reason: "GitHub did not answer the sign-in." });
  });
});
