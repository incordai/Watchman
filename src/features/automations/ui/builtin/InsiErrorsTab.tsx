// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState } from "react";
import {
  Check,
  CheckCircle,
  CircleAlert,
  Copy,
  EyeOff,
  ListBullet,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  X,
  Zap,
} from "../../../../shared/ui/icons";
import {
  ensureInsiErrorsServer,
  fetchProjectErrors,
  registerErrorProject,
  setErrorIssueStatus,
  type ErrorStatusFilter,
  type InsiErrorIssue,
  type ProjectErrorsReply,
} from "../../model/insiErrors";
import { ACTION_OUTLINE } from "./panelParts";

const STATUS_OPTIONS: { id: ErrorStatusFilter; label: string; icon: typeof CircleAlert }[] = [
  { id: "open", label: "Open", icon: CircleAlert },
  { id: "resolved", label: "Resolved", icon: CheckCircle },
  { id: "ignored", label: "Ignored", icon: EyeOff },
  { id: "all", label: "All", icon: ListBullet },
];

const when = (secs: number) => (secs ? new Date(secs * 1000).toLocaleString() : "just now");

/**
 * Live runtime errors collected by Insi's local Sentry-compatible server for
 * `folder`, with the project's DSN so any app (including Watchman itself via
 * `sentry-tauri`) can stream real-time mistakes here.
 */
export function InsiErrorsTab({ folder }: { folder: string }) {
  const [status, setStatus] = useState<ErrorStatusFilter>("open");
  const [reply, setReply] = useState<ProjectErrorsReply | null>(null);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    if (!folder) return;
    setLoading(true);
    try {
      const server = await ensureInsiErrorsServer().catch(() => null);
      if (server && !server.running && server.error) {
        setProblem(server.error);
        setLoading(false);
        return;
      }
      const next = await fetchProjectErrors(folder, status);
      setReply(next);
      setProblem(null);
    } catch (reason: unknown) {
      setProblem(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  }, [folder, status]);

  useEffect(() => {
    void load();
  }, [load]);

  const register = async () => {
    setLoading(true);
    try {
      await ensureInsiErrorsServer().catch(() => null);
      const next = await registerErrorProject(folder);
      setReply(next);
      setProblem(null);
      await load();
    } catch (reason: unknown) {
      setProblem(reason instanceof Error ? reason.message : String(reason));
      setLoading(false);
    }
  };

  const act = async (issue: InsiErrorIssue, action: "resolve" | "ignore" | "reopen") => {
    setBusyId(issue.id);
    try {
      await setErrorIssueStatus(issue.id, issue.projectId, action);
      await load();
    } catch (reason: unknown) {
      setProblem(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusyId(null);
    }
  };

  const copyDsn = () => {
    if (!reply?.dsn) return;
    void navigator.clipboard?.writeText(reply.dsn).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="space-y-4 px-5 py-3 text-[12px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-0.5 rounded-lg border border-content/10 bg-content/4 p-0.5">
          {STATUS_OPTIONS.map((opt) => {
            const OptIcon = opt.icon;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setStatus(opt.id)}
                className={`inline-flex h-6.5 items-center gap-1.5 rounded-md px-2.5 font-medium transition-colors ${
                  status === opt.id ? "bg-selection text-content shadow-xs" : "text-content/55 hover:bg-content/5 hover:text-content"
                }`}
              >
                <OptIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-2">
          {!reply?.dsn && !loading ? (
            <button type="button" className={ACTION_OUTLINE} onClick={() => void register()}>
              <Zap className="size-3.5" />
              Enable error DSN
            </button>
          ) : null}
          <button type="button" className={ACTION_OUTLINE} disabled={loading} onClick={() => void load()}>
            {loading ? <LoaderCircle className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
            Refresh
          </button>
        </div>
      </div>

      {reply?.dsn ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-content/10 bg-content/3 px-3 py-2">
          <div className="min-w-0 flex-1">
            <p className="text-[11px] text-content/50">Sentry / sentry-tauri DSN for this project</p>
            <code className="block truncate text-[11px] text-content/80">{reply.dsn}</code>
          </div>
          <button type="button" className={ACTION_OUTLINE} onClick={copyDsn}>
            {copied ? <Check className="size-3.5 text-emerald-400" /> : <Copy className="size-3.5" />}
            {copied ? "Copied" : "Copy DSN"}
          </button>
        </div>
      ) : null}

      {problem ? (
        <p className="py-3 text-content/55">Couldn't reach Insi's error server: {problem}</p>
      ) : loading && !reply ? (
        <p className="py-3 text-content/45">Loading runtime errors…</p>
      ) : !reply || reply.errors.length === 0 ? (
        <p className="py-3 text-content/45">
          {reply?.dsn
            ? `No ${status === "all" ? "" : `${status} `}runtime errors recorded yet.`
            : "Enable the error DSN above to send real-time app errors from this project into Watchman and Insi."}
        </p>
      ) : (
        <ul className="divide-y divide-content/7 rounded-md border border-content/10">
          {reply.errors.map((issue) => (
            <li key={issue.id} className="space-y-1.5 px-3 py-2.5">
              <div className="flex flex-wrap items-center gap-2">
                {issue.status === "resolved" ? (
                  <Check className="size-3.5 shrink-0 text-emerald-500" aria-label="resolved" />
                ) : (
                  <X className="size-3.5 shrink-0 text-red-500" aria-label={issue.status} />
                )}
                <span className="min-w-0 flex-1 truncate font-medium text-content/85">{issue.title}</span>
                <span className="rounded border border-content/10 px-1.5 py-0.5 text-[10px] text-content/55">
                  {issue.process}
                </span>
                <span className="rounded border border-content/10 px-1.5 py-0.5 text-[10px] text-content/55">
                  ×{issue.count}
                </span>
              </div>
              <p className="text-[11px] text-content/50">
                {issue.culprit ? `${issue.culprit} · ` : ""}
                last seen {when(issue.lastSeen)}
              </p>
              {issue.frames.length > 0 ? (
                <pre className="max-h-36 overflow-auto whitespace-pre-wrap rounded bg-content/5 p-2 text-[11px] text-content/60">
                  {issue.frames
                    .slice(-6)
                    .reverse()
                    .map(
                      (f) =>
                        `${f.function ?? "<anon>"} (${f.filename}${f.lineno ? `:${f.lineno}` : ""})`,
                    )
                    .join("\n")}
                </pre>
              ) : issue.message && issue.message !== issue.title ? (
                <pre className="max-h-28 overflow-auto whitespace-pre-wrap rounded bg-content/5 p-2 text-[11px] text-content/60">
                  {issue.message}
                </pre>
              ) : null}
              <div className="flex items-center gap-2 pt-0.5">
                {issue.status !== "resolved" ? (
                  <button
                    type="button"
                    className={ACTION_OUTLINE}
                    disabled={busyId === issue.id}
                    onClick={() => void act(issue, "resolve")}
                  >
                    <CheckCircle className="size-3.5" />
                    Resolve
                  </button>
                ) : (
                  <button
                    type="button"
                    className={ACTION_OUTLINE}
                    disabled={busyId === issue.id}
                    onClick={() => void act(issue, "reopen")}
                  >
                    <RotateCcw className="size-3.5" />
                    Reopen
                  </button>
                )}
                {issue.status !== "ignored" ? (
                  <button
                    type="button"
                    className={ACTION_OUTLINE}
                    disabled={busyId === issue.id}
                    onClick={() => void act(issue, "ignore")}
                  >
                    <EyeOff className="size-3.5" />
                    Ignore
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
