// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Zero-Dependency Rich Document Ingestion (PDF, DOCX, XLSX, PPTX, CSV, HTML, JSON, MD)
 *
 * Extracts structured Markdown text from office documents (OOXML ZIP archives via native
 * `DecompressionStream("deflate-raw")`), PDFs, spreadsheets, CSVs, and HTML files right in
 * Watchman's client so users can import source docs straight into Notes/Pages or Chat context.
 */

export interface ImportedDocument {
  title: string;
  markdown: string;
  format: string;
  warnings: string[];
}

export const SUPPORTED_IMPORT_ACCEPT =
  ".md,.markdown,.txt,.json,.csv,.html,.htm,.pdf,.docx,.xlsx,.pptx";

function stemOf(filename: string): string {
  return filename.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || "Imported Document";
}

/** Convert CSV text into a clean GitHub-Flavored Markdown table (bounded to 200 rows). */
export function csvToMarkdownTable(csv: string): string {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  const src = csv.replace(/\r\n?/g, "\n");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\n") {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = "";
      if (rows.length >= 200) break;
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((c) => c.length > 0)) rows.push(row);
  }
  if (rows.length === 0) return "";
  const cols = Math.max(...rows.map((r) => r.length));
  const fmt = (r: string[]) =>
    `| ${Array.from({ length: cols }, (_, i) => (r[i] ?? "").replace(/\|/g, "\\|")).join(" | ")} |`;
  const sep = `| ${Array.from({ length: cols }, () => "---").join(" | ")} |`;
  return [fmt(rows[0]), sep, ...rows.slice(1).map(fmt)].join("\n");
}

/** Minimal ZIP reader for OOXML (`.docx`, `.pptx`, `.xlsx`) using native `DecompressionStream`. */
async function unzipTextEntries(
  bytes: Uint8Array,
  predicate: (name: string) => boolean,
): Promise<Map<string, string>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const entries = new Map<string, string>();

  // Locate End of Central Directory (signature 0x06054b50)
  let eocd = -1;
  const minPos = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return entries;

  const cdCount = view.getUint16(eocd + 10, true);
  let ptr = view.getUint32(eocd + 16, true);

  for (let n = 0; n < cdCount && ptr + 46 <= bytes.length; n++) {
    if (view.getUint32(ptr, true) !== 0x02014b50) break;
    const method = view.getUint16(ptr + 10, true);
    const compSize = view.getUint32(ptr + 20, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localOffset = view.getUint32(ptr + 42, true);
    const name = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    ptr += 46 + nameLen + extraLen + commentLen;

    if (!predicate(name)) continue;
    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) continue;
    const lNameLen = view.getUint16(localOffset + 26, true);
    const lExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const slice = bytes.subarray(dataStart, dataStart + compSize);

    if (method === 0) {
      entries.set(name, decoder.decode(slice));
    } else if (method === 8 && typeof DecompressionStream !== "undefined") {
      try {
        const ds = new DecompressionStream("deflate-raw");
        const stream = new Blob([slice as BlobPart]).stream().pipeThrough(ds);
        const buf = await new Response(stream).arrayBuffer();
        entries.set(name, decoder.decode(new Uint8Array(buf)));
      } catch {
        // Skip unreadable compressed entry
      }
    }
  }
  return entries;
}

function xmlDecode(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function extractDocxMarkdown(xml: string): string {
  const paras = xml.match(/<w:p\b[\s\S]*?<\/w:p>/g) ?? [];
  const out: string[] = [];
  for (const p of paras) {
    const texts = [...p.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map((m) => xmlDecode(m[1]));
    const line = texts.join("").trim();
    if (!line) continue;
    const heading = /<w:pStyle\b[^>]*w:val="Heading(\d)"/i.exec(p);
    if (heading) {
      const level = Math.min(4, Math.max(1, Number(heading[1])));
      out.push(`${"#".repeat(level)} ${line}`);
    } else {
      out.push(line);
    }
  }
  return out.join("\n\n");
}

function extractPptxMarkdown(entries: Map<string, string>): string {
  const slideNames = [...entries.keys()]
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
    .sort((a, b) => {
      const na = Number(/slide(\d+)\.xml$/i.exec(a)?.[1] ?? 0);
      const nb = Number(/slide(\d+)\.xml$/i.exec(b)?.[1] ?? 0);
      return na - nb;
    });
  const sections: string[] = [];
  slideNames.forEach((name, idx) => {
    const xml = entries.get(name) ?? "";
    const texts = [...xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)]
      .map((m) => xmlDecode(m[1]).trim())
      .filter(Boolean);
    if (texts.length === 0) return;
    sections.push(`## Slide ${idx + 1}: ${texts[0]}\n\n${texts.slice(1).map((t) => `- ${t}`).join("\n")}`);
  });
  return sections.join("\n\n");
}

function extractXlsxMarkdown(entries: Map<string, string>): string {
  const sharedXml = entries.get("xl/sharedStrings.xml") ?? "";
  const sharedStrings = [...sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
    [...m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => xmlDecode(t[1])).join(""),
  );
  const sheetNames = [...entries.keys()]
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort();
  const sections: string[] = [];
  sheetNames.forEach((name, sIdx) => {
    const xml = entries.get(name) ?? "";
    const rowMatches = [...xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].slice(0, 120);
    const grid: string[][] = [];
    for (const rm of rowMatches) {
      const cells = [...rm[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)].map((cm) => {
        const attrs = cm[1];
        const body = cm[2];
        const vMatch = /<v>([\s\S]*?)<\/v>/.exec(body);
        const tInline = /<t\b[^>]*>([\s\S]*?)<\/t>/.exec(body);
        if (tInline) return xmlDecode(tInline[1]).trim();
        if (!vMatch) return "";
        if (/\bt="s"/.test(attrs)) {
          return (sharedStrings[Number(vMatch[1])] ?? "").trim();
        }
        return vMatch[1].trim();
      });
      if (cells.some(Boolean)) grid.push(cells);
    }
    if (grid.length === 0) return;
    const cols = Math.max(...grid.map((r) => r.length));
    const fmt = (r: string[]) =>
      `| ${Array.from({ length: cols }, (_, i) => (r[i] ?? "").replace(/\|/g, "\\|")).join(" | ")} |`;
    const sep = `| ${Array.from({ length: cols }, () => "---").join(" | ")} |`;
    sections.push(`## Sheet ${sIdx + 1}\n\n${[fmt(grid[0]), sep, ...grid.slice(1).map(fmt)].join("\n")}`);
  });
  return sections.join("\n\n");
}

/** Extract readable literal strings from uncompressed PDF text blocks (`BT ... ET`). */
export function extractPdfTextBasic(bytes: Uint8Array): string {
  const latin = new TextDecoder("latin1").decode(bytes);
  const chunks: string[] = [];
  const blocks = latin.match(/BT[\s\S]{1,16000}?ET/g) ?? [];
  for (const block of blocks) {
    const parts: string[] = [];
    for (const m of block.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g)) {
      parts.push(
        m[1]
          .replace(/\\n/g, "\n")
          .replace(/\\r/g, "")
          .replace(/\\t/g, " ")
          .replace(/\\\(/g, "(")
          .replace(/\\\)/g, ")")
          .replace(/\\\\/g, "\\"),
      );
    }
    for (const m of block.matchAll(/\[([\s\S]*?)\]\s*TJ/g)) {
      const inner = [...m[1].matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g)]
        .map((s) => s[1].replace(/\\\(/g, "(").replace(/\\\)/g, ")").replace(/\\\\/g, "\\"))
        .join("");
      if (inner.trim()) parts.push(inner);
    }
    const text = parts.join(" ").replace(/\s+/g, " ").trim();
    if (text.length >= 2) chunks.push(text);
  }
  return chunks.join("\n\n").slice(0, 120_000);
}

function htmlToMarkdown(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style>/gi, "")
    .replace(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi, "\n# $1\n")
    .replace(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi, "\n## $1\n")
    .replace(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi, "\n### $1\n")
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, "- $1\n")
    .replace(/<(?:p|div|br|tr)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Import any supported file into clean Markdown for Watchman Notes / Explainer Pages. */
export async function importDocumentFile(file: {
  name: string;
  arrayBuffer: () => Promise<ArrayBuffer>;
}): Promise<ImportedDocument> {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  const title = stemOf(file.name);
  const warnings: string[] = [];
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const utf8 = () => new TextDecoder("utf-8", { fatal: false }).decode(bytes);

  if (ext === "md" || ext === "markdown" || ext === "txt") {
    return { title, markdown: utf8(), format: ext || "text", warnings };
  }
  if (ext === "json") {
    let body = utf8();
    try {
      body = JSON.stringify(JSON.parse(body), null, 2);
    } catch {
      // keep raw
    }
    return { title, markdown: `# ${title}\n\n\`\`\`json\n${body}\n\`\`\``, format: "json", warnings };
  }
  if (ext === "csv") {
    const table = csvToMarkdownTable(utf8());
    return { title, markdown: `# ${title}\n\n${table}`, format: "csv", warnings };
  }
  if (ext === "html" || ext === "htm") {
    return { title, markdown: `# ${title}\n\n${htmlToMarkdown(utf8())}`, format: "html", warnings };
  }
  if (ext === "docx") {
    const entries = await unzipTextEntries(bytes, (n) => n === "word/document.xml");
    const docXml = entries.get("word/document.xml") ?? "";
    const text = docXml ? extractDocxMarkdown(docXml) : "";
    if (!text) warnings.push("Could not extract text from Word document.");
    return { title, markdown: text || `# ${title}\n\n_(Empty Word document)_`, format: "docx", warnings };
  }
  if (ext === "pptx") {
    const entries = await unzipTextEntries(bytes, (n) => /^ppt\/slides\/slide\d+\.xml$/i.test(n));
    const text = extractPptxMarkdown(entries);
    if (!text) warnings.push("Could not extract slides from PowerPoint file.");
    return { title, markdown: `# ${title}\n\n${text || "_(No slide text found)_"}`, format: "pptx", warnings };
  }
  if (ext === "xlsx") {
    const entries = await unzipTextEntries(
      bytes,
      (n) => n === "xl/sharedStrings.xml" || /^xl\/worksheets\/sheet\d+\.xml$/i.test(n),
    );
    const text = extractXlsxMarkdown(entries);
    if (!text) warnings.push("Could not extract cells from Excel workbook.");
    return { title, markdown: `# ${title}\n\n${text || "_(No worksheet rows found)_"}`, format: "xlsx", warnings };
  }
  if (ext === "pdf") {
    const text = extractPdfTextBasic(bytes);
    if (!text) {
      warnings.push("PDF uses compressed streams or scanned images; ask an agent with Python/OCR to extract full pages.");
    }
    return {
      title,
      markdown: text
        ? `# ${title}\n\n${text}`
        : `# ${title}\n\n> Imported PDF (${Math.round(bytes.length / 1024)} KB). Text streams were compressed or image-only — attach in chat for full agent extraction.`,
      format: "pdf",
      warnings,
    };
  }

  return { title, markdown: utf8(), format: ext || "file", warnings };
}
