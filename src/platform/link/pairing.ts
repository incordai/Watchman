// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { base64UrlToBytes, importLinkKey, KEY_LEN, type LinkKey } from "./seal";

/*
 * Pairing a phone over the link (`docs/phone-link-relay-plan.md` §5 in the Chat
 * repo). Watchman on the computer asks its engine for a pairing link
 * (`POST /v1/link/pair/start`) and shows it as a QR code; the phone's camera
 * opens it:
 *
 *   https://watchman.incord.ai/#v=1&a={account}&c={code}&k={link key, base64url}&e={engine}
 *
 * Everything secret is in the fragment, which a browser never sends to a
 * server: the relay sees the code once (redeem) and never sees the key. The
 * phone redeems the code for a device token at
 * `POST {relay}/v1/link/u/{account}/pair/redeem` (`server/src/link/http.rs`
 * redeem), then keeps the token and the key (`linkStore.ts`).
 * Used by `web/install.ts` in the phone-link build.
 */

export interface PairingLink {
  account: string;
  code: string;
  /** The raw 32-byte link key, imported and dropped by `pairPhone`. */
  key: Uint8Array;
  engine: string;
}

export interface LinkEngineInfo {
  id: string;
  kind: string;
  name: string;
  online: boolean;
}

/** What the phone keeps once paired. */
export interface PairedPhone {
  account: string;
  deviceId: string;
  deviceToken: string;
  link: LinkKey;
  /** The engine the pairing link named: the one opened first. */
  engine: string;
  engines: LinkEngineInfo[];
}

export class PairingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PairingError";
  }
}

/** The relay's own id rule for engines (`server/src/link/mod.rs` valid_engine_id). */
const ENGINE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const CODE = /^[A-Za-z0-9-]{4,64}$/;
const MAX_ACCOUNT_LEN = 128;

/**
 * The pairing link in `hash` (`location.hash`), or null when the page was not
 * opened from one. A fragment that claims to be a pairing link but is broken
 * throws, so the phone can say so instead of showing the sign-in.
 */
export function parsePairingLink(hash: string): PairingLink | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  if (!params.has("v")) return null;
  if (params.get("v") !== "1") throw new PairingError("This pairing link is from a newer Watchman. Update Watchman on your computer and phone.");
  const account = params.get("a") ?? "";
  const code = params.get("c") ?? "";
  const engine = params.get("e") ?? "";
  const keyText = params.get("k") ?? "";
  if (!account || account.length > MAX_ACCOUNT_LEN || !CODE.test(code) || !ENGINE_ID.test(engine) || !keyText) {
    throw new PairingError("This pairing link is incomplete. Scan the code again, or copy the whole link.");
  }
  let key: Uint8Array;
  try {
    key = base64UrlToBytes(keyText);
  } catch {
    throw new PairingError("This pairing link is damaged. Scan the code again.");
  }
  if (key.length !== KEY_LEN) throw new PairingError("This pairing link is damaged. Scan the code again.");
  return { account, code, key, engine };
}

/** `wss://…/v1/link/u/{account}/phone` for a relay at `origin` (http or https). */
export function phoneSocketUrl(origin: string, account: string): string {
  const url = new URL(`/v1/link/u/${encodeURIComponent(account)}/phone`, origin);
  url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
  return url.href;
}

/** The relay's refusal in words the phone shows (`server/src/link/mod.rs` LinkError). */
function redeemRefusal(status: number, type: string | undefined, retryAfter: string | null): string {
  if (type === "invalid_code") return "That pairing code has expired or was already used. Make a new one on your computer.";
  if (type === "too_many_devices") return "Your account already has the most phones it can pair. Remove one on your computer first.";
  if (status === 429) {
    const seconds = Number(retryAfter);
    return Number.isFinite(seconds) && seconds > 0
      ? `Too many tries. Try again in ${Math.ceil(seconds)} seconds.`
      : "Too many tries. Try again in a minute.";
  }
  return `The relay could not pair this phone (${status}).`;
}

const engineInfo = (raw: unknown): LinkEngineInfo[] =>
  Array.isArray(raw)
    ? raw
        .filter((e): e is Record<string, unknown> => !!e && typeof e === "object" && typeof (e as { id?: unknown }).id === "string")
        .map((e) => ({
          id: String(e.id),
          kind: typeof e.kind === "string" ? e.kind : "desktop",
          name: typeof e.name === "string" && e.name ? e.name : String(e.id),
          online: e.online === true,
        }))
    : [];

/**
 * Redeems the link's code and imports its key. The raw key is not kept: only
 * the non-extractable `LinkKey` leaves here.
 */
export async function pairPhone(
  link: PairingLink,
  options: { relayOrigin: string; deviceName: string; fetch: typeof fetch },
): Promise<PairedPhone> {
  const url = new URL(`/v1/link/u/${encodeURIComponent(link.account)}/pair/redeem`, options.relayOrigin);
  let response: Response;
  try {
    response = await options.fetch(url.href, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: link.code, device_name: options.deviceName.slice(0, 64) }),
    });
  } catch {
    throw new PairingError("Couldn't reach the relay. Check this phone's connection and try again.");
  }
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok) {
    const type = (body?.error as { type?: unknown } | undefined)?.type;
    throw new PairingError(redeemRefusal(response.status, typeof type === "string" ? type : undefined, response.headers.get("retry-after")));
  }
  const deviceId = body?.device_id;
  const deviceToken = body?.device_token;
  if (typeof deviceId !== "string" || typeof deviceToken !== "string" || !deviceToken) {
    throw new PairingError("The relay's answer was not a pairing. Try again.");
  }
  const account = typeof body?.account === "string" && body.account ? body.account : link.account;
  return {
    account,
    deviceId,
    deviceToken,
    link: await importLinkKey(link.key),
    engine: link.engine,
    engines: engineInfo(body?.engines),
  };
}
