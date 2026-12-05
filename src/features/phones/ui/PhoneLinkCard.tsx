// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ask } from "@tauri-apps/plugin-dialog";
import { hosts } from "../../../../src-tauri/memory-engine.json";
import { InfoTooltip, InsideSettingsTab } from "../../settings/ui/settingsControls";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { copyText } from "../../../platform/tauri/clipboard";
import { QrCode } from "../../../shared/ui/QrCode";
import { PrivateText } from "../../../shared/ui/PrivateText";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import type { DeviceAccess } from "../model/phoneAccess";
import {
  allowedPhones,
  allowPhone,
  linkStatus,
  localLinkStatus,
  mergePhones,
  newlyPaired,
  relayPhones,
  removePhone,
  signInPhoneLink,
  signOutPhoneLink,
  startPairing,
  type LinkPhone,
  type LinkStatus,
  type LocalLinkStatus,
  type Pairing,
  type RelayPhone,
} from "../model/phoneLink";

/** How often the list is asked again while a pairing code is shown. */
const PAIRING_POLL_MS = 3_000;
/** After signing in, how often and how many times to ask whether the link connected. */
const SIGN_IN_CHECK_MS = 1_000;
const SIGN_IN_CHECKS = 10;
/** How often Watchman's own link to the engine is asked about while the card is open. */
const LOCAL_STATUS_MS = 5_000;

function errorText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

const secondsLeft = (pairing: Pairing, now: number) => Math.max(0, Math.round(pairing.expires_at - now / 1000));

/** The phone app's address as people say it: the host of the settings file's pairing page. */
const PHONE_APP_HOST = new URL(hosts.pair_page).host;

/**
 * Settings › Phones & devices › Away from home (`PhonesPage.tsx`): pair a phone
 * over the relay, so it reaches this computer from any network, end-to-end
 * encrypted. The phone opens the pairing link (`src/platform/link/pairing.ts`);
 * once it appears in the relay's list it is let in here with the access chosen
 * before pairing (`phoneLink.ts` allowPhone).
 */
export function PhoneLinkCard() {
  const [status, setStatus] = useState<LinkStatus | null>(null);
  const [local, setLocal] = useState<LocalLinkStatus | null>(null);
  const [phones, setPhones] = useState<LinkPhone[] | null>(null);
  const [access, setAccess] = useState<DeviceAccess>("full");
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [paired, setPaired] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The relay's list when the code was shown, to tell the new phone apart. */
  const before = useRef<RelayPhone[]>([]);

  const reload = useCallback(async () => {
    const [relay, allowed] = await Promise.all([relayPhones(), allowedPhones()]);
    setPhones(mergePhones(relay, allowed));
    return relay;
  }, []);

  useEffect(() => {
    let current = true;
    linkStatus()
      .then((loaded) => current && setStatus(loaded))
      .catch((reason: unknown) => current && setError(errorText(reason)));
    // Watchman's own link to the engine retries by itself (`link_local.rs`), so
    // what it says is asked again while the card is open, not shown once stale.
    const readLocal = () =>
      localLinkStatus()
        .then((loaded) => current && setLocal(loaded))
        .catch(() => undefined);
    void readLocal();
    const localTimer = setInterval(() => void readLocal(), LOCAL_STATUS_MS);
    reload().catch(() => undefined);
    return () => {
      current = false;
      clearInterval(localTimer);
    };
  }, [reload]);

  // While a code is shown: count down, and watch for the phone that uses it.
  useEffect(() => {
    if (!pairing) return;
    const tick = setInterval(() => setNow(Date.now()), 1_000);
    const poll = setInterval(() => {
      void reload()
        .then(async (relay) => {
          const fresh = newlyPaired(before.current, relay);
          if (!fresh) return;
          await allowPhone(fresh.device_id, fresh.name, access);
          setPairing(null);
          setPaired(fresh.name);
          await reload();
        })
        .catch((reason: unknown) => setError(errorText(reason)));
    }, PAIRING_POLL_MS);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [pairing, access, reload]);

  const pair = async () => {
    setBusy(true);
    setError(null);
    setPaired(null);
    try {
      before.current = await reload();
      setPairing(await startPairing());
      setCopied(false);
      setNow(Date.now());
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  /** Asks the engine again until it says connected, for a short while after signing in. */
  const refreshStatus = useCallback(async () => {
    for (let tries = 0; tries < SIGN_IN_CHECKS; tries += 1) {
      const next = await linkStatus();
      setStatus(next);
      if (next.connected) return;
      await new Promise((resolve) => setTimeout(resolve, SIGN_IN_CHECK_MS));
    }
  }, []);

  const signIn = async () => {
    setBusy(true);
    setError(null);
    try {
      await signInPhoneLink();
      await refreshStatus();
      await reload();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    const sure = await ask("Phones won't reach this computer from away until you sign in again. Paired phones stay paired.", {
      title: "Sign out of away from home?",
      kind: "warning",
      okLabel: "Sign out",
    });
    if (!sure) return;
    setBusy(true);
    setError(null);
    try {
      await signOutPhoneLink();
      setPairing(null);
      setStatus(await linkStatus());
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (phone: LinkPhone) => {
    const sure = await ask(`${phone.name} will be unpaired and disconnected at once. Pair it again to use it.`, {
      title: `Remove ${phone.name}?`,
      kind: "warning",
      okLabel: "Remove",
    });
    if (!sure) return;
    setError(null);
    try {
      await removePhone(phone.device_id);
      await reload();
    } catch (reason) {
      setError(errorText(reason));
    }
  };

  const allow = async (phone: LinkPhone, value: DeviceAccess) => {
    setError(null);
    try {
      await allowPhone(phone.device_id, phone.name, value);
      await reload();
    } catch (reason) {
      setError(errorText(reason));
    }
  };

  const insideTab = useContext(InsideSettingsTab);
  const expired = pairing ? secondsLeft(pairing, now) === 0 : false;
  const linked = status?.connected === true;

  return (
    <section>
      {!insideTab ? (
        <div className="flex items-center gap-1.5 pb-2.5">
          <h2 className="text-[13px] font-semibold text-content">Away from home</h2>
          <InfoTooltip text="Reach this computer from your phone on any network. The connection is encrypted end to end: the relay in between can't read it." />
        </div>
      ) : null}
      <div className="overflow-hidden rounded-xl border border-content/10 bg-content/3">
        <div className="border-b border-content/5 px-4 py-3.5 text-[12px] leading-relaxed">
          <span className={linked ? "text-emerald-400" : "text-content/55"}>
            {status == null
              ? error
                ? "Not linked."
                : "Checking the link…"
              : linked
                ? `Linked through ${status.relay ?? "the relay"}.`
                : status.last_error ?? (status.linked ? "Connecting to the relay…" : "Not linked. Sign in below to reach this computer from your phone.")}
          </span>
          {local && !local.connected && local.lastError ? (
            <span className="block text-content/45">Watchman: {local.lastError}</span>
          ) : null}
          {status ? (
            <div className="mt-2 flex items-center gap-2">
              {status.linked ? (
                <SecondaryButton disabled={busy} onClick={() => void signOut()}>
                  Sign out of away from home
                </SecondaryButton>
              ) : (
                <>
                  <SecondaryButton disabled={busy} onClick={() => void signIn()}>
                    Sign in to Incord
                  </SecondaryButton>
                  <span className="text-content/45">Links this computer for your phone. It doesn't turn on memory sync.</span>
                </>
              )}
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-content/5 px-4 py-3.5">
          <div role="radiogroup" aria-label="Access for the phone" className="inline-flex gap-0.5 rounded-md border border-content/10 p-0.5 text-[12px]">
            {(["full", "read"] as const).map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={access === value}
                onClick={() => setAccess(value)}
                className={`rounded-[5px] px-2.5 py-0.5 ${access === value ? "bg-selection text-content" : "text-content/50 hover:text-content"}`}
              >
                {value === "full" ? "Full" : "Read only"}
              </button>
            ))}
          </div>
          <SecondaryButton disabled={!linked || busy} onClick={() => void pair()}>
            Pair a phone
          </SecondaryButton>
        </div>

        {pairing && !expired ? (
          <div className="flex flex-col gap-3 border-b border-content/5 bg-accent/5 px-4 py-3.5">
            <div className="flex items-start gap-4">
              <QrCode text={pairing.url} size={176} label="Pairing code for your phone" />
              <div className="flex min-w-0 flex-col gap-1.5">
                <div className="text-[13px] font-medium text-content">Scan this with your phone</div>
                <p className="text-[12px] leading-relaxed text-content/55">
                  In the Watchman phone app ({PHONE_APP_HOST}), tap <strong className="font-medium">Scan QR code</strong>.
                  Or point the phone's camera at it. It works once, for {Math.ceil(secondsLeft(pairing, now) / 60)} more
                  minute{secondsLeft(pairing, now) > 60 ? "s" : ""}; the key in it never leaves your devices.
                </p>
              </div>
            </div>
            <p className="text-[12px] text-content/45">Or send yourself the link:</p>
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1 rounded-md bg-content/5 px-2 py-1 font-mono text-[12px] text-content">
                <PrivateText
                  value={pairing.url}
                  label="pairing link"
                  mode="dots"
                  showEye
                  alwaysMask
                  className="w-full justify-between"
                />
              </div>
              <SecondaryButton onClick={() => void copyText(pairing.url).then(() => setCopied(true))}>
                {copied ? "Copied" : "Copy link"}
              </SecondaryButton>
              <SecondaryButton onClick={() => setPairing(null)}>Cancel</SecondaryButton>
            </div>
            <p className="text-[12px] text-content/45">Waiting for the phone…</p>
          </div>
        ) : null}
        {pairing && expired ? (
          <p className="border-b border-content/5 px-4 py-3 text-[12px] text-content/55">
            That link expired. Pair again for a new one.
          </p>
        ) : null}
        {paired ? (
          <p className="border-b border-content/5 px-4 py-3 text-[12px] text-emerald-400">{paired} is paired.</p>
        ) : null}

        {phones == null ? null : phones.length === 0 ? (
          <p className="px-4 py-3.5 text-[12px] text-content/45">No phones paired yet.</p>
        ) : (
          <ul>
            {phones.map((phone) => (
              <li key={phone.device_id} className="flex items-center gap-4 border-b border-content/5 px-4 py-3 last:border-b-0">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium text-content">{phone.name}</div>
                  <div className="text-[12px] text-content/45">
                    {phone.access === "full" ? "Full access" : phone.access === "read" ? "Read only" : "Not let in on this computer"}
                    {phone.last_seen ? ` · seen ${new Date(phone.last_seen * 1000).toLocaleString()}` : ""}
                  </div>
                </div>
                {phone.access == null ? (
                  <>
                    <SecondaryButton onClick={() => void allow(phone, "read")}>Let in, read only</SecondaryButton>
                    <SecondaryButton onClick={() => void allow(phone, "full")}>Let in, full</SecondaryButton>
                  </>
                ) : null}
                <SecondaryButton danger onClick={() => void remove(phone)}>
                  Remove
                </SecondaryButton>
              </li>
            ))}
          </ul>
        )}
        {error ? (
          <p role="alert" className="px-4 py-3 text-[12px] leading-relaxed text-red-400">
            {error}
          </p>
        ) : null}
      </div>
    </section>
  );
}
