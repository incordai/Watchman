// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";
import type { Block, Session } from "../../features/sessions/model/session";

/*
 * A running turn, streamed to the phone as it happens.
 *
 * The phone re-read a session only when the desktop saved it
 * (`desktopSessions.ts`, SESSIONS_CHANGED), and a turn is saved now and then,
 * not with every step: the phone showed what was saved and nothing after it.
 * Now the desktop window sends each running session's newest blocks whenever
 * they change, at most every STREAM_EVERY_MS (`useStreamTurns`, wired in
 * `App.tsx`), as SESSION_STREAM on runtime topic "sessions"
 * (`src-tauri/src/runtime/events.rs`), and the phone merges them into the
 * session it has open (`mergeStreamed`): a block it holds is replaced, a new
 * one is added after. Small by design: STREAM_BLOCKS blocks, each text cut at
 * STREAM_TEXT_CHARS, the whole under STREAM_MAX_BYTES, so it never nears a
 * frame limit on the link. The next save brings the full text.
 */

export const SESSION_STREAM = "watchman:session-stream";
const STREAM_BLOCKS = 8;
const STREAM_TEXT_CHARS = 16_000;
const STREAM_MAX_BYTES = 192 * 1024;
const STREAM_EVERY_MS = 500;

/** `cacheUsedAt`: the agent's last request (`Session.cacheUsedAt`), so the phone's cache circle reads what the desktop's does. */
export type StreamedTurn = { sessionId: string; blocks: Block[]; cacheUsedAt?: number };

/** The newest blocks of `session` to stream: few, each text cut, the whole bounded. */
export function streamTail(session: Pick<Session, "blocks">): Block[] {
  let blocks = session.blocks.slice(-STREAM_BLOCKS).map((block) =>
    typeof block.text === "string" && block.text.length > STREAM_TEXT_CHARS
      ? { ...block, text: `${block.text.slice(0, STREAM_TEXT_CHARS)}\n…` }
      : block,
  );
  while (blocks.length > 1 && JSON.stringify(blocks).length > STREAM_MAX_BYTES) blocks = blocks.slice(1);
  return blocks;
}

/** `session` with streamed blocks in: one it holds is replaced, a new one is added after. */
export function mergeStreamed(session: Session, streamed: readonly Block[]): Session {
  if (!streamed.length) return session;
  const index = new Map(session.blocks.map((block, i) => [block.id, i]));
  const blocks = session.blocks.slice();
  let changed = false;
  for (const block of streamed) {
    const at = index.get(block.id);
    if (at === undefined) {
      index.set(block.id, blocks.length);
      blocks.push(block);
      changed = true;
    } else if (JSON.stringify(blocks[at]) !== JSON.stringify(block)) {
      blocks[at] = block;
      changed = true;
    }
  }
  return changed ? { ...session, blocks } : session;
}

/** The streamed turn in an announcement, or null when it is not one. */
export function readStreamed(payload: unknown): StreamedTurn | null {
  const value = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
  if (!value || typeof value.sessionId !== "string" || !Array.isArray(value.blocks)) return null;
  const blocks = value.blocks.filter(
    (b): b is Block => !!b && typeof b === "object" && typeof (b as Block).id === "string" && typeof (b as Block).role === "string",
  );
  const cacheUsedAt = typeof value.cacheUsedAt === "number" && Number.isFinite(value.cacheUsedAt) ? value.cacheUsedAt : undefined;
  return { sessionId: value.sessionId, blocks, ...(cacheUsedAt !== undefined ? { cacheUsedAt } : {}) };
}

/** The desktop window: streams each running session's newest blocks as they change. */
export function useStreamTurns(sessions: readonly Session[], enabled: boolean): void {
  const sent = useRef(new Map<string, string>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const latest = useRef(sessions);
  latest.current = sessions;
  useEffect(() => {
    if (!enabled) return;
    for (const session of sessions) {
      if (!session.busy || timers.current.has(session.id)) continue;
      timers.current.set(
        session.id,
        setTimeout(() => {
          timers.current.delete(session.id);
          const now = latest.current.find((s) => s.id === session.id);
          if (!now) return;
          const blocks = streamTail(now);
          const key = JSON.stringify(blocks);
          if (sent.current.get(now.id) === key) return;
          sent.current.set(now.id, key);
          // Through Rust (`sessions_live.rs` session_stream_push): an event
          // the window emits itself never reached the phone.
          void invoke("session_stream_push", { sessionId: now.id, blocks, cacheUsedAt: now.cacheUsedAt ?? null }).catch(() => {
            sent.current.delete(now.id);
          });
        }, STREAM_EVERY_MS),
      );
    }
  }, [enabled, sessions]);
  useEffect(
    () => () => {
      for (const timer of timers.current.values()) clearTimeout(timer);
      timers.current.clear();
    },
    [],
  );
}

/** The phone: hands each streamed turn to `apply`. */
export function useReceiveStream(enabled: boolean, apply: (turn: StreamedTurn) => void): void {
  const applyRef = useRef(apply);
  applyRef.current = apply;
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let unlisten: (() => void) | null = null;
    void listen(SESSION_STREAM, (event) => {
      const turn = readStreamed(event.payload);
      if (turn) applyRef.current(turn);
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
  }, [enabled]);
}
