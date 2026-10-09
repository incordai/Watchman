import { useEffect, useState } from "react";
import { timeAgo } from "../../features/memory/model/toolRecords";
import {
  listSessionsByProject,
  readSession,
  type SessionSummary,
} from "../../features/sessions/data/sessionStore";
import {
  HARNESS_TITLE,
  sessionDisplayTitle,
  type Block,
  type Session,
} from "../../features/sessions/model/session";
import { AgentMarkdown } from "../../features/sessions/ui/AgentMarkdown";
import { projectName } from "../../shared/lib/paths";
import {
  errorText,
  PhoneHeader,
  PhoneMessage,
  PhoneProjectList,
} from "./PhoneParts";

/**
 * Sessions on the phone: project, then its sessions, then one conversation,
 * read-only. Reading uses the commands the bridge carries (`session_list_projects`,
 * `session_list_by_project`, `session_get`). Replying needs the agents out of
 * the desktop window first (roadmap step 6), so the phone has no composer.
 */
export function PhoneSessions() {
  const [project, setProject] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);

  if (project && sessionId) {
    return (
      <PhoneConversation
        sessionId={sessionId}
        onBack={() => setSessionId(null)}
      />
    );
  }
  if (project) {
    return (
      <PhoneSessionList
        cwd={project}
        onBack={() => setProject(null)}
        onOpen={setSessionId}
      />
    );
  }
  return (
    <>
      <PhoneHeader title="Sessions" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <PhoneProjectList onPick={(picked) => setProject(picked.cwd)} />
      </div>
    </>
  );
}

function PhoneSessionList({
  cwd,
  onBack,
  onOpen,
}: {
  cwd: string;
  onBack: () => void;
  onOpen: (sessionId: string) => void;
}) {
  const [sessions, setSessions] = useState<SessionSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    listSessionsByProject(cwd)
      .then((rows) => {
        if (current) setSessions(rows.filter((row) => !row.archived));
      })
      .catch((reason: unknown) => {
        if (current) setError(errorText(reason));
      });
    return () => {
      current = false;
    };
  }, [cwd]);

  return (
    <>
      <PhoneHeader title={projectName(cwd)} subtitle={cwd} onBack={onBack} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {error ? (
          <PhoneMessage tone="error">Couldn't load sessions: {error}</PhoneMessage>
        ) : !sessions ? (
          <PhoneMessage>Loading sessions…</PhoneMessage>
        ) : sessions.length === 0 ? (
          <PhoneMessage>No sessions in this project.</PhoneMessage>
        ) : (
          <ul className="divide-y divide-stroke">
            {sessions.map((session) => (
              <li key={session.id}>
                <button
                  type="button"
                  onClick={() => onOpen(session.id)}
                  className="flex w-full flex-col gap-0.5 px-4 py-3 text-left active:bg-content/10"
                >
                  <span className="truncate text-[15px] font-medium">
                    {sessionDisplayTitle(session.title, session.harness)}
                  </span>
                  <span className="truncate text-[12px] text-content/50">
                    {HARNESS_TITLE[session.harness]} · {timeAgo(session.updatedAt)}
                    {session.branch ? ` · ${session.branch}` : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

function PhoneConversation({
  sessionId,
  onBack,
}: {
  sessionId: string;
  onBack: () => void;
}) {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    readSession(sessionId)
      .then((found) => {
        if (current) setSession(found);
      })
      .catch((reason: unknown) => {
        if (current) setError(errorText(reason));
      });
    return () => {
      current = false;
    };
  }, [sessionId]);

  const title = session
    ? sessionDisplayTitle(session.title, session.harness)
    : "Session";
  return (
    <>
      <PhoneHeader
        title={title}
        subtitle={session ? HARNESS_TITLE[session.harness] : undefined}
        onBack={onBack}
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {error ? (
          <PhoneMessage tone="error">Couldn't open it: {error}</PhoneMessage>
        ) : session === undefined ? (
          <PhoneMessage>Loading…</PhoneMessage>
        ) : session === null ? (
          <PhoneMessage>This session no longer exists.</PhoneMessage>
        ) : (
          <>
            <ol className="flex flex-col gap-3">
              {session.blocks.map((block) => (
                <PhoneBlock key={block.id} block={block} cwd={session.cwd} />
              ))}
            </ol>
            <p className="mt-6 text-center text-[12px] leading-4 text-content/40">
              The phone reads sessions. To reply, use Watchman on your desktop.
            </p>
          </>
        )}
      </div>
    </>
  );
}

/** One turn of the conversation as a phone shows it. */
function PhoneBlock({ block, cwd }: { block: Block; cwd: string }) {
  if (block.role === "user") {
    return (
      <li className="ml-8 self-end whitespace-pre-wrap break-words rounded-2xl bg-content/10 px-3 py-2 text-[15px] leading-5">
        {block.text}
      </li>
    );
  }
  if (block.role === "assistant" && block.text.trim()) {
    return (
      <li className="min-w-0 text-[15px] leading-6">
        <AgentMarkdown text={block.text} cwd={cwd} />
      </li>
    );
  }
  if (block.role === "tool") {
    const label = block.tool?.title?.trim() || block.text.trim();
    if (!label) return null;
    return (
      <li className="truncate rounded-md border border-stroke px-2 py-1 font-mono text-[12px] text-content/55">
        {label}
      </li>
    );
  }
  if (block.role === "system" && block.text.trim()) {
    return (
      <li className="text-center text-[12px] text-content/45">{block.text}</li>
    );
  }
  // Reasoning, plans, approvals and the like are shown on the desktop.
  return null;
}
