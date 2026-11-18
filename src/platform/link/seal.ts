// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * The phone link's end-to-end seal: the same envelope as the memory engine's
 * `Inmem/src/sync/p2p/seal.rs` `seal`/`open_ring`, byte for byte,
 * so a frame sealed here opens in the engine's link client and back.
 *
 *   base64( "ISL2" ++ key_id[8] ++ nonce[12] ++ ciphertext ++ tag[16] )
 *
 * AES-256-GCM under the 32-byte link key; `key_id` is the first 8 bytes of
 * SHA-256(key); the header ("ISL2" ++ key_id) is the associated data
 * (`seal.rs` header_aad), so it is authenticated though not secret. Standard
 * base64 with padding, as the engine's `STANDARD` engine writes it.
 *
 * The key is imported non-extractable: once a `LinkKey` exists, script can use
 * it but never read it back (it is kept in IndexedDB that way, `linkStore.ts`).
 * Used by the link session (`session.ts`) for every `data` frame's `b`.
 */

const MAGIC = new Uint8Array([0x49, 0x53, 0x4c, 0x32]); // "ISL2"
const KEY_ID_LEN = 8;
const NONCE_LEN = 12;
/** The GCM tag WebCrypto appends to the ciphertext, as the `aes-gcm` crate does. */
const TAG_LEN = 16;
export const KEY_LEN = 32;

export interface LinkKey {
  key: CryptoKey;
  /** First 8 bytes of SHA-256 of the raw key: names the key in each envelope. */
  id: Uint8Array;
}

/** Why a frame could not be opened (`seal.rs` OpenError). */
export class OpenError extends Error {
  constructor(
    readonly kind: "unknown-key" | "bad",
    message: string,
  ) {
    super(message);
    this.name = "OpenError";
  }
}

function subtle(): SubtleCrypto {
  // WebCrypto exists only in a secure context (https or localhost). The link
  // must fail loudly there, never fall back to sending anything in the clear.
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error("This page is not a secure (https) page, so it cannot encrypt the link.");
  return s;
}

export const bytesToBase64 = (bytes: Uint8Array): string => {
  let text = "";
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text);
};

export function base64ToBytes(b64: string): Uint8Array {
  const text = atob(b64.trim());
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i);
  return out;
}

/** The pairing link carries the key as base64url without padding; seal.rs reads standard base64. */
export function base64UrlToBytes(b64url: string): Uint8Array {
  const std = b64url.trim().replace(/-/g, "+").replace(/_/g, "/");
  return base64ToBytes(std + "=".repeat((4 - (std.length % 4)) % 4));
}

/** Imports a raw 32-byte link key, non-extractable, with its key id. */
export async function importLinkKey(raw: Uint8Array): Promise<LinkKey> {
  if (raw.length !== KEY_LEN) throw new Error(`A link key is ${KEY_LEN} bytes, this one is ${raw.length}.`);
  const digest = new Uint8Array(await subtle().digest("SHA-256", raw));
  const key = await subtle().importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  return { key, id: digest.slice(0, KEY_ID_LEN) };
}

const header = (id: Uint8Array) => {
  const out = new Uint8Array(MAGIC.length + KEY_ID_LEN);
  out.set(MAGIC, 0);
  out.set(id, MAGIC.length);
  return out;
};

/**
 * Seals `plaintext` → the envelope, base64. A fresh random nonce every call:
 * a (key, nonce) pair is never reused. `nonce` exists for known-answer tests only.
 */
export async function seal(link: LinkKey, plaintext: Uint8Array, nonce?: Uint8Array): Promise<string> {
  const iv = nonce ?? globalThis.crypto.getRandomValues(new Uint8Array(NONCE_LEN));
  if (iv.length !== NONCE_LEN) throw new Error("A nonce is 12 bytes.");
  const aad = header(link.id);
  const ct = new Uint8Array(
    await subtle().encrypt({ name: "AES-GCM", iv, additionalData: aad, tagLength: TAG_LEN * 8 }, link.key, plaintext),
  );
  const out = new Uint8Array(aad.length + NONCE_LEN + ct.length);
  out.set(aad, 0);
  out.set(iv, aad.length);
  out.set(ct, aad.length + NONCE_LEN);
  return bytesToBase64(out);
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Opens an envelope sealed under `link`. A blob naming another key is
 * `unknown-key`; anything else that won't open (tampered, truncated, not an
 * envelope) is `bad`. The header AS RECEIVED is the associated data, so an
 * edited header fails the tag rather than being read as another envelope.
 */
export async function open(link: LinkKey, blobB64: string): Promise<Uint8Array> {
  let raw: Uint8Array;
  try {
    raw = base64ToBytes(blobB64);
  } catch {
    throw new OpenError("bad", "The frame is not base64.");
  }
  const headerLen = MAGIC.length + KEY_ID_LEN;
  if (raw.length < headerLen + NONCE_LEN + TAG_LEN || !sameBytes(raw.subarray(0, MAGIC.length), MAGIC)) {
    throw new OpenError("bad", "The frame is not a sealed envelope.");
  }
  const id = raw.subarray(MAGIC.length, headerLen);
  if (!sameBytes(id, link.id)) throw new OpenError("unknown-key", "The frame was sealed with another key.");
  try {
    return new Uint8Array(
      await subtle().decrypt(
        { name: "AES-GCM", iv: raw.subarray(headerLen, headerLen + NONCE_LEN), additionalData: raw.subarray(0, headerLen), tagLength: TAG_LEN * 8 },
        link.key,
        raw.subarray(headerLen + NONCE_LEN),
      ),
    );
  } catch {
    throw new OpenError("bad", "The frame did not open (wrong key or tampered).");
  }
}
