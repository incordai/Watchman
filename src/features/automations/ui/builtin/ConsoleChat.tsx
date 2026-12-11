// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import {
  Check,
  CheckCircle,
  CircleAlert,
  CircleHelp,
  FileScript,
  MessageSquare,
  Shield,
  Trash2,
} from "../../../../shared/ui/icons";
import { AgentTranscript } from "../../../sessions/ui/AgentTranscript";
import { Composer } from "../../../sessions/ui/Composer";
import { DEFAULT_RUNTIME_MODE, type HarnessId } from "../../../sessions/model/session";
import { ENGINE_API } from "../../../../config/engineApi";
import { MEMORY_ENGINE_ORIGIN } from "../../../memory/model/memoryEngine";
import { DecisionCard } from "../../../notifications/ui/DecisionCard";
import { claimInlineTokens, releaseInlineTokens } from "../../../notifications/model/inlineCardClaims";
import { cardMove, isExpired } from "../../../memory/model/decisionCards";
import { fetchProxyConfig, proxyWatches, type ProxyConfig } from "../../../memory/model/proxy";
import {
  clearSolvedFindings,
  dismissFinding,
  fetchFindings,
  findingTab,
  type FindingTab,
  fetchPendingCards,
  fetchProjectFeed,
  postToProxy,
  projectMatches,
  type FeedPost,
  type Finding,
  type OwnerCard,
} from "../../../memory/model/ownerConsole";
import { ENGINE_HARNESSES } from "../../model/builtinSetups";
import { auditTranscript, openQuestion, proxyTranscript } from "../../model/consoleBlocks";
import { clearError, reasonText, reportError } from "../../../notifications/model/errorNotices";

/** How often the chat re-reads while the engine's live stream is quiet or down. */
const BACKSTOP_MS = 30_000;
const STREAM_EVENTS = ["post", "pending", "decided"] as const;

/** Re-reads on every engine event that can change the conversation, with a slow backstop. */
function useConsoleRefresh(load: () => void) {
  useEffect(() => {
    load();
    const stream =
      typeof EventSource === "undefined"
        ? null
        : new EventSource(`${MEMORY_ENGINE_ORIGIN}${ENGINE_API.owner.stream}`);
    for (const name of STREAM_EVENTS) stream?.addEventListener(name, load);
    const timer = window.setInterval(load, BACKSTOP_MS);
    return () => {
      stream?.close();
      window.clearInterval(timer);
    };
  }, [load]);
}

function useProxyChatState(project: string) {
  const [posts, setPosts] = useState<FeedPost[]>([]);
  const [cards, setCards] = useState<OwnerCard[]>([]);
  /** Cards whose deadline passed while shown: the engine takes no answer to them now. */
  const [expired, setExpired] = useState<ReadonlySet<string>>(new Set());
  const [proxy, setProxy] = useState<Pick<ProxyConfig, "briefs">>({ briefs: [] });
  const [sending, setSending] = useState(false);
  const [mode, setMode] = useState<"prd" | "ask">("prd");

  const load = useCallback(() => {
    Promise.all([fetchProjectFeed(project), fetchPendingCards(), fetchProxyConfig()])
      .then(([feed, pending, config]) => {
        setPosts(feed);
        setCards(pending.filter((card) => projectMatches(project, card.project)));
        setProxy(config);
        clearError(`proxy:chat:${project}`);
      })
      .catch((reason: unknown) =>
        reportError(`proxy:chat:${project}`, "Couldn't read the proxy conversation", {
          say: "The conversation did not load. Try opening it again.",
          details: reasonText(reason),
        }),
      );
  }, [project]);
  useConsoleRefresh(load);

  const blocks = useMemo(() => proxyTranscript(posts), [posts]);
  const watching = useCallback((card: OwnerCard) => proxyWatches(proxy, card.project), [proxy]);
  const waiting = useMemo(
    () =>
      cards
        .filter((card) => !expired.has(card.token) && !isExpired(card, Math.floor(Date.now() / 1000)))
        .sort(
          (a, b) =>
            Number(cardMove(a, watching(a)) === "proxy") - Number(cardMove(b, watching(b)) === "proxy") ||
            a.createdAt - b.createdAt,
        ),
    [cards, watching, expired],
  );
  const question = openQuestion(posts);
  const working = posts.length > 0 && posts[posts.length - 1].kind === "processing";

  const send = (text: string) => {
    const message = text.trim();
    if (!message || sending) return false;
    setSending(true);
    // An open question from the proxy is answered in the belief conversation.
    const kind = question ? "prd" : mode;
    postToProxy(message, project, kind, question?.id ?? "")
      .then(() => {
        clearError(`proxy:send:${project}`);
        load();
      })
      .catch((reason: unknown) =>
        reportError(`proxy:send:${project}`, "Couldn't send that to the proxy", {
          say: "Your message was not sent. Send it again.",
          details: reasonText(reason),
        }),
      )
      .finally(() => setSending(false));
    return true;
  };

  return {
    blocks,
    waiting,
    watching,
    question,
    working,
    sending,
    mode,
    setMode,
    load,
    markExpired: (token: string) => setExpired((prev) => new Set(prev).add(token)),
    send,
  };
}

/**
 * The owner's conversation with the proxy for one project: the belief chat
 * (the PRD, roadmap and the proxy's own questions), questions about what it did,
 * and the project's cards waiting on the owner, each a full `DecisionCard`
 * answered in place — the owner's calls first, then what the proxy is deciding.
 */
export function ProxyChat({
  project,
  harness,
  model,
  modelSettings,
  onModelChange,
  onModelSettingsChange,
  plusMenu,
  plusChip,
  voiceHelpPageId,
}: {
  project: string;
  harness: HarnessId;
  model: string;
  modelSettings: Record<string, string>;
  onModelChange: (harness: HarnessId, model: string) => void;
  onModelSettingsChange: (settings: Record<string, string>) => void;
  /** The host's + menu and its chip, when the chat can be switched from its own box. */
  plusMenu?: (close: () => void) => ReactNode;
  plusChip?: ReactNode;
  voiceHelpPageId?: string | null;
}) {
  const { blocks, waiting, watching, question, working, sending, mode, setMode, load, markExpired, send } =
    useProxyChatState(project);
  const placeholder = question
    ? "Answer the proxy's question…"
    : mode === "prd"
      ? "Tell the proxy about the plan, the PRD or the roadmap…"
      : "Ask the proxy why it decided something…";

  const proxyModeMenu = (close: () => void) => (
    <>
      {plusMenu ? (
        <>
          {plusMenu(close)}
          <div className="my-1 border-t border-content/10" />
        </>
      ) : null}
      <p className="px-2 pb-1 pt-0.5 text-[10px] font-medium uppercase tracking-wide text-content/40">
        Proxy mode
      </p>
      <button
        type="button"
        aria-pressed={mode === "prd"}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          setMode("prd");
          close();
        }}
        className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left text-content hover:bg-content/10"
      >
        <FileScript className="mt-0.5 size-4 shrink-0 text-accent/85" strokeWidth={1.75} />
        <span className="min-w-0 flex-1">
          <span className="block text-[13px]">Brief &amp; PRD</span>
          <span className="block truncate whitespace-nowrap text-[11px] leading-4 text-content/45">
            Update plan, belief, and product doc
          </span>
        </span>
        {mode === "prd" ? <Check className="mt-0.5 size-3.5 shrink-0 text-accent" /> : null}
      </button>
      <button
        type="button"
        aria-pressed={mode === "ask"}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          setMode("ask");
          close();
        }}
        className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left text-content hover:bg-content/10"
      >
        <CircleHelp className="mt-0.5 size-4 shrink-0 text-amber-300/85" strokeWidth={1.75} />
        <span className="min-w-0 flex-1">
          <span className="block text-[13px]">Decisions</span>
          <span className="block truncate whitespace-nowrap text-[11px] leading-4 text-content/45">
            Ask why the proxy decided something
          </span>
        </span>
        {mode === "ask" ? <Check className="mt-0.5 size-3.5 shrink-0 text-accent" /> : null}
      </button>
    </>
  );

  const modeChip = question ? (
    <span className="inline-flex h-6 items-center gap-1 rounded-full border border-accent/30 bg-accent/10 px-2 text-[11px] font-medium text-accent">
      <MessageSquare className="size-3 shrink-0" strokeWidth={1.75} />
      <span>Answering proxy</span>
    </span>
  ) : (
    <span className="inline-flex h-6 items-center gap-1 rounded-full border border-content/12 bg-content/5 px-2 text-[11px] font-medium text-content/75">
      {mode === "prd" ? (
        <FileScript className="size-3 shrink-0 text-accent/85" strokeWidth={1.75} />
      ) : (
        <CircleHelp className="size-3 shrink-0 text-amber-300/85" strokeWidth={1.75} />
      )}
      <span>{mode === "prd" ? "Brief & PRD" : "Decisions"}</span>
    </span>
  );

  const combinedChip = plusChip ? (
    <span className="inline-flex items-center gap-1">
      {plusChip}
      {modeChip}
    </span>
  ) : (
    modeChip
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="min-h-0 flex-1">
        <AgentTranscript
          blocks={blocks}
          busy={working}
          cwd={project}
          harness={harness}
          model={model}
          modelSettings={modelSettings}
          onApproval={() => undefined}
        />
      </div>
      <ProxyWaitingSection waiting={waiting} watching={watching} onDone={load} onExpired={markExpired} />
      <div data-chat-composer className="mx-auto w-full max-w-4xl shrink-0 p-1.5 pt-0">
        <Composer
          compact
          focused={false}
          syncActiveCli={false}
          harness={harness}
          model={model}
          modelSettings={modelSettings}
          runtimeMode={DEFAULT_RUNTIME_MODE}
          cwd={project}
          executionCwd={project}
          hideProjectPicker
          hideBranchPicker
          hideTopBar
          voiceHelpPageId={voiceHelpPageId ?? "automations"}
          placeholder={placeholder}
          inputAriaLabel="Message the proxy"
          plusMenu={proxyModeMenu}
          plusLabel="Choose proxy mode (Brief & PRD or Decisions)"
          plusChip={combinedChip}
          allowedModelHarnesses={ENGINE_HARNESSES}
          busy={sending}
          allowBusySubmit={false}
          onFocus={() => undefined}
          onCwdChange={() => undefined}
          onModelChange={onModelChange}
          onModelSettingsChange={onModelSettingsChange}
          onRuntimeModeChange={() => undefined}
          onSubmit={(text) => send(text)}
        />
      </div>
    </div>
  );
}

function ProxyWaitingSection({
  waiting,
  watching,
  onDone,
  onExpired,
}: {
  waiting: OwnerCard[];
  watching: (card: OwnerCard) => boolean;
  onDone: () => void;
  onExpired: (token: string) => void;
}) {
  const ownerId = useId();
  const tokensKey = waiting.map((c) => c.token).join(",");
  useEffect(() => {
    claimInlineTokens(ownerId, tokensKey ? tokensKey.split(",") : []);
    return () => releaseInlineTokens(ownerId);
  }, [ownerId, tokensKey]);
  if (waiting.length === 0) return null;
  return (
    <section aria-label="Waiting on you" className="flex max-h-[45%] shrink-0 flex-col gap-2 overflow-y-auto px-3 pb-2">
      <span className="px-1 text-[10.5px] font-semibold uppercase tracking-wide text-content/45">
        Waiting on you · {waiting.length}
      </span>
      {waiting.map((card) => (
        <DecisionCard
          key={card.token}
          card={card}
          proxyWatching={watching(card)}
          onDone={onDone}
          onExpired={() => onExpired(card.token)}
        />
      ))}
    </section>
  );
}

const FINDING_TABS: { tab: FindingTab; label: string; icon: typeof CircleAlert; empty: string }[] = [
  { tab: "open", label: "Open", icon: CircleAlert, empty: "Nothing open. New findings appear here as the auditor raises them." },
  { tab: "needs", label: "Needs you", icon: Shield, empty: "Nothing is waiting on you." },
  { tab: "solved", label: "Solved", icon: CheckCircle, empty: "No solved findings." },
];

function useAuditorFindingsState(folder: string) {
  const [findings, setFindings] = useState<Finding[]>([]);
  /** The last read failed: an empty list is then unknown, not "no findings". */
  const [unread, setUnread] = useState(false);
  /** The tab the owner picked; until then, whatever waits on them, else the open ones. */
  const [picked, setPicked] = useState<FindingTab | null>(null);
  /** "Clear solved" asks once more before it deletes anything. */
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  /** Open findings the owner kept for the coding agent: not asked about again while this view is open. */
  const [kept, setKept] = useState<ReadonlySet<string>>(() => new Set());

  const load = useCallback(() => {
    fetchFindings(folder)
      .then((next) => {
        setFindings(next);
        setUnread(false);
        clearError("auditor:findings");
      })
      .catch((reason: unknown) => {
        setUnread(true);
        reportError("auditor:findings", "Couldn't read the auditor's findings", {
          say: "The findings did not load. Try again in a moment.",
          details: reasonText(reason),
        });
      });
  }, [folder]);
  useConsoleRefresh(load);

  const byTab = useMemo(() => {
    const groups: Record<FindingTab, Finding[]> = { open: [], needs: [], solved: [] };
    for (const finding of findings) groups[findingTab(finding.status)].push(finding);
    return groups;
  }, [findings]);
  const tab: FindingTab = picked ?? (byTab.needs.length > 0 ? "needs" : "open");
  const transcript = useMemo(() => auditTranscript(byTab[tab], kept), [byTab, tab, kept]);

  const clearSolved = () => {
    setClearing(true);
    clearSolvedFindings(folder)
      .then(() => {
        clearError("auditor:clear");
        load();
      })
      .catch((reason: unknown) =>
        reportError("auditor:clear", "Couldn't clear the solved findings", {
          say: "The solved findings are still listed. Try clearing them again.",
          details: reasonText(reason),
        }),
      )
      .finally(() => {
        setClearing(false);
        setConfirmClear(false);
      });
  };

  const handleApproval = (requestId: number, decision: string) => {
    const id = transcript.actions.get(requestId);
    if (!id) return;
    if (decision !== "allow") {
      setKept((before) => new Set(before).add(id));
      return;
    }
    dismissFinding(id)
      .then(() => {
        clearError("auditor:decide");
        load();
      })
      .catch((reason: unknown) =>
        reportError("auditor:decide", "Couldn't dismiss that finding", {
          say: "The finding is still listed. Try dismissing it again.",
          details: reasonText(reason),
        }),
      );
  };

  return {
    byTab,
    tab,
    unread,
    confirmClear,
    clearing,
    transcript,
    selectTab: (option: FindingTab) => {
      setPicked(option);
      setConfirmClear(false);
    },
    onClearClick: () => (confirmClear ? clearSolved() : setConfirmClear(true)),
    handleApproval,
  };
}

/**
 * The auditor's findings for one project in three tabs, so solved ones never
 * mix with live work (the owner, 2026-10-24): Open (still argued), Needs you
 * (`needs_human`) and Solved (resolved or withdrawn, which can be cleared).
 * Each finding carries the auditor ↔ checker argument, and an open one asks
 * whether to dismiss it: Allow dismisses it, Deny keeps it with the project's
 * coding agent (handed it at its next turn) and is not asked again while this
 * view is open. Nothing here applies a fix: the engine edits no project file.
 * The engine takes no written reply on a finding, so there is nothing to type
 * here. Tabs: `ownerConsole.ts` findingTab.
 */
export function AuditorChat({ folder, harness, model }: { folder: string; harness: HarnessId; model: string }) {
  const { byTab, tab, unread, confirmClear, clearing, transcript, selectTab, onClearClick, handleApproval } =
    useAuditorFindingsState(folder);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-5 pt-2 pb-1">
        <div
          role="tablist"
          aria-label="Findings"
          className="inline-flex items-center gap-0.5 rounded-lg border border-content/10 bg-content/4 p-0.5 text-[11.5px] text-content/55"
        >
          {FINDING_TABS.map(({ tab: option, label, icon: TabIcon }) => (
            <button
              key={option}
              type="button"
              role="tab"
              aria-selected={tab === option}
              onClick={() => selectTab(option)}
              className={`inline-flex h-6.5 items-center gap-1.5 rounded-md px-2.5 font-medium transition-colors ${
                tab === option ? "bg-selection text-content shadow-xs" : "hover:bg-content/5 hover:text-content"
              }`}
            >
              <TabIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
              <span>
                {label} · {byTab[option].length}
              </span>
            </button>
          ))}
        </div>
        {tab === "solved" && byTab.solved.length > 0 ? (
          <button
            type="button"
            disabled={clearing}
            onClick={onClearClick}
            className="ml-auto inline-flex h-7 items-center gap-1.5 rounded-md border border-content/12 px-2.5 text-[11.5px] font-medium text-content/65 transition-colors hover:bg-red-500/12 hover:text-red-300 disabled:opacity-40"
          >
            <Trash2 className="size-3.5 shrink-0" strokeWidth={1.75} />
            <span>{confirmClear ? `Delete ${byTab.solved.length} solved for good?` : "Clear solved"}</span>
          </button>
        ) : null}
      </div>
      <div className="min-h-0 flex-1">
        {byTab[tab].length === 0 ? (
          <p className="px-8 py-10 text-center text-[12px] text-content/45">
            {unread ? "Findings aren't available right now." : FINDING_TABS.find((t) => t.tab === tab)!.empty}
          </p>
        ) : (
          <AgentTranscript
            blocks={transcript.blocks}
            cwd={folder}
            harness={harness}
            model={model}
            onApproval={handleApproval}
          />
        )}
      </div>
    </div>
  );
}
