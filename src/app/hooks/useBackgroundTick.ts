// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect } from "react";
import { maintainPluginsWhenDue } from "../../features/plugins/model/pluginLibrary";
import { refreshNewsWhenDue } from "../../features/plugins/model/mcpSources";
import { isWebClient } from "../../platform/web/mode";

/*
 * THE APP'S BACKGROUND TICK (`App.tsx` Workspace): every 30 s and when the window shows again it asks
 * whether Claude Code's plugins are due their update and repair run (`plugins/model/pluginLibrary.ts`
 * maintainPluginsWhenDue; the backend decides: at launch, then every six hours, one run at a time), and
 * whether the MCP sources' headlines about the owner's interests are an hour old
 * (`plugins/model/mcpSources.ts` refreshNewsWhenDue). Only the desktop does: a browser on the bridge would
 * start them a second time.
 *
 * This was the tail of `useAutomationRuns.ts`, which also ran the user-made automations' schedule; those
 * were removed 2026-11-20 (the Automations page keeps the engine's built-ins only), and the tick stayed.
 */

export const BACKGROUND_TICK_MS = 30_000;

export function useBackgroundTick() {
  useEffect(() => {
    if (isWebClient()) return;
    const evaluate = () => {
      // Neither ever throws.
      void maintainPluginsWhenDue();
      void refreshNewsWhenDue();
    };
    evaluate();
    const timer = window.setInterval(evaluate, BACKGROUND_TICK_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") evaluate();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
}
