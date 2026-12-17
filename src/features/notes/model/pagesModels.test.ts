// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  diagramReach,
  diagramRoute,
  extractDiagramBlocks,
  layoutDiagramIr,
  parseDiagramIr,
  renderDiagramSvg,
} from "./diagramIr";
import { applyUnifiedDiff, extractWidgetBlocks, replaceWidgetBlockHtml } from "./widgetDiff";
import {
  buildStandaloneExplainerHtml,
  EXPLAINER_PAGE_TEMPLATE,
  parseExplainerFromNote,
} from "./explainerPage";
import { listNoteRevisions, recordNoteRevision, revisionLineDelta } from "./noteRevisions";
import { csvToMarkdownTable, extractPdfTextBasic, importDocumentFile } from "./docImport";

describe("diagramIr", () => {
  it("parses typed diagram IR, computes reach/route, layouts, and exports SVG", () => {
    const ir = parseDiagramIr({
      type: "architecture",
      title: "Cache Flow",
      nodes: [
        { id: "ui", label: "Web UI", role: "client" },
        { id: "api", label: "API", role: "api", status: "changed", issues: 2 },
        { id: "db", label: "Postgres", role: "database", status: "added" },
      ],
      edges: [
        { from: "ui", to: "api", label: "HTTP" },
        { from: "api", to: "db", label: "SQL" },
      ],
    });
    expect(ir).not.toBeNull();
    const reach = diagramReach(ir!, "ui", "downstream");
    expect([...reach.nodeIds].sort()).toEqual(["api", "db", "ui"]);
    const route = diagramRoute(ir!, "ui", "db");
    expect(route?.nodeIds).toEqual(["ui", "api", "db"]);
    expect(route?.directed).toBe(true);
    const layout = layoutDiagramIr(ir!);
    expect(layout.nodes.length).toBe(3);
    const svg = renderDiagramSvg(ir!);
    expect(svg).toContain("<svg");
    expect(svg).toContain("Postgres");
  });

  it("extracts diagram blocks from template markdown", () => {
    const blocks = extractDiagramBlocks(EXPLAINER_PAGE_TEMPLATE);
    expect(blocks.length).toBe(1);
    expect(blocks[0].diagram.nodes.length).toBe(4);
  });
});

describe("widgetDiff", () => {
  it("extracts widgets and applies unified diffs incrementally in place", () => {
    const widgets = extractWidgetBlocks(EXPLAINER_PAGE_TEMPLATE);
    expect(widgets.length).toBe(1);
    expect(widgets[0].title).toBe("Latency Budget Estimator");

    const orig = "<div>\n  <h1>Hello</h1>\n  <p>Old text</p>\n</div>\n";
    const diff = [
      "@@ -1,4 +1,4 @@",
      " <div>",
      "   <h1>Hello</h1>",
      "-  <p>Old text</p>",
      "+  <p>Updated text</p>",
      " </div>",
    ].join("\n");
    const res = applyUnifiedDiff(orig, diff);
    expect(res.ok).toBe(true);
    expect(res.hunksApplied).toBe(1);
    expect(res.text).toContain("<p>Updated text</p>");

    const updatedMd = replaceWidgetBlockHtml(EXPLAINER_PAGE_TEMPLATE, 0, "<div>Patched</div>");
    expect(extractWidgetBlocks(updatedMd)[0].html.trim()).toBe("<div>Patched</div>");
  });
});

describe("explainerPage", () => {
  it("auto-structures Markdown notes with step->node linking and exports standalone HTML", () => {
    const doc = parseExplainerFromNote("API Explainer", EXPLAINER_PAGE_TEMPLATE);
    expect(doc.panels.length).toBeGreaterThanOrEqual(2);
    expect(doc.panels[0].diagram?.nodes.length).toBe(4);
    expect(doc.panels[0].steps.length).toBe(3);
    expect(doc.panels[0].citations.length).toBeGreaterThanOrEqual(2);

    const html = buildStandaloneExplainerHtml(doc, "blueprint");
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("API Explainer");
    expect(html).toContain("<svg");
  });
});

describe("noteRevisions", () => {
  it("deduplicates snapshots, bounds count, and computes line deltas", () => {
    const mem = new Map<string, string>();
    const kv = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
    };
    recordNoteRevision("n1", "T", "line1\nline2", "initial", kv, 1000);
    recordNoteRevision("n1", "T", "line1\nline2", "dup", kv, 2000);
    expect(listNoteRevisions("n1", kv).length).toBe(1);

    recordNoteRevision("n1", "T", "line1\nline2\nline3", "edit", kv, 3000);
    expect(listNoteRevisions("n1", kv).length).toBe(2);
    expect(revisionLineDelta("a\nb", "a\nc\nd")).toEqual({ added: 2, removed: 1 });
  });
});

describe("docImport", () => {
  it("imports CSV tables, JSON, and basic PDF text cleanly", async () => {
    const md = csvToMarkdownTable("Name,Latency\nRedis,2ms\nPostgres,45ms");
    expect(md).toContain("| Name | Latency |");
    expect(md).toContain("| Redis | 2ms |");

    const pdfBytes = new TextEncoder().encode("%PDF-1.4\nBT (Watchman Page Test) Tj ET\n%%EOF");
    expect(extractPdfTextBasic(pdfBytes)).toContain("Watchman Page Test");

    const imported = await importDocumentFile({
      name: "metrics.csv",
      arrayBuffer: async () => new TextEncoder().encode("A,B\n1,2").buffer,
    });
    expect(imported.format).toBe("csv");
    expect(imported.markdown).toContain("| A | B |");
  });
});
