// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// The decisions scripts/stage-built-tool.mjs makes, without cargo or a real build (node --test).
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { isCurrent, missingFromBundle, requireTool, resolveTargetTriple, stagedPath, toolSource } from './stage-built-tool-lib.mjs'

const SETTINGS = {
  binary: 'insi',
  source: '../insi',
  source_env: 'INSI_SRC',
  out_dir: 'src-tauri/binaries',
  marker: { name: 'Insi heartbeat', text: 'heartbeat not due until ' },
}

test('the staged file is named the way Tauri looks for an externalBin', () => {
  assert.equal(stagedPath('/w', SETTINGS, 'aarch64-apple-darwin', 'darwin'), join('/w', 'src-tauri/binaries', 'insi-aarch64-apple-darwin'))
  assert.equal(stagedPath('/w', SETTINGS, 'x86_64-pc-windows-msvc', 'win32'), join('/w', 'src-tauri/binaries', 'insi-x86_64-pc-windows-msvc.exe'))
})

test('the source is the env folder when set, else the settings folder beside the checkout', () => {
  assert.equal(toolSource('/w/watchman', SETTINGS, { INSI_SRC: '/src/insi' }), resolve('/src/insi'))
  assert.equal(toolSource('/w/watchman', SETTINGS, {}), resolve('/w/watchman', '../insi'))
  assert.equal(toolSource('/w/watchman', { ...SETTINGS, source: '/abs/insi' }, {}), '/abs/insi')
})

test('a staged copy is reused only when both the sources and the file are unchanged', () => {
  const stamp = { sources: 'S1', binary: 'B1' }
  assert.equal(isCurrent({ exists: true, stamp, fingerprint: 'S1', binaryHash: 'B1' }), true)
  assert.equal(isCurrent({ exists: true, stamp, fingerprint: 'S2', binaryHash: 'B1' }), false, 'a source changed')
  assert.equal(isCurrent({ exists: true, stamp, fingerprint: 'S1', binaryHash: 'B2' }), false, 'the staged file was replaced')
  assert.equal(isCurrent({ exists: false, stamp, fingerprint: 'S1', binaryHash: 'B1' }), false, 'nothing staged')
  assert.equal(isCurrent({ exists: true, stamp: null, fingerprint: 'S1', binaryHash: 'B1' }), false, 'no stamp')
})

test('every bundle config must ship insi, or the app looks for a file it never got', () => {
  const confs = {
    'tauri.engine.conf.json': ['binaries/inmem', 'binaries/insi'],
    'tauri.engine.macos.conf.json': ['binaries/inmem', 'binaries/web-reader'],
  }
  assert.deepEqual(missingFromBundle(confs, SETTINGS), ['tauri.engine.macos.conf.json'])
  assert.deepEqual(missingFromBundle({ a: ['binaries/insi'] }, SETTINGS), [])
})

test('a file that is not Insi is refused before it is staged', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stage-insi-'))
  const good = join(dir, 'good')
  const bad = join(dir, 'bad')
  writeFileSync(good, `\0junk heartbeat not due until  junk`)
  writeFileSync(bad, 'some other program')
  assert.doesNotThrow(() => requireTool(good, SETTINGS))
  assert.throws(() => requireTool(bad, SETTINGS), /Insi heartbeat/)
})

// The owner, 2026-11-26: every user gets the sandbox with Watchman. Fails if insbx is not set up to be built and
// bundled like Insi, in every bundle config.
test('insbx is a tool built from source and shipped in every bundle config', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const insbx = JSON.parse(readFileSync(join(root, 'src-tauri', 'memory-engine.json'), 'utf8')).tools.insbx
  assert.equal(insbx.binary, 'insbx')
  assert.equal(insbx.package, 'incord-sandbox')
  assert.equal(insbx.marker.text, 'insbx - run any command under one sandbox policy')
  const confs = Object.fromEntries(
    ['tauri.engine.conf.json', 'tauri.engine.macos.conf.json', 'tauri.engine.windows.conf.json'].map((name) => [
      name,
      JSON.parse(readFileSync(join(root, 'src-tauri', name), 'utf8')).bundle.externalBin,
    ]),
  )
  assert.deepEqual(missingFromBundle(confs, insbx), [])
})

// The owner, 2026-11-26: Incode, Watchman's own coder, is installed with Watchman. Fails if it is not set up to be
// built from its source and bundled in every bundle config, and staged by every build.
test('incode is a tool built from source, shipped in every bundle config and staged by every build', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const incode = JSON.parse(readFileSync(join(root, 'src-tauri', 'memory-engine.json'), 'utf8')).tools.incode
  assert.equal(incode.binary, 'incode')
  assert.equal(incode.package, 'incord-code')
  assert.equal(incode.source, '../incord-code')
  assert.equal(incode.marker.text, 'autonomous coding harness')
  const confs = Object.fromEntries(
    ['tauri.engine.conf.json', 'tauri.engine.macos.conf.json', 'tauri.engine.windows.conf.json'].map((name) => [
      name,
      JSON.parse(readFileSync(join(root, 'src-tauri', name), 'utf8')).bundle.externalBin,
    ]),
  )
  assert.deepEqual(missingFromBundle(confs, incode), [])
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts
  for (const build of ['build:linux', 'build:fedora', 'build:windows', 'build:macos']) {
    assert.match(scripts[build], /npm run stage:incode/, build)
  }
  assert.match(readFileSync(join(root, 'scripts', 'build-localtest.mjs'), 'utf8'), /'stage-built-tool\.mjs'\), 'incode'\]/)
})

test('inagent is a tool built from source, shipped in every bundle config and staged by every build', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const inagent = JSON.parse(readFileSync(join(root, 'src-tauri', 'memory-engine.json'), 'utf8')).tools.inagent
  assert.equal(inagent.binary, 'inagent')
  assert.equal(inagent.package, 'inagent-template-personal')
  assert.equal(inagent.source, '../inagent')
  assert.equal(inagent.marker.text, 'inagent-personal')
  const confs = Object.fromEntries(
    ['tauri.engine.conf.json', 'tauri.engine.macos.conf.json', 'tauri.engine.windows.conf.json'].map((name) => [
      name,
      JSON.parse(readFileSync(join(root, 'src-tauri', name), 'utf8')).bundle.externalBin,
    ]),
  )
  assert.deepEqual(missingFromBundle(confs, inagent), [])
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts
  for (const build of ['build:linux', 'build:fedora', 'build:windows', 'build:macos']) {
    assert.match(scripts[build], /npm run stage:inagent/, build)
  }
  assert.match(readFileSync(join(root, 'scripts', 'build-localtest.mjs'), 'utf8'), /'stage-built-tool\.mjs'\), 'inagent'\]/)
})

test('inveda is a tool built from source, shipped in every bundle config and staged by every build', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const inveda = JSON.parse(readFileSync(join(root, 'src-tauri', 'memory-engine.json'), 'utf8')).tools.inveda
  assert.equal(inveda.binary, 'inveda')
  assert.equal(inveda.package, 'inveda')
  assert.equal(inveda.source, '../inveda')
  const confs = Object.fromEntries(
    ['tauri.engine.conf.json', 'tauri.engine.macos.conf.json', 'tauri.engine.windows.conf.json'].map((name) => [
      name,
      JSON.parse(readFileSync(join(root, 'src-tauri', name), 'utf8')).bundle.externalBin,
    ]),
  )
  assert.deepEqual(missingFromBundle(confs, inveda), [])
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts
  for (const build of ['build:linux', 'build:fedora', 'build:windows', 'build:macos']) {
    assert.match(scripts[build], /npm run stage:inveda/, build)
  }
  assert.match(readFileSync(join(root, 'scripts', 'build-localtest.mjs'), 'utf8'), /'stage-built-tool\.mjs'\), 'inveda'\]/)
})

test('incu is a tool built from source, shipped in every bundle config and staged by every build', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const incu = JSON.parse(readFileSync(join(root, 'src-tauri', 'memory-engine.json'), 'utf8')).tools.incu
  assert.equal(incu.binary, 'incu')
  assert.equal(incu.package, 'incord-desktop')
  assert.equal(incu.source, '../incord-code')
  const confs = Object.fromEntries(
    ['tauri.engine.conf.json', 'tauri.engine.macos.conf.json', 'tauri.engine.windows.conf.json'].map((name) => [
      name,
      JSON.parse(readFileSync(join(root, 'src-tauri', name), 'utf8')).bundle.externalBin,
    ]),
  )
  assert.deepEqual(missingFromBundle(confs, incu), [])
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts
  for (const build of ['build:linux', 'build:fedora', 'build:windows', 'build:macos']) {
    assert.match(scripts[build], /npm run stage:incu/, build)
  }
  assert.match(readFileSync(join(root, 'scripts', 'build-localtest.mjs'), 'utf8'), /'stage-built-tool\.mjs'\), 'incu'\]/)
})

test('resolveTargetTriple honors --target flag, Tauri/Cargo env vars, and falls back to host', () => {
  assert.equal(
    resolveTargetTriple(['node', 'script', '--target', 'x86_64-apple-darwin'], { TAURI_ENV_TARGET_TRIPLE: 'aarch64-apple-darwin' }, 'aarch64-apple-darwin'),
    'x86_64-apple-darwin',
  )
  assert.equal(
    resolveTargetTriple(['node', 'script'], { TAURI_ENV_TARGET_TRIPLE: 'x86_64-apple-darwin' }, 'aarch64-apple-darwin'),
    'x86_64-apple-darwin',
  )
  assert.equal(resolveTargetTriple(['node', 'script'], {}, 'aarch64-apple-darwin'), 'aarch64-apple-darwin')
})
