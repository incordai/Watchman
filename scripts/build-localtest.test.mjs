// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Run by `npm run test:scripts`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nextLocaltestVersion, parseArgs } from './build-localtest.mjs'

test('the next localtest version is one past the highest installer of this version', () => {
  const files = [
    'Watchman_1.0.5-localtest57_x64-setup.exe',
    'Watchman_1.0.5-localtest9_x64-setup.exe',
    'Watchman_1.0.4-localtest80_x64-setup.exe',
    'Watchman_1.0.5_x64-setup.exe',
  ]
  assert.equal(nextLocaltestVersion('1.0.5', files), '1.0.5-localtest58')
  assert.equal(nextLocaltestVersion('1.0.6', files), '1.0.6-localtest1', 'another version starts at 1')
  assert.equal(nextLocaltestVersion('1.0.5', []), '1.0.5-localtest1')
})

test('arguments: a version and any number of expected strings, nothing else', () => {
  assert.deepEqual(parseArgs(['--expect', 'a', '--version', '2.0.0-x', '--expect', 'b']), { version: '2.0.0-x', expect: ['a', 'b'] })
  assert.deepEqual(parseArgs([]), { version: null, expect: [] })
  assert.throws(() => parseArgs(['--expect']), /needs a value/)
  assert.throws(() => parseArgs(['--engine', 'x']), /unknown argument/)
})
