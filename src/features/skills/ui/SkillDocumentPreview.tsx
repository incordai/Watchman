// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { MarkdownDocumentPreview } from "../../sessions/ui/MarkdownDocumentPreview";

/** Keep the skill's YAML header readable without interpreting it as Markdown. */
export function SkillDocumentPreview({ text }: { text: string }) {
  return <MarkdownDocumentPreview text={text} metadataLabel="Skill metadata" />;
}
