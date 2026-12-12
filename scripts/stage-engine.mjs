// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Stage the Incord memory engine where Tauri bundles it beside Watchman.
//
// Every value comes from src-tauri/memory-engine.json (its `binary`, `build`,
// `supervisor` and `timeouts`), the file the app reads at run time
// (src-tauri/src/memory_engine/config.rs), so the installer and the app name
// the same engine, task and wait.
//
// Tauri resolves `externalBin: ["binaries/<binary>"]` (tauri.engine.conf.json)
// to `binaries/<binary>-<target triple><exe>`, so the triple is read from
// rustc. The engine comes from, in order:
//   - the file named by build.prebuilt_env (a release pipeline's own build);
//   - a cargo build of build.source (or build.source_env), skipped when a
//     stamp says the staged copy was built from the current sources.
// Either way the staged file must carry every build.markers string: a feature
// compiled out installs and runs and quietly does less (Web Push, the GPU).
//
// It also writes src-tauri/windows/engine.nsh, the values the installer
// hooks (src-tauri/windows/hooks.nsh) use to stop the engine, disconnect the
// coding agents (`commands.unsetup`) and remove the engine's task.
//
// Run by `npm run stage:engine`, which `build:windows` (and the other bundle
// builds) run first.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveTargetTriple } from './stage-built-tool-lib.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const settings = JSON.parse(readFileSync(join(root, 'src-tauri', 'memory-engine.json'), 'utf8'))
const build = settings.build

function hostTriple() {
  const line = execFileSync('rustc', ['-vV'], { encoding: 'utf8' })
    .split('\n')
    .find((l) => l.startsWith('host:'))
  if (!line) throw new Error('could not read the host triple from `rustc -vV`')
  return line.slice('host:'.length).trim()
}

// tauri.engine.conf.json names the bundled file too (a Tauri config can't
// read this one); the two must agree or the app looks for a file not shipped.
const bundleConf = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.engine.conf.json'), 'utf8'))
const externalBin = bundleConf.bundle.externalBin
if (!externalBin.includes(`${build.out_dir.replace(/^src-tauri\//, '')}/${settings.binary}`)) {
  throw new Error(`tauri.engine.conf.json externalBin ${JSON.stringify(externalBin)} does not name ${settings.binary}`)
}

const host = hostTriple()
const triple = resolveTargetTriple(process.argv, process.env, host)
const isWindows = triple.includes('-windows-')
const isDarwin = triple.includes('-darwin')
const exe = isWindows ? '.exe' : ''
const outDir = join(root, build.out_dir)
const staged = join(outDir, `${settings.binary}-${triple}${exe}`)
const stampPath = `${staged}.stamp`
const sha256File = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
const features = (isDarwin ? build.features.darwin : build.features.default).join(',')
mkdirSync(outDir, { recursive: true })

/// A hash of every source file's path, size and mtime: a reverted file or a
/// change confined to a crate both change it, where a newest-mtime check would not.
function sourceFingerprint(source) {
  const SEP = String.fromCharCode(31)
  const skip = new Set(['target', 'node_modules', '.git', '.backups', '.incord'])
  const parts = []
  const walk = (d) => {
    let entries
    try {
      entries = readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))
    } catch {
      return
    }
    for (const e of entries) {
      const p = join(d, e.name)
      if (e.isDirectory()) {
        if (!skip.has(e.name)) walk(p)
      } else {
        const st = statSync(p)
        parts.push(`${p}${SEP}${st.size}${SEP}${st.mtimeMs}`)
      }
    }
  }
  for (const dir of build.fingerprint_dirs) if (existsSync(join(source, dir))) walk(join(source, dir))
  for (const file of build.fingerprint_files) {
    const p = join(source, file)
    if (existsSync(p)) parts.push(`${p}${SEP}${statSync(p).size}${SEP}${statSync(p).mtimeMs}`)
  }
  return createHash('sha256').update(`${triple}${SEP}${features}${SEP}${parts.join(SEP)}`).digest('hex')
}

const prebuilt = process.env[build.prebuilt_env]
/// Refuse `file` unless every build.markers string is in it: a feature
/// compiled out installs and runs and quietly does less. Checked before a
/// file is staged, so a refused one never sits where the bundler looks.
function requireMarkers(file) {
  const bytes = readFileSync(file)
  for (const marker of build.markers) {
    if (!bytes.includes(marker.text)) {
      throw new Error(
        `${file} has ${marker.name} compiled out (marker "${marker.text}" missing). ` +
          `Build it with --features ${features}.`,
      )
    }
  }
}

if (prebuilt) {
  if (!existsSync(prebuilt)) throw new Error(`${build.prebuilt_env} names no file: ${prebuilt}`)
  requireMarkers(prebuilt)
  copyFileSync(prebuilt, staged)
  writeFileSync(stampPath, JSON.stringify({ prebuilt, binary: sha256File(staged) }))
  console.log(`[engine] staged the prebuilt engine ${prebuilt}`)
} else {
  const named = process.env[build.source_env]
  const source = named ? resolve(named) : isAbsolute(build.source) ? build.source : resolve(root, build.source)
  if (!existsSync(join(source, 'Cargo.toml'))) {
    throw new Error(
      `no engine source at ${source}. Set ${build.source_env} to the Inmem repository (the engine, inmem), ` +
        `or ${build.prebuilt_env} to a built engine.`,
    )
  }
  const fingerprint = sourceFingerprint(source)
  let stamp = null
  try {
    stamp = JSON.parse(readFileSync(stampPath, 'utf8'))
  } catch {
    stamp = null
  }
  const upToDate = existsSync(staged) && stamp?.sources === fingerprint && stamp?.binary === sha256File(staged)
  if (upToDate && !process.env[build.force_env]) {
    console.log(`[engine] the staged engine matches the sources (set ${build.force_env}=1 to rebuild)`)
  } else {
    console.log(`[engine] building ${source} (${triple}, features: ${features})`)
    const cargoArgs = ['build', '--release', '--features', features, '--manifest-path', join(source, 'Cargo.toml')]
    if (triple !== host) cargoArgs.push('--target', triple)
    execFileSync('cargo', cargoArgs, { stdio: 'inherit' })
    const targetDir = process.env.CARGO_TARGET_DIR ? resolve(process.env.CARGO_TARGET_DIR) : join(source, 'target')
    const built = join(targetDir, ...(triple !== host ? [triple] : []), 'release', `${settings.binary}${exe}`)
    requireMarkers(built)
    copyFileSync(built, staged)
    writeFileSync(stampPath, JSON.stringify({ sources: fingerprint, binary: sha256File(staged) }))
  }
}

// The copy reused from an earlier run is checked too.
requireMarkers(staged)

// The installer hooks' values, from the same settings. NSIS strings take $
// doubled; none of these may hold a quote.
const nsis = (v) => {
  const s = String(v)
  if (s.includes('"')) throw new Error(`an installer value can't hold a quote: ${s}`)
  return s.replace(/\$/g, '$$$$')
}
// A command's arguments as one command line, {stop_wait_secs} filled in as the
// app fills it (config.rs). An argument with a space would need quoting the
// define can't carry, so it is refused rather than split.
const commandLine = (name) =>
  settings.commands[name]
    .map((arg) => {
      const filled = String(arg).replaceAll('{stop_wait_secs}', String(settings.timeouts.stop_wait_secs))
      if (/\s/.test(filled) || !filled) throw new Error(`commands.${name} holds an argument the installer can't pass: "${filled}"`)
      return nsis(filled)
    })
    .join(' ')
writeFileSync(
  join(root, 'src-tauri', 'windows', 'engine.nsh'),
  [
    '; Written by scripts/stage-engine.mjs from src-tauri/memory-engine.json. Do not edit.',
    `!define WATCHMAN_ENGINE_FILE "${nsis(settings.binary)}.exe"`,
    `!define WATCHMAN_ENGINE_TASK "${nsis(settings.supervisor.windows_task)}"`,
    // The engine's file and task before it was `inmem`, for machines installed under the old name:
    // the installer hooks stop and replace that engine, keep the old file name beside the new one for
    // a release and re-enable the old task until the app swaps it for the new one. Goes in the
    // release after this one.
    ...(settings.old_names?.binary && settings.old_names?.windows_task
      ? [
          `!define WATCHMAN_OLD_ENGINE_FILE "${nsis(settings.old_names.binary)}.exe"`,
          `!define WATCHMAN_OLD_ENGINE_TASK "${nsis(settings.old_names.windows_task)}"`,
        ]
      : []),
    `!define WATCHMAN_ENGINE_STOP "${commandLine('stop')}"`,
    `!define WATCHMAN_ENGINE_UNSETUP "${commandLine('unsetup')}"`,
    // Run by NSIS_HOOK_POSTINSTALL on every install and update, so the agents
    // are wired at once rather than when Watchman is next opened.
    `!define WATCHMAN_ENGINE_SETUP "${commandLine('setup')}"`,
    '',
  ].join('\r\n'),
)

const mb = (statSync(staged).size / (1024 * 1024)).toFixed(1)
console.log(`[engine] staged ${staged} (${mb} MB; ${build.markers.map((m) => m.name).join(', ')} present)`)
