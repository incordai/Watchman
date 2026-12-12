// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { MAILPIT_ASSETS, MAILPIT_TAG, MAILPIT_VERSION_ARGS, mailpitAssetFor, mailpitReusable, mailpitUrl, stageMailpit } from './stage-mailpit-lib.mjs'

test('pins a release and a full SHA-256 for every platform asset', () => {
  assert.equal(MAILPIT_TAG, 'v1.33.1')
  assert.equal(Object.keys(MAILPIT_ASSETS).length, 6)
  for (const [asset, sha] of Object.entries(MAILPIT_ASSETS)) {
    assert.match(sha, /^[0-9a-f]{64}$/, asset)
    assert.match(asset, /^mailpit-(darwin|linux|windows)-(amd64|arm64)\.(tar\.gz|zip)$/)
  }
})

test('maps a Rust target triple to its asset, and refuses one with no pinned build', () => {
  assert.equal(mailpitAssetFor('x86_64-pc-windows-msvc'), 'mailpit-windows-amd64.zip')
  assert.equal(mailpitAssetFor('aarch64-pc-windows-msvc'), 'mailpit-windows-arm64.zip')
  assert.equal(mailpitAssetFor('aarch64-apple-darwin'), 'mailpit-darwin-arm64.tar.gz')
  assert.equal(mailpitAssetFor('x86_64-apple-darwin'), 'mailpit-darwin-amd64.tar.gz')
  assert.equal(mailpitAssetFor('x86_64-unknown-linux-gnu'), 'mailpit-linux-amd64.tar.gz')
  assert.throws(() => mailpitAssetFor('i686-pc-windows-msvc'), /no Mailpit build is pinned/)
  assert.throws(() => mailpitAssetFor('riscv64-unknown-linux-gnu'), /no Mailpit build is pinned/)
})

test('builds the pinned release address from the settings, https only (or this machine)', () => {
  assert.equal(mailpitUrl('https://files.example/releases/download/', 'a.zip'), `https://files.example/releases/download/${MAILPIT_TAG}/a.zip`)
  assert.equal(mailpitUrl('http://127.0.0.1:9/dl', 'a.zip'), `http://127.0.0.1:9/dl/${MAILPIT_TAG}/a.zip`)
  assert.throws(() => mailpitUrl('http://files.example/dl', 'a.zip'), /must be https/)
})

test('refuses an archive that does not match its recorded SHA-256 and writes nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stage-mailpit-test-'))
  const outFile = join(dir, 'out', 'mailpit.exe')
  const fetchImpl = async () => ({ ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode('not the release').buffer })
  await assert.rejects(
    stageMailpit({ releaseUrl: 'https://files.example/dl', triple: 'x86_64-pc-windows-msvc', outFile, workDir: join(dir, 'work'), fetchImpl }),
    /does not match its recorded SHA-256/,
  )
  assert.equal(existsSync(outFile), false)
  assert.equal(existsSync(join(dir, 'work')), false, 'nothing is unpacked before the check')
})

test('refuses a download that answers an error without retrying 404', async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls++
    return { ok: false, status: 404 }
  }
  await assert.rejects(
    stageMailpit({ releaseUrl: 'https://files.example/dl', triple: 'x86_64-pc-windows-msvc', outFile: 'x', workDir: 'y', fetchImpl, retryDelayMs: 0 }),
    /answered 404/,
  )
  assert.equal(calls, 1)
})

test('reuses a staged Mailpit only when its record names the pinned tag', () => {
  assert.equal(mailpitReusable(`${MAILPIT_TAG} abc\n`), true)
  assert.equal(mailpitReusable('v1.34.0 abc'), false)
  assert.equal(mailpitReusable(''), false)
})

test('passes --no-release-check when probing staged mailpit version offline', () => {
  assert.deepEqual(MAILPIT_VERSION_ARGS, ['version', '--no-release-check'])
})

test('is listed in the settings and the Windows and macOS bundles, and the build scripts stage it', () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const read = (file) => readFileSync(join(root, file), 'utf8')
  const settings = JSON.parse(read('src-tauri/memory-engine.json')).watchman.mailpit
  assert.match(settings.release_url, /^https:\/\//)
  assert.doesNotMatch(settings.release_url, /\/$/)
  for (const conf of ['tauri.engine.windows.conf.json', 'tauri.engine.macos.conf.json']) {
    assert.ok(JSON.parse(read(`src-tauri/${conf}`)).bundle.externalBin.includes('binaries/mailpit'), conf)
  }
  const scripts = JSON.parse(read('package.json')).scripts
  assert.equal(scripts['stage:mailpit'], 'node scripts/stage-mailpit.mjs')
  for (const build of ['build:windows', 'build:macos']) assert.match(scripts[build], /npm run stage:mailpit/, build)
  assert.match(scripts['test:scripts'], /scripts\/stage-mailpit\.test\.mjs/)
})
