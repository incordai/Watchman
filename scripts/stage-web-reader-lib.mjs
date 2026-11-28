// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// What scripts/stage-web-reader.mjs does when no local Inbrowse build is named:
// fetch the release the settings pin (`tools.inbrowse.bundled_tag` in
// src-tauri/memory-engine.json) for the build TARGET's operating system and
// architecture, check it against the release's SHA-256, unpack it and give back
// the program. Nothing here names a platform's file: the file names are the
// settings' (`tools.inbrowse.assets`), as for the engine's own download
// (Inmem src/agents/inbrowse_install.rs), and the only platform vocabulary is
// the words of a Rust target triple.
//
// Tested by scripts/stage-web-reader.test.mjs (`npm run test:scripts`).

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** The OS word in a Rust target triple, and the `std::env::consts::OS` name the settings' rules use for it. */
const OS_OF_TRIPLE_WORD = { windows: 'windows', darwin: 'macos', linux: 'linux' }

const LIST_TIMEOUT_MS = 30_000
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000
const MAX_RELEASE_LIST_BYTES = 4 << 20
const MAX_ARCHIVE_BYTES = 512 << 20

/** The OS (as the settings name it), architecture and program suffix of a target triple. */
export function targetOf(triple) {
  const parts = String(triple).split('-')
  const arch = parts[0]
  const word = Object.keys(OS_OF_TRIPLE_WORD).find((w) => parts.slice(1).some((p) => p.startsWith(w)))
  if (!arch || !word) throw new Error(`cannot read an operating system and architecture from the target triple "${triple}"`)
  return { os: OS_OF_TRIPLE_WORD[word], arch, exe: word === 'windows' ? '.exe' : '' }
}

/** The release file for `triple`, by the settings' rules; refuses a target no build is published for. */
export function assetFor(source, triple) {
  const { os, arch } = targetOf(triple)
  const rule = (source.assets ?? []).find((r) => r.os === os && r.arch.includes(arch))
  if (!rule) throw new Error(`Inbrowse publishes no build for ${os} ${arch} (target ${triple}); set WATCHMAN_WEB_READER_BIN to a build of your own`)
  return rule.name.replaceAll('{os}', os).replaceAll('{arch}', arch)
}

/** The release tagged `tag` in GitHub's release list; a draft is not one. */
export function pickRelease(releases, tag) {
  const found = (Array.isArray(releases) ? releases : []).find((r) => r.tag_name === tag && r.draft !== true)
  if (!found) throw new Error(`release ${tag} is not in the release list`)
  return found
}

const isSha256 = (text) => /^[0-9a-f]{64}$/i.test(text)

/** The SHA-256 the release publishes for `asset`: its line in `sums` (SHA256SUMS) and GitHub's digest; two that disagree, or none, refuse. */
export function expectedSha256(release, asset, sums) {
  let fromSums
  for (const line of String(sums ?? '').split('\n')) {
    const [hash, name] = line.trim().split(/\s+/)
    if (name && name.replace(/^\*/, '') === asset && isSha256(hash)) fromSums = hash.toLowerCase()
  }
  const entry = (release.assets ?? []).find((a) => a.name === asset)
  const digest = typeof entry?.digest === 'string' && entry.digest.startsWith('sha256:') ? entry.digest.slice('sha256:'.length) : undefined
  const fromDigest = digest && isSha256(digest) ? digest.toLowerCase() : undefined
  if (fromSums && fromDigest && fromSums !== fromDigest) throw new Error(`the release's checksum file and GitHub's digest disagree about ${asset}`)
  const expected = fromSums ?? fromDigest
  if (!expected) throw new Error(`the release publishes no SHA-256 for ${asset}`)
  return expected
}

/** The address the release serves `name` at; only https, or this machine for tests. */
export function assetUrl(release, name) {
  const url = (release.assets ?? []).find((a) => a.name === name)?.browser_download_url
  if (typeof url !== 'string') return undefined
  const { protocol, hostname } = new URL(url)
  const local = hostname === '127.0.0.1' || hostname === 'localhost'
  return protocol === 'https:' || (protocol === 'http:' && local) ? url : undefined
}

class NonRetryableFetchError extends Error {}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const retryableStatus = (status) => status === 408 || status === 429 || status >= 500

/**
 * Download `url` with bounded size, per-attempt timeout, and retries on transient
 * network/stream drops (such as mid-stream `terminated` resets) or 5xx/429 responses.
 * Client errors (404, 403, …) and oversized responses fail immediately without retrying.
 */
export async function fetchBytes(
  fetchImpl,
  url,
  { cap, timeoutMs, headers, label = url, sizeLabel = label, attempts = 4, retryDelayMs = 500 },
) {
  let lastError
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' })
      if (!response.ok) {
        const message = `${label} answered ${response.status}`
        if (!retryableStatus(response.status)) throw new NonRetryableFetchError(message)
        throw new Error(message)
      }
      const bytes = Buffer.from(await response.arrayBuffer())
      if (bytes.length > cap) throw new NonRetryableFetchError(`${sizeLabel} is over ${cap} bytes; refused`)
      return bytes
    } catch (error) {
      if (error instanceof NonRetryableFetchError) throw new Error(error.message)
      lastError = error
      if (attempt < attempts && retryDelayMs > 0) await sleep(retryDelayMs * attempt)
    }
  }
  throw lastError
}

/**
 * Unpack `archive` (a file name inside `dir`) into `dir`. Run with `dir` as the
 * working folder and the bare file name: some `tar` programs read a drive letter
 * in a path as a remote host. A zip goes to `tar` first (some read zips) and to
 * `unzip` when that cannot.
 */
export function unpack(dir, archive) {
  const run = (program, args) => execFileSync(program, args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] })
  if (archive.endsWith('.zip')) {
    try {
      run('tar', ['-xf', archive])
    } catch {
      run('unzip', ['-o', archive])
    }
  } else {
    run('tar', ['-xzf', archive])
  }
}

/**
 * The release `source.bundled_tag` of Inbrowse, its file for `triple`, checked and
 * put at `outFile`. `source` is `tools.inbrowse` of the settings; `workDir` is a
 * folder to download and unpack in. Returns what was staged. Nothing is written to
 * `outFile` unless the archive matched its published SHA-256 and held the program.
 */
export async function stageFromRelease({ source, triple, outFile, workDir, fetchImpl = globalThis.fetch, token, retryDelayMs = 500 }) {
  const tag = source.bundled_tag
  if (!tag) throw new Error('the settings pin no release (tools.inbrowse.bundled_tag)')
  if (!source.releases_url) throw new Error('the settings name no release list (tools.inbrowse.releases_url)')
  const asset = assetFor(source, triple)
  const { exe } = targetOf(triple)

  // The token only lifts GitHub's rate limit for the list; it never goes to the file hosts.
  const listHeaders = { 'user-agent': 'watchman-build', accept: 'application/vnd.github+json', ...(token ? { authorization: `Bearer ${token}` } : {}) }
  const listing = await fetchBytes(fetchImpl, source.releases_url, { cap: MAX_RELEASE_LIST_BYTES, timeoutMs: LIST_TIMEOUT_MS, headers: listHeaders, retryDelayMs })
  const release = pickRelease(JSON.parse(listing.toString('utf8')), tag)

  const archiveUrl = assetUrl(release, asset)
  if (!archiveUrl) throw new Error(`release ${tag} has no ${asset} at an https address`)
  const sumsUrl = source.checksums_file ? assetUrl(release, source.checksums_file) : undefined
  const fileHeaders = { 'user-agent': 'watchman-build', accept: 'application/octet-stream' }
  const sums = sumsUrl ? (await fetchBytes(fetchImpl, sumsUrl, { cap: 1 << 20, timeoutMs: LIST_TIMEOUT_MS, headers: fileHeaders, retryDelayMs })).toString('utf8') : undefined
  const expected = expectedSha256(release, asset, sums)

  const archive = await fetchBytes(fetchImpl, archiveUrl, { cap: MAX_ARCHIVE_BYTES, timeoutMs: DOWNLOAD_TIMEOUT_MS, headers: fileHeaders, retryDelayMs })
  const got = createHash('sha256').update(archive).digest('hex')
  if (got !== expected) throw new Error(`${asset} of release ${tag} does not match its published SHA-256 (expected ${expected}, got ${got}); nothing was unpacked`)

  mkdirSync(workDir, { recursive: true })
  writeFileSync(join(workDir, asset), archive)
  unpack(workDir, asset)
  const program = join(workDir, `inbrowse${exe}`)
  if (!existsSync(program)) throw new Error(`${asset} holds no inbrowse${exe}`)

  mkdirSync(dirname(outFile), { recursive: true })
  copyFileSync(program, outFile)
  if (exe === '') chmodSync(outFile, 0o755)
  return { tag, asset, sha256: expected }
}

/** What the file next to a staged reader says about where it came from: a pinned release, or a local build. */
export const LOCAL_RECORD = 'local'
export const releaseRecord = ({ tag, sha256 }) => `${tag} ${sha256}`

/** Whether the staged reader may be reused as it is: it is a local build, or the release now pinned. */
export function reusable(record, tag) {
  const said = String(record ?? '').trim()
  return said === LOCAL_RECORD || (said !== '' && said.split(/\s+/)[0] === tag)
}
