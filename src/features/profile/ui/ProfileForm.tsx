// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState, type ReactNode } from "react";
import { Eye, LoaderCircle, Mic, X } from "../../../shared/ui/icons";
import { SecretInput } from "../../../shared/ui/PrivateText";
import { useMaskEmails } from "../../settings/model/displayPrefs";
import { TellAboutYouModal } from "./TellAboutYouModal";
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
 * The card a chat opens with while no profile is saved. Closing it hides it
 * for this chat only; a new chat asks again, until the name is given.
 */
export function ProfileCard({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  return (
    <section
      aria-label="Tell the AI who you are"
      className="mx-auto w-full max-w-xl rounded-xl border border-content/10 bg-surface/95 p-4 shadow-lg"
    >
      <div className="mb-3 flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-[14px] font-semibold text-content">Tell the AI who you are</h2>
          <p className="mt-1 text-[12px] leading-relaxed text-content/50">
            Your name is all it needs, so every chat and agent can call you by it. The rest is up to you, and you can
            change it any time in Settings › Profile.
          </p>
        </div>
        <button
          type="button"
          aria-label="Not now"
          title="Not now"
          onClick={onClose}
          className="grid size-6 shrink-0 place-items-center rounded-md text-content/50 hover:bg-content/10 hover:text-content"
        >
          <X className="size-3.5" />
        </button>
      </div>
      <ProfileForm initial={EMPTY_PROFILE} submitLabel="Save" onSaved={onSaved} />
    </section>
  );
}
