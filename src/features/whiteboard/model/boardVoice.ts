// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { isBoardLink } from "../../browser/model/boardLook";

/*
 * THE VOICE CHARACTER ON THE WHITEBOARD (the owner, 2026-11-17: "the character with voice in hands-free is also
 * visible on the whiteboard"). The board is a page in a child webview, which Watchman's own drawing can never cover
 * (shared/lib/nativeOverlay.ts), so the board page draws the character itself: while hands-free speaks for a chat in
 * Whiteboard mode (whiteboardMode.ts), Watchman posts to the board's `/api/voice` what is being said, the
 * character's name and, once per character and board, its picture (the `data:` picture Settings › Voice shows,
 * voice/model/characterDownloads.ts). The board passes it to its pages (debug-board-server/scripts/lib/board-api.js
 * `/api/voice`, which takes only Watchman's own origins and the board's token; page/voice.mjs draws it).
 *
 * The board's link, with its token in the hash, is the one Watchman shows in the board's tab
 * (browser/ui/BrowserTabView.tsx calls `rememberBoardLink`). Started by `startBoardVoice` (voiceOnBoard.ts).
 */

export type BoardVoiceTarget = { endpoint: string; token: string };
/** The files voice mode draws the character from, by path on this computer: the .vrm and its .vrma clips. */
export type CharacterFiles = { character: string; clips: string[] };
export type BoardVoiceState = {
  speaking: boolean;
  /** Keep the character standing on the board even between sentences while hands-free is active. */
  present?: boolean;
  text: string;
  name: string;
  picture: string;
  /**
   * The same 3-D character as voice mode (the owner, 2026-11-17): the board serves these very files to its page,
   * which draws them with voice mode's own code (whiteboard/board/boardCharacter.ts). Sent once per board and
   * character; none for the blob.
   */
  files?: CharacterFiles | null;
};

/** The most clips the board takes (debug-board-server/scripts/lib/board-voice.js VOICE_FILE_LIMITS.clips). */
export const BOARD_CLIPS_MAX = 120;

/** The longest sentence sent; the board shows it as a subtitle. */
export const VOICE_TEXT_MAX = 400;
/** A picture the board takes: a small image as a `data:` URL. */
const PICTURE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;
const PICTURE_MAX = 700_000;
const BUILT_IN_NAME = "Rin";

/** The board's voice address and token for a board link, or null for any other link. */
export function boardVoiceTarget(url: string): BoardVoiceTarget | null {
  if (!isBoardLink(url)) return null;
  const parsed = new URL(url);
  const token = new URLSearchParams(parsed.hash.slice(1)).get("t");
  if (!token) return null;
  return { endpoint: `${parsed.origin}/api/voice`, token };
}

/** The chosen character's name: the built-in one's, a downloaded one's from its file name, none for the blob. */
export function characterName(preferences: { kind: string; character: string }): string {
  if (preferences.kind === "blob") return "";
  if (!preferences.character) return BUILT_IN_NAME;
  const file = preferences.character.split(/[\\/]/).pop() ?? "";
  return file
    .replace(/\.vrm$/i, "")
    .split(/[-_ ]+/)
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(" ");
}

/** Whether the board should show the voice now: hands-free open, its chat in Whiteboard mode, a board shown. */
export function mirrorWanted(now: { voiceOpen: boolean; whiteboard: boolean; board: string | null }): boolean {
  return now.voiceOpen && now.whiteboard && now.board !== null && boardVoiceTarget(now.board) !== null;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Sends the voice's state to a board: each change once, the picture once per board and character. `update`
 * resolves true when the board took it, false when it did not answer (a board that is closed is not an error).
 */
export function createBoardVoice({ fetch }: { fetch: Fetch }) {
  let lastSent = "";
  let pictureSentTo = "";
  let filesSentTo = "";
  return {
    async update(boardLink: string, state: BoardVoiceState): Promise<boolean> {
      const target = boardVoiceTarget(boardLink);
      if (!target) return false;
      const body: Record<string, unknown> = {
        speaking: state.speaking,
        text: state.text.trim().slice(0, VOICE_TEXT_MAX),
        name: state.name.slice(0, 40),
      };
      if (state.present === true) body.present = true;
      const picture = PICTURE.test(state.picture) && state.picture.length <= PICTURE_MAX ? state.picture : "";
      const pictureKey = `${target.endpoint}|${picture}`;
      const files = state.files?.character ? { character: state.files.character, clips: state.files.clips.slice(0, BOARD_CLIPS_MAX) } : null;
      const filesKey = files ? `${target.endpoint}|${JSON.stringify(files)}` : filesSentTo;
      const key = `${target.endpoint}|${JSON.stringify(body)}`;
      if (key === lastSent && pictureSentTo === pictureKey && filesSentTo === filesKey) return true;
      if (picture && pictureSentTo !== pictureKey) body.picture = picture;
      if (files && filesSentTo !== filesKey) Object.assign(body, files);
      try {
        const reply = await fetch(target.endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", "x-board-token": target.token },
          body: JSON.stringify(body),
        });
        if (!reply.ok) return false;
        lastSent = key;
        if (body.picture) pictureSentTo = pictureKey;
        if (body.character) filesSentTo = filesKey;
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** The link of the board Watchman shows now, with its token; null before one is shown. */
let boardLink: string | null = null;
const visibleBoards = new Set<string>();
const boardVisibilityListeners = new Set<() => void>();

export function rememberBoardLink(url: string): void {
  if (boardVoiceTarget(url)) boardLink = url;
}

/** Tracks whether a whiteboard tab showing `url` is currently open and visible on screen. */
export function setBoardVisible(url: string, visible: boolean): void {
  if (!boardVoiceTarget(url)) return;
  const changed = visible ? !visibleBoards.has(url) : visibleBoards.has(url);
  if (visible) {
    boardLink = url;
    visibleBoards.add(url);
  } else {
    visibleBoards.delete(url);
  }
  if (changed) for (const listener of boardVisibilityListeners) listener();
}

export const isBoardVisible = (): boolean => visibleBoards.size > 0;
export function subscribeBoardVisible(listener: () => void): () => void {
  boardVisibilityListeners.add(listener);
  return () => {
    boardVisibilityListeners.delete(listener);
  };
}

export const shownBoardLink = (): string | null => {
  for (const url of visibleBoards) return url;
  return boardLink;
};
