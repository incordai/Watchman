// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { createContext } from "react";

/**
 * Whether the transcript around a reply is on screen. Provided by
 * AgentTranscript.tsx (its `visible` prop) and read by AgentMarkdown.tsx, so a
 * reply's reveal clock stops while a pooled or background tab stays mounted.
 */
export const TranscriptVisibility = createContext(true);
