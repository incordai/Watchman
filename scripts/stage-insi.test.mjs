// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// The decisions scripts/stage-insi.mjs makes, without cargo or a real build (node --test).
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { insiSource, isCurrent, missingFromBundle, requireInsi, stagedPath } from './stage-insi-lib.mjs'

const SETTINGS = {
  binary: 'insi',
  source: '../insi',
  source_env: 'INSI_SRC',
  out_dir: 'src-tauri/binaries',
  marker: { name: 'Insi heartbeat', text: 'heartbeat requires configured test_cmd' },
}

test('the staged file is named the way Tauri looks for an externalBin', () => {
  assert.equal(stagedPath('/w', SETTINGS, 'aarch64-apple-darwin', 'darwin'), join('/w', 'src-tauri/binaries', 'insi-aarch64-apple-darwin'))
  assert.equal(stagedPath('/w', SETTINGS, 'x86_64-pc-windows-msvc', 'win32'), join('/w', 'src-tauri/binaries', 'insi-x86_64-pc-windows-msvc.exe'))
})

test('the source is the env folder when set, else the settings folder beside the checkout', () => {
  assert.equal(insiSource('/w/watchman', SETTINGS, { INSI_SRC: '/src/insi' }), resolve('/src/insi'))
  assert.equal(insiSource('/w/watchman', SETTINGS, {}), resolve('/w/watchman', '../insi'))
  assert.equal(insiSource('/w/watchman', { ...SETTINGS, source: '/abs/insi' }, {}), '/abs/insi')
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
  writeFileSync(good, `\0junk heartbeat requires configured test_cmd junk`)
  writeFileSync(bad, 'some other program')
  assert.doesNotThrow(() => requireInsi(good, SETTINGS))
  assert.throws(() => requireInsi(bad, SETTINGS), /Insi heartbeat/)
})
