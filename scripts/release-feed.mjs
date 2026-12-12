// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Write the update feed (latest.json) for a signed Windows build, beside the
// installer it describes.
//
// Every value comes from files the build already uses: the version from
// src-tauri/tauri.conf.json, the feed address from
// src-tauri/tauri.release.conf.json (plugins.updater.endpoints[0]; the
// installer is published in the same folder), the notes from the version's
// CHANGELOG.md section, and the signature from the `.sig` file the build
// writes when TAURI_SIGNING_PRIVATE_KEY is set. Installed copies read this
// file (src/app/model/updater.ts, the updater plugin) and offer the update.
//
// Run by scripts/release-windows.mjs (`npm run release:windows`), after the
// signed build.

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const json = (p) => JSON.parse(readFileSync(join(root, p), 'utf8'))

const app = json('src-tauri/tauri.conf.json')
const release = json('src-tauri/tauri.release.conf.json')
const version = app.version
const feed = release.plugins?.updater?.endpoints?.[0]
if (!feed) throw new Error('tauri.release.conf.json names no updater endpoint')
const base = feed.slice(0, feed.lastIndexOf('/') + 1)

const bundle = join(root, 'target', 'release', 'bundle', 'nsis')
const installer = `${app.productName}_${version}_x64-setup.exe`
const sigPath = join(bundle, `${installer}.sig`)
if (!existsSync(join(bundle, installer))) throw new Error(`no installer for ${version}: ${join(bundle, installer)}`)
if (!existsSync(sigPath)) {
  throw new Error(`no signature ${sigPath}: build with TAURI_SIGNING_PRIVATE_KEY set (npm run release:windows)`)
}

// The version's own section of the changelog, without its heading.
// Line ends normalised: a Windows checkout gives CRLF, which the update
// dialog would show as stray characters.
const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8').replace(/\r\n/g, '\n')
const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const section = changelog.match(new RegExp(`^## \\[${escaped}\\][^\\n]*\\n([\\s\\S]*?)(?=^## \\[|(?![\\s\\S]))`, 'm'))
if (!section) throw new Error(`CHANGELOG.md has no section for ${version}`)

const latest = {
  version,
  notes: section[1].trim(),
  pub_date: new Date().toISOString(),
  platforms: {
    'windows-x86_64': {
      signature: readFileSync(sigPath, 'utf8').trim(),
      url: `${base}${version}/${installer}`,
    },
  },
}

// Optional macOS Apple Silicon updater artifact (merged when provided via env vars).
const macArmSig = process.env.WATCHMAN_MAC_ARM_SIG_FILE
const macArmAsset = process.env.WATCHMAN_MAC_ARM_ASSET || `Watchman_${version}_aarch64.app.tar.gz`
if (macArmSig && existsSync(macArmSig)) {
  latest.platforms['darwin-aarch64'] = {
    signature: readFileSync(macArmSig, 'utf8').trim(),
    url: `${base}${version}/${macArmAsset}`,
  }
}

const out = join(bundle, 'latest.json')
writeFileSync(out, `${JSON.stringify(latest, null, 2)}\n`)
console.log(`[feed] ${out}: ${version} -> ${Object.entries(latest.platforms).map(([k, v]) => `${k}=${v.url}`).join(', ')}`)
