// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import { ENGINE_API } from "../../../config/engineApi";
import { engineJson } from "../../memory/model/memoryEngine";
import { copyIn, moveIn, renameIn } from "./ownerImport";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, string>) => {
    if (command === "copy_path" || command === "move_path") return `${args.destParent}/${args.from.split("/").pop()}`;
    if (command === "rename_path") return `${args.path.slice(0, args.path.lastIndexOf("/"))}/${args.name}`;
    throw new Error(`Unexpected command: ${command}`);
  }),
}));

vi.mock("../../memory/model/memoryEngine", () => ({ engineJson: vi.fn(async () => ({ sessions: 1, files: 1 })) }));

const adopts = () => vi.mocked(engineJson).mock.calls.map(([path, init]) => ({ path, items: (init as { json: { items: unknown } }).json.items }));

describe("the owner's import joins the session baselines (ownerImport.ts)", () => {
  beforeEach(() => vi.mocked(engineJson).mockClear());

  /** Every copy, move and rename Watchman makes for the owner tells the engine where the file is and where it came from. */
  it("adopts each copy, move and rename with its source", async () => {
    expect(await copyIn("/Users/me/Desktop/a.ts", "/p/src")).toBe("/p/src/a.ts");
    expect(await moveIn("/p/lib/b.ts", "/p/src")).toBe("/p/src/b.ts");
    expect(await renameIn("/p/src/c.ts", "d.ts")).toBe("/p/src/d.ts");
    expect(adopts()).toEqual([
      { path: ENGINE_API.guard.baselineAdopt, items: [{ path: "/p/src/a.ts", from: "/Users/me/Desktop/a.ts" }] },
      { path: ENGINE_API.guard.baselineAdopt, items: [{ path: "/p/src/b.ts", from: "/p/lib/b.ts" }] },
      { path: ENGINE_API.guard.baselineAdopt, items: [{ path: "/p/src/d.ts", from: "/p/src/c.ts" }] },
    ]);
  });

  /** A rename to the same name moves nothing and tells the engine nothing. */
  it("adopts nothing when nothing moved", async () => {
    expect(await renameIn("/p/src/c.ts", "c.ts")).toBe("/p/src/c.ts");
    expect(adopts()).toEqual([]);
  });

  /** An engine that refuses or is down leaves the import judged; the copy the owner asked for still stands. */
  it("keeps the copy when the engine does not answer", async () => {
    vi.mocked(engineJson).mockRejectedValueOnce(new Error("memory engine answered 403"));
    await expect(copyIn("/Users/me/Desktop/a.ts", "/p/src")).resolves.toBe("/p/src/a.ts");
  });
});
