// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import type { Block } from "../model/session";
import { readOlderBlocks } from "../data/sessionStore";

/*
 * "Show older" above a session the phone holds only in part: a large session
 * comes to the phone newest first (`src-tauri/src/runtime/session_pages.rs`),
 * and this loads the page before what it holds. The page goes to `App.tsx` as
 * OLDER_BLOCKS_LOADED, which puts it in front of the session's blocks
 * (`sessionStore.ts` withOlderBlocks). A read that fails says why here, rather
 * than doing nothing. Shown by `SessionPane.tsx`.
 */

export const OLDER_BLOCKS_LOADED = "watchman:older-blocks-loaded";

export type OlderBlocksLoaded = {
  sessionId: string;
  /** The `olderBlocks` the page was asked for, so a stale answer is dropped. */
  before: number;
  page: { blocks: Block[]; olderBlocks: number };
};

export function OlderBlocks({ sessionId, olderBlocks }: { sessionId: string; olderBlocks: number }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setLoading(false);
    setError(null);
  }, [sessionId, olderBlocks]);

  const load = () => {
    setLoading(true);
    setError(null);
    readOlderBlocks(sessionId, olderBlocks).then(
      (page) => {
        const detail: OlderBlocksLoaded = { sessionId, before: olderBlocks, page };
        window.dispatchEvent(new CustomEvent(OLDER_BLOCKS_LOADED, { detail }));
      },
      (reason: unknown) => {
        setLoading(false);
        setError(reason instanceof Error ? reason.message : String(reason));
      },
    );
  };

  return (
    <div className="flex shrink-0 flex-col items-center gap-1 border-b border-border/60 px-4 py-2 text-xs text-muted-foreground">
      <button
        type="button"
        className="rounded-md px-3 py-1 font-medium text-foreground hover:bg-muted disabled:opacity-60"
        disabled={loading}
        onClick={load}
      >
        {loading ? "Loading older messages…" : `Show older (${olderBlocks} more on the computer)`}
      </button>
      {error ? <span role="alert">Couldn't load older messages: {error}</span> : null}
    </div>
  );
}
