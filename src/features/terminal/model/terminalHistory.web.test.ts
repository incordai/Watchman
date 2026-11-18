// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { markWebClient, resetWebMode } from "../../../platform/web/mode";
import {
  loadTerminalHistory,
  retainTerminalHistory,
  saveTerminalHistory,
} from "./terminalHistory";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => "saved") }));

afterEach(() => {
  resetWebMode();
  vi.mocked(invoke).mockClear();
});

describe("terminal history in the web client", () => {
  it("is kept by the desktop window", async () => {
    await expect(loadTerminalHistory("t-1")).resolves.toBe("saved");
    expect(invoke).toHaveBeenCalledWith("terminal_history_load", { id: "t-1" });
  });

  it("is neither read nor written from a browser on the bridge", async () => {
    markWebClient();
    await expect(loadTerminalHistory("t-1")).resolves.toBeNull();
    await saveTerminalHistory("t-1", "output");
    await retainTerminalHistory(["t-1"]);
    expect(invoke).not.toHaveBeenCalled();
  });
});
