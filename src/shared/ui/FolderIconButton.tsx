// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { FolderOpen } from "./icons";
import { revealPath } from "../../platform/tauri/fs";

export interface FolderIconButtonProps {
  /** Filesystem path revealed only in tooltip and opened on click. */
  path: string;
  /** Accessible label prefix (default: "Open folder"). */
  label?: string;
  /** Optional extra classes on the button. */
  className?: string;
  /** Optional size class for the icon (default: "size-3.5"). */
  iconClassName?: string;
}

/**
 * Replaces visible raw filesystem paths with a compact clickable folder icon.
 * The full path is kept out of open UI text and shown only on hover tooltip;
 * clicking opens/reveals the folder directly in Finder / Explorer.
 */
export function FolderIconButton({
  path,
  label = "Open folder",
  className = "",
  iconClassName = "size-3.5",
}: FolderIconButtonProps) {
  if (!path.trim()) return null;
  return (
    <button
      type="button"
      aria-label={`${label}: ${path}`}
      title={path}
      onClick={(event) => {
        event.stopPropagation();
        void revealPath(path);
      }}
      className={`inline-flex shrink-0 items-center justify-center rounded-md p-1 text-content/45 transition-colors hover:bg-content/10 hover:text-content focus-visible:outline-2 focus-visible:outline-accent ${className}`.trim()}
    >
      <FolderOpen className={iconClassName} strokeWidth={1.75} />
    </button>
  );
}
