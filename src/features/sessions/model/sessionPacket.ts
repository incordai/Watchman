// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, record } from "../../memory/model/memoryEngine";
import type { SessionMemoryLink } from "./session";
import { SESSION_ID_PREFIX } from "./sessionMemory";

/*
 * A SESSION'S MEMORY, AS THE ENGINE RENDERS IT. Memory is attached to the
 * session (the owner, 2026-10-25): an agent that takes a session over — a
 * switch to another agent, a context cleared or restarted on a cold cache, the
 * owner coming back to it later — is handed that session's memory from the
 * engine and never the chat window's text ("if I change agent it should only
 * send the new agent the session from the memory API, not the session text in
 * the chat window"; he chose "engine packet only").
 *
 * One read, `GET /v1/memory/session/packet` (engine `api/session_api.rs`
 * get_session_packet), rendered by the functions that render the engine's own
 * session-start packet (`cli/session_packet.rs` render_memory): the session's
 * record (open items first), its handoff and the topics they are about, ranked
 * and capped to a budget. Watchman adds no words of its own to it.
 *
 * Readers: a fresh thread's first turn (`memoryHandoff.ts` freshThreadHandoff,
 * App.tsx submitSession: a switch, a clear, a session started from a handoff),
 * the cold-cache restart (`cacheGuard.ts` restartPrompt, App.tsx onSubmit) and
 * the sidebar's memory mark (`ui/SessionMemoryMark.tsx`).
 */

/** What a packet may spend: the engine's caps (record, handoff, five topic lines) fit inside. */
export const SESSION_PACKET_TOKENS = 1_500;

export type SessionPacket = {
  /** The engine's rendered packet, as it sent it. */
  text: string;
  project: string;
  /** The engine session it is the memory of; absent for a folder's packet (the project's newest). */
  sessionId?: string;
  /** Whether it holds a session record, and a handoff. */
  record: boolean;
  handoff: boolean;
};

/**
 * The engine session a session's memory is read by: the agent session it runs
 * (or last ran), else the newest its link names. Never Watchman's own
 * `wsession-` conversation, which holds turns and no record.
 */
export function packetSessionId(session: {
  memoryLink?: Pick<SessionMemoryLink, "sessions">;
  providerSessionId?: string;
}): string | undefined {
  const own = session.providerSessionId?.trim();
  if (own && !own.startsWith(SESSION_ID_PREFIX)) return own;
  const linked = (session.memoryLink?.sessions ?? []).filter((id) => id.trim() && !id.startsWith(SESSION_ID_PREFIX));
  return linked[linked.length - 1];
}

/** A `GET /v1/memory/session/packet` answer, or null when it carries no text. */
export function parseSessionPacket(body: unknown): SessionPacket | null {
  const answer = record(body);
  const text = typeof answer.packet === "string" ? answer.packet.trim() : "";
  if (!text) return null;
  return {
    text,
    project: typeof answer.project === "string" ? answer.project : "",
    ...(typeof answer.session_id === "string" && answer.session_id ? { sessionId: answer.session_id } : {}),
    record: answer.record === true,
    handoff: answer.handoff === true,
  };
}

/**
 * The session's packet: by its engine session (`packetSessionId`), and — when
 * memory holds neither a record nor a handoff for that session — the folder's
 * packet instead, which is the project's newest, so the agent is not handed an
 * empty record. Throws when the engine cannot be reached or refuses.
 */
export async function readSessionPacket(input: {
  cwd: string;
  sessionId?: string;
  budgetTokens?: number;
}): Promise<SessionPacket | null> {
  const budget = input.budgetTokens ?? SESSION_PACKET_TOKENS;
  try {
    if (input.sessionId) {
      const own = parseSessionPacket(
        await engineJson(ENGINE_API.memory.sessionPacket({ sessionId: input.sessionId, cwd: input.cwd }, budget)),
      );
      if (own && (own.record || own.handoff)) return own;
    }
    return parseSessionPacket(await engineJson(ENGINE_API.memory.sessionPacket({ cwd: input.cwd }, budget)));
  } catch (packetErr) {
    // Fast-path fallback: read `/v1/memory/handoff?cwd=...` directly (zero embedding, <5ms)
    // when `/v1/memory/session/packet` times out on a busy engine, so fallback agents still
    // receive the project handoff instead of starting blind.
    try {
      const handoffBody = record(await engineJson(ENGINE_API.memory.handoff(input.cwd)));
      const handoff = record(handoffBody.handoff);
      const text = typeof handoff.text === "string" ? handoff.text.trim() : "";
      if (text) {
        return {
          text,
          project: typeof handoffBody.project === "string" ? handoffBody.project : "",
          record: false,
          handoff: true,
        };
      }
    } catch {
      // Preserve the original packet error when handoff is also unavailable.
    }
    throw packetErr;
  }
}

/**
 * The session's packet, or why it could not be read: never throws, so every
 * reader says "memory could not be read" (`sessionPacketSection`) rather than
 * reaching for the chat window's text.
 */
export async function readSessionMemory(input: {
  cwd: string;
  sessionId?: string;
  read?: typeof readSessionPacket;
}): Promise<{ packet: SessionPacket | null; problem?: string }> {
  try {
    return { packet: await (input.read ?? readSessionPacket)({ cwd: input.cwd, sessionId: input.sessionId }) };
  } catch (error: unknown) {
    return { packet: null, problem: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The packet as an agent taking the session over is handed it: one line on
 * whose memory it is, then the engine's text. Memory that could not be read
 * says so; memory that holds nothing says that.
 */
export function sessionPacketSection(memory: { packet: SessionPacket | null; problem?: string }): string {
  const { packet } = memory;
  if (packet) {
    const whose = packet.sessionId
      ? `This session's memory in Incord (engine session ${packet.sessionId}): its record, its handoff and the topics they are about.`
      : "Incord holds no record or handoff of this session's own, so this is its project's newest: the last record, the last handoff and their topics.";
    return `${whose}\n${packet.text}`;
  }
  return memory.problem
    ? "Incord memory could not be read for this session: check the code, and ask the owner where the work stands if it is unclear."
    : "Incord memory holds nothing for this session yet: continue from the rest of this memory and the code.";
}
