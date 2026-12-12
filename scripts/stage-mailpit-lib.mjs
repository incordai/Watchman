// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// The pinned Mailpit release Watchman ships for an agent's local email inbox
// (`email.new {"via":"local"}`, src-tauri/src/agent_email/local.rs), and how it is
// staged: one asset per platform, downloaded from the release, checked against the
// SHA-256 recorded HERE and unpacked. The digests are recorded, not fetched: a build
// never trusts what the file host says about the file it serves.
//
// Mailpit (github.com/axllent/mailpit) is MIT-licensed. v1.33.1 (2026-11-07) is
// pinned, a patch release some days old; a newer release is not shipped until the
// owner says so. The digests are GitHub's own per-asset SHA-256 from the release
// API (`GET /repos/axllent/mailpit/releases/tags/v1.33.1`, asset `digest`), read
// on 2026-11-22; Mailpit publishes no checksums file. Changing the tag means
// reading the new release's digests into this table, never fetching them at build.
//
// The download address is `watchman.mailpit.release_url` in
// src-tauri/memory-engine.json (no address is written into code). Tested by
// scripts/stage-mailpit.test.mjs (`npm run test:scripts`). Sibling:
// scripts/stage-web-reader-lib.mjs, whose `targetOf` and `unpack` this uses.

import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fetchBytes, targetOf, unpack } from './stage-web-reader-lib.mjs'

export const MAILPIT_TAG = 'v1.33.1'
/** Pass `--no-release-check` so CI verification never fails with exit 1 on GitHub API 403 rate limits. */
export const MAILPIT_VERSION_ARGS = ['version', '--no-release-check']

/** Each platform's asset and its SHA-256, in full. */
export const MAILPIT_ASSETS = {
  'mailpit-darwin-amd64.tar.gz': 'd8ca2a9da16c977189f2514a7fc28f8a47fe050bd2b0296a13c815288b5fe39f',
  'mailpit-darwin-arm64.tar.gz': '15703838762355d42befeb1c942f3a5cc53bcf1fa3ba6abc216a05dd254a8ac2',
  'mailpit-linux-amd64.tar.gz': '84d7fe375ebef25df26758984dc0d5d5e17d8c0734cb2e77be7873b14ab51716',
  'mailpit-linux-arm64.tar.gz': '3c5f076cb676d6980e47da030861c6d60f1f5614103dea93cccbcdfc43198e12',
  'mailpit-windows-amd64.zip': '0bcf8f1e7c21005b30c206064ff2f37dac602ef66774e558379d326f5673d652',
  'mailpit-windows-arm64.zip': '3f0bedc92aa55003588446920532eb9368547a8d151ea6a6d93a24490c00b45e',
}

const DOWNLOAD_TIMEOUT_MS = 10 * 60_000
const MAX_ARCHIVE_BYTES = 64 << 20
const ARCH_WORD = { x86_64: 'amd64', aarch64: 'arm64' }

/** The release file for a Rust target triple; refuses a target no build is pinned for. */
export function mailpitAssetFor(triple) {
  const { os, arch } = targetOf(triple)
  const word = ARCH_WORD[arch]
  const name = word && `mailpit-${os === 'macos' ? 'darwin' : os}-${word}.${os === 'windows' ? 'zip' : 'tar.gz'}`
  if (!name || !(name in MAILPIT_ASSETS)) throw new Error(`no Mailpit build is pinned for ${os} ${arch} (target ${triple})`)
  return name
}

/** The address the pinned release serves `asset` at, from the settings' `release_url` (no closing slash). */
export function mailpitUrl(releaseUrl, asset) {
  const url = new URL(`${String(releaseUrl).replace(/\/+$/, '')}/${MAILPIT_TAG}/${asset}`)
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error(`the Mailpit release address must be https: ${url.origin}`)
  return url.href
}

/**
 * The pinned Mailpit for `triple`, checked and put at `outFile`. Nothing is written to `outFile` unless the archive matched its
 * recorded SHA-256 and held the program. `workDir` is a folder to download and unpack in. Returns what was staged.
 */
export async function stageMailpit({ releaseUrl, triple, outFile, workDir, fetchImpl = globalThis.fetch, retryDelayMs = 500 }) {
  const asset = mailpitAssetFor(triple)
  const { exe } = targetOf(triple)
  const archive = await fetchBytes(fetchImpl, mailpitUrl(releaseUrl, asset), {
    cap: MAX_ARCHIVE_BYTES,
    timeoutMs: DOWNLOAD_TIMEOUT_MS,
    headers: { 'user-agent': 'watchman-build', accept: 'application/octet-stream' },
    label: `${asset} of ${MAILPIT_TAG}`,
    sizeLabel: asset,
    retryDelayMs,
  })
  const expected = MAILPIT_ASSETS[asset]
  const got = createHash('sha256').update(archive).digest('hex')
  if (got !== expected) throw new Error(`${asset} of ${MAILPIT_TAG} does not match its recorded SHA-256 (expected ${expected}, got ${got}); nothing was unpacked`)

  mkdirSync(workDir, { recursive: true })
  writeFileSync(join(workDir, asset), archive)
  unpack(workDir, asset)
  const program = join(workDir, `mailpit${exe}`)
  if (!existsSync(program)) throw new Error(`${asset} holds no mailpit${exe}`)
  mkdirSync(dirname(outFile), { recursive: true })
  copyFileSync(program, outFile)
  if (exe === '') chmodSync(outFile, 0o755)
  return { tag: MAILPIT_TAG, asset, sha256: expected }
}

/** What the file next to a staged Mailpit says: the tag and SHA-256 it was staged from. */
export const mailpitRecord = ({ tag, sha256 }) => `${tag} ${sha256}`

/** Whether a staged Mailpit may be reused: its record names the pinned tag. */
export const mailpitReusable = (record) => String(record ?? '').trim().split(/\s+/)[0] === MAILPIT_TAG
