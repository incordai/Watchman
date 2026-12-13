// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Check, ChevronRight, Eye, LoaderCircle, Mic, X } from "../../../shared/ui/icons";
import { SecretInput } from "../../../shared/ui/PrivateText";
import { useMaskEmails } from "../../settings/model/displayPrefs";
import { Dictation, type DictationState } from "../../voice/model/dictation";
import { languageCode } from "../../voice/model/voiceEngine";
import { dictationLanguage } from "../../voice/model/voicePreferences";
import { loadWakeIdentity } from "../../voice/model/wakeWord";
import { TellAboutYouModal } from "./TellAboutYouModal";
import {
  PROFILE_STEPS,
  cleanSpokenProfileValue,
  detectSpokenStepNav,
  stepValueFromDraft,
} from "../model/profileSteps";
import {
  EMPTY_PROFILE,
  parseInterests,
  profileProblems,
  storeProfile,
  type UserProfile,
} from "../model/userProfile";

/*
 * The profile's fields — name (required), where they live, country, date of
 * birth, job and interests — and Save. Shown as the card a chat opens with
 * until the person gives at least their name (`ProfileCard`, used by
 * chat/ui/ChatPage.tsx), and in Settings › Profile (`ProfilePage.tsx`).
 * Saving goes through `userProfile.ts` storeProfile, so every chat uses it at
 * its next reply.
 */

const INPUT =
  "h-8 w-full min-w-0 rounded-lg border border-content/15 bg-content/[0.03] px-2.5 text-[13px] text-content outline-none placeholder:text-content/30 focus:border-accent/60";

function Field({ label, error, children }: { label: string; error?: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-[11.5px] text-content/55">{label}</span>
      {children}
      {error ? <span className="text-[11px] text-red-300/90">{error}</span> : null}
    </label>
  );
}

function EyeOffIcon({ className = "size-3.5" }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" />
      <path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" />
      <path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" />
      <path d="m2 2 20 20" />
    </svg>
  );
}

function MaskedDateInput({
  value,
  onChange,
  masked,
}: {
  value: string;
  onChange: (next: string) => void;
  masked: boolean;
}) {
  const [visible, setVisible] = useState(false);
  const [wasMasked, setWasMasked] = useState(masked);

  if (masked !== wasMasked) {
    setWasMasked(masked);
    setVisible(false);
  }

  if (!masked) {
    return <input className={INPUT} type="date" value={value} onChange={(e) => onChange(e.target.value)} />;
  }

  const toggleLabel = visible ? "Hide date of birth" : "View date of birth";

  return (
    <div className="relative flex w-full items-center">
      <input
        className={`${INPUT} pr-8`}
        type={visible ? "date" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="YYYY-MM-DD"
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label={toggleLabel}
        aria-pressed={visible}
        title={toggleLabel}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setVisible((v) => !v);
        }}
        className="absolute right-1.5 grid size-6 place-items-center rounded text-content/45 transition-colors hover:bg-content/10 hover:text-content"
      >
        {visible ? (
          <EyeOffIcon className="size-3.5" />
        ) : (
          <Eye className="size-3.5" strokeWidth={1.75} />
        )}
      </button>
    </div>
  );
}

export function ProfileForm({
  initial,
  submitLabel,
  onSaved,
}: {
  initial: UserProfile;
  submitLabel: string;
  onSaved?: () => void;
}) {
  const maskActive = useMaskEmails();
  const [revealProfile, setRevealProfile] = useState(false);
  const [draft, setDraft] = useState(initial);
  const [interests, setInterests] = useState(initial.interests.join(", "));
  const [shown, setShown] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [telling, setTelling] = useState(false);
  const [filledFromNote, setFilledFromNote] = useState(false);

  const profile: UserProfile = { ...draft, interests: parseInterests(interests) };
  const problems = profileProblems(profile);
  const set = (key: keyof Omit<UserProfile, "interests">) => (value: string) => {
    setDraft((d) => ({ ...d, [key]: value }));
    setSaved(false);
  };

  const save = () => {
    setShown(true);
    if (Object.keys(problems).length || saving) return;
    setSaving(true);
    setRefused(null);
    storeProfile(profile)
      .then(() => {
        setSaved(true);
        onSaved?.();
      })
      .catch((reason: unknown) => setRefused(reason instanceof Error ? reason.message : String(reason)))
      .finally(() => setSaving(false));
  };

  const error = (key: keyof UserProfile) => (shown ? problems[key] : undefined);
  const isMasked = maskActive && !revealProfile;
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setTelling(true)}
          className="inline-flex h-8 w-fit items-center gap-2 rounded-lg border border-content/15 px-3 text-[12.5px] text-content/80 hover:border-content/30 hover:bg-content/10 hover:text-content"
        >
          <Mic className="size-3.5" strokeWidth={2} />
          Tell me about yourself
        </button>
        {maskActive ? (
          <button
            type="button"
            aria-pressed={revealProfile}
            onClick={() => setRevealProfile((v) => !v)}
            data-profile-reveal-btn
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-content/15 bg-content/[0.03] px-2.5 text-[12px] text-content/75 hover:border-content/30 hover:bg-content/10 hover:text-content"
          >
            {revealProfile ? <EyeOffIcon className="size-3.5" /> : <Eye aria-hidden className="size-3.5" />}
            <span>{revealProfile ? "Hide profile" : "View profile"}</span>
          </button>
        ) : null}
      </div>
      {filledFromNote ? (
        <p className="text-[11.5px] text-content/55">Filled in from what you said. Check it, then press {submitLabel}.</p>
      ) : null}
      {telling ? (
        <TellAboutYouModal
          existing={profile}
          onClose={() => setTelling(false)}
          onUse={(next) => {
            // Only fills the fields: what is saved is what the owner checks and saves below.
            setDraft({ ...next });
            setInterests(next.interests.join(", "));
            setSaved(false);
            setFilledFromNote(true);
          }}
        />
      ) : null}
      <Field label="Your name *" error={error("name")}>
        {isMasked ? (
          <SecretInput
            alwaysMask={false}
            revealLabel="name"
            className={INPUT}
            value={draft.name}
            onChange={(e) => set("name")(e.target.value)}
            placeholder="What should the AI call you?"
            autoComplete="name"
            aria-required
          />
        ) : (
          <input
            className={INPUT}
            value={draft.name}
            onChange={(e) => set("name")(e.target.value)}
            placeholder="What should the AI call you?"
            autoComplete="name"
            aria-required
          />
        )}
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Where you live" error={error("place")}>
          {isMasked ? (
            <SecretInput
              alwaysMask={false}
              revealLabel="city"
              className={INPUT}
              value={draft.place}
              onChange={(e) => set("place")(e.target.value)}
              placeholder="City"
            />
          ) : (
            <input className={INPUT} value={draft.place} onChange={(e) => set("place")(e.target.value)} placeholder="City" />
          )}
        </Field>
        <Field label="Country" error={error("country")}>
          {isMasked ? (
            <SecretInput
              alwaysMask={false}
              revealLabel="country"
              className={INPUT}
              value={draft.country}
              onChange={(e) => set("country")(e.target.value)}
              autoComplete="country-name"
            />
          ) : (
            <input
              className={INPUT}
              value={draft.country}
              onChange={(e) => set("country")(e.target.value)}
              autoComplete="country-name"
            />
          )}
        </Field>
        <Field label="Date of birth" error={error("dob")}>
          <MaskedDateInput value={draft.dob} onChange={(val) => set("dob")(val)} masked={isMasked} />
        </Field>
        <Field label="What you do" error={error("job")}>
          {isMasked ? (
            <SecretInput
              alwaysMask={false}
              revealLabel="role"
              className={INPUT}
              value={draft.job}
              onChange={(e) => set("job")(e.target.value)}
              placeholder="Your work or role"
              autoComplete="organization-title"
            />
          ) : (
            <input
              className={INPUT}
              value={draft.job}
              onChange={(e) => set("job")(e.target.value)}
              placeholder="Your work or role"
              autoComplete="organization-title"
            />
          )}
        </Field>
      </div>
      <Field label="Interests" error={error("interests")}>
        {isMasked ? (
          <SecretInput
            alwaysMask={false}
            revealLabel="interests"
            className={INPUT}
            value={interests}
            onChange={(e) => {
              setInterests(e.target.value);
              setSaved(false);
            }}
            placeholder="Separated by commas, e.g. chess, music"
          />
        ) : (
          <input
            className={INPUT}
            value={interests}
            onChange={(e) => {
              setInterests(e.target.value);
              setSaved(false);
            }}
            placeholder="Separated by commas, e.g. chess, music"
          />
        )}
      </Field>
      {refused ? <p className="text-[11.5px] text-red-300/90">{refused}</p> : null}
      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={saving}
          className="primary-action inline-flex h-8 items-center gap-2 rounded-lg px-3 text-[12.5px] font-medium"
        >
          {saving ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
          {submitLabel}
        </button>
        {saved ? <span className="text-[11.5px] text-content/50">Saved. Your next reply uses it.</span> : null}
      </div>
    </form>
  );
}

/**
 * Compact step-by-step inline strip a new chat opens with while no profile is saved.
 * Shows ONE question at a time (Name -> City -> Country -> Work -> Interests -> Birthday)
 * with inline voice dictation on every step (no bulky multi-field box, no popup modal).
 * Uses ghost buttons to match Watchman's Chat UI styling.
 */
export function ProfileCard({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [stepIndex, setStepIndex] = useState(0);
  const [draft, setDraft] = useState<UserProfile>(EMPTY_PROFILE);
  const [interestsRaw, setInterestsRaw] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [voiceState, setVoiceState] = useState<DictationState>("idle");
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const step = PROFILE_STEPS[stepIndex] ?? PROFILE_STEPS[0]!;
  const isLast = stepIndex >= PROFILE_STEPS.length - 1;
  const assistantName = loadWakeIdentity().name || "Uma";
  const currentValue = stepValueFromDraft(draft, interestsRaw, step.key);

  const stepRef = useRef(step);
  stepRef.current = step;
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const interestsRef = useRef(interestsRaw);
  interestsRef.current = interestsRaw;
  const stepIndexRef = useRef(stepIndex);
  stepIndexRef.current = stepIndex;

  const dictationRef = useRef<Dictation | null>(null);

  const stopMic = () => {
    dictationRef.current?.stop();
    setVoiceState("idle");
  };

  useEffect(() => {
    return () => {
      dictationRef.current?.abort();
    };
  }, []);

  const commitSave = (nextDraft = draftRef.current, nextInterests = interestsRef.current) => {
    const profile: UserProfile = {
      ...nextDraft,
      interests: parseInterests(nextInterests),
    };
    const problems = profileProblems(profile);
    if (problems.name) {
      setStepIndex(0);
      setError(problems.name);
      return;
    }
    if (problems.dob) {
      setError(problems.dob);
      return;
    }
    if (saving) return;
    stopMic();
    setSaving(true);
    setError(null);
    storeProfile(profile)
      .then(() => {
        onSaved();
      })
      .catch((reason: unknown) => {
        setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => setSaving(false));
  };

  const setCurrentStepValue = (val: string) => {
    setError(null);
    if (step.key === "interests") {
      setInterestsRaw(val);
    } else {
      setDraft((prev) => ({ ...prev, [step.key]: val }));
    }
  };

  const goNext = () => {
    setError(null);
    if (step.key === "name" && !draft.name.trim()) {
      setError("Please enter or speak your name first.");
      return;
    }
    if (step.key === "dob" && draft.dob.trim()) {
      const probs = profileProblems({ ...draft, interests: parseInterests(interestsRaw) });
      if (probs.dob) {
        setError(probs.dob);
        return;
      }
    }
    if (isLast) {
      commitSave(draft, interestsRaw);
      return;
    }
    setStepIndex((i) => Math.min(PROFILE_STEPS.length - 1, i + 1));
  };

  const goBack = () => {
    setError(null);
    setStepIndex((i) => Math.max(0, i - 1));
  };

  const toggleStepMic = () => {
    setVoiceError(null);
    if (voiceState !== "idle") {
      stopMic();
      return;
    }
    if (!dictationRef.current) {
      dictationRef.current = new Dictation(
        {
          onText: (heard) => {
            const nav = detectSpokenStepNav(heard);
            if (nav === "skip" || nav === "next") {
              if (stepRef.current.key === "name" && !draftRef.current.name.trim()) {
                setError("Please say your name first.");
                return;
              }
              if (stepIndexRef.current >= PROFILE_STEPS.length - 1) {
                commitSave(draftRef.current, interestsRef.current);
              } else {
                setStepIndex((i) => Math.min(PROFILE_STEPS.length - 1, i + 1));
              }
              return;
            }
            if (nav === "back") {
              setStepIndex((i) => Math.max(0, i - 1));
              return;
            }
            if (nav === "done") {
              commitSave(draftRef.current, interestsRef.current);
              return;
            }
            const cleaned = cleanSpokenProfileValue(stepRef.current.key, heard);
            if (!cleaned) return;
            setError(null);
            if (stepRef.current.key === "interests") {
              setInterestsRaw(cleaned);
            } else {
              const key = stepRef.current.key;
              setDraft((prev) => ({ ...prev, [key]: cleaned }));
            }
          },
          onState: (next) => setVoiceState(next),
          onError: (msg) => {
            setVoiceState("idle");
            setVoiceError(msg);
          },
        },
        () => languageCode(dictationLanguage()),
      );
    }
    void dictationRef.current.start();
  };

  const hasName = draft.name.trim().length > 0;

  return (
    <section
      data-profile-step-card
      data-profile-step={step.key}
      aria-label="Quick profile setup"
      className="mx-auto w-full max-w-2xl rounded-xl border border-content/10 bg-surface/85 px-3.5 py-2.5 backdrop-blur-md"
    >
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-accent">
            Step {stepIndex + 1}/{PROFILE_STEPS.length} · {step.title}
          </span>
          <span className="truncate text-[12.5px] font-medium text-content">
            {step.question(assistantName)}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <div className="mr-1 hidden items-center gap-1 sm:flex" aria-hidden="true">
            {PROFILE_STEPS.map((s, idx) => (
              <span
                key={s.key}
                className={`h-1.5 rounded-full transition-all ${
                  idx === stepIndex
                    ? "w-4 bg-accent"
                    : idx < stepIndex
                      ? "w-1.5 bg-accent/50"
                      : "w-1.5 bg-content/15"
                }`}
              />
            ))}
          </div>
          <button
            type="button"
            aria-label="Not now"
            title="Not now"
            onClick={() => {
              stopMic();
              onClose();
            }}
            className="btn btn-ghost btn-xs grid size-6 place-items-center p-0 text-content/50 hover:text-content"
          >
            <X className="size-3.5" />
          </button>
        </div>
      </div>

      <form
        className="flex flex-wrap items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          goNext();
        }}
      >
        <input
          data-profile-step-input
          className="h-8 min-w-[180px] flex-1 rounded-lg border border-content/15 bg-content/[0.03] px-2.5 text-[13px] text-content outline-none placeholder:text-content/35 focus:border-accent/60"
          type={step.inputType ?? "text"}
          value={currentValue}
          onChange={(e) => setCurrentStepValue(e.target.value)}
          placeholder={step.placeholder}
          autoComplete={step.autoComplete}
          aria-label={step.title}
          aria-required={step.required}
        />
        <button
          type="button"
          data-profile-step-mic
          onClick={toggleStepMic}
          aria-pressed={voiceState !== "idle"}
          title={
            voiceState === "idle"
              ? `Speak your ${step.title.toLowerCase()} (say "next", "skip", or "done")`
              : "Stop voice input"
          }
          className={`btn btn-ghost btn-xs inline-flex h-8 items-center gap-1 px-2 ${
            voiceState !== "idle" ? "text-accent" : "text-content/75"
          }`}
        >
          {voiceState === "transcribing" ? (
            <LoaderCircle className="size-3.5 animate-spin" />
          ) : (
            <Mic className="size-3.5" strokeWidth={2} />
          )}
          <span className="text-[11.5px]">
            {voiceState === "listening"
              ? "Listening…"
              : voiceState === "transcribing"
                ? "Heard…"
                : "Speak"}
          </span>
        </button>

        {stepIndex > 0 ? (
          <button
            type="button"
            data-profile-step-back
            onClick={goBack}
            className="btn btn-ghost btn-xs inline-flex h-8 items-center gap-1 px-2 text-[11.5px]"
          >
            <ArrowLeft className="size-3" />
            <span>Back</span>
          </button>
        ) : null}

        {!step.required && !isLast ? (
          <button
            type="button"
            data-profile-step-skip
            onClick={() => setStepIndex((i) => Math.min(PROFILE_STEPS.length - 1, i + 1))}
            className="btn btn-ghost btn-xs h-8 px-2 text-[11.5px] text-content/60"
          >
            Skip
          </button>
        ) : null}

        <button
          type="submit"
          data-profile-step-next
          disabled={saving}
          className="btn btn-ghost btn-xs inline-flex h-8 items-center gap-1 px-2.5 text-[12px] font-medium text-accent"
        >
          {saving ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
          <span>{isLast ? "Save" : "Next"}</span>
          {!isLast ? <ChevronRight className="size-3.5" /> : <Check className="size-3.5" />}
        </button>

        {hasName && !isLast ? (
          <button
            type="button"
            data-profile-step-finish
            disabled={saving}
            onClick={() => commitSave(draft, interestsRaw)}
            className="btn btn-ghost btn-xs h-8 px-2 text-[11.5px] text-content/65"
          >
            Finish
          </button>
        ) : null}
      </form>

      {error || voiceError ? (
        <p data-profile-step-error className="mt-1 text-[11px] text-red-400">
          {error ?? voiceError}
        </p>
      ) : null}
    </section>
  );
}
