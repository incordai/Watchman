import { useCallback, useEffect, useState, type ReactNode } from "react";
import { timeAgo } from "../../features/memory/model/toolRecords";
import { ChevronLeft, Folder } from "../../shared/ui/icons";
import { projectName } from "../../shared/lib/paths";
import { listPhoneProjects, type PhoneProject } from "./phoneData";

/** A phone screen's title bar, with a back button when there is one to go to. */
export function PhoneHeader({
  title,
  subtitle,
  onBack,
  action,
}: {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  action?: ReactNode;
}) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 px-3">
      {onBack ? (
        <button
          type="button"
          aria-label="Back"
          onClick={onBack}
          className="phone-glass-lite flex size-10 shrink-0 items-center justify-center rounded-xl text-content/80 active:scale-95"
        >
          <ChevronLeft className="size-5" />
        </button>
      ) : (
        <span className="w-1 shrink-0" />
      )}
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-[16px] font-semibold leading-5">{title}</h1>
        {subtitle ? (
          <p className="truncate text-[12px] leading-4 text-content/50">
            {subtitle}
          </p>
        ) : null}
      </div>
      {action}
    </header>
  );
}

/** A centred line for an empty list, a failure, or loading. */
export function PhoneMessage({
  children,
  tone = "quiet",
}: {
  children: ReactNode;
  tone?: "quiet" | "error";
}) {
  return (
    <p
      role={tone === "error" ? "alert" : undefined}
      className={`px-6 py-10 text-center text-[14px] leading-5 ${
        tone === "error" ? "text-red-400" : "text-content/50"
      }`}
    >
      {children}
    </p>
  );
}

/** What went wrong, as the bridge or the server said it. */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The project folders the desktop has sessions in, most recent first. */
export function PhoneProjectList({
  onPick,
}: {
  onPick: (project: PhoneProject) => void;
}) {
  const [projects, setProjects] = useState<PhoneProject[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    listPhoneProjects()
      .then(setProjects)
      .catch((reason: unknown) => setError(errorText(reason)));
  }, []);

  useEffect(load, [load]);

  if (error) {
    return (
      <div className="flex flex-col items-center">
        <PhoneMessage tone="error">Couldn't load projects: {error}</PhoneMessage>
        <button
          type="button"
          onClick={load}
          className="h-10 rounded-lg px-4 text-[14px] text-accent active:bg-content/10"
        >
          Try again
        </button>
      </div>
    );
  }
  if (!projects) return <PhoneMessage>Loading projects…</PhoneMessage>;
  if (projects.length === 0) {
    return (
      <PhoneMessage>
        No projects yet. Start a session in Watchman on your desktop and it
        shows up here.
      </PhoneMessage>
    );
  }
  return (
    <ul className="flex flex-col gap-2 px-3 pt-1">
      {projects.map((project) => (
        <li key={project.cwd}>
          <button
            type="button"
            onClick={() => onPick(project)}
            className="phone-glass-lite flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left active:scale-[0.99]"
          >
            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent/15 text-accent">
              <Folder className="size-[18px]" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] font-medium">
                {projectName(project.cwd)}
              </span>
              <span className="block truncate text-[12px] text-content/50">
                {project.cwd}
              </span>
            </span>
            <span className="shrink-0 text-right text-[12px] text-content/45">
              {project.sessions} {project.sessions === 1 ? "session" : "sessions"}
              <br />
              {timeAgo(project.updatedAt)}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
