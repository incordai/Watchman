import { afterEach, describe, expect, it, vi } from "vitest";
import { newTerminalFile } from "../../workspace/model/layout";
import {
  confirmCloseTerminal,
  confirmCloseTerminals,
  lastTerminalCloseAction,
  stopForegroundProgram,
} from "./terminalClose";

const getPtyStatus = vi.fn();
const writePty = vi.fn();
const ask = vi.fn();

vi.mock("../../../platform/tauri/pty", () => ({
  getPtyStatus: (...args: unknown[]) => getPtyStatus(...args),
  writePty: (...args: unknown[]) => writePty(...args),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  ask: (...args: unknown[]) => ask(...args),
}));

const dialogOptions = { title: "Watchman", kind: "warning" } as const;

describe("confirmCloseTerminal", () => {
  afterEach(() => {
    getPtyStatus.mockReset();
    ask.mockReset();
  });

  it("allows close when only the shell is foreground", async () => {
    const file = newTerminalFile("/repo");
    getPtyStatus.mockResolvedValue({ foreground: null });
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
});

describe("confirmCloseTerminals", () => {
  afterEach(() => {
    getPtyStatus.mockReset();
    ask.mockReset();
  });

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
});

describe("closing the terminal panel's last terminal", () => {
  afterEach(() => {
    getPtyStatus.mockReset();
    writePty.mockReset();
    ask.mockReset();
  });

  it("hides the panel and keeps the shell when nothing is running", async () => {
    getPtyStatus.mockResolvedValue({ foreground: null });
    await expect(lastTerminalCloseAction(newTerminalFile("/repo"))).resolves.toBe("hide");
    expect(ask).not.toHaveBeenCalled();
  });

  it("asks before stopping a running program, and does nothing when told no", async () => {
    const file = newTerminalFile("/repo", "dev");
    getPtyStatus.mockResolvedValue({ foreground: "vite" });
    ask.mockResolvedValue(true);
    await expect(lastTerminalCloseAction(file)).resolves.toBe("stop");
    expect(ask).toHaveBeenCalledWith(
      '"vite" is still running in dev. Stop it and hide the terminal panel?',
      { title: "Watchman", kind: "warning", okLabel: "Stop", cancelLabel: "Cancel" },
    );
    ask.mockResolvedValue(false);
    await expect(lastTerminalCloseAction(file)).resolves.toBe("cancel");
  });

  it("closes a terminal whose shell is already gone", async () => {
    getPtyStatus.mockRejectedValue(new Error("no such terminal"));
    await expect(lastTerminalCloseAction(newTerminalFile("/repo"))).resolves.toBe("close");
  });

  it("stops the program with the terminal's own interrupt", async () => {
    const file = newTerminalFile("/repo");
    writePty.mockResolvedValue(undefined);
    await stopForegroundProgram(file);
    expect(writePty).toHaveBeenCalledWith(file.id, "\u0003");
  });
});
