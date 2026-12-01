// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { createContext } from "react";

/**
 * DOM slot inside `SettingsHeaderBar` right beside the section title (`Settings / <Page>`),
 * letting a settings page portal a compact top-bar control (such as the Secrets project dropdown)
 * into the window header rather than stacking controls inside the page body.
 */
export const SettingsHeaderSlot = createContext<HTMLDivElement | null>(null);
