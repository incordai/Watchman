// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { appLog } from "../../../../shared/appLog";
import type { WorkPhase } from "../../model/agentActivity";
import type { ClipRole } from "../../model/avatar";
import { clipsByName } from "../../model/gestures";

/*
 * What the voice character does, in `watchman.log` (the owner watched it never sit while an agent
 * worked, 2026-11-12, and nothing said why): each clip that starts, with the pose and the agent's
 * work phase it was picked by and the props it needs, and each clip or prop that would not load.
 * Before this, a load failure was only a `console.warn` in a window nobody had open.
 */

/** The name a clip is known by: its pack name, else its file's name. */
function nameOf(path: string): string {
  return clipsByName([path]).keys().next().value ?? (path.split(/[\\/]/).pop() ?? path);
}

/**
 * The line for a clip that started (`path` null: the character stands with none). `needs` are the
 * props the clip sits at or holds; `available` the props that loaded, null when the prop stage did
 * not load at all. `missing` is what the clip needs and the stage cannot show.
 */
export function clipStartLine(input: {
  path: string | null;
  role: ClipRole;
  phase: WorkPhase | null;
  needs: readonly string[];
  available: readonly string[] | null;
}): string {
  const missing = input.needs.filter((need) => !(input.available ?? []).includes(need));
  const list = (items: readonly string[]) => (items.length ? items.join(",") : "none");
  return [
    `clip=${input.path ? nameOf(input.path) : "none"}`,
    `role=${input.role}`,
    `phase=${input.phase ?? "none"}`,
    `props=${list(input.needs)}`,
    `missing=${list(missing)}`,
    `stage=${input.available === null ? "no" : "yes"}`,
  ].join(" ");
}

/** A clip started: one line in the log. */
export function logClipStart(input: Parameters<typeof clipStartLine>[0]) {
  appLog("voice.clip", clipStartLine(input));
}

/**
 * The line for the props sized to the character (vrmProps.ts `propScale`): her hips and body
 * width, and the scale given the props, so a prop out of size can be read off the log.
 */
export function propsFittedLine(
  size: { hips: number; width: number },
  scale: { size: number; desk: number },
  deskWidth: number,
): string {
  const m = (n: number) => n.toFixed(3);
  return `hips=${m(size.hips)} width=${m(size.width)} scale=${m(scale.size)} deskScale=${m(scale.desk)} deskWidth=${m(deskWidth)}`;
}

/** The props were sized to the character: one line in the log. */
export function logPropsFitted(...input: Parameters<typeof propsFittedLine>) {
  appLog("voice.props_fitted", propsFittedLine(...input));
}

/** The words of an error, for one log line. */
export function whyFailed(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A clip, a prop or the props would not load. */
export function logLoadFailed(kind: "clip" | "prop" | "props", path: string, error: unknown) {
  appLog(`voice.${kind}_failed`, `${path} ${whyFailed(error)}`.trim());
}
