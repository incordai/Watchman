import { createContext, useContext, type ReactNode } from "react";
import type { OpenFileFn } from "../../search/model/search";
import { AgentMarkdown } from "./AgentMarkdown";

/**
 * Draws an assistant reply some other way than Markdown; null leaves it to
 * Markdown. Provided by chat/ui/ChatPage.tsx (interactive replies) around its
 * transcript; read by `AssistantText` below, which AgentTranscript.tsx's
 * `TranscriptBlock` uses for every assistant reply. Coding sessions provide
 * none, so their replies are always Markdown.
 */
export type AssistantTextRenderer = (text: string, streaming: boolean) => ReactNode | null;

export const AssistantTextContext = createContext<AssistantTextRenderer | null>(null);

export function AssistantText(props: { text: string; streaming?: boolean; cwd?: string; onOpenFile?: OpenFileFn }) {
  const render = useContext(AssistantTextContext);
  return render?.(props.text, props.streaming === true) ?? <AgentMarkdown {...props} />;
}
