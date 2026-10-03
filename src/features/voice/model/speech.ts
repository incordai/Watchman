/*
 * Speaking replies with the system's own voices (the WebView's speech
 * synthesis): offline, nothing to download. A TTS model can replace this
 * behind the same `speak`/`stopSpeaking` if these voices are not good enough.
 */

const listeners = new Set<(speaking: boolean) => void>();
let run = 0;
let speaking = false;

function setSpeaking(next: boolean) {
  if (speaking === next) return;
  speaking = next;
  for (const listener of listeners) listener(next);
}

function synth(): SpeechSynthesis | null {
  return typeof window !== "undefined" && "speechSynthesis" in window ? window.speechSynthesis : null;
}

export const speechAvailable = () => synth() !== null;

/** The voices this machine can speak with, by name. */
export function speechVoices(): string[] {
  return synth()?.getVoices().map((voice) => voice.name) ?? [];
}

/**
 * Long text is spoken a sentence group at a time: one very long utterance can
 * stop part-way in Chromium-based views, and short ones stop at once on
 * `stopSpeaking`.
 */
export function speechChunks(text: string, maxChars = 200): string[] {
  const sentences = text.match(/[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$/g) ?? [text];
  const chunks: string[] = [];
  let current = "";
  for (const raw of sentences) {
    const sentence = raw.trim();
    if (!sentence) continue;
    if (current && current.length + sentence.length + 1 > maxChars) {
      chunks.push(current);
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/**
 * Speaks `text`, replacing anything already being said. Resolves when it has
 * been said or was stopped; never rejects.
 */
export function speak(
  text: string,
  options: { voiceName?: string; lang?: string } = {},
): Promise<void> {
  const engine = synth();
  stopSpeaking();
  const chunks = speechChunks(text);
  if (!engine || chunks.length === 0) return Promise.resolve();
  const mine = ++run;
  const voice = options.voiceName
    ? engine.getVoices().find((candidate) => candidate.name === options.voiceName)
    : undefined;
  setSpeaking(true);
  return new Promise<void>((resolve) => {
    let left = chunks.length;
    const finish = () => {
      if (run === mine) setSpeaking(false);
      resolve();
    };
    for (const chunk of chunks) {
      const utterance = new SpeechSynthesisUtterance(chunk);
      if (voice) utterance.voice = voice;
      if (options.lang) utterance.lang = options.lang;
      const done = () => {
        left -= 1;
        if (run !== mine || left === 0) finish();
      };
      utterance.onend = done;
      utterance.onerror = done;
      engine.speak(utterance);
    }
  });
}

/** Stops speaking at once (the user started talking, or pressed stop). */
export function stopSpeaking() {
  run += 1;
  synth()?.cancel();
  setSpeaking(false);
}

export const isSpeaking = () => speaking;

export function subscribeSpeaking(listener: (speaking: boolean) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
