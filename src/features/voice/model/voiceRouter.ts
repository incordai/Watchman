// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { matchVoiceCommand, type VoiceCommand } from "./voiceCommands";
import { loadPersonalPhrases } from "./personalPhrases";
import { loadWakeIdentity, matchWakeWord } from "./wakeWord";

/*
 * Where what the owner just said goes, in voice mode. The three states of the
 * microphone (the owner, 2026-11-04):
 *
 *   normal   heard, written in the chat box, sent;
 *   stopped  still listening, but what is heard is THROWN AWAY: not written, not
 *            sent, not to /btw, kept nowhere. Only command words are matched, so
 *            "start" can bring it back. A red circle on the mic button says so;
 *   off      the button: the microphone is really closed, and "start" can't be
 *            heard. Only the button turns it on again.
 *
 * In chat mode what is said goes to the session's /btw side thread, and never
 * reaches the chat box or the main agent's turn.
 */

export type RouterActions = {
  /** Writes into the chat box. */
  write: (text: string) => void;
  /** Sends the chat box to the agent. */
  send: () => void;
  /** Asks the side thread; false when it can't now (no finished turn to ask beside). */
  askAside: (text: string) => boolean;
  /** Runs a command; false when it doesn't apply now, and the words are ordinary speech. */
  command: (command: VoiceCommand, heard: string) => boolean;
  /** The side thread turned the question down. */
  asideRefused: () => void;
  /** Words are waiting: send them after the pause, unless more come. */
  armSend: () => void;
  /** Splits a spoken "send" off the end (dictation.ts `spokenSend`). */
  spokenSend: (text: string) => { text: string; send: boolean };
  /** True while the character is sleeping (so bare assistant name / pronunciations can wake her). */
  isSleeping?: () => boolean;
};

export class VoiceRouter {
  stopped = false;
  chat = false;
  /** What chat mode has heard and not yet asked. Only ever in memory, until it is asked or dropped. */
  private aside = "";

  constructor(private readonly actions: RouterActions) {}

  /** A phrase heard while hands-free is on. */
  heard(text: string): void {
    const command = matchVoiceCommand(text, loadPersonalPhrases());
    if (command && this.actions.command(command, text)) return;

    const sleeping = this.actions.isSleeping?.() ?? false;
    if (this.stopped || sleeping) {
      const wake = matchWakeWord(text, {
        ...loadWakeIdentity(),
        mode: "sleep",
      });
      if (wake) {
        if (this.stopped) this.actions.command("start", text);
        if (sleeping) this.actions.command("wake", text);
        if (!wake.remainder) return;
        this.deliverSpeech(wake.remainder);
        return;
      }
      if (this.stopped) return;
    }

    this.deliverSpeech(text);
  }

  private deliverSpeech(text: string): void {
    const spoken = this.actions.spokenSend(text);
    if (spoken.text) {
      if (this.chat) this.aside = this.aside ? `${this.aside} ${spoken.text}` : spoken.text;
      else this.actions.write(spoken.text);
    }
    if (spoken.send) this.sendNow();
    else if (spoken.text) this.actions.armSend();
  }

  /** The pause has passed, or "send" was said: chat mode asks the side thread, otherwise the chat box goes. */
  sendNow(): void {
    if (this.stopped) return;
    if (!this.chat) {
      this.actions.send();
      return;
    }
    const question = this.aside.trim();
    this.aside = "";
    if (question && !this.actions.askAside(question)) this.actions.asideRefused();
  }

  stop(): void {
    this.stopped = true;
    this.aside = "";
  }

  setChat(on: boolean): void {
    this.chat = on;
    this.aside = "";
  }
}
