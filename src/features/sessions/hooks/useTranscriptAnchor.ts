// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import {
  loadTranscriptAnchor,
  TRANSCRIPT_ANCHOR_CHANGE_EVENT,
} from "../../settings/model/appearance";

/** Subscribes to prompt-to-top changes triggered by saveTranscriptAnchor(). */
export function useTranscriptAnchor(): boolean {
  const [anchor, setAnchor] = useState<boolean>(loadTranscriptAnchor);
  useEffect(() => {
    const onChange = (event: Event) => {
      setAnchor((event as CustomEvent<boolean>).detail === true);
    };
    window.addEventListener(TRANSCRIPT_ANCHOR_CHANGE_EVENT, onChange);
    return () =>
      window.removeEventListener(TRANSCRIPT_ANCHOR_CHANGE_EVENT, onChange);
  }, []);
  return anchor;
}
