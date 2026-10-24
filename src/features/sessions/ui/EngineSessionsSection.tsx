import { useState } from "react";
import type { EngineSessionRecord, EngineSessionsState } from "../data/engineSessions";
import { readMemoryHandoff, type MemoryHandoff } from "../model/memoryHandoff";

/*
 * The project's sessions only Incord memory has (the owner, 2026-10-24: "ONE
 * system"): agent sessions the engine captured that Watchman did not open,
 * listed under Watchman's own in the sidebar (`app/shell/Sidebar.tsx`).
 * Read-only: opening one shows its engine record and, when it left the
 * project's newest handoff, that handoff. There is no transcript here, since
 * Watchman never had one, and none is made up.
 */

export function EngineSessionsSection({
  cwd,
  state,
  records,
}: {
  cwd: string;
  state: EngineSessionsState;
  /** The engine-only records (`engineSessions.ts` engineOnlySessions), newest first. */
  records: readonly EngineSessionRecord[];
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  if (state.status === "loading" && records.length === 0) return null;
  if (state.status === "ready" && records.length === 0) return null;
  return (
    <section aria-label="Sessions from memory" className="border-t border-stroke px-1.5 pb-2 pt-1.5">
      <h3 className="px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wide text-content/45">
        From memory
      </h3>
      {state.status === "unavailable" ? (
        <p role="status" className="px-2.5 py-1 text-[12px] text-content/50">
          Memory sessions unavailable — {state.reason}
        </p>
      ) : null}
      <ul className="flex flex-col gap-0.5">
        {records.map((entry) => (
          <li key={entry.id}>
            <EngineSessionRow
              cwd={cwd}
              entry={entry}
              open={openId === entry.id}
              onToggle={() => setOpenId((current) => (current === entry.id ? null : entry.id))}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

function EngineSessionRow({
  cwd,
  entry,
  open,
  onToggle,
}: {
  cwd: string;
  entry: EngineSessionRecord;
  open: boolean;
  onToggle: () => void;
}) {
  const [handoff, setHandoff] = useState<MemoryHandoff | null | "unread">(null);
  const toggle = () => {
    if (!open) {
      // The project keeps one newest handoff; it is this session's only when
      // this session wrote it (`session_id`).
      readMemoryHandoff(cwd)
        .then((found) => setHandoff(found && found.sessionId === entry.id ? found : null))
        .catch(() => setHandoff("unread"));
    }
    onToggle();
  };
  return (
    <div className="rounded-md hover:bg-content/5">
      <button
        type="button"
        aria-expanded={open}
        title={`Kept by Incord memory · ${entry.id} (read-only)`}
        onClick={toggle}
        className="flex w-full min-w-0 flex-col items-start gap-0.5 rounded-md px-2.5 py-1.5 text-left"
      >
        <span className="w-full truncate text-[13px] font-semibold leading-snug text-content/80">
          {entry.title || "Untitled session"}
        </span>
        <span className="w-full truncate text-[11px] text-content/45">
          {/* The engine's record names no agent, so the session is named by its id. */}
          Memory only · {entry.id.slice(0, 12)}
          {entry.touchedAt > 0 ? ` · ${new Date(entry.touchedAt).toLocaleString()}` : ""}
        </span>
      </button>
      {open ? (
        <div className="px-2.5 pb-2 text-[12px] leading-relaxed text-content/70">
          {entry.lines.length ? (
            <ul className="flex flex-col gap-0.5">
              {entry.lines.map((item, index) => (
                <li key={`${item.category}-${index}`} className="break-words">
                  <span className="text-content/45">[{item.category.toLowerCase() || "note"}]</span> {item.line}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-content/50">Memory holds no record lines for this session.</p>
          )}
          {handoff === "unread" ? (
            <p className="mt-1.5 text-content/50">Couldn’t read the project’s handoff from memory.</p>
          ) : handoff ? (
            <pre className="mt-1.5 max-h-60 overflow-auto whitespace-pre-wrap break-words rounded bg-content/5 p-2 font-sans text-[12px]">
              {handoff.text}
            </pre>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
