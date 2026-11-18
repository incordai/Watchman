// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { createContext, useContext, type ReactNode } from "react";
import type { OpenFileFn } from "../../search/model/search";
import { AgentMarkdown } from "./AgentMarkdown";

/** Where a reply's file links point: the session's folder, and how to open one. */
export type AssistantTextLinks = { cwd?: string; onOpenFile?: OpenFileFn };

/**
 * Draws an assistant reply some other way than Markdown; null leaves it to
 * Markdown. The place a transcript's own reply components plug in: nothing
 * provides one at present, so every reply is Markdown. Read by `AssistantText`
 * below, which AgentTranscript.tsx's `TranscriptBlock` uses for every
 * assistant reply.
 */
export type AssistantTextRenderer = (text: string, streaming: boolean, links: AssistantTextLinks) => ReactNode | null;

export const AssistantTextContext = createContext<AssistantTextRenderer | null>(null);

export function AssistantText(props: { text: string; streaming?: boolean; cwd?: string; onOpenFile?: OpenFileFn }) {
  const render = useContext(AssistantTextContext);
  return (
    render?.(props.text, props.streaming === true, { cwd: props.cwd, onOpenFile: props.onOpenFile }) ?? (
      <AgentMarkdown {...props} />
    )
  );
}
