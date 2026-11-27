// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { CHAT_ID_PREFIX, USER_CHAT, type MemoryScope } from "./chatMemory";
import { CHAT_STORE_KEY } from "./chatStore";

/**
 * What a chat page talks within: where its chats are listed on this machine,
 * which part of memory its turns are saved to, and which parts a reply draws
 * on. The Chat window is one scope; each agent, and each company and
 * department, is another — same page, memory kept apart.
 */
export interface ChatScope {
  /** The local chat index key (chatStore). */
  storeKey: string;
  /** Every conversation id in this scope starts with it, so memory's chats can be told apart. */
  idPrefix: string;
  /**
   * Where turns are saved. Null while an agent or company has no engine id
   * yet: its turns wait, unsaved, rather than land where its reads never look.
   */
  save: MemoryScope | null;
  /** What a reply recalls; several parts are searched and merged. */
  recall: readonly MemoryScope[];
  /** Put ahead of every reply: who is answering and how. */
  instructions?: string;
  /** Names the scope in error cards, e.g. `chat`, `agent:…`. */
  errorKey: string;
  heading: string;
  blurb: string;
  placeholder: string;
  /** The Chat window's own extras: the workspace switcher and the + menu (Proxy). */
  chatWindow: boolean;
}

export const CHAT_WINDOW_SCOPE: ChatScope = {
  storeKey: CHAT_STORE_KEY,
  idPrefix: CHAT_ID_PREFIX,
  save: USER_CHAT,
  recall: [USER_CHAT],
  errorKey: "chat",
  heading: "What can I help with?",
  blurb:
    "A plain chat, apart from your projects. Everything you say here is kept in your chat memory, so later chats can draw on it.",
  placeholder: "Message the assistant…",
  chatWindow: true,
};

export const DESIGN_STORE_KEY = "design";
export const DESIGN_ID_PREFIX = "wdesign-";

export const DESIGN_WINDOW_SCOPE: ChatScope = {
  storeKey: DESIGN_STORE_KEY,
  idPrefix: DESIGN_ID_PREFIX,
  save: USER_CHAT,
  recall: [USER_CHAT],
  instructions:
    "You are the user's Design Studio partner inside Watchman's Design page. " +
    "You collaborate on visual creation across Image (Mascot, Create Image, Character, Influencer, Edit Image), " +
    "Video (Cinematic, Marketing Ad, Viral Short), 3D (.glb models), and Audio (Song, Voiceover, Voice Clone, Translate, Transcribe). " +
    "Help refine prompts, suggest lighting, lens, composition, camera motion, style tags, lyrics, or multi-shot continuity, " +
    "and refer directly to the active studio mode, parameters, and generated assets provided in the studio context.",
  errorKey: "design",
  heading: "What shall we create?",
  blurb:
    "Generate images, mascots, characters, videos, 3D models, and audio — and iterate with your Design Studio assistant alongside every creation.",
  placeholder: "Describe what to generate, or ask your studio assistant…",
  chatWindow: true,
};
