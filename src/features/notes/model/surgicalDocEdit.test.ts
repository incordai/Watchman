// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import {
  applySurgicalSectionEdit,
  buildSurgicalEscalationPrompt,
  extractSectionPatchPayload,
  haruSurgicalEditDocument,
  sliceDocumentSections,
  tryBuildSurgicalChatNotePrompt,
} from "./surgicalDocEdit";

vi.mock("../../memory/model/memoryEngine", () => ({
  fetchEngine: vi.fn(),
}));

import { fetchEngine } from "../../memory/model/memoryEngine";

const SAMPLE_MD = [
  "# Release Guide",
  "",
  "## Architecture",
  "API Gateway forwards requests to Auth and Billing.",
  "```bash",
  "# comment inside code fence must not split sections",
  "echo ok",
  "```",
  "",
  "## Authentication",
  "Tokens expire after 15 minutes.",
  "Sessions use HTTP-only cookies.",
  "",
  "## Billing",
  "Invoices run nightly at 02:00 UTC.",
].join("\n");

const SAMPLE_EXPLAINER = [
  "```explainer",
  JSON.stringify(
    {
      title: "Payments Flow",
      conclusion: "Stripe webhooks finalize invoices.",
      reasons: ["Idempotent retry key"],
      style: "technical",
      panels: [
        { id: "p-ingest", title: "Webhook Ingest", answer: "Verifies HMAC signature.", steps: [], citations: [] },
        { id: "p-ledger", title: "Ledger Posting", answer: "Writes double-entry rows.", steps: [], citations: [] },
      ],
    },
    null,
    2,
  ),
  "```",
].join("\n");

describe("surgicalDocEdit", () => {
  it("slices Markdown sections cleanly while ignoring # comments inside code fences", () => {
    const sections = sliceDocumentSections(SAMPLE_MD);
    expect(sections.map((s) => s.title)).toEqual([
      "Release Guide",
      "Architecture",
      "Authentication",
      "Billing",
    ]);
    const arch = sections.find((s) => s.title === "Architecture")!;
    expect(arch.raw).toContain("# comment inside code fence");
  });

  it("splices ONLY the target Markdown section and proves all other sections are byte-identical", () => {
    const sections = sliceDocumentSections(SAMPLE_MD);
    const auth = sections.find((s) => s.title === "Authentication")!;
    const res = applySurgicalSectionEdit({
      body: SAMPLE_MD,
      sectionId: auth.id,
      replacement: "<section_patch>\n## Authentication\nTokens expire after 5 minutes with refresh rotation.\nSessions use HTTP-only cookies.\n</section_patch>",
    });
    expect(res.ok).toBe(true);
    expect(res.guard.ok).toBe(true);
    expect(res.guard.untouchedSections).toBe(3);
    expect(res.guard.savedPct).toBeGreaterThan(50);
    expect(res.nextBody).toContain("Tokens expire after 5 minutes with refresh rotation.");
    expect(res.nextBody).toContain("Invoices run nightly at 02:00 UTC.");
    expect(res.nextBody).toContain("API Gateway forwards requests to Auth and Billing.");
  });

  it("strips accidental full-document AI dumps down to ONLY the target section", () => {
    const sections = sliceDocumentSections(SAMPLE_MD);
    const auth = sections.find((s) => s.title === "Authentication")!;
    const badFullDump = [
      "## Architecture",
      "HALLUCINATED CHANGE TO ARCHITECTURE!",
      "",
      "## Authentication",
      "Updated auth copy only.",
      "",
      "## Billing",
      "HALLUCINATED CHANGE TO BILLING!",
    ].join("\n");

    const res = applySurgicalSectionEdit({
      body: SAMPLE_MD,
      sectionId: auth.id,
      replacement: badFullDump,
    });
    expect(res.ok).toBe(true);
    expect(res.nextBody).toContain("Updated auth copy only.");
    expect(res.nextBody).not.toContain("HALLUCINATED CHANGE");
    expect(res.nextBody).toContain("API Gateway forwards requests to Auth and Billing.");
    expect(res.nextBody).toContain("Invoices run nightly at 02:00 UTC.");
  });

  it("applies unified diff patches to a single section", () => {
    const current = "## Authentication\nTokens expire after 15 minutes.\nSessions use HTTP-only cookies.";
    const diff = [
      "@@ -1,3 +1,3 @@",
      " ## Authentication",
      "-Tokens expire after 15 minutes.",
      "+Tokens expire after 10 minutes.",
      " Sessions use HTTP-only cookies.",
    ].join("\n");
    const patched = extractSectionPatchPayload(diff, current);
    expect(patched).toContain("Tokens expire after 10 minutes.");
    expect(patched).toContain("Sessions use HTTP-only cookies.");
  });

  it("patches ONLY one panel inside an ```explainer JSON page without touching other panels", () => {
    const sections = sliceDocumentSections(SAMPLE_EXPLAINER);
    expect(sections.map((s) => s.id)).toEqual(["p-ingest", "p-ledger"]);
    const res = applySurgicalSectionEdit({
      body: SAMPLE_EXPLAINER,
      sectionId: "p-ingest",
      replacement: JSON.stringify({
        id: "p-ingest",
        title: "Webhook Ingest",
        answer: "Verifies HMAC-SHA256 signature and rejects replays > 5m.",
        steps: [],
        citations: [],
      }),
    });
    expect(res.ok).toBe(true);
    expect(res.guard.untouchedSections).toBe(1);
    expect(res.nextBody).toContain("HMAC-SHA256");
    expect(res.nextBody).toContain("Writes double-entry rows.");
  });

  it("builds a scoped escalation prompt that omits untouched sections", () => {
    const sections = sliceDocumentSections(SAMPLE_MD);
    const auth = sections.find((s) => s.title === "Authentication")!;
    const prompt = buildSurgicalEscalationPrompt({
      title: "Release Guide",
      body: SAMPLE_MD,
      targetSectionId: auth.id,
      instruction: "Mention refresh token rotation",
    });
    expect(prompt).toContain("<watchman_surgical_edit");
    expect(prompt).toContain("Tokens expire after 15 minutes.");
    expect(prompt).not.toContain("Invoices run nightly at 02:00 UTC.");
  });

  it("auto-scopes partial chat note edit requests while leaving full-rewrite requests untouched", () => {
    const scoped = tryBuildSurgicalChatNotePrompt({
      title: "Release Guide",
      body: SAMPLE_MD,
      userText: "Fix the Authentication section to mention refresh rotation",
    });
    expect(scoped).not.toBeNull();
    expect(scoped!.targetTitle).toBe("Authentication");
    expect(scoped!.prompt).not.toContain("Invoices run nightly at 02:00 UTC.");

    const fullRewrite = tryBuildSurgicalChatNotePrompt({
      title: "Release Guide",
      body: SAMPLE_MD,
      userText: "Rewrite the whole doc from scratch for v2",
    });
    expect(fullRewrite).toBeNull();
  });

  it("uses local Haru for simple edits ($0) and verifies untouched sections", async () => {
    const mockedFetch = vi.mocked(fetchEngine);
    mockedFetch
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    target_section_id: "sec-billing",
                    complexity: "simple",
                    reason: "Simple time update in Billing",
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: "<section_patch>\n## Billing\nInvoices run nightly at 03:00 UTC.\n</section_patch>",
                },
              },
            ],
          }),
          { status: 200 },
        ),
      );

    const out = await haruSurgicalEditDocument({
      title: "Release Guide",
      body: SAMPLE_MD,
      instruction: "Change billing invoice run time to 03:00 UTC",
    });

    expect(out.ok).toBe(true);
    expect(out.mode).toBe("haru_local");
    expect(out.targetTitle).toBe("Billing");
    expect(out.nextBody).toContain("03:00 UTC");
    expect(out.nextBody).toContain("Tokens expire after 15 minutes.");
    expect(out.guard?.untouchedSections).toBe(3);
  });
});
