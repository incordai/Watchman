// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

type ImeKeyboardEvent = Pick<KeyboardEvent, "isComposing" | "keyCode">;

export function isImeComposition(event: ImeKeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}
