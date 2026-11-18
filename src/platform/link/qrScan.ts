// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import jsQR from "jsqr";

/*
 * Reading the pairing QR code inside the phone app. An app added to the home
 * screen on iPhone keeps its own storage, apart from the browser, so the code
 * must be read IN the app for the pairing to land there; the phone's own camera
 * app would open it in the browser instead. Shown by `app/web/QrScanner.tsx`
 * from the pairing page (`app/web/LinkSignIn.tsx`); the code itself is drawn by
 * `shared/ui/QrCode.tsx` on the computer.
 *
 * The browser's own reader (`BarcodeDetector`, Android Chrome) is used where it
 * exists; elsewhere (iPhone) the frame is decoded here with jsQR.
 */

type Detector = { detect(source: ImageBitmapSource): Promise<{ rawValue: string }[]> };
type DetectorClass = new (options: { formats: string[] }) => Detector;

let native: Detector | null | undefined;

function nativeDetector(): Detector | null {
  if (native !== undefined) return native;
  const Class = (globalThis as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
  try {
    native = Class ? new Class({ formats: ["qr_code"] }) : null;
  } catch {
    native = null;
  }
  return native;
}

/** The text of a QR code in one frame of RGBA pixels, or null when there is none. */
export function decodePixels(pixels: Uint8ClampedArray, width: number, height: number): string | null {
  return jsQR(pixels, width, height, { inversionAttempts: "dontInvert" })?.data ?? null;
}

/** The text of a QR code in the canvas's current frame, or null. */
export async function decodeCanvas(canvas: HTMLCanvasElement): Promise<string | null> {
  const detector = nativeDetector();
  if (detector) {
    try {
      const found = await detector.detect(canvas);
      if (found.length > 0) return found[0]!.rawValue;
      return null;
    } catch {
      // The browser's reader can refuse a frame; decode it here instead.
    }
  }
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context || canvas.width === 0 || canvas.height === 0) return null;
  const frame = context.getImageData(0, 0, canvas.width, canvas.height);
  return decodePixels(frame.data, frame.width, frame.height);
}

/** Whether a scanned text is a pairing link (as `pairing.ts` parsePairingLink reads them). */
export const isPairingLink = (text: string) => text.includes("#") && text.includes("k=") && text.includes("v=");
