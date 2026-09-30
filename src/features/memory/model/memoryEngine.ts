import { ENGINE_API, ENGINE_ORIGIN } from "../../../config/engineApi";

/**
 * The local Incord memory engine. Its address comes from the engine config, and
 * the webview may reach it only because `connect-src` in tauri.conf.json names
 * this exact origin; keep the two in step.
 */
export const MEMORY_ENGINE_ORIGIN = ENGINE_ORIGIN;

export interface MemoryGraphNode {
  id: string;
  kind: string;
  title: string;
  space?: string;
  space_kind?: string;
  ts?: number;
}

export interface MemoryGraphEdge {
  from: string;
  to: string;
  kind: string;
  weight: number;
}

export interface MemoryGraph {
  nodes: MemoryGraphNode[];
  edges: MemoryGraphEdge[];
}

export interface ConversationMessage {
  role: string;
  content: string;
  idx?: number;
  timestamp?: number;
  /** Set only in a team's shared log: who wrote the turn. */
  author_id?: string;
  author_node?: string;
}

/** A JSON call to the local engine; `json` makes it a POST unless `method` says otherwise. */
export async function engineJson(
  path: string,
  init?: RequestInit & { json?: unknown },
): Promise<unknown> {
  const { json, ...rest } = init ?? {};
  const response = await fetch(`${MEMORY_ENGINE_ORIGIN}${path}`, {
    ...rest,
    ...(json === undefined
      ? {}
      : {
          method: rest.method ?? "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(json),
        }),
  });
  if (!response.ok) {
    throw new Error(`memory engine answered ${response.status}`);
  }
  return response.json();
}

export const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

export const list = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

/** `POST /v1/memory/graph/export`: the whole graph, capped at `maxNodes`. */
export async function fetchMemoryGraph(
  maxNodes: number,
  signal?: AbortSignal,
): Promise<MemoryGraph> {
  const body = record(
    await engineJson(ENGINE_API.graph.export, {
      json: { max_nodes: maxNodes },
      signal,
    }),
  );
  return {
    nodes: list(body.nodes) as MemoryGraphNode[],
    edges: list(body.edges) as MemoryGraphEdge[],
  };
}

/** This machine's member id, which marks "You" in a team conversation. */
export async function fetchMemberId(): Promise<string> {
  const body = record(await engineJson(ENGINE_API.p2p.bindings));
  return typeof body.member_id === "string" ? body.member_id : "";
}

/** Member id → email, across every team this machine belongs to. */
export async function fetchTeamMemberEmails(): Promise<Record<string, string>> {
  const teams = list(record(await engineJson(ENGINE_API.teams.list)).teams);
  const emails: Record<string, string> = {};
  for (const team of teams) {
    const id = record(team).id;
    if (typeof id !== "string") continue;
    try {
      const members = list(
        record(
          await engineJson(ENGINE_API.teams.members(id)),
        ).members,
      );
      for (const member of members) {
        const { user_id, email } = record(member);
        if (typeof user_id === "string" && typeof email === "string" && email) {
          emails[user_id] = email;
        }
      }
    } catch {
      // Not a member any more, or offline: that team simply names nobody.
    }
  }
  return emails;
}

/** The user's project names, offered as targets for moving a conversation. */
export async function fetchProjectNames(): Promise<string[]> {
  const settings = record(
    record(await engineJson(ENGINE_API.settings.projects)).settings,
  );
  return list(settings.projects)
    .map((project) => record(project).name)
    .filter((name): name is string => typeof name === "string" && name !== "");
}

const conversationId = (nodeId: string) => nodeId.replace(/^conv-/, "");

/** Every stored turn of a conversation node, following the engine's pages. */
export async function fetchConversationMessages(
  nodeId: string,
  signal?: AbortSignal,
): Promise<ConversationMessage[]> {
  const messages: ConversationMessage[] = [];
  let offset: number | undefined = 0;
  while (offset !== undefined) {
    const body: unknown = await engineJson(
      ENGINE_API.conversations.messagesPage(conversationId(nodeId), offset),
      { signal },
    );
    if (Array.isArray(body)) return body as ConversationMessage[];
    const page = record(body);
    messages.push(...(list(page.messages) as ConversationMessage[]));
    const next = page.next_offset;
    offset = typeof next === "number" && next > offset ? next : undefined;
  }
  return messages;
}

/** Re-file a conversation into a project, in both the store and the graph. */
export async function moveConversation(
  nodeId: string,
  project: string,
): Promise<void> {
  await engineJson(ENGINE_API.memory.restamp, {
    json: { conv_id: nodeId.replace(/^conv-/, ""), project },
  });
}
