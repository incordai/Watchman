// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { X } from "../../../shared/ui/icons";
import { isPhoneMode } from "../../../app/mobile/phoneLayout";
import { unlessServing } from "../../../platform/tauri/serving";
import { noticeGroup, useNoticeLayer } from "../../../app/shell/noticeLayer";
import { ENGINE_API } from "../../../config/engineApi";
import { MEMORY_ENGINE_ORIGIN, record } from "../../memory/model/memoryEngine";
import { decideCard, fetchPendingCards, type OwnerCard } from "../../memory/model/ownerConsole";
import { cardKind, cardMove, expiresIn, pastDeadline, PROXY_ASK, timeLeftShare } from "../../memory/model/decisionCards";
import { clearError, reasonText, reportError } from "../model/errorNotices";
import { forgetDecision } from "../../voice/model/voiceDecisions";
import { fetchProxyConfig, proxyAuthorityFor, proxyWatches, type ProxyConfig } from "../../memory/model/proxy";
import { raisedByWatchman } from "../../memory/model/proxyReview";
import { readCardAloud, readNotificationAloud } from "../../voice/model/notificationSpeech";
import { allowsProjectNotification, type NotificationSubject } from "../model/notificationPreferences";
import { knownNotificationProject } from "../model/notificationProjects";
import { useProjectNotificationPreferences } from "../hooks/useProjectNotificationPreferences";
import { cardOrigin } from "../model/cardSession";
import { announceIncord } from "../model/notifications";
import type { Session } from "../../sessions/model/session";
import { useDecisionFooterSlot } from "../model/decisionFooterSlot";
import { dismissEngineNotice, engineNotice, engineNoticeCleared, engineNoticeDismissed } from "../model/engineNotices";
import {
  inlineClaimsVersion,
  isSessionClaimedInline,
  isTokenClaimedInline,
  publishInlineDecisionCards,
  subscribeInlineClaims,
} from "../model/inlineCardClaims";
import { noticePlacesVersion, retireNotice, subscribeNoticePlaces, windowState } from "../model/noticePlace";
import { NoticeDetails } from "../../../shared/ui/NoticeDetails";
import { publishBarCards, setBarCardHandlers } from "../../minibar/model/barCards";
import { DecisionCard, MinimizeButton, TimeoutBar } from "./DecisionCard";

const BACKSTOP_MS = 30_000;
/** Card events this close together are one burst, read once after the last of them. */
const CARD_BURST_MS = 400;
/** The proxy's latest replies kept on screen; older ones drop off. */
const REPLIES_SHOWN = 3;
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
  /** How many times the engine raised it: one notice with a count, never a copy each time. */
  count: number;
  /** The technical text behind it, shown only under "Show details". */
  details: string;
}

/** Notices this window has already read aloud: a repeat of one updates its card and says nothing. */
const spoken = new Set<string>();
/** Expired cards whose originating terminal has already been auto-opened so each card opens once. */
const autoOpenedOnExpiry = new Set<string>();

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
  useSyncExternalStore(subscribeInlineClaims, inlineClaimsVersion, inlineClaimsVersion);
  useSyncExternalStore(subscribeNoticePlaces, noticePlacesVersion, noticePlacesVersion);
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
  const levelOf = (card: OwnerCard) => proxyAuthorityFor(proxy, card.project);
  // A card the engine holds for the proxy is the proxy's alone until it hands it over: exactly the engine's held cards,
  // never a guess from the proxy's settings here (`OwnerCard.held`; the owner's Mac, 2026-11-23: the owner answered such
  // cards before the proxy could; the review of proxy-first, 2026-11-24: the guess hid cards the engine had announced).
  const heldForProxy = (card: OwnerCard) => card.held;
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
    // The engine's notification bus carries the proxy's replies, what a project's documents still
    // need when an agent starts in it, and a project added with its auditor and proxy off
    // (`engineNotices.ts`); live arrivals only.
    const bus = supported ? new EventSource(`${MEMORY_ENGINE_ORIGIN}${ENGINE_API.owner.notifications}`) : null;
    bus?.addEventListener("notification", (event) => {
      let note: Record<string, unknown>;
      try {
        note = record(JSON.parse((event as MessageEvent<string>).data));
      } catch {
        return;
      }
      const clearedId = engineNoticeCleared(note);
      if (clearedId) {
        spoken.delete(clearedId);
        retireNotice(clearedId);
        setReplies((current) => current.filter((r) => r.id !== clearedId));
        untuck([clearedId]);
        return;
      }
      const notice = engineNotice(note);
      if (!notice) return;
      // Closed by the owner in this app session: it stays closed whatever the engine does (the owner, 2026-11-22).
      if (engineNoticeDismissed(notice.id)) return;
      const reply: ProxyReply = {
        id: notice.id,
        title: notice.title,
        body: notice.body,
        count: notice.count,
        details: notice.details,
      };
      // The same notice raised again while it is open updates in place (its count and words), keeping its rank.
      setReplies((current) =>
        current.some((r) => r.id === reply.id)
          ? current.map((r) => (r.id === reply.id ? reply : r))
          : [...current, reply].slice(-REPLIES_SHOWN),
      );
      void announceIncord(reply.id, { title: "Watchman", subtitle: reply.title, body: reply.body }, null);
      if (!notice.speak || spoken.has(reply.id)) return;
      spoken.add(reply.id);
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
  const hide = (token: string) => {
    // Answered or closed: gone from the window and from any popup (`noticePlace.ts`), and a spoken "approve" no longer reaches it.
    retireNotice(`card:${token}`);
    forgetDecision(`card:${token}`);
    setHidden((prev) => new Set(prev).add(token));
  };
  const visible = cards
    .filter((card) => !raisedByWatchman(card.token) && !hidden.has(card.token) && !pastDeadline(card, nowSecs) && !heldForProxy(card))
    .filter((card) => {
      const subject = subjectFor(card.project);
      return !subject || allowsProjectNotification(subject);
    })
    // The owner's calls first, then what the proxy is still deciding; oldest first within each.
    .sort(
      (a, b) =>
        Number(cardMove(a, watching(a), levelOf(a)) === "proxy") - Number(cardMove(b, watching(b), levelOf(b)) === "proxy") ||
        a.createdAt - b.createdAt,
    );
  // Publish live pending cards to open desktop sessions so they can render theirs inline
  // above the composer; while claimed inline (or in ProxyChat), NoticeStack suppresses the duplicate.
  useEffect(() => {
    publishInlineDecisionCards(
      visible.map((card) => ({
        card,
        proxyWatching: watching(card),
        onDone: () => {
          hide(card.token);
          loadCards();
        },
        onExpired: () => {
          hide(card.token);
          if (!autoOpenedOnExpiry.has(card.token)) {
            autoOpenedOnExpiry.add(card.token);
            originOf(card)?.onOpen();
          }
        },
      })),
    );
  });
  useEffect(() => () => publishInlineDecisionCards([]), []);

  // Desktop inline deduplication: when the originating terminal/session or ProxyChat is open
  // and Watchman is not minimized to the floating bar, that view owns the card — never show a
  // second floating popup on desktop. Mobile and minimized bar always receive the card.
  const suppressInline = !isPhoneMode() && !windowState().onBar;
  const floatingVisible = suppressInline
    ? visible.filter((card) => {
        if (isTokenClaimedInline(card.token)) return false;
        const from = cardOrigin(card, sessions);
        return !(from && isSessionClaimedInline(from.sessionId));
      })
    : visible;
  // A minimized card leaves the shared stack for its own chip in the footer.
  const onScreen = floatingVisible.filter((card) => !tucked.has(card.token));
  const spokenCard = onScreen[0];
  const tuckedCards = floatingVisible.filter((card) => tucked.has(card.token));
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
      onReplyDismissed: (id) => {
        dismissEngineNotice(id);
        retireNotice(id);
        setReplies((current) => current.filter((r) => r.id !== id));
      },
    });
    return () => {
      setBarCardHandlers(null);
      publishBarCards({ cards: [], replies: [] });
    };
  }, [loadCards]);

  /**
   * How a card is heard in hands-free voice mode (notificationSpeech.ts `readCardAloud`; the owner, 2026-11-23): one the
   * proxy is still deciding gets the proxy's one line; a yes-or-no card that needs no PIN is answered by a spoken "approve"
   * (approve) or "deny" (dismiss), as its buttons do. A choice card, the proxy's own question or a PIN card is answered on
   * screen.
   */
  const cardVoice = (card: OwnerCard) => {
    if (cardMove(card, watching(card), levelOf(card)) === "proxy") return { proxyHandles: true };
    if (card.questions.length > 0 || card.source === PROXY_ASK || card.pinRequired) return {};
    return {
      answer: (decision: "allow" | "deny") => {
        decideCard(card.token, decision === "allow" ? "approve" : "dismiss").then(
          () => {
            clearError(`incord-card:decide:${card.token}`);
            hide(card.token);
            loadCards();
          },
          (reason: unknown) =>
            reportError(`incord-card:decide:${card.token}`, `Couldn't answer “${card.title}”`, {
              say: "Your spoken answer did not go through. Answer the card on screen.",
              details: reasonText(reason),
            }),
        );
        return true;
      },
    };
  };

  // A card that becomes the owner's call is announced once, and read aloud once when that is on.
  const ownerTokens = visible
    .filter((card) => cardMove(card, watching(card), levelOf(card)) !== "proxy")
    .map((card) => card.token)
    .join(",");
  useEffect(() => {
    for (const card of visible) {
      if (cardMove(card, watching(card), levelOf(card)) === "proxy") continue;
      void announceIncord(
        `card:${card.token}`,
        { title: "Watchman", subtitle: `${cardKind(card)} · decision needed`, body: card.title },
        subjectFor(card.project),
      );
    }
    if (spokenCard) void readCardAloud(spokenCard, cardVoice(spokenCard)).catch(() => undefined);
  }, [ownerTokens]);

  // A minimized card is not on screen to notice its own deadline, so its chip keeps the time.
  const [, setTick] = useState(0);
  const anyTucked = tuckedCards.length > 0;
  useEffect(() => {
    if (!anyTucked) return;
    const timer = window.setInterval(() => setTick((tick) => tick + 1), MINIMIZED_CLOCK_MS);
    return () => window.clearInterval(timer);
  }, [anyTucked]);

  // All pending decisions participate in the shared stack, alongside other notices.
  const layer = useNoticeLayer();
  if ((floatingVisible.length === 0 && replies.length === 0) || !layer) return null;

  // One chip per minimized card or reply; a click brings that one back.
  const chips = [
    ...tuckedCards.map((card) => {
      const yours = cardMove(card, watching(card), levelOf(card)) !== "proxy";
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
      {onScreen.length > 0 || shownReplies.length > 0 || (!footerSlot && chipRow)
        ? createPortal(
            <div {...noticeGroup("decision")}>
              {shownReplies.map((reply) => (
                <article
                  key={reply.id}
                  data-notice
                  data-notice-id={reply.id}
                  role="status"
                  className="liquid-glass pointer-events-auto shrink-0 rounded-2xl px-3.5 py-3"
                >
                  <div className="flex items-start gap-2">
                    <span className="min-w-0 flex-1">
                      <span className="block text-[12.5px] font-semibold text-content">
                        {reply.title}
                        {reply.count > 1 ? (
                          <span className="ml-1.5 text-[11px] font-normal tabular-nums text-content/40">×{reply.count}</span>
                        ) : null}
                      </span>
                      <NoticeDetails
                        text={[reply.body, reply.details].filter((part) => part.trim()).join("\n\n")}
                        label="Show details"
                        hideLabel="Hide details"
                      />
                    </span>
                    <MinimizeButton onMinimize={() => tuck(reply.id)} />
                    <button
                      type="button"
                      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-content/10 px-2 py-0.5 text-[11px] text-content/70 hover:bg-content/20"
                      onClick={() => {
                        // Closed for this app session: the engine raising it again does not bring it back.
                        dismissEngineNotice(reply.id);
                        retireNotice(reply.id);
                        setReplies((current) => current.filter((r) => r.id !== reply.id));
                      }}
                    >
                      <X className="size-3 shrink-0" strokeWidth={2} />
                      <span>Dismiss</span>
                    </button>
                  </div>
                </article>
              ))}
              {/* When a fetch brings several decisions at once, the stack sees
                  them oldest first, regardless of the proxy's speech priority. */}
              {onScreen.sort((a, b) => a.createdAt - b.createdAt).map((card) => (
                <DecisionCard
                  key={card.token}
                  card={card}
                  origin={originOf(card)}
                  proxyWatching={watching(card)}
                  className="pointer-events-auto"
                  onDone={() => {
                    hide(card.token);
                    loadCards();
                  }}
                  onExpired={() => {
                    hide(card.token);
                    if (!autoOpenedOnExpiry.has(card.token)) {
                      autoOpenedOnExpiry.add(card.token);
                      originOf(card)?.onOpen();
                    }
                  }}
                  onMinimize={() => tuck(card.token)}
                />
              ))}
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
