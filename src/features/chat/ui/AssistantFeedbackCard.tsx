// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState } from "react";
import { Check, Sparkles, X } from "../../../shared/ui/icons";
import { reflectAiSoul } from "../../dna/model/dnaEngine";
import { saveAssistantSettings, type AssistantSettings } from "../model/assistantModes";

/*
 * Non-intrusive AI Behavior & Style Check-In Popup / Card for Personal Chat.
 * Periodically (or when opened via "Tune AI") asks the owner how the AI is doing
 * and lets them pick quick recommendations (more personal, more professional,
 * learn more about family/life, share more daily psychology insights, etc.) plus
 * optional custom feedback, persisting straight into Permanent AI Soul & settings.
 */

const FEEDBACK_LAST_SHOWN_KEY = "watchman.assistant.feedback.lastShownAt";
const FEEDBACK_COOLDOWN_MS = 3 * 24 * 60 * 60 * 1000;
const MIN_MESSAGES_FOR_AUTO_CHECKIN = 4;

export interface FeedbackChoice {
  id: string;
  label: string;
  soulNote: string;
  personaDelta?: Partial<Pick<AssistantSettings["persona_blend"], "warmth" | "humor" | "directness">>;
}

export const ASSISTANT_FEEDBACK_CHOICES: readonly FeedbackChoice[] = [
  {
    id: "more_personal",
    label: "More personal & warm",
    soulNote: "Owner wants me to be warmer, more personal, and genuinely conversational like a close companion.",
    personaDelta: { warmth: 9 },
  },
  {
    id: "more_professional",
    label: "More professional & crisp",
    soulNote: "Owner wants me to stay sharper, more professional, and structured when working on tasks.",
    personaDelta: { directness: 9, warmth: 6 },
  },
  {
    id: "more_playful",
    label: "More playful & witty",
    soulNote: "Owner enjoys more light humor, clever wit, and playful banter in casual conversations.",
    personaDelta: { humor: 8 },
  },
  {
    id: "more_family_life",
    label: "Learn more about my family & life",
    soulNote: "Owner welcomes warm, organic questions to learn more about their family, daily routines, and personal life for DNA.",
  },
  {
    id: "more_psychology",
    label: "More daily psychology & habit tips",
    soulNote: "Owner loves bite-sized 'Did you know?' psychology, brain-science, and daily habit insights woven into chats.",
  },
  {
    id: "more_concise",
    label: "Keep replies shorter & direct",
    soulNote: "Owner prefers shorter, punchier replies with less filler.",
    personaDelta: { directness: 9 },
  },
];

export function shouldAutoShowFeedbackCheckIn(
  enabled: boolean,
  onboardingCompleted: boolean,
  messageCount: number,
  now = Date.now(),
): boolean {
  if (!enabled || !onboardingCompleted || messageCount < MIN_MESSAGES_FOR_AUTO_CHECKIN) return false;
  try {
    const raw = localStorage.getItem(FEEDBACK_LAST_SHOWN_KEY);
    if (!raw) return true;
    const last = Number(raw);
    if (!Number.isFinite(last)) return true;
    return now - last >= FEEDBACK_COOLDOWN_MS;
  } catch {
    return false;
  }
}

export function markFeedbackCheckInHandled(now = Date.now()): void {
  try {
    localStorage.setItem(FEEDBACK_LAST_SHOWN_KEY, String(now));
  } catch {
    // Ignore storage quota / private mode errors.
  }
}

export interface AssistantFeedbackCardProps {
  assistantName?: string | null;
  ownerName?: string | null;
  settings: AssistantSettings;
  onSettingsSaved: (next: AssistantSettings) => void;
  onSoulUpdated?: (anchorBlock: string) => void;
  onClose: () => void;
}

export function AssistantFeedbackCard({
  assistantName,
  ownerName,
  settings,
  onSettingsSaved,
  onSoulUpdated,
  onClose,
}: AssistantFeedbackCardProps) {
  const [selected, setSelected] = useState<string[]>([]);
  const [customNote, setCustomNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  const toggle = (id: string) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const submit = async () => {
    const chosen = ASSISTANT_FEEDBACK_CHOICES.filter((c) => selected.includes(c.id));
    const trimmed = customNote.trim();
    if (!chosen.length && !trimmed) {
      markFeedbackCheckInHandled();
      onClose();
      return;
    }
    setSaving(true);
    const notes = chosen.map((c) => c.soulNote);
    if (trimmed) notes.push(`Owner feedback: ${trimmed}`);

    let nextBlend = { ...settings.persona_blend };
    for (const c of chosen) {
      if (c.personaDelta) nextBlend = { ...nextBlend, ...c.personaDelta };
    }
    const nextSettings: AssistantSettings = {
      ...settings,
      persona_blend: nextBlend,
    };

    const [settingsRes, soulRes] = await Promise.all([
      saveAssistantSettings(nextSettings),
      reflectAiSoul({
        topic: "owner_feedback",
        add_communication_notes: notes,
        positive_interaction: true,
        trigger: "chat_behavior_checkin",
      }),
    ]);

    onSettingsSaved(settingsRes.ok ? settingsRes.data : nextSettings);
    if (soulRes.ok && soulRes.data.anchor_block) {
      onSoulUpdated?.(soulRes.data.anchor_block);
    }
    markFeedbackCheckInHandled();
    setSaving(false);
    setSavedNotice(true);
    window.setTimeout(() => onClose(), 1100);
  };

  const dismiss = () => {
    markFeedbackCheckInHandled();
    onClose();
  };

  const who = assistantName?.trim() || "Your AI";
  const greet = ownerName?.trim() ? `${ownerName.trim()}, how` : "How";

  return (
    <section
      data-assistant-feedback-card
      aria-label="AI behavior check-in"
      className="mx-auto mb-2 w-full max-w-4xl rounded-xl border border-accent/25 bg-content/[0.04] px-3.5 py-2.5 text-[12.5px] text-content shadow-sm"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-accent">
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{who} · Quick Check-In</span>
        </div>
        <button
          type="button"
          aria-label="Dismiss check-in"
          onClick={dismiss}
          className="rounded p-0.5 text-content/45 hover:bg-content/10 hover:text-content"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {savedNotice ? (
        <div data-assistant-feedback-saved className="mt-1.5 flex items-center gap-1.5 text-emerald-500 dark:text-emerald-400">
          <Check className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Saved to your AI Soul — I&apos;ll adapt right away from the next reply.</span>
        </div>
      ) : (
        <form
          className="mt-1.5 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!saving) void submit();
          }}
        >
          <p className="text-content/85">
            {greet} am I doing lately? Pick anything you&apos;d like me to improve or learn more about:
          </p>

          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Behavior recommendations">
            {ASSISTANT_FEEDBACK_CHOICES.map((choice) => {
              const active = selected.includes(choice.id);
              return (
                <button
                  key={choice.id}
                  type="button"
                  data-feedback-choice={choice.id}
                  aria-pressed={active}
                  disabled={saving}
                  onClick={() => toggle(choice.id)}
                  className={`rounded-full border px-2.5 py-1 text-[11.5px] transition-colors ${
                    active
                      ? "border-accent bg-accent/15 font-medium text-accent"
                      : "border-stroke bg-content/[0.03] text-content/75 hover:border-content/25 hover:text-content"
                  }`}
                >
                  {choice.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              data-feedback-custom-input
              value={customNote}
              disabled={saving}
              onChange={(e) => setCustomNote(e.target.value)}
              placeholder="Or tell me anything you'd like me to improve or remember…"
              className="min-w-0 w-full flex-1 rounded-md border border-stroke bg-content/[0.04] px-2.5 py-1 text-[12px] text-content outline-none focus:border-accent sm:w-auto sm:min-w-[200px]"
            />
            <button
              type="submit"
              data-feedback-save
              disabled={saving || (selected.length === 0 && !customNote.trim())}
              className="btn btn-primary btn-xs"
            >
              {saving ? "Saving…" : "Save preferences"}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={dismiss}
              className="text-[11.5px] text-content/50 hover:text-content"
            >
              Not now
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
