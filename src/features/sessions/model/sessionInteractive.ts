import { invoke } from "@tauri-apps/api/core";
import { SESSION_INTERACTIVE_FORMAT } from "../../chat/ui/interactiveLibrary";
import { loadSessionInteractive } from "../../settings/model/settings";

/*
 * Interactive replies in coding sessions: the rules a session's agent gets so
 * it may end a turn with one drawn piece (chat/ui/interactiveLibrary.tsx
 * SESSION_INTERACTIVE_FORMAT), and the switch for it (Settings › Chat,
 * `loadSessionInteractive`). The pieces are drawn by sessions/ui/SessionPane.tsx
 * through the transcript's AssistantTextContext, as the Chat page does.
 *
 * Claude reads the rules from a file (`--append-system-prompt-file`, wired in
 * integrations/harness/providers/claude/claude.ts): a long, many-line argument
 * would not survive npm's `claude.cmd` wrapper on Windows. Codex takes them as
 * the turn's developer instructions (providers/codex/codexProtocol.ts).
 */

/** The rules, when sessions should get them; null when the owner turned them off. */
export function sessionInteractiveRules(): string | null {
  return loadSessionInteractive() ? SESSION_INTERACTIVE_FORMAT : null;
}

function base64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * How long a written rules file is reused. It lives in the temp folder, which
 * the system may clear while Watchman runs for days; a session started on a
 * vanished file would not start at all, so a fresh copy is written this often.
 */
const REWRITE_AFTER_MS = 60 * 60 * 1000;

let written: Promise<string | null> | null = null;
let writtenAt = 0;

/**
 * The rules as a file for `--append-system-prompt-file`, written into
 * Watchman's private temp folder (`write_attachment`, src-tauri fs.rs) and
 * reused for an hour. Null when they are off, or when the file can't be
 * written: the session then starts without them, as before, rather than not
 * at all.
 */
export function sessionInteractiveRulesFile(now = Date.now()): Promise<string | null> {
  const rules = sessionInteractiveRules();
  if (!rules) return Promise.resolve(null);
  if (!written || now - writtenAt > REWRITE_AFTER_MS) {
    writtenAt = now;
    written = invoke<string>("write_attachment", { name: "interactive-replies.md", data: base64Utf8(rules) }).catch(
      (reason: unknown) => {
        console.warn("[watchman] couldn't write the interactive reply rules for sessions", reason);
        written = null;
        return null;
      },
    );
  }
  return written;
}

/** For tests: forget the written file. */
export function resetSessionInteractiveForTests() {
  written = null;
  writtenAt = 0;
}
