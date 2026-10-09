import { useState, useSyncExternalStore } from "react";
import {
  loadGridArcadeEnabled,
  subscribeGridArcadeEnabled,
} from "../../features/settings/model/settings";
import { TerminalGridBackground } from "../../features/terminal/ui/TerminalGridBackground";
import { TerminalView } from "../../features/terminal/ui/TerminalView";
import { projectName } from "../../shared/lib/paths";
import { PhoneHeader, PhoneProjectList } from "./PhoneParts";

type OpenTerminal = { id: string; cwd: string };

/**
 * A shell on the desktop, opened from the phone in one of its project
 * folders. `TerminalView` does the work through the bridge's terminal routes
 * (`pty_spawn`, `pty_write`, `pty_resize`, `pty_kill`, output as `pty-data`
 * events); closing it here ends that shell (its unmount kills it). While no
 * shell is open, the desktop's terminal arcade plays behind the project list,
 * as it does in an empty session (`features/sessions/ui/EmptySession.tsx`).
 */
export function PhoneTerminal({ active }: { active: boolean }) {
  const [terminal, setTerminal] = useState<OpenTerminal | null>(null);
  const arcade = useSyncExternalStore(
    subscribeGridArcadeEnabled,
    loadGridArcadeEnabled,
    () => true,
  );

  if (!terminal) {
    return (
      <div className="phone-scroll relative min-h-0 flex-1 overflow-y-auto">
        {arcade ? <TerminalGridBackground /> : null}
        <div className="relative z-10 pt-52">
          <p className="px-5 pb-2 text-[10px] tracking-[0.24em] text-content/55">
            OPEN A SHELL IN A PROJECT
          </p>
          <PhoneProjectList
            onPick={(project) =>
              setTerminal({
                id: `phone-terminal-${crypto.randomUUID()}`,
                cwd: project.cwd,
              })
            }
          />
        </div>
      </div>
    );
  }
  return (
    <>
      <PhoneHeader
        title={projectName(terminal.cwd)}
        subtitle={terminal.cwd}
        onBack={() => setTerminal(null)}
        action={
          <button
            type="button"
            onClick={() => setTerminal(null)}
            className="h-9 shrink-0 rounded-xl px-3 text-[14px] text-red-400 active:bg-content/10"
          >
            Close
          </button>
        }
      />
      <div className="relative min-h-0 flex-1">
        <div className="phone-above-dock absolute inset-x-2 top-0 overflow-hidden rounded-2xl">
          <TerminalView id={terminal.id} cwd={terminal.cwd} active={active} />
        </div>
      </div>
    </>
  );
}
