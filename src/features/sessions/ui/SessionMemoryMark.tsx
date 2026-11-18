// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState } from "react";
import { Brain } from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import { packetSessionId, readSessionMemory, sessionPacketSection, type SessionPacket } from "../model/sessionPacket";

type Read = { loading: true } | { loading: false; packet: SessionPacket | null; problem?: string };

/**
 * A running session's mark in the sidebar (`Sidebar.tsx` SessionCard): it is
 * linked to Incord memory, and a click opens the session's memory record —
 * the very packet an agent taking the session over is handed
 * (`sessionPacket.ts`, GET /v1/memory/session/packet), read-only. Watchman has
 * no other view of one engine session's record (Memory opens on its overview,
 * the graph's conversation view only from a picked node), so it opens here.
 * `sessions` is the session's link (`Session.memoryLink.sessions`, oldest first).
 */
export function SessionMemoryMark({
  cwd,
  sessions,
  read = readSessionMemory,
}: {
  cwd: string;
  sessions: readonly string[];
  read?: typeof readSessionMemory;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<Read>({ loading: true });
  // Read afresh each time it opens: memory moves on while the session runs.
  const linked = sessions.join("\n");
  useEffect(() => {
    if (!open) return;
    let live = true;
    setState({ loading: true });
    const sessionId = packetSessionId({ memoryLink: { sessions: linked.split("\n") } });
    void read({ cwd, sessionId }).then((memory) => {
      if (live) setState({ loading: false, ...memory });
    });
    return () => {
      live = false;
    };
  }, [open, cwd, linked, read]);

  return (
    <>
      <button
        ref={anchor}
        type="button"
        data-memory-link
        data-no-drag
        data-tauri-drag-region="false"
        title={`Linked to Incord memory · engine session ${[...sessions].reverse().join(", ")}`}
        aria-label="Open this session's memory"
        aria-expanded={open}
        // The row selects and drags on its own; a click here only opens the record.
        onPointerDown={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((was) => !was);
        }}
        className="grid size-4 shrink-0 place-items-center rounded text-content/45 hover:bg-content/10 hover:text-content/80"
      >
        <Brain className="size-3" strokeWidth={1.75} />
      </button>
      {open ? (
        <Popover
          anchor={anchor}
          side="right"
          align="start"
          width={380}
          maxHeight={440}
          role="dialog"
          aria-label="This session's memory"
          data-session-memory
          onDismiss={() => setOpen(false)}
          className="overflow-y-auto p-3"
        >
          <div className="mb-2 flex items-center justify-between gap-3">
            <span className="text-[11px] font-semibold text-content/85">Session memory</span>
            <span className="min-w-0 truncate text-[10px] text-content/45">
              {state.loading ? "" : (state.packet?.sessionId ?? state.packet?.project ?? "")}
            </span>
          </div>
          {state.loading ? (
            <p className="text-[11px] text-content/55">Reading memory…</p>
          ) : (
            <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-content/80">
              {sessionPacketSection(state)}
            </pre>
          )}
        </Popover>
      ) : null}
    </>
  );
}
