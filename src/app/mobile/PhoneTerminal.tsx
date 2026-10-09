import { useState } from "react";
import { TerminalView } from "../../features/terminal/ui/TerminalView";
import { projectName } from "../../shared/lib/paths";
import { PhoneHeader, PhoneProjectList } from "./PhoneParts";

type OpenTerminal = { id: string; cwd: string };

/**
 * A shell on the desktop, opened from the phone in one of its project
 * folders. `TerminalView` does the work through the bridge's terminal routes
 * (`pty_spawn`, `pty_write`, `pty_resize`, `pty_kill`, output as `pty-data`
 * events); closing it here ends that shell (its unmount kills it).
 */
export function PhoneTerminal({ active }: { active: boolean }) {
  const [terminal, setTerminal] = useState<OpenTerminal | null>(null);

  if (!terminal) {
    return (
      <>
        <PhoneHeader title="Terminal" subtitle="Open a shell in a project" />
        <div className="min-h-0 flex-1 overflow-y-auto">
          <PhoneProjectList
            onPick={(project) =>
              setTerminal({
                id: `phone-terminal-${crypto.randomUUID()}`,
                cwd: project.cwd,
              })
            }
          />
        </div>
      </>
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
            className="h-9 shrink-0 rounded-lg px-3 text-[14px] text-red-400 active:bg-content/10"
          >
            Close
          </button>
        }
      />
      <div className="relative min-h-0 flex-1">
        <div className="absolute inset-0">
          <TerminalView id={terminal.id} cwd={terminal.cwd} active={active} />
        </div>
      </div>
    </>
  );
}
