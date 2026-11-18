// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { isWebClient } from "../web/mode";

let asked: Promise<boolean> | null = null;

/**
 * Whether this window is the hidden one of `watchman serve` (a server, such as
 * a cloud box): Rust hides it (`src-tauri/src/lib.rs` setup) and answers
 * `runtime_serving` (`src-tauri/src/runtime/serve.rs`). A browser on the
 * bridge never is. Asked once per launch; a window that can't ask is a
 * desktop's, so it keeps everything it had.
 */
export function windowIsServing(): Promise<boolean> {
  if (isWebClient()) return Promise.resolve(false);
  asked ??= invoke<boolean>("runtime_serving").then(
    (serving) => serving === true,
    () => false,
  );
  return asked;
}

/**
 * Starts `start` unless this is a server's hidden window, and returns what
 * stops it (or the start, while the answer is still coming). For the
 * desktop-only watchers nobody sees on a server, whose engine reads a box's
 * engine refuses without its key (only the runtime sends it, `runtime/engine.rs`
 * `with_key`): the decision cards (`IncordCardToasts.tsx`), the voice status
 * (`useVoiceStatus.ts`), and App.tsx's project list and run recovery. A phone
 * reaches the engine through the runtime instead.
 */
export function unlessServing(start: () => (() => void) | void): () => void {
  let cancelled = false;
  let stop: (() => void) | void;
  void windowIsServing().then((serving) => {
    if (!cancelled && !serving) stop = start();
  });
  return () => {
    cancelled = true;
    stop?.();
  };
}
