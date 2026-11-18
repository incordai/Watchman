// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import jsQR from "jsqr";
import { describe, expect, it } from "vitest";
import { qrModules, QUIET_ZONE } from "./QrCode";

/** The code drawn as RGBA pixels, `scale` per module, with its quiet zone. */
function draw(modules: boolean[][], scale: number) {
  const extent = (modules.length + QUIET_ZONE * 2) * scale;
  const pixels = new Uint8ClampedArray(extent * extent * 4).fill(255);
  modules.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (!dark) return;
      for (let dy = 0; dy < scale; dy += 1) {
        for (let dx = 0; dx < scale; dx += 1) {
          const at = (((y + QUIET_ZONE) * scale + dy) * extent + (x + QUIET_ZONE) * scale + dx) * 4;
          pixels[at] = pixels[at + 1] = pixels[at + 2] = 0;
        }
      }
    }),
  );
  return { pixels, extent };
}

describe("the pairing QR code", () => {
  it("reads back as the exact pairing link, key and all", () => {
    const link = "https://phone.example.test/#v=1&a=user_2x9QkLmN&c=K7M2Q9XA&k=AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8&e=pc-01.home";
    const { pixels, extent } = draw(qrModules(link), 4);
    expect(jsQR(pixels, extent, extent)?.data).toBe(link);
  });
});
