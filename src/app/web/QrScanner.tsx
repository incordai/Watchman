// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState } from "react";
import { decodeCanvas, isPairingLink } from "../../platform/link/qrScan";

/** How often a camera frame is read for a code. */
const SCAN_EVERY_MS = 250;
/** Frames are read at this width at most: enough for a code, light on the phone. */
const MAX_FRAME_WIDTH = 720;

/**
 * Full-screen camera view that reads the pairing QR code shown by Watchman on
 * the computer (`shared/ui/QrCode.tsx`), and hands its link to `onLink`. Opened
 * from the pairing page (`LinkSignIn.tsx`); decoding is `platform/link/qrScan.ts`.
 * The camera is the back one, asked for once; it stops when this closes.
 */
export function QrScanner({ onLink, onClose }: { onLink: (link: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const canvas = document.createElement("canvas");

    const scan = async () => {
      const element = video.current;
      if (stopped || !element) return;
      if (element.readyState >= element.HAVE_CURRENT_DATA && element.videoWidth > 0) {
        const scale = Math.min(1, MAX_FRAME_WIDTH / element.videoWidth);
        canvas.width = Math.round(element.videoWidth * scale);
        canvas.height = Math.round(element.videoHeight * scale);
        canvas.getContext("2d", { willReadFrequently: true })?.drawImage(element, 0, 0, canvas.width, canvas.height);
        const text = await decodeCanvas(canvas);
        if (stopped) return;
        if (text && isPairingLink(text)) {
          onLink(text);
          return;
        }
        if (text) setProblem("That code isn't a Watchman pairing code. Scan the one on your computer.");
      }
      timer = setTimeout(() => void scan(), SCAN_EVERY_MS);
    };

    if (!navigator.mediaDevices?.getUserMedia) {
      setProblem("This browser can't use the camera here. Paste the link instead.");
      return;
    }
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: "environment" }, audio: false })
      .then((media) => {
        if (stopped) {
          media.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = media;
        const element = video.current;
        if (!element) return;
        element.srcObject = media;
        void element.play().catch(() => undefined);
        void scan();
      })
      .catch((reason: unknown) => {
        const name = (reason as { name?: string } | null)?.name;
        setProblem(
          name === "NotAllowedError"
            ? "Watchman wasn't allowed to use the camera. Allow it in the phone's settings, or paste the link instead."
            : "The camera couldn't start. Paste the link instead.",
        );
      });
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [onLink]);

  return (
    <div
      data-qr-scanner
      className="fixed inset-0 z-50 flex flex-col bg-black text-white"
      style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      <div className="relative flex-1 overflow-hidden">
        <video ref={video} playsInline muted className="absolute inset-0 h-full w-full object-cover" />
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="size-64 rounded-2xl border-2 border-white/80" />
        </div>
      </div>
      <div className="flex flex-col gap-3 px-6 py-5">
        <p className="text-center text-[14px] leading-5 text-white/80">
          {problem ?? "Point the camera at the code on your computer's screen."}
        </p>
        <button type="button" onClick={onClose} className="h-11 rounded-lg bg-white/15 text-[15px] font-medium active:opacity-80">
          Cancel
        </button>
      </div>
    </div>
  );
}
