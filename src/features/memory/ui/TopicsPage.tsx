// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ChevronRight, LoaderCircle, Search } from "../../../shared/ui/icons";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { MEMORY_ENGINE_ORIGIN } from "../model/memoryEngine";
import {
  STORE_NAMES,
  fetchRegistryProjects,
  fetchTopicMerges,
  fetchTopicView,
  fetchTopics,
  renameTopic,
  undoTopicMerge,
  type RegistryProject,
  type TopicKind,
  type TopicMerge,
  type TopicRow,
  type TopicView,
} from "../model/topics";
import { HeaderPanel, MenuPanel, MenuSearchList } from "./menuSlot";

// Remembered for the run, like the other Memory pages' choices.
let rememberedProject = "";

const KINDS: { value: TopicKind; label: string }[] = [
  { value: "subject", label: "Subjects" },
  { value: "session", label: "Sessions" },
  { value: "all", label: "All" },
];

const ERROR = {
  projects: "memory:topics-projects",
  list: "memory:topics-list",
  topic: "memory:topics-topic",
  change: "memory:topics-change",
} as const;

const button = "h-7 shrink-0 rounded-md px-2.5 text-[12px] font-medium disabled:opacity-40";
const quiet = `${button} bg-content/8 text-content/75 hover:bg-content/15 hover:text-content`;

/**
 * Topics: what a project's memory is about (model/topics.ts). Subjects by
 * default, sessions' own topics only when asked; dormant ones shown unless
 * hidden. A text ranks every topic by how much it is about it. The merges the
 * engine made by itself are listed at the top, newest first, each with Undo,
 * and a topic opens to its items by store and can be renamed in place. The
 * project is chosen in the Memory menu, under this page (MemoryView.tsx).
 */
export function TopicsPage() {
  const [projects, setProjects] = useState<RegistryProject[] | null>(null);
  const [projectsFailed, setProjectsFailed] = useState(false);
  const [project, setProject] = useState(rememberedProject);
  const [kind, setKind] = useState<TopicKind>("subject");
  const [dormant, setDormant] = useState(true);
  const [query, setQuery] = useState("");
  const [find, setFind] = useState("");
  // null while read, so "no topics" is never said before it is known.
  const [topics, setTopics] = useState<TopicRow[] | null>(null);
  const [merges, setMerges] = useState<TopicMerge[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const openRef = useRef<string | null>(null);
  const [view, setView] = useState<TopicView | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();

  useEffect(() => {
    fetchRegistryProjects()
      .then((rows) => {
        setProjects(rows);
        setProjectsFailed(false);
        clearError(ERROR.projects);
        setProject((current) => (current && rows.some((p) => p.id === current) ? current : (rows[0]?.id ?? "")));
      })
      .catch((reason: unknown) => {
        setProjectsFailed(true);
        reportError(
          ERROR.projects,
          "Couldn't read the projects",
          {
            say: "The projects could not be loaded. Check that Incord is running, then try again.",
            details: `Watchman reads memory from Incord at ${MEMORY_ENGINE_ORIGIN} — is Incord running? (${reasonText(reason)})`,
          },
        );
      });
  }, []);

  const load = useCallback(async () => {
    if (!project) return;
    const [listed, merged] = await Promise.allSettled([fetchTopics(project, { kind, find, dormant }), fetchTopicMerges(project)]);
    if (listed.status === "fulfilled") {
      setTopics(listed.value);
      clearError(ERROR.list);
    } else {
      setTopics([]);
      reportError(ERROR.list, "Couldn't read the topics", {
        say: "The topics could not be loaded. Try again in a moment.",
        details: reasonText(listed.reason),
      });
    }
    // The merge log is extra: without it the list still stands.
    setMerges(merged.status === "fulfilled" ? merged.value : []);
  }, [project, kind, find, dormant]);

  useEffect(() => {
    if (!project) return;
    rememberedProject = project;
    setTopics(null);
    openRef.current = null;
    setOpen(null);
    setView(null);
    setEditing(null);
    void load();
  }, [load, project]);

  const expand = (id: string) => {
    if (open === id) {
      openRef.current = null;
      setOpen(null);
      setView(null);
      return;
    }
    openRef.current = id;
    setOpen(id);
    setView(null);
    fetchTopicView(project, id)
      .then((next) => {
        clearError(ERROR.topic);
        // Only the topic still open takes the answer.
        if (openRef.current === id) setView(next);
      })
      .catch((reason: unknown) =>
        reportError(ERROR.topic, "Couldn't read the topic", {
          say: "This topic could not be opened. Try again in a moment.",
          details: reasonText(reason),
        }),
      );
  };

  /** A change the owner made: applied by the engine, then the list read again as it now stands. */
  const change = async (what: string, run: () => Promise<void>) => {
    setBusy(true);
    try {
      await run();
      clearError(ERROR.change);
      await load();
      return true;
    } catch (reason) {
      reportError(ERROR.change, what, {
        say: "Your change was not made. Try again in a moment.",
        details: reasonText(reason),
      });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const rename = async (event: FormEvent, id: string) => {
    event.preventDefault();
    const label = draft.trim();
    if (!label) return;
    if (await change("Couldn't rename the topic", () => renameTopic(project, id, label))) setEditing(null);
  };

  const undo = (m: TopicMerge) => void change("Couldn't undo the merge", () => undoTopicMerge(project, m.from));

  const options = useMemo(
    () => (projects ?? []).map((p) => ({ value: p.id, label: p.name, keywords: p.id })),
    [projects],
  );
  const counts = useMemo(() => {
    const rows = topics ?? [];
    return { dormant: rows.filter((t) => t.dormant).length, unnamed: rows.filter((t) => !t.session && !t.summary).length };
  }, [topics]);
  const standing = merges.filter((m) => !m.undone).length;
  const chosen = projects?.find((p) => p.id === project);

  return (
    <div ref={lockOverscroll} className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-none">
      <MenuPanel>
        <MenuSearchList
          label="Project"
          placeholder="Search projects…"
          value={project}
          options={options}
          onChange={setProject}
          status={projectsFailed ? "Not available" : projects ? "No projects yet" : "Loading projects…"}
        />
      </MenuPanel>
      <HeaderPanel>
        <span className="min-w-0 truncate text-content/75">{chosen?.name ?? project}</span>
        {topics ? (
          <>
            <span className="shrink-0 text-content/30">·</span>
            <span className="shrink-0">
              {topics.length} topic{topics.length === 1 ? "" : "s"}
            </span>
          </>
        ) : null}
      </HeaderPanel>

      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-6 py-5 pb-10">
        <p className="text-[12.5px] leading-relaxed text-content/55">
          What this project's memory is about. Every lesson, fact, handoff, run record, piece of code,
          session-record line and finding joins the topics it is about.
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              setFind(query.trim());
            }}
            className="flex min-w-[240px] flex-1 items-center gap-1.5"
          >
            <label className="relative flex h-7 flex-1 items-center">
              <Search className="pointer-events-none absolute left-2 size-3 text-content/40" />
              <span className="sr-only">Find the topics a text is about</span>
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Find the topics a text is about…"
                spellCheck={false}
                className="h-7 w-full rounded-md border border-content/10 bg-transparent pr-2 pl-6.5 text-[12px] text-content outline-none placeholder:text-content/35 focus:border-content/25"
              />
            </label>
            <button type="submit" className={quiet} disabled={!query.trim()}>
              Find
            </button>
            {find ? (
              <button
                type="button"
                className={quiet}
                onClick={() => {
                  setQuery("");
                  setFind("");
                }}
              >
                Clear
              </button>
            ) : null}
          </form>
          {/* Ranked by a text, every kind is scored together. */}
          {find ? null : (
            <div role="radiogroup" aria-label="Kind" className="flex h-7 items-center rounded-md bg-content/5 p-0.5">
              {KINDS.map((k) => (
                <button
                  key={k.value}
                  type="button"
                  role="radio"
                  aria-checked={kind === k.value}
                  onClick={() => setKind(k.value)}
                  className={`h-6 rounded px-2 text-[12px] ${
                    kind === k.value ? "bg-background-base text-content shadow-sm" : "text-content/55 hover:text-content"
                  }`}
                >
                  {k.label}
                </button>
              ))}
            </div>
          )}
          <label className="flex h-7 items-center gap-1.5 text-[12px] text-content/65">
            <input type="checkbox" checked={dormant} onChange={(event) => setDormant(event.target.checked)} />
            Show dormant
          </label>
        </div>

        {merges.length > 0 ? (
          <section aria-label="Merged automatically" className="flex flex-col gap-1">
            <h3 className="text-[11px] font-semibold tracking-wider text-content/45 uppercase">
              Merged automatically — {standing}
            </h3>
            {merges.map((m) => (
              <div
                key={`${m.from}>${m.into}@${m.atMs}`}
                className={`flex flex-wrap items-center gap-2 border-b border-stroke py-2 text-[12.5px] ${
                  m.undone ? "text-content/45" : "text-content/85"
                }`}
              >
                <span className="min-w-0 flex-1">
                  <b className="font-semibold">{m.fromLabel}</b> into <b className="font-semibold">{m.intoLabel}</b>
                  <span className="text-content/50">
                    {" "}
                    — {m.reason === "stray" ? "a small topic that belongs in a bigger one" : "the same subject twice"},{" "}
                    {Math.round(m.score * 100)}% alike
                  </span>
                </span>
                {m.undone ? (
                  <span className="shrink-0 text-[11.5px] text-content/45">Undone</span>
                ) : (
                  <button type="button" disabled={busy} onClick={() => undo(m)} className={quiet}>
                    Undo
                  </button>
                )}
              </div>
            ))}
          </section>
        ) : null}

        {!project ? null : topics === null ? (
          <p className="flex items-center justify-center gap-2 py-6 text-[12px] text-content/45">
            <LoaderCircle className="size-3.5 animate-spin" />
            Reading topics…
          </p>
        ) : topics.length === 0 ? (
          <p className="py-6 text-center text-[12px] text-content/45">
            {find ? "No topic is about that text." : "No topics in this project yet."}
          </p>
        ) : (
          <section aria-label="Topics" className="flex flex-col">
            <p className="pb-1 text-[11.5px] text-content/45">
              {topics.length} shown{counts.dormant > 0 ? ` · ${counts.dormant} dormant` : ""}
              {counts.unnamed > 0 ? ` · ${counts.unnamed} not summed up yet` : ""}
            </p>
            <ul className="flex flex-col">
              {topics.map((t) => (
                <li key={t.id} className={`border-b border-stroke py-2 ${t.dormant ? "opacity-60" : ""}`}>
                  <div className="flex items-start gap-2">
                    {editing === t.id ? (
                      <form onSubmit={(event) => void rename(event, t.id)} className="flex flex-1 items-center gap-1.5">
                        <input
                          aria-label="New name"
                          value={draft}
                          onChange={(event) => setDraft(event.target.value)}
                          autoFocus
                          className="h-7 min-w-0 flex-1 rounded-md border border-content/15 bg-transparent px-2 text-[12.5px] text-content outline-none focus:border-content/30"
                        />
                        <button type="submit" disabled={busy || !draft.trim()} className={`${button} primary-action`}>
                          Save
                        </button>
                        <button type="button" onClick={() => setEditing(null)} className={quiet}>
                          Cancel
                        </button>
                      </form>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => expand(t.id)}
                          aria-expanded={open === t.id}
                          className="flex min-w-0 flex-1 items-start gap-1.5 text-left"
                        >
                          <ChevronRight
                            className={`mt-0.5 size-3.5 shrink-0 text-content/40 transition-transform ${open === t.id ? "rotate-90" : ""}`}
                          />
                          <span className="min-w-0 flex-1">
                            <span className="text-[13px] font-semibold text-content">{t.label}</span>
                            <span className="text-[11.5px] text-content/45">
                              {" "}
                              · {t.items} item{t.items === 1 ? "" : "s"}
                              {t.session ? " · session" : ""}
                              {t.dormant ? " · dormant" : ""}
                              {t.score !== null ? ` · match ${t.score.toFixed(1)}` : ""}
                            </span>
                            {t.summary ? (
                              <span className="mt-0.5 block text-[12px] leading-relaxed text-content/55">{t.summary}</span>
                            ) : null}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditing(t.id);
                            setDraft(t.label);
                          }}
                          className="h-6 shrink-0 rounded-md px-2 text-[11.5px] text-content/50 hover:bg-content/10 hover:text-content"
                        >
                          Rename
                        </button>
                      </>
                    )}
                  </div>
                  {open === t.id ? (
                    <div className="mt-2 flex flex-col gap-2 pl-5">
                      {view === null ? (
                        <p className="text-[12px] text-content/45">Reading…</p>
                      ) : view.stores.length === 0 ? (
                        <p className="text-[12px] text-content/45">Nothing linked to it now.</p>
                      ) : (
                        view.stores.map((s) => (
                          <div key={s.store}>
                            <p className="text-[11.5px] font-semibold text-content/70">
                              {STORE_NAMES[s.store] ?? s.store} — {s.total}
                            </p>
                            <ul className="mt-0.5 list-disc pl-4 text-[12px] text-content/65">
                              {s.items.map((item) => (
                                <li key={item.id} className={item.stale ? "text-content/35" : undefined}>
                                  {item.line || item.id}
                                  {item.stale ? " (gone)" : ""}
                                </li>
                              ))}
                            </ul>
                          </div>
                        ))
                      )}
                      <p className="font-mono text-[10.5px] text-content/35">{t.id}</p>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
