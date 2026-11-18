// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import {
  finishSessionScratch,
  SCRATCH_KEEP_SECS,
  SESSION_TEMP_PATH,
} from "./sessionScratch";

describe("finishSessionScratch", () => {
  it("asks the engine to end the agent's own session, keeping what was used lately", async () => {
    const call = vi.fn().mockResolvedValue({ removed: 3 });
    await finishSessionScratch(" 4ea89522-f896 ", call);
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith(SESSION_TEMP_PATH, {
      json: { op: "finish", session_id: "4ea89522-f896", keep_secs: SCRATCH_KEEP_SECS },
      timeoutMs: 15_000,
    });
    expect(SESSION_TEMP_PATH).toBe("/v1/memory/session/temp");
    expect(SCRATCH_KEEP_SECS).toBe(7200);
  });

  it("does nothing for a session the agent never gave an id", async () => {
    const call = vi.fn();
    await finishSessionScratch(undefined, call);
    await finishSessionScratch("   ", call);
    expect(call).not.toHaveBeenCalled();
  });

  it("never fails the removal when the engine is down", async () => {
    const call = vi.fn().mockRejectedValue(new Error("engine unreachable"));
    await expect(finishSessionScratch("abc", call)).resolves.toBeUndefined();
  });
});
