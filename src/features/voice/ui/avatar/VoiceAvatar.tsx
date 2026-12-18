// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { Component, lazy, Suspense, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { isWebClient } from "../../../../platform/web/mode";
import { LoaderCircle } from "../../../../shared/ui/icons";
import { reportError } from "../../../notifications/model/errorNotices";
import {
  AVATAR_SIZES,
  avatarSnapshot,
  loadAvatarSize,
  parseAvatarPreferences,
  subscribeAvatarPreferences,
  voiceSources,
  type AvatarPreferences,
  type AvatarSize,
  type VoiceSources,
} from "../../model/avatar";
import { useBundledVoice, useBundledVoiceLookup } from "../../model/bundledVoice";
import { playClipSound, playTouchSound, stopClipSound } from "../../model/clipSounds";
import type { WorkState } from "../blob/WorkBlob";
import type { Said, Side } from "../../model/gestures";

/*
 * Voice mode's figure: a VRoid character, the one Watchman ships
 * (model/bundledVoice.ts) unless the owner chose another in Settings › Voice
 * (model/avatar.ts), or the blob when they chose it. Drawn by VoiceMode.tsx (the
 * panel and its pill) and by the floating bar (minibar/ui/BarVoice.tsx).
 *
 * The character's three.js code is fetched only here, when it is first shown
 * (React.lazy), so the app starts and weighs the same for the blob. While it
 * loads, a small loading circle shows (`CharacterLoading`; the owner, 2026-11-04:
 * the blob flashing first looked bad); the blob stands only when there is no
 * character to show, or it failed to load.
 *
 * Phone and browser (the web app, platform/web/mode.ts) keep the blob: the
 * character and its clips are files on the computer, picked with the
 * computer's own file dialog, and a character is 15 to 30 MB a time across
 * the phone's link.
 */

const VrmAvatar = lazy(() => import("./VrmAvatar"));

/** The VRoid character can be shown in this window: Watchman's own, not the web app. */
export const vroidSupported = (): boolean => !isWebClient();

/** The figure's size (model/avatar.ts `AVATAR_SIZES`), live: changed here or in another window. */
export function useAvatarSize(): AvatarSize {
  const id = useSyncExternalStore(subscribeAvatarPreferences, () => loadAvatarSize().id, () => loadAvatarSize().id);
  return AVATAR_SIZES.find((size) => size.id === id)!;
}

export function useAvatarPreferences(): AvatarPreferences {
  const raw = useSyncExternalStore(subscribeAvatarPreferences, avatarSnapshot, avatarSnapshot);
  return useMemo(() => parseAvatarPreferences(raw || null), [raw]);
}

/**
 * The character to draw, or null for the blob: the owner's, else the one
 * Watchman ships (model/bundledVoice.ts), with the bundled clips beside the
 * owner's (model/avatar.ts `voiceSources`).
 */
export function useVroidCharacter(): VoiceSources | null {
  const prefs = useAvatarPreferences();
  const bundled = useBundledVoice();
  return vroidSupported() ? voiceSources(prefs, bundled) : null;
}

/** Shown while the character is on its way: a small spinning circle where it will stand. */
function CharacterLoading() {
  return (
    <div
      role="status"
      aria-label="Loading the character"
      data-voice-loading=""
      className="pointer-events-none absolute inset-0 grid place-items-center"
    >
      <LoaderCircle className="size-6 animate-spin text-content/45" />
    </div>
  );
}

/**
 * What the error notice says when a character won't load: the file, then the
 * cause; the blob stands meanwhile. A texture the view could not read shows
 * up from three-vrm as "Cannot set properties of undefined (setting
 * 'colorSpace')", which says nothing to the owner, so that is put in words.
 */
export function avatarFailure(path: string, cause: string): string {
  const plain = cause.trim().replace(/\.+$/, "");
  const said = /colorSpace/.test(plain) ? `its textures could not be read (${plain})` : plain || "it would not load";
  return `${path}: ${said}. Voice mode shows the blob instead.`;
}

/** The blob, if the lazy import itself fails (an update replaced the chunk, say). */
class Fallback extends Component<{ blob: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.blob : this.props.children;
  }
}

export function VoiceAvatar({
  blob,
  state,
  muted,
  speaking,
  dancing = false,
  level,
  said,
  side,
  sounds = false,
}: {
  /** What stands when no character is chosen or found, or it failed; never while one loads. */
  blob: ReactNode;
  /**
   * The character makes its sounds with its animations (model/clipSounds.ts):
   * set in the main window's voice mode (VoiceMode.tsx), where replies are said.
   */
  sounds?: boolean;
  state: WorkState;
  muted: boolean;
  speaking: boolean;
  /** Dance entertainment mode: cycle dance clips synced with music. */
  dancing?: boolean;
  /** The reply's voice level, 0..1, for the mouth. */
  level: () => number;
  /** The reply last spoken, by id: the character gestures by its words (model/gestures.ts). */
  said?: Said | null;
  /** Where the figure stands, so the character walks in from that side. */
  side?: Side;
}) {
  const vroid = useVroidCharacter();
  /** The character that failed to load: the blob stands until another is chosen. */
  const [failed, setFailed] = useState("");
  const standing = !!vroid && failed !== vroid.character;
  /** The character that has its first pose on: the loading circle goes then. */
  const [readyFor, setReadyFor] = useState("");
  const prefs = useAvatarPreferences();
  const { looking } = useBundledVoiceLookup();
  // A sound playing stops when the character goes.
  useEffect(() => (sounds && standing ? () => stopClipSound() : undefined), [sounds, standing]);
  // When the 3D Expressive Blob stands in main VoiceMode (`sounds === true`), play the exact
  // same opening greeting ("Hi / Welcome back, <name>...") that VRoid plays on walk-in!
  useEffect(() => {
    if (!sounds || standing) return;
    if (looking && vroidSupported() && prefs.kind === "vroid") return;
    void playClipSound("walk_in_from_right");
    return () => stopClipSound();
  }, [sounds, standing, looking, prefs.kind]);
  // Nothing to draw yet, but the shipped character is still being looked for.
  if (!vroid && looking && vroidSupported() && prefs.kind === "vroid") return <CharacterLoading />;
  if (!vroid || !standing) return <>{blob}</>;
  const { character, folders, files, bundledClips } = vroid;
  return (
    <Fallback key={character} blob={blob}>
      {readyFor === character ? null : <CharacterLoading />}
      <Suspense fallback={null}>
        <VrmAvatar
          character={character}
          folders={folders}
          files={files}
          bundledClips={bundledClips}
          state={state}
          muted={muted}
          speaking={speaking}
          dancing={dancing}
          level={level}
          said={said}
          side={side}
          onClipStart={sounds ? (clip) => void playClipSound(clip) : undefined}
          onTouchReact={sounds ? (_area, reaction) => void playTouchSound(reaction.say) : undefined}
          onReady={() => setReadyFor(character)}
          onError={(cause) => {
            setFailed(character);
            reportError("voice:avatar", "Couldn't show the VRoid character", {
              say: "The character could not be shown, so voice mode shows the blob instead. Pick another character, or try again.",
              details: avatarFailure(character, cause),
            });
          }}
        />
      </Suspense>
    </Fallback>
  );
}
