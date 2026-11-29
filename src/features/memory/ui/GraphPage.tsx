// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { LoaderCircle, X } from "../../../shared/ui/icons";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { spaceGraph, type SpaceSummary } from "../model/graphModel";
import {
  fetchConversationMessages,
  fetchMemberId,
  fetchMemoryGraph,
  fetchProjectNames,
  fetchTeamMemberEmails,
  MEMORY_ENGINE_ORIGIN,
  moveConversation,
  type ConversationMessage,
  type MemoryGraph,
} from "../model/memoryEngine";
import {
  createGraphScene,
  NODE_COLORS,
  SPACE_COLORS,
  type GraphDetail,
  type GraphScene,
} from "./graphScene";
import { MenuPanel, MenuSearchList } from "./menuSlot";

/** Same cap and cadence as the Incord dashboard's graph. */
const GRAPH_MAX_NODES = 5000;
const REFRESH_MS = 90_000;

const LEGEND: { label: string; color: string }[] = [
  { label: "Project", color: SPACE_COLORS.project },
  { label: "Chat", color: SPACE_COLORS.chat },
  { label: "Company", color: SPACE_COLORS.company },
  { label: "User", color: SPACE_COLORS.user },
  { label: "Agent", color: SPACE_COLORS.agent },
  { label: "Conversation", color: NODE_COLORS.Conversation },
  { label: "File", color: NODE_COLORS.File },
  { label: "Folder", color: NODE_COLORS.Folder },
  { label: "Topic", color: NODE_COLORS.Tag },
];

// Vaults first, then code projects, then everything else, as the dashboard
// groups its picker; largest first within each group.
const VAULT_KINDS = new Set(["company", "user", "agent"]);
const groupRank = (kind?: string) =>
  VAULT_KINDS.has(kind ?? "") ? 0 : kind === "project" ? 1 : 2;

function spaceOptions(spaces: SpaceSummary[]) {
  return [...spaces]
    .sort((a, b) => groupRank(a.kind) - groupRank(b.kind) || b.count - a.count)
    .map((s) => ({
      value: s.name,
      label: s.name,
      hint: s.count.toLocaleString(),
      keywords: s.kind,
    }));
}

// Remembered for the run, like the Memory sub-menu's page.
let rememberedSpace = "";

function useMemoryGraphLoader(reload: number) {
  const [graph, setGraph] = useState<MemoryGraph | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const load = () =>
      fetchMemoryGraph(GRAPH_MAX_NODES, controller.signal)
        .then((next) => {
          setGraph(next);
          setFailed(false);
          clearError("memory:graph");
        })
        .catch((reason: unknown) => {
          if (controller.signal.aborted) return;
          setFailed(true);
          reportError(
            "memory:graph",
            "Couldn't read the memory graph",
            {
              say: "The memory graph could not be loaded. Check that Incord is running, then try again.",
              details: `Watchman reads memory from Incord at ${MEMORY_ENGINE_ORIGIN} — is Incord running? (${reasonText(reason)})`,
            },
          );
        });
    void load();
    const interval = window.setInterval(load, REFRESH_MS);
    return () => {
      window.clearInterval(interval);
      controller.abort();
    };
  }, [reload]);

  return { graph, failed };
}

function GraphLegendBar() {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3.5 gap-y-1.5 border-b border-stroke px-4 py-2.5 text-[11.5px] text-content/55">
      {LEGEND.map((entry) => (
        <span key={entry.label} className="inline-flex items-center gap-1.5">
          <span
            className="size-[9px] rounded-full"
            style={{ background: entry.color, boxShadow: `0 0 6px ${entry.color}` }}
          />
          {entry.label}
        </span>
      ))}
    </div>
  );
}

export function GraphPage() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<GraphScene | null>(null);
  const [space, setSpace] = useState(rememberedSpace);
  const [detail, setDetail] = useState<GraphDetail | null>(null);
  const [reload, setReload] = useState(0);
  const { graph, failed } = useMemoryGraphLoader(reload);

  const view = useMemo(() => (graph ? spaceGraph(graph, space) : null), [graph, space]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const scene = createGraphScene(canvas, setDetail);
    sceneRef.current = scene;
    return () => {
      scene.dispose();
      sceneRef.current = null;
    };
  }, [graph !== null]);

  useEffect(() => {
    if (view) sceneRef.current?.show(view.model);
  }, [view]);

  const pickSpace = (next: string) => {
    rememberedSpace = next;
    setSpace(next);
    setDetail(null);
  };

  const closeDetail = useCallback(() => {
    setDetail(null);
    sceneRef.current?.clearSelection();
  }, []);

  // The space search always sits in the menu under Graph, loading or not.
  const menu = (
    <MenuPanel>
      <MenuSearchList
        label="Space"
        placeholder="Search spaces…"
        value={view?.active ?? space}
        options={view ? spaceOptions(view.spaces) : []}
        onChange={pickSpace}
        status={failed ? "Not available" : "Loading spaces…"}
      />
    </MenuPanel>
  );

  // The page is drawn at once; until the export arrives (it can take many
  // seconds on a large memory) the canvas says so instead of the whole page.
  // Why a read failed is said in the error card, not here.
  const waiting = graph ? null : (
    <div className="pointer-events-none absolute inset-0 grid place-items-center px-8 text-center">
      {failed ? (
        <p className="text-[12px] text-content/45">Not available</p>
      ) : (
        <div className="flex items-center gap-2 text-[12px] text-content/45">
          <LoaderCircle className="size-4 animate-spin" />
          Reading the memory graph…
        </div>
      )}
    </div>
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <GraphLegendBar />

      <div className="relative min-h-0 flex-1">
        <canvas ref={canvasRef} className="block size-full cursor-grab" />
        {waiting}
        {menu}
        {detail ? (
          <DetailPanel
            detail={detail}
            onClose={closeDetail}
            onFocus={(id) => sceneRef.current?.focus(id)}
            onMoved={() => {
              closeDetail();
              setReload((n) => n + 1);
            }}
          />
        ) : null}
      </div>
    </div>
  );
}

function useConversationPeople() {
  const [memberId, setMemberId] = useState("");
  const [emails, setEmails] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    fetchMemberId().then((id) => alive && setMemberId(id)).catch(() => {});
    fetchTeamMemberEmails().then((map) => alive && setEmails(map)).catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  // Who wrote a turn in a team's shared log: "You", their email, else a short id.
  return useCallback(
    (m: ConversationMessage): string | null => {
      if (!m.author_id && !m.author_node) return null;
      if (m.author_id && m.author_id === memberId) return "You";
      if (m.author_id && emails[m.author_id]) return emails[m.author_id];
      if (m.author_id) return `${m.author_id.slice(0, 8)}…`;
      return `node ${(m.author_node ?? "").slice(0, 8)}…`;
    },
    [emails, memberId],
  );
}

function DetailPanel({
  detail,
  onClose,
  onFocus,
  onMoved,
}: {
  detail: GraphDetail;
  onClose: () => void;
  onFocus: (id: string) => void;
  onMoved: () => void;
}) {
  const [messages, setMessages] = useState<ConversationMessage[] | null>(null);
  const [projects, setProjects] = useState<string[]>([]);
  const [moving, setMoving] = useState(false);
  const authorLabel = useConversationPeople();

  useEffect(() => {
    fetchProjectNames().then(setProjects).catch(() => setProjects([]));
  }, []);

  useEffect(() => {
    setMessages(null);
    if (!detail.isConversation) return;
    const controller = new AbortController();
    fetchConversationMessages(detail.id, controller.signal)
      .then(setMessages)
      .catch(() => {
        if (!controller.signal.aborted) setMessages([]);
      });
    return () => controller.abort();
  }, [detail.id, detail.isConversation]);

  const moveTo = async (project: string) => {
    if (!project || moving) return;
    setMoving(true);
    const key = `memory:graph-move:${detail.id}`;
    try {
      await moveConversation(detail.id, project);
      clearError(key);
      onMoved();
    } catch (reason) {
      reportError(key, `Couldn't move the conversation to ${project}`, {
        say: "The conversation was not moved. Try again in a moment.",
        details: reasonText(reason),
      });
    } finally {
      setMoving(false);
    }
  };

  return (
    <aside className="absolute inset-y-0 right-0 z-20 w-[320px] max-w-[80%] overflow-y-auto overscroll-none border-l border-stroke bg-background-base/80 px-4 py-4 backdrop-blur-xl">
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="absolute top-3 right-3 grid size-6 place-items-center rounded-md text-content/45 hover:bg-content/10 hover:text-content"
      >
        <X className="size-3.5" strokeWidth={1.75} />
      </button>
      <span
        className="mb-2.5 inline-block rounded-full px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-[0.07em] text-black"
        style={{ background: detail.color }}
      >
        {detail.kind}
      </span>
      <div className="mb-1.5 pr-6 text-[14px] font-semibold leading-normal break-words text-content select-text">
        {detail.title}
      </div>
      <div className="mb-3.5 text-[12px] text-content/50">{detail.meta}</div>

      {detail.isConversation ? (
        <ConversationDetailSection
          projects={projects}
          moving={moving}
          messages={messages}
          authorLabel={authorLabel}
          onMoveTo={(project) => void moveTo(project)}
        />
      ) : null}

      {detail.neighbors.length > 0 ? (
        <ConnectedNeighborsSection neighbors={detail.neighbors} onFocus={onFocus} />
      ) : null}
    </aside>
  );
}

function ConversationDetailSection({
  projects,
  moving,
  messages,
  authorLabel,
  onMoveTo,
}: {
  projects: string[];
  moving: boolean;
  messages: ConversationMessage[] | null;
  authorLabel: (m: ConversationMessage) => string | null;
  onMoveTo: (project: string) => void;
}) {
  return (
    <>
      <div className="mb-3.5 flex flex-wrap items-center gap-2">
        <span className="text-[11px] text-content/50">Move to</span>
        <div className="min-w-0 flex-1">
          <SearchableSelect
            label="Move to project"
            value=""
            placeholder="project…"
            searchPlaceholder="Search projects…"
            options={[...projects.map((p) => ({ value: p, label: p })), { value: "general", label: "general" }]}
            onChange={onMoveTo}
            disabled={moving}
          />
        </div>
        {moving ? <span className="text-[11px] text-content/50">moving…</span> : null}
      </div>

      <SectionLabel>Conversation {messages ? `(${messages.length})` : ""}</SectionLabel>
      <div className="mb-4">
        {messages === null ? (
          <p className="text-[12px] text-content/45">loading chat…</p>
        ) : messages.length === 0 ? (
          <p className="text-[12px] text-content/45">no messages stored.</p>
        ) : (
          <div className="flex flex-col gap-2">
            {messages.map((m, i) => (
              <ConversationMessageBubble key={m.idx ?? i} message={m} who={authorLabel(m)} />
            ))}
          </div>
        )}
      </div>
    </>
  );
}

function ConversationMessageBubble({ message, who }: { message: ConversationMessage; who: string | null }) {
  const mine = message.role === "user";
  return (
    <div
      className={`max-w-[92%] rounded-lg border border-stroke px-2.5 py-2 ${
        mine ? "self-end bg-accent/10" : "self-start bg-content/5"
      }`}
    >
      <div className="mb-0.5 flex flex-wrap items-center gap-1.5">
        <span className={`text-[9.5px] font-bold uppercase tracking-[0.06em] ${mine ? "text-accent" : "text-content/55"}`}>
          {mine ? "You" : message.role === "assistant" ? "Assistant" : message.role}
        </span>
        {who ? (
          <span
            title={message.author_node ? `signed by node ${message.author_node} (verified)` : undefined}
            className="rounded border border-stroke px-1.5 py-px text-[9.5px] font-bold tracking-[0.04em] text-content/60"
          >
            {who}
          </span>
        ) : null}
      </div>
      <div className="text-[12.5px] leading-normal whitespace-pre-wrap break-words text-content/80 select-text">
        {message.content.length > 800 ? `${message.content.slice(0, 800)}…` : message.content}
      </div>
    </div>
  );
}

function ConnectedNeighborsSection({
  neighbors,
  onFocus,
}: {
  neighbors: GraphDetail["neighbors"];
  onFocus: (id: string) => void;
}) {
  return (
    <>
      <SectionLabel>Connected ({neighbors.length})</SectionLabel>
      {neighbors.map((n) => (
        <button
          key={n.id}
          type="button"
          onClick={() => onFocus(n.id)}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] text-content/75 hover:bg-content/5 hover:text-content"
        >
          <span className="size-2 shrink-0 rounded-full" style={{ background: n.color }} />
          <span className="min-w-0 truncate">{n.title}</span>
        </button>
      ))}
    </>
  );
}

function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <div className="mb-2 text-[11px] font-bold uppercase tracking-[0.08em] text-content/50">
      {children}
    </div>
  );
}
