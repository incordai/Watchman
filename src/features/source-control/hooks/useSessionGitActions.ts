// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useMemo, useRef, useState } from "react";
import { gitDiffIndex, subscribeGitChanged } from "../../../platform/tauri/fs";
import type { Block } from "../../sessions/model/session";
import {
  CLEAN_GIT_STATE,
  sessionCommitted,
  sessionEditedPaths,
  sessionGitState,
  type SessionGitState,
} from "../model/sessionGitActions";

/**
 * The commit pill's view of one session (`CommitPill.tsx`): the files its
 * agent edited (`sessionEditedPaths`) and where they stand in `git status`
 * (`gitDiffIndex` read through `sessionGitState`). Read only while `enabled`
 * (the session is idle, on screen, and can take the turn) and again whenever
 * Git changes (`subscribeGitChanged`: a turn ending, the changes panel, Keep
 * or Undo) or the window comes back. A read that lands after the session
 * moved to another working copy is dropped. Called by `CommitPill.tsx`; calls
 * `gitDiffIndex`, `subscribeGitChanged` and the `sessionGitActions.ts` helpers.
 */
export function useSessionGitActions(
  blocks: readonly Block[],
  cwd: string,
  enabled: boolean,
): { state: SessionGitState; paths: string[] } {
  const paths = useMemo(() => sessionEditedPaths(blocks, cwd), [blocks, cwd]);
  const committed = useMemo(() => sessionCommitted(blocks), [blocks]);
  const [state, setState] = useState<SessionGitState>(CLEAN_GIT_STATE);
  const generation = useRef(0);
  const watching = enabled && cwd !== "~" && (paths.length > 0 || committed);
  // Keyed by its contents (`pathsKey`), so a re-render with the same files does not re-read.
  const pathsRef = useRef(paths);
  pathsRef.current = paths;
  const pathsKey = paths.join("\n");

  useEffect(() => {
    const read = () => {
      const mine = ++generation.current;
      void gitDiffIndex(cwd)
        .then((index) => {
          if (mine === generation.current) setState(sessionGitState(index, pathsRef.current, cwd, committed));
        })
        .catch(() => {
          if (mine === generation.current) setState(CLEAN_GIT_STATE);
        });
    };
    if (!watching) {
      generation.current += 1;
      setState(CLEAN_GIT_STATE);
      return;
    }
    read();
    const unsubscribe = subscribeGitChanged(read);
    window.addEventListener("focus", read);
    return () => {
      generation.current += 1;
      unsubscribe();
      window.removeEventListener("focus", read);
    };
  }, [watching, cwd, pathsKey, committed]);

  return { state, paths };
}
