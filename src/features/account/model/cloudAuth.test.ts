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
import { CLOUD_ORIGIN } from "../../../config/engineApi";
import { parseLink } from "./accountEngine";
import {
  ABANDONED,
  authorizeUrl,
  cloudCall,
  cloudErrorText,
  cloudSession,
  createCloudKey,
  isSafeEndpoint,
  keyNameProblem,
  onCloudSessionChange,
  parseKeys,
  parseOverview,
  readCallback,
  RETURN_GRACE_MS,
  sessionFromToken,
  signInCloud,
  signOutCloud,
  validAccessToken,
  watchForReturn,
  type CloudSession,
} from "./cloudAuth";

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

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function store(session: Partial<CloudSession>) {
  localStorage.setItem(
    KEY,
    JSON.stringify({ access_token: "qat_a", client_id: "c1", base: CLOUD_ORIGIN, exp: Date.now() + 3_600_000, ...session }),
  );
}

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the stored session", () => {
  it("is read back only for the gateway that issued it", () => {
    store({});
    expect(cloudSession()?.access_token).toBe("qat_a");
    store({ base: "https://other.example.test" });
    expect(cloudSession()).toBeNull();
  });

  it("is not a session without a client id to renew with", () => {
    store({ client_id: "" });
    expect(cloudSession()).toBeNull();
  });

  it("tells listeners when this machine signs out", () => {
    store({});
    const heard = vi.fn();
    const stop = onCloudSessionChange(heard);
    signOutCloud();
    stop();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("keeps the old refresh token when a renewal returns none", () => {
    expect(sessionFromToken({ access_token: "qat_b", expires_in: 60 }, "c1", 1000, "r-old")).toEqual({
      access_token: "qat_b",
      refresh_token: "r-old",
      client_id: "c1",
      base: CLOUD_ORIGIN,
      exp: 61_000,
    });
    expect(sessionFromToken({ error: "invalid_grant" }, "c1", 0)).toBeNull();
  });
});

describe("renewing the access token", () => {
  it("hands back a fresh token without asking the gateway", async () => {
    store({});
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(await validAccessToken()).toBe("qat_a");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("renews once for callers that ask together, and keeps the rotated refresh token", async () => {
    store({ exp: Date.now() - 1, refresh_token: "r1" });
    const fetch = vi.fn(async () => json({ access_token: "qat_new", refresh_token: "r2", expires_in: 3600 }));
    vi.stubGlobal("fetch", fetch);
    const [a, b] = await Promise.all([validAccessToken(), validAccessToken()]);
    expect([a, b]).toEqual(["qat_new", "qat_new"]);
    expect(fetch).toHaveBeenCalledTimes(1);
    const body = String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body);
    expect(body).toContain("grant_type=refresh_token");
    expect(body).toContain("refresh_token=r1");
    expect(cloudSession()?.refresh_token).toBe("r2");
  });

  it("signs out when the gateway refuses the renewal", async () => {
    store({ exp: Date.now() - 1, refresh_token: "r1" });
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: "invalid_grant" }, 400)));
    expect(await validAccessToken()).toBeNull();
    expect(cloudSession()).toBeNull();
  });

  it("stays signed in when the network is down", async () => {
    store({ exp: Date.now() - 1, refresh_token: "r1" });
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("offline"))));
    expect(await validAccessToken()).toBeNull();
    expect(cloudSession()).not.toBeNull();
  });

  it("drops an expired session it cannot renew", async () => {
    store({ exp: Date.now() - 1 });
    expect(await validAccessToken()).toBeNull();
    expect(cloudSession()).toBeNull();
  });
});

describe("signed-in calls", () => {
  it("carry the bearer token", async () => {
    store({});
    const fetch = vi.fn(async () => json({ ok: true }));
    vi.stubGlobal("fetch", fetch);
    await cloudCall("/v1/keys");
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${CLOUD_ORIGIN}/v1/keys`);
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer qat_a");
  });

  it("end the session on a 401", async () => {
    store({});
    vi.stubGlobal("fetch", vi.fn(async () => json({}, 401)));
    await expect(cloudCall("/v1/keys")).rejects.toThrow("Sign in again");
    expect(cloudSession()).toBeNull();
  });

  it("say the gateway's own reason", async () => {
    store({});
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: "name too long (max 80 chars)" }, 400)));
    await expect(cloudCall("/v1/keys", { json: {} })).rejects.toThrow("name too long (max 80 chars)");
    expect(cloudErrorText({ error: { message: "nested" } }, 500)).toBe("nested");
    expect(cloudErrorText(null, 502)).toBe("Incord cloud answered 502");
  });

  it("are refused before the network when signed out", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(cloudCall("/v1/keys")).rejects.toThrow("Sign in");
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("the sign-in redirect", () => {
  it("asks for a PKCE code for the loopback redirect", () => {
    const url = new URL(
      authorizeUrl("https://api.incord.ai/oauth/authorize", {
        clientId: "c1",
        redirectUri: "http://localhost:5555/",
        challenge: "ch",
        state: "st",
        resource: "https://api.incord.ai/mcp",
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
      resource: "https://api.incord.ai/mcp",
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
    expect(isSafeEndpoint("https://api.incord.ai/oauth/authorize")).toBe(true);
    expect(isSafeEndpoint("http://localhost:8080/authorize")).toBe(true);
    expect(isSafeEndpoint("http://evil.example.test/")).toBe(false);
    expect(isSafeEndpoint("javascript:alert(1)")).toBe(false);
    expect(isSafeEndpoint("not a url")).toBe(false);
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
    vi.mocked(invoke).mockImplementation(async (cmd) => (cmd === "cloud_oauth_listen" ? 5555 : undefined));
    const stopListening = vi.fn();
    vi.mocked(listen).mockResolvedValue(stopListening);
    vi.mocked(openUrl).mockResolvedValue(undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.endsWith("/.well-known/oauth-authorization-server")
          ? json({ authorization_endpoint: `${CLOUD_ORIGIN}/oauth/authorize` })
          : json({ client_id: "c1" }),
      ),
    );

    const attempt = signInCloud();
    const failure = expect(attempt).rejects.toThrow(ABANDONED);
    await vi.waitFor(() => expect(openUrl).toHaveBeenCalled());
    focus.handler!({ payload: false });
    focus.handler!({ payload: true });
    await vi.advanceTimersByTimeAsync(RETURN_GRACE_MS);
    await failure;

    expect(invoke).toHaveBeenCalledWith("cloud_oauth_cancel", { port: 5555 });
    expect(stopListening).toHaveBeenCalled();
    expect(focus.handler).toBeNull();
    expect(cloudSession()).toBeNull();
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

  it("checks a key name against the gateway's limit", () => {
    expect(keyNameProblem("  ")).not.toBeNull();
    expect(keyNameProblem("x".repeat(81))).not.toBeNull();
    expect(keyNameProblem("Build server")).toBeNull();
  });

  it("returns a new key's secret, and fails loudly without one", async () => {
    store({});
    const fetch = vi.fn(async () => json({ id: "k9", raw_key: "incord_secret", name: "CI", service: "memory" }));
    vi.stubGlobal("fetch", fetch);
    expect(await createCloudKey(" CI ", "memory")).toEqual({ id: "k9", name: "CI", secret: "incord_secret" });
    expect(JSON.parse(String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({
      name: "CI",
      service: "memory",
    });
    vi.stubGlobal("fetch", vi.fn(async () => json({ id: "k9" })));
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
