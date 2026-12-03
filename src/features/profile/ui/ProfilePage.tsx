// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useSyncExternalStore } from "react";
import { LoaderCircle } from "../../../shared/ui/icons";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { EMPTY_PROFILE, loadProfile, profileSnapshot, subscribeProfile, type ProfileState } from "../model/userProfile";
import { ProfileForm } from "./ProfileForm";
import { ProfilePeopleCard } from "./ProfilePeopleCard";
import { PrivacyVaultPanel } from "./PrivacyVaultPanel";
import { CryptoPaymentsCard } from "./CryptoPaymentsCard";
import { InfoTooltip } from "../../settings/ui/settingsControls";

/** The shared profile (`userProfile.ts`), read again when a screen asking for it opens. */
export function useUserProfile(): ProfileState {
  const state = useSyncExternalStore(subscribeProfile, profileSnapshot);
  useEffect(() => {
    loadProfile(true).then(
      () => clearError("profile:read"),
      (reason: unknown) => reportError("profile:read", "Couldn't read your profile", { say: "Your profile did not load. Try again in a moment.", details: reasonText(reason) }),
    );
  }, []);
  return state;
}

/**
 * Settings › Profile: who the AI is talking to. Every field but the name can
 * be left empty and filled in later. Opened from the settings rail
 * (settings/ui/SettingsView.tsx).
 */
export function ProfilePage() {
  const state = useUserProfile();
  return (
    <section>
      <div className="flex items-center gap-1.5 pb-2.5">
        <h2 className="text-[13px] font-semibold text-content">About you</h2>
        <InfoTooltip text="Every chat, agent and voice reply knows who is asking: it calls you by your name and fits its answers to you. Only your name is needed. It is kept in your memory and goes in front of each AI turn as one short line." />
      </div>
      <div className="rounded-md border border-content/10 bg-content/3 p-4">
        {state.status === "loading" ? (
          <p className="flex items-center gap-2 text-[12px] text-content/50">
            <LoaderCircle className="size-3.5 animate-spin" />
            Reading your profile…
          </p>
        ) : state.status === "unavailable" ? (
          <p className="text-[12px] leading-relaxed text-content/55">
            This machine's memory engine doesn't keep a profile yet. It will once the engine is updated.
          </p>
        ) : (
          <ProfileForm
            key={state.status === "saved" ? "saved" : "none"}
            initial={state.status === "saved" ? state.profile : EMPTY_PROFILE}
            submitLabel={state.status === "saved" ? "Save changes" : "Save"}
          />
        )}
      </div>
      <ProfilePeopleCard />
      <CryptoPaymentsCard onChanged={() => void loadProfile(true)} />
      <PrivacyVaultPanel onChanged={() => void loadProfile(true)} />
    </section>
  );
}
