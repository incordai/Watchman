// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { formatMemory, useSessionMemory } from "../model/agentMemory";

/*
 * The memory a session's agent uses now, beside it in the session list
 * (`app/shell/SidebarSessionCard.tsx`): its whole process tree, as
 * `model/agentMemory.ts` last read it. Nothing while the session is not
 * sampled (not on screen, Settings › Agents closed) or its agent is not running.
 */
export function AgentMemoryFigure({ sessionId }: { sessionId: string }) {
  const memory = useSessionMemory(sessionId);
  if (!memory || memory.bytes <= 0) return null;
  const label = formatMemory(memory.bytes);
  const processes = `${memory.processes} ${memory.processes === 1 ? "process" : "processes"}`;
  return (
    <span
      data-agent-memory={sessionId}
      title={`This agent uses ${label} of memory now (${processes}: the agent, its helpers and its tool servers)`}
      className="shrink-0 tabular-nums text-[11px] text-content/45"
    >
      {label}
    </span>
  );
}
