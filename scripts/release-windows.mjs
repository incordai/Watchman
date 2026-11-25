// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Build, sign and describe a Windows release: the NSIS installer with the
// memory engine (npm run build:windows), signed for the updater, and its
// update feed (scripts/release-feed.mjs).
//
// The signing key never appears on a command line or in this repository: the
// paths to the key file and its password file come from
// WATCHMAN_SIGNING_KEY_FILE and WATCHMAN_SIGNING_KEY_PASSWORD_FILE, and
// their contents are handed only to the build process's environment
// (TAURI_SIGNING_PRIVATE_KEY, TAURI_SIGNING_PRIVATE_KEY_PASSWORD), which is
// what the Tauri bundler reads. The engine to bundle comes as for any build
// (INCORD_ENGINE_BIN, or a source build; see scripts/stage-engine.mjs), and
// the web reader from WATCHMAN_WEB_READER_BIN, else the pinned release
// downloaded for the target (scripts/stage-web-reader.mjs), Insi from
// INSI_BIN or a source build of INSI_SRC, and the sandbox insbx from INSBX_BIN
// or a source build of INSBX_SRC (scripts/stage-built-tool.mjs).
//
// Run by `npm run release:windows`.

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function secretFrom(variable) {
  const path = process.env[variable]
  if (!path) throw new Error(`set ${variable} to the file that holds it`)
  if (!existsSync(path)) throw new Error(`${variable} names no file: ${path}`)
  return readFileSync(path, 'utf8').trim()
}

const env = {
  ...process.env,
  TAURI_SIGNING_PRIVATE_KEY: secretFrom('WATCHMAN_SIGNING_KEY_FILE'),
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD: secretFrom('WATCHMAN_SIGNING_KEY_PASSWORD_FILE'),
}

const run = (args) => {
  const result = spawnSync('npm', args, { cwd: root, env, stdio: 'inherit', shell: true })
  if (result.status !== 0) throw new Error(`npm ${args.join(' ')} exited with ${result.status}`)
}

run(['run', 'build:windows', '--', '--config', join('src-tauri', 'tauri.release.conf.json')])
const feed = spawnSync(process.execPath, [join(root, 'scripts', 'release-feed.mjs')], { cwd: root, stdio: 'inherit' })
if (feed.status !== 0) throw new Error(`release-feed exited with ${feed.status}`)
