// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, list, record } from "../../memory/model/memoryEngine";
import type { Block } from "../../sessions/model/session";
import type { Bindings } from "../../team/model/teamEngine";

/*
 * The team's chat: teammates talking to each other, peer to peer. The engine
 * keeps the thread and carries each message to every teammate's engine over
 * the team's P2P link and relay (engine owner_feed.rs get/post_owner_team,
 * owner_sync.rs publish_team), signed, so the receiver knows which machine
 * sent it. A message that arrives, here or from a teammate, is the owner
 * stream's `team` event.
 *
 * Shown by chat/ui/TeamChat.tsx, the Chat window's "Team" target
 * (chat/ui/ChatTarget.tsx). Siblings on the same stream: the proxy's
 * conversation (automations/ui/builtin/ConsoleChat.tsx ProxyChat) and the
 * team list (team/model/teamEngine.ts watchTeams, the `teams` event).
 */

export interface TeamMessage {
  id: string;
  /** Unix seconds. */
  at: number;
  /** The member who wrote it: their account id, or "owner" on a machine with no account. */
  by: string;
  /** The machine that sent it, the same on every teammate's screen. */
  node: string;
  text: string;
}

/** The most a message can say; the engine keeps no more. */
export const TEAM_MESSAGE_CHARS = 2000;

const str = (value: unknown) => (typeof value === "string" ? value : "");

/** The engine's thread, oldest first; a message with no id or no words is left out. */
export function parseTeamMessages(body: unknown): TeamMessage[] {
  return list(record(body).messages)
    .map((raw) => {
      const m = record(raw);
      return {
        id: str(m.id),
        at: typeof m.at === "number" && Number.isFinite(m.at) ? m.at : 0,
        by: str(m.by),
        node: str(m.node),
        text: str(m.text),
      };
    })
    .filter((m) => m.id && m.text.trim())
    .sort((a, b) => a.at - b.at);
}

/** `GET /v1/owner/team` — the last 200 messages. */
export async function fetchTeamMessages(): Promise<TeamMessage[]> {
  return parseTeamMessages(await engineJson(ENGINE_API.owner.team));
}

/** `POST /v1/owner/team` — say `text` to the team. The engine signs it as this machine's member. */
export async function postTeamMessage(text: string): Promise<void> {
  const message = text.trim().slice(0, TEAM_MESSAGE_CHARS);
  if (!message) return;
  await engineJson(ENGINE_API.owner.team, { json: { text: message } });
}

/**
 * Whether this machine's messages reach anyone: it is in no team, every team
 * it was in removed it, or none of its teams carries chat (the team key's
 * `chat` grant, Settings › Team). Messages are kept here either way.
 */
export type TeamReach = "none" | "removed" | "noChat" | "team";

export function teamReach(bindings: Pick<Bindings, "bindings">): TeamReach {
  const live = bindings.bindings.filter((b) => !b.removed);
  if (!bindings.bindings.length) return "none";
  if (!live.length) return "removed";
  // A binding whose grants the engine doesn't report carries chat (the engine's default).
  return live.some((b) => b.grants === null || b.grants.chat) ? "team" : "noChat";
}

/** Who wrote a message, as the thread names them. */
export function teamAuthor(message: TeamMessage, emails: Readonly<Record<string, string>>): string {
  const email = emails[message.by];
  if (email) return email;
  const node = message.node ? ` · ${message.node.slice(0, 6)}` : "";
  return `Teammate${node}`;
}

/**
 * The thread as a transcript: what this machine sent is the user's turn,
 * what a teammate sent is shown under their name. `myNode` is this machine's
 * node id (`GET /v1/memory/p2p/bindings`).
 */
export function teamTranscript(
  messages: readonly TeamMessage[],
  myNode: string,
  emails: Readonly<Record<string, string>>,
): Block[] {
  return messages.map((m): Block =>
    myNode && m.node === myNode
      ? { id: `team:${m.id}`, role: "user", text: m.text }
      : { id: `team:${m.id}`, role: "assistant", text: `**${markdownText(teamAuthor(m, emails))}**\n\n${m.text}` },
  );
}

/** A name as Markdown shows it: its own characters, never emphasis, links or code. */
const markdownText = (text: string) => text.replace(/[\\`*_[\]<>#|~]/g, (c) => `\\${c}`);
