import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Brain } from "../../../shared/ui/icons";
import { LAYER } from "../../../shared/lib/layers";
import { useNoticeLayer } from "../../../app/mobile/noticeLayer";
import { ENGINE_API } from "../../../config/engineApi";
import { MEMORY_ENGINE_ORIGIN } from "../../memory/model/memoryEngine";
import {
  decideCard,
  fetchPendingCards,
  type OwnerCard,
} from "../../memory/model/ownerConsole";
import { raisedByWatchman } from "../../memory/model/proxyReview";
import { readCardAloud } from "../../voice/model/readAloud";
import {
  loadBuiltinSetups,
  subscribeBuiltinSetups,
} from "../../automations/model/builtinSetups";
import { allowsProjectNotification } from "../model/notificationPreferences";
import { knownNotificationProject } from "../model/notificationProjects";
import { useProjectNotificationPreferences } from "../hooks/useProjectNotificationPreferences";
import { clearError, reasonText, reportError } from "../model/errorNotices";

const BACKSTOP_MS = 30_000;
const hasConsoleSetup = () =>
  loadBuiltinSetups().some((setup) => setup.kind === "proxy" || setup.kind === "auditor");

/**
 * Incord's decision cards that no Watchman session is showing — guard
 * confirmations from agents in a terminal, the auditor's findings that need the
 * owner, the proxy's escalations — as global cards anywhere in the app, answered
 * in place. Nothing connects until a Proxy or Auditor has been created here.
 */
export function IncordCardToasts() {
  useProjectNotificationPreferences();
  const active = useSyncExternalStore(subscribeBuiltinSetups, hasConsoleSetup, () => false);
  const [cards, setCards] = useState<OwnerCard[]>([]);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());

  const load = useCallback(() => {
    fetchPendingCards()
      .then(setCards)
      .catch(() => setCards([]));
  }, []);

  useEffect(() => {
    if (!active) {
      setCards([]);
      return;
    }
    load();
    const stream =
      typeof EventSource === "undefined"
        ? null
        : new EventSource(`${MEMORY_ENGINE_ORIGIN}${ENGINE_API.owner.stream}`);
    stream?.addEventListener("pending", load);
    stream?.addEventListener("decided", load);
    const timer = window.setInterval(load, BACKSTOP_MS);
    return () => {
      stream?.close();
      window.clearInterval(timer);
    };
  }, [active, load]);

  const visible = cards.filter(
    (card) =>
      // The proxy is still deciding a held card; it is not the owner's yet.
      (card.proxyReviewed || card.source !== "forward") &&
      !raisedByWatchman(card.token) &&
      !hidden.has(card.token),
  );
  // A card that reaches the owner is said once, when replies are read aloud.
  const shownTokens = visible.slice(0, 3).map((card) => card.token).join(",");
  useEffect(() => {
    for (const card of visible.slice(0, 3)) void readCardAloud(card).catch(() => undefined);
  }, [shownTokens]);
  // Over the page on the desktop, in the footer's tray on a phone.
  const layer = useNoticeLayer();
  if (!active || visible.length === 0 || !layer) return null;

  return createPortal(
    <div
      aria-live="polite"
      style={{ zIndex: LAYER.toast }}
      className="pointer-events-none fixed right-3 bottom-3 flex w-[min(360px,calc(100vw-24px))] flex-col gap-2"
    >
      {visible.slice(0, 3).map((card) => (
        <CardToast
          key={card.token}
          card={card}
          onDone={() => {
            setHidden((prev) => new Set(prev).add(card.token));
            load();
          }}
        />
      ))}
    </div>,
    layer,
  );
}

function CardToast({ card, onDone }: { card: OwnerCard; onDone: () => void }) {
  const [occurredAt] = useState(Date.now);
  const project = knownNotificationProject(card.project);
  if (
    project &&
    !allowsProjectNotification({ projectId: project.id, category: "agentInput", occurredAt })
  ) {
    return null;
  }
  const answer = (verb: "approve" | "dismiss") =>
    decideCard(card.token, verb)
      .then(() => {
        clearError(`incord-card:decide:${card.token}`);
        onDone();
      })
      .catch((reason: unknown) =>
        reportError(
          `incord-card:decide:${card.token}`,
          verb === "approve" ? `Couldn't approve "${card.title}"` : `Couldn't dismiss "${card.title}"`,
          reasonText(reason),
        ),
      );
  const projectName = card.project.replace(/\\/g, "/").split("/").filter(Boolean).pop() || card.project;

  return (
    <article
      data-notice
      className="approval-toast pointer-events-auto overflow-hidden rounded-xl border border-content/20 border-dashed bg-content/10 shadow-xl backdrop-blur-xl"
      role="status"
    >
      <div className="flex flex-col gap-2 px-3.5 py-3">
        <span className="flex items-center gap-2">
          <Brain className="size-4 shrink-0 text-content/70" strokeWidth={1.75} />
          <span className="min-w-0 flex-1 truncate text-[13px] font-semibold leading-snug text-content">
            {card.title}
          </span>
          <span className="shrink-0 text-[11px] text-amber-400">Severity {card.severity}</span>
        </span>
        <span className="line-clamp-3 whitespace-pre-wrap text-[12px] leading-relaxed text-content/70">
          {card.proxyNote || card.detail}
        </span>
        <span className="text-[11px] text-content/40">
          Incord{projectName ? ` · ${projectName}` : ""}
          {card.pinRequired ? " · needs your PIN" : ""}
        </span>
      </div>
      <div className="flex gap-2 border-t border-stroke px-3.5 py-2.5">
        <button
          type="button"
          className="flex-1 rounded-md bg-content px-2.5 py-1 text-[11px] font-medium text-background-base hover:bg-content/80"
          onClick={() => void answer("approve")}
        >
          Approve
        </button>
        <button
          type="button"
          className="flex-1 rounded-md bg-content/10 px-2.5 py-1 text-[11px] font-medium text-content/70 hover:bg-content/20"
          onClick={() => void answer("dismiss")}
        >
          Dismiss
        </button>
      </div>
    </article>
  );
}
