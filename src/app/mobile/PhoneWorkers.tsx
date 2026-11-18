// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState } from "react";
import type { LiveAgent } from "../../features/sessions/model/liveAgents";
import { ACTIVE_MS, folderName, type TerminalSession } from "../../features/sessions/model/terminalAgents";
import { HarnessIcon } from "../../features/sessions/ui/HarnessIcon";

/**
 * The phone's Workers: every coding agent at work, behind its own button in
 * the footer (`PhoneFooter.tsx`), sliding up as a panel (owner, 2026-10-28:
 * "a separate menu in the nav bar, like workers, that opens a slider with all
 * the work"). Watchman's sessions first — tapping one opens it in the main
 * view, as the desktop does — then the agents running in a terminal on the
 * desktop, each opening its live feed in place (read-only: they run in the
 * desktop's terminal, `terminalAgents.ts`).
 *
 * They were the Agent ▾ menu's list (`PhoneRailMenus.tsx`), which now lists
 * the agents themselves, as the desktop rail's Agents section does.
 */

/** How many are working now: unfinished sessions and terminals active lately. */
export function workingCount(agents: LiveAgent[], terminals: TerminalSession[], now: number): number {
  return agents.filter((agent) => !agent.done).length + terminals.filter((t) => now - t.lastMs < ACTIVE_MS).length;
}

/**
 * The list itself. The footer holds the live terminal feed
 * (`terminalAgents.ts` useTerminalAgents), because its button counts the
 * workers while the panel is closed.
 */
export function PhoneWorkers({
  agents,
  terminals,
  now = Date.now(),
  activeSessionId,
  onSelectAgent,
}: {
  agents: LiveAgent[];
  terminals: TerminalSession[];
  /** The time activity is judged against; the clock unless a test pins it. */
  now?: number;
  activeSessionId?: string | null;
  onSelectAgent: (sessionId: string) => void;
}) {
  if (agents.length === 0 && terminals.length === 0) {
    return <p className="px-3 py-2.5 text-[13px] text-content/60">No agents at work right now.</p>;
  }
  return (
    <div className="flex flex-col">
      {agents.length ? (
        <ul role="menu" aria-label="In Watchman" className="flex flex-col gap-px">
          {agents.map((agent) => (
            <li key={agent.id} role="none">
              <button
                type="button"
                role="menuitem"
                onClick={() => onSelectAgent(agent.id)}
                className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left ${
                  agent.id === activeSessionId ? "bg-content/10" : "active:bg-content/8"
                }`}
              >
                <HarnessIcon harness={agent.harness} className="size-4 shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] text-content">{agent.title}</span>
                  <span className="block truncate text-[12px] text-content/50">{agent.done ? "Finished" : agent.activity}</span>
                </span>
                {agent.needsApproval ? <span aria-label="Waiting for you" className="size-2 shrink-0 rounded-full bg-amber-400" /> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <TerminalList terminals={terminals} now={now} divided={agents.length > 0} />
    </div>
  );
}

const KIND_LABEL = { prompt: "You", tool: "Tool", reply: "Agent" } as const;

/**
 * The agents running in a terminal: each one's folder and latest step, opened
 * in place to its live feed.
 */
function TerminalList({ terminals, now, divided }: { terminals: TerminalSession[]; now: number; divided: boolean }) {
  const [opened, setOpened] = useState<string | null>(null);
  if (terminals.length === 0) return null;
  return (
    <section aria-label="In a terminal" className={divided ? "mt-1 border-t border-stroke pt-1" : undefined}>
      <p className="px-2.5 pb-1 pt-1.5 text-[11px] uppercase tracking-wide text-content/45">In a terminal</p>
      <ul className="flex flex-col gap-px">
        {terminals.map((t) => {
          const last = t.items[t.items.length - 1];
          const active = now - t.lastMs < ACTIVE_MS;
          const isOpen = opened === t.session;
          return (
            <li key={t.session}>
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => setOpened(isOpen ? null : t.session)}
                className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left ${isOpen ? "bg-content/10" : "active:bg-content/8"}`}
              >
                <span
                  aria-label={active ? "Working" : "Idle"}
                  className={`size-2 shrink-0 rounded-full ${active ? "bg-emerald-400" : "bg-content/25"}`}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] text-content">{folderName(t.cwd) || t.session.slice(0, 8)}</span>
                  <span className="block truncate text-[12px] text-content/50">{last ? last.text : ""}</span>
                </span>
              </button>
              {isOpen ? (
                <ol aria-label="Live feed" className="flex flex-col gap-1.5 px-3 pb-2 pt-1">
                  {t.items.map((item, i) => (
                    <li key={`${item.atMs}-${i}`} className="text-[12px] leading-snug">
                      <span className="mr-1.5 text-content/45">{KIND_LABEL[item.kind]}</span>
                      <span
                        className={
                          item.kind === "tool" ? "font-mono text-[11px] text-content/70" : "whitespace-pre-wrap break-words text-content"
                        }
                      >
                        {item.text}
                      </span>
                    </li>
                  ))}
                </ol>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
