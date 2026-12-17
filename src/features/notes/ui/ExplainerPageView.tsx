// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Archify + PenEcho Interactive One-Page Explainer View ("Answer as a Page")
 *
 * Renders any Watchman Note as a conclusion-first interactive Explainer Page:
 *   - 4 visual styles (`editorial` | `technical` | `blueprint` | `compact`)
 *   - Step-beside-diagram live node highlighting
 *   - Sandboxed interactive HTML widgets with unified-diff in-place refinement
 *   - Clickable file/commit citations
 *   - Per-panel "Ask / Revise panel" follow-up straight into Chat
 *   - 1-click portable HTML & Print/PDF export
 */

import { useMemo, useState } from "react";
import { Copy, MessageSquare, Share, Sparkles } from "../../../shared/ui/icons";
import {
  buildStandaloneExplainerHtml,
  parseExplainerFromNote,
  type ExplainerPanel,
  type ExplainerStyle,
} from "../model/explainerPage";
import { replaceWidgetBlockHtml } from "../model/widgetDiff";
import { sliceDocumentSections } from "../model/surgicalDocEdit";
import { InteractiveDiagram } from "./InteractiveDiagram";
import { SandboxedWidget } from "./SandboxedWidget";
import { SurgicalEditBar } from "./SurgicalEditBar";

const STYLES: { id: ExplainerStyle; label: string; border: string; badge: string }[] = [
  { id: "editorial", label: "Editorial", border: "border-l-accent", badge: "text-accent" },
  { id: "technical", label: "Technical", border: "border-l-purple-400", badge: "text-purple-300" },
  { id: "blueprint", label: "Blueprint", border: "border-l-sky-400", badge: "text-sky-300" },
  { id: "compact", label: "Compact", border: "border-l-emerald-400", badge: "text-emerald-300" },
];

export function ExplainerPageView({
  title,
  body,
  onBeforeSurgicalApply,
  onUpdateBody,
  onAskFollowUp,
}: {
  title: string;
  body: string;
  onBeforeSurgicalApply?: (label: string) => void;
  onUpdateBody: (nextBody: string) => void;
  onAskFollowUp: (prompt: string) => void;
}) {
  const doc = useMemo(() => parseExplainerFromNote(title, body), [title, body]);
  const docSections = useMemo(() => sliceDocumentSections(body), [body]);
  const [style, setStyle] = useState<ExplainerStyle>(doc.style);
  const [activeStepByPanel, setActiveStepByPanel] = useState<Record<string, number | null>>({});
  const [editingPanelId, setEditingPanelId] = useState<string | null>(null);
  const [copiedCite, setCopiedCite] = useState<string | null>(null);

  const activeTheme = STYLES.find((s) => s.id === style) ?? STYLES[0];

  const exportHtml = () => {
    const html = buildStandaloneExplainerHtml(doc, style);
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${doc.title.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "watchman-page"}.html`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const resolveSectionIdForPanel = (panel: ExplainerPanel, idx: number): string | undefined => {
    const byId = docSections.find((s) => s.id === panel.id);
    if (byId) return byId.id;
    const byTitle = docSections.find(
      (s) => s.title.toLowerCase() === panel.title.toLowerCase(),
    );
    if (byTitle) return byTitle.id;
    return docSections[idx]?.id ?? docSections[0]?.id;
  };

  let widgetCounter = 0;

  return (
    <div className="flex flex-col gap-4">
      {/* Page Style & Export Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-stroke/70 bg-content/[0.02] px-3 py-2 text-[11.5px]">
        <div className="flex items-center gap-1.5">
          <Sparkles className={`size-3.5 ${activeTheme.badge}`} />
          <span className="font-medium text-content/75">Page style</span>
          <div className="ml-1 inline-flex rounded-md border border-stroke p-0.5">
            {STYLES.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setStyle(s.id)}
                className={`rounded px-2 py-0.5 text-[11px] transition-colors ${
                  style === s.id
                    ? "bg-content/14 font-medium text-content"
                    : "text-content/50 hover:text-content"
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={exportHtml}
            className="inline-flex items-center gap-1 rounded-md border border-stroke px-2.5 py-1 text-[11px] text-content/75 hover:bg-content/5 hover:text-content"
          >
            <Share className="size-3" />
            Export HTML
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="rounded-md border border-stroke px-2.5 py-1 text-[11px] text-content/75 hover:bg-content/5 hover:text-content"
          >
            Print / PDF
          </button>
        </div>
      </div>

      {/* Conclusion-First Hero */}
      <section
        className={`rounded-xl border border-stroke border-l-4 ${activeTheme.border} bg-content/[0.03] ${
          style === "compact" ? "p-4" : "p-5"
        }`}
      >
        <div className={`mb-1 text-[10.5px] font-bold uppercase tracking-[0.09em] ${activeTheme.badge}`}>
          Conclusion First
        </div>
        <p className="text-[14.5px] font-medium leading-relaxed text-content">{doc.conclusion}</p>
        {doc.reasons.length > 0 ? (
          <ul className="mt-2.5 list-disc space-y-1 pl-5 text-[12.5px] text-content/70">
            {doc.reasons.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        ) : null}
      </section>

      {/* Interactive Panels */}
      {doc.panels.length === 0 ? (
        <div className="rounded-xl border border-dashed border-stroke p-6 text-center text-[12.5px] text-content/50">
          Add headings (<code>## Section</code>), steps, <code>```diagram</code> JSON, or{" "}
          <code>```widget</code> HTML in Source view to populate interactive panels.
        </div>
      ) : (
        doc.panels.map((panel, idx) => {
          const activeStepIdx = activeStepByPanel[panel.id] ?? null;
          const highlightedIds =
            activeStepIdx !== null ? panel.steps[activeStepIdx]?.nodeIds : undefined;
          const currentWidgetIdx = panel.widgetHtml ? widgetCounter++ : -1;

          return (
            <section
              key={panel.id}
              className={`rounded-xl border border-stroke bg-content/[0.02] ${
                style === "compact" ? "p-4" : "p-5"
              }`}
            >
              <div className="mb-2 flex items-start justify-between gap-3">
                <div>
                  <div className={`text-[10px] font-bold uppercase tracking-[0.08em] ${activeTheme.badge}`}>
                    Panel {idx + 1}
                  </div>
                  <h3 className="text-[16px] font-semibold text-content">{panel.title}</h3>
                  {panel.question ? (
                    <p className="mt-0.5 text-[12.5px] italic text-content/55">{panel.question}</p>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setEditingPanelId((cur) => (cur === panel.id ? null : panel.id))
                  }
                  className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] transition-colors ${
                    editingPanelId === panel.id
                      ? "border-accent/60 bg-accent/12 text-accent"
                      : "border-stroke text-content/70 hover:border-accent/50 hover:text-content"
                  }`}
                >
                  <MessageSquare className="size-3" />
                  {editingPanelId === panel.id ? "Close edit" : "Revise panel"}
                </button>
              </div>

              {editingPanelId === panel.id ? (
                <SurgicalEditBar
                  title={doc.title}
                  body={body}
                  fixedSectionId={resolveSectionIdForPanel(panel, idx)}
                  fixedSectionLabel={panel.title}
                  onBeforeApply={onBeforeSurgicalApply}
                  onApplyBody={onUpdateBody}
                  onAskFollowUp={onAskFollowUp}
                  onClose={() => setEditingPanelId(null)}
                />
              ) : null}

              {panel.answer ? (
                <div className="whitespace-pre-wrap text-[13px] leading-relaxed text-content/80">
                  {panel.answer}
                </div>
              ) : null}

              {/* Steps beside / synced with interactive diagram */}
              {panel.steps.length > 0 ? (
                <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {panel.steps.map((step, si) => {
                    const isActive = activeStepIdx === si;
                    return (
                      <button
                        key={si}
                        type="button"
                        onMouseEnter={() =>
                          setActiveStepByPanel((prev) => ({ ...prev, [panel.id]: si }))
                        }
                        onClick={() =>
                          setActiveStepByPanel((prev) => ({
                            ...prev,
                            [panel.id]: prev[panel.id] === si ? null : si,
                          }))
                        }
                        className={`rounded-lg border p-2.5 text-left transition-colors ${
                          isActive
                            ? "border-accent/65 bg-accent/12"
                            : "border-stroke/70 bg-content/[0.02] hover:border-stroke"
                        }`}
                      >
                        <div className="flex items-center gap-1.5 text-[12px] font-semibold text-content">
                          <span className="grid size-4 shrink-0 place-items-center rounded-full bg-accent/20 text-[10px] text-accent">
                            {si + 1}
                          </span>
                          <span className="truncate">{step.title}</span>
                        </div>
                        {step.detail ? (
                          <p className="mt-1 text-[11.5px] leading-snug text-content/65">
                            {step.detail}
                          </p>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              ) : null}

              {panel.diagram ? (
                <InteractiveDiagram
                  diagram={panel.diagram}
                  externalHighlightIds={highlightedIds}
                />
              ) : null}

              {panel.widgetHtml ? (
                <SandboxedWidget
                  title={panel.widgetTitle ?? `${panel.title} Widget`}
                  html={panel.widgetHtml}
                  onPatchHtml={
                    currentWidgetIdx >= 0
                      ? (nextHtml) =>
                          onUpdateBody(replaceWidgetBlockHtml(body, currentWidgetIdx, nextHtml))
                      : undefined
                  }
                  onRefineInChat={onAskFollowUp}
                />
              ) : null}

              {/* Clickable Source Citations */}
              {panel.citations.length > 0 ? (
                <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-stroke/60 pt-2.5">
                  {panel.citations.map((c, ci) => {
                    const fullRef = c.file ? `${c.file}${c.lines ? `:${c.lines}` : ""}` : c.label;
                    return (
                      <button
                        key={ci}
                        type="button"
                        title={`Copy citation: ${fullRef}`}
                        onClick={() => {
                          void navigator.clipboard?.writeText(fullRef);
                          setCopiedCite(fullRef);
                          window.setTimeout(() => setCopiedCite(null), 1400);
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-stroke bg-content/[0.03] px-2 py-0.5 font-mono text-[10.5px] text-content/65 hover:border-accent/50 hover:text-content"
                      >
                        <span className="text-accent">[{ci + 1}]</span>
                        <span>{c.label}</span>
                        {c.commit ? <span className="text-content/40">@{c.commit.slice(0, 7)}</span> : null}
                        <Copy className="size-2.5 opacity-60" />
                        {copiedCite === fullRef ? <span className="text-emerald-400">✓</span> : null}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </section>
          );
        })
      )}
    </div>
  );
}
