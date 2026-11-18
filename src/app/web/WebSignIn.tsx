// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState, type FormEvent } from "react";

/**
 * The web client's setup: what this is, then the device token. Shown by
 * `main.tsx` while `install.ts` waits on `requestSignIn` (`platform/web/mode.ts`)
 * and before the app itself loads; `onToken` resolves that wait, which stores
 * the token and connects the bridge. A refused token reloads the page back
 * here with `message` saying so.
 *
 * The token comes from the desktop app (Settings › Phones & devices) or
 * `watchman-cli call devices.add`.
 */
export function WebSignIn({
  message,
  onToken,
}: {
  message?: string;
  onToken: (token: string) => void;
}) {
  // Someone sent back here after a refused token goes straight to the field.
  const [step, setStep] = useState<"welcome" | "token">(
    message ? "token" : "welcome",
  );
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = token.trim();
    if (!value) {
      setError("Paste the device token from your desktop.");
      return;
    }
    if (/\s/.test(value)) {
      setError("A token is one line with no spaces. Copy it again.");
      return;
    }
    onToken(value);
  };

  return (
    <div
      data-web-sign-in
      className="flex min-h-dvh flex-col bg-background-base text-content"
      style={{
        paddingTop: "env(safe-area-inset-top)",
        paddingBottom: "env(safe-area-inset-bottom)",
      }}
    >
      <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 px-6 py-10">
        <div className="flex flex-col items-center gap-3 text-center">
          <img src="/watchman.png" alt="" className="size-16" />
          <h1 className="text-[22px] font-semibold">Watchman</h1>
          <p className="text-[14px] leading-5 text-content/60">
            Connected to{" "}
            <span className="font-medium text-content/80">{location.host}</span>
          </p>
        </div>

        {step === "welcome" ? (
          <section className="flex flex-col gap-4">
            <ol className="flex flex-col gap-3 text-[14px] leading-5 text-content/75">
              <li className="flex gap-3">
                <StepNumber n={1} />
                <span>
                  On your desktop, open Watchman and go to{" "}
                  <strong className="font-medium text-content">
                    Settings › Phones &amp; devices
                  </strong>
                  .
                </span>
              </li>
              <li className="flex gap-3">
                <StepNumber n={2} />
                <span>
                  Add this phone. Watchman shows its token once: copy it.
                </span>
              </li>
              <li className="flex gap-3">
                <StepNumber n={3} />
                <span>Paste it here to connect.</span>
              </li>
            </ol>
            <button
              type="button"
              onClick={() => setStep("token")}
              className="primary-action h-11 rounded-lg text-[15px] font-medium active:opacity-80"
            >
              I have a token
            </button>
          </section>
        ) : (
          <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
            <label
              htmlFor="watchman-device-token"
              className="text-[13px] font-medium text-content/80"
            >
              Device token
            </label>
            {message ? (
              <p role="alert" className="text-[13px] leading-5 text-red-400">
                {message}
              </p>
            ) : null}
            <input
              id="watchman-device-token"
              type="password"
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder="wmd_…"
              value={token}
              onChange={(event) => {
                setToken(event.target.value);
                setError(null);
              }}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "watchman-device-token-error" : undefined}
              // 16px stops iOS zooming into the field.
              className="h-11 rounded-lg border border-content/15 bg-content/5 px-3 font-mono text-[16px] text-content outline-none placeholder:text-content/30 focus:border-accent"
            />
            {error ? (
              <p
                id="watchman-device-token-error"
                className="text-[13px] text-red-400"
              >
                {error}
              </p>
            ) : null}
            <button
              type="submit"
              className="primary-action h-11 rounded-lg text-[15px] font-medium active:opacity-80"
            >
              Connect
            </button>
            {message ? null : (
              <button
                type="button"
                onClick={() => setStep("welcome")}
                className="h-10 text-[14px] text-content/60"
              >
                Where do I get a token?
              </button>
            )}
          </form>
        )}
      </main>
    </div>
  );
}

function StepNumber({ n }: { n: number }) {
  return (
    <span
      aria-hidden
      className="flex size-6 shrink-0 items-center justify-center rounded-full bg-content/10 text-[12px] font-medium text-content/80"
    >
      {n}
    </span>
  );
}
