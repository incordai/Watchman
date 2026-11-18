// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import { newTerminalFile } from "../../workspace/model/layout";
import { confirmCloseTerminal, confirmCloseTerminals } from "./terminalClose";

const getPtyStatus = vi.fn();
const getPtyBusy = vi.fn();
const ask = vi.fn();

vi.mock("../../../platform/tauri/pty", () => ({
  getPtyStatus: (...args: unknown[]) => getPtyStatus(...args),
  getPtyBusy: (...args: unknown[]) => getPtyBusy(...args),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  ask: (...args: unknown[]) => ask(...args),
}));

const dialogOptions = { title: "Watchman", kind: "warning" } as const;

afterEach(() => {
  getPtyStatus.mockReset();
  getPtyBusy.mockReset();
  ask.mockReset();
});

describe("confirmCloseTerminal", () => {
  it("allows close when only the shell is foreground", async () => {
    const file = newTerminalFile("/repo");
    getPtyStatus.mockResolvedValue({ foreground: null });
    getPtyBusy.mockResolvedValue(false);
    await expect(confirmCloseTerminal(file)).resolves.toBe(true);
    expect(getPtyStatus).toHaveBeenCalledWith(file.id);
    expect(ask).not.toHaveBeenCalled();
  });

  it("prompts when a process is running", async () => {
    const file = newTerminalFile("/repo", "agent-terminal");
    getPtyStatus.mockResolvedValue({ foreground: "npm" });
    ask.mockResolvedValue(false);
    await expect(confirmCloseTerminal(file)).resolves.toBe(false);
    expect(ask).toHaveBeenCalledWith(
      '"npm" is still running in agent-terminal. Close this terminal anyway?',
      dialogOptions,
    );
  });

  // Windows: `pty_status` names nothing for a plain shell, so `npm run dev` is
  // known only from `pty_shell_state`'s busy (the shell has a child process).
  it("prompts on Windows, where only busy knows a program runs", async () => {
    const file = newTerminalFile("/repo", "dev");
    getPtyStatus.mockResolvedValue({ foreground: null });
    getPtyBusy.mockResolvedValue(true);
    ask.mockResolvedValue(false);
    await expect(confirmCloseTerminal(file)).resolves.toBe(false);
    expect(getPtyBusy).toHaveBeenCalledWith(file.id);
    expect(ask).toHaveBeenCalledWith(
      "A program is still running in dev. Close this terminal anyway?",
      dialogOptions,
    );
  });

  it("closes when the owner says so over a running program", async () => {
    getPtyStatus.mockResolvedValue({ foreground: null });
    getPtyBusy.mockResolvedValue(true);
    ask.mockResolvedValue(true);
    await expect(confirmCloseTerminal(newTerminalFile("/repo", "dev"))).resolves.toBe(true);
  });
});

describe("confirmCloseTerminals", () => {
  it("summarizes multiple running terminals", async () => {
    const first = newTerminalFile("/repo", "dev");
    const second = newTerminalFile("/repo", "test");
    getPtyStatus.mockImplementation(async (id: string) => {
      if (id === first.id) return { foreground: "vite" };
      if (id === second.id) return { foreground: "jest" };
      return { foreground: null };
    });
    ask.mockResolvedValue(true);
    await expect(confirmCloseTerminals([first, second])).resolves.toBe(true);
    expect(ask).toHaveBeenCalledWith(
      "These terminals are still running:\n• dev (vite)\n• test (jest)\n\nClose them anyway?",
      dialogOptions,
    );
  });

  it("counts a terminal only busy knows about, without a name", async () => {
    const first = newTerminalFile("/repo", "dev");
    const second = newTerminalFile("/repo", "idle");
    const third = newTerminalFile("/repo", "test");
    getPtyStatus.mockImplementation(async (id: string) => ({
      foreground: id === third.id ? "jest" : null,
    }));
    getPtyBusy.mockImplementation(async (id: string) => id === first.id);
    ask.mockResolvedValue(true);
    await confirmCloseTerminals([first, second, third]);
    expect(ask).toHaveBeenCalledWith(
      "These terminals are still running:\n• dev (a program)\n• test (jest)\n\nClose them anyway?",
      dialogOptions,
    );
  });
});

describe("a terminal whose shell is already gone", () => {
  it("closes without asking", async () => {
    getPtyStatus.mockRejectedValue(new Error("no such terminal"));
    await expect(confirmCloseTerminal(newTerminalFile("/repo"))).resolves.toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });

  it("closes without asking when it goes between the two questions", async () => {
    getPtyStatus.mockResolvedValue({ foreground: null });
    getPtyBusy.mockRejectedValue(new Error("Terminal is not running"));
    await expect(confirmCloseTerminal(newTerminalFile("/repo"))).resolves.toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });
});
