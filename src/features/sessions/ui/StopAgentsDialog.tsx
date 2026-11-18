// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { Modal } from "../../../shared/ui/Modal";
import { DANGER_BUTTON, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../team/ui/parts";
import { formatLiveElapsed } from "../model/liveAgents";
import { HARNESS_TITLE } from "../model/session";
import type { WorkingAgent } from "../model/workingAgents";

/**
 * What Stop asks when more than one agent is working in a chat (the owner,
 * 2026-11-13): who to stop. Every working agent is listed with its name or
 * role, the agent CLI it runs on, what it is doing and how long it has run.
 * "Stop all" is what Stop always did; "Stop selected" stops only the ticked
 * agents and leaves the rest running. Only an agent that can really be stopped
 * alone has a box; the others are shown with one plain line saying they stop
 * with their lead (`workingAgents.ts` has which are which and why).
 *
 * In the app's dialog (`Modal`, `ConfirmDialog`'s buttons). Rendered by
 * `Composer.tsx` ComposerAction; `getAgents` is read on every render so the
 * list and the timers stay true while it is open, and it closes itself once
 * nobody is working.
 */
export function StopAgentsDialog({
  getAgents,
  onStopAll,
  onStopSome,
  onClose,
}: {
  getAgents: () => readonly WorkingAgent[];
  onStopAll: () => void;
  onStopSome: (ids: readonly string[]) => void;
  onClose: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const agents = getAgents();
  const count = agents.length;
  useEffect(() => {
    if (count === 0) onClose();
  }, [count, onClose]);

  const aloneAgents = agents.filter((agent) => agent.alone);
  const chosen = aloneAgents.filter((agent) => picked.has(agent.id)).map((agent) => agent.id);
  const toggle = (id: string) =>
    setPicked((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <Modal title="Stop which agents?" size="sm" onClose={onClose}>
      <div className="space-y-3 px-5 pb-5">
        <p className="text-[12.5px] leading-relaxed text-content/65">
          {count} agents are working here. Stop them all, or tick the ones to stop and leave the rest
          running.
        </p>
        <ul className="space-y-1.5" data-stop-agents>
          {agents.map((agent) => (
            <li
              key={agent.id}
              data-agent={agent.id}
              className="flex items-start gap-2.5 rounded-md border border-content/10 px-3 py-2"
            >
              {agent.alone ? (
                <input
                  type="checkbox"
                  aria-label={`Stop ${agent.name}`}
                  checked={picked.has(agent.id)}
                  onChange={() => toggle(agent.id)}
                  className="mt-0.5 accent-accent"
                />
              ) : (
                <span aria-hidden className="mt-0.5 inline-block size-[13px] shrink-0" />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2">
                  <span className="min-w-0 truncate text-[12.5px] font-medium text-content">{agent.name}</span>
                  <span className="shrink-0 text-[11px] text-content/45">
                    {HARNESS_TITLE[agent.harness]}
                    {agent.startedAt ? ` · ${formatLiveElapsed(agent.startedAt, now)}` : ""}
                  </span>
                </div>
                <div className="truncate text-[11.5px] text-content/55" title={agent.doing}>
                  {agent.doing}
                </div>
                {agent.alone ? null : (
                  <div className="mt-0.5 text-[11.5px] text-content/45" data-not-alone>
                    {agent.kind === "lead"
                      ? "Stopping it stops every agent here: use Stop all."
                      : "It cannot be stopped on its own: it stops with its lead (Stop all)."}
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className={SECONDARY_BUTTON} onClick={onClose}>
            Cancel
          </button>
          {aloneAgents.length > 0 ? (
            <button
              type="button"
              className={PRIMARY_BUTTON}
              disabled={chosen.length === 0}
              onClick={() => onStopSome(chosen)}
            >
              {chosen.length ? `Stop selected (${chosen.length})` : "Stop selected"}
            </button>
          ) : null}
          <button type="button" className={DANGER_BUTTON} onClick={onStopAll}>
            Stop all
          </button>
        </div>
      </div>
    </Modal>
  );
}
