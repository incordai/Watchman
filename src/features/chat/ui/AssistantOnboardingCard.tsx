// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { ConnectorBrandIcon } from "../../../shared/ui/ConnectorBrandIcon";
import { Check, Sparkles, X } from "../../../shared/ui/icons";
import {
  currentGreetingSlot,
  saveAssistantSettings,
  type AssistantSettings,
} from "../model/assistantModes";
import { DEFAULT_ASSISTANT_NAME } from "../../voice/model/wakeWord";
import {
  fetchConnectedAppsSummary,
  type ConnectedAppBadge,
} from "../model/inagentClient";
import { GreetingDotArt } from "./GreetingDotArt";

export interface AssistantOnboardingCardProps {
  ownerName?: string | null;
  settings: AssistantSettings;
  onSettingsSaved: (next: AssistantSettings) => void;
}

/**
 * First-time friendly assistant welcome shown in Personal Chat until the owner
 * names their assistant (or dismisses onboarding). Shows live connected apps
 * (Gmail, WhatsApp, Calendar, GitHub) and confirms the chosen name naturally.
 */
export function AssistantOnboardingCard({
  ownerName,
  settings,
  onSettingsSaved,
}: AssistantOnboardingCardProps) {
  const [apps, setApps] = useState<ConnectedAppBadge[]>([]);
  const [saving, setSaving] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const slot = currentGreetingSlot();
  const assistantName = settings.assistant_name?.trim() || DEFAULT_ASSISTANT_NAME;

  useEffect(() => {
    const controller = new AbortController();
    void fetchConnectedAppsSummary(controller.signal).then((list) => {
      if (!controller.signal.aborted) setApps(list);
    });
    return () => controller.abort();
  }, []);

  if (dismissed) return null;
  if (settings.onboarding_completed) return null;

  const greetingName = ownerName?.trim() || "there";

  const completeOnboarding = async () => {
    setSaving(true);
    const next: AssistantSettings = {
      ...settings,
      assistant_name: assistantName,
      onboarding_completed: true,
    };
    const res = await saveAssistantSettings(next);
    setSaving(false);
    const saved = res.ok ? res.data : next;
    onSettingsSaved(saved);
    setDismissed(true);
  };

  return (
    <section
      data-assistant-onboarding
      aria-label={`Meet ${assistantName}`}
      className="w-full py-2 text-[13px] leading-relaxed text-content"
    >
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-accent">
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{assistantName} · Personal Assistant</span>
        </div>
        <button
          type="button"
          aria-label="Dismiss welcome"
          onClick={() => void completeOnboarding()}
          className="btn btn-ghost btn-xs p-0.5 text-content/45 hover:text-content"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <div className="space-y-2.5">
        <GreetingDotArt slot={slot} assistantName={assistantName} ownerName={ownerName} compact />
        <p className="text-content/95">
          Hi <strong className="font-semibold text-content">{greetingName}</strong>! I&apos;m{" "}
          <strong className="font-semibold text-content">{assistantName}</strong>, your personal AI assistant. I can spot ways to help before you ask, check or coordinate your coding stations, and stay hands-free whenever you call{" "}
          <strong className="font-semibold text-content">&ldquo;Hey {assistantName}&rdquo;</strong>.
        </p>
        <p className="text-[12.5px] text-content/75">
          You can change my name or tune voice pronunciations anytime on the{" "}
          <strong className="font-medium text-content/90">DNA</strong> page.
        </p>

        {apps.length > 0 ? (
          <div data-onboarding-connected-apps className="flex flex-wrap items-center gap-3 pt-0.5 text-[12px]">
            {apps.map((app) => (
              <span key={app.id} className="inline-flex items-center gap-1.5">
                <ConnectorBrandIcon brand={app.id} className="size-3.5 shrink-0" />
                <span className="font-medium text-content">{app.label}</span>
                <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-emerald-500 dark:text-emerald-400">
                  <Check className="h-3 w-3" aria-hidden="true" />
                  <span>Connected</span>
                </span>
              </span>
            ))}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            data-assistant-onboarding-continue
            disabled={saving}
            onClick={() => void completeOnboarding()}
            className="btn btn-ghost btn-xs"
          >
            {saving ? "Saving…" : `Continue with ${assistantName}`}
          </button>
        </div>
      </div>
    </section>
  );
}
