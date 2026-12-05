// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useRef, useState } from "react";
import { ChevronUp, File as FileIcon, FilePlus, Pencil, Plus, X } from "../../../../shared/ui/icons";
import { formatRelativeTime } from "../../../inbox/model/githubTasks";
import {
  nextRoadmapId,
  PRD_MAX_CHARS,
  ROADMAP_STATUSES,
  type RoadmapItem,
} from "../../../memory/model/proxy";
import { ACTION_OUTLINE, Pill, SectionTitle } from "./panelParts";
import { clearError, reasonText, reportError } from "../../../notifications/model/errorNotices";

const ACCEPT = ".md,.markdown,.txt,text/plain,text/markdown";

const FIELD =
  "w-full resize-y bg-transparent text-[12.5px] leading-relaxed text-content outline-none select-text placeholder:text-content/35";

export interface ProjectDocsValue {
  synopsis: string;
  prd: string;
  prdAt: number;
  roadmap: RoadmapItem[];
  /** The project's documents the belief was drawn from; the proxy keeps no copy of them. */
  docsRead: string[];
}

function prdSummary(prd: string, prdAt: number, docsRead: string[]): string {
  if (prd) {
    const updated = prdAt ? ` · updated ${formatRelativeTime(new Date(prdAt * 1000).toISOString())}` : "";
    return `${prd.length.toLocaleString()} characters${updated} · searched when a decision touches it`;
  }
  if (docsRead.length) {
    // The proxy keeps beliefs, not copies (the owner, 2026-11-18): the project's own files are the document.
    const extra = docsRead.length > 4 ? ` and ${docsRead.length - 4} more` : "";
    return `The project's own: ${docsRead.slice(0, 4).join(", ")}${extra}. The proxy keeps only what it concluded from them.`;
  }
  return "None attached. Searched when a decision touches it.";
}

/**
 * The project's product document, attached to its proxy as on the Incord
 * dashboard: the synopsis every decision reads, the full PRD searched when a
 * decision touches it (typed, or loaded from a .md or .txt file), and the roadmap.
 */
export function ProjectDocs({
  value,
  onChange,
}: {
  value: ProjectDocsValue;
  onChange: (patch: Partial<ProjectDocsValue>) => void;
}) {
  const { synopsis, prd, prdAt, roadmap, docsRead } = value;
  const openItems = roadmap.filter((item) => item.status !== "done").length;

  return (
    <section>
      <SectionTitle
        aside={
          <span className="text-[11px] text-content/40">
            {roadmap.length ? `${openItems} of ${roadmap.length} roadmap items open` : null}
          </span>
        }
      >
        Documents
      </SectionTitle>
      <div className="mt-3 divide-y divide-content/8 rounded-md border border-content/10">
        <label className="block px-4 py-2.5">
          <span className="block text-[12px] text-content/75">Synopsis</span>
          <span className="mt-0.5 block text-[11px] leading-snug text-content/40">
            The part the proxy reads on every decision.
          </span>
          <textarea
            value={synopsis}
            rows={3}
            onChange={(event) => onChange({ synopsis: event.target.value })}
            placeholder="One paragraph: what this product is, who it's for, what must not break."
            className={`mt-1.5 ${FIELD}`}
          />
        </label>

        <PrdSection prd={prd} prdAt={prdAt} docsRead={docsRead} onChange={onChange} />
        <RoadmapSection roadmap={roadmap} onChange={onChange} />
      </div>
    </section>
  );
}

function PrdSection({
  prd,
  prdAt,
  docsRead,
  onChange,
}: {
  prd: string;
  prdAt: number;
  docsRead: string[];
  onChange: (patch: Partial<ProjectDocsValue>) => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [prdOpen, setPrdOpen] = useState(false);

  const load = async (picked: File | null | undefined) => {
    if (!picked) return;
    setNote(null);
    try {
      const text = await picked.text();
      if (!text.trim()) {
        setNote({ ok: false, text: "That file is empty." });
        return;
      }
      if (text.length > PRD_MAX_CHARS) {
        setNote({
          ok: false,
          text: `That's ${text.length.toLocaleString()} characters; the document is capped at ${PRD_MAX_CHARS.toLocaleString()}. Trim it and try again.`,
        });
        return;
      }
      onChange({ prd: text });
      setPrdOpen(true);
      setNote({ ok: true, text: `Loaded ${picked.name}. Save to hand it to the proxy.` });
      clearError("proxy:docs-file");
    } catch (reason) {
      reportError("proxy:docs-file", "Couldn't read that file", {
        say: "The file did not open. Check that it still exists, then try again.",
        details: reasonText(reason),
      });
    }
  };

  return (
    <div className="px-4 py-2.5">
      <div className="flex items-center gap-3">
        <FileIcon className="size-3.5 shrink-0 text-content/45" strokeWidth={1.75} />
        <span className="min-w-0 flex-1">
          <span className="block text-[12px] text-content/75">Product document (PRD)</span>
          <span className="mt-0.5 block text-[11px] leading-snug text-content/40">
            {prdSummary(prd, prdAt, docsRead)}
          </span>
        </span>
        <button type="button" className={ACTION_OUTLINE} onClick={() => file.current?.click()}>
          <FilePlus className="size-3.5" />
          Attach file
        </button>
        <button type="button" className={ACTION_OUTLINE} onClick={() => setPrdOpen((open) => !open)}>
          {prdOpen ? <ChevronUp className="size-3.5" /> : <Pencil className="size-3.5" />}
          {prdOpen ? "Hide" : prd ? "Edit" : "Write"}
        </button>
        <input
          ref={file}
          type="file"
          accept={ACCEPT}
          className="hidden"
          onChange={(event) => {
            void load(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
      </div>
      {note ? (
        <p role={note.ok ? "status" : "alert"} className={`mt-2 text-[11px] ${note.ok ? "text-content/55" : "text-red-400"}`}>
          {note.text}
        </p>
      ) : null}
      {prdOpen ? (
        <>
          <textarea
            value={prd}
            rows={12}
            spellCheck={false}
            onChange={(event) => onChange({ prd: event.target.value })}
            placeholder="Problem, users, scope, non-goals, requirements, risks, open questions. Or attach the one you already have."
            className={`mt-2 rounded-md border border-content/10 px-3 py-2 font-mono text-[12px] focus:border-content/25 ${FIELD}`}
          />
          {prd.length > PRD_MAX_CHARS ? (
            <p className="mt-1 text-[11px] text-red-400">
              {prd.length.toLocaleString()} of {PRD_MAX_CHARS.toLocaleString()} characters: trim it before saving.
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function RoadmapSection({
  roadmap,
  onChange,
}: {
  roadmap: RoadmapItem[];
  onChange: (patch: Partial<ProjectDocsValue>) => void;
}) {
  const setItem = (index: number, patch: Partial<RoadmapItem>) =>
    onChange({ roadmap: roadmap.map((item, i) => (i === index ? { ...item, ...patch } : item)) });

  return (
    <div className="px-4 py-2.5">
      <span className="block text-[12px] text-content/75">Roadmap</span>
      <span className="mt-0.5 block text-[11px] leading-snug text-content/40">
        Open items ride along with every decision; finished ones stay for the record.
      </span>
      {roadmap.length > 0 ? (
        <ul className="mt-2 space-y-1">
          {roadmap.map((item, index) => (
            <li key={item.id || index} className="group flex items-center gap-2">
              <span
                className="w-7 shrink-0 text-[11px] tabular-nums text-content/35"
                title="A finished decision refers to this id, so it survives a rename."
              >
                {item.id}
              </span>
              <input
                value={item.title}
                aria-label={`Roadmap item ${item.id}`}
                placeholder="What ships next"
                onChange={(event) => setItem(index, { title: event.target.value })}
                className={`h-7 min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-2 text-[12.5px] outline-none select-text placeholder:text-content/35 hover:border-content/10 focus:border-content/25 ${
                  item.status === "done" ? "text-content/45 line-through" : "text-content"
                }`}
              />
              <Pill
                label={`Status of ${item.id}`}
                value={ROADMAP_STATUSES.some((s) => s.value === item.status) ? item.status : "todo"}
                options={ROADMAP_STATUSES}
                align="end"
                onChange={(status) => setItem(index, { status })}
              />
              <button
                type="button"
                aria-label={`Remove ${item.id}`}
                onClick={() => onChange({ roadmap: roadmap.filter((_, i) => i !== index) })}
                className="grid size-7 shrink-0 place-items-center rounded-md text-content/35 opacity-0 transition-opacity duration-150 ease-out group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-content/8 hover:text-content focus-visible:opacity-100"
              >
                <X className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <button
        type="button"
        onClick={() =>
          onChange({
            roadmap: [...roadmap, { id: nextRoadmapId(roadmap), title: "", status: "todo", note: "", at: 0 }],
          })
        }
        className="mt-2 flex h-8 items-center gap-2 rounded-md px-1 text-[12px] text-content/55 hover:text-content"
      >
        <Plus className="size-3.5" />
        Add roadmap item
      </button>
    </div>
  );
}
