// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Haru Surgical Document & Page Editing Guard
 *
 * Ensures AI document edits NEVER regenerate untouched sections or waste tokens:
 *   1. Deterministic section slicing (`sliceDocumentSections`) for both Markdown docs
 *      and structured ```explainer JSON pages, with per-section FNV-1a integrity hashes.
 *   2. Haru local scoper + free ($0) local section editor via `/v1/memory/llm/chat/completions`.
 *   3. Hard surgical-splice guard (`applySurgicalSectionEdit` + `verifySurgicalEditGuard`)
 *      that proves 0 bytes changed outside the target section and strips accidental full-doc dumps.
 *   4. Scoped escalation prompt builder (`buildSurgicalEscalationPrompt`) that sends ONLY
 *      a compact TOC outline + the single target section to cloud models.
 */

import { ENGINE_API } from "../../../config/engineApi";
import { fetchEngine } from "../../memory/model/memoryEngine";
import { applyUnifiedDiff } from "./widgetDiff";

export type DocumentSectionKind = "markdown-section" | "explainer-panel";

export interface DocumentSection {
  id: string;
  index: number;
  kind: DocumentSectionKind;
  title: string;
  level: number;
  /** 0-based inclusive start line in the full body (for markdown-section). */
  startLine: number;
  /** 0-based inclusive end line in the full body (for markdown-section). */
  endLine: number;
  raw: string;
  hash: string;
}

export interface SurgicalEditGuardReport {
  ok: boolean;
  reason?: string;
  targetSectionId: string;
  targetTitle: string;
  addedLines: number;
  removedLines: number;
  untouchedSections: number;
  totalSections: number;
  /** Approximate % of document characters skipped from AI regeneration. */
  savedPct: number;
}

export interface SurgicalSpliceResult {
  ok: boolean;
  nextBody: string;
  guard: SurgicalEditGuardReport;
  error?: string;
}

export interface HaruScopeDecision {
  targetSectionId: string;
  complexity: "simple" | "complex";
  reason: string;
  source: "explicit" | "haru" | "heuristic";
}

export interface HaruSurgicalEditResult {
  ok: boolean;
  mode: "haru_local" | "needs_escalation" | "error";
  targetSectionId: string;
  targetTitle: string;
  nextBody?: string;
  guard?: SurgicalEditGuardReport;
  escalationPrompt?: string;
  reason?: string;
}

const HARU_SCOPE_TIMEOUT_MS = 3_500;
const HARU_EDIT_TIMEOUT_MS = 12_000;

/** Deterministic FNV-1a 32-bit hash for fast byte-exact untouched-section verification. */
export function fnv1aHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function slugifyTitle(value: string, fallback: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36);
  return slug || fallback;
}

function findExplainerFence(body: string): {
  fullStart: number;
  fullEnd: number;
  jsonStart: number;
  jsonEnd: number;
  rawJson: string;
} | null {
  const re = /```explainer[^\n]*\r?\n([\s\S]*?)```/i;
  const m = re.exec(body);
  if (!m) return null;
  const fullStart = m.index;
  const fullEnd = m.index + m[0].length;
  const headerLen = m[0].indexOf("\n") + 1;
  const jsonStart = fullStart + headerLen;
  const jsonEnd = fullEnd - 3;
  return {
    fullStart,
    fullEnd,
    jsonStart,
    jsonEnd,
    rawJson: m[1] ?? "",
  };
}

/**
 * Deterministically slices any Note/Page body into addressable sections:
 *  - Explicit ```explainer JSON -> one section per `panels[i]`
 *  - Markdown -> preamble (if present) + one section per `#` / `##` / `###` heading,
 *    ignoring `#` lines inside fenced code blocks.
 */
export function sliceDocumentSections(body: string): DocumentSection[] {
  const normalized = body.replace(/\r\n?/g, "\n");
  const fence = findExplainerFence(normalized);
  if (fence) {
    try {
      const parsed = JSON.parse(fence.rawJson) as { panels?: unknown[] };
      if (parsed && Array.isArray(parsed.panels) && parsed.panels.length > 0) {
        return parsed.panels.map((panel, idx) => {
          const rec = (panel && typeof panel === "object" ? panel : {}) as Record<string, unknown>;
          const id =
            typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : `panel-${idx + 1}`;
          const title =
            typeof rec.title === "string" && rec.title.trim()
              ? rec.title.trim()
              : `Panel ${idx + 1}`;
          const raw = JSON.stringify(panel, null, 2);
          return {
            id,
            index: idx,
            kind: "explainer-panel",
            title,
            level: 2,
            startLine: 0,
            endLine: 0,
            raw,
            hash: fnv1aHash(raw),
          };
        });
      }
    } catch {
      // Fall through to Markdown slicing if JSON is malformed.
    }
  }

  const lines = normalized.split("\n");
  const headings: Array<{ line: number; level: number; title: string }> = [];
  let inFence = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^(#{1,3})\s+(.+?)\s*$/.exec(line);
    if (match) {
      headings.push({
        line: i,
        level: match[1].length,
        title: match[2].trim(),
      });
    }
  }

  if (headings.length === 0) {
    return [
      {
        id: "sec-0",
        index: 0,
        kind: "markdown-section",
        title: "Document",
        level: 1,
        startLine: 0,
        endLine: Math.max(0, lines.length - 1),
        raw: normalized,
        hash: fnv1aHash(normalized),
      },
    ];
  }

  const sections: DocumentSection[] = [];
  const usedIds = new Set<string>();
  const uniqueId = (base: string) => {
    let candidate = base;
    let n = 2;
    while (usedIds.has(candidate)) {
      candidate = `${base}-${n}`;
      n += 1;
    }
    usedIds.add(candidate);
    return candidate;
  };

  if (headings[0].line > 0) {
    const preRaw = lines.slice(0, headings[0].line).join("\n");
    if (preRaw.trim()) {
      sections.push({
        id: uniqueId("sec-intro"),
        index: sections.length,
        kind: "markdown-section",
        title: "Introduction",
        level: 1,
        startLine: 0,
        endLine: headings[0].line - 1,
        raw: preRaw,
        hash: fnv1aHash(preRaw),
      });
    }
  }

  for (let h = 0; h < headings.length; h += 1) {
    const cur = headings[h];
    const nextStart = h + 1 < headings.length ? headings[h + 1].line : lines.length;
    const endLine = Math.max(cur.line, nextStart - 1);
    const raw = lines.slice(cur.line, endLine + 1).join("\n");
    sections.push({
      id: uniqueId(`sec-${slugifyTitle(cur.title, String(h + 1))}`),
      index: sections.length,
      kind: "markdown-section",
      title: cur.title,
      level: cur.level,
      startLine: cur.line,
      endLine,
      raw,
      hash: fnv1aHash(raw),
    });
  }

  return sections;
}

/** Compact TOC outline sent to Haru/AI instead of full untouched sections. */
export function buildDocumentOutline(sections: DocumentSection[]): string {
  return sections
    .map((s, idx) => {
      const lines = s.kind === "markdown-section" ? ` (L${s.startLine + 1}-L${s.endLine + 1})` : "";
      return `${idx + 1}. [${s.id}] ${s.title}${lines}`;
    })
    .join("\n");
}

function computeLineDelta(before: string, after: string): { added: number; removed: number } {
  const a = before.replace(/\r\n?/g, "\n").split("\n");
  const b = after.replace(/\r\n?/g, "\n").split("\n");
  const freqA = new Map<string, number>();
  for (const line of a) freqA.set(line, (freqA.get(line) ?? 0) + 1);
  let shared = 0;
  for (const line of b) {
    const count = freqA.get(line) ?? 0;
    if (count > 0) {
      shared += 1;
      freqA.set(line, count - 1);
    }
  }
  return {
    added: Math.max(0, b.length - shared),
    removed: Math.max(0, a.length - shared),
  };
}

/**
 * Extracts clean section payload from an AI reply:
 *  - Unwraps `<section_patch ...>...</section_patch>` if present
 *  - Unwraps outer markdown fences if the whole reply was wrapped in ```markdown
 *  - Applies unified diff (`@@ -a,b +c,d @@`) against `currentRaw` if a diff was returned
 */
export function extractSectionPatchPayload(reply: string, currentRaw: string): string {
  let text = reply.replace(/\r\n?/g, "\n").trim();

  const tagMatch = /<section_patch(?:\s+[^>]*)?>\s*([\s\S]*?)\s*<\/section_patch>/i.exec(text);
  if (tagMatch?.[1]) {
    text = tagMatch[1].trim();
  }

  // Strip a single wrapping ```markdown / ```md / ```diff / ```json fence if it encloses the whole payload.
  const wrappedFence = /^```(?:markdown|md|diff|patch|json)?\s*\n([\s\S]*?)\n```$/i.exec(text);
  if (wrappedFence?.[1] && !wrappedFence[1].includes("\n```")) {
    text = wrappedFence[1].trim();
  }

  // If the AI returned a unified diff, apply it directly onto currentRaw.
  if (/^@@\s+-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@/m.test(text)) {
    const diffed = applyUnifiedDiff(currentRaw, text);
    if (diffed.ok) {
      return diffed.text;
    }
  }

  return text;
}

/**
 * Guard helper: if the AI disobeyed and dumped multiple sections from the original document,
 * isolate ONLY the matching target section block so untouched sections are NEVER duplicated.
 */
function isolateTargetMarkdownIfFullDocDump(
  candidate: string,
  target: DocumentSection,
  allSections: DocumentSection[],
): { text: string; strippedFullDocDump: boolean } {
  const otherTitles = allSections
    .filter((s) => s.id !== target.id && s.title !== "Introduction" && s.title !== "Document")
    .map((s) => s.title.toLowerCase());
  if (otherTitles.length === 0) {
    return { text: candidate, strippedFullDocDump: false };
  }

  const candidateSections = sliceDocumentSections(candidate);
  if (candidateSections.length <= 1) {
    return { text: candidate, strippedFullDocDump: false };
  }

  const leakedOther = candidateSections.some((cs) =>
    otherTitles.includes(cs.title.toLowerCase()),
  );
  if (!leakedOther) {
    return { text: candidate, strippedFullDocDump: false };
  }

  const matched = candidateSections.find(
    (cs) => cs.title.toLowerCase() === target.title.toLowerCase(),
  );
  if (matched) {
    return { text: matched.raw, strippedFullDocDump: true };
  }
  return { text: candidate, strippedFullDocDump: false };
}

/**
 * Deterministically splices ONLY `sectionId` into `body`, then runs the Surgical Edit Guard
 * to verify 0 untouched sections changed.
 */
export function applySurgicalSectionEdit(params: {
  body: string;
  sectionId: string;
  replacement: string;
}): SurgicalSpliceResult {
  const normalizedBody = params.body.replace(/\r\n?/g, "\n");
  const beforeSections = sliceDocumentSections(normalizedBody);
  const target = beforeSections.find((s) => s.id === params.sectionId);

  if (!target) {
    return {
      ok: false,
      nextBody: normalizedBody,
      error: `Target section "${params.sectionId}" not found.`,
      guard: {
        ok: false,
        reason: "Target section not found",
        targetSectionId: params.sectionId,
        targetTitle: params.sectionId,
        addedLines: 0,
        removedLines: 0,
        untouchedSections: beforeSections.length,
        totalSections: beforeSections.length,
        savedPct: 0,
      },
    };
  }

  const payload = extractSectionPatchPayload(params.replacement, target.raw);
  if (!payload.trim()) {
    return {
      ok: false,
      nextBody: normalizedBody,
      error: "Replacement content is empty.",
      guard: {
        ok: false,
        reason: "Empty replacement rejected by surgical guard",
        targetSectionId: target.id,
        targetTitle: target.title,
        addedLines: 0,
        removedLines: 0,
        untouchedSections: Math.max(0, beforeSections.length - 1),
        totalSections: beforeSections.length,
        savedPct: 0,
      },
    };
  }

  const totalChars = Math.max(1, normalizedBody.length);
  const savedPct =
    beforeSections.length > 1
      ? Math.max(0, Math.min(99, Math.round(((totalChars - target.raw.length) / totalChars) * 100)))
      : 0;

  if (target.kind === "explainer-panel") {
    const fence = findExplainerFence(normalizedBody);
    if (!fence) {
      return {
        ok: false,
        nextBody: normalizedBody,
        error: "Explainer JSON fence not found.",
        guard: {
          ok: false,
          reason: "Missing explainer JSON fence",
          targetSectionId: target.id,
          targetTitle: target.title,
          addedLines: 0,
          removedLines: 0,
          untouchedSections: Math.max(0, beforeSections.length - 1),
          totalSections: beforeSections.length,
          savedPct,
        },
      };
    }

    try {
      const docObj = JSON.parse(fence.rawJson) as { panels?: Record<string, unknown>[] };
      if (!Array.isArray(docObj.panels) || !docObj.panels[target.index]) {
        throw new Error("Panel index out of range");
      }
      const existingPanel = docObj.panels[target.index];

      // Allow either full replacement JSON for that 1 panel OR plain-text/Markdown update for `panel.answer`.
      let updatedPanel: Record<string, unknown>;
      try {
        const parsedPayload = JSON.parse(payload) as unknown;
        if (parsedPayload && typeof parsedPayload === "object" && !Array.isArray(parsedPayload)) {
          const rec = parsedPayload as Record<string, unknown>;
          // Never allow replacing the root explainer object with a full-doc dump.
          if (Array.isArray(rec.panels)) {
            const matchedPanel = (rec.panels as Record<string, unknown>[]).find(
              (p) => p?.id === target.id || p?.title === target.title,
            );
            updatedPanel = matchedPanel
              ? { ...existingPanel, ...matchedPanel, id: existingPanel.id ?? target.id }
              : { ...existingPanel };
          } else {
            updatedPanel = { ...existingPanel, ...rec, id: existingPanel.id ?? target.id };
          }
        } else {
          updatedPanel = { ...existingPanel, answer: payload };
        }
      } catch {
        updatedPanel = { ...existingPanel, answer: payload };
      }

      const nextPanels = docObj.panels.map((p, idx) => (idx === target.index ? updatedPanel : p));
      const nextJson = JSON.stringify({ ...docObj, panels: nextPanels }, null, 2);
      const nextBody =
        normalizedBody.slice(0, fence.jsonStart) +
        nextJson +
        "\n" +
        normalizedBody.slice(fence.jsonEnd);

      const delta = computeLineDelta(target.raw, JSON.stringify(updatedPanel, null, 2));
      const guard = verifySurgicalEditGuard(normalizedBody, nextBody, target.id, delta, savedPct);
      return { ok: guard.ok, nextBody: guard.ok ? nextBody : normalizedBody, guard };
    } catch (err) {
      return {
        ok: false,
        nextBody: normalizedBody,
        error: err instanceof Error ? err.message : "Failed to patch explainer panel",
        guard: {
          ok: false,
          reason: "Invalid explainer JSON patch",
          targetSectionId: target.id,
          targetTitle: target.title,
          addedLines: 0,
          removedLines: 0,
          untouchedSections: Math.max(0, beforeSections.length - 1),
          totalSections: beforeSections.length,
          savedPct,
        },
      };
    }
  }

  // Markdown section surgical splice
  const { text: isolated } = isolateTargetMarkdownIfFullDocDump(payload, target, beforeSections);
  const originalFirstLine = target.raw.split("\n")[0] ?? "";
  let finalSectionText = isolated.trimEnd();

  // If the target began with a markdown heading and the model omitted it, preserve the original heading line.
  if (/^#{1,3}\s+/.test(originalFirstLine) && !/^#{1,3}\s+/.test(finalSectionText.trimStart())) {
    finalSectionText = `${originalFirstLine}\n\n${finalSectionText.trimStart()}`;
  }

  // Preserve trailing blank line if the original section ended with one (keeps spacing clean before next heading).
  if (target.raw.endsWith("\n") && !finalSectionText.endsWith("\n")) {
    finalSectionText += "\n";
  }

  const lines = normalizedBody.split("\n");
  const beforeLines = lines.slice(0, target.startLine);
  const afterLines = lines.slice(target.endLine + 1);
  const nextBody = [...beforeLines, ...finalSectionText.split("\n"), ...afterLines].join("\n");

  const delta = computeLineDelta(target.raw, finalSectionText);
  const guard = verifySurgicalEditGuard(normalizedBody, nextBody, target.id, delta, savedPct);
  return {
    ok: guard.ok,
    nextBody: guard.ok ? nextBody : normalizedBody,
    guard,
    error: guard.ok ? undefined : guard.reason,
  };
}

/**
 * Deterministic post-edit verification: proves EVERY section except `targetSectionId`
 * has an identical FNV-1a hash (0 bytes altered outside target).
 */
export function verifySurgicalEditGuard(
  beforeBody: string,
  afterBody: string,
  targetSectionId: string,
  delta?: { added: number; removed: number },
  savedPct = 0,
): SurgicalEditGuardReport {
  const before = sliceDocumentSections(beforeBody);
  const after = sliceDocumentSections(afterBody);
  const target = before.find((s) => s.id === targetSectionId);
  const targetTitle = target?.title ?? targetSectionId;

  const afterById = new Map(after.map((s) => [s.id, s]));
  let untouchedCount = 0;
  const tampered: string[] = [];

  for (const sec of before) {
    if (sec.id === targetSectionId) continue;
    const match = afterById.get(sec.id);
    if (!match || match.hash !== sec.hash) {
      tampered.push(sec.title);
    } else {
      untouchedCount += 1;
    }
  }

  const computedDelta = delta ?? computeLineDelta(beforeBody, afterBody);
  if (tampered.length > 0) {
    return {
      ok: false,
      reason: `Surgical guard blocked edit: untouched section(s) changed (${tampered.join(", ")}).`,
      targetSectionId,
      targetTitle,
      addedLines: computedDelta.added,
      removedLines: computedDelta.removed,
      untouchedSections: untouchedCount,
      totalSections: before.length,
      savedPct,
    };
  }

  return {
    ok: true,
    targetSectionId,
    targetTitle,
    addedLines: computedDelta.added,
    removedLines: computedDelta.removed,
    untouchedSections: untouchedCount,
    totalSections: before.length,
    savedPct,
  };
}

const COMPLEX_EDIT_CUES =
  /\b(diagram|mermaid|architecture|erd|sequence|widget|html|javascript|chart|svg|codebase|refactor|benchmark|research|compare|citations?|json|schema)\b/i;

/** Deterministic fallback classifier when Haru is offline or slow. */
export function heuristicScopeSection(
  sections: DocumentSection[],
  instruction: string,
  explicitSectionId?: string,
): HaruScopeDecision {
  const complexity: "simple" | "complex" =
    COMPLEX_EDIT_CUES.test(instruction) || instruction.length > 260 ? "complex" : "simple";

  if (explicitSectionId) {
    const found = sections.find((s) => s.id === explicitSectionId);
    if (found) {
      return {
        targetSectionId: found.id,
        complexity,
        reason: `Scoped explicitly to "${found.title}"`,
        source: "explicit",
      };
    }
  }

  const lower = instruction.toLowerCase();
  // Match explicit "section 2" / "panel 3" / "part 2"
  const numMatch = /\b(?:section|panel|part)\s+#?(\d+)\b/i.exec(lower);
  if (numMatch) {
    const idx = Number.parseInt(numMatch[1], 10) - 1;
    if (idx >= 0 && idx < sections.length) {
      return {
        targetSectionId: sections[idx].id,
        complexity,
        reason: `Matched explicit section #${idx + 1} ("${sections[idx].title}")`,
        source: "heuristic",
      };
    }
  }

  // Token overlap against section titles & first 180 chars
  const tokens = lower.split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
  let best = sections[0];
  let bestScore = -1;
  for (const sec of sections) {
    const titleLower = sec.title.toLowerCase();
    const previewLower = sec.raw.slice(0, 220).toLowerCase();
    let score = 0;
    for (const tok of tokens) {
      if (titleLower.includes(tok)) score += 3;
      else if (previewLower.includes(tok)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = sec;
    }
  }

  return {
    targetSectionId: best?.id ?? "sec-0",
    complexity,
    reason: best ? `Matched section "${best.title}"` : "Defaulted to first section",
    source: "heuristic",
  };
}

async function callLocalHaru(
  system: string,
  user: string,
  maxTokens: number,
  timeoutMs: number,
): Promise<string | null> {
  try {
    const response = await fetchEngine(ENGINE_API.llm.chatCompletions, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        max_tokens: maxTokens,
        temperature: 0.15,
        stream: false,
      }),
      timeoutMs,
    });
    if (!response.ok) return null;
    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      text?: string;
    };
    const content = data?.choices?.[0]?.message?.content ?? data?.text ?? "";
    return content.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Ask local Haru (with deterministic fallback) which single section the user wants to edit
 * and whether Haru can handle it locally for $0 (`simple`) or should escalate (`complex`).
 */
export async function haruScopeDocumentEdit(params: {
  body: string;
  instruction: string;
  explicitSectionId?: string;
}): Promise<HaruScopeDecision> {
  const sections = sliceDocumentSections(params.body);
  const fallback = heuristicScopeSection(sections, params.instruction, params.explicitSectionId);

  if (sections.length === 0) return fallback;

  const outline = buildDocumentOutline(sections);
  const system = [
    "You are Haru, the surgical document edit scoper.",
    "Pick the ONE section id that the user wants to edit, and classify complexity:",
    '- "simple": wording fix, typo, tone, shorten/expand, add/edit bullets or rows, clarify text.',
    '- "complex": new architecture diagram, HTML widget code, deep repo analysis, or multi-step technical redesign.',
    'Reply ONLY with JSON: {"target_section_id":"...","complexity":"simple"|"complex","reason":"short reason"}',
  ].join(" ");

  const user = [
    params.explicitSectionId ? `EXPLICIT_TARGET_ID: ${params.explicitSectionId}` : "",
    `DOCUMENT_OUTLINE:\n${outline}`,
    `USER_EDIT_INSTRUCTION:\n${params.instruction.trim()}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const raw = await callLocalHaru(system, user, 96, HARU_SCOPE_TIMEOUT_MS);
  if (!raw) return fallback;

  const jsonMatch = /\{[\s\S]*\}/.exec(raw);
  if (!jsonMatch) return fallback;
  try {
    const parsed = JSON.parse(jsonMatch[0]) as {
      target_section_id?: unknown;
      complexity?: unknown;
      reason?: unknown;
    };
    const chosenId =
      params.explicitSectionId && sections.some((s) => s.id === params.explicitSectionId)
        ? params.explicitSectionId
        : typeof parsed.target_section_id === "string" &&
            sections.some((s) => s.id === parsed.target_section_id)
          ? parsed.target_section_id
          : fallback.targetSectionId;
    const complexity =
      parsed.complexity === "complex" || parsed.complexity === "simple"
        ? parsed.complexity
        : fallback.complexity;
    return {
      targetSectionId: chosenId,
      complexity,
      reason: typeof parsed.reason === "string" && parsed.reason.trim() ? parsed.reason.trim() : fallback.reason,
      source: params.explicitSectionId ? "explicit" : "haru",
    };
  } catch {
    return fallback;
  }
}

/**
 * Builds a token-minimal, patch-only escalation prompt for a cloud AI model (Claude/Codex/etc.):
 * sends ONLY the compact TOC outline (read-only) + the single target section — NEVER untouched sections.
 */
export function buildSurgicalEscalationPrompt(params: {
  title: string;
  body: string;
  targetSectionId: string;
  instruction: string;
}): string {
  const sections = sliceDocumentSections(params.body);
  const target = sections.find((s) => s.id === params.targetSectionId) ?? sections[0];
  const outline = buildDocumentOutline(sections);
  if (!target) {
    return `Edit "${params.title}": ${params.instruction.trim()}`;
  }

  const savedChars = Math.max(0, params.body.length - target.raw.length);
  const formatHint =
    target.kind === "explainer-panel"
      ? "Return ONLY the updated JSON object for this single panel (or a unified diff against it) inside <section_patch>...</section_patch>."
      : "Return ONLY the updated Markdown for this single section (starting with its heading) or a unified diff inside <section_patch>...</section_patch>.";

  return [
    `<watchman_surgical_edit section_id="${target.id}" doc_title="${params.title.replace(/"/g, "'")}">`,
    `SURGICAL EDIT RULE (ENFORCED BY WATCHMAN/HARU):`,
    `- Edit ONLY section [${target.id}] "${target.title}".`,
    `- Do NOT regenerate, repeat, or alter any other section (${sections.length - 1} untouched sections omitted, saving ~${savedChars} chars).`,
    `- ${formatHint}`,
    ``,
    `READ-ONLY DOCUMENT OUTLINE (context only — DO NOT output these other sections):`,
    outline,
    ``,
    `CURRENT TARGET SECTION [${target.id}]:`,
    target.raw,
    ``,
    `USER EDIT REQUEST:`,
    params.instruction.trim(),
    `</watchman_surgical_edit>`,
  ].join("\n");
}

/**
 * End-to-end Haru Surgical Section Edit:
 *  1. Scopes to the exact target section (explicit click or Haru scoper).
 *  2. If `forceLocal` or `complexity === "simple"`, runs local Haru on ONLY that section
 *     with a tight `max_tokens` budget and validates via `applySurgicalSectionEdit` + guard.
 *  3. If `complexity === "complex"` (and not `forceLocal`) or Haru is offline, returns a
 *     token-minimal `escalationPrompt` containing ONLY the 1 target section + TOC.
 */
export async function haruSurgicalEditDocument(params: {
  title: string;
  body: string;
  instruction: string;
  explicitSectionId?: string;
  forceLocal?: boolean;
}): Promise<HaruSurgicalEditResult> {
  const sections = sliceDocumentSections(params.body);
  if (sections.length === 0) {
    return {
      ok: false,
      mode: "error",
      targetSectionId: "sec-0",
      targetTitle: "Document",
      reason: "Document is empty.",
    };
  }

  const scope = await haruScopeDocumentEdit({
    body: params.body,
    instruction: params.instruction,
    explicitSectionId: params.explicitSectionId,
  });
  const target = sections.find((s) => s.id === scope.targetSectionId) ?? sections[0];
  const escalationPrompt = buildSurgicalEscalationPrompt({
    title: params.title,
    body: params.body,
    targetSectionId: target.id,
    instruction: params.instruction,
  });

  if (scope.complexity === "complex" && !params.forceLocal) {
    return {
      ok: true,
      mode: "needs_escalation",
      targetSectionId: target.id,
      targetTitle: target.title,
      escalationPrompt,
      reason: `Haru scoped this complex edit to "${target.title}" only (other ${Math.max(0, sections.length - 1)} sections excluded).`,
    };
  }

  const outline = buildDocumentOutline(sections);
  const system =
    target.kind === "explainer-panel"
      ? [
          "You are Haru, a surgical document editor.",
          "Update ONLY the single JSON panel below according to USER_EDIT_INSTRUCTION.",
          "Keep the same `id` and preserve unaffected fields (`citations`, `diagram`, `steps`) unless asked to change them.",
          "Output ONLY the updated JSON object for this one panel wrapped in <section_patch>...</section_patch>. Never output other panels.",
        ].join(" ")
      : [
          "You are Haru, a surgical document editor.",
          "Update ONLY the single Markdown section below according to USER_EDIT_INSTRUCTION.",
          "Keep its heading level and unaffected details intact.",
          "Output ONLY the updated target section wrapped in <section_patch>...</section_patch>. NEVER repeat any other section of the document.",
        ].join(" ");

  const user = [
    `DOCUMENT_TITLE: ${params.title}`,
    `READ_ONLY_OUTLINE:\n${outline}`,
    `TARGET_SECTION [${target.id}]:\n${target.raw}`,
    `USER_EDIT_INSTRUCTION:\n${params.instruction.trim()}`,
  ].join("\n\n");

  // Hard output token cap proportional to the target section so Haru cannot dump the whole doc.
  const maxTokens = Math.min(900, Math.max(180, Math.ceil((target.raw.length / 3) * 1.6)));
  const reply = await callLocalHaru(system, user, maxTokens, HARU_EDIT_TIMEOUT_MS);

  if (!reply) {
    return {
      ok: true,
      mode: "needs_escalation",
      targetSectionId: target.id,
      targetTitle: target.title,
      escalationPrompt,
      reason: `Local Haru unavailable — prepared a surgical single-section prompt for "${target.title}".`,
    };
  }

  const spliced = applySurgicalSectionEdit({
    body: params.body,
    sectionId: target.id,
    replacement: reply,
  });

  if (!spliced.ok) {
    return {
      ok: true,
      mode: "needs_escalation",
      targetSectionId: target.id,
      targetTitle: target.title,
      escalationPrompt,
      reason: spliced.error ?? "Surgical guard rejected local draft; ready for scoped escalation.",
    };
  }

  return {
    ok: true,
    mode: "haru_local",
    targetSectionId: target.id,
    targetTitle: target.title,
    nextBody: spliced.nextBody,
    guard: spliced.guard,
    escalationPrompt,
    reason: `Edited "${target.title}" locally via Haru ($0 · ${spliced.guard.untouchedSections} untouched section(s) verified).`,
  };
}

/**
 * Heuristic check for whether a user's Chat message referencing a multi-section Note
 * is asking for a partial/targeted edit rather than a full-document rewrite.
 */
const FULL_REWRITE_CUES =
  /\b(entire|whole|full\s+doc|from\s+scratch|rewrite\s+(?:the\s+)?(?:whole|entire|all)|regenerate\s+all)\b/i;
const PARTIAL_EDIT_CUES =
  /\b(edit|fix|update|change|revise|tweak|shorten|expand|replace|correct|add\s+to|remove\s+from|rewrite)\b/i;

/**
 * When a user sends a multi-section Note to Chat with a targeted edit request,
 * returns a surgical-scoped prompt (TOC + matched section only) instead of dumping
 * the full note body; returns `null` when the full note should be passed as-is.
 */
export function tryBuildSurgicalChatNotePrompt(params: {
  title: string;
  body: string;
  userText: string;
}): { prompt: string; targetSectionId: string; targetTitle: string; savedPct: number } | null {
  const sections = sliceDocumentSections(params.body);
  if (sections.length < 2) return null;
  if (FULL_REWRITE_CUES.test(params.userText)) return null;
  if (!PARTIAL_EDIT_CUES.test(params.userText)) return null;

  // Require a meaningful match against a specific section (number or title/preview token).
  const lower = params.userText.toLowerCase();
  const explicitNum = /\b(?:section|panel|part)\s+#?(\d+)\b/i.test(lower);
  const scope = heuristicScopeSection(sections, params.userText);
  const target = sections.find((s) => s.id === scope.targetSectionId);
  if (!target) return null;

  const titleWords = target.title
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);
  const titleMatched = titleWords.some((w) => lower.includes(w));
  if (!explicitNum && !titleMatched) return null;

  const totalChars = Math.max(1, params.body.length);
  const savedPct = Math.max(
    0,
    Math.min(99, Math.round(((totalChars - target.raw.length) / totalChars) * 100)),
  );
  if (savedPct < 20) return null;

  return {
    prompt: buildSurgicalEscalationPrompt({
      title: params.title,
      body: params.body,
      targetSectionId: target.id,
      instruction: params.userText,
    }),
    targetSectionId: target.id,
    targetTitle: target.title,
    savedPct,
  };
}
