import {
  buildThreadTitlePrompt,
  parseGeneratedSessionTitle,
  type GeneratedSessionTitle,
} from "../../../../features/sessions/model/sessionTitle";
import { runGrokTextPrompt } from "./grokText";

const TITLE_TIMEOUT_MS = 45_000;

/**
 * A session's title from its first message. Called through
 * `generateHarnessTitle` (registry.ts) from `useSubmitSession`;
 * runs `runGrokTextPrompt` on `model`, the background model chosen in
 * Settings (`backgroundModel.ts`), or Grok's quick model when none is.
 */
export async function generateGrokSessionTitle(input: {
  sessionId: string;
  cwd: string;
  message: string;
  model?: string;
}): Promise<GeneratedSessionTitle | null> {
  try {
    const output = await runGrokTextPrompt({
      cwd: input.cwd,
      model: input.model,
      prompt: buildThreadTitlePrompt(input.message),
      timeoutMs: TITLE_TIMEOUT_MS,
    });
    return parseGeneratedSessionTitle(output, input.message);
  } catch (error) {
    console.debug("[watchman] session title", error);
    return null;
  }
}
