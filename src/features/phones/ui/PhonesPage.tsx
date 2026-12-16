// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ask } from "@tauri-apps/plugin-dialog";
import { useCallback, useContext, useEffect, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { copyText } from "../../../platform/tauri/clipboard";
import { InfoTooltip, InsideSettingsTab, SettingsTabs } from "../../settings/ui/settingsControls";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import { Switch } from "../../memory/ui/Switch";
import {
  addDevice,
  listDevices,
  phoneAccessStatus,
  revokeDevice,
  setPhoneAccess,
  validPhonePort,
  MAX_PHONE_PORT,
  MIN_PHONE_PORT,
  type Device,
  type DeviceAccess,
  type PhoneAccessStatus,
} from "../model/phoneAccess";
import { CloudBoxCard } from "./CloudBoxCard";
import { PhonePermissionRows } from "../../../app/web/PhoneSetup";
import { isWebClient } from "../../../platform/web/mode";
import {
  connectOtherDevice,
  getMobileConnectionSnapshot,
  reconnectDesktop,
  subscribeMobileConnection,
} from "../../../platform/link/mobileConnection";
import { PhoneLinkCard } from "./PhoneLinkCard";

/**
 * Settings › Phones & devices (`SettingsView.tsx`, section "phones"): phone
 * access on the local network, and the devices allowed to connect. A phone
 * opens the address shown here and signs in with a device token from below
 * (`src/app/web/WebSignIn.tsx`), then gets the phone app (`src/app/mobile`).
 * Away from home, a phone pairs over the relay instead (`PhoneLinkCard.tsx`),
 * with this computer or with the owner's cloud box (`CloudBoxCard.tsx`).
 */
export function PhonesPage() {
  if (isWebClient()) {
    return (
      <div className="space-y-6">
        <MobileDesktopConnectionCard />
        <ThisPhoneCard />
      </div>
    );
  }
  return (
    <SettingsTabs
      label="Phone sections"
      tabs={[
        {
          id: "phone-link",
          label: "Remote",
          description: "Pair a phone away from home over the relay, or use a cloud box.",
          content: (
            <div className="space-y-6">
              <PhoneLinkCard />
              <CloudBoxCard />
            </div>
          ),
        },
        {
          id: "local-access",
          label: "Local",
          description: "Open Watchman in your phone's browser on the same Wi-Fi network and manage device tokens.",
          content: (
            <div className="space-y-6">
              <PhoneAccessCard />
              <DevicesCard />
            </div>
          ),
        },
      ]}
    />
  );
}

/** On the phone app: reconnect to current desktop or switch to another computer. */
function MobileDesktopConnectionCard() {
  const conn = useSyncExternalStore(
    subscribeMobileConnection,
    getMobileConnectionSnapshot,
    getMobileConnectionSnapshot,
  );
  const statusLabel = conn.reconnecting
    ? "Reconnecting…"
    : conn.disconnected
      ? "Not connected"
      : conn.desktopName
        ? `Connected to ${conn.desktopName}`
        : "Connected";
  return (
    <Card
      title="Desktop connection"
      description="Reconnect to this desktop or pair this phone with a different computer."
    >
      <div className="flex flex-col gap-3 px-4 py-3.5">
        <div className="flex items-center gap-2 text-[13px] font-medium text-content">
          <span
            className={`h-2.5 w-2.5 shrink-0 rounded-full ${
              conn.disconnected || conn.reconnecting ? "bg-amber-400" : "bg-emerald-400"
            }`}
          />
          <span className="truncate">{statusLabel}</span>
        </div>
        {conn.reason ? (
          <p className="text-[12px] leading-relaxed text-content/60">{conn.reason}</p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <SecondaryButton
            data-mobile-settings-reconnect="true"
            onClick={() => reconnectDesktop()}
          >
            {conn.reconnecting ? "Reconnecting…" : "Reconnect"}
          </SecondaryButton>
          <SecondaryButton
            data-mobile-settings-connect-other="true"
            onClick={() => void connectOtherDevice()}
          >
            Connect with another device
          </SecondaryButton>
        </div>
      </div>
    </Card>
  );
}

/** On the phone app: what this phone allows Watchman (`app/web/PhoneSetup.tsx`). */
function ThisPhoneCard() {
  return (
    <Card
      title="This phone"
      description="Notifications, the microphone and the camera, each allowed from its own button."
    >
      <div className="px-4 py-1">
        <PhonePermissionRows />
      </div>
    </Card>
  );
}

function errorText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

function PhoneAccessCard() {
  const [status, setStatus] = useState<PhoneAccessStatus | null>(null);
  const [port, setPort] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    phoneAccessStatus()
      .then((loaded) => {
        if (!current || !loaded) return;
        setStatus(loaded);
        setPort(String(loaded.port));
      })
      .catch((reason: unknown) => {
        if (current) setError(errorText(reason));
      });
    return () => {
      current = false;
    };
  }, []);

  const apply = async (enabled: boolean, nextPort: number) => {
    setBusy(true);
    setError(null);
    try {
      const next = await setPhoneAccess(enabled, nextPort);
      setStatus(next);
      setPort(String(next.port));
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  const typedPort = Number(port);
  const portChanged = status != null && port.trim() !== String(status.port);
  const portValid = validPhonePort(typedPort);

  return (
    <Card
      title="Phone access"
      description="Open Watchman in your phone's browser while it is on the same network as this computer."
    >
      <SettingRow
        label="Let phones on this network connect"
        description="Phones sign in with a device token from Devices below; nothing connects without one. Your computer may ask whether Watchman may accept connections: allow it on private networks."
      >
        <Switch
          label="Let phones on this network connect"
          on={status?.enabled ?? false}
          disabled={!status || busy}
          onChange={(on) => {
            if (status) void apply(on, portValid ? typedPort : status.port);
          }}
        />
      </SettingRow>
      <SettingRow
        label="Port"
        description={`The number after the address, from ${MIN_PHONE_PORT} to ${MAX_PHONE_PORT}. Change it only if another program uses this one.`}
      >
        <input
          aria-label="Port"
          inputMode="numeric"
          value={port}
          disabled={!status || busy}
          onChange={(event) => setPort(event.target.value.replace(/\D/g, "").slice(0, 5))}
          className="w-20 rounded-md border border-content/10 bg-transparent px-2 py-1 text-right text-[12px] tabular-nums text-content outline-none focus:border-accent"
        />
        {portChanged ? (
          <SecondaryButton
            disabled={!portValid || busy}
            onClick={() => status && void apply(status.enabled, typedPort)}
          >
            Apply
          </SecondaryButton>
        ) : null}
      </SettingRow>
      {status?.listening ? (
        <div className="border-b border-content/5 px-4 py-3.5 last:border-b-0">
          <div className="text-[13px] font-medium text-content">Open on your phone</div>
          {status.urls.length ? (
            <ul className="mt-2 flex flex-col gap-1.5">
              {status.urls.map((url) => (
                <li key={url} className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate rounded-md bg-content/5 px-2 py-1 font-mono text-[13px] text-content">
                    {url}
                  </code>
                  <SecondaryButton onClick={() => void copyText(url)}>Copy</SecondaryButton>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-[12px] leading-relaxed text-content/45">
              Watchman couldn't find this computer's address on the network. Use
              its IP address with port {status.port}.
            </p>
          )}
          <p className="mt-2 text-[12px] leading-relaxed text-content/45">
            The connection is not encrypted, so use it on a network you trust,
            such as your home Wi-Fi.
          </p>
        </div>
      ) : null}
      {error || status?.error ? (
        <p role="alert" className="px-4 py-3 text-[12px] leading-relaxed text-red-400">
          {error ?? status?.error}
        </p>
      ) : null}
    </Card>
  );
}

function DevicesCard() {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [name, setName] = useState("");
  const [access, setAccess] = useState<DeviceAccess>("full");
  const [added, setAdded] = useState<{ device: Device; token: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setDevices(await listDevices());
    } catch (reason) {
      setError(errorText(reason));
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      setAdded(await addDevice(name.trim(), access));
      setCopied(false);
      setName("");
      await reload();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (device: Device) => {
    const sure = await ask(
      `${device.name} will be signed out and can't connect again with its token.`,
      { title: `Revoke ${device.name}?`, kind: "warning", okLabel: "Revoke" },
    );
    if (!sure) return;
    setError(null);
    try {
      await revokeDevice(device.id);
      if (added?.device.id === device.id) setAdded(null);
      await reload();
    } catch (reason) {
      setError(errorText(reason));
    }
  };

  return (
    <Card
      title="Devices"
      description="Each phone or device gets its own token. Revoke one to sign it out at once."
    >
      <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-3 border-b border-content/5 px-4 py-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <input
            aria-label="Device name"
            placeholder="Name, such as My phone"
            value={name}
            maxLength={64}
            onChange={(event) => setName(event.target.value)}
            className="min-w-0 flex-1 rounded-md border border-content/10 bg-transparent px-2 py-1 text-[12px] text-content outline-none placeholder:text-content/35 focus:border-accent"
          />
          <div role="radiogroup" aria-label="Access" className="inline-flex gap-0.5 rounded-md border border-content/10 p-0.5 text-[12px]">
            {(["full", "read"] as const).map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={access === value}
                onClick={() => setAccess(value)}
                className={`rounded-[5px] px-2.5 py-0.5 ${
                  access === value ? "bg-selection text-content" : "text-content/50 hover:text-content"
                }`}
              >
                {value === "full" ? "Full" : "Read only"}
              </button>
            ))}
          </div>
          <SecondaryButton type="submit" disabled={!name.trim() || busy}>
            Add device
          </SecondaryButton>
        </div>
        <p className="text-[12px] leading-relaxed text-content/45">
          Full lets it edit notes and use terminals on this computer. Read only
          lets it look at sessions and notes.
        </p>
      </form>
      {added ? (
        <div className="flex flex-col gap-2 border-b border-content/5 bg-accent/5 px-4 py-3.5">
          <div className="text-[13px] font-medium text-content">
            Token for {added.device.name}
          </div>
          <p className="text-[12px] leading-relaxed text-content/55">
            Paste it on the phone's sign-in page. It is shown only now: Watchman
            keeps no copy it could show again.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-md bg-content/5 px-2 py-1 font-mono text-[12px] text-content">
              {added.token}
            </code>
            <SecondaryButton
              onClick={() => {
                void copyText(added.token).then(() => setCopied(true));
              }}
            >
              {copied ? "Copied" : "Copy"}
            </SecondaryButton>
            <SecondaryButton onClick={() => setAdded(null)}>Done</SecondaryButton>
          </div>
        </div>
      ) : null}
      {!devices ? null : devices.length === 0 ? (
        <p className="px-4 py-3.5 text-[12px] text-content/45">No devices yet.</p>
      ) : (
        <ul>
          {devices.map((device) => (
            <li
              key={device.id}
              className="flex flex-wrap items-center gap-3 border-b border-content/5 px-4 py-3 last:border-b-0"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium text-content">{device.name}</div>
                <div className="text-[12px] text-content/45">
                  {device.access === "full" ? "Full access" : "Read only"} · added{" "}
                  {new Date(device.createdAt).toLocaleDateString()}
                </div>
              </div>
              <SecondaryButton danger onClick={() => void revoke(device)}>
                Revoke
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
    </Card>
  );
}

function Card({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  const insideTab = useContext(InsideSettingsTab);
  return (
    <section>
      {!insideTab ? (
        <div className="flex items-center gap-1.5 pb-2.5">
          <h2 className="text-[13px] font-semibold text-content">{title}</h2>
          <InfoTooltip text={description} />
        </div>
      ) : null}
      <div className="overflow-hidden rounded-xl border border-content/10 bg-content/3">
        {children}
      </div>
    </section>
  );
}

function SettingRow({
  label,
  description,
  children,
}: {
  label: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <div className="settings-row flex items-start gap-6 border-b border-content/5 px-4 py-3.5 last:border-b-0">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-[13px] font-medium text-content">
          <span className="min-w-0">{label}</span>
          <InfoTooltip text={description} />
        </div>
      </div>
      <div className="settings-row-control flex min-w-0 max-w-[60%] shrink-0 flex-wrap items-center justify-end gap-2">
        {children}
      </div>
    </div>
  );
}
