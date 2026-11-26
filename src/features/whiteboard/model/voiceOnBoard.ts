// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { characterPictures, pictureId } from "../../voice/model/characterDownloads";
import { avatarSnapshot, loadAvatarPreferences, scanAvatarFolder, voiceSources, withBundledClips } from "../../voice/model/avatar";
import { bundledVoice } from "../../voice/model/bundledVoice";
import {
  isVoiceModeOpen,
  setWhiteboardSpeechOnly,
  subscribeVoiceMode,
  voiceModeSessionId,
} from "../../voice/model/notificationSpeech";
import { sayInOrder } from "../../voice/model/readAloud";
import { speakableText } from "../../voice/model/speakable";
import { isSpeaking, subscribeSpeaking, wordsBeingSaid } from "../../voice/model/speech";
import { SPEECH_RANK, speechQueue } from "../../voice/model/speechQueue";
import { loadVoicePreferences } from "../../voice/model/voicePreferences";
import { listDir } from "../../../platform/tauri/fs";
import {
  boardVoiceTarget,
  characterName,
  createBoardVoice,
  isBoardVisible,
  mirrorWanted,
  shownBoardLink,
  subscribeBoardVisible,
  type CharacterFiles,
} from "./boardVoice";
import { isNewChatWhiteboardActive, voiceChat, whiteboardMode } from "./whiteboardMode";

/*
 * Hands-free's voice, mirrored to the whiteboard (boardVoice.ts): while the voice speaks for a chat in Whiteboard mode
 * and a board is shown, each sentence goes to the board as it is said (read every SENTENCE_POLL_MS; the same sentence
 * is sent once), and the stop goes once the voice has been quiet for STOP_AFTER_MS, so the character stays present
 * while voice mode is active on the board. Also polls `/api/voice/speech` so words written onto the board are spoken
 * while chat/coding speech stays silent (`setWhiteboardSpeechOnly`). Started once by App.tsx.
 */

const SENTENCE_POLL_MS = 250;
const STOP_AFTER_MS = 500;
const BOARD_SPEECH_POLL_MS = 350;

export type BoardVoiceDeps = {
  subscribeSpeaking: (listener: (speaking: boolean) => void) => () => void;
  wordsBeingSaid: () => string;
  voiceOpen: () => boolean;
  whiteboardOn: () => boolean;
  boardLink: () => string | null;
  character: () => Promise<{ name: string; picture: string; files?: CharacterFiles | null }>;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** Optional runtime hooks used in the desktop app (`appDeps`) for presence & reading written board items. */
  isSpeakingNow?: () => boolean;
  boardVisible?: () => boolean;
  readAloud?: () => boolean;
  subscribeContext?: (listener: () => void) => () => void;
  speakBoardText?: (text: string) => void;
  setSpeechOnly?: (on: boolean) => void;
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
    return (key !== null && whiteboardMode.isOn(key)) || isNewChatWhiteboardActive();
  },
  boardVisible: isBoardVisible,
  readAloud: () => loadVoicePreferences().readAloud,
  isSpeakingNow: isSpeaking,
  boardLink: shownBoardLink,
  subscribeContext: (listener) => {
    const offVoice = subscribeVoiceMode(listener);
    const offBoard = subscribeBoardVisible(listener);
    const offMode = whiteboardMode.subscribe(listener);
    return () => {
      offVoice();
      offBoard();
      offMode();
    };
  },
  speakBoardText: (raw) => {
    const spoken = speakableText(raw) || raw.trim();
    if (!spoken) return;
    if (isVoiceModeOpen()) void sayInOrder(spoken, SPEECH_RANK.main, true);
    else void speechQueue.say(SPEECH_RANK.main, spoken);
  },
  setSpeechOnly: setWhiteboardSpeechOnly,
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
  let boardPoll: ReturnType<typeof setInterval> | null = null;
  let speechTarget = "";
  let speechSince: number | null = null;
  // Sent to the board this run: a stop goes only after something was said there.
  let saidOnBoard = false;

  const isBoardActive = () => Boolean(deps.boardVisible?.() || deps.whiteboardOn());
  const presentWanted = () =>
    Boolean(
      deps.voiceOpen() &&
      deps.boardLink() &&
      (deps.boardVisible?.() || deps.whiteboardOn()),
    );

  const send = async (speaking: boolean) => {
    const board = deps.boardLink();
    const present = presentWanted();
    const whiteboard = deps.whiteboardOn() || Boolean(deps.boardVisible?.());
    if (!mirrorWanted({ voiceOpen: deps.voiceOpen(), whiteboard, board })) {
      if (saidOnBoard && board) {
        const who = await deps.character();
        if (await voice.update(board, { speaking: false, text: "", ...who })) saidOnBoard = false;
      }
      return;
    }
    if (!speaking && !present && !saidOnBoard) return;
    const text = speaking ? deps.wordsBeingSaid() : "";
    if (speaking && !text.trim()) return;
    const who = await deps.character();
    if (await voice.update(board!, { speaking, ...(present ? { present: true } : {}), text, ...who })) {
      saidOnBoard = speaking || present;
    }
  };

  const pollBoardSpeech = async () => {
    const board = deps.boardLink();
    const canSpeak = deps.voiceOpen() || Boolean(deps.readAloud?.());
    if (!board || !canSpeak || !isBoardActive() || !deps.speakBoardText) return;
    const target = boardVoiceTarget(board);
    if (!target) return;
    if (speechTarget !== target.endpoint) {
      speechTarget = target.endpoint;
      speechSince = null;
    }
    try {
      const url = speechSince === null ? `${target.endpoint}/speech` : `${target.endpoint}/speech?since=${speechSince}`;
      const reply = await deps.fetch(url, { headers: { "x-board-token": target.token } });
      if (!reply.ok) return;
      const body = (await reply.json()) as { seq?: number; items?: Array<{ seq?: number; text?: string }> };
      if (typeof body.seq === "number") speechSince = body.seq;
      if (Array.isArray(body.items)) {
        for (const item of body.items) {
          if (typeof item.text === "string" && item.text.trim()) deps.speakBoardText(item.text);
        }
      }
    } catch {
      // Board closed or restarting: try next tick.
    }
  };

  const syncContext = () => {
    const active = isBoardActive();
    deps.setSpeechOnly?.(active);
    const shouldPollBoard = Boolean(deps.speakBoardText && deps.boardLink() && active && (deps.voiceOpen() || deps.readAloud?.()));
    if (shouldPollBoard && boardPoll === null) {
      void pollBoardSpeech();
      boardPoll = setInterval(() => void pollBoardSpeech(), BOARD_SPEECH_POLL_MS);
    } else if (!shouldPollBoard && boardPoll !== null) {
      clearInterval(boardPoll);
      boardPoll = null;
    }
    if (deps.subscribeContext) void send(Boolean(deps.isSpeakingNow?.()));
  };

  const stopPolling = () => {
    if (poll !== null) clearInterval(poll);
    poll = null;
  };
  const offSpeaking = deps.subscribeSpeaking((speaking) => {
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
  const offContext = deps.subscribeContext?.(syncContext);
  if (deps.subscribeContext) syncContext();

  return () => {
    offSpeaking();
    offContext?.();
    stopPolling();
    if (boardPoll !== null) clearInterval(boardPoll);
    if (quiet !== null) clearTimeout(quiet);
    deps.setSpeechOnly?.(false);
  };
}
