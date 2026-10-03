import { runHarnessTextPrompt } from "../../../integrations/harness/core/registry";
import { pickTextHarness } from "../../../integrations/harness/core/textHarness";
import { HARNESS_TITLE, type HarnessId, type ToolPreview } from "../../sessions/model/session";
import { speak } from "./speech";
import { spokenApproval, spokenReply } from "./spokenReply";
import { loadVoicePreferences } from "./voicePreferences";

const SUMMARY_TIMEOUT_MS = 30_000;

function speakWithPreferences(words: string) {
  const prefs = loadVoicePreferences();
  return speak(words, {
    voiceName: prefs.speechVoice || undefined,
    lang: prefs.language || undefined,
  });
}

/**
 * Says a finished reply out loud, when the owner turned that on. A long reply
 * is summarized by the same small, read-only helper that writes titles; the
 * full reply stays in the transcript.
 */
export async function readReplyAloud(input: {
  reply: string;
  harness: HarnessId;
  cwd: string;
}): Promise<void> {
  if (!loadVoicePreferences().readAloud) return;
  const words = await spokenReply(input.reply, (prompt) =>
    runHarnessTextPrompt({
      harness: pickTextHarness(input.harness),
      cwd: input.cwd,
      prompt,
      intent: "plan",
      timeoutMs: SUMMARY_TIMEOUT_MS,
    }),
  );
  if (words) await speakWithPreferences(words);
}

/** Says an approval request word for word, when the owner turned that on. */
export async function readApprovalAloud(
  harness: HarnessId,
  request: { title: string; preview?: ToolPreview },
): Promise<void> {
  if (!loadVoicePreferences().readAloud) return;
  await speakWithPreferences(spokenApproval(HARNESS_TITLE[harness] ?? harness, request));
}
