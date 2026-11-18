// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { readBinaryFile } from "../../../platform/tauri/fs";

const MIME: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

/** The largest picture an option may show; a bigger file is left undrawn. */
const MAX_PREVIEW_BYTES = 8 * 1024 * 1024;

/**
 * The picture at `path` (an option's `preview`, `questionVisuals.ts`) as an address an <img> can
 * show, or null until it is read or when it cannot be. Read through the app and shown from memory,
 * so the asset protocol is not opened to wherever the agent saved it; freed when the card goes.
 */
export function usePreviewUrl(path: string | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    if (!path) return;
    let gone = false;
    let made: string | null = null;
    readBinaryFile(path)
      .then((bytes) => {
        if (gone || bytes.byteLength > MAX_PREVIEW_BYTES) return;
        const type = MIME[path.split(".").pop()?.toLowerCase() ?? ""] ?? "image/png";
        made = URL.createObjectURL(new Blob([bytes.slice()], { type }));
        setUrl(made);
      })
      .catch(() => undefined);
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [path]);
  return url;
}
