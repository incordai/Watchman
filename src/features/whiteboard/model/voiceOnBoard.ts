// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { characterPictures, pictureId } from "../../voice/model/characterDownloads";
import { avatarSnapshot, loadAvatarPreferences, scanAvatarFolder, voiceSources, withBundledClips } from "../../voice/model/avatar";
import { bundledVoice } from "../../voice/model/bundledVoice";
import { isVoiceModeOpen, voiceModeSessionId } from "../../voice/model/notificationSpeech";
import { subscribeSpeaking, wordsBeingSaid } from "../../voice/model/speech";
import { listDir } from "../../../platform/tauri/fs";
import { characterName, createBoardVoice, mirrorWanted, shownBoardLink, type CharacterFiles } from "./boardVoice";
import { voiceChat, whiteboardMode } from "./whiteboardMode";

/*
 * Hands-free's voice, mirrored to the whiteboard (boardVoice.ts): while the voice speaks for a chat in Whiteboard mode
 * and a board is shown, each sentence goes to the board as it is said (read every SENTENCE_POLL_MS; the same sentence
 * is sent once), and the stop goes once the voice has been quiet for STOP_AFTER_MS, so the character does not blink
 * out between two sentences. Started once by App.tsx.
 */

const SENTENCE_POLL_MS = 250;
const STOP_AFTER_MS = 500;

export type BoardVoiceDeps = {
  subscribeSpeaking: (listener: (speaking: boolean) => void) => () => void;
  wordsBeingSaid: () => string;
  voiceOpen: () => boolean;
  whiteboardOn: () => boolean;
  boardLink: () => string | null;
  character: () => Promise<{ name: string; picture: string; files?: CharacterFiles | null }>;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
};

/**
 * The files voice mode draws its character from (ui/avatar/VoiceAvatar.tsx `useVroidCharacter`, vrmLoad.ts
 * `findClips`): the chosen .vrm or the shipped one, and the owner's clips with the shipped ones; null for the blob.
 * Looked up once per choice in Settings › Voice (it is asked every sentence).
 */
let filesFor: { key: string; files: Promise<CharacterFiles | null> } | null = null;
function characterFiles(): Promise<CharacterFiles | null> {
  const key = avatarSnapshot();
  if (filesFor?.key !== key) {
    const find = async (): Promise<CharacterFiles | null> => {
      const sources = voiceSources(loadAvatarPreferences(), await bundledVoice());
      if (!sources) return null;
      const found = await Promise.all(sources.folders.map((folder) => scanAvatarFolder(folder, listDir)));
      return { character: sources.character, clips: withBundledClips([...found.flat(), ...sources.files], sources.bundledClips) };
    };
    filesFor = { key, files: find().catch(() => null) };
  }
  return filesFor.files;
}

/** The app's own: Watchman's voice, its Whiteboard mode switches, the board it shows, the chosen character. */
const appDeps = (): BoardVoiceDeps => ({
  subscribeSpeaking,
  wordsBeingSaid,
  voiceOpen: isVoiceModeOpen,
  whiteboardOn: () => {
    const key = voiceChat(voiceModeSessionId());
    return key !== null && whiteboardMode.isOn(key);
  },
  boardLink: shownBoardLink,
  character: async () => {
    const preferences = loadAvatarPreferences();
    const pictures = preferences.kind === "blob" ? {} : await characterPictures();
    return { name: characterName(preferences), picture: pictures[pictureId(preferences.character)] ?? "", files: await characterFiles() };
  },
  fetch: (url, init) => fetch(url, init),
});

/** Starts the mirror; returns its stop. */
export function startBoardVoice(deps: BoardVoiceDeps = appDeps()): () => void {
  const voice = createBoardVoice({ fetch: deps.fetch });
  let poll: ReturnType<typeof setInterval> | null = null;
  let quiet: ReturnType<typeof setTimeout> | null = null;
  // Sent to the board this run: a stop goes only after something was said there.
  let saidOnBoard = false;
  const send = async (speaking: boolean) => {
    const board = deps.boardLink();
    if (!mirrorWanted({ voiceOpen: deps.voiceOpen(), whiteboard: deps.whiteboardOn(), board })) return;
    if (!speaking && !saidOnBoard) return;
    const text = speaking ? deps.wordsBeingSaid() : "";
    if (speaking && !text.trim()) return;
    const who = await deps.character();
    if (await voice.update(board!, { speaking, text, ...who })) saidOnBoard = speaking;
  };
  const stopPolling = () => {
    if (poll !== null) clearInterval(poll);
    poll = null;
  };
  const off = deps.subscribeSpeaking((speaking) => {
    if (speaking) {
      if (quiet !== null) clearTimeout(quiet);
      quiet = null;
      void send(true);
      if (poll === null) poll = setInterval(() => void send(true), SENTENCE_POLL_MS);
      return;
    }
    stopPolling();
    if (quiet !== null) clearTimeout(quiet);
    quiet = setTimeout(() => {
      quiet = null;
      void send(false);
    }, STOP_AFTER_MS);
  });
  return () => {
    off();
    stopPolling();
    if (quiet !== null) clearTimeout(quiet);
  };
}
