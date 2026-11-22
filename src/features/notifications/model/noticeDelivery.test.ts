// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

const shown = vi.hoisted(() => [] as Array<{ sessionId: string; title: string }>);
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: { sessionId: string; title: string }) => {
    if (command === "show_notification") shown.push({ sessionId: args.sessionId, title: args.title });
    if (command === "notification_permission" || command === "request_notification_permission") return "granted";
    return undefined;
  }),
  isTauri: () => false,
  convertFileSrc: (path: string) => path,
}));
vi.mock("../../settings/model/sounds", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../settings/model/sounds")>()),
  playCue: () => false,
}));
vi.mock("../../../shared/appLog", () => ({ appLog: () => undefined }));

import { dismissEngineNotice, engineNotice, engineNoticeDismissed, resetEngineNoticesForTests } from "./engineNotices";
import {
  clearError,
  dismissError,
  loadErrorNotices,
  reportError,
  reportInfo,
  resetErrorNoticesForTests,
} from "./errorNotices";
import {
  announceIncord,
  probeNotificationPermission,
  saveNotificationsEnabled,
  setWindowFocused,
} from "./notifications";
import { resetNoticePlacesForTests, shownInWindow } from "./noticePlace";

beforeEach(async () => {
  localStorage.clear();
  shown.length = 0;
  resetNoticePlacesForTests();
  resetEngineNoticesForTests();
  resetErrorNoticesForTests();
  saveNotificationsEnabled(true);
  await probeNotificationPermission();
});

// Each id is announced once per page load (`announcedIncord`), so every case uses its own.
describe("each notification appears in one place: raised once, shown once, in each window state", () => {
  it("a focused window shows the card and raises no popup", async () => {
    setWindowFocused(true);
    await announceIncord("card:t-focused", { title: "Watchman", subtitle: "Decision", body: "x" }, null);
    expect(shown).toHaveLength(0);
    expect(shownInWindow("card:t-focused")).toBe(true);
  });

  it("a window that is not focused raises the popup and keeps its card out of the window", async () => {
    setWindowFocused(false);
    await announceIncord("card:t-away", { title: "Watchman", subtitle: "Decision", body: "x" }, null);
    expect(shown).toEqual([{ sessionId: "incord-card:t-away", title: "Watchman" }]);
    expect(shownInWindow("card:t-away")).toBe(false);
  });

  it("raising it again, the engine's repeat, raises no second popup", async () => {
    setWindowFocused(false);
    for (let i = 0; i < 3; i += 1) {
      await announceIncord("card:t-twice", { title: "Watchman", subtitle: "Decision", body: "x" }, null);
    }
    expect(shown).toHaveLength(1);
  });

  it("banners off: the popup cannot be raised, so the notice stays in the window", async () => {
    saveNotificationsEnabled(false);
    setWindowFocused(false);
    await announceIncord("card:t-off", { title: "Watchman", subtitle: "Decision", body: "x" }, null);
    expect(shown).toHaveLength(0);
    expect(shownInWindow("card:t-off")).toBe(true);
  });

  it("coming back to the window brings the card back and raises nothing more", async () => {
    setWindowFocused(false);
    await announceIncord("card:t-back", { title: "Watchman", subtitle: "Decision", body: "x" }, null);
    setWindowFocused(true);
    expect(shownInWindow("card:t-back")).toBe(true);
    expect(shown).toHaveLength(1);
  });
});

/** The engine's notification kinds Watchman shows (`engineNotices.ts`). */
const ENGINE_KINDS = ["proxy_reply", "project_docs", "project_added", "insi_run", "job_failure", "local_model_fallback"];

// THE OWNER'S RULE (2026-11-22): the same notification must not keep coming back after it is dismissed.
describe("no notification of any kind comes back after it is dismissed, in this app session", () => {
  const raise = (kind: string, key: string, id: number, count = 1) =>
    engineNotice({ kind, id, key, count, title: "T", body: "B" })!;

  for (const kind of ENGINE_KINDS) {
    it(`engine ${kind}: raised twice is one notice, and once dismissed stays out when the engine raises it again`, () => {
      const first = raise(kind, "the-subject", 1);
      const again = raise(kind, "the-subject", 2, 2);
      expect(again.id).toBe(first.id);
      expect(again.count).toBe(2);
      dismissEngineNotice(first.id);
      // The engine's window ended, or it restarted and numbers afresh: a new engine id, the same key.
      const restarted = raise(kind, "the-subject", 1);
      expect(engineNoticeDismissed(restarted.id)).toBe(true);
      // A genuinely new subject (a new card, a new project) is a new notice.
      expect(engineNoticeDismissed(raise(kind, "another-subject", 3).id)).toBe(false);
    });
  }

  it("a new app session shows a dismissed notice again, once", () => {
    const first = raise("local_model_fallback", "local-model-fallback:this-machine", 4);
    dismissEngineNotice(first.id);
    expect(engineNoticeDismissed(first.id)).toBe(true);
    resetEngineNoticesForTests();
    expect(engineNoticeDismissed(first.id)).toBe(false);
  });

  it("236 decisions of one project are one notice with a count", () => {
    const ids = new Set<string>();
    let last = 0;
    for (let n = 1; n <= 236; n += 1) {
      const notice = raise("project_added", "guard:/work/p:Decision needed", n, n);
      ids.add(notice.id);
      last = notice.count;
    }
    expect(ids.size).toBe(1);
    expect(last).toBe(236);
  });

  it("an engine that sends no key yet is told apart by its id, one notice each, as before", () => {
    const a = engineNotice({ kind: "job_failure", id: 7, title: "T", body: "B" })!;
    const b = engineNotice({ kind: "job_failure", id: 8, title: "T", body: "B" })!;
    expect(a.id).not.toBe(b.id);
  });

  for (const tone of ["error", "info"] as const) {
    it(`a ${tone} card raised twice is one card with a count; dismissed, it stays out until it clears and happens again`, () => {
      const raise = () => (tone === "error" ? reportError("k:x", "Title", "reason") : reportInfo("k:x", "Title", "plain"));
      raise();
      raise();
      expect(loadErrorNotices()).toHaveLength(1);
      expect(loadErrorNotices()[0]!.count).toBe(2);
      dismissError("k:x");
      raise();
      raise();
      expect(loadErrorNotices()).toHaveLength(0);
      clearError("k:x");
      raise();
      expect(loadErrorNotices()).toHaveLength(1);
    });
  }
});
