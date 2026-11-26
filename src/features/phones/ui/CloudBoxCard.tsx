// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ask } from "@tauri-apps/plugin-dialog";
import { hosts } from "../../../../src-tauri/memory-engine.json";
import { InfoTooltip, InsideSettingsTab } from "../../settings/ui/settingsControls";
import { useCallback, useContext, useEffect, useState } from "react";
import { copyText } from "../../../platform/tauri/clipboard";
import { QrCode } from "../../../shared/ui/QrCode";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import {
  allowCloudBoxPhone,
  cloudBoxErrorText,
  createCloudBox,
  fetchCloudBox,
  fetchCloudBoxPhones,
  pairCloudBox,
  removeCloudBoxPhone,
  type CloudBox,
  type CloudBoxPhone,
} from "../model/cloudBox";
import type { DeviceAccess } from "../model/phoneAccess";
import type { Pairing } from "../model/phoneLink";

/** How often the box is asked about while it is being set up (the gateway's own advice). */
export const CREATING_POLL_MS = 5_000;
/** How often the box's phones are asked for while a pairing code is shown. */
export const PAIRING_POLL_MS = 3_000;

const secondsLeft = (pairing: Pairing, now: number) => Math.max(0, Math.round(pairing.expires_at - now / 1000));

/** The phone app's address as people say it: the host of the settings file's pairing page. */
const PHONE_APP_HOST = new URL(hosts.pair_page).host;

function stateText(box: CloudBox): string {
  switch (box.state) {
    case "none":
      return "You don't have a cloud box yet. It runs your agents and memory on a server, so your phone reaches them while this computer is off.";
    case "creating":
      return "Setting up your cloud box. This takes a few minutes.";
    case "ready":
      return "Your cloud box is ready.";
    case "failed":
      return box.detail ? `Your cloud box couldn't be set up: ${box.detail}` : "Your cloud box couldn't be set up.";
  }
}

/**
 * Settings › Phones & devices › Cloud box (`PhonesPage.tsx`): create the
 * owner's box and pair a phone with it, through the Incord gateway
 * (`../model/cloudBox.ts`). The pairing is the same shape and the same phone
 * flow as this computer's (`PhoneLinkCard.tsx`); only who mints it differs.
 */
export function CloudBoxCard() {
  const [box, setBox] = useState<CloudBox | null>(null);
  const [phones, setPhones] = useState<CloudBoxPhone[] | null>(null);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setBox(await fetchCloudBox());
      setError(null);
    } catch (reason) {
      setError(cloudBoxErrorText(reason));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // While the box is being set up, ask again until it says how it went.
  const creating = box?.state === "creating";
  useEffect(() => {
    if (!creating) return;
    const timer = setInterval(() => void load(), CREATING_POLL_MS);
    return () => clearInterval(timer);
  }, [creating, load]);

  // The box's phones, once it is ready; asked again while a code is shown so
  // the phone that scans it turns up to be let in.
  const ready = box?.state === "ready";
  const loadPhones = useCallback(async () => {
    try {
      setPhones(await fetchCloudBoxPhones());
    } catch (reason) {
      setError(cloudBoxErrorText(reason));
    }
  }, []);
  useEffect(() => {
    if (ready) void loadPhones();
  }, [ready, loadPhones]);

  useEffect(() => {
    if (!pairing) return;
    const tick = setInterval(() => setNow(Date.now()), 1_000);
    const poll = setInterval(() => void loadPhones(), PAIRING_POLL_MS);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [pairing, loadPhones]);

  const allow = async (phone: CloudBoxPhone, access: DeviceAccess) => {
    setError(null);
    try {
      await allowCloudBoxPhone(phone.deviceId, access);
      await loadPhones();
    } catch (reason) {
      setError(cloudBoxErrorText(reason));
    }
  };

  const remove = async (phone: CloudBoxPhone) => {
    const sure = await ask(`${phone.name} will be unpaired from your cloud box and disconnected at once. Pair it again to use it.`, {
      title: `Remove ${phone.name}?`,
      kind: "warning",
      okLabel: "Remove",
    });
    if (!sure) return;
    setError(null);
    try {
      await removeCloudBoxPhone(phone.deviceId);
      await loadPhones();
    } catch (reason) {
      setError(cloudBoxErrorText(reason));
    }
  };

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      setBox(await createCloudBox());
    } catch (reason) {
      setError(cloudBoxErrorText(reason));
    } finally {
      setBusy(false);
    }
  };

  const pair = async () => {
    setBusy(true);
    setError(null);
    try {
      setPairing(await pairCloudBox());
      setCopied(false);
      setNow(Date.now());
    } catch (reason) {
      setError(cloudBoxErrorText(reason));
    } finally {
      setBusy(false);
    }
  };

  const insideTab = useContext(InsideSettingsTab);
  const expired = pairing ? secondsLeft(pairing, now) === 0 : false;

  return (
    <section>
      {!insideTab ? (
        <div className="flex items-center gap-1.5 pb-2.5">
          <h2 className="text-[13px] font-semibold text-content">Cloud box</h2>
          <InfoTooltip text="Your own server with Watchman and your memory on it. Pair your phone with it like with this computer." />
        </div>
      ) : null}
      <div className="overflow-hidden rounded-xl border border-content/10 bg-content/3">
        <div className="flex flex-wrap items-center gap-2 border-b border-content/5 px-4 py-3.5 text-[12px] leading-relaxed">
          <span className={`min-w-0 flex-1 ${box?.state === "ready" ? "text-emerald-400" : "text-content/55"}`}>
            {box ? stateText(box) : error ? "Couldn't ask about your cloud box." : "Checking your cloud box…"}
          </span>
          {box?.state === "none" || box?.state === "failed" ? (
            <SecondaryButton disabled={busy} onClick={() => void create()}>
              {box.state === "failed" ? "Try again" : "Create my cloud box"}
            </SecondaryButton>
          ) : null}
          {box?.state === "ready" ? (
            <SecondaryButton disabled={busy} onClick={() => void pair()}>
              Pair a phone with it
            </SecondaryButton>
          ) : null}
        </div>

        {pairing && !expired ? (
          <div className="flex flex-col gap-3 border-b border-content/5 bg-accent/5 px-4 py-3.5">
            <div className="flex items-start gap-4">
              <QrCode text={pairing.url} size={176} label="Pairing code for your cloud box" />
              <div className="flex min-w-0 flex-col gap-1.5">
                <div className="text-[13px] font-medium text-content">Scan this with your phone</div>
                <p className="text-[12px] leading-relaxed text-content/55">
                  In the Watchman phone app ({PHONE_APP_HOST}), tap <strong className="font-medium">Scan QR code</strong>,
                  or enter the code <strong className="font-mono font-medium">{pairing.code}</strong>. It works once, for{" "}
                  {Math.ceil(secondsLeft(pairing, now) / 60)} more minute{secondsLeft(pairing, now) > 60 ? "s" : ""}.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded-md bg-content/5 px-2 py-1 font-mono text-[12px] text-content">
                {pairing.url}
              </code>
              <SecondaryButton onClick={() => void copyText(pairing.url).then(() => setCopied(true))}>
                {copied ? "Copied" : "Copy link"}
              </SecondaryButton>
              <SecondaryButton onClick={() => setPairing(null)}>Done</SecondaryButton>
            </div>
          </div>
        ) : null}
        {pairing && expired ? (
          <p className="border-b border-content/5 px-4 py-3 text-[12px] text-content/55">
            That code expired. Pair again for a new one.
          </p>
        ) : null}
        {ready && phones != null ? (
          phones.length === 0 ? (
            <p className="border-b border-content/5 px-4 py-3.5 text-[12px] text-content/45">
              No phones paired with your cloud box yet.
            </p>
          ) : (
            <ul>
              {phones.map((phone) => (
                <li
                  key={phone.deviceId}
                  className="flex items-center gap-4 border-b border-content/5 px-4 py-3 last:border-b-0"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium text-content">{phone.name}</div>
                    <div className="text-[12px] text-content/45">
                      {phone.access === "full"
                        ? "Full access"
                        : phone.access === "read"
                          ? "Read only"
                          : "Paired, not let in yet: it can't use your box's agents until you let it in"}
                      {phone.lastSeen ? ` · seen ${new Date(phone.lastSeen * 1000).toLocaleString()}` : ""}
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
          )
        ) : null}
        {error ? (
          <p role="alert" className="px-4 py-3 text-[12px] leading-relaxed text-red-400">
            {error}
          </p>
        ) : null}
      </div>
    </section>
  );
}
