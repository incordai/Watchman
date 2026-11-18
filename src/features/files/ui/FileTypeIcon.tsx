// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { memo, useMemo, useSyncExternalStore } from "react";
import { resolveFileIcon, resolveFolderIcon, type IconPack } from "./resolveFileIcon";

type Props = {
  name: string;
  isDir: boolean;
  isOpen?: boolean;
  isRoot?: boolean;
  size?: number;
};

/**
 * The Material icon pack inlines every glyph as a component — ~1.1 MB, the
 * single largest thing in the boot chunk, for 16px decorations. Load it after
 * first paint and hold a same-sized blank until it lands, so the app starts
 * without it and nothing reflows when it arrives.
 */
let pack: IconPack | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function loadPack() {
  if (pack || loading) return;
  loading = import("react-material-icon-theme").then((mod) => {
    pack = mod;
    for (const listener of listeners) listener();
  });
}

function subscribe(onStoreChange: () => void) {
  listeners.add(onStoreChange);
  loadPack();
  return () => {
    listeners.delete(onStoreChange);
  };
}

function getSnapshot() {
  return pack;
}

/** Filename maps to the matching Material Icon Theme icon. */
export const FileTypeIcon = memo(function FileTypeIcon({
  name,
  isDir,
  isOpen = false,
  isRoot = false,
  size = 16,
}: Props) {
  const icons = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const iconName = icons
    ? isDir
      ? resolveFolderIcon(icons, name, isOpen, isRoot)
      : resolveFileIcon(icons, name)
    : "";
  const svg = icons?.getIconSvg(iconName) ?? "";
  // React compares this prop by identity. A fresh object replaces the SVG
  // subtree even when the glyph is unchanged (for example, on resize).
  const markup = useMemo(() => ({ __html: svg }), [svg]);

  if (!icons) {
    return (
      <span
        aria-hidden
        className="inline-block shrink-0"
        style={{ width: size, height: size }}
      />
    );
  }

  return (
    <span
      aria-hidden
      className="material-icon inline-block shrink-0 align-middle"
      style={{ width: size, height: size }}
      dangerouslySetInnerHTML={markup}
    />
  );
});
