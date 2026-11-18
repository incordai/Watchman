// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState } from "react";
import { isHarnessAvailable } from "../../../integrations/harness/core/availability";
import { resolveAgyCliBinary } from "../../../integrations/harness/core/child";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import { localModelAvailable } from "../../../integrations/harness/providers/local/localText";
import type { HarnessId } from "../../sessions/model/session";

/**
 * Which providers a chat may pick, for the Composer's model menu
 * (`ChatPage.tsx`). Chat runs Antigravity through the `agy` CLI, not the ACP
 * server coding sessions need (which Windows lacks), so it is offered when the
 * CLI is there; Incord Mini is the memory engine's model, offered when the
 * engine says it can run it; the rest as a coding session has them
 * (`harness/core/availability.ts`).
 */
export function useChatHarnesses(): (id: HarnessId) => boolean {
  const [agyFound, setAgyFound] = useState(false);
  useEffect(() => {
    let live = true;
    resolveAgyCliBinary().then(
      () => {
        if (!live) return;
        setAgyFound(true);
        void refreshHarnessCatalogs(["antigravity"]);
      },
      () => {
        if (live) setAgyFound(false);
      },
    );
    return () => {
      live = false;
    };
  }, []);
  const [localFound, setLocalFound] = useState(false);
  useEffect(() => {
    let live = true;
    void localModelAvailable().then((found) => {
      if (live) setLocalFound(found);
    });
    return () => {
      live = false;
    };
  }, []);
  return useCallback(
    (id: HarnessId) => (id === "antigravity" ? agyFound : id === "local" ? localFound : isHarnessAvailable(id)),
    [agyFound, localFound],
  );
}
