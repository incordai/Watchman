// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// The decisions behind scripts/stage-built-tool.mjs, kept apart so they are tested without cargo
// (scripts/stage-built-tool.test.mjs). Every value comes from memory-engine.json `tools.<name>` (Insi, insbx).
import { readFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'

/// Where Tauri looks for an externalBin `binaries/<binary>`: `<out_dir>/<binary>-<triple>[.exe]`.
export function stagedPath(root, settings, triple, platform) {
  const exe = platform === 'win32' ? '.exe' : ''
  return join(root, settings.out_dir, `${settings.binary}-${triple}${exe}`)
}

/// Resolve the Cargo/Tauri build target triple from CLI `--target`, build env vars, or the host triple.
export function resolveTargetTriple(argv, env, host) {
  const targetArg = argv.indexOf('--target')
  const flagTarget = targetArg >= 0 ? argv[targetArg + 1] : undefined
  return (
    flagTarget ||
    env.WATCHMAN_TARGET ||
    env.TAURI_ENV_TARGET_TRIPLE ||
    env.CARGO_BUILD_TARGET ||
    host
  )
}

/// The checkout to build: the folder in `settings.source_env` when set, else `settings.source` (relative to the
/// Watchman checkout, so `../insi` is the repository beside it).
export function toolSource(root, settings, env) {
  const named = env[settings.source_env]
  if (named) return resolve(named)
  return isAbsolute(settings.source) ? settings.source : resolve(root, settings.source)
}

/// A staged copy is reused only while the sources and the staged file are both the ones the stamp recorded.
export function isCurrent({ exists, stamp, fingerprint, binaryHash }) {
  return Boolean(exists && stamp && stamp.sources === fingerprint && stamp.binary === binaryHash)
}

/// The bundle configs (name -> externalBin list) that do not ship the tool; each must, or the app looks for a
/// file the installer never wrote.
export function missingFromBundle(confs, settings) {
  const entry = `${settings.out_dir.replace(/^src-tauri\//, '')}/${settings.binary}`
  return Object.entries(confs)
    .filter(([, bins]) => !bins.includes(entry))
    .map(([name]) => name)
}

/// Refuse a file that is not the tool (a wrong path, another program) before it is staged: it must carry
/// `settings.marker.text`, a string only the tool's own code holds.
export function requireTool(file, settings) {
  if (!readFileSync(file).includes(settings.marker.text)) {
    throw new Error(`${file} is not ${settings.binary}: "${settings.marker.name}" (marker "${settings.marker.text}") is missing`)
  }
}
