// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { createContext } from "react";

/** A dedicated native popup already owns positioning, clipping, and its shadow. */
export const NativePopupHost = createContext<HTMLElement | null>(null);
