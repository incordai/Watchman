// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import qrcode from "qrcode-generator";
import { useMemo } from "react";

/*
 * A QR code for `text`, drawn as one SVG path (no HTML strings injected).
 * Dark modules on a light square with the standard 4-module quiet zone, in
 * every theme: phone cameras read dark-on-light. Error correction M (15%).
 * Used by Settings › Phones & devices › Away from home
 * (`features/phones/ui/PhoneLinkCard.tsx`) for the phone's pairing link; the
 * phone reads it with its camera, or in the app (`platform/link/qrScan.ts`).
 */

/** Modules of the code for `text`, row by row (true is dark). */
export function qrModules(text: string): boolean[][] {
  const qr = qrcode(0, "M");
  qr.addData(text, "Byte");
  qr.make();
  const size = qr.getModuleCount();
  return Array.from({ length: size }, (_, row) => Array.from({ length: size }, (_, col) => qr.isDark(row, col)));
}

/** The quiet zone around the code, in modules (the QR standard's minimum). */
export const QUIET_ZONE = 4;

export function QrCode({ text, size = 192, label }: { text: string; size?: number; label: string }) {
  const { path, extent } = useMemo(() => {
    const modules = qrModules(text);
    const parts: string[] = [];
    modules.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark) parts.push(`M${x + QUIET_ZONE} ${y + QUIET_ZONE}h1v1h-1z`);
      }),
    );
    return { path: parts.join(""), extent: modules.length + QUIET_ZONE * 2 };
  }, [text]);
  return (
    <svg
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox={`0 0 ${extent} ${extent}`}
      shapeRendering="crispEdges"
      className="shrink-0 rounded-md"
    >
      <rect width={extent} height={extent} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}
