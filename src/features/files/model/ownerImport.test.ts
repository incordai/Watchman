// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import { ENGINE_API } from "../../../config/engineApi";
import { fetchEngine } from "../../memory/model/memoryEngine";
import { adoptStaged, copyIn, moveIn, renameIn } from "./ownerImport";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, string>) => {
    if (command === "engine_owner_key") return "k".repeat(64);
    if (command === "copy_path" || command === "move_path") return `${args.destParent}/${args.from.split("/").pop()}`;
    if (command === "rename_path") return `${args.path.slice(0, args.path.lastIndexOf("/"))}/${args.name}`;
    throw new Error(`Unexpected command: ${command}`);
  }),
}));

vi.mock("../../memory/model/memoryEngine", () => ({ fetchEngine: vi.fn(async () => new Response("{}", { status: 200 })) }));

/** Each adoption the engine was asked for: its route, its owner key and its items. */
const adopts = () =>
  vi.mocked(fetchEngine).mock.calls.map(([path, init]) => ({
    path,
    key: (init?.headers as Record<string, string>)["x-incord-owner-key"],
    items: JSON.parse(String(init?.body)).items,
  }));

describe("the owner's import joins the starting point (ownerImport.ts)", () => {
  beforeEach(() => vi.mocked(fetchEngine).mockClear());

  /** Every copy, move and rename Watchman makes for the owner tells the engine, with the owner app's key, where it is now and where it came from. */
  it("adopts each copy, move and rename with its source and the owner app's key", async () => {
    expect(await copyIn("/Users/me/Desktop/a.ts", "/p/src")).toBe("/p/src/a.ts");
    expect(await moveIn("/p/lib/b.ts", "/p/src")).toBe("/p/src/b.ts");
    expect(await renameIn("/p/src/c.ts", "d.ts")).toBe("/p/src/d.ts");
    const key = "k".repeat(64);
    expect(adopts()).toEqual([
      { path: ENGINE_API.guard.baselineAdopt, key, items: [{ path: "/p/src/a.ts", from: "/Users/me/Desktop/a.ts" }] },
      { path: ENGINE_API.guard.baselineAdopt, key, items: [{ path: "/p/src/b.ts", from: "/p/lib/b.ts" }] },
      { path: ENGINE_API.guard.baselineAdopt, key, items: [{ path: "/p/src/d.ts", from: "/p/src/c.ts" }] },
    ]);
  });

  /** A rename to the same name moves nothing and tells the engine nothing. */
  it("adopts nothing when nothing moved", async () => {
    expect(await renameIn("/p/src/c.ts", "c.ts")).toBe("/p/src/c.ts");
    expect(adopts()).toEqual([]);
  });

  /**
   * The owner's own commit names exactly the content the secret scan read (the engine's third review, 2026-11-24, FO-4), and
   * the approved secret files by path; a refusal rejects, so no commit is made. Fails if the scanned content is not sent, or a
   * refusal is swallowed.
   */
  it("sends the owner's commit with exactly the scanned content, and rejects a refusal", async () => {
    const scanned = [{ path: "config.env", blob: "b".repeat(40) }];
    await adoptStaged("/p", ["config.env"], scanned);
    const [, init] = vi.mocked(fetchEngine).mock.calls[0];
    expect(JSON.parse(String(init?.body))).toEqual({ items: [{ path: "/p", staged: true, expect: scanned }], allow_secrets: ["config.env"] });
    vi.mocked(fetchEngine).mockResolvedValueOnce(new Response("the staged files changed", { status: 400 }));
    await expect(adoptStaged("/p", [], scanned)).rejects.toThrow("the staged files changed");
  });

  /** An engine that refuses or is down leaves the import judged; the copy the owner asked for still stands. */
  it("keeps the copy when the engine refuses or does not answer", async () => {
    vi.mocked(fetchEngine).mockResolvedValueOnce(new Response("no", { status: 403 }));
    await expect(copyIn("/Users/me/Desktop/a.ts", "/p/src")).resolves.toBe("/p/src/a.ts");
    vi.mocked(fetchEngine).mockRejectedValueOnce(new Error("engine down"));
    await expect(copyIn("/Users/me/Desktop/a.ts", "/p/src")).resolves.toBe("/p/src/a.ts");
  });
});
