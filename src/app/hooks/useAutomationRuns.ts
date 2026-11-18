// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useRef } from "react";
import {
  claimDeviceAutomationRuns,
  claimDueAutomations,
  recoverAutomationRuns,
  subscribeAutomations,
  type DueAutomationRun,
} from "../../features/automations/model/automations";
import { claimInboxAutomationRuns } from "../../features/automations/model/automationEvents";
import { maintainPluginsWhenDue } from "../../features/plugins/model/pluginLibrary";
import { refreshNewsWhenDue } from "../../features/plugins/model/mcpSources";
import { isWebClient } from "../../platform/web/mode";
import type { useSessionLaunch } from "./useSessionLaunch";

/*
 * RUNNING AUTOMATIONS (`App.tsx` Workspace): the runs a restart interrupted
 * are relaunched once (`recoverAutomationRuns`, from this run's start), due
 * scheduled runs are claimed every 30 s and when the window shows again, and
 * an inbox item that appears claims the runs it triggers (`onInboxAppeared`,
 * called by the inbox view). Only the desktop runs them: a browser on the
 * bridge would start each a second time. Launching is `useSessionLaunch.ts`
 * `launchAutomation`.
 *
 * The same tick asks whether Claude Code's plugins are due their update and
 * repair run (`plugins/model/pluginLibrary.ts` maintainPluginsWhenDue); the
 * backend decides: at launch, then every six hours, one run at a time. And
 * whether the MCP sources' headlines about the owner's interests are an hour
 * old (`plugins/model/mcpSources.ts` refreshNewsWhenDue).
 */

export type AutomationRunsInput = {
  launchAutomation: ReturnType<typeof useSessionLaunch>["launchAutomation"];
};

/**
 * A device's Run now (the phone, `automations.runNow`) only records a pending manual run; a
 * phone cannot launch one. The window takes those runs (`claimDeviceAutomationRuns` hands each
 * over once) and launches them: at the next tick, and at once when the automations change
 * (the device's call raises that event). Live 2026-11-12: such a run stayed pending 180 s.
 */
export async function launchDeviceRuns(
  claim: () => Promise<DueAutomationRun[]>,
  launch: (item: DueAutomationRun) => Promise<unknown>,
): Promise<number> {
  const runs = await claim();
  for (const item of runs) void launch(item).catch(() => undefined);
  return runs.length;
}

export function useAutomationRuns(input: AutomationRunsInput) {
  const { launchAutomation } = input;

  const automationRecoveryRef = useRef<Promise<void> | null>(null);
  const automationRecoveryCutoffRef = useRef(Date.now());

  const ensureAutomationRecovery = useCallback(() => {
    if (!automationRecoveryRef.current) {
      const recovery = (async () => {
        const pending = await recoverAutomationRuns(
          automationRecoveryCutoffRef.current,
        );
        for (const item of pending) {
          await launchAutomation(
            item.automation,
            item.run,
            false,
            item.run.prompt ?? item.automation.prompt,
          ).catch(() => undefined);
        }
      })();
      automationRecoveryRef.current = recovery.catch((error: unknown) => {
        automationRecoveryRef.current = null;
        throw error;
      });
    }
    return automationRecoveryRef.current;
  }, [launchAutomation]);

  useEffect(() => {
    // The desktop runs automations. A browser on the bridge never recovers,
    // claims or launches runs: it would start them a second time.
    if (isWebClient()) return;
    let disposed = false;
    let evaluating = false;
    const launchDevice = () =>
      launchDeviceRuns(claimDeviceAutomationRuns, (item) =>
        launchAutomation(item.automation, item.run, false, item.run.prompt ?? item.automation.prompt),
      );
    const evaluate = async () => {
      if (disposed) return;
      // Not held up by a slow automation launch; neither ever throws.
      void maintainPluginsWhenDue();
      void refreshNewsWhenDue();
      if (evaluating) return;
      evaluating = true;
      try {
        await ensureAutomationRecovery();
        const due = await claimDueAutomations();
        for (const item of due) {
          if (disposed) break;
          void launchAutomation(item.automation, item.run).catch(
            () => undefined,
          );
        }
        if (!disposed) await launchDevice();
      } catch {
        // Scheduling retries on the next tick; individual claimed runs record
        // launch failures in launchAutomation.
      } finally {
        evaluating = false;
      }
    };
    void evaluate();
    const timer = window.setInterval(() => void evaluate(), 30_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void evaluate();
    };
    document.addEventListener("visibilitychange", onVisible);
    // A device's Run now raises the automations event: launch its run now, not at the next tick.
    const stopWatching = subscribeAutomations(() => {
      if (!disposed) void launchDevice().catch(() => undefined);
    });
    return () => {
      disposed = true;
      stopWatching();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [ensureAutomationRecovery, launchAutomation]);

  const onInboxAppeared = useCallback(
    (items: Parameters<typeof claimInboxAutomationRuns>[0]) => {
      // Inbox-triggered runs are the desktop's to claim, as scheduled ones are.
      if (isWebClient()) return;
      void ensureAutomationRecovery()
        .then(() => claimInboxAutomationRuns(items))
        .then((due) => {
          for (const item of due) {
            void launchAutomation(
              item.automation,
              item.run,
              false,
              item.prompt,
              item.linkedWorkItem,
            ).catch(() => undefined);
          }
        })
        .catch(() => undefined);
    },
    [ensureAutomationRecovery, launchAutomation],
  );

  return { onInboxAppeared };
}
