// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { isWebClient } from "../../../platform/web/mode";

/**
 * What a terminal showed, kept across a restart. A shell does not outlive
 * Watchman, so a restored terminal tab starts a new one; the scrollback it had
 * is saved per tab id and written back before that new shell starts.
 */

/** Rows of scrollback a restored terminal gets back. */
export const HISTORY_ROWS = 1000;
/** Fewer rows than this is not worth restoring. */
const MIN_HISTORY_ROWS = 50;
/**
 * Characters sent to be saved. At most 3 UTF-8 bytes each (4 for a pair of
 * two), so this stays under the backend's 2 MB limit whatever the text is.
 */
export const MAX_HISTORY_CHARS = 512 * 1024;
/** Saved once output has been quiet this long... */
export const SAVE_IDLE_MS = 2_000;
/** ...and at least this often while it never is. */
export const SAVE_MAX_WAIT_MS = 15_000;

const ERROR_KEY = "terminal-history";
const ESC = "\x1b";

/**
 * Each terminal's latest save, however far along. A view that remounts (a pane
 * moved to another tab) loads what its previous mount saved on close, so the
 * load waits for that save to land.
 */
const lastSave = new Map<string, Promise<void>>();

// The web client (a browser on the bridge, the phone app among them) restores
// no terminal tabs after a restart, and its shells' output is not the desktop's
// to keep: it reads and writes no history. The bridge carries none of these
// commands either (`platform/web/bridge.ts`).

export const loadTerminalHistory = (id: string): Promise<string | null> =>
  isWebClient()
    ? Promise.resolve(null)
    : (lastSave.get(id) ?? Promise.resolve()).then(() =>
        invoke<string | null>("terminal_history_load", { id }),
      );

export const saveTerminalHistory = (id: string, data: string): Promise<void> =>
  isWebClient()
    ? Promise.resolve()
    : invoke<void>("terminal_history_save", { id, data });

/** Drops every saved history except these terminals'. */
export const retainTerminalHistory = (ids: string[]): Promise<void> =>
  isWebClient()
    ? Promise.resolve()
    : invoke<void>("terminal_history_retain", { ids });

/**
 * The terminal's scrollback as terminal input, losing its oldest rows when it
 * is too large to keep. `serialize(rows)` renders the last `rows` rows.
 */
export function serializeHistory(serialize: (rows: number) => string): string | null {
  for (let rows = HISTORY_ROWS; rows >= MIN_HISTORY_ROWS; rows = Math.floor(rows / 2)) {
    const text = serialize(rows);
    if (text.length <= MAX_HISTORY_CHARS) return text;
  }
  return null;
}

/** Cursor moves, erases and colors: all the serializer writes (`m A B C D G H J K`). */
const REPLAYABLE_CSI = /^[0-9;:]*[mABCDGHJK]$/;

/**
 * Keeps only text, line breaks and the sequences above. The file is replayed
 * into a live terminal, and a query in it (a cursor report, a color request)
 * would be answered straight into the new shell's input.
 */
export function replayableHistory(saved: string): string {
  let out = "";
  let i = 0;
  while (i < saved.length) {
    const ch = saved[i];
    if (ch === ESC) {
      const next = saved[i + 1];
      if (next === "[") {
        let end = i + 2;
        while (end < saved.length && !isCsiFinal(saved.charCodeAt(end))) end++;
        const body = saved.slice(i + 2, end + 1);
        if (REPLAYABLE_CSI.test(body)) out += ESC + "[" + body;
        i = end + 1;
      } else if (next === "]" || next === "P" || next === "X" || next === "^" || next === "_") {
        i = stringEnd(saved, i + 2);
      } else {
        i += 2;
      }
      continue;
    }
    const code = saved.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code <= 0x9f)) out += ch;
    else if (ch === "\r" || ch === "\n" || ch === "\t") out += ch;
    i++;
  }
  return out;
}

const isCsiFinal = (code: number) => code >= 0x40 && code <= 0x7e;

/** Past an OSC/DCS-style string: its BEL or ST terminator, or the end. */
function stringEnd(text: string, from: number): number {
  for (let i = from; i < text.length; i++) {
    if (text[i] === "\x07") return i + 1;
    if (text[i] === ESC && text[i + 1] === "\\") return i + 2;
  }
  return text.length;
}

/** What a restored terminal is given before its new shell starts, or null. */
export function restoredHistory(saved: string | null | undefined): string | null {
  const text = saved ? replayableHistory(saved) : "";
  const visible = text.replace(/\x1b\[[0-9;:]*[\x40-\x7e]/g, "");
  if (!visible.trim()) return null;
  return `${text}\x1b[0m\r\n\x1b[2m[Restored. The shell was restarted.]\x1b[0m\r\n`;
}

export type HistoryTracker = {
  /** The terminal printed something. */
  touched(): void;
  /** Saves what is unsaved and stops. The view is about to go. */
  close(): void;
};

/** Every open terminal's pending save, so a quit can write them all. */
const open = new Map<string, () => Promise<void>>();

/**
 * Every open terminal's scrollback, read now. An agent's `terminal.read`
 * (`agent-app/model/agentTools.ts`) reads what the owner sees, not the last
 * save, which lags the screen by up to SAVE_MAX_WAIT_MS.
 */
const live = new Map<string, () => string | null>();

/**
 * A terminal's recent output as terminal input (with its escape sequences):
 * the open view's scrollback, else the saved history, else null.
 */
export async function readTerminalOutput(id: string): Promise<string | null> {
  const snapshot = live.get(id);
  if (snapshot) {
    try {
      const text = snapshot();
      if (text != null) return text;
    } catch {
      // The view is closing; its last save below is what it showed.
    }
  }
  return loadTerminalHistory(id);
}

/**
 * Saves a terminal's history once its output settles, and on close. Failures
 * go to one error card for all terminals, and a later save that works clears it.
 */
export function trackTerminalHistory(
  id: string,
  snapshot: () => string | null,
  save: (id: string, data: string) => Promise<void> = saveTerminalHistory,
): HistoryTracker {
  let dirty = false;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  /** Saves run one after another, so an older one can't land last. */
  let saving: Promise<void> = Promise.resolve();

  const cancel = () => {
    clearTimeout(idle);
    clearTimeout(deadline);
    idle = undefined;
    deadline = undefined;
  };

  /** Reads the terminal now, while it exists; only the write waits its turn. */
  const flush = (): Promise<void> => {
    cancel();
    if (!dirty) return saving;
    dirty = false;
    let data: string | null;
    try {
      data = snapshot();
    } catch (error) {
      reportError(ERROR_KEY, "Terminal history not saved", {
        say: "This terminal's history was not saved. After a restart its latest output may be missing.",
        details: reasonText(error),
      });
      return saving;
    }
    if (data == null) return saving;
    const text = data;
    const queued = saving.then(() =>
      save(id, text).then(
        () => clearError(ERROR_KEY),
        (error: unknown) =>
          reportError(
            ERROR_KEY,
            "Terminal history not saved",
            {
              say: "This terminal's history was not saved. After a restart its latest output will be missing.",
              details: reasonText(error),
            },
          ),
      ),
    );
    saving = queued;
    lastSave.set(id, queued);
    void queued.then(() => {
      if (lastSave.get(id) === queued) lastSave.delete(id);
    });
    return saving;
  };

  open.set(id, flush);
  live.set(id, snapshot);
  return {
    touched() {
      if (closed) return;
      dirty = true;
      clearTimeout(idle);
      idle = setTimeout(() => void flush(), SAVE_IDLE_MS);
      deadline ??= setTimeout(() => void flush(), SAVE_MAX_WAIT_MS);
    },
    close() {
      if (closed) return;
      closed = true;
      if (open.get(id) === flush) open.delete(id);
      if (live.get(id) === snapshot) live.delete(id);
      void flush();
    },
  };
}

/** Writes every open terminal's unsaved history. Called before a quit or reload. */
export async function flushTerminalHistories(): Promise<void> {
  await Promise.all([...open.values()].map((flush) => flush()));
}
