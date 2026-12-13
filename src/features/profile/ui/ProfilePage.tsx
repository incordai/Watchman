// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useSyncExternalStore } from "react";
import { LoaderCircle, Shield, User, Users, Zap } from "../../../shared/ui/icons";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { EMPTY_PROFILE, loadProfile, profileSnapshot, subscribeProfile, type ProfileState } from "../model/userProfile";
import { ProfileForm } from "./ProfileForm";
import { ProfilePeopleCard } from "./ProfilePeopleCard";
import { PrivacyVaultPanel } from "./PrivacyVaultPanel";
import { CryptoPaymentsCard } from "./CryptoPaymentsCard";
import { Group, SettingsTabs } from "../../settings/ui/settingsControls";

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
 * Settings › Profile: who the AI is talking to, key people, crypto payments, and Privacy Shield.
 * Follows the same `SettingsTabs` + `Group` card styling as the rest of Settings.
 */
export function ProfilePage() {
  const state = useUserProfile();
  return (
    <SettingsTabs
      label="Profile sections"
      tabs={[
        {
          id: "about",
          label: "About",
          icon: <User className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />,
          description:
            "Every chat, agent and voice reply knows who is asking: it calls you by your name and fits its answers to you. Only your name is needed.",
          content: (
            <Group
              title="About you"
              description="Every chat, agent and voice reply knows who is asking: it calls you by your name and fits its answers to you. Only your name is needed. It is kept in your memory and goes in front of each AI turn as one short line."
            >
              <div className="p-4">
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
            </Group>
          ),
        },
        {
          id: "people",
          label: "People",
          icon: <Users className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />,
          description:
            "People you tagged with a specific relationship (Family, Friends, Business, Home & Services) in Settings › DNA appear here.",
          content: <ProfilePeopleCard />,
        },
        {
          id: "payments",
          label: "Payments",
          icon: <Zap className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />,
          description:
            "Non-custodial Web3 addresses (BNB, ETH, Polygon, Base) and WalletConnect v2 mobile wallet push approvals.",
          content: <CryptoPaymentsCard onChanged={() => void loadProfile(true)} />,
        },
        {
          id: "privacy",
          label: "Privacy",
          icon: <Shield className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />,
          description:
            "Control what stays locally on your device vs what cloud AI sees, and manage your local Privacy Vault.",
          content: <PrivacyVaultPanel onChanged={() => void loadProfile(true)} />,
        },
      ]}
    />
  );
}
