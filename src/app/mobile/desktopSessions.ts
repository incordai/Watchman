// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { listen } from "@tauri-apps/api/event";
import { persistFingerprint, sanitizeSessionForPersist } from "../../features/sessions/data/sessionStore";
import { sessionNeedsInput, type Session } from "../../features/sessions/model/session";

/*
 * Keeps the phone's view of the desktop's sessions current while the app is
 * open. The phone reads the session list once per project
 * (`App.tsx` refreshHistory) and a session's transcript once when it opens it
 * (`App.tsx` loadStoredSession), so before this a chat started on the desktop,
 * or a turn added to one, showed on the phone only after a reload.
 *
 * The desktop window announces each change it saves (`session_store.rs`
 * CHANGED, `{sessionId, cwd}`), carried as runtime topic "sessions"
 * (`runtime/events.rs`) over the phone link (`runtime/link_local.rs` →
 * `platform/link/linkSocket.ts` → `platform/web/bridge.ts` EVENT_TOPICS). After
 * the link reconnects, `linkSocket.ts` hands the same event with
 * `{resync: true}`: what changed while it was down is read again whole.
 *
 * Wired in `App.tsx` (the web client only, `isWebClient`), which supplies the
 * three re-reads below. Siblings that do the same for other desktop state:
 * `features/automations/model/automations.ts` (AUTOMATIONS_CHANGED) and
 * `features/notifications/hooks/useSessionReminders.ts` (REMINDERS_CHANGED).
 */

export const SESSIONS_CHANGED = "watchman:sessions-changed";

export interface DesktopSessionChange {
  /** The session that changed, or null when the desktop did not say (a project moved, a resync). */
  sessionId: string | null;
  /** Its project, or null when not known. */
  cwd: string | null;
  /** The link came back: anything may have changed. */
  resync: boolean;
}

/** An announcement's payload as sent by `session_store.rs` or `linkSocket.ts`; anything else reads as a resync. */
export function readSessionChange(payload: unknown): DesktopSessionChange {
  const value = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const sessionId = typeof value.sessionId === "string" && value.sessionId ? value.sessionId : null;
  const cwd = typeof value.cwd === "string" && value.cwd ? value.cwd : null;
  return { sessionId, cwd, resync: value.resync === true || (!sessionId && !cwd) };
}

/**
 * `task` for each key, never two at once: asked again while it runs, it runs
 * once more after, however many times it was asked. A burst of saves on the
 * desktop is a few reads on the phone, and the last read is never older than
 * the last save.
 */
export function keyedCoalescer() {
  const running = new Map<string, { again: boolean }>();
  return (key: string, task: () => Promise<void>): void => {
    const current = running.get(key);
    if (current) {
      current.again = true;
      return;
    }
    const state = { again: false };
    running.set(key, state);
    void (async () => {
      try {
        do {
          state.again = false;
          await task().catch(() => undefined);
        } while (state.again);
      } finally {
        running.delete(key);
      }
    })();
  };
}

/** What the phone re-reads when the desktop's sessions change; supplied by `App.tsx`. */
export interface DesktopSessionReaders {
  /** The session list of the project on screen, when `cwd` is that project or not known. */
  refreshList(cwd: string | null): Promise<void>;
  /** The desktop's project list, when `cwd` may be a project it has not listed yet. */
  refreshProjects(cwd: string | null): Promise<void>;
  /** One session the phone has open, or every one for null. */
  refreshOpen(sessionId: string | null): Promise<void>;
  /**
   * After a resync's re-read: each running turn's newest blocks as the desktop
   * last streamed them. The saved copy has none of a running turn, and the
   * desktop streams only on a change, so without this a reconnect in a quiet
   * stretch showed nothing of the turn until its next step.
   */
  refreshStreams?(): Promise<void>;
}

/** How the page hears the announcement: Tauri's `listen`, carried by the bridge. */
export type SubscribeToChanges = (handler: (payload: unknown) => void) => Promise<() => void>;

const listenForChanges: SubscribeToChanges = (handler) =>
  listen(SESSIONS_CHANGED, (event) => handler(event.payload));

/** Starts re-reading on each announcement; returns the stop. */
export function watchDesktopSessions(
  readers: DesktopSessionReaders,
  subscribe: SubscribeToChanges = listenForChanges,
): () => void {
  const run = keyedCoalescer();
  let stopped = false;
  let unlisten: (() => void) | null = null;
  void subscribe((payload) => {
    if (stopped) return;
    const change = readSessionChange(payload);
    const cwd = change.resync ? null : change.cwd;
    // Each key names its arguments, so a re-run repeats the same read.
    run(`list:${cwd ?? ""}`, () => readers.refreshList(cwd));
    // Archiving, pinning or deleting a session never adds a project.
    if (change.resync || change.cwd) run(`projects:${cwd ?? ""}`, () => readers.refreshProjects(cwd));
    const sessionId = change.resync ? null : change.sessionId;
    if (change.resync || sessionId) {
      run(`open:${sessionId ?? ""}`, async () => {
        await readers.refreshOpen(sessionId);
        // After the re-read, which would replace what came first.
        if (change.resync) await readers.refreshStreams?.();
      });
    }
  }).then(
    (stop) => {
      if (stopped) stop();
      else unlisten = stop;
    },
    () => undefined,
  );
  return () => {
    stopped = true;
    unlisten?.();
  };
}

/**
 * Whether the phone may swap its copy of an open session for the desktop's:
 * only while the phone is not running a turn in it, has no question waiting
 * in it, and holds nothing it has not saved. A copy the phone itself is
 * changing is the phone's to keep; its own save reaches the desktop.
 */
export function mayTakeDesktopCopy(
  session: Session,
  savedFingerprint: string | undefined,
  saving: boolean,
): boolean {
  return (
    !session.busy &&
    !sessionNeedsInput(session) &&
    !saving &&
    savedFingerprint !== undefined &&
    savedFingerprint === persistFingerprint(session)
  );
}

/**
 * The desktop's saved copy to show in place of the phone's, or null to keep
 * the phone's: the read found nothing, the phone's copy changed while it was
 * being read, the phone may not take it (`mayTakeDesktopCopy`), or it says
 * nothing new.
 */
export function desktopCopyToShow(input: {
  /** The phone's copy when the read was asked for. */
  before: Session;
  /** The phone's copy now. */
  current: Session | undefined;
  /** The desktop's saved copy (`sessionStore.ts` readSession). */
  stored: Session | null;
  savedFingerprint: string | undefined;
  saving: boolean;
}): Session | null {
  const { before, current, stored } = input;
  if (!stored || current !== before) return null;
  // AN APPROVAL OR QUESTION ANSWERED ON THE DESKTOP (the owner, 2026-11-03:
  // "the phone does not clear approval popups already approved on the
  // desktop"). The phone keeps its copy while it waits on input, so an answer
  // given at the desktop never reached it and the card stayed. When the
  // desktop's copy no longer waits on anything, the wait is over: the phone
  // takes it, as long as it holds nothing unsaved and is not saving.
  const answeredOnDesktop =
    sessionNeedsInput(current) &&
    !sessionNeedsInput(stored) &&
    !input.saving &&
    input.savedFingerprint !== undefined &&
    input.savedFingerprint === persistFingerprint(current);
  if (!answeredOnDesktop && !mayTakeDesktopCopy(current, input.savedFingerprint, input.saving)) return null;
  const same =
    JSON.stringify(sanitizeSessionForPersist(stored)) === JSON.stringify(sanitizeSessionForPersist(current));
  return same ? null : stored;
}
