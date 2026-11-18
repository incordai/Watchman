// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useState, type FormEvent } from "react";
import { QrScanner } from "./QrScanner";

/**
 * The hosted phone app's first page, before this phone is paired with a
 * computer. Shown by `main.tsx` while `platform/link/linkBoot.ts` waits on
 * `requestSignIn(…, "link")`; `onLink` hands it the pasted pairing link, and a
 * link that doesn't pair comes back here with `message` saying why. Opening
 * the link itself (from the QR code or a message) pairs without this page.
 * The link comes from Watchman on the computer: Settings › Phones & devices ›
 * Away from home (`features/phones/ui/PhoneLinkCard.tsx`). Sibling: the LAN
 * client's token page, `WebSignIn.tsx`.
 */
export function LinkSignIn({ message, onLink }: { message?: string; onLink: (link: string) => void }) {
  const [link, setLink] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const scanned = useCallback(
    (value: string) => {
      setScanning(false);
      onLink(value);
    },
    [onLink],
  );

  if (scanning) return <QrScanner onLink={scanned} onClose={() => setScanning(false)} />;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = link.trim();
    if (!value.includes("k=")) {
      setError(
        /^https?:\/\/[^#]+$/i.test(value)
          ? "That is your computer's address on your home network, not a pairing link. On the same Wi-Fi, open it in this phone's browser instead; away from home, use Pair a phone on your computer."
          : "Paste the whole pairing link from Watchman on your computer.",
      );
      return;
    }
    onLink(value);
  };

  return (
    <div
      data-link-sign-in
      className="flex min-h-dvh flex-col bg-background-base text-content"
      style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 px-6 py-10">
        <div className="flex flex-col items-center gap-3 text-center">
          <img src={`${import.meta.env.BASE_URL}watchman.png`} alt="" className="size-16" />
          <h1 className="text-[22px] font-semibold">Pair this phone</h1>
          <p className="text-[14px] leading-5 text-content/60">
            Reach your computer from anywhere. The connection is encrypted end to end.
          </p>
        </div>
        <ol className="flex flex-col gap-3 text-[14px] leading-5 text-content/75">
          <li>
            1. On your computer, open Watchman and go to{" "}
            <strong className="font-medium text-content">Settings › Phones &amp; devices</strong>.
          </li>
          <li>
            2. Under <strong className="font-medium text-content">Away from home</strong>, choose{" "}
            <strong className="font-medium text-content">Pair a phone</strong>.
          </li>
          <li>3. Scan the code it shows, or paste its link here.</li>
        </ol>
        <button
          type="button"
          onClick={() => setScanning(true)}
          className="primary-action h-12 rounded-lg text-[16px] font-medium active:opacity-80"
        >
          Scan QR code
        </button>
        <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
          {message ? (
            <p role="alert" className="text-[13px] leading-5 text-red-400">
              {message}
            </p>
          ) : null}
          <label htmlFor="watchman-pairing-link" className="text-[13px] font-medium text-content/80">
            Pairing link
          </label>
          <input
            id="watchman-pairing-link"
            type="url"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="https://…#v=1&…"
            value={link}
            onChange={(event) => {
              setLink(event.target.value);
              setError(null);
            }}
            aria-invalid={error ? true : undefined}
            // 16px stops iOS zooming into the field.
            className="h-11 rounded-lg border border-content/15 bg-content/5 px-3 font-mono text-[16px] text-content outline-none placeholder:text-content/30 focus:border-accent"
          />
          {error ? <p className="text-[13px] text-red-400">{error}</p> : null}
          <button type="submit" className="h-11 rounded-lg bg-content/10 text-[15px] font-medium text-content active:opacity-80">
            Pair
          </button>
        </form>
      </main>
    </div>
  );
}
