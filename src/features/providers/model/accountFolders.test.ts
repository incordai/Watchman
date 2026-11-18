// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, expect, it, vi } from "vitest";

const calls: unknown[][] = [];
let folder: string | null = "C:/data/provider-accounts/codex/account-1";
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => {
    calls.push(args);
    return Promise.resolve(folder);
  },
}));
const engine = { body: {} as unknown, sent: [] as { path: string; init: unknown }[] };
vi.mock("../../memory/model/memoryEngine", async (actual) => ({
  ...(await actual<typeof import("../../memory/model/memoryEngine")>()),
  engineJson: vi.fn(async (path: string, init: unknown) => {
    engine.sent.push({ path, init });
    return engine.body;
  }),
}));
const logged: string[][] = [];
vi.mock("../../../shared/appLog", () => ({ appLog: (event: string, detail: string) => logged.push([event, detail]) }));

import { registerAccountFolder } from "./accountFolders";

beforeEach(() => {
  calls.length = 0;
  engine.sent = [];
  logged.length = 0;
  folder = "C:/data/provider-accounts/codex/account-1";
});

// The owner, 2026-10-26: Incord must install itself into a new account's
// folder with nothing to run. The account's folder goes to the engine.
it("hands a new account's own folder to the engine to install Incord into", async () => {
  engine.body = { ok: true, added: true, steps: [{ id: "trust:codex", status: "ok" }] };
  const ok = await registerAccountFolder({ id: "account-1", provider: "codex", label: "Work" });
  expect(ok).toBe(true);
  expect(calls).toEqual([["provider_account_folder", { provider: "codex", accountId: "account-1" }]]);
  expect(engine.sent).toEqual([
    { path: "/v1/memory/providers/codex/profiles", init: { json: { dir: "C:/data/provider-accounts/codex/account-1" } } },
  ]);
  expect(logged[0][0]).toBe("account.setup");
});

it("says so, in the log, when a step failed", async () => {
  engine.body = { ok: false, steps: [{ label: "Codex hook trust", status: "failed", detail: "codex app-server did not answer" }] };
  expect(await registerAccountFolder({ id: "account-1", provider: "codex", label: "Work" })).toBe(false);
  expect(logged[0]).toEqual(["account.setup_failed", expect.stringContaining("Codex hook trust: codex app-server did not answer")]);
});

it("leaves the default account to the engine's own setup", async () => {
  expect(await registerAccountFolder({ id: "default", provider: "codex", label: "Default", isDefault: true })).toBe(true);
  expect(calls).toEqual([]);
  expect(engine.sent).toEqual([]);
});
