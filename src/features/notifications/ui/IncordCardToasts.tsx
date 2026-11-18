// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { unlessServing } from "../../../platform/tauri/serving";
import { noticeGroup, useNoticeLayer } from "../../../app/shell/noticeLayer";
import { ENGINE_API } from "../../../config/engineApi";
import { MEMORY_ENGINE_ORIGIN, record } from "../../memory/model/memoryEngine";
import { fetchPendingCards, type OwnerCard } from "../../memory/model/ownerConsole";
import { cardKind, cardMove, expiresIn, pastDeadline, timeLeftShare } from "../../memory/model/decisionCards";
import { fetchProxyConfig, proxyWatches, type ProxyConfig } from "../../memory/model/proxy";
import { raisedByWatchman } from "../../memory/model/proxyReview";
import { readCardAloud, readNotificationAloud } from "../../voice/model/notificationSpeech";
import { allowsProjectNotification, type NotificationSubject } from "../model/notificationPreferences";
import { knownNotificationProject } from "../model/notificationProjects";
import { useProjectNotificationPreferences } from "../hooks/useProjectNotificationPreferences";
import { cardOrigin } from "../model/cardSession";
import { announceIncord } from "../model/notifications";
import type { Session } from "../../sessions/model/session";
import { useDecisionFooterSlot } from "../model/decisionFooterSlot";
import { publishBarCards, setBarCardHandlers } from "../../minibar/model/barCards";
import { DecisionCard, MinimizeButton, TimeoutBar } from "./DecisionCard";

const BACKSTOP_MS = 30_000;
/** Card events this close together are one burst, read once after the last of them. */
const CARD_BURST_MS = 400;
/** The proxy's latest replies kept on screen; older ones drop off. */
const REPLIES_SHOWN = 3;
/** Cards waiting behind the front one that peek out above it; the rest are only counted. */
const PEEK_LAYERS = 2;
/** How much narrower each card further back is, on each side. */
const PEEK_INSET_PX = 10;
/** While a card is minimized, how often its chip counts down and re-checks its deadline. */
const MINIMIZED_CLOCK_MS = 1000;
/** Minimized notifications shown as their own chips in the footer; the rest share one "+N" chip. */
const FOOTER_CHIPS = 3;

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
export function IncordCardToasts({
  sessions = [],
  onOpenSession,
}: {
  /** The workspace's sessions, to tell which one a card is from (`model/cardSession.ts`). */
  sessions?: readonly Session[];
  /** Opens a session's chat: what clicking a card's title does. */
  onOpenSession?: (sessionId: string) => void;
}) {
  useProjectNotificationPreferences();
  const [cards, setCards] = useState<OwnerCard[]>([]);
  const [proxy, setProxy] = useState<Pick<ProxyConfig, "briefs">>({ briefs: [] });
  const [replies, setReplies] = useState<ProxyReply[]>([]);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  /** Cards and replies the owner minimized, one by one: each waits in the footer as its own chip. */
  const [tucked, setTucked] = useState<ReadonlySet<string>>(new Set());
  const footerSlot = useDecisionFooterSlot();
  const tuck = (id: string) => setTucked((prev) => new Set(prev).add(id));
  const untuck = (ids: string[]) =>
    setTucked((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.delete(id);
      return next;
    });

  const loadCards = useCallback(() => {
    fetchPendingCards()
      .then(setCards)
      // An unreachable engine leaves the last cards up; the engine's own card says why.
      .catch(() => undefined);
  }, []);
  // The proxy's setup changes in Settings, rarely: read at the start and on the
  // backstop, not on every card event — on a phone each read is a trip over the
  // relay, which refuses a link that sends too much (`rate_limited`).
  const loadProxy = useCallback(() => {
    fetchProxyConfig()
      .then(setProxy)
      // Unread, the last known setup stands; at first that is "no proxy", every card the owner's.
      .catch(() => undefined);
  }, []);
  const watching = (card: OwnerCard) => proxyWatches(proxy, card.project);
  // Which Watchman session a card is from, when it is one: shown on it, and its title opens that chat.
  const originOf = (card: OwnerCard) => {
    const from = onOpenSession ? cardOrigin(card, sessions) : undefined;
    return from && onOpenSession ? { title: from.title, onOpen: () => onOpenSession(from.sessionId) } : undefined;
  };

  // Nobody sees a server's hidden window, and its engine may want a key the
  // window doesn't hold (`serving.ts`), so it watches nothing there.
  useEffect(() => unlessServing(() => {
    loadCards();
    loadProxy();
    // A busy agent raises cards in bursts; the cards are read once per burst.
    let burst: number | undefined;
    const cardsChanged = () => {
      window.clearTimeout(burst);
      burst = window.setTimeout(loadCards, CARD_BURST_MS);
    };
    const supported = typeof EventSource !== "undefined";
    const stream = supported ? new EventSource(`${MEMORY_ENGINE_ORIGIN}${ENGINE_API.owner.stream}`) : null;
    stream?.addEventListener("pending", cardsChanged);
    stream?.addEventListener("decided", cardsChanged);
    // The engine's notification bus carries the proxy's replies, and what a project's documents
    // still need when an agent starts in it (`project_docs`, engine `cli/docs_gate.rs`; the owner,
    // 2026-11-11: it was told to the agent only); live arrivals only.
    const bus = supported ? new EventSource(`${MEMORY_ENGINE_ORIGIN}${ENGINE_API.owner.notifications}`) : null;
    bus?.addEventListener("notification", (event) => {
      let note: Record<string, unknown>;
      try {
        note = record(JSON.parse((event as MessageEvent<string>).data));
      } catch {
        return;
      }
      const docs = note.kind === "project_docs";
      if (note.kind !== "proxy_reply" && !docs) return;
      const reply: ProxyReply = {
        id: `${docs ? "project-docs" : "proxy-reply"}:${String(note.id)}:${String(note.count ?? 1)}`,
        title: typeof note.title === "string" ? note.title : docs ? "Project documents to write first" : "Your proxy answered",
        body: typeof note.body === "string" ? note.body : "",
      };
      setReplies((current) => [...current.filter((r) => r.id !== reply.id), reply].slice(-REPLIES_SHOWN));
      void announceIncord(reply.id, { title: "Watchman", subtitle: reply.title, body: reply.body }, null);
      if (docs) return;
      // Its own title only; one without is "a proxy notification".
      void readNotificationAloud("proxy", typeof note.title === "string" ? note.title : "", reply.id).catch(
        () => undefined,
      );
    });
    const timer = window.setInterval(() => {
      loadCards();
      loadProxy();
    }, BACKSTOP_MS);
    return () => {
      stream?.close();
      bus?.close();
      window.clearInterval(timer);
      window.clearTimeout(burst);
    };
  }), [loadCards, loadProxy]);

  const nowSecs = Math.floor(Date.now() / 1000);
  const hide = (token: string) => setHidden((prev) => new Set(prev).add(token));
  const visible = cards
    .filter((card) => !raisedByWatchman(card.token) && !hidden.has(card.token) && !pastDeadline(card, nowSecs))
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
  // One card in front, at full size; the ones waiting behind it peek out above it as edges.
  // A minimized card leaves the pile for its own chip in the footer.
  const onScreen = visible.filter((card) => !tucked.has(card.token));
  const front = onScreen[0];
  const behind = onScreen.slice(1, 1 + PEEK_LAYERS);
  const tuckedCards = visible.filter((card) => tucked.has(card.token));
  const shownReplies = replies.filter((reply) => !tucked.has(reply.id));
  const tuckedReplies = replies.filter((reply) => tucked.has(reply.id));

  // The floating bar shows them too while the workspace is minimized to it, and answers through here.
  useEffect(() => {
    publishBarCards({ cards: visible.map((card) => ({ card, proxyWatching: watching(card) })), replies });
  });
  useEffect(() => {
    setBarCardHandlers({
      onCardDone: (token) => {
        hide(token);
        loadCards();
      },
      onReplyDismissed: (id) => setReplies((current) => current.filter((r) => r.id !== id)),
    });
    return () => {
      setBarCardHandlers(null);
      publishBarCards({ cards: [], replies: [] });
    };
  }, [loadCards]);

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
    if (front) void readCardAloud(front).catch(() => undefined);
  }, [ownerTokens]);

  // A minimized card is not on screen to notice its own deadline, so its chip keeps the time.
  const [, setTick] = useState(0);
  const anyTucked = tuckedCards.length > 0;
  useEffect(() => {
    if (!anyTucked) return;
    const timer = window.setInterval(() => setTick((tick) => tick + 1), MINIMIZED_CLOCK_MS);
    return () => window.clearInterval(timer);
  }, [anyTucked]);

  // In the app's one stack of notices, nearest the corner (`app/shell/noticeLayer.ts`).
  const layer = useNoticeLayer();
  if ((visible.length === 0 && replies.length === 0) || !layer) return null;

  // One chip per minimized card or reply; a click brings that one back.
  const chips = [
    ...tuckedCards.map((card) => {
      const yours = cardMove(card, watching(card)) !== "proxy";
      return (
        <FooterChip
          key={card.token}
          label={[cardKind(card), expiresIn(card, nowSecs)].filter(Boolean).join(" · ")}
          title={card.title}
          urgent={yours}
          share={timeLeftShare(card, nowSecs)}
          onRestore={() => untuck([card.token])}
        />
      );
    }),
    ...tuckedReplies.map((reply) => (
      <FooterChip key={reply.id} label="Proxy reply" title={reply.title} urgent={false} onRestore={() => untuck([reply.id])} />
    )),
  ];
  const overflow = chips.length - FOOTER_CHIPS;
  const chipRow =
    chips.length > 0 ? (
      <span className="pointer-events-auto flex shrink-0 items-center gap-1 self-end">
        {chips.slice(0, FOOTER_CHIPS)}
        {overflow > 0 ? (
          <FooterChip
            label={`+${overflow}`}
            title={`${overflow} more minimized: show them`}
            urgent={false}
            onRestore={() => untuck([...tuckedCards.map((c) => c.token), ...tuckedReplies.map((r) => r.id)].slice(FOOTER_CHIPS))}
          />
        ) : null}
      </span>
    ) : null;

  return (
    <>
      {footerSlot && chipRow ? createPortal(chipRow, footerSlot) : null}
      {front || shownReplies.length > 0 || (!footerSlot && chipRow)
        ? createPortal(
            <div {...noticeGroup("decision")}>
              {shownReplies.map((reply) => (
                <article
                  key={reply.id}
                  data-notice
                  role="status"
                  className="liquid-glass pointer-events-auto shrink-0 rounded-2xl px-3.5 py-3"
                >
                  <div className="flex items-start gap-2">
                    <span className="min-w-0 flex-1">
                      <span className="block text-[12.5px] font-semibold text-content">{reply.title}</span>
                      <span className="mt-1 block whitespace-pre-wrap text-[12px] leading-relaxed text-content/70">
                        {reply.body}
                      </span>
                    </span>
                    <MinimizeButton onMinimize={() => tuck(reply.id)} />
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
              {front ? (
                <div className="flex shrink-0 flex-col">
                  {behind.map((card, index) => (
                    <div
                      key={card.token}
                      aria-hidden
                      className="liquid-glass-edge h-1.5 shrink-0 rounded-t-2xl border-b-0"
                      style={{ marginInline: (behind.length - index) * PEEK_INSET_PX }}
                    />
                  ))}
                  <DecisionCard
                    key={front.token}
                    card={front}
                    origin={originOf(front)}
                    proxyWatching={watching(front)}
                    className="pointer-events-auto"
                    onDone={() => {
                      hide(front.token);
                      loadCards();
                    }}
                    onExpired={() => hide(front.token)}
                    onMinimize={() => tuck(front.token)}
                  />
                </div>
              ) : null}
              {onScreen.length > 1 ? (
                <span className="pointer-events-auto shrink-0 self-end rounded-md bg-content/10 px-2 py-1 text-[11px] text-content/60 backdrop-blur-xl">
                  {onScreen.length - 1} more waiting
                </span>
              ) : null}
              {/* No footer on this page: the minimized chips wait under the pile instead. */}
              {footerSlot ? null : chipRow}
            </div>,
            layer,
          )
        : null}
    </>
  );
}

/** One minimized notification in the footer; a click brings it back on screen. */
function FooterChip({
  label,
  title,
  urgent,
  share = null,
  onRestore,
}: {
  label: string;
  title: string;
  /** The owner's own call is waiting on it. */
  urgent: boolean;
  /** Its time left, drained along the chip's bottom edge; null when it has no deadline. */
  share?: number | null;
  onRestore: () => void;
}) {
  return (
    <button
      type="button"
      data-notice
      onClick={onRestore}
      title={title}
      className={`relative inline-flex h-5 max-w-[14rem] shrink-0 items-center gap-1.5 overflow-hidden whitespace-nowrap rounded bg-content/10 px-1.5 text-[11px] hover:bg-content/20 ${
        urgent ? "text-accent" : "text-content/60 hover:text-content"
      }`}
    >
      <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${urgent ? "bg-accent" : "bg-content/40"}`} />
      <span className="truncate tabular-nums">{label}</span>
      {share !== null ? <TimeoutBar share={share} className="absolute inset-x-0 bottom-0 h-0.5" /> : null}
    </button>
  );
}
