// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

const PLATFORM = typeof navigator !== "undefined" ? navigator.platform : "";
const USER_AGENT = typeof navigator !== "undefined" ? navigator.userAgent : "";

/** iPhone and iPad. An iPad asking for desktop sites says "MacIntel", but a
 *  Mac has no touch screen. Only the web client ever runs on these. */
export const IS_IOS =
  /iPhone|iPad|iPod/.test(PLATFORM) ||
  (PLATFORM === "MacIntel" &&
    typeof navigator !== "undefined" &&
    navigator.maxTouchPoints > 1);

/** Android reports a Linux platform; only the web client runs there. */
export const IS_ANDROID = /Android/i.test(USER_AGENT);

export const IS_MAC = !IS_IOS && /Mac/.test(PLATFORM);

export const IS_WIN = /Win/i.test(PLATFORM);

export const IS_LINUX = !IS_ANDROID && /Linux/i.test(PLATFORM);

/** Native desktop blur on macOS/Windows; transparency-only glass on Linux. */
export const HAS_NATIVE_GLASS = IS_MAC || IS_WIN || IS_LINUX;

export const MOD = IS_MAC ? "⌘" : "Ctrl+";
export const ALT = IS_MAC ? "⌥" : "Alt+";
export const SHIFT = IS_MAC ? "⇧" : "Shift+";
