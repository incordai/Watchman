// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Stage a tool Watchman builds from source where Tauri bundles it beside Watchman and the engine:
// `node scripts/stage-built-tool.mjs <name>`, for Insi (github.com/incordai/Insi) and insbx (the sandbox, built from
// Incode's source; the owner, 2026-11-26: every user gets the sandbox with Watchman).
//
// Every value comes from src-tauri/memory-engine.json `tools.<name>`. Tauri resolves `externalBin:
// ["binaries/<binary>"]` to `binaries/<binary>-<target triple><exe>`, so the triple is read from rustc. The tool comes
// from, in order:
//   - the file named by `prebuilt_env` (a release pipeline's own build);
//   - a cargo build of the package in `source` (or `source_env`), skipped when a stamp says the staged copy was
//     built from the current sources.
// Either way the file must be the tool (its marker string), checked before it is staged.
// The build TARGET is the machine this runs on unless --target, WATCHMAN_TARGET,
// TAURI_ENV_TARGET_TRIPLE or CARGO_BUILD_TARGET names another.
//
// Neither publishes a release yet, so this builds from source like scripts/stage-engine.mjs. Run by
// `npm run stage:insi` and `npm run stage:insbx`, which the bundle builds run first. Decisions live in
// stage-built-tool-lib.mjs (tested).

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isCurrent, missingFromBundle, requireTool, resolveTargetTriple, stagedPath, toolSource } from './stage-built-tool-lib.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const name = process.argv[2]
const tools = JSON.parse(readFileSync(join(root, 'src-tauri', 'memory-engine.json'), 'utf8')).tools
const settings = tools[name]
if (!name || !settings?.package) throw new Error(`name a tool built from source: ${Object.keys(tools).filter((k) => tools[k]?.package).join(', ')}`)

// Every bundle config must ship the tool, or the installed app looks for a file it never got.
const confs = Object.fromEntries(
  ['tauri.engine.conf.json', 'tauri.engine.macos.conf.json', 'tauri.engine.windows.conf.json'].map((name) => [
    name,
    JSON.parse(readFileSync(join(root, 'src-tauri', name), 'utf8')).bundle.externalBin,
  ]),
)
const missing = missingFromBundle(confs, settings)
if (missing.length) throw new Error(`these bundle configs do not ship ${settings.binary}: ${missing.join(', ')}`)

const line = execFileSync('rustc', ['-vV'], { encoding: 'utf8' })
  .split('\n')
  .find((l) => l.startsWith('host:'))
if (!line) throw new Error('could not read the host triple from `rustc -vV`')
const host = line.slice('host:'.length).trim()
const triple = resolveTargetTriple(process.argv, process.env, host)
const targetPlatform = triple.includes('-windows-') ? 'win32' : process.platform
const staged = stagedPath(root, settings, triple, targetPlatform)
const stampPath = `${staged}.stamp`
const sha256File = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
mkdirSync(dirname(staged), { recursive: true })

/// A hash of every source file's path, size and mtime under the settings' folders and files.
function sourceFingerprint(source) {
  const SEP = String.fromCharCode(31)
  const skip = new Set(['target', 'node_modules', '.git', '.insi-work'])
  const parts = []
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = join(d, e.name)
      if (e.isDirectory()) {
        if (!skip.has(e.name)) walk(p)
      } else {
        const st = statSync(p)
        parts.push(`${p}${SEP}${st.size}${SEP}${st.mtimeMs}`)
      }
    }
  }
  for (const dir of settings.fingerprint_dirs) if (existsSync(join(source, dir))) walk(join(source, dir))
  for (const file of settings.fingerprint_files) {
    const p = join(source, file)
    if (existsSync(p)) parts.push(`${p}${SEP}${statSync(p).size}${SEP}${statSync(p).mtimeMs}`)
  }
  return createHash('sha256').update(`${triple}${SEP}${parts.join(SEP)}`).digest('hex')
}

const prebuilt = process.env[settings.prebuilt_env]
if (prebuilt) {
  if (!existsSync(prebuilt)) throw new Error(`${settings.prebuilt_env} names no file: ${prebuilt}`)
  requireTool(prebuilt, settings)
  copyFileSync(prebuilt, staged)
  writeFileSync(stampPath, JSON.stringify({ prebuilt, binary: sha256File(staged) }))
  console.log(`[${name}] staged the prebuilt ${prebuilt}`)
} else {
  const source = toolSource(root, settings, process.env)
  if (!existsSync(join(source, 'Cargo.toml'))) {
    throw new Error(`no ${name} source at ${source}. Set ${settings.source_env} to its repository, or ${settings.prebuilt_env} to a built ${settings.binary}.`)
  }
  const fingerprint = sourceFingerprint(source)
  let stamp = null
  try {
    stamp = JSON.parse(readFileSync(stampPath, 'utf8'))
  } catch {
    stamp = null
  }
  const exists = existsSync(staged)
  if (isCurrent({ exists, stamp, fingerprint, binaryHash: exists ? sha256File(staged) : '' }) && !process.env[settings.force_env]) {
    console.log(`[${name}] the staged copy matches the sources (set ${settings.force_env}=1 to rebuild)`)
  } else {
    console.log(`[${name}] building ${source} (${triple})`)
    const cargoArgs = ['build', '--release', '-p', settings.package, '--manifest-path', join(source, 'Cargo.toml')]
    if (triple !== host) cargoArgs.push('--target', triple)
    execFileSync('cargo', cargoArgs, { stdio: 'inherit' })
    const targetDir = process.env.CARGO_TARGET_DIR ? resolve(process.env.CARGO_TARGET_DIR) : join(source, 'target')
    const built = join(targetDir, ...(triple !== host ? [triple] : []), 'release', `${settings.binary}${targetPlatform === 'win32' ? '.exe' : ''}`)
    requireTool(built, settings)
    copyFileSync(built, staged)
    writeFileSync(stampPath, JSON.stringify({ sources: fingerprint, binary: sha256File(staged) }))
  }
}

// The copy reused from an earlier run is checked too.
requireTool(staged, settings)
console.log(`[${name}] staged ${staged} (${(statSync(staged).size / (1024 * 1024)).toFixed(1)} MB)`)
