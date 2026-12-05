// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { PrivateText, SecretInput } from "../../../shared/ui/PrivateText";
import { QrCode } from "../../../shared/ui/QrCode";
import { Github, Mail, Whatsapp } from "../../../shared/ui/icons";
import { isCloudSignedIn, onCloudSessionChange } from "../../account/model/cloudAuth";
import { reasonText } from "../../notifications/model/errorNotices";
import { Block, Card, DANGER_BUTTON, INPUT, Notice, PRIMARY_BUTTON, Row, SECONDARY_BUTTON } from "../../team/ui/parts";
import {
  connectCloudOAuthProvider,
  connectNativeWhatsApp,
  disconnectCloudOAuthProvider,
  disconnectNativeWhatsApp,
  fetchNativeWhatsAppStatus,
  fetchOAuthStatuses,
  requestWhatsAppPairCode,
  syncAllCloudOAuthTokensToInagent,
  type CloudOAuthProvider,
  type NativeWhatsAppStatus,
  type OAuthProviderStatus,
} from "../model/wave8Auth";

const OAUTH_PROVIDERS: readonly {
  id: CloudOAuthProvider;
  label: string;
  description: string;
  Icon: typeof Mail;
}[] = [
  {
    id: "gmail",
    label: "Gmail (OAuth 2.0 + PKCE + XOAUTH2)",
    description: "Sign in with Google via Incord Cloud & local /callback — no app password needed.",
    Icon: Mail,
  },
  {
    id: "calendar",
    label: "Google Calendar (OAuth 2.0 + PKCE)",
    description: "Sync free/busy slots and upcoming meetings across desktop and Cloud.",
    Icon: Mail,
  },
  {
    id: "github",
    label: "GitHub (OAuth 2.0)",
    description: "Use Incord's GitHub OAuth app via local /callback instead of manually creating a PAT.",
    Icon: Github,
  },
];

function formatPairCode(code: string): string {
  const clean = code.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  if (clean.length === 8) return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  return code;
}

/**
 * Wave 8 universal connector setup:
 * 1. One-click Google (Gmail + Calendar) & GitHub OAuth 2.0 + PKCE via Incord Cloud + local `/callback`.
 * 2. Native pure-Rust WhatsApp Multi-Device (`oxidezap/whatsapp-rust`) with live QR or 8-digit phone pairing code.
 */
export function CloudOAuthAndWhatsAppCard() {
  const [cloudSignedIn, setCloudSignedIn] = useState(() => isCloudSignedIn());
  const [oauth, setOauth] = useState<Record<CloudOAuthProvider, OAuthProviderStatus>>({
    gmail: { connected: false },
    calendar: { connected: false },
    github: { connected: false },
  });
  const [wa, setWa] = useState<NativeWhatsAppStatus | null>(null);
  const [phoneInput, setPhoneInput] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ tone: "ok" | "error"; text: ReactNode } | null>(null);

  const refresh = useCallback(async () => {
    const [oauthNext, waNext] = await Promise.all([
      cloudSignedIn ? syncAllCloudOAuthTokensToInagent() : fetchOAuthStatuses(),
      fetchNativeWhatsAppStatus(),
    ]);
    setOauth(oauthNext);
    setWa(waNext);
  }, [cloudSignedIn]);

  useEffect(() => {
    return onCloudSessionChange(() => setCloudSignedIn(isCloudSignedIn()));
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Poll WhatsApp status every 2.5s while awaiting QR scan or phone pairing completion.
  useEffect(() => {
    if (!wa || !wa.running || wa.connected) return;
    const id = setInterval(() => {
      void fetchNativeWhatsAppStatus().then((next) => {
        if (next) setWa(next);
      });
    }, 2500);
    return () => clearInterval(id);
  }, [wa]);

  const handleOAuthConnect = async (provider: CloudOAuthProvider) => {
    setBusy(`oauth:${provider}`);
    setNote(null);
    try {
      const res = await connectCloudOAuthProvider(provider);
      setNote({
        tone: "ok",
        text: res.accountLabel ? (
          <span className="inline-flex flex-wrap items-center gap-1">
            <span>Connected {provider} (</span>
            <PrivateText value={res.accountLabel} label="account name" showEye />
            <span>) via OAuth 2.0 + local /callback.</span>
          </span>
        ) : (
          `Connected ${provider} via OAuth 2.0 + local /callback.`
        ),
      });
      await refresh();
    } catch (err) {
      setNote({ tone: "error", text: reasonText(err) });
    } finally {
      setBusy(null);
    }
  };

  const handleOAuthDisconnect = async (provider: CloudOAuthProvider) => {
    setBusy(`oauth:${provider}`);
    setNote(null);
    try {
      await disconnectCloudOAuthProvider(provider);
      setNote({ tone: "ok", text: `Disconnected ${provider}.` });
      await refresh();
    } catch (err) {
      setNote({ tone: "error", text: reasonText(err) });
    } finally {
      setBusy(null);
    }
  };

  const handleWhatsAppStart = async () => {
    setBusy("wa:connect");
    setNote(null);
    try {
      const next = await connectNativeWhatsApp();
      setWa(next);
      setNote({
        tone: "ok",
        text: next.connected
          ? "WhatsApp native session is connected."
          : "WhatsApp native client started — scan the QR code below or enter your phone number for an 8-digit pairing code.",
      });
    } catch (err) {
      setNote({ tone: "error", text: reasonText(err) });
    } finally {
      setBusy(null);
    }
  };

  const handleWhatsAppPairPhone = async () => {
    const trimmed = phoneInput.trim();
    if (!trimmed) {
      setNote({ tone: "error", text: "Enter your WhatsApp phone number with country code (e.g. 50499887766)." });
      return;
    }
    setBusy("wa:pair");
    setNote(null);
    try {
      const res = await requestWhatsAppPairCode(trimmed);
      if (res.status) setWa(res.status);
      setNote({
        tone: "ok",
        text: `Pairing code ready: ${formatPairCode(res.code)} — open WhatsApp › Linked Devices › Link with phone number instead.`,
      });
    } catch (err) {
      setNote({ tone: "error", text: reasonText(err) });
    } finally {
      setBusy(null);
    }
  };

  const handleWhatsAppDisconnect = async (unlink: boolean) => {
    setBusy("wa:disconnect");
    setNote(null);
    try {
      const next = await disconnectNativeWhatsApp(unlink);
      setWa(next);
      setNote({ tone: "ok", text: unlink ? "WhatsApp unlinked and local session cleared." : "WhatsApp disconnected." });
    } catch (err) {
      setNote({ tone: "error", text: reasonText(err) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      {note ? <Notice tone={note.tone === "ok" ? "ok" : "warn"}>{note.text}</Notice> : null}

      <Card
        title="One-Click OAuth (Google & GitHub)"
        description="Uses Incord Cloud's OAuth 2.0 + PKCE apps with Watchman's local Rust /callback server. Works across desktop and Cloud with automatic token refresh and IMAP/SMTP XOAUTH2."
      >
        {!cloudSignedIn ? (
          <Block>
            <span className="text-[12px] text-content/60">
              Sign in to your Incord account in Settings › Account to enable one-click Google & GitHub OAuth sign-in.
            </span>
          </Block>
        ) : null}

        {OAUTH_PROVIDERS.map(({ id, label, description, Icon }) => {
          const st = oauth[id];
          const isBusy = busy === `oauth:${id}`;
          return (
            <Row
              key={id}
              label={
                <span className="inline-flex items-center gap-2">
                  <Icon className="size-3.5 text-content/65" strokeWidth={1.75} />
                  {label}
                </span>
              }
              description={
                st.connected ? (
                  <span className="inline-flex flex-wrap items-center gap-1 text-emerald-400">
                    <span>Connected{st.account_label ? " as" : ""}</span>
                    {st.account_label ? (
                      <PrivateText value={st.account_label} label="account name" showEye />
                    ) : null}
                  </span>
                ) : (
                  description
                )
              }
            >
              <div className="flex gap-2">
                <button
                  type="button"
                  className={st.connected ? SECONDARY_BUTTON : PRIMARY_BUTTON}
                  disabled={!cloudSignedIn || busy !== null}
                  onClick={() => void handleOAuthConnect(id)}
                >
                  {isBusy ? "Authorizing…" : st.connected ? "Reconnect" : "Connect"}
                </button>
                {st.connected ? (
                  <button
                    type="button"
                    className={DANGER_BUTTON}
                    disabled={busy !== null}
                    onClick={() => void handleOAuthDisconnect(id)}
                  >
                    Disconnect
                  </button>
                ) : null}
              </div>
            </Row>
          );
        })}
      </Card>

      <Card
        title="Native WhatsApp (Multi-Device Rust Client)"
        description="Direct end-to-end encrypted WhatsApp link via whatsapp-rust (no Chromium window, works identically on macOS, Windows, Linux & Cloud)."
      >
        <Row
          label={
            <span className="inline-flex items-center gap-2">
              <Whatsapp className="size-3.5 text-emerald-400" strokeWidth={1.75} />
              WhatsApp Multi-Device
            </span>
          }
          description={
            wa === null ? (
              "Waiting for local Inagent service (127.0.0.1:9186)…"
            ) : wa.connected ? (
              <span className="inline-flex flex-wrap items-center gap-1 text-emerald-400">
                <span>Connected</span>
                {wa.jid ? (
                  <span className="inline-flex items-center">
                    (<PrivateText value={wa.jid.split("@")[0]} label="WhatsApp number" showEye />)
                  </span>
                ) : null}
                <span>
                  · {wa.contacts_count} contacts · {wa.recent_messages_count} messages synced
                </span>
              </span>
            ) : wa.running ? (
              "Waiting for phone scan or 8-digit pairing code…"
            ) : (
              "Not linked yet. Link once with QR code or your phone number."
            )
          }
        >
          <div className="flex gap-2">
            {!wa?.connected ? (
              <button
                type="button"
                className={PRIMARY_BUTTON}
                disabled={wa === null || busy !== null}
                onClick={() => void handleWhatsAppStart()}
              >
                {busy === "wa:connect" ? "Starting…" : wa?.running ? "Refresh QR" : "Link with QR"}
              </button>
            ) : null}
            {wa?.running || wa?.paired ? (
              <button
                type="button"
                className={DANGER_BUTTON}
                disabled={busy !== null}
                onClick={() => void handleWhatsAppDisconnect(true)}
              >
                Unlink
              </button>
            ) : null}
          </div>
        </Row>

        {wa && !wa.connected ? (
          <Block>
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
              {wa.qr_code ? (
                <div className="flex flex-col items-center gap-1.5">
                  <QrCode text={wa.qr_code} size={184} label="WhatsApp multi-device pairing QR code" />
                  <span className="text-[11px] text-content/55">
                    WhatsApp › Settings › Linked Devices › Link a Device
                  </span>
                </div>
              ) : null}

              <div className="flex-1 space-y-2">
                <div className="text-[12px] font-medium text-content/80">Or pair with phone number</div>
                <div className="flex gap-2">
                  <SecretInput
                    revealedType="tel"
                    alwaysMask={false}
                    revealLabel="WhatsApp number"
                    value={phoneInput}
                    onChange={(e) => setPhoneInput(e.target.value)}
                    placeholder="Country code + number (e.g. 50499887766)"
                    wrapperClassName="min-w-0 flex-1"
                    className={INPUT}
                  />
                  <button
                    type="button"
                    className={SECONDARY_BUTTON}
                    disabled={busy !== null}
                    onClick={() => void handleWhatsAppPairPhone()}
                  >
                    {busy === "wa:pair" ? "Requesting…" : "Get Code"}
                  </button>
                </div>
                {wa.pairing_code ? (
                  <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 font-mono text-[16px] tracking-widest text-emerald-300">
                    {formatPairCode(wa.pairing_code)}
                  </div>
                ) : null}
                {wa.last_error ? (
                  <div className="text-[11.5px] text-amber-400">{wa.last_error}</div>
                ) : null}
              </div>
            </div>
          </Block>
        ) : null}
      </Card>
    </div>
  );
}
