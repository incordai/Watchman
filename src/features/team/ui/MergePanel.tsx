// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronRight } from "../../../shared/ui/icons";
import { Badge } from "../../memory/ui/settingsList";
import { clearError, reportError } from "../../notifications/model/errorNotices";
import {
  approveMerge,
  errorText,
  fetchCodeVersions,
  fetchMergeCandidates,
  fetchMergeState,
  proposeMerge,
  setMergePolicy,
  shortNode,
  type CodeVersion,
  type MergeCandidate,
  type MergeState,
} from "../model/teamEngine";
import { Block, Card, PRIMARY_BUTTON, SECONDARY_BUTTON } from "./parts";

/** A file's versions grouped by function, keeping only the functions that have competing versions. */
export function contestedSymbols(versions: CodeVersion[]): [string, CodeVersion[]][] {
  const by: Record<string, CodeVersion[]> = {};
  for (const v of versions) (by[v.symbol] ||= []).push(v);
  return Object.entries(by)
    .filter(([, vs]) => vs.length > 1)
    .sort((a, b) => a[0].localeCompare(b[0]));
}

/**
 * Code versions and merges: where teammates changed the same function
 * differently, pick the version to keep. The owner merges alone, or every
 * writing member must approve, as the team's policy says.
 */
export function MergePanel({ teamId, memberId }: { teamId: string; memberId: string }) {
  const [candidates, setCandidates] = useState<MergeCandidate[] | null>(null);
  const [state, setState] = useState<MergeState | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [versions, setVersions] = useState<Record<string, CodeVersion[]>>({});
  const [versionFailed, setVersionFailed] = useState<Record<string, boolean>>({});
  const [pick, setPick] = useState<Record<string, Record<string, string>>>({});
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setLoadFailed(false);
    fetchMergeCandidates(teamId).then(
      (next) => {
        setCandidates(next);
        clearError(`team:merge:${teamId}`);
      },
      (reason: unknown) => {
        setCandidates(null);
        setLoadFailed(true);
        reportError(`team:merge:${teamId}`, "Couldn't read the team's code versions", {
          say: "The team's code versions could not be loaded. Try again in a moment.",
          details: errorText(reason),
        });
      },
    );
    fetchMergeState(teamId).then(setState, () => setState(null));
  }, [teamId]);
  useEffect(load, [load]);

  const iAmOwner = !!state && !!memberId && state.ownerId === memberId;
  const policy = state?.policy ?? "owner";

  const openVersions = (convId: string) => {
    const next = openFile === convId ? null : convId;
    setOpenFile(next);
    if (next && !versions[next]) {
      fetchCodeVersions(teamId, next).then(
        (vs) => {
          setVersions((m) => ({ ...m, [next]: vs }));
          clearError(`team:versions:${next}`);
        },
        (reason: unknown) => {
          setVersionFailed((m) => ({ ...m, [next]: true }));
          reportError(`team:versions:${next}`, "Couldn't read the file's versions", {
            say: "This file's versions could not be loaded. Try again in a moment.",
            details: errorText(reason),
          });
        },
      );
    }
  };

  const run = async (label: string, failKey: string, failTitle: string, action: () => Promise<string>) => {
    setBusy(true);
    setMsg(label);
    try {
      setMsg(await action());
      clearError(failKey);
      load();
    } catch (reason) {
      setMsg("");
      reportError(failKey, failTitle, {
        say: "That did not go through, so nothing was merged. Try again in a moment.",
        details: errorText(reason),
      });
    } finally {
      setBusy(false);
    }
  };

  const propose = (c: MergeCandidate) => {
    const slots = contestedSymbols(versions[c.convId] ?? []);
    const chosen = pick[c.convId] ?? {};
    const keep = slots.map(([symbol]) => chosen[symbol]).filter(Boolean);
    if (keep.length < slots.length) {
      setMsg("Pick a winner for every conflicting function first.");
      return;
    }
    void run("Proposing merge…", "team:merge-propose", "Couldn't merge the versions", async () => {
      const retired = await proposeMerge(teamId, c.file, keep);
      return retired > 0
        ? `✓ Merged — ${retired} other version(s) archived (kept as compressed history).`
        : "✓ Proposed. Waiting for the other members to approve before it takes effect.";
    });
  };

  const changePolicy = (next: "owner" | "all") =>
    void run("Changing the merge policy…", "team:merge-policy", "Couldn't change the merge policy", async () => {
      await setMergePolicy(teamId, next);
      return next === "all"
        ? "✓ Every writing member must now approve a merge (applies within a moment)."
        : "✓ You (the owner) can merge alone now.";
    });

  const pending = state?.proposals.filter((p) => !p.effective) ?? [];

  return (
    <Card
      title="Code versions & merge"
      description={
        iAmOwner
          ? "Who may merge competing versions of a function."
          : policy === "all"
            ? "Every member must approve a merge."
            : "The team owner merges."
      }
      action={
        iAmOwner ? (
          <div className="flex overflow-hidden rounded-md border border-content/15">
            {(["owner", "all"] as const).map((value) => (
              <button
                key={value}
                type="button"
                disabled={busy}
                onClick={() => policy !== value && changePolicy(value)}
                className={`h-7 px-3 text-[12px] ${
                  policy === value ? "bg-content/15 text-content" : "text-content/60 hover:bg-content/8 hover:text-content"
                }`}
              >
                {value === "owner" ? "Just me" : "All members"}
              </button>
            ))}
          </div>
        ) : undefined
      }
    >
      {loadFailed ? (
        <Block>
          <span className="text-[12px] text-content/45">Not available</span>
        </Block>
      ) : candidates && !candidates.length ? (
        <Block>
          <span className="text-[12px] text-content/45">
            No files have competing versions right now. When teammates change the same function differently, it
            appears here.
          </span>
        </Block>
      ) : (
        candidates?.map((c) => {
          const open = openFile === c.convId;
          const slots = contestedSymbols(versions[c.convId] ?? []);
          return (
            <div key={c.convId} className="border-b border-content/5 last:border-b-0">
              <button
                type="button"
                onClick={() => openVersions(c.convId)}
                className="flex w-full items-center gap-2 px-4 py-2.5 text-left hover:bg-content/3"
              >
                {open ? (
                  <ChevronDown className="size-3.5 text-content/45" />
                ) : (
                  <ChevronRight className="size-3.5 text-content/45" />
                )}
                <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-content/85">{c.file}</span>
                <Badge tone="warn">{`${c.versions} conflict${c.versions === 1 ? "" : "s"}`}</Badge>
              </button>
              {open ? (
                <div className="space-y-3 px-4 pb-3.5">
                  {!versions[c.convId] ? (
                    <div className="text-[12px] text-content/45">
                      {versionFailed[c.convId] ? "Not available" : "Reading versions…"}
                    </div>
                  ) : null}
                  {slots.map(([symbol, vs]) => (
                    <fieldset key={symbol} className="space-y-1.5">
                      <legend className="font-mono text-[11.5px] text-content/65">{symbol}</legend>
                      {vs.map((v) => (
                        <label
                          key={v.chunk}
                          className="flex cursor-pointer items-start gap-2 rounded-md border border-content/10 px-2.5 py-2 hover:bg-content/3"
                        >
                          <input
                            type="radio"
                            className="mt-0.5 accent-[var(--color-accent)]"
                            name={`${c.convId}:${symbol}`}
                            checked={pick[c.convId]?.[symbol] === v.chunk}
                            onChange={() =>
                              setPick((m) => ({ ...m, [c.convId]: { ...(m[c.convId] ?? {}), [symbol]: v.chunk } }))
                            }
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-[11.5px] text-content/60">
                              {v.mine ? "You" : shortNode(v.authorId, 12)}
                              {v.at ? ` · ${new Date(v.at * 1000).toLocaleString()}` : ""}
                            </div>
                            <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-content/80">
                              {v.preview}
                            </pre>
                          </div>
                        </label>
                      ))}
                    </fieldset>
                  ))}
                  {slots.length ? (
                    <button type="button" className={PRIMARY_BUTTON} disabled={busy} onClick={() => propose(c)}>
                      {policy === "all" && !iAmOwner ? "Propose these versions" : "Merge — keep the chosen versions"}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          );
        })
      )}

      {pending.length ? (
        <Block>
          <div className="mb-2 text-[11px] font-medium uppercase tracking-[0.06em] text-content/45">
            Awaiting approval
          </div>
          <div className="space-y-2">
            {pending.map((p) => {
              const waiting = (state?.writers ?? []).filter((w) => !p.approvedBy.includes(w));
              const mine = !!memberId && p.approvedBy.includes(memberId);
              return (
                <div key={p.id} className="flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-[12px] text-content/85">{p.file}</div>
                    <div className="text-[11.5px] text-content/45">
                      {p.approvedBy.length}/{state?.writers.length ?? 0} approved
                      {waiting.length ? ` · waiting on ${waiting.map((w) => shortNode(w, 8)).join(", ")}` : ""}
                    </div>
                  </div>
                  {!mine ? (
                    <button
                      type="button"
                      className={SECONDARY_BUTTON}
                      disabled={busy}
                      onClick={() =>
                        void run("Approving…", "team:merge-approve", "Couldn't approve the merge", async () => {
                          const retired = await approveMerge(teamId, p.id);
                          return retired > 0
                            ? `✓ Approved — merge applied (${retired} archived).`
                            : "✓ Approved. Still waiting on other members.";
                        })
                      }
                    >
                      Approve merge
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </Block>
      ) : null}

      {msg ? (
        <Block>
          <span className="text-[12px] text-content/65">{msg}</span>
        </Block>
      ) : null}
    </Card>
  );
}
