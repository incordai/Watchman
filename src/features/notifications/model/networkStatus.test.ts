// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  loadErrorNotices,
  OFFLINE_NOTICE_KEY,
  reportError,
  resetErrorNoticesForTests,
} from "./errorNotices";
import {
  clearOfflineNotice,
  isNetworkErrorText,
  isOfflineError,
  isTechnicalLogLine,
  resetNetworkStatusForTests,
} from "./networkStatus";
import { accountStatus } from "../../providers/model/accountUsage";
import { runWatchmanLiveToolCalls } from "../../chat/model/personalTools";
import { clearAppErrorsViaOperator, listAppErrorsViaOperator } from "../../agent-app/model/watchmanOperatorBridge";
import type { ProviderRateLimits } from "../../providers/model/rateLimits";

beforeEach(() => {
  resetErrorNoticesForTests();
  resetNetworkStatusForTests();
});

afterEach(() => {
  resetErrorNoticesForTests();
  resetNetworkStatusForTests();
});

describe("networkStatus & single-popup offline error handling", () => {
  it("detects real internet/DNS/transport errors while ignoring local loopback errors", () => {
    expect(
      isNetworkErrorText(
        "error sending request for url (https://api.openai.com/v1/models): dns error: failed to lookup address information",
      ),
    ).toBe(true);
    expect(isNetworkErrorText("TypeError: Failed to fetch")).toBe(true);
    expect(isNetworkErrorText("ERR_INTERNET_DISCONNECTED")).toBe(true);
    expect(isNetworkErrorText("network is unreachable")).toBe(true);
    // Local 127.0.0.1 engine errors are NOT internet outages
    expect(
      isNetworkErrorText("error sending request for url (http://127.0.0.1:9180/v1/memory): connection refused"),
    ).toBe(false);
    // Real auth errors are NOT internet outages
    expect(isNetworkErrorText("Claude not signed in")).toBe(false);
    expect(isNetworkErrorText("HTTP 401 Unauthorized")).toBe(false);
  });

  it("coalesces multiple network failures from different pages into ONE 'No internet connection' notification", () => {
    reportError("codex:catalog", "Couldn't load Codex models", {
      say: "Failed",
      details: "error sending request for url (https://api.openai.com/v1/models): dns error",
    });
    reportError("antigravity:catalog", "Couldn't load Antigravity models", {
      say: "Failed",
      details: "getaddrinfo ENOTFOUND generativelanguage.googleapis.com",
    });
    reportError("inbox:jira", "Jira connection issue", {
      say: "Failed",
      details: "net::ERR_INTERNET_DISCONNECTED",
    });

    const visible = loadErrorNotices();
    expect(visible).toHaveLength(1);
    expect(visible[0]!.key).toBe(OFFLINE_NOTICE_KEY);
    expect(visible[0]!.title).toBe("No internet connection");
    expect(visible[0]!.count).toBe(3);

    clearOfflineNotice();
    expect(loadErrorNotices()).toHaveLength(0);
  });

  it("returns clean 'No net' status (never raw error logs) in accountStatus when offline, and suppresses long log lines", () => {
    const offlineLimits: ProviderRateLimits = {
      provider: "claude",
      session: null,
      weekly: null,
      monthly: null,
      resetCredits: null,
      updatedAt: Date.now(),
      status: "error",
      error: "error sending request for url (https://api.anthropic.com/v1/usage): dns error: nodename nor servname provided",
    };
    expect(accountStatus(offlineLimits, Date.now())).toEqual({
      tone: "offline",
      label: "No net",
      detail: null,
    });
    expect(loadErrorNotices()).toHaveLength(1);
    expect(loadErrorNotices()[0]!.key).toBe(OFFLINE_NOTICE_KEY);

    const rawLogLimits: ProviderRateLimits = {
      ...offlineLimits,
      error: "HTTP 502 Bad Gateway at https://api.example.com/v1/quota?trace=1234567890abcdef",
    };
    expect(isTechnicalLogLine(rawLogLimits.error)).toBe(true);
    expect(accountStatus(rawLogLimits, Date.now())).toEqual({
      tone: "unknown",
      label: "Usage unavailable",
      detail: null,
    });

    // Clean short auth status still displays concisely
    expect(
      accountStatus({ ...offlineLimits, status: "unavailable", error: "Claude not signed in" }, Date.now()),
    ).toEqual({
      tone: "unknown",
      label: "Claude not signed in",
      detail: null,
    });
    expect(isOfflineError("Claude not signed in")).toBe(false);
  });

  it("exposes the common error store to the Assistant (`app_errors` live tool) and Operator (`errors.list` / `errors.clear`)", async () => {
    reportError("providers:accounts", "Provider account issue", {
      say: "Token expired for Work Claude.",
      details: "HTTP 401 token_expired",
    });
    reportError("account:cloud-overview", "Couldn't read your Incord account", {
      say: "Account fetch failed.",
      details: "error sending request for url (https://api.incord.ai/me): dns error",
    });

    const opList = listAppErrorsViaOperator(10);
    expect(opList.count).toBe(2);
    expect(opList.errors.some((e) => e.key === "providers:accounts")).toBe(true);
    expect(opList.errors.some((e) => e.key === OFFLINE_NOTICE_KEY)).toBe(true);

    const liveRes = await runWatchmanLiveToolCalls([{ tool: "app_errors", args: { limit: 10 } }]);
    expect(liveRes.executed).toContain("watchman_tool.app_errors");
    expect(liveRes.toolResultsBlock).toContain("providers:accounts");
    expect(liveRes.toolResultsBlock).toContain("No internet connection");

    clearAppErrorsViaOperator();
    expect(listAppErrorsViaOperator(10).count).toBe(0);
  });
});
