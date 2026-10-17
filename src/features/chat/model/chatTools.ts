/*
 * Who looks things up for a chat reply: the CLI agent with its own tools, or
 * this machine's web reader (`webReader.ts`, `src-tauri/src/web_reader.rs`)
 * searching and pasting what it found into the prompt.
 *
 * Decided once per reply by `ui/ChatPage.tsx` send, from Settings › Chat
 * (`settings.ts` loadChatAgentTools). With the agent's tools, the reply runs
 * with `research` on (`TextPromptInput.research` in `harness/core/registry.ts`):
 * Claude gets WebSearch and WebFetch (`claudeText.ts` textSettings), Codex its
 * web search; agy always runs with its own tools (`antigravityText.ts`).
 * Research mode then plans with CLI workers instead of the local reader
 * (`research.ts`, which falls back to them when given no reader).
 */

export type ChatToolPlan = {
  /** Watchman's own reader searches and reads: Research's tasks and a plain reply's SEARCH lines. */
  localReader: boolean;
  /** A plain reply may answer with SEARCH lines for the local reader (`webTool.ts`). */
  webTool: boolean;
  /** The answer runs with the CLI agent's own web tools. */
  agentTools: boolean;
};

export function chatToolPlan(input: {
  /** Settings › Chat › Let the agent use its own tools. */
  agentTools: boolean;
  /** The Chat window's Research mode for this reply. */
  research: boolean;
  /** This machine has a working web reader. */
  readerInstalled: boolean;
  /**
   * The answering model has no tools and too small a prompt for search results:
   * Incord Mini on this PC (`harness/providers/local/localText.ts`).
   */
  toolless?: boolean;
}): ChatToolPlan {
  if (input.toolless) return { localReader: false, webTool: false, agentTools: false };
  const localReader = !input.agentTools && input.readerInstalled;
  return {
    localReader,
    webTool: localReader && !input.research,
    agentTools: input.agentTools,
  };
}
