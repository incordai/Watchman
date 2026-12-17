// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: PenEcho-style Sandboxed Interactive HTML Widget with In-Place Unified-Diff Patching
 *
 * Hosts live interactive HTML/CSS/JS widgets inside a strict sandboxed iframe (`allow-scripts`
 * only — zero parent origin or Tauri IPC access) and allows incremental unified-diff patching.
 */

import { useState } from "react";
import { RefreshCw, Share, Sparkles, X } from "../../../shared/ui/icons";
import { applyUnifiedDiff } from "../model/widgetDiff";

type WidgetHeight = "sm" | "md" | "lg";
const HEIGHT_PX: Record<WidgetHeight, number> = { sm: 220, md: 340, lg: 520 };

export function SandboxedWidget({
  title,
  html,
  onPatchHtml,
  onRefineInChat,
}: {
  title: string;
  html: string;
  onPatchHtml?: (nextHtml: string) => void;
  onRefineInChat?: (prompt: string) => void;
}) {
  const [size, setSize] = useState<WidgetHeight>("md");
  const [reloadKey, setReloadKey] = useState(0);
  const [diffOpen, setDiffOpen] = useState(false);
  const [diffText, setDiffText] = useState("");
  const [diffError, setDiffError] = useState<string | null>(null);
  const [diffStatus, setDiffStatus] = useState<string | null>(null);

  const handleApplyDiff = () => {
    setDiffError(null);
    setDiffStatus(null);
    const res = applyUnifiedDiff(html, diffText);
    if (!res.ok) {
      setDiffError(res.error ?? "Patch failed to apply.");
      return;
    }
    onPatchHtml?.(res.text);
    setDiffStatus(`Applied ${res.hunksApplied} hunk(s) in place.`);
    setDiffText("");
    setDiffOpen(false);
  };

  const handleExport = () => {
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "widget"}.html`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-stroke bg-content/[0.025]">
      <div className="flex flex-wrap items-center gap-2 border-b border-stroke/80 px-3 py-2 text-[11.5px]">
        <span className="rounded bg-purple-500/20 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-purple-300">
          Widget
        </span>
        <span className="font-semibold text-content">{title}</span>
        {diffStatus ? <span className="text-[11px] text-emerald-400">{diffStatus}</span> : null}

        <div className="ml-auto flex items-center gap-1">
          <div className="inline-flex rounded-md border border-stroke p-0.5 text-[10px]">
            {(["sm", "md", "lg"] as WidgetHeight[]).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setSize(s)}
                className={`rounded px-1.5 py-0.5 uppercase ${
                  size === s ? "bg-content/15 text-content" : "text-content/45 hover:text-content"
                }`}
              >
                {s}
              </button>
            ))}
          </div>

          {onPatchHtml ? (
            <button
              type="button"
              onClick={() => setDiffOpen((v) => !v)}
              className={`rounded-md border px-2 py-0.5 text-[11px] ${
                diffOpen
                  ? "border-accent/60 bg-accent/15 text-content"
                  : "border-stroke text-content/65 hover:text-content"
              }`}
            >
              Patch Diff
            </button>
          ) : null}

          {onRefineInChat ? (
            <button
              type="button"
              onClick={() =>
                onRefineInChat(
                  `Refine the "${title}" interactive HTML widget below using a minimal unified diff (@@ ... @@) instead of regenerating everything:\n\n\`\`\`html\n${html.slice(0, 6000)}\n\`\`\``,
                )
              }
              className="inline-flex items-center gap-1 rounded-md border border-stroke px-2 py-0.5 text-[11px] text-content/65 hover:border-accent/50 hover:text-content"
            >
              <Sparkles className="size-3" />
              Refine
            </button>
          ) : null}

          <button
            type="button"
            title="Reload widget"
            onClick={() => setReloadKey((k) => k + 1)}
            className="grid size-6 place-items-center rounded-md border border-stroke text-content/60 hover:text-content"
          >
            <RefreshCw className="size-3" />
          </button>
          <button
            type="button"
            title="Export widget HTML"
            onClick={handleExport}
            className="grid size-6 place-items-center rounded-md border border-stroke text-content/60 hover:text-content"
          >
            <Share className="size-3" />
          </button>
        </div>
      </div>

      {diffOpen ? (
        <div className="border-b border-stroke/80 bg-background-base/80 p-3">
          <div className="mb-1.5 flex items-center justify-between text-[11px] text-content/60">
            <span>Paste a unified diff (@@ -a,b +c,d @@) to refine this widget in place:</span>
            <button type="button" onClick={() => setDiffOpen(false)} className="text-content/45 hover:text-content">
              <X className="size-3.5" />
            </button>
          </div>
          <textarea
            value={diffText}
            onChange={(e) => setDiffText(e.target.value)}
            rows={5}
            placeholder={"@@ -2,3 +2,3 @@\n-  old line\n+  new line"}
            className="w-full rounded-lg border border-stroke bg-content/[0.04] p-2 font-mono text-[11.5px] text-content outline-none focus:border-accent/60"
          />
          {diffError ? <p className="mt-1 text-[11px] text-red-400">{diffError}</p> : null}
          <div className="mt-2 flex justify-end">
            <button
              type="button"
              disabled={!diffText.trim()}
              onClick={handleApplyDiff}
              className="btn btn-primary btn-sm !px-3"
            >
              Apply unified diff
            </button>
          </div>
        </div>
      ) : null}

      <iframe
        key={reloadKey}
        title={title}
        sandbox="allow-scripts"
        srcDoc={html}
        style={{ height: HEIGHT_PX[size] }}
        className="block w-full border-0 bg-background-base"
      />
    </div>
  );
}
