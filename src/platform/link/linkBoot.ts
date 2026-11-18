// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { LinkStorage } from "./linkStore";
import { PairingError, parsePairingLink, type PairedPhone, type PairingLink } from "./pairing";

/*
 * How the hosted phone app (the phone-link build, `web/install.ts`) finds the
 * computer it belongs to, before the app starts:
 *
 *   1. opened from a pairing link (`#v=1&a&c&k&e`): the fragment is wiped from
 *      the address bar and history at once, the code redeemed, the pairing kept;
 *   2. else the pairing this browser kept from before (`linkStore.ts`);
 *   3. else the phone asks for the link to be pasted (`app/web/LinkSignIn.tsx`),
 *      and again, saying why, until one pairs.
 *
 * Every dependency is passed in so the order can be tested
 * (`linkBoot.test.ts`); `install.ts` passes the browser's own.
 */

export interface BootDeps {
  /** `location.hash` when the page loaded. */
  hash: string;
  /** Removes the fragment from the address bar and history (`history.replaceState`). */
  clearFragment: () => void;
  storage: LinkStorage;
  /** Redeems a pairing link (`pairing.ts` pairPhone, with the relay's origin bound). */
  pair: (link: PairingLink) => Promise<PairedPhone>;
  /** Asks for a pairing link to be pasted, saying why when `message` is set. */
  askForLink: (message?: string) => Promise<string>;
}

const messageOf = (reason: unknown) =>
  reason instanceof PairingError || reason instanceof Error ? reason.message : String(reason);

/** The fragment of a pasted pairing link, or the text itself when it is only a fragment. */
function fragmentOf(text: string): string {
  const trimmed = text.trim();
  const at = trimmed.indexOf("#");
  return at >= 0 ? trimmed.slice(at) : `#${trimmed}`;
}

async function pairAndKeep(deps: BootDeps, link: PairingLink): Promise<PairedPhone> {
  const phone = await deps.pair(link);
  // Kept before it is used: a phone that paired but forgot it would have used
  // up its one-time code for nothing.
  await deps.storage.save(phone);
  return phone;
}

export async function pairedPhone(deps: BootDeps): Promise<PairedPhone> {
  let message: string | undefined;
  let opened: PairingLink | null = null;
  try {
    opened = parsePairingLink(deps.hash);
  } catch (reason) {
    message = messageOf(reason);
  }
  if (deps.hash.includes("k=")) deps.clearFragment();
  if (opened) {
    try {
      return await pairAndKeep(deps, opened);
    } catch (reason) {
      message = messageOf(reason);
    }
  } else if (!message) {
    const kept = await deps.storage.load().catch(() => null);
    if (kept) return kept;
  }
  for (;;) {
    const pasted = await deps.askForLink(message);
    try {
      const link = parsePairingLink(fragmentOf(pasted));
      if (!link) throw new PairingError("That isn't a pairing link. Copy the whole link from Watchman on your computer.");
      return await pairAndKeep(deps, link);
    } catch (reason) {
      message = messageOf(reason);
    }
  }
}

/** A name the computer shows for this phone, from what the browser says it is. */
export function deviceName(userAgent: string): string {
  if (/iPhone/.test(userAgent)) return "iPhone";
  if (/iPad/.test(userAgent)) return "iPad";
  if (/Android/.test(userAgent)) return /Mobile/.test(userAgent) ? "Android phone" : "Android tablet";
  return "Browser";
}
