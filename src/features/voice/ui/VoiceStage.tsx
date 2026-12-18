// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { lazy, Suspense, type ReactNode, type Ref } from "react";
import { WorkBlob, type BlobColours, type WorkState } from "./blob/WorkBlob";
import { VoiceAvatar } from "./avatar/VoiceAvatar";
import type { StageSize } from "../model/avatar";
import type { Said, Side } from "../model/gestures";

const ExpressiveBlobAvatar = lazy(() => import("./blob/ExpressiveBlobAvatar"));

/*
 * Where voice mode's figure stands: the owner's VRoid character, or the blob,
 * on nothing but a thin see-through bar under its feet that holds the
 * buttons (the owner, 2026-10-30: "no frame … just a transparent bar where it
 * stands"). One layout for both figures, so they can't drift apart: the
 * character fills the space head to feet (VrmAvatar.tsx frames it from its own
 * bounds), the blob sits at the bottom of the same space, its foot on the bar.
 *
 * Used by VoiceMode.tsx (the panel and its minimised pill) and, without a bar
 * (the floating bar's pill is the bar), by minibar/ui/BarVoice.tsx.
 */

export function VoiceStage({
  size,
  state,
  status,
  muted,
  speaking,
  userSpeaking = false,
  asking = false,
  startled = false,
  longIdle = false,
  dancing = false,
  level,
  colours,
  swell,
  onFigureClick,
  bar,
  said,
  side,
  sounds = false,
  figure = true,
}: {
  /** The figure stands over its bar; false where there is no room for it (VoiceMode.tsx): the bar alone. */
  figure?: boolean;
  /** The reply last spoken, by id: the character gestures by its words. */
  said?: Said | null;
  /** The character makes its sounds here (model/clipSounds.ts): the main window's voice mode, where replies are said. */
  sounds?: boolean;
  /** Where the figure stands, so the character walks in from that side. */
  side?: Side;
  size: StageSize;
  state: WorkState;
  /** What it is doing, in words (the figure's label for a screen reader). */
  status: string;
  muted: boolean;
  speaking: boolean;
  /** True while the user is actively speaking or dictating. */
  userSpeaking?: boolean;
  /** True when Uma is asking the user a question or awaiting confirmation. */
  asking?: boolean;
  /** True on sudden interrupt / error / surprise wake. */
  startled?: boolean;
  /** True when idle for a long time or asleep. */
  longIdle?: boolean;
  /** Dance entertainment mode: character dances with bundled music. */
  dancing?: boolean;
  /** The reply's voice level, 0..1, read every frame: the character's mouth. */
  level: () => number;
  colours: BlobColours;
  /** The blob's holder, which the caller scales with the voice; it grows up from the bar. */
  swell?: Ref<HTMLDivElement>;
  /** A tap on the figure: interrupts a reply. */
  onFigureClick?: () => void;
  /** The buttons on the bar under the figure; none where the figure stands on something else. */
  bar?: ReactNode;
}) {
  return (
    <div data-voice-stage="" className="flex flex-col items-center">
      {figure ? (
      <div
        role="button"
        tabIndex={-1}
        aria-label={speaking ? "Interrupt the reply" : status}
        title={speaking ? "Tap to interrupt" : undefined}
        onClick={onFigureClick}
        className="relative shrink-0"
        style={{ width: size.width, height: size.height, cursor: speaking ? "pointer" : "default" }}
      >
        <VoiceAvatar
          state={state}
          muted={muted}
          speaking={speaking}
          dancing={dancing}
          level={level}
          said={said}
          side={side}
          sounds={sounds}
          blob={
            <div className="absolute inset-x-0 bottom-0 flex justify-center">
              <div
                ref={swell}
                data-voice-blob=""
                className="origin-bottom will-change-transform"
                style={{ width: size.blob, height: size.blob }}
              >
                <Suspense
                  fallback={
                    <WorkBlob
                      state={state}
                      status={status}
                      size={size.blob}
                      readout={false}
                      clip={false}
                      glow={false}
                      colours={colours}
                      steady
                      calm={size.blob < 100}
                    />
                  }
                >
                  <ExpressiveBlobAvatar
                    state={state}
                    speaking={speaking}
                    muted={muted}
                    userSpeaking={userSpeaking}
                    asking={asking}
                    startled={startled}
                    longIdle={longIdle}
                    level={level}
                    compact={size.blob < 120}
                    width={size.blob}
                    height={size.blob}
                  />
                </Suspense>
              </div>
            </div>
          }
        />
      </div>
      ) : null}
      {bar ? (
        <div role="toolbar" aria-label="Voice mode" data-voice-bar="" className="voice-stage-bar relative z-10 -mt-px">
          {bar}
        </div>
      ) : null}
    </div>
  );
}
