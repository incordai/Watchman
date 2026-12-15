// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ENGINE_API } from "../../../config/engineApi";
import { Check, Link2 } from "../../../shared/ui/icons";
import { LiveBroadcastIcon } from "../../live/ui/LiveBroadcastIcon";
import { teamLiveShareUrl } from "../../live/model/liveLinks";
import { checkLivePermissions } from "../../live/model/livePermissions";
import type { DecodedMeetingReport } from "../../live/model/umaMeetingDecoder";
import { LivePermissionsGate } from "../../live/ui/LivePermissionsGate";
import { WatchmanLiveStage } from "../../live/ui/WatchmanLiveStage";
import type { PermissionEntry } from "../../permissions/model/permissions";
import { fetchTeamMemberEmails, MEMORY_ENGINE_ORIGIN } from "../../memory/model/memoryEngine";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { DEFAULT_RUNTIME_MODE, type HarnessId } from "../../sessions/model/session";
import { AgentTranscript } from "../../sessions/ui/AgentTranscript";
import { Composer } from "../../sessions/ui/Composer";
import { fetchBindings, type Bindings } from "../../team/model/teamEngine";
import {
  fetchTeamMessages,
  postTeamMessage,
  teamReach,
  teamTranscript,
  type TeamMessage,
  type TeamReach,
} from "../model/teamChat";

/*
 * The Chat window talking to the team: teammates' messages, peer to peer
 * (`chat/model/teamChat.ts`). Opened from the + menu's "Talk to › Team"
 * (ChatTarget.tsx), shown by ChatPage.tsx in place of the conversation as the
 * proxy's is (automations/ui/builtin/ConsoleChat.tsx ProxyChat).
 */

/** How often the thread is read again while the engine's live stream is quiet or down. */
const BACKSTOP_MS = 30_000;

const REACH_NOTE: Record<Exclude<TeamReach, "team">, string> = {
  none: "This machine isn't in a team yet, so your messages stay here. Join or set up a team in Settings › Team.",
  removed: "This machine was removed from its team, so your messages stay here.",
  noChat: "Your team's key doesn't carry chat, so your messages stay here. Turn on chat for it in Settings › Team.",
};

/**
 * Topic: standalone Chat controller
 * Shared team chat view whose composer opts out of session `activeCli` sync.
 */
export function TeamChat({
  harness,
  model,
  modelSettings,
  onModelChange,
  onModelSettingsChange,
  plusMenu,
  plusChip,
  voiceHelpPageId,
}: {
  harness: HarnessId;
  model: string;
  modelSettings: Record<string, string>;
  onModelChange: (harness: HarnessId, model: string) => void;
  onModelSettingsChange: (settings: Record<string, string>) => void;
  plusMenu?: (close: () => void) => ReactNode;
  plusChip?: ReactNode;
  voiceHelpPageId?: string | null;
}) {
  const [messages, setMessages] = useState<TeamMessage[]>([]);
  const [bindings, setBindings] = useState<Bindings | null>(null);
  const [emails, setEmails] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const [liveOpen, setLiveOpen] = useState(false);
  const [liveGateEntries, setLiveGateEntries] = useState<PermissionEntry[] | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [decodedNotice, setDecodedNotice] = useState<string | null>(null);

  const loadThread = useCallback(() => {
    fetchTeamMessages().then(
      (next) => {
        setMessages(next);
        clearError("team:chat");
      },
      (reason: unknown) => reportError("team:chat", "Couldn't read the team chat", { say: "The team's messages did not load. Check your connection; it tries again by itself.", details: reasonText(reason) }),
    );
  }, []);
  const loadTeam = useCallback(() => {
    fetchBindings().then(setBindings, (reason: unknown) =>
      reportError("team:chat:team", "Couldn't read this machine's team", { say: "This computer's team did not load. Try again in a moment.", details: reasonText(reason) }),
    );
    // Names need the account's team list; without it teammates are named by machine.
    fetchTeamMemberEmails().then(setEmails, () => undefined);
  }, []);

  // A message (`team`) or a change of team (`teams`) on the engine's stream,
  // and a slow read in case the stream is down.
  useEffect(() => {
    loadThread();
    loadTeam();
    const stream =
      typeof EventSource === "undefined" ? null : new EventSource(`${MEMORY_ENGINE_ORIGIN}${ENGINE_API.owner.stream}`);
    stream?.addEventListener("team", loadThread);
    stream?.addEventListener("teams", loadTeam);
    const timer = window.setInterval(loadThread, BACKSTOP_MS);
    return () => {
      stream?.close();
      window.clearInterval(timer);
    };
  }, [loadThread, loadTeam]);

  const [queued, setQueued] = useState<Array<{ id: string; text: string }>>([]);
  const queuedRef = useRef<Array<{ id: string; text: string }>>([]);
  const sendingRef = useRef(false);
  const blocks = useMemo(() => teamTranscript(messages, bindings?.nodeId ?? "", emails), [messages, bindings, emails]);
  const reach = bindings ? teamReach(bindings) : null;
  const activeBinding = useMemo(
    () => bindings?.bindings.find((b) => !b.removed) ?? null,
    [bindings],
  );
  const activeTeamId = activeBinding?.teamId || bindings?.nodeId || "local";
  const localLabel = (bindings?.memberId && emails[bindings.memberId]) || "You";
  const teammateTiles = useMemo(
    () =>
      Object.entries(emails)
        .filter(([id]) => id !== bindings?.memberId)
        .map(([id, label]) => ({ id, label })),
    [emails, bindings?.memberId],
  );

  const copyTeamLiveLink = async () => {
    const url = teamLiveShareUrl(activeTeamId);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      // Clipboard unavailable.
    }
  };

  const handleMeetingDecoded = useCallback((report: DecodedMeetingReport) => {
    setDecodedNotice(
      `Uma decoded & saved meeting (${report.topics.slice(0, 3).join(", ") || report.roomId}${
        report.actionItems.length ? ` · ${report.actionItems.length} action item(s)` : ""
      })`,
    );
    window.setTimeout(() => setDecodedNotice(null), 6000);
  }, []);

  const dispatchTeamMessage = useCallback(
    (text: string) => {
      sendingRef.current = true;
      setSending(true);
      postTeamMessage(text)
        .then(() => {
          clearError("team:send");
          loadThread();
        })
        .catch((reason: unknown) =>
          reportError("team:send", "Couldn't send that to the team", {
            say: "Your message was not sent. Send it again.",
            details: reasonText(reason),
          }),
        )
        .finally(() => {
          const [next, ...rest] = queuedRef.current;
          if (next) {
            queuedRef.current = rest;
            setQueued(rest);
            dispatchTeamMessage(next.text);
          } else {
            sendingRef.current = false;
            setSending(false);
          }
        });
    },
    [loadThread],
  );

  const send = (text: string) => {
    const clean = text.trim();
    if (!clean) return false;
    if (sendingRef.current) {
      const next = [...queuedRef.current, { id: `tq-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, text: clean }];
      queuedRef.current = next;
      setQueued(next);
      return true;
    }
    dispatchTeamMessage(clean);
    return true;
  };

  const removeQueued = (id: string) => {
    const next = queuedRef.current.filter((item) => item.id !== id);
    queuedRef.current = next;
    setQueued(next);
  };

  const toggleTeamLive = useCallback(async () => {
    if (liveOpen) {
      setLiveOpen(false);
      return;
    }
    const perm = await checkLivePermissions();
    if (!perm.allowed) {
      setLiveGateEntries(perm.entries);
      return;
    }
    setLiveOpen(true);
  }, [liveOpen]);

  const teamLiveActions = (
    <>
      <button
        type="button"
        data-team-live-share="true"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => void copyTeamLiveLink()}
        aria-label={copiedLink ? "Team live link copied" : "Copy team live share link"}
        title={copiedLink ? "Copied team live link!" : `Copy team live link (${teamLiveShareUrl(activeTeamId)})`}
        className={`relative grid size-7 shrink-0 place-items-center rounded-md transition-colors ${
          copiedLink ? "text-emerald-400" : "text-content hover:bg-content/10"
        }`}
      >
        {copiedLink ? <Check className="size-[17px]" strokeWidth={2} /> : <Link2 className="size-[18px]" strokeWidth={2} />}
      </button>
      <button
        type="button"
        data-team-live-toggle="true"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => void toggleTeamLive()}
        aria-label={liveOpen ? "Close team live video" : "Open team live video"}
        aria-pressed={liveOpen}
        title={liveOpen ? "Close team live video" : "Start team live video call"}
        className={`relative grid size-7 shrink-0 place-items-center rounded-md transition-colors ${
          liveOpen ? "text-red-500 motion-safe:animate-pulse" : "text-content hover:bg-content/10"
        }`}
      >
        <LiveBroadcastIcon className="size-[18px]" />
      </button>
    </>
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {liveGateEntries ? (
        <LivePermissionsGate
          title="Allow permissions to start Team Live"
          initialEntries={liveGateEntries}
          onAllowed={() => {
            setLiveGateEntries(null);
            setLiveOpen(true);
          }}
          onClose={() => setLiveGateEntries(null)}
        />
      ) : null}
      {liveOpen ? (
        <div className="shrink-0 px-3 pt-2">
          <WatchmanLiveStage
            mode="team"
            roomId={activeTeamId}
            title={activeBinding?.project ? `${activeBinding.project} · ${activeTeamId}` : `Team · ${activeTeamId}`}
            localLabel={localLabel}
            teammates={teammateTiles}
            onMeetingDecoded={handleMeetingDecoded}
            onClose={() => setLiveOpen(false)}
          />
        </div>
      ) : null}
      {decodedNotice ? (
        <p className="shrink-0 px-4 pt-1.5 text-[11.5px] text-emerald-400">{decodedNotice}</p>
      ) : null}
      <div className="min-h-0 flex-1">
        {blocks.length ? (
          <AgentTranscript
            blocks={blocks}
            busy={false}
            cwd="~"
            harness={harness}
            model={model}
            modelSettings={modelSettings}
            onApproval={() => undefined}
          />
        ) : (
          <div className="grid h-full place-items-center px-6">
            <div className="max-w-md text-center">
              <h1 className="text-[20px] font-semibold text-content">Team chat</h1>
              <p className="mt-2 text-[12.5px] leading-relaxed text-content/45">
                Talk with your teammates. Messages go machine to machine over your team's peer-to-peer link.
              </p>
            </div>
          </div>
        )}
      </div>
      {reach && reach !== "team" ? (
        <p className="shrink-0 px-5 pb-1 text-[11.5px] leading-snug text-content/45">{REACH_NOTE[reach]}</p>
      ) : null}
      <div data-chat-composer className="mx-auto w-full max-w-4xl shrink-0 p-1.5 pt-0">
        {queued.length > 0 ? (
          <div
            data-team-queued-strip="true"
            className="mb-1.5 flex flex-col gap-1 rounded-lg border border-stroke/60 bg-content/[0.03] px-2.5 py-1.5"
          >
            <span className="text-[10.5px] font-semibold uppercase tracking-wide text-content/55">
              Queued ({queued.length})
            </span>
            {queued.map((item) => (
              <div key={item.id} className="flex items-center justify-between gap-2 text-[12px] text-content/85">
                <span className="truncate">{item.text}</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs shrink-0"
                  onClick={() => removeQueued(item.id)}
                >
                  Cancel
                </button>
              </div>
            ))}
          </div>
        ) : null}
        <Composer
          compact
          focused={false}
          syncActiveCli={false}
          harness={harness}
          model={model}
          modelSettings={modelSettings}
          runtimeMode={DEFAULT_RUNTIME_MODE}
          cwd="~"
          executionCwd="~"
          hideProjectPicker
          hideBranchPicker
          hideTopBar
          voiceHelpPageId={voiceHelpPageId}
          placeholder="Message your team…"
          inputAriaLabel="Message your team"
          plusMenu={plusMenu}
          plusChip={plusChip}
          actionsBeforeVoice={teamLiveActions}
          busy={sending}
          allowBusySubmit={true}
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
