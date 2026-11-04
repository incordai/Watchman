/*
 * What the owner can say to voice mode itself. A command counts only when it
 * is the WHOLE utterance: "stop the server" and "don't stop" are for the agent.
 * Add a phrase here and `VoiceButton.tsx` acts on it.
 */

export type VoiceCommand = "sleep" | "wake" | "stop" | "start" | "quiet" | "approve" | "deny" | "chat" | "work" | "end" | "bye";

const PHRASES: Record<VoiceCommand, readonly string[]> = {
  sleep: ["sleep", "go to sleep", "hide", "hide yourself"],
  wake: ["wake", "wake up", "show", "show yourself", "come back"],
  stop: ["stop", "stop listening"],
  start: ["start", "start listening"],
  quiet: ["quiet", "be quiet", "stop talking", "shut up", "silence", "hush", "enough"],
  approve: ["approve", "approve it", "allow", "allow it"],
  deny: ["deny", "deny it", "reject", "reject it", "dismiss", "dont allow", "do not allow"],
  chat: ["chat mode", "personal mode"],
  work: ["work mode", "back to work"],
  end: ["end voice mode", "turn off voice mode"],
  bye: ["bye", "bye bye", "goodbye", "good bye", "bye for now", "see you", "see you later"],
};

/**
 * What each command does, in the order the hands-free popup lists them
 * (ui/VoiceButton.tsx; the owner, 2026-11-04: "so users know what works"). A
 * Record, so a new command can't be added without saying here what it does.
 */
const WHAT_IT_DOES: Record<VoiceCommand, string> = {
  stop: "Keeps listening but writes nothing. A red circle shows on the mic.",
  start: "Back to normal after stop.",
  quiet: "Stops it talking.",
  sleep: "The character walks away, and the mic stays on.",
  wake: "Brings the character back.",
  chat: "Your words go to the /btw side thread while the agent keeps working.",
  work: "Your words go to the agent again.",
  approve: "Allows what the agent is asking approval for.",
  deny: "Refuses it.",
  bye: "The character walks off and the mic closes. Tap the mic to come back.",
  end: "Closes voice mode.",
};

/** The popup's rows: the phrases to say, the two plainest of each command's, and what it does. */
export function voiceCommandGuide(): { command: VoiceCommand; say: readonly string[]; does: string }[] {
  return (Object.keys(WHAT_IT_DOES) as VoiceCommand[]).map((command) => ({
    command,
    say: PHRASES[command].slice(0, 2),
    does: WHAT_IT_DOES[command],
  }));
}

const BY_PHRASE = new Map<string, VoiceCommand>(
  (Object.entries(PHRASES) as [VoiceCommand, readonly string[]][]).flatMap(([command, phrases]) =>
    phrases.map((phrase) => [phrase, command] as const),
  ),
);

const normalise = (text: string) =>
  text
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[.,!?;:"“”()-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** The command `text` is, whole; null when it is anything else, or holds anything more. */
export function matchVoiceCommand(text: string): VoiceCommand | null {
  return BY_PHRASE.get(normalise(text)) ?? null;
}

/**
 * The microphone hears the room: a command the character itself is saying now
 * is its own voice coming back, not the owner.
 */
export function isOwnEcho(text: string, sayingNow: string): boolean {
  const said = ` ${normalise(sayingNow)} `;
  return said.trim() !== "" && said.includes(` ${normalise(text)} `);
}

/** The word hint for a command-only phrase (`prompt` on the engine's transcribe route, as dictation.ts `SEND_PROMPT`). */
export const COMMAND_PROMPT = "Start. Stop. Sleep. Wake. Quiet. Goodbye.";
