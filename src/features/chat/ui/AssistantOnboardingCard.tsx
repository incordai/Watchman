// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { ConnectorBrandIcon } from "../../../shared/ui/ConnectorBrandIcon";
import { Check, Sparkles, X } from "../../../shared/ui/icons";
import {
  ASSISTANT_GENDER_OPTIONS,
  currentGreetingSlot,
  saveAssistantSettings,
  type AssistantSettings,
} from "../model/assistantModes";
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
  const [nameDraft, setNameDraft] = useState(settings.assistant_name ?? "");
  const [genderDraft, setGenderDraft] = useState(settings.assistant_gender ?? "neutral");
  const [saving, setSaving] = useState(false);
  const [confirmedName, setConfirmedName] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const slot = currentGreetingSlot();

  useEffect(() => {
    const controller = new AbortController();
    void fetchConnectedAppsSummary(controller.signal).then((list) => {
      if (!controller.signal.aborted) setApps(list);
    });
    return () => controller.abort();
  }, []);

  if (dismissed) return null;
  if (settings.onboarding_completed && !confirmedName) return null;

  const greetingName = ownerName?.trim() || "there";

  const commitName = async (rawName: string) => {
    const chosen = rawName.trim();
    setSaving(true);
    const next: AssistantSettings = {
      ...settings,
      assistant_name: chosen,
      assistant_gender: genderDraft || "neutral",
      onboarding_completed: true,
    };
    const res = await saveAssistantSettings(next);
    setSaving(false);
    const saved = res.ok ? res.data : next;
    onSettingsSaved(saved);
    if (chosen) {
      setConfirmedName(chosen);
    } else {
      setDismissed(true);
    }
  };

  return (
    <section
      data-assistant-onboarding
      aria-label="Meet your personal assistant"
      className="mx-auto mb-3 w-full max-w-2xl rounded-xl border border-stroke bg-content/[0.03] px-4 py-3.5 text-[13px] leading-relaxed text-content shadow-sm"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-accent">
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{confirmedName ? confirmedName : "Personal Assistant"}</span>
        </div>
        <button
          type="button"
          aria-label="Dismiss welcome"
          onClick={() => void commitName(nameDraft)}
          className="rounded p-0.5 text-content/40 hover:bg-content/10 hover:text-content"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {confirmedName ? (
        <div data-assistant-onboarding-confirmed className="space-y-2.5 text-content/90">
          <GreetingDotArt slot={slot} assistantName={confirmedName} ownerName={ownerName} compact />
          <div className="space-y-1">
            <p>I&apos;ll save my name as <strong className="font-semibold text-content">{confirmedName}</strong>.</p>
            <p>It&apos;s official: I&apos;m <strong className="font-semibold text-content">{confirmedName}</strong>.</p>
            <p className="text-content/75">I&apos;ll start looking for ways to help. Anything top of mind?</p>
          </div>
        </div>
      ) : (
        <div className="space-y-2.5">
          <GreetingDotArt slot={slot} ownerName={ownerName} compact />
          <p className="text-content/95">
            Hi <strong className="font-semibold text-content">{greetingName}</strong>! I&apos;m your personal AI assistant. I can spot ways to help before you ask and learn to get work done your way.
          </p>
          <p className="text-[12.5px] text-content/75">
            I can stay on top of important emails, WhatsApp messages, and your research radar with apps you choose to connect. You can always manage these apps in settings.
          </p>

          {apps.length > 0 ? (
            <div data-onboarding-connected-apps className="flex flex-wrap items-center gap-2 pt-0.5">
              {apps.map((app) => (
                <div
                  key={app.id}
                  className="inline-flex items-center gap-1.5 rounded-md border border-stroke bg-content/[0.04] px-2.5 py-1 text-[11.5px]"
                >
                  <ConnectorBrandIcon brand={app.id} className="size-3.5 shrink-0" />
                  <span className="font-medium text-content">{app.label}</span>
                  <span className="inline-flex items-center gap-0.5 text-[10.5px] font-medium text-emerald-500 dark:text-emerald-400">
                    <Check className="h-3 w-3" aria-hidden="true" />
                    <span>Connected</span>
                  </span>
                </div>
              ))}
            </div>
          ) : null}

          <form
            className="flex flex-wrap items-center gap-2 border-t border-stroke/60 pt-2.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (!saving) void commitName(nameDraft);
            }}
          >
            <label htmlFor="assistant-onboarding-name" className="text-[12.5px] font-medium text-content">
              Want to give me a name?
            </label>
            <input
              id="assistant-onboarding-name"
              data-assistant-name-input
              type="text"
              value={nameDraft}
              disabled={saving}
              onChange={(e) => setNameDraft(e.target.value)}
              placeholder="e.g. budy"
              className="w-36 rounded-md border border-stroke bg-content/[0.04] px-2.5 py-1 text-[12.5px] text-content outline-none focus:border-accent"
            />
            <div role="group" aria-label="Assistant gender" className="inline-flex items-center gap-1">
              {ASSISTANT_GENDER_OPTIONS.map((opt) => {
                const active = genderDraft === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-assistant-gender-option={opt.id}
                    aria-pressed={active}
                    disabled={saving}
                    onClick={() => setGenderDraft(opt.id)}
                    className={`rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
                      active
                        ? "border-accent bg-accent/15 font-medium text-accent"
                        : "border-stroke bg-content/[0.03] text-content/65 hover:text-content"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <button
              type="submit"
              data-assistant-name-save
              disabled={saving || !nameDraft.trim()}
              className="btn btn-primary btn-xs"
            >
              {saving ? "Saving…" : "Save name"}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void commitName("")}
              className="text-[11.5px] text-content/50 hover:text-content"
            >
              Skip
            </button>
          </form>
        </div>
      )}
    </section>
  );
}
