// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Archify + PenEcho Interactive One-Page Explainer Doc Model & Standalone HTML Export
 *
 * Structures either an explicit fenced ```explainer JSON block OR any ordinary Markdown Note
 * into a conclusion-first interactive Page with:
 *   - 4 visual styles (`editorial` | `technical` | `blueprint` | `compact`)
 *   - Per-panel Q&A cards with step-beside-diagram live node highlighting (`nodeIds`)
 *   - Commit/file-pinned clickable source citations
 *   - Embedded interactive diagrams (`DiagramIr`) and sandboxed HTML widgets
 *   - 1-click portable standalone HTML export (with light/dark + Print-to-PDF)
 */

import { parseDiagramIr, renderDiagramSvg, type DiagramIr } from "./diagramIr";
import { extractWidgetBlocks } from "./widgetDiff";

export type ExplainerStyle = "editorial" | "technical" | "blueprint" | "compact";

export interface ExplainerCitation {
  label: string;
  file?: string;
  lines?: string;
  commit?: string;
  url?: string;
}

export interface ExplainerStep {
  title: string;
  detail: string;
  /** Diagram node ids highlighted when this step is hovered or clicked. */
  nodeIds?: string[];
}

export interface ExplainerPanel {
  id: string;
  title: string;
  question?: string;
  answer: string;
  steps: ExplainerStep[];
  diagram?: DiagramIr;
  widgetHtml?: string;
  widgetTitle?: string;
  citations: ExplainerCitation[];
}

export interface ExplainerDoc {
  title: string;
  conclusion: string;
  reasons: string[];
  style: ExplainerStyle;
  panels: ExplainerPanel[];
}

const VALID_STYLES = new Set<ExplainerStyle>(["editorial", "technical", "blueprint", "compact"]);

function extractInlineCitations(text: string): ExplainerCitation[] {
  const cites: ExplainerCitation[] = [];
  const seen = new Set<string>();
  // Match `src/foo/bar.ts:10-25` or `file.rs#L42`
  const re = /`([A-Za-z0-9_./-]+\.[A-Za-z0-9]{1,8})(?:(?::|#L)(\d+(?:-\d+)?))?`/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const file = m[1];
    const lines = m[2];
    const key = `${file}:${lines ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    cites.push({
      label: lines ? `${file.split("/").pop()}:${lines}` : file.split("/").pop() || file,
      file,
      lines,
    });
  }
  return cites.slice(0, 8);
}

function parseExplicitExplainer(rawJson: string, fallbackTitle: string): ExplainerDoc | null {
  let obj: unknown;
  try {
    obj = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const r = obj as Record<string, unknown>;
  const rawPanels = Array.isArray(r.panels) ? r.panels : [];
  const panels: ExplainerPanel[] = rawPanels
    .map((p, idx): ExplainerPanel | null => {
      if (!p || typeof p !== "object") return null;
      const pr = p as Record<string, unknown>;
      const steps: ExplainerStep[] = Array.isArray(pr.steps)
        ? pr.steps
            .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
            .map((s) => ({
              title: typeof s.title === "string" ? s.title : "Step",
              detail: typeof s.detail === "string" ? s.detail : "",
              nodeIds: Array.isArray(s.nodeIds)
                ? s.nodeIds.filter((id): id is string => typeof id === "string")
                : undefined,
            }))
        : [];
      const citations: ExplainerCitation[] = Array.isArray(pr.citations)
        ? pr.citations
            .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === "object"))
            .map((c) => ({
              label: typeof c.label === "string" ? c.label : String(c.file ?? "Source"),
              file: typeof c.file === "string" ? c.file : undefined,
              lines: typeof c.lines === "string" ? c.lines : undefined,
              commit: typeof c.commit === "string" ? c.commit : undefined,
              url: typeof c.url === "string" ? c.url : undefined,
            }))
        : [];
      return {
        id: typeof pr.id === "string" && pr.id.trim() ? pr.id.trim() : `panel-${idx + 1}`,
        title: typeof pr.title === "string" && pr.title.trim() ? pr.title.trim() : `Section ${idx + 1}`,
        question: typeof pr.question === "string" ? pr.question.trim() : undefined,
        answer: typeof pr.answer === "string" ? pr.answer.trim() : "",
        steps,
        diagram: pr.diagram ? (parseDiagramIr(pr.diagram) ?? undefined) : undefined,
        widgetHtml: typeof pr.widgetHtml === "string" ? pr.widgetHtml : undefined,
        widgetTitle: typeof pr.widgetTitle === "string" ? pr.widgetTitle : undefined,
        citations,
      };
    })
    .filter((p): p is ExplainerPanel => p !== null);

  const rawStyle = typeof r.style === "string" ? r.style.toLowerCase() : "editorial";
  return {
    title: typeof r.title === "string" && r.title.trim() ? r.title.trim() : fallbackTitle,
    conclusion: typeof r.conclusion === "string" ? r.conclusion.trim() : "",
    reasons: Array.isArray(r.reasons)
      ? r.reasons.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
      : [],
    style: VALID_STYLES.has(rawStyle as ExplainerStyle) ? (rawStyle as ExplainerStyle) : "editorial",
    panels,
  };
}

/**
 * Parse a Watchman Note into an interactive `ExplainerDoc`.
 * - If the note contains a fenced ```` ```explainer ```` JSON block, parses it directly.
 * - Otherwise auto-structures Markdown headings (`## ...`), numbered/bullet steps,
 *   ```` ```diagram ```` blocks, ```` ```widget ```` blocks, and backtick file citations.
 */
export function parseExplainerFromNote(title: string, markdown: string): ExplainerDoc {
  const explicitMatch = /```explainer\s*\n([\s\S]*?)```/i.exec(markdown);
  if (explicitMatch) {
    const parsed = parseExplicitExplainer(explicitMatch[1], title || "Untitled Page");
    if (parsed) return parsed;
  }

  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const sections: { heading: string; body: string }[] = [];
  let curHeading = "";
  let curLines: string[] = [];
  let inFence = false;

  for (const line of lines) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    const hMatch = !inFence ? /^##\s+(.+)$/.exec(line.trim()) : null;
    if (hMatch) {
      if (curHeading || curLines.join("\n").trim()) {
        sections.push({ heading: curHeading, body: curLines.join("\n").trim() });
      }
      curHeading = hMatch[1].trim();
      curLines = [];
    } else {
      curLines.push(line);
    }
  }
  if (curHeading || curLines.join("\n").trim()) {
    sections.push({ heading: curHeading, body: curLines.join("\n").trim() });
  }

  let conclusion = "";
  const reasons: string[] = [];
  const panels: ExplainerPanel[] = [];

  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    if (i === 0 && !sec.heading) {
      const clean = sec.body.replace(/^#\s+.+\n?/, "").trim();
      const paraLines = clean.split("\n").filter((l) => !l.trim().startsWith("```"));
      conclusion = paraLines.find((l) => l.trim() && !/^[-*]\s+/.test(l.trim()))?.trim() ?? "";
      for (const l of paraLines) {
        const b = /^[-*]\s+(.+)$/.exec(l.trim());
        if (b && reasons.length < 4) reasons.push(b[1].trim());
      }
      if (sections.length === 1 && sec.body) {
        // Single-section note still becomes 1 interactive panel
        sections.push({ heading: "Overview", body: clean });
      }
      continue;
    }

    const diagMatch = /```(?:diagram|archify)\s*\n([\s\S]*?)```/i.exec(sec.body);
    const diagram = diagMatch ? (parseDiagramIr(diagMatch[1]) ?? undefined) : undefined;
    const widgets = extractWidgetBlocks(sec.body);
    const stripped = sec.body
      .replace(/```(?:diagram|archify|widget|html-widget)[^\n]*\n[\s\S]*?```/gi, "")
      .trim();

    const steps: ExplainerStep[] = [];
    const prose: string[] = [];
    for (const l of stripped.split("\n")) {
      const stepMatch = /^(?:\d+\.|[-*])\s+\*\*(.+?)\*\*[:\-\s]*(.*)$/.exec(l.trim());
      if (stepMatch) {
        const stepTitle = stepMatch[1].trim();
        const stepDetail = stepMatch[2].trim();
        // Auto-link step to matching diagram node ids by label/id mention
        const matchedIds = diagram
          ? diagram.nodes
              .filter(
                (n) =>
                  `${stepTitle} ${stepDetail}`.toLowerCase().includes(n.id.toLowerCase()) ||
                  `${stepTitle} ${stepDetail}`.toLowerCase().includes(n.label.toLowerCase()),
              )
              .map((n) => n.id)
          : undefined;
        steps.push({
          title: stepTitle,
          detail: stepDetail,
          nodeIds: matchedIds && matchedIds.length > 0 ? matchedIds : undefined,
        });
      } else if (l.trim()) {
        prose.push(l);
      }
    }

    panels.push({
      id: `panel-${panels.length + 1}`,
      title: sec.heading || `Panel ${panels.length + 1}`,
      answer: prose.join("\n").trim(),
      steps,
      diagram,
      widgetHtml: widgets[0]?.html,
      widgetTitle: widgets[0]?.title,
      citations: extractInlineCitations(sec.body),
    });
  }

  return {
    title: title.trim() || "Untitled Explainer Page",
    conclusion: conclusion || panels[0]?.answer.split("\n")[0] || "Interactive summary page.",
    reasons,
    style: "editorial",
    panels,
  };
}

/** Starter template for creating a brand-new Archify/PenEcho Interactive Explainer Page. */
export const EXPLAINER_PAGE_TEMPLATE = `# System Explainer: Request Flow & Diagnosis

Conclusion first: summarize the exact answer or architectural decision here in 1–2 crisp sentences.

- Primary takeaway or root cause
- Key risk or bottleneck verified from source

## Architecture & Request Path

Click any step below to highlight its exact components on the interactive diagram:

1. **Client Request**: Browser hits \`src/api/router.ts:14\` over HTTPS.
2. **Cache Lookup**: API checks Redis before touching Postgres.
3. **Database Fallback**: Cache miss queries \`src/db/store.ts:88\` and backfills Redis.

\`\`\`diagram
{
  "type": "architecture",
  "title": "API Cache-Miss Flow",
  "nodes": [
    { "id": "client", "label": "Client", "role": "client", "detail": "Web / Mobile" },
    { "id": "api", "label": "API Server", "role": "api", "detail": "router.ts:14", "source": "src/api/router.ts:14" },
    { "id": "redis", "label": "Redis Cache", "role": "cache", "detail": "TTL 300s" },
    { "id": "db", "label": "PostgreSQL", "role": "database", "detail": "Primary store", "source": "src/db/store.ts:88" }
  ],
  "edges": [
    { "from": "client", "to": "api", "label": "HTTPS" },
    { "from": "api", "to": "redis", "label": "GET key" },
    { "from": "api", "to": "db", "label": "miss -> SQL", "dashed": true }
  ]
}
\`\`\`

## Interactive Calculator Widget

\`\`\`widget title="Latency Budget Estimator"
<!doctype html>
<html><body style="margin:0;padding:14px;background:#16171a;color:#eceef2;font:13px system-ui">
<label>Cache Hit Rate: <b id="v">85%</b></label><br/>
<input id="r" type="range" min="0" max="100" value="85" style="width:100%;margin:8px 0" />
<div id="out" style="font-size:15px;font-weight:600;color:#d97757"></div>
<script>
const r=document.getElementById('r'),v=document.getElementById('v'),out=document.getElementById('out');
function calc(){const h=r.value/100;v.textContent=r.value+'%';out.textContent='Estimated P50: '+Math.round(h*12+(1-h)*140)+' ms';}
r.oninput=calc;calc();
</script>
</body></html>
\`\`\`
`;

function escHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Build a portable, self-contained single-file HTML export of an `ExplainerDoc`. */
export function buildStandaloneExplainerHtml(doc: ExplainerDoc, styleOverride?: ExplainerStyle): string {
  const style = styleOverride ?? doc.style;
  const panelsHtml = doc.panels
    .map((p, idx) => {
      const stepsHtml = p.steps.length
        ? `<ol class="steps">${p.steps
            .map(
              (s) =>
                `<li><strong>${escHtml(s.title)}</strong>${s.detail ? ` — ${escHtml(s.detail)}` : ""}</li>`,
            )
            .join("")}</ol>`
        : "";
      const diagHtml = p.diagram ? `<div class="diagram">${renderDiagramSvg(p.diagram)}</div>` : "";
      const citesHtml = p.citations.length
        ? `<div class="cites">${p.citations
            .map(
              (c, ci) =>
                `<span class="cite">[${ci + 1}] ${escHtml(c.file ? `${c.file}${c.lines ? `:${c.lines}` : ""}` : c.label)}${c.commit ? ` @ ${escHtml(c.commit.slice(0, 7))}` : ""}</span>`,
            )
            .join("")}</div>`
        : "";
      return `<section class="panel">
        <div class="panel-num">Panel ${idx + 1}</div>
        <h2>${escHtml(p.title)}</h2>
        ${p.question ? `<p class="q">${escHtml(p.question)}</p>` : ""}
        ${p.answer ? `<p class="ans">${escHtml(p.answer).replace(/\n/g, "<br/>")}</p>` : ""}
        ${stepsHtml}
        ${diagHtml}
        ${citesHtml}
      </section>`;
    })
    .join("\n");

  const accent =
    style === "blueprint" ? "#38bdf8" : style === "technical" ? "#a78bfa" : "#d97757";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escHtml(doc.title)} — Watchman Page</title>
<style>
  :root { --bg:#151619; --card:#1d1f24; --edge:rgba(255,255,255,.11); --ink:#eceef2; --muted:#9aa0ad; --accent:${accent}; }
  html.light { --bg:#f6f7f9; --card:#ffffff; --edge:rgba(0,0,0,.1); --ink:#1d1f24; --muted:#5a6170; }
  * { box-sizing:border-box; }
  body { margin:0; background:var(--bg); color:var(--ink); font:14px/1.6 system-ui,-apple-system,sans-serif; padding:28px 20px 64px; }
  .wrap { max-width:960px; margin:0 auto; }
  .bar { display:flex; align-items:center; justify-content:space-between; gap:10px; margin-bottom:20px; }
  .bar button { padding:6px 12px; border-radius:8px; border:1px solid var(--edge); background:var(--card); color:var(--ink); cursor:pointer; font:12px inherit; }
  .hero { background:var(--card); border:1px solid var(--edge); border-left:4px solid var(--accent); border-radius:12px; padding:22px 24px; margin-bottom:20px; }
  .hero h1 { margin:0 0 10px; font-size:22px; line-height:1.25; }
  .hero p { margin:0; font-size:15px; }
  .hero ul { margin:12px 0 0; padding-left:20px; color:var(--muted); }
  .panel { background:var(--card); border:1px solid var(--edge); border-radius:12px; padding:20px 22px; margin-bottom:16px; }
  .panel-num { font-size:11px; text-transform:uppercase; letter-spacing:.08em; color:var(--accent); font-weight:700; margin-bottom:4px; }
  .panel h2 { margin:0 0 8px; font-size:17px; }
  .q { color:var(--muted); font-style:italic; margin:0 0 8px; }
  .steps { margin:10px 0; padding-left:20px; }
  .steps li { margin:4px 0; }
  .diagram { margin:14px 0; overflow:auto; border-radius:10px; border:1px solid var(--edge); }
  .diagram svg { display:block; max-width:100%; height:auto; }
  .cites { display:flex; flex-wrap:wrap; gap:6px; margin-top:12px; }
  .cite { font:11px ui-monospace,monospace; padding:3px 8px; border-radius:6px; border:1px solid var(--edge); color:var(--muted); }
  @media print { .bar { display:none; } body { background:#fff; color:#111; } }
</style>
</head>
<body>
<div class="wrap">
  <div class="bar">
    <span style="font-size:12px;color:var(--muted)">Watchman Explainer Page · ${escHtml(style)}</span>
    <div>
      <button onclick="document.documentElement.classList.toggle('light')">Light / Dark</button>
      <button onclick="window.print()">Print / PDF</button>
    </div>
  </div>
  <article class="hero">
    <h1>${escHtml(doc.title)}</h1>
    <p>${escHtml(doc.conclusion)}</p>
    ${doc.reasons.length ? `<ul>${doc.reasons.map((r) => `<li>${escHtml(r)}</li>`).join("")}</ul>` : ""}
  </article>
  ${panelsHtml}
</div>
</body>
</html>`;
}
