// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The window's focus handler, as `onFocusChanged` registered it. */
const focus = vi.hoisted(() => ({ handler: null as null | ((e: { payload: boolean }) => void) }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onFocusChanged: async (handler: (e: { payload: boolean }) => void) => {
      focus.handler = handler;
      return () => {
        focus.handler = null;
      };
    },
  }),
}));

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { CLOUD_ORIGIN, CLOUD_WEB_ORIGIN } from "../../../config/engineApi";
import { parseLink, startCloudSync } from "./accountEngine";
import {
  ABANDONED,
  authorizeUrl,
  cloudCall,
  cloudErrorText,
  createCloudKey,
  hasMemoryPlan,
  isCloudSignedIn,
  isSafeEndpoint,
  keyLimitReached,
  keyNameProblem,
  moveLegacySession,
  onCloudSessionChange,
  parseKeys,
  parseOverview,
  provisionFreeManthanEmbedKey,
  readCallback,
  refreshCloudSignedIn,
  RETURN_GRACE_MS,
  signInCloud,
  signOutCloud,
  watchForReturn,
} from "./cloudAuth";
import { chooseMemoryServer, resetMemoryServerForTests } from "./memoryServer";

const KEY = "watchman.cloud.session";

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, String(v)),
  };
}

/** What the shell's `cloud_call` answers, as `cloud_session.rs` writes it. */
const reply = (body: unknown, status = 200, extra: Record<string, unknown> = {}) => ({
  status,
  body,
  signedOut: false,
  wasSignedIn: true,
  ...extra,
});

/**
 * The shell's side of a sign-in against `base`: the loopback port, the
 * gateway's metadata and its registration (`oauth_loopback.rs`, `cloud_session.rs`).
 */
const signInShell =
  (base: string, registration: unknown = reply({ client_id: "c1" }, 201, { wasSignedIn: false })) =>
  async (cmd: string) => {
    if (cmd === "cloud_oauth_listen") return 5555;
    if (cmd === "cloud_oauth_metadata") return { authorization_endpoint: `${base}/oauth/authorize` };
    if (cmd === "cloud_oauth_register") return registration;
    return undefined;
  };

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  resetMemoryServerForTests();
  vi.mocked(invoke).mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the sign-in on this machine", () => {
  it("is what the shell says, for the gateway Watchman points at", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ signedIn: true });
    expect(await refreshCloudSignedIn()).toBe(true);
    expect(invoke).toHaveBeenCalledWith("cloud_session_status", { base: CLOUD_ORIGIN });
    expect(isCloudSignedIn()).toBe(true);
  });

  it("tells listeners when this machine signs out", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ signedIn: true });
    await refreshCloudSignedIn();
    vi.mocked(listen).mockResolvedValue(() => {});
    vi.mocked(invoke).mockResolvedValue(undefined);
    const heard = vi.fn();
    const stop = onCloudSessionChange(heard);
    await signOutCloud();
    stop();
    expect(invoke).toHaveBeenCalledWith("cloud_sign_out");
    expect(heard).toHaveBeenCalled();
    expect(isCloudSignedIn()).toBe(false);
  });

  it("moves a session an older Watchman kept in the window's storage to the shell, then deletes it", async () => {
    localStorage.setItem(KEY, '{"access_token":"qat_a"}');
    vi.mocked(invoke).mockResolvedValueOnce(true);
    await moveLegacySession(localStorage);
    expect(invoke).toHaveBeenCalledWith("cloud_session_import", { raw: '{"access_token":"qat_a"}' });
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("keeps the old copy when the shell cannot take it, and asks nothing when there is none", async () => {
    localStorage.setItem(KEY, "{}");
    vi.mocked(invoke).mockRejectedValueOnce("The system credential store is unavailable");
    await expect(moveLegacySession(localStorage)).rejects.toBe("The system credential store is unavailable");
    expect(localStorage.getItem(KEY)).toBe("{}");

    localStorage.removeItem(KEY);
    vi.mocked(invoke).mockClear();
    await moveLegacySession(localStorage);
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("signed-in calls", () => {
  it("are made by the shell, never with a token in this window", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(reply({ ok: true }));
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(await cloudCall("/v1/keys")).toEqual({ ok: true });
    expect(invoke).toHaveBeenCalledWith("cloud_call", { base: CLOUD_ORIGIN, path: "/v1/keys", method: null, body: null });
    expect(fetch).not.toHaveBeenCalled();

    vi.mocked(invoke).mockResolvedValueOnce(reply({}));
    await cloudCall("/v1/keys/k1", { method: "DELETE" });
    expect(invoke).toHaveBeenLastCalledWith("cloud_call", {
      base: CLOUD_ORIGIN,
      path: "/v1/keys/k1",
      method: "DELETE",
      body: null,
    });
  });

  it("end the session on a 401, and say whether it ended or never began", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(reply(null, 401, { signedOut: true, wasSignedIn: true }));
    await expect(cloudCall("/v1/keys")).rejects.toThrow("Sign in again");
    expect(isCloudSignedIn()).toBe(false);
    vi.mocked(invoke).mockResolvedValueOnce(reply(null, 401, { signedOut: true, wasSignedIn: false }));
    await expect(cloudCall("/v1/keys")).rejects.toThrow("Sign in to your Incord account first.");
  });

  it("say the gateway's own reason", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(reply({ error: "name too long (max 80 chars)" }, 400));
    await expect(cloudCall("/v1/keys", { json: {} })).rejects.toThrow("name too long (max 80 chars)");
    expect(cloudErrorText({ error: { message: "nested" } }, 500)).toBe("nested");
    expect(cloudErrorText(null, 502)).toBe("Incord cloud answered 502");
  });
});

describe("the sign-in redirect", () => {
  it("asks for a PKCE code for the loopback redirect", () => {
    const url = new URL(
      authorizeUrl("https://api.cloud.example.test/oauth/authorize", {
        clientId: "c1",
        redirectUri: "http://localhost:5555/",
        challenge: "ch",
        state: "st",
        resource: "https://api.cloud.example.test/mcp",
      }),
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "c1",
      redirect_uri: "http://localhost:5555/",
      code_challenge: "ch",
      code_challenge_method: "S256",
      state: "st",
      scope: "memory.read memory.write",
      resource: "https://api.cloud.example.test/mcp",
    });
  });

  it("takes the code only from this attempt", () => {
    expect(readCallback("code=abc&state=st", "st")).toEqual({ code: "abc" });
    expect(readCallback("code=abc&state=other", "st")).toHaveProperty("error");
    expect(readCallback("state=st", "st")).toHaveProperty("error");
    expect(readCallback("error=access_denied&state=st", "st")).toEqual({
      error: "The sign-in was not approved (access_denied).",
    });
  });

  it("opens only https or loopback addresses", () => {
    expect(isSafeEndpoint("https://api.cloud.example.test/oauth/authorize")).toBe(true);
    expect(isSafeEndpoint("http://localhost:8080/authorize")).toBe(true);
    expect(isSafeEndpoint("http://evil.example.test/")).toBe(false);
    expect(isSafeEndpoint("javascript:alert(1)")).toBe(false);
    expect(isSafeEndpoint("not a url")).toBe(false);
  });
});

describe("finishing a sign-in", () => {
  /** Runs a sign-in to the end: the browser opens, the redirect comes back with this attempt's state. */
  async function signInThroughBrowser() {
    let deliver: ((event: { payload: unknown }) => void) | undefined;
    vi.mocked(listen).mockImplementation(async (_event, handler) => {
      deliver = handler as (event: { payload: unknown }) => void;
      return () => {};
    });
    vi.mocked(openUrl).mockReset();
    vi.mocked(openUrl).mockResolvedValue(undefined);
    const attempt = signInCloud();
    await vi.waitFor(() => expect(openUrl).toHaveBeenCalled());
    const opened = new URL(String(vi.mocked(openUrl).mock.calls[0]![0]));
    deliver!({ payload: { port: 5555, query: `code=abc&state=${opened.searchParams.get("state")}`, error: null } });
    await attempt;
    return opened;
  }

  it("hands the code to the shell, which keeps the session, and is signed in", async () => {
    vi.mocked(invoke).mockImplementation(signInShell(CLOUD_ORIGIN));
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);

    await signInThroughBrowser();

    expect(invoke).toHaveBeenCalledWith("cloud_oauth_metadata", {
      base: CLOUD_ORIGIN,
      path: "/.well-known/oauth-authorization-server",
    });
    expect(invoke).toHaveBeenCalledWith("cloud_oauth_register", {
      endpoint: `${CLOUD_ORIGIN}/oauth/register`,
      redirectUri: "http://localhost:5555/",
    });
    expect(invoke).toHaveBeenCalledWith("cloud_oauth_listen", { returnTo: `${CLOUD_WEB_ORIGIN}/dashboard/` });
    expect(invoke).toHaveBeenCalledWith("cloud_sign_in_finish", {
      base: CLOUD_ORIGIN,
      code: "abc",
      redirectUri: "http://localhost:5555/",
      clientId: "c1",
      codeVerifier: expect.any(String),
    });
    // The window never calls a gateway itself: its content policy reaches only
    // the built-in one, and the token never enters it.
    expect(fetch).not.toHaveBeenCalled();
    expect(isCloudSignedIn()).toBe(true);
  });

  it("signs in to the owner's own server when that is the one chosen", async () => {
    expect(chooseMemoryServer({ kind: "own", gateway: "https://memory.example.test/", web: "https://example.test" })).toBeNull();
    vi.mocked(invoke).mockImplementation(signInShell("https://memory.example.test"));

    const opened = await signInThroughBrowser();

    expect(opened.origin).toBe("https://memory.example.test");
    expect(opened.searchParams.get("resource")).toBe("https://memory.example.test/mcp");
    expect(invoke).toHaveBeenCalledWith("cloud_oauth_metadata", expect.objectContaining({ base: "https://memory.example.test" }));
    expect(invoke).toHaveBeenCalledWith("cloud_oauth_listen", { returnTo: "https://example.test/dashboard/" });
    expect(invoke).toHaveBeenCalledWith("cloud_sign_in_finish", expect.objectContaining({ base: "https://memory.example.test" }));
    expect(invoke).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ base: CLOUD_ORIGIN }));
  });

  it("leaves the browser on the shell's own page when the server has no website", async () => {
    chooseMemoryServer({ kind: "own", gateway: "http://localhost:8787" });
    vi.mocked(invoke).mockImplementation(signInShell("http://localhost:8787"));
    await signInThroughBrowser();
    expect(invoke).toHaveBeenCalledWith("cloud_oauth_listen", { returnTo: null });
  });

  it("says the server's own reason when it refuses to register Watchman", async () => {
    vi.mocked(invoke).mockImplementation(signInShell(CLOUD_ORIGIN, reply({ error: "registration closed" }, 403, { wasSignedIn: false })));
    vi.mocked(listen).mockResolvedValue(() => {});
    await expect(signInCloud()).rejects.toThrow("Watchman could not register to sign in: registration closed");
    expect(openUrl).not.toHaveBeenCalledWith(expect.stringContaining("/oauth/authorize"));
  });

  it("says why when the server's sign-in details cannot be read", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "cloud_oauth_metadata") throw "Couldn't reach the server";
      return undefined;
    });
    await expect(signInCloud()).rejects.toThrow(`${CLOUD_ORIGIN} did not answer with its sign-in details (Couldn't reach the server).`);
    expect(invoke).not.toHaveBeenCalledWith("cloud_oauth_listen", expect.anything());
  });
});

describe("changing the memory server", () => {
  it("asks the shell about the new server, and ignores an answer about the old one", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ signedIn: false });
    await refreshCloudSignedIn();
    let answer: (value: unknown) => void = () => {};
    vi.mocked(invoke).mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const pending = refreshCloudSignedIn();
    chooseMemoryServer({ kind: "own", gateway: "https://memory.example.test" });
    answer({ signedIn: true });
    expect(await pending).toBe(false);
    expect(isCloudSignedIn()).toBe(false);

    vi.mocked(invoke).mockResolvedValueOnce({ signedIn: true });
    expect(await refreshCloudSignedIn()).toBe(true);
    expect(invoke).toHaveBeenLastCalledWith("cloud_session_status", { base: "https://memory.example.test" });
  });

  it("turns cloud sync on against the chosen server", async () => {
    chooseMemoryServer({ kind: "own", gateway: "https://memory.example.test" });
    vi.mocked(invoke).mockResolvedValueOnce({ linked: true, account: "u1" });
    expect((await startCloudSync()).linked).toBe(true);
    expect(invoke).toHaveBeenCalledWith("cloud_link_engine", expect.objectContaining({ base: "https://memory.example.test" }));
  });
});

describe("coming back from the browser", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    focus.handler = null;
  });

  it("gives up only after Watchman lost focus, got it back, and nothing came within the grace", async () => {
    const onReturn = vi.fn();
    const stop = await watchForReturn(onReturn);
    focus.handler!({ payload: true }); // focus never left: not a return
    vi.advanceTimersByTime(RETURN_GRACE_MS * 2);
    expect(onReturn).not.toHaveBeenCalled();

    focus.handler!({ payload: false }); // the browser takes focus
    focus.handler!({ payload: true }); // the user is back
    vi.advanceTimersByTime(RETURN_GRACE_MS - 1);
    expect(onReturn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onReturn).toHaveBeenCalledTimes(1);
    stop();
  });

  it("does not give up when the user only passes through Watchman", async () => {
    const onReturn = vi.fn();
    const stop = await watchForReturn(onReturn);
    focus.handler!({ payload: false });
    focus.handler!({ payload: true });
    focus.handler!({ payload: false }); // back to the browser within the grace
    vi.advanceTimersByTime(RETURN_GRACE_MS * 2);
    expect(onReturn).not.toHaveBeenCalled();
    stop();
    expect(focus.handler).toBeNull();
  });

  it("ends a sign-in whose browser page was closed, says why, and closes the port", async () => {
    vi.mocked(invoke).mockImplementation(signInShell(CLOUD_ORIGIN));
    const stopListening = vi.fn();
    vi.mocked(listen).mockResolvedValue(stopListening);
    vi.mocked(openUrl).mockResolvedValue(undefined);

    const attempt = signInCloud();
    const failure = expect(attempt).rejects.toThrow(ABANDONED);
    await vi.waitFor(() => expect(openUrl).toHaveBeenCalled());
    focus.handler!({ payload: false });
    focus.handler!({ payload: true });
    await vi.advanceTimersByTimeAsync(RETURN_GRACE_MS);
    await failure;

    expect(invoke).toHaveBeenCalledWith("cloud_oauth_cancel", { port: 5555 });
    expect(invoke).not.toHaveBeenCalledWith("cloud_sign_in_finish", expect.anything());
    expect(stopListening).toHaveBeenCalled();
    expect(focus.handler).toBeNull();
  });
});

describe("the account and its keys", () => {
  it("reads the overview the gateway writes", () => {
    expect(
      parseOverview({
        user: { id: "u1", email: "a@example.test", tier: "pro" },
        subscriptions: [{ service: "agents", tier: "starter", status: "active" }, { tier: "x" }],
      }),
    ).toEqual({
      email: "a@example.test",
      tier: "pro",
      subscriptions: [{ service: "agents", tier: "starter", status: "active" }],
    });
  });

  it("counts a memory plan only as the gateway does: memory, active, with a tier", () => {
    const plan = (service: string, status: string, tier = "starter") => ({
      email: "",
      tier: "",
      subscriptions: [{ service, tier, status }],
    });
    expect(hasMemoryPlan(plan("memory", "active"))).toBe(true);
    expect(hasMemoryPlan(plan("history", "active"))).toBe(false);
    expect(hasMemoryPlan(plan("memory", "canceled"))).toBe(false);
    expect(hasMemoryPlan(plan("memory", "trialing"))).toBe(false);
    expect(hasMemoryPlan(plan("memory", "active", ""))).toBe(false);
    expect(hasMemoryPlan({ email: "", tier: "pro", subscriptions: [] })).toBe(false);
  });

  it("reads the key list the gateway writes", () => {
    expect(
      parseKeys({
        object: "list",
        data: [
          { id: "k1", name: "CI", created_at: 1700000000, last_used_at: null, is_active: true },
          { id: "k2", name: "Old", created_at: 1600000000, last_used_at: 1650000000, is_active: false },
          { name: "no id" },
        ],
        key_count_active: 1,
        key_count_max: 5,
      }),
    ).toEqual({
      keys: [
        { id: "k1", name: "CI", createdAt: 1700000000, lastUsedAt: null, active: true },
        { id: "k2", name: "Old", createdAt: 1600000000, lastUsedAt: 1650000000, active: false },
      ],
      activeCount: 1,
      max: 5,
    });
  });

  it("knows when the plan's key limit is reached, and never guesses one the gateway did not name", () => {
    expect(keyLimitReached({ keys: [], activeCount: 10, max: 10 })).toBe(true);
    expect(keyLimitReached({ keys: [], activeCount: 9, max: 10 })).toBe(false);
    expect(keyLimitReached({ keys: [], activeCount: 50, max: null })).toBe(false);
    expect(keyLimitReached(null)).toBe(false);
  });

  it("checks a key name against the gateway's limit", () => {
    expect(keyNameProblem("  ")).not.toBeNull();
    expect(keyNameProblem("x".repeat(81))).not.toBeNull();
    expect(keyNameProblem("Build server")).toBeNull();
  });

  it("returns a new key's secret, and fails loudly without one", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(reply({ id: "k9", raw_key: "incord_secret", name: "CI", service: "memory" }));
    expect(await createCloudKey(" CI ", "memory")).toEqual({ id: "k9", name: "CI", secret: "incord_secret" });
    expect(vi.mocked(invoke).mock.calls[0]![1]).toMatchObject({ body: { name: "CI", service: "memory" } });
    vi.mocked(invoke).mockResolvedValueOnce(reply({ id: "k9" }));
    await expect(createCloudKey("CI", "memory")).rejects.toThrow("secret was not returned");
  });
});

describe("turning cloud sync on", () => {
  it("reads what `link_account_handler` writes", () => {
    expect(parseLink({ linked: true, account: "u1", email: "a@example.test", note: "n" })).toEqual({
      linked: true,
      error: "",
      account: "u1",
      email: "a@example.test",
      note: "n",
    });
  });

  it("treats a 200 carrying an error as not linked", () => {
    expect(parseLink({ error: "Couldn't set up cloud sync (403): nope" })).toMatchObject({
      linked: false,
      error: "Couldn't set up cloud sync (403): nope",
    });
    expect(parseLink({}).linked).toBe(false);
  });
});

describe("auto-provisioning free Manthan embeddings key", () => {
  it("requests POST /v1/me/manthan-key and saves api_url + api_key into local embed settings", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(
      reply({
        id: "k_embed",
        raw_key: "incord_free_embed_key",
        service: "embed",
        free: true,
        endpoint: "https://api.incord.ai/v1/embeddings",
        model: "incord-embed",
      }),
    );
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await provisionFreeManthanEmbedKey();
    expect(res).toEqual({
      endpoint: "https://api.incord.ai/v1/embeddings",
      model: "incord-embed",
      free: true,
    });
    expect(invoke).toHaveBeenCalledWith("cloud_call", {
      base: CLOUD_ORIGIN,
      path: "/v1/me/manthan-key",
      method: "POST",
      body: null,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/v1/memory/settings/embed"),
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          api_url: "https://api.incord.ai",
          api_key: "incord_free_embed_key",
          mode: "api",
        }),
      }),
    );
  });
});
