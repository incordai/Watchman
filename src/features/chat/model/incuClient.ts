// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * ZERO-MCP COMPUTER-USE CLIENT + REVERSAL (UNDO) STACK FOR UMA (Voice + Chat):
 * Routes directly through Watchman's supervised `incu` Tauri bridge (`incu_call`,
 * `incu_ensure`, `incu_stop`) — backed by `incu http` on loopback — so Uma can
 * search/open system apps, open famous social/productivity sites in Chrome/Safari,
 * copy/paste clipboard, read/write/organize user folders, drive accessibility UI
 * elements, replay 0-token routines, stop instantly on voice command, AND
 * cleanly revert / undo / close / reinstate recent actions on voice command.
 */

import { invoke } from "@tauri-apps/api/core";

export interface IncuCallResponse {
  ok?: boolean;
  isError?: boolean;
  error?: string;
  content?: Array<{ type?: string; text?: string }>;
}

export interface IncuStatus {
  running: boolean;
  origin: string;
  managed: boolean;
  incuFound: boolean;
  error?: string | null;
}

export type IncuCaller = (
  tool: string,
  argumentsObj: Record<string, unknown>,
) => Promise<IncuCallResponse>;

export type UmaReversalEntry =
  | {
      kind: "file_moves";
      label: string;
      atMs: number;
      moves: Array<{ from: string; to: string }>;
    }
  | {
      kind: "file_write";
      label: string;
      atMs: number;
      path: string;
      hadPrevious: boolean;
      previousContent: string;
    }
  | {
      kind: "clipboard";
      label: string;
      atMs: number;
      previousText: string;
    }
  | {
      kind: "opened_window";
      label: string;
      atMs: number;
      isBrowserTab: boolean;
      target: string;
    }
  | {
      kind: "note_write";
      label: string;
      atMs: number;
      id: string;
      previousTitle: string;
      previousBody: string;
      previousTags: string[];
      restore: () => Promise<{ ok: boolean; detail: string }>;
    };

const MAX_REVERSAL_STACK = 30;
const reversalStack: UmaReversalEntry[] = [];

let testOverrideCaller: IncuCaller | null = null;
let testOverrideStopper: (() => Promise<boolean>) | null = null;

/** Test hook for unit tests without a live Tauri backend. */
export function setIncuTestDriver(
  caller: IncuCaller | null,
  stopper: (() => Promise<boolean>) | null = null,
): void {
  testOverrideCaller = caller;
  testOverrideStopper = stopper;
  if (caller === null) reversalStack.length = 0;
}

export function pushUmaReversal(entry: UmaReversalEntry): void {
  reversalStack.push(entry);
  if (reversalStack.length > MAX_REVERSAL_STACK) {
    reversalStack.splice(0, reversalStack.length - MAX_REVERSAL_STACK);
  }
}

export function listUmaReversals(limit = 6): Array<{ kind: string; label: string; atMs: number }> {
  return reversalStack
    .slice(-Math.max(1, limit))
    .reverse()
    .map((e) => ({ kind: e.kind, label: e.label, atMs: e.atMs }));
}

export function clearUmaReversals(): void {
  reversalStack.length = 0;
}

/** Extract concatenated plain text from an `incu` HTTP tool response. */
export function incuResponseText(resp: IncuCallResponse | null | undefined): string {
  if (!resp) return "";
  if (Array.isArray(resp.content)) {
    const joined = resp.content
      .filter((c) => c?.type === "text" && typeof c.text === "string")
      .map((c) => c.text as string)
      .join("\n")
      .trim();
    if (joined) return joined;
  }
  if (typeof resp.error === "string" && resp.error.trim()) return resp.error.trim();
  return "";
}

/** Call any `incu` desktop tool over Watchman's supervised Tauri → loopback HTTP bridge. */
export async function callIncuTool(
  tool: string,
  argumentsObj: Record<string, unknown> = {},
): Promise<{ ok: boolean; text: string; raw: IncuCallResponse }> {
  const raw = testOverrideCaller
    ? await testOverrideCaller(tool, argumentsObj)
    : await invoke<IncuCallResponse>("incu_call", {
        tool,
        arguments: argumentsObj,
      });
  const text = incuResponseText(raw);
  const failed = raw?.ok === false || raw?.isError === true;
  if (failed) {
    return { ok: false, text: text || `incu tool '${tool}' failed`, raw };
  }
  return { ok: true, text, raw };
}

/**
 * Execute an `incu` desktop mutation WITH automatic reversal-stack snapshotting
 * so the owner can say "undo", "revert", "close that", or "reinstate" anytime.
 */
export async function callIncuReversible(
  tool: string,
  argumentsObj: Record<string, unknown>,
): Promise<{ ok: boolean; text: string; raw: IncuCallResponse }> {
  let prevClipboard: string | null = null;
  let prevFile: { exists: boolean; content: string } | null = null;

  if (tool === "clipboard_set") {
    const snap = await callIncuTool("clipboard_get", {}).catch(() => null);
    if (snap?.ok) {
      try {
        const parsed = JSON.parse(snap.text) as { text?: unknown };
        prevClipboard = typeof parsed.text === "string" ? parsed.text : "";
      } catch {
        prevClipboard = snap.text;
      }
    }
  } else if (tool === "file_write" && typeof argumentsObj.path === "string" && argumentsObj.path.trim()) {
    const snap = await callIncuTool("file_read", { path: argumentsObj.path.trim(), max_chars: 32_000 }).catch(
      () => null,
    );
    if (snap?.ok) {
      try {
        const parsed = JSON.parse(snap.text) as { content?: unknown };
        prevFile = { exists: true, content: typeof parsed.content === "string" ? parsed.content : "" };
      } catch {
        prevFile = { exists: true, content: snap.text };
      }
    } else {
      prevFile = { exists: false, content: "" };
    }
  }

  const res = await callIncuTool(tool, argumentsObj);
  if (!res.ok) return res;

  const now = Date.now();
  if (tool === "clipboard_set" && prevClipboard !== null) {
    pushUmaReversal({
      kind: "clipboard",
      label: "Updated clipboard",
      atMs: now,
      previousText: prevClipboard,
    });
  } else if (tool === "file_write" && typeof argumentsObj.path === "string") {
    pushUmaReversal({
      kind: "file_write",
      label: `Wrote ${argumentsObj.path}`,
      atMs: now,
      path: argumentsObj.path,
      hadPrevious: prevFile?.exists === true,
      previousContent: prevFile?.content ?? "",
    });
  } else if (tool === "file_organize" && argumentsObj.dry_run !== true) {
    try {
      const parsed = JSON.parse(res.text) as {
        mode?: string;
        from?: string;
        to?: string;
        folder?: string;
        moves?: Array<{ file?: string; to?: string }>;
      };
      if (parsed.mode === "move" && parsed.from && parsed.to) {
        pushUmaReversal({
          kind: "file_moves",
          label: `Moved ${parsed.from} → ${parsed.to}`,
          atMs: now,
          moves: [{ from: parsed.from, to: parsed.to }],
        });
      } else if (parsed.mode === "sort_by_type" && parsed.folder && Array.isArray(parsed.moves) && parsed.moves.length > 0) {
        const sep = parsed.folder.includes("\\") ? "\\" : "/";
        const base = parsed.folder.replace(/[\\/]+$/, "");
        const moves = parsed.moves
          .filter((m): m is { file: string; to: string } => typeof m.file === "string" && typeof m.to === "string")
          .map((m) => ({ from: `${base}${sep}${m.file}`, to: m.to }));
        if (moves.length > 0) {
          pushUmaReversal({
            kind: "file_moves",
            label: `Sorted ${moves.length} file(s) in ${parsed.folder}`,
            atMs: now,
            moves,
          });
        }
      }
    } catch {
      // Non-JSON response: skip manifest recording.
    }
  } else if (tool === "open_url") {
    const label = String(argumentsObj.site ?? argumentsObj.url ?? argumentsObj.query ?? "web page");
    pushUmaReversal({
      kind: "opened_window",
      label: `Opened ${label} in browser`,
      atMs: now,
      isBrowserTab: true,
      target: label,
    });
  } else if (tool === "open_app" || tool === "file_open") {
    const label = String(argumentsObj.name ?? argumentsObj.path ?? "app");
    pushUmaReversal({
      kind: "opened_window",
      label: `Opened ${label}`,
      atMs: now,
      isBrowserTab: false,
      target: label,
    });
  }

  return res;
}

/**
 * Reverse / undo / close / reinstate the last `steps` actions Uma performed.
 */
export async function undoLastUmaActions(steps = 1): Promise<{
  ok: boolean;
  reverted: string[];
  errors: string[];
}> {
  const count = Math.max(1, Math.min(Math.floor(steps) || 1, 5));
  const reverted: string[] = [];
  const errors: string[] = [];

  if (reversalStack.length === 0) {
    return {
      ok: false,
      reverted: [],
      errors: ["No recent reversible Uma action is on the undo stack."],
    };
  }

  const isMac = typeof navigator !== "undefined" && /mac/i.test(navigator.platform || navigator.userAgent || "");

  for (let i = 0; i < count; i += 1) {
    const entry = reversalStack.pop();
    if (!entry) break;
    if (entry.kind === "file_moves") {
      let restored = 0;
      for (const mv of [...entry.moves].reverse()) {
        const back = await callIncuTool("file_organize", {
          mode: "move",
          source: mv.to,
          destination: mv.from,
          dry_run: false,
        });
        if (back.ok) restored += 1;
        else errors.push(`Could not reinstate ${mv.to} → ${mv.from}: ${back.text}`);
      }
      reverted.push(`Reinstated ${restored}/${entry.moves.length} file(s) from "${entry.label}"`);
    } else if (entry.kind === "file_write") {
      if (entry.hadPrevious) {
        const back = await callIncuTool("file_write", {
          path: entry.path,
          content: entry.previousContent,
          append: false,
        });
        if (back.ok) reverted.push(`Restored previous contents of ${entry.path}`);
        else errors.push(`Could not restore ${entry.path}: ${back.text}`);
      } else {
        reverted.push(`Noted "${entry.path}" was newly created (left intact for safety; delete manually if unwanted)`);
      }
    } else if (entry.kind === "clipboard") {
      const back = await callIncuTool("clipboard_set", { text: entry.previousText });
      if (back.ok) reverted.push("Restored previous clipboard text");
      else errors.push(`Could not restore clipboard: ${back.text}`);
    } else if (entry.kind === "opened_window") {
      const keys = entry.isBrowserTab
        ? isMac
          ? ["meta", "w"]
          : ["control", "w"]
        : isMac
          ? ["meta", "w"]
          : ["alt", "f4"];
      const closed = await callIncuTool("key", { keys });
      if (closed.ok) reverted.push(`Closed "${entry.target}" (${keys.join("+")})`);
      else errors.push(`Could not close "${entry.target}": ${closed.text}`);
    } else if (entry.kind === "note_write") {
      const back = await entry.restore();
      if (back.ok) reverted.push(`Reverted note "${entry.previousTitle}"`);
      else errors.push(back.detail);
    }
  }

  return { ok: errors.length === 0 && reverted.length > 0, reverted, errors };
}

/** Instant voice kill switch: stops any running `incu` desktop action/watch immediately. */
export async function stopIncuComputerUse(): Promise<boolean> {
  if (testOverrideStopper) return testOverrideStopper();
  return invoke<boolean>("incu_stop");
}

/** Social platform compose/upload targets for Uma's `computer_social_post` workflow. */
const SOCIAL_COMPOSE_SITE: Record<string, { site: string; label: string }> = {
  x: { site: "x_post", label: "X (Twitter)" },
  twitter: { site: "x_post", label: "X (Twitter)" },
  linkedin: { site: "linkedin", label: "LinkedIn" },
  instagram: { site: "instagram", label: "Instagram" },
  facebook: { site: "facebook", label: "Facebook" },
  reddit: { site: "reddit_post", label: "Reddit" },
  youtube: { site: "youtube_studio", label: "YouTube Studio" },
  tiktok: { site: "tiktok_upload", label: "TikTok Upload" },
  threads: { site: "threads", label: "Threads" },
  pinterest: { site: "pinterest", label: "Pinterest" },
};

/**
 * Draft-first browser social compose helper:
 * 1. Copies the post caption to the OS clipboard (`clipboard_set`) so it's ready to paste cleanly.
 * 2. Opens the exact platform compose/upload page in the user's real logged-in browser (`open_url`).
 * 3. If an `image_path` is provided, opens/reveals the image file for quick drag/upload.
 * Never clicks Publish without explicit owner confirmation.
 */
export async function prepareSocialBrowserPost(args: {
  platform: string;
  text: string;
  imagePath?: string;
  browser?: string;
}): Promise<{ ok: boolean; detail: string }> {
  const key = args.platform.trim().toLowerCase();
  const target = SOCIAL_COMPOSE_SITE[key] ?? { site: key || "x_post", label: args.platform || "Social" };
  const caption = args.text.trim();

  if (caption) {
    const clip = await callIncuReversible("clipboard_set", { text: caption });
    if (!clip.ok) return { ok: false, detail: `Clipboard copy failed: ${clip.text}` };
  }

  const opened = await callIncuReversible("open_url", {
    site: target.site,
    ...(args.browser?.trim() ? { browser: args.browser.trim() } : {}),
  });
  if (!opened.ok) return { ok: false, detail: `Could not open ${target.label}: ${opened.text}` };

  let imageNote = "";
  const img = args.imagePath?.trim();
  if (img) {
    const listed = await callIncuReversible("file_open", { path: img });
    imageNote = listed.ok
      ? ` Opened media file (${img}) for quick drag/upload.`
      : ` Media path noted (${img}).`;
  }

  return {
    ok: true,
    detail: `Opened ${target.label} compose page in ${args.browser?.trim() || "your browser"}${caption ? " and copied your post text to clipboard (ready to paste & review before publishing)" : ""}.${imageNote}`,
  };
}
