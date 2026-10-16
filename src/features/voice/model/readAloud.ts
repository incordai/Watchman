import { runHarnessTextPrompt } from "../../../integrations/harness/core/registry";
import { pickTextHarness } from "../../../integrations/harness/core/textHarness";
import { HARNESS_TITLE, type HarnessId, type ToolPreview } from "../../sessions/model/session";
import { speak } from "./speech";
import { spokenApproval, spokenCard, spokenReply } from "./spokenReply";
import { loadVoicePreferences } from "./voicePreferences";

const SUMMARY_TIMEOUT_MS = 30_000;

/**
 * The voice mode (VoiceMode.tsx) is open: replies, approvals and cards are
 * spoken whether or not the owner turned reading aloud on in Settings.
 */
let voiceModeOpen = false;
export function setVoiceModeOpen(open: boolean) {
  voiceModeOpen = open;
}
const speaksReplies = () => voiceModeOpen || loadVoicePreferences().readAloud;

/** A finished reply is being summarized for speech: the voice mode shows it thinking. */
let preparing = 0;
const preparingListeners = new Set<(preparing: boolean) => void>();
function setPreparing(delta: number) {
  const was = preparing > 0;
  preparing = Math.max(0, preparing + delta);
  if (was !== preparing > 0) for (const listener of preparingListeners) listener(preparing > 0);
}
export function subscribePreparing(listener: (preparing: boolean) => void) {
  preparingListeners.add(listener);
  return () => {
    preparingListeners.delete(listener);
  };
}

function speakWithPreferences(words: string) {
  const prefs = loadVoicePreferences();
  return speak(words, {
    voiceName: prefs.speechVoice || undefined,
    lang: prefs.language || undefined,
    source: prefs.voiceSource,
    engineVoice: prefs.engineVoice,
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
  if (!speaksReplies()) return;
  setPreparing(1);
  let words: string;
  try {
    words = await spokenReply(input.reply, (prompt) =>
      runHarnessTextPrompt({
        harness: pickTextHarness(input.harness),
        cwd: input.cwd,
        prompt,
        intent: "plan",
        timeoutMs: SUMMARY_TIMEOUT_MS,
      }),
    );
  } finally {
    setPreparing(-1);
  }
  if (words) await speakWithPreferences(words);
}

/**
 * Says an approval request word for word, when the owner turned that on.
 * `proxy` is set when the memory proxy reviewed it and handed it back.
 */
export async function readApprovalAloud(
  harness: HarnessId,
  request: { title: string; preview?: ToolPreview },
  proxy?: { why?: string },
): Promise<void> {
  if (!speaksReplies()) return;
  await speakWithPreferences(spokenApproval(HARNESS_TITLE[harness] ?? harness, request, proxy));
}

/** Cards already said, so a re-render or a re-fetch does not say one twice. */
const spokenCards = new Set<string>();

/** Says an Incord decision card once, when the owner turned that on. */
export async function readCardAloud(card: {
  token: string;
  title: string;
  detail: string;
  proxyNote: string;
  pinRequired: boolean;
}): Promise<void> {
  if (!speaksReplies() || spokenCards.has(card.token)) return;
  spokenCards.add(card.token);
  await speakWithPreferences(spokenCard(card));
}
