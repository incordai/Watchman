// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

export const ADD_TO_CHAT_EVENT = "watchman:add-to-chat";

export type AddToChatMode = "quote" | "plain";

export type AddToChatRequest = {
  text: string;
  mode: AddToChatMode;
  /** Files to attach to the message beside the text (a picked element's picture). */
  imagePaths?: string[];
  /** The Browser tab starts the route; a workspace then names its session. */
  browserTabId?: string;
  sessionId?: string;
};

export type QuoteRequest = {
  id: number;
  text: string;
  mode?: AddToChatMode;
  imagePaths?: string[];
};

export function requestAddToChat(
  text: string,
  mode: AddToChatMode = "quote",
  imagePaths: readonly string[] = [],
  target: Pick<AddToChatRequest, "browserTabId" | "sessionId"> = {},
) {
  if (typeof window === "undefined") return;
  const value = text.replace(/\r\n?/g, "\n").trim();
  if (!value && imagePaths.length === 0) return;
  window.dispatchEvent(
    new CustomEvent<AddToChatRequest>(ADD_TO_CHAT_EVENT, {
      detail: { text: value, mode, ...(imagePaths.length ? { imagePaths: [...imagePaths] } : {}), ...target },
    }),
  );
}

/**
 * The files to attach for a request the composer is taking now: its own, once.
 * A request already consumed (the composer re-runs its effect when its inputs
 * change) attaches nothing again.
 */
export function imagePathsToAttach(
  consumedId: number | null,
  request: QuoteRequest | undefined,
): string[] {
  if (!request || request.id === consumedId) return [];
  return [...new Set((request.imagePaths ?? []).filter((path) => path.trim()))];
}

/**
 * The text a request seeds a new session with when no open chat takes it: the
 * pick's picture cannot be attached to a session that does not exist yet, so its
 * path is named for the agent to open.
 */
export function textWithImagePaths(text: string, imagePaths: readonly string[] | undefined): string {
  const paths = (imagePaths ?? []).filter((path) => path.trim());
  if (paths.length === 0) return text;
  return `${text}\n\nPicture of it, to open: ${paths.join(", ")}`;
}

/** Initial composer text for an add-to-chat request that opens a new session. */
export function composerSeedForAddToChat(
  text: string,
  mode: AddToChatMode = "quote",
): string {
  return mode === "plain"
    ? appendComposerInsert("", text)
    : appendSelectionQuote("", text);
}

export type QuoteConsumption = {
  draft: string;
  consumedId: number | null;
  changed: boolean;
};

export function isMarkdownBlockquotePosition(
  text: string,
  position: number,
): boolean {
  const index = Math.max(0, Math.min(position, text.length));
  const lineStart = text.lastIndexOf("\n", Math.max(0, index - 1)) + 1;
  return /^ {0,3}>/.test(text.slice(lineStart, index));
}

export function appendSelectionQuote(draft: string, text: string): string {
  const selected = text.replace(/\r\n?/g, "\n").trim();
  if (!selected) return draft;

  const quote = selected
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
  return joinComposerInsert(draft, quote);
}

export function appendComposerInsert(draft: string, text: string): string {
  const selected = text.replace(/\r\n?/g, "\n").trim();
  if (!selected) return draft;
  return joinComposerInsert(draft, selected);
}

export function consumeQuoteRequest(
  draft: string,
  consumedId: number | null,
  request: QuoteRequest | undefined,
): QuoteConsumption {
  if (!request || request.id === consumedId) {
    return { draft, consumedId, changed: false };
  }

  const next =
    request.mode === "plain"
      ? appendComposerInsert(draft, request.text)
      : appendSelectionQuote(draft, request.text);
  return {
    draft: next,
    consumedId: request.id,
    changed: next !== draft,
  };
}

export function acknowledgeQuoteRequest(
  current: QuoteRequest | undefined,
  handledId: number,
): QuoteRequest | undefined {
  return current?.id === handledId ? undefined : current;
}

function joinComposerInsert(draft: string, block: string): string {
  const separator =
    draft.length === 0
      ? ""
      : draft.endsWith("\n\n")
        ? ""
        : draft.endsWith("\n")
          ? "\n"
          : "\n\n";
  return `${draft}${separator}${block}\n\n`;
}
