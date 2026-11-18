// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { loadErrorNotices, resetErrorNoticesForTests } from "../../notifications/model/errorNotices";
import {
  flushTerminalHistories,
  HISTORY_ROWS,
  loadTerminalHistory,
  MAX_HISTORY_CHARS,
  replayableHistory,
  restoredHistory,
  SAVE_IDLE_MS,
  SAVE_MAX_WAIT_MS,
  serializeHistory,
  trackTerminalHistory,
} from "./terminalHistory";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

describe("replayableHistory", () => {
  it("keeps text, line breaks, colors and cursor moves", () => {
    const saved = "\x1b[38;2;10;20;30;1mred\x1b[0m  gap\x1b[10Cfar\r\n漢字 ✓\tx\r\n\x1b[1A\x1b[2K\x1b[3;4H\x1b[J";
    expect(replayableHistory(saved)).toBe(saved);
  });

  it("drops anything the terminal would answer into the new shell", () => {
    const saved = [
      "a\x1b[6n", // cursor position report
      "b\x1b[c", // device attributes
      "c\x1b]10;?\x07", // foreground color query
      "d\x1b]11;?\x1b\\", // background color query, ST-terminated
      "e\x1bP$qm\x1b\\", // DCS status request
      "f\x1b[?1000h\x1b[?2004h", // mouse and bracketed paste modes
      "g\x1b[18t", // window size report
      "h\x1b7\x1b8", // cursor save/restore
      "i\x07\x00\x05\x7f\x9b", // bell and other controls
    ].join("");
    expect(replayableHistory(saved)).toBe("abcdefghi");
  });

  it("drops an unterminated string to the end rather than replaying it", () => {
    expect(replayableHistory("ok\x1b]52;c;aGk=")).toBe("ok");
    expect(replayableHistory("ok\x1b[12")).toBe("ok");
  });
});

describe("restoredHistory", () => {
  it("is nothing for no history or only blank space", () => {
    expect(restoredHistory(null)).toBeNull();
    expect(restoredHistory("")).toBeNull();
    expect(restoredHistory(" \r\n\x1b[0m\r\n")).toBeNull();
  });

  it("resets the colors and says the shell was restarted", () => {
    expect(restoredHistory("\x1b[31m$ ls")).toBe(
      "\x1b[31m$ ls\x1b[0m\r\n\x1b[2m[Restored. The shell was restarted.]\x1b[0m\r\n",
    );
  });
});

describe("serializeHistory", () => {
  it("asks for the full scrollback first", () => {
    const serialize = vi.fn(() => "text");
    expect(serializeHistory(serialize)).toBe("text");
    expect(serialize).toHaveBeenCalledWith(HISTORY_ROWS);
  });

  it("gives up older rows until it fits, and gives up when it never does", () => {
    const perRow = Math.ceil(MAX_HISTORY_CHARS / 300);
    const rows: number[] = [];
    const fits = serializeHistory((n) => {
      rows.push(n);
      return "x".repeat(n * perRow);
    });
    expect(rows).toEqual([1000, 500, 250]);
    expect(fits?.length).toBe(250 * perRow);
    expect(serializeHistory(() => "x".repeat(MAX_HISTORY_CHARS + 1))).toBeNull();
  });
});

describe("trackTerminalHistory", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetErrorNoticesForTests();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("saves once output has been quiet, and not before", async () => {
    const save = vi.fn(async () => {});
    let screen = "one";
    const tracker = trackTerminalHistory("t1", () => screen, save);
    tracker.touched();
    await vi.advanceTimersByTimeAsync(SAVE_IDLE_MS - 1);
    screen = "two";
    tracker.touched();
    await vi.advanceTimersByTimeAsync(SAVE_IDLE_MS - 1);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledExactlyOnceWith("t1", "two");
    tracker.close();
  });

  it("saves at least every so often while output never stops", async () => {
    const save = vi.fn(async () => {});
    const tracker = trackTerminalHistory("t2", () => "busy", save);
    for (let t = 0; t < SAVE_MAX_WAIT_MS; t += SAVE_IDLE_MS / 2) {
      tracker.touched();
      await vi.advanceTimersByTimeAsync(SAVE_IDLE_MS / 2);
    }
    expect(save).toHaveBeenCalledTimes(1);
    tracker.close();
  });

  it("reads the terminal on close, before it is disposed, and saves nothing when nothing changed", async () => {
    const save = vi.fn(async () => {});
    let disposed = false;
    const tracker = trackTerminalHistory(
      "t3",
      () => {
        if (disposed) throw new Error("disposed");
        return "last";
      },
      save,
    );
    tracker.touched();
    tracker.close();
    disposed = true;
    await vi.runAllTimersAsync();
    expect(save).toHaveBeenCalledExactlyOnceWith("t3", "last");

    const idle = trackTerminalHistory("t4", () => "never", save);
    idle.close();
    await vi.runAllTimersAsync();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("lands saves in the order they were taken", async () => {
    const landed: string[] = [];
    const releases: (() => void)[] = [];
    const save = vi.fn(
      (_id: string, data: string) =>
        new Promise<void>((resolve) => {
          releases.push(() => {
            landed.push(data);
            resolve();
          });
        }),
    );
    let screen = "older";
    const tracker = trackTerminalHistory("t5", () => screen, save);
    tracker.touched();
    await vi.advanceTimersByTimeAsync(SAVE_IDLE_MS);
    screen = "newer";
    tracker.touched();
    tracker.close();
    // The second save waits for the first, however slow the first is.
    expect(save).toHaveBeenCalledTimes(1);
    releases[0]();
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(2);
    releases[1]();
    await vi.advanceTimersByTimeAsync(0);
    expect(landed).toEqual(["older", "newer"]);
  });

  it("puts a failed save on one error card, and a save that works clears it", async () => {
    let fail = true;
    const save = vi.fn(async () => {
      if (fail) throw new Error("disk full");
    });
    const a = trackTerminalHistory("t6", () => "a", save);
    const b = trackTerminalHistory("t7", () => "b", save);
    a.touched();
    b.touched();
    await vi.advanceTimersByTimeAsync(SAVE_IDLE_MS);
    const cards = loadErrorNotices();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ key: "terminal-history", title: "Terminal history not saved", count: 2 });
    expect(cards[0].detail).toContain("disk full");

    fail = false;
    a.touched();
    await vi.advanceTimersByTimeAsync(SAVE_IDLE_MS);
    expect(loadErrorNotices()).toHaveLength(0);
    a.close();
    b.close();
  });

  it("loads a remounted terminal's history only after its previous mount's save lands", async () => {
    let release = () => {};
    const save = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const first = trackTerminalHistory("m1", () => "on close", save);
    first.touched();
    first.close();
    const loaded = loadTerminalHistory("m1");
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(1);
    expect(invoke).not.toHaveBeenCalledWith("terminal_history_load", { id: "m1" });
    release();
    await loaded;
    expect(invoke).toHaveBeenCalledWith("terminal_history_load", { id: "m1" });
  });

  it("writes every open terminal's unsaved output for a quit, and waits for it", async () => {
    const saved: string[] = [];
    const save = vi.fn(async (id: string) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      saved.push(id);
    });
    const a = trackTerminalHistory("q1", () => "a", save);
    const b = trackTerminalHistory("q2", () => "b", save);
    const gone = trackTerminalHistory("q3", () => "c", save);
    a.touched();
    b.touched();
    gone.close();
    const flushed = flushTerminalHistories();
    await vi.advanceTimersByTimeAsync(5);
    await flushed;
    expect(saved.sort()).toEqual(["q1", "q2"]);
    a.close();
    b.close();
  });
});

describe("a real terminal's history", () => {
  it("survives the replay filter unchanged and restores the same screen", async () => {
    // xterm's core only needs `window` to exist; nothing here is rendered.
    const scope = globalThis as Record<string, unknown>;
    scope.window ??= globalThis;
    scope.self ??= globalThis;
    const { Terminal } = await import("@xterm/xterm");
    const { SerializeAddon } = await import("@xterm/addon-serialize");
    const write = (term: InstanceType<typeof Terminal>, data: string) =>
      new Promise<void>((resolve) => term.write(data, resolve));
    const options = { scrollback: 100, excludeAltBuffer: true, excludeModes: true };

    const before = new Terminal({ cols: 40, rows: 6, scrollback: 100 });
    const beforeAddon = new SerializeAddon();
    before.loadAddon(beforeAddon);
    await write(
      before,
      "\x1b[1;4;38;2;10;20;30;48;5;200mstyled\x1b[0m  gap\x1b[10Cfar\r\n" +
        "漢字 wide ✓\r\n" +
        "x".repeat(90) +
        "\r\n\x1b[7minverse\x1b[27m \x1b[3mital\x1b[0m\r\n" +
        "\x1b[?2004h\x1b]8;;https://example.com\x07link\x1b]8;;\x07\r\n" +
        Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\r\n") +
        "\r\n$ \x1b[?1049hfull-screen program",
    );
    const saved = beforeAddon.serialize(options);
    expect(saved).toContain("line 19");
    expect(saved).not.toContain("full-screen program");
    expect(replayableHistory(saved)).toBe(saved);

    const after = new Terminal({ cols: 40, rows: 6, scrollback: 100 });
    const afterAddon = new SerializeAddon();
    after.loadAddon(afterAddon);
    await write(after, replayableHistory(saved));
    expect(afterAddon.serialize(options)).toBe(saved);
    before.dispose();
    after.dispose();
  });
});
