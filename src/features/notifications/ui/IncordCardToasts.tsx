import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { LAYER } from "../../../shared/lib/layers";
import { useNoticeLayer } from "../../../app/mobile/noticeLayer";
import { ENGINE_API } from "../../../config/engineApi";
import { MEMORY_ENGINE_ORIGIN, record } from "../../memory/model/memoryEngine";
import { fetchPendingCards, type OwnerCard } from "../../memory/model/ownerConsole";
import { cardKind, cardMove } from "../../memory/model/decisionCards";
import { fetchProxyConfig, proxyWatches, type ProxyConfig } from "../../memory/model/proxy";
import { raisedByWatchman } from "../../memory/model/proxyReview";
import { readCardAloud } from "../../voice/model/readAloud";
import { allowsProjectNotification, type NotificationSubject } from "../model/notificationPreferences";
import { knownNotificationProject } from "../model/notificationProjects";
import { useProjectNotificationPreferences } from "../hooks/useProjectNotificationPreferences";
import { announceIncord } from "../model/notifications";
import { DecisionCard } from "./DecisionCard";

const BACKSTOP_MS = 30_000;
/** Cards shown at once; the rest are counted beneath them. */
const SHOWN = 3;

/** The project a card or reply belongs to, for the owner's per-project notification switches. */
function subjectFor(project: string): NotificationSubject | null {
  const known = knownNotificationProject(project);
  return known ? { projectId: known.id, category: "agentInput", occurredAt: Date.now() } : null;
}

/** The proxy answered or asked the owner something (`notify.rs` ProxyReply). */
interface ProxyReply {
  id: string;
  title: string;
  body: string;
}

/**
 * Incord's decision cards that no Watchman session is showing — guard
 * confirmations from agents in a terminal, the auditor's findings, the agent's
 * questions with their options, the proxy's escalations, and the cards the
 * proxy is still deciding — as full cards anywhere in the app, answered in
 * place (`DecisionCard.tsx`). A card that becomes the owner's call, and the
 * proxy's replies, are announced: an OS banner while Watchman is in the
 * background, a cue otherwise (`announceIncord`). Always listening: a guard
 * card from an agent in a terminal waits on the owner whether or not a Proxy
 * or Auditor was ever set up on this machine, as the Incord desktop showed it.
 * Whose move a card is comes from the engine's proxy setup (`proxyWatches`).
 */
export function IncordCardToasts() {
  useProjectNotificationPreferences();
  const [cards, setCards] = useState<OwnerCard[]>([]);
  const [proxy, setProxy] = useState<Pick<ProxyConfig, "mode" | "briefs">>({ mode: "off", briefs: [] });
  const [replies, setReplies] = useState<ProxyReply[]>([]);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());

  const load = useCallback(() => {
    fetchPendingCards()
      .then(setCards)
      // An unreachable engine leaves the last cards up; the engine's own card says why.
      .catch(() => undefined);
    fetchProxyConfig()
      .then(setProxy)
      // Unread, the last known setup stands; at first that is "no proxy", every card the owner's.
      .catch(() => undefined);
  }, []);
  const watching = (card: OwnerCard) => proxyWatches(proxy, card.project);

  useEffect(() => {
    load();
    const supported = typeof EventSource !== "undefined";
    const stream = supported ? new EventSource(`${MEMORY_ENGINE_ORIGIN}${ENGINE_API.owner.stream}`) : null;
    stream?.addEventListener("pending", load);
    stream?.addEventListener("decided", load);
    // The engine's notification bus carries the proxy's replies; live arrivals only.
    const bus = supported ? new EventSource(`${MEMORY_ENGINE_ORIGIN}${ENGINE_API.owner.notifications}`) : null;
    bus?.addEventListener("notification", (event) => {
      let note: Record<string, unknown>;
      try {
        note = record(JSON.parse((event as MessageEvent<string>).data));
      } catch {
        return;
      }
      if (note.kind !== "proxy_reply") return;
      const reply: ProxyReply = {
        id: `proxy-reply:${String(note.id)}:${String(note.count ?? 1)}`,
        title: typeof note.title === "string" ? note.title : "Your proxy answered",
        body: typeof note.body === "string" ? note.body : "",
      };
      setReplies((current) => [...current.filter((r) => r.id !== reply.id), reply].slice(-SHOWN));
      void announceIncord(reply.id, { title: "Watchman", subtitle: reply.title, body: reply.body }, null);
    });
    const timer = window.setInterval(load, BACKSTOP_MS);
    return () => {
      stream?.close();
      bus?.close();
      window.clearInterval(timer);
    };
  }, [load]);

  const visible = cards
    .filter((card) => !raisedByWatchman(card.token) && !hidden.has(card.token))
    .filter((card) => {
      const subject = subjectFor(card.project);
      return !subject || allowsProjectNotification(subject);
    })
    // The owner's calls first, then what the proxy is still deciding; oldest first within each.
    .sort(
      (a, b) =>
        Number(cardMove(a, watching(a)) === "proxy") - Number(cardMove(b, watching(b)) === "proxy") ||
        a.createdAt - b.createdAt,
    );
  const shown = visible.slice(0, SHOWN);

  // A card that becomes the owner's call is announced once, and read aloud once when that is on.
  const ownerTokens = visible
    .filter((card) => cardMove(card, watching(card)) !== "proxy")
    .map((card) => card.token)
    .join(",");
  useEffect(() => {
    for (const card of visible) {
      if (cardMove(card, watching(card)) === "proxy") continue;
      void announceIncord(
        `card:${card.token}`,
        { title: "Watchman", subtitle: `${cardKind(card)} · decision needed`, body: card.title },
        subjectFor(card.project),
      );
    }
    for (const card of shown) void readCardAloud(card).catch(() => undefined);
  }, [ownerTokens]);

  // Over the page on the desktop, in the footer's tray on a phone.
  const layer = useNoticeLayer();
  if ((visible.length === 0 && replies.length === 0) || !layer) return null;

  return createPortal(
    <div
      aria-live="polite"
      style={{ zIndex: LAYER.toast }}
      className="pointer-events-none fixed right-3 bottom-3 flex max-h-[calc(100vh-24px)] w-[min(400px,calc(100vw-24px))] flex-col gap-2 overflow-y-auto"
    >
      {replies.map((reply) => (
        <article
          key={reply.id}
          data-notice
          role="status"
          className="pointer-events-auto rounded-xl border border-content/20 bg-content/10 px-3.5 py-3 shadow-xl backdrop-blur-xl"
        >
          <div className="flex items-start gap-2">
            <span className="min-w-0 flex-1">
              <span className="block text-[12.5px] font-semibold text-content">{reply.title}</span>
              <span className="mt-1 block whitespace-pre-wrap text-[12px] leading-relaxed text-content/70">{reply.body}</span>
            </span>
            <button
              type="button"
              className="shrink-0 rounded-md bg-content/10 px-2 py-0.5 text-[11px] text-content/70 hover:bg-content/20"
              onClick={() => setReplies((current) => current.filter((r) => r.id !== reply.id))}
            >
              Dismiss
            </button>
          </div>
        </article>
      ))}
      {shown.map((card) => (
        <DecisionCard
          key={card.token}
          card={card}
          proxyWatching={watching(card)}
          className="pointer-events-auto"
          onDone={() => {
            setHidden((prev) => new Set(prev).add(card.token));
            load();
          }}
        />
      ))}
      {visible.length > SHOWN ? (
        <span className="pointer-events-auto self-end rounded-md bg-content/10 px-2 py-1 text-[11px] text-content/60 backdrop-blur-xl">
          {visible.length - SHOWN} more waiting
        </span>
      ) : null}
    </div>,
    layer,
  );
}
