import { useCallback, useEffect, useState } from "react";
import {
  automationScheduleLabel,
  formatAutomationRunAt,
  listAutomations,
  nextRunPreview,
  type Automation,
} from "../../features/automations/model/automations";
import { projectName } from "../../shared/lib/paths";
import { Zap } from "../../shared/ui/icons";
import { errorText, PhoneMessage } from "./PhoneParts";

/**
 * The desktop's automations, read on the phone: the same list the desktop's
 * Automations page shows (`features/automations/ui/AutomationsView.tsx`),
 * through `automations_list` → runtime `automations.list`. Read-only here:
 * creating and editing them happens on the desktop.
 */
export function PhoneAutomations() {
  const [automations, setAutomations] = useState<Automation[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    listAutomations()
      .then(setAutomations)
      .catch((reason: unknown) => setError(errorText(reason)));
  }, []);

  useEffect(load, [load]);

  if (error) {
    return (
      <div className="flex flex-col items-center">
        <PhoneMessage tone="error">Couldn't load automations: {error}</PhoneMessage>
        <button
          type="button"
          onClick={load}
          className="h-10 rounded-lg px-4 text-[14px] text-accent active:bg-content/10"
        >
          Try again
        </button>
      </div>
    );
  }
  if (!automations) return <PhoneMessage>Loading automations…</PhoneMessage>;
  if (automations.length === 0) {
    return (
      <PhoneMessage>
        No automations yet. Create one in Watchman on your desktop and it shows
        up here.
      </PhoneMessage>
    );
  }
  return (
    <ul className="phone-scroll flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 pt-1">
      {automations.map((automation) => (
        <li key={automation.id} className="phone-glass-lite rounded-2xl px-4 py-3">
          <div className="flex items-start gap-3">
            <span
              className={`mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl ${
                automation.enabled ? "bg-accent/15 text-accent" : "bg-content/8 text-content/40"
              }`}
            >
              <Zap className="size-[18px]" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate text-[15px] font-medium">{automation.name}</span>
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] tracking-wider uppercase ${
                    automation.enabled
                      ? "bg-emerald-400/15 text-emerald-400"
                      : "bg-content/8 text-content/50"
                  }`}
                >
                  {automation.enabled ? "On" : "Paused"}
                </span>
              </div>
              <div className="truncate text-[12px] text-content/55">
                {projectName(automation.cwd)} · {scheduleText(automation)}
              </div>
              <div className="mt-1 truncate text-[12px] text-content/45">
                {automation.enabled && automation.nextRunAt > 0
                  ? nextRunPreview(automation.nextRunAt)
                  : "Not scheduled"}
                {automation.lastRunAt
                  ? ` · last ${formatAutomationRunAt(automation.lastRunAt)}${
                      automation.lastRunStatus ? ` (${automation.lastRunStatus})` : ""
                    }`
                  : ""}
              </div>
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

function scheduleText(automation: Automation): string {
  if (automation.triggerKind && automation.triggerKind !== "time") {
    return `On ${automation.triggerKind} ${automation.triggerEvent || "events"}`;
  }
  return automationScheduleLabel(automation);
}
