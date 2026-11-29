// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { GlassBackdrop } from "../../../app/shell/GlassBackdrop";
import {
  isHarnessAvailable,
  probeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
import {
  inspectHarnessBinary,
  updateHarnessCli,
} from "../../../integrations/harness/core/child";
import {
  compareSemver,
  parseOpenCodeVersion,
} from "../../../integrations/harness/providers/opencode/opencodeProtocol";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import { useDecisionFooterSlot } from "../../../app/shell/decisionFooterSlot";
import { noticeGroup, useNoticeLayer } from "../../../app/shell/noticeLayer";
import { Check, Loader, X } from "../../../shared/ui/icons";
import { NoticeDetails } from "../../../shared/ui/NoticeDetails";
import {
  MinimizeButton,
  MinimizedChipRow,
} from "../../../shared/ui/NoticeMinimize";
import { isPickerProviderVisible } from "../../sessions/model/models";
import {
  HARNESS_TITLE,
  HARNESSES,
  type HarnessId,
} from "../../sessions/model/session";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import {
  announceHarnessUpdated,
  claimLaunchHarnessUpdateCheck,
  fetchLatestHarnessVersion,
  findHarnessUpdates,
  onHarnessUpdated,
  UPDATABLE_HARNESSES,
  type HarnessUpdate,
} from "../model/harnessUpdates";

/**
 * Shared by every mount in this window: a StrictMode remount must reuse the
 * first run, since the launch claim it made cannot be taken twice.
 */
let launchCheck: Promise<HarnessUpdate[]> | null = null;

function checkForHarnessUpdates(): Promise<HarnessUpdate[]> {
  launchCheck ??= runLaunchCheck().catch(() => []);
  return launchCheck;
}

async function runLaunchCheck(): Promise<HarnessUpdate[]> {
  if (!(await claimLaunchHarnessUpdateCheck())) return [];
  await probeHarnessAvailability();
  return findHarnessUpdates({
    harnesses: HARNESSES.filter(
      (id) =>
        UPDATABLE_HARNESSES.has(id) &&
        isHarnessAvailable(id) &&
        isPickerProviderVisible(id),
    ),
    installedVersion: async (id) => (await inspectHarnessBinary(id)).version,
    latestVersion: fetchLatestHarnessVersion,
  });
}

type RowState =
  | { status: "idle" }
  | { status: "updating" }
  | { status: "updated"; version: string }
  | { status: "failed"; error: string };

/**
 * Some updaters exit cleanly without installing anything, so success is the
 * version the CLI reports afterwards, not the exit code. Its models are
 * reloaded before the row says so, so the picker is current by then.
 */
async function runUpdate(update: HarnessUpdate): Promise<RowState> {
  try {
    await updateHarnessCli(update.harness);
    const after = await inspectHarnessBinary(update.harness);
    const version = parseOpenCodeVersion(after.version ?? "");
    if (version && compareSemver(version, update.latest) >= 0) {
      await refreshHarnessCatalogs([update.harness], { force: true });
      void announceHarnessUpdated(update.harness).catch(() => undefined);
      return { status: "updated", version };
    }
    return {
      status: "failed",
      error: `Still on ${version ?? update.installed} after updating.`,
    };
  } catch (error) {
    return {
      status: "failed",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** Checked once per app launch, in whichever window asks first. */
export function HarnessUpdateNotice() {
  const [updates, setUpdates] = useState<HarnessUpdate[]>([]);
  const [rows, setRows] = useState<Partial<Record<HarnessId, RowState>>>({});
  const [minimized, setMinimized] = useState(false);

  // Mounted in every window, so the window that ran the update tells the
  // others to pick up the new CLI's models too.
  useEffect(() => {
    const unlisten = onHarnessUpdated((harness) => {
      void refreshHarnessCatalogs([harness], { force: true });
    }).catch(() => undefined);
    return () => {
      void unlisten.then((stop) => stop?.());
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void checkForHarnessUpdates().then((next) => {
      if (!cancelled) setUpdates(next);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const visible = updates.length > 0;
  // Updates share the floating stack with other notices.
  const layer = useNoticeLayer();
  const footerSlot = useDecisionFooterSlot();
  if (!visible || !layer) return null;

  const stateOf = (harness: HarnessId): RowState =>
    rows[harness] ?? { status: "idle" };
  const busy = updates.some(
    (update) => stateOf(update.harness).status === "updating",
  );
  const pending = updates.filter((update) => {
    const status = stateOf(update.harness).status;
    return status === "idle" || status === "failed";
  });
  const anyUpdated = updates.some(
    (update) => stateOf(update.harness).status === "updated",
  );

  const start = (targets: HarnessUpdate[]) => {
    for (const update of targets) {
      setRows((current) => ({
        ...current,
        [update.harness]: { status: "updating" },
      }));
      void runUpdate(update).then((result) =>
        setRows((current) => ({ ...current, [update.harness]: result })),
      );
    }
  };
  const dismiss = () => {
    // Only for this run: the next launch checks and offers again.
    launchCheck = Promise.resolve([]);
    setUpdates([]);
  };

  const title = updates.length === 1 ? "A coding tool has an update" : "Some coding tools have updates";
  const chips = minimized
    ? [
        {
          key: "harness-updates",
          label: "Tool update",
          title,
          urgent: false,
          onRestore: () => setMinimized(false),
        },
      ]
    : [];

  return (
    <>
      {footerSlot && chips.length > 0 ? createPortal(<MinimizedChipRow items={chips} />, footerSlot) : null}
      {!minimized || !footerSlot
        ? createPortal(
            <div {...noticeGroup("update")}>
              {minimized ? (
                <MinimizedChipRow items={chips} />
              ) : (
                <section
                  data-notice
                  aria-label="Harness updates"
                  role="status"
                  className="pointer-events-auto relative isolate overflow-hidden rounded-xl border border-content/10 text-content shadow-xl"
                >
                  <GlassBackdrop />
                  <div className="relative z-[1]">
                    <div className="flex items-center gap-2 border-b border-stroke px-3 py-2">
                      <span className="min-w-0 flex-1 truncate text-[12px] font-semibold">
                        {title}
                      </span>
                      {pending.length > 1 ? (
                        <button
                          type="button"
                          className="rounded-md px-2 py-1 text-[11px] font-medium text-content/70 hover:bg-content/10 hover:text-content"
                          onClick={() => start(pending)}
                        >
                          Update all
                        </button>
                      ) : null}
                      <MinimizeButton onMinimize={() => setMinimized(true)} />
                      <button
                        type="button"
                        aria-label="Dismiss harness updates"
                        disabled={busy}
                        className="grid size-6 shrink-0 place-items-center rounded-md text-content/40 hover:bg-content/10 hover:text-content disabled:opacity-40 disabled:hover:bg-transparent"
                        onClick={dismiss}
                      >
                        <X className="size-3" strokeWidth={2} />
                      </button>
                    </div>
                    <div className="divide-y divide-stroke">
                      {updates.map((update) => (
                        <HarnessUpdateRow
                          key={update.harness}
                          update={update}
                          state={stateOf(update.harness)}
                          onUpdate={() => start([update])}
                        />
                      ))}
                    </div>
                    <p className="border-t border-stroke px-3 py-2 text-[11px] text-content/50">
                      {anyUpdated
                        ? "Model picker refreshed with the new version’s models."
                        : "New models often need the latest version."}
                    </p>
                  </div>
                </section>
              )}
            </div>,
            layer,
          )
        : null}
    </>
  );
}

function HarnessUpdateRow({
  update,
  state,
  onUpdate,
}: {
  update: HarnessUpdate;
  state: RowState;
  onUpdate: () => void;
}) {
  return (
    <article className="px-3 py-2.5">
      <div className="flex items-center gap-2">
        <HarnessIcon harness={update.harness} className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
          {HARNESS_TITLE[update.harness]}
        </span>
        {state.status === "updated" ? (
          <span className="flex shrink-0 items-center gap-1 text-[11px] text-emerald-400">
            <Check className="size-3.5" />
            Updated to {state.version}
          </span>
        ) : (
          <>
            <span className="shrink-0 font-mono text-[11px] text-content/50">
              {update.installed} → {update.latest}
            </span>
            <button
              type="button"
              disabled={state.status === "updating"}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-content/10 px-2 py-1 text-[11px] font-medium hover:bg-content/15 disabled:opacity-60 disabled:hover:bg-content/10"
              onClick={onUpdate}
            >
              {state.status === "updating" ? (
                <>
                  <Loader className="size-3 animate-spin" />
                  Updating
                </>
              ) : state.status === "failed" ? (
                "Retry"
              ) : (
                "Update"
              )}
            </button>
          </>
        )}
      </div>
      {state.status === "failed" ? (
        <div role="alert">
          <p className="mt-1.5 text-[11px] leading-relaxed text-red-300/90">
            The update did not finish. Press Retry to try again.
          </p>
          <NoticeDetails text={state.error} />
        </div>
      ) : null}
    </article>
  );
}
