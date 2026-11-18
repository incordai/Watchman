// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { qrModules, QUIET_ZONE } from "../../shared/ui/QrCode";
import { decodePixels, isPairingLink } from "./qrScan";

/** The code drawn as RGBA pixels on a grey background, as a camera would see a screen. */
function photo(text: string, scale: number, margin: number) {
  const modules = qrModules(text);
  const code = (modules.length + QUIET_ZONE * 2) * scale;
  const extent = code + margin * 2;
  const pixels = new Uint8ClampedArray(extent * extent * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = pixels[i + 1] = pixels[i + 2] = 90;
    pixels[i + 3] = 255;
  }
  for (let y = 0; y < code; y += 1) {
    for (let x = 0; x < code; x += 1) {
      const mx = Math.floor(x / scale) - QUIET_ZONE;
      const my = Math.floor(y / scale) - QUIET_ZONE;
      const dark = modules[my]?.[mx] === true;
      const at = ((y + margin) * extent + x + margin) * 4;
      pixels[at] = pixels[at + 1] = pixels[at + 2] = dark ? 0 : 255;
    }
  }
  return { pixels, extent };
}

const LINK = "https://pair.example.test/#v=1&a=u1&c=K7M2Q9XA&k=AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8&e=pc";

describe("reading the pairing code in the phone app", () => {
  it("finds the pairing link in a camera frame with the code somewhere in it", () => {
    const { pixels, extent } = photo(LINK, 5, 60);
    const text = decodePixels(pixels, extent, extent);
    expect(text).toBe(LINK);
    expect(isPairingLink(text!)).toBe(true);
  });

  it("finds nothing in a frame without a code", () => {
    const blank = new Uint8ClampedArray(200 * 200 * 4).fill(128);
    expect(decodePixels(blank, 200, 200)).toBeNull();
  });

  it("tells a pairing link from any other code", () => {
    expect(isPairingLink("https://example.test/menu")).toBe(false);
    expect(isPairingLink("http://192.168.1.3:6768/")).toBe(false);
    expect(isPairingLink(LINK)).toBe(true);
  });
});
