// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Build a local test installer of Watchman in ONE command, each step checked,
// so no flag, feature or staging step is left to memory:
//
//   1. the engine, built from THIS checkout's sources with the features
//      src-tauri/memory-engine.json names (scripts/stage-engine.mjs, which
//      refuses a binary with a feature compiled out). INCORD_ENGINE_BIN is
//      dropped for this run: a prebuilt named by hand is how an engine without
//      its GPU and Web Push features nearly shipped (2026-10-26);
//   2. the web reader (scripts/stage-web-reader.mjs, which self-checks it), then Insi, the sandbox insbx, Incode
//      (scripts/stage-built-tool.mjs, each built from source, refused unless it is that tool), the mail server
//      and the security tools (pinned releases, checked against their SHA-256);
//   3. the NSIS installer, versioned <package version>-localtest<N> with N one
//      past the highest already in the bundle folder (or --version);
//   4. the result: the installer exists and is new, every --expect string is in
//      the built web assets, and the staged engine's sha256 is printed so the
//      install can be checked against it.
//
// Every step runs `node` directly (no shell, no pipe), and the first one that
// exits non-zero stops the build with its own output on screen.
//
// Run by `npm run build:localtest -- [--version X] [--expect TEXT]...`.
// Signed releases are `npm run release:windows` (scripts/release-windows.mjs).

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BUNDLE_DIR = join(root, 'target', 'release', 'bundle', 'nsis')
/// The toolchain `npm run build:windows` builds with (package.json).
const TOOLCHAIN = 'stable-x86_64-pc-windows-msvc'
/// One heavy job at a time on this machine: the default parallelism of a build.
const DEFAULT_JOBS = '2'

/// The version after the highest `<base>-localtest<N>` installer in `files`.
export function nextLocaltestVersion(base, files) {
  const prefix = `Watchman_${base}-localtest`
  let highest = 0
  for (const name of files) {
    if (!name.startsWith(prefix)) continue
    const n = Number.parseInt(name.slice(prefix.length), 10)
    if (Number.isInteger(n) && n > highest) highest = n
  }
  return `${base}-localtest${highest + 1}`
}

/// `--version X` and every `--expect TEXT` from `argv`.
export function parseArgs(argv) {
  const out = { version: null, expect: [] }
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    const value = argv[i + 1]
    if (flag !== '--version' && flag !== '--expect') throw new Error(`unknown argument: ${flag}`)
    if (!value) throw new Error(`${flag} needs a value`)
    if (flag === '--version') out.version = value
    else out.expect.push(value)
    i++
  }
  return out
}

function step(label, args, env) {
  console.log(`\n[localtest] ${label}`)
  const result = spawnSync(process.execPath, args, { cwd: root, env, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${label} failed (exit ${result.status}); nothing was built past it`)
}

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')

function main() {
  if (process.platform !== 'win32') {
    throw new Error('build:localtest builds the Windows installer; on this system use the platform build script')
  }
  const args = parseArgs(process.argv.slice(2))
  const base = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
  const version = args.version ?? nextLocaltestVersion(base, existsSync(BUNDLE_DIR) ? readdirSync(BUNDLE_DIR) : [])
  const started = Date.now()

  const env = { ...process.env, RUSTUP_TOOLCHAIN: TOOLCHAIN, CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || DEFAULT_JOBS }
  if (env.INCORD_ENGINE_BIN) console.log(`[localtest] ignoring INCORD_ENGINE_BIN=${env.INCORD_ENGINE_BIN}: the engine is built from source`)
  delete env.INCORD_ENGINE_BIN

  step('engine: build from source with its features, and stage it', [join(root, 'scripts', 'stage-engine.mjs')], env)
  step('web reader: stage and self-check', [join(root, 'scripts', 'stage-web-reader.mjs')], env)
  step('insi: build from source and stage it', [join(root, 'scripts', 'stage-built-tool.mjs'), 'insi'], env)
  step('insbx: build the sandbox from source and stage it', [join(root, 'scripts', 'stage-built-tool.mjs'), 'insbx'], env)
  step('incode: build Watchman\'s coder from source and stage it', [join(root, 'scripts', 'stage-built-tool.mjs'), 'incode'], env)
  step('incu: build desktop computer-use server from source and stage it', [join(root, 'scripts', 'stage-built-tool.mjs'), 'incu'], env)
  step('inagent: build the Personal Assistant from source and stage it', [join(root, 'scripts', 'stage-built-tool.mjs'), 'inagent'], env)
  step('inveda: build live fetcher CLI from source and stage it', [join(root, 'scripts', 'stage-built-tool.mjs'), 'inveda'], env)
  step('mail server: stage the pinned release', [join(root, 'scripts', 'stage-mailpit.mjs')], env)
  step('security tools: stage the pinned releases', [join(root, 'scripts', 'stage-security-tools.mjs')], env)

  const versionConf = join(tmpdir(), `watchman-${version}.conf.json`)
  writeFileSync(versionConf, JSON.stringify({ version }))
  const tauri = join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js')
  step(
    `installer ${version}`,
    [tauri, 'build', '--bundles', 'nsis', '--config', join('src-tauri', 'tauri.engine.windows.conf.json'), '--config', versionConf],
    env,
  )

  const installer = join(BUNDLE_DIR, `Watchman_${version}_x64-setup.exe`)
  if (!existsSync(installer) || statSync(installer).mtimeMs < started) {
    throw new Error(`the build reported success but wrote no new ${installer}`)
  }
  const assets = join(root, 'dist', 'assets')
  const bundled = readdirSync(assets)
    .filter((f) => f.endsWith('.js'))
    .map((f) => readFileSync(join(assets, f), 'utf8'))
  for (const text of args.expect) {
    if (!bundled.some((js) => js.includes(text))) throw new Error(`--expect "${text}" is not in the built web assets (${assets})`)
  }
  const staged = readdirSync(join(root, 'src-tauri', 'binaries')).find((f) => f.startsWith('inmem-') && f.endsWith('.exe'))
  if (!staged) throw new Error('no staged engine in src-tauri/binaries')

  console.log('\n[localtest] done')
  console.log(`  installer: ${installer}`)
  console.log(`  version:   ${version}`)
  console.log(`  engine:    sha256 ${sha256(join(root, 'src-tauri', 'binaries', staged))}  (the installed engine must match)`)
  if (args.expect.length) console.log(`  web assets carry: ${args.expect.join(', ')}`)
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main()
  } catch (error) {
    console.error(`\n[localtest] ${error instanceof Error ? error.message : error}`)
    process.exit(1)
  }
}
