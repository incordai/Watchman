// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Run by `npm run test:scripts`. What scripts/stage-web-reader.mjs picks and
// checks when no local Inbrowse build is named: the release the settings pin,
// the file for the build target's OS and architecture, and the SHA-256 check,
// against a release served on this machine.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { assetFor, expectedSha256, fetchBytes, pickRelease, releaseRecord, reusable, stageFromRelease, targetOf } from './stage-web-reader-lib.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const settings = JSON.parse(readFileSync(join(root, 'src-tauri', 'memory-engine.json'), 'utf8')).tools.inbrowse

test('each of the five target triples gets its own release file, from the settings', () => {
  const wanted = {
    'x86_64-pc-windows-msvc': 'inbrowse-x86_64-windows-stealth.zip',
    'x86_64-apple-darwin': 'inbrowse-x86_64-macos-stealth.tar.gz',
    'aarch64-apple-darwin': 'inbrowse-aarch64-macos-stealth.tar.gz',
    'x86_64-unknown-linux-gnu': 'inbrowse-x86_64-linux-stealth.tar.gz',
    'aarch64-unknown-linux-gnu': 'inbrowse-aarch64-linux-stealth.tar.gz',
  }
  for (const [triple, asset] of Object.entries(wanted)) assert.equal(assetFor(settings, triple), asset, triple)
  // The same OS and architecture by another libc or ABI is the same file.
  assert.equal(assetFor(settings, 'x86_64-unknown-linux-musl'), 'inbrowse-x86_64-linux-stealth.tar.gz')
  assert.equal(assetFor(settings, 'x86_64-pc-windows-gnu'), 'inbrowse-x86_64-windows-stealth.zip')
  // The file names come from the rules: another rule gives another name.
  const renamed = { assets: [{ os: 'linux', arch: ['x86_64'], name: 'tool-{os}-{arch}.tgz' }] }
  assert.equal(assetFor(renamed, 'x86_64-unknown-linux-gnu'), 'tool-linux-x86_64.tgz')
})

test('a target no build is published for is refused, not given another platform\'s file', () => {
  assert.throws(() => assetFor(settings, 'aarch64-pc-windows-msvc'), /no build for windows aarch64/)
  assert.throws(() => assetFor(settings, 'i686-unknown-linux-gnu'), /no build for linux i686/)
  assert.throws(() => assetFor(settings, 'x86_64-unknown-freebsd'), /cannot read an operating system/)
  assert.throws(() => targetOf(''), /cannot read/)
})

test('the program suffix is the target\'s, not the machine this runs on', () => {
  assert.equal(targetOf('x86_64-pc-windows-msvc').exe, '.exe')
  assert.equal(targetOf('aarch64-apple-darwin').exe, '')
  assert.deepEqual(targetOf('aarch64-unknown-linux-gnu'), { os: 'linux', arch: 'aarch64', exe: '' })
})

test('the bundled release is pinned in the settings and is the plugin that ships', () => {
  assert.match(settings.bundled_tag, /^v\d+\.\d+\.\d+$/)
  const plugin = JSON.parse(
    readFileSync(join(root, 'src-tauri', 'resources', 'inbrowse-marketplace', 'plugin', 'inbrowse', '.claude-plugin', 'plugin.json'), 'utf8'),
  )
  assert.equal(`v${plugin.version}`, settings.bundled_tag)
  assert.ok(settings.releases_url.startsWith('https://'))
})

test('the SHA-256 is the one the release publishes; two that disagree, or none, refuse', () => {
  const [a, b] = ['a'.repeat(64), 'b'.repeat(64)]
  const asset = 'inbrowse-x86_64-linux.tar.gz'
  const sums = `${b}  inbrowse-aarch64-linux.tar.gz\n${a.toUpperCase()}  *${asset}\n`
  assert.equal(expectedSha256({ assets: [{ name: asset }] }, asset, sums), a)
  assert.equal(expectedSha256({ assets: [{ name: asset, digest: `sha256:${a}` }] }, asset, undefined), a)
  assert.equal(expectedSha256({ assets: [{ name: asset, digest: `sha256:${a}` }] }, asset, sums), a, 'both, agreeing')
  assert.throws(() => expectedSha256({ assets: [{ name: asset, digest: `sha256:${b}` }] }, asset, sums), /disagree/)
  assert.throws(() => expectedSha256({ assets: [{ name: asset }] }, asset, undefined), /no SHA-256/)
  assert.throws(() => expectedSha256({ assets: [{ name: asset }] }, asset, `${a}  ${asset}.old\n`), /no SHA-256/)
})

test('only the pinned, published release is taken', () => {
  const releases = [
    { tag_name: 'v0.5.0', draft: true },
    { tag_name: 'v0.4.0', draft: false },
    { tag_name: 'v0.3.0', draft: false },
  ]
  assert.equal(pickRelease(releases, 'v0.4.0').tag_name, 'v0.4.0')
  assert.throws(() => pickRelease(releases, 'v0.5.0'), /not in the release list/)
  assert.throws(() => pickRelease([], 'v0.4.0'), /not in the release list/)
})

test('a staged reader is reused only if it is a local build or the pinned release', () => {
  assert.equal(reusable('local\n', 'v0.4.0'), true)
  assert.equal(reusable(releaseRecord({ tag: 'v0.4.0', sha256: 'x' }), 'v0.4.0'), true)
  assert.equal(reusable(releaseRecord({ tag: 'v0.3.0', sha256: 'x' }), 'v0.4.0'), false, 'an older release is fetched again')
  assert.equal(reusable('', 'v0.4.0'), false, 'a file nothing says where it came from is fetched again')
})

/** A tar.gz holding `files` (name to Buffer), written by hand so the test needs no archiver. */
function tarGz(files) {
  const blocks = []
  for (const [name, body] of Object.entries(files)) {
    const header = Buffer.alloc(512)
    header.write(name, 0, 'utf8')
    header.write('0000755\0', 100)
    header.write('0000000\0', 108)
    header.write('0000000\0', 116)
    header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124)
    header.write('00000000000\0', 136)
    header.write('        ', 148)
    header.write('0', 156)
    header.write('ustar\0', 257)
    header.write('00', 263)
    const sum = header.reduce((total, byte) => total + byte, 0)
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148)
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512))
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
}

/** Serves `routes` (path to Buffer or JSON-able value) on this machine; the address it is at. */
async function serve(routes) {
  const server = createServer((request, response) => {
    const body = routes[request.url]
    if (body === undefined) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200).end(Buffer.isBuffer(body) ? body : JSON.stringify(body))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

/** A release list with Inbrowse `tag` and these assets (name to Buffer), served here. */
async function releaseOn(tag, assets) {
  const routes = {}
  const listed = []
  const server = await serve(routes)
  for (const [name, bytes] of Object.entries(assets)) {
    routes[`/a/${name}`] = bytes
    listed.push({ name, browser_download_url: `${server.base}/a/${name}` })
  }
  routes['/releases'] = [{ tag_name: tag, draft: false, assets: listed }]
  return { ...server, source: { ...settings, releases_url: `${server.base}/releases`, bundled_tag: tag } }
}

test('the pinned release is downloaded for the target, checked and staged', async () => {
  const asset = 'inbrowse-x86_64-linux-stealth.tar.gz'
  const program = Buffer.from('#!/bin/sh\necho inbrowse\n')
  const archive = tarGz({ inbrowse: program, 'inbrowse-worker': Buffer.from('worker') })
  const release = await releaseOn('v0.4.2', {
    [asset]: archive,
    // Another platform's file is in the release too and is never touched.
    'inbrowse-aarch64-macos-stealth.tar.gz': Buffer.from('not this one'),
    SHA256SUMS: Buffer.from(`${sha256(archive)}  ${asset}\n${sha256('x')}  inbrowse-aarch64-macos-stealth.tar.gz\n`),
  })
  const dir = mkdtempSync(join(tmpdir(), 'stage-web-reader-test-'))
  try {
    const outFile = join(dir, 'binaries', 'web-reader-x86_64-unknown-linux-gnu')
    const staged = await stageFromRelease({ source: release.source, triple: 'x86_64-unknown-linux-gnu', outFile, workDir: join(dir, 'work') })
    assert.deepEqual(staged, { tag: 'v0.4.2', asset, sha256: sha256(archive) })
    assert.deepEqual(readFileSync(outFile), program)
  } finally {
    release.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an archive that does not match its published SHA-256 is never unpacked or staged', async () => {
  const asset = 'inbrowse-x86_64-linux-stealth.tar.gz'
  const archive = tarGz({ inbrowse: Buffer.from('program') })
  const release = await releaseOn('v0.4.2', { [asset]: archive, SHA256SUMS: Buffer.from(`${sha256('another archive')}  ${asset}\n`) })
  const dir = mkdtempSync(join(tmpdir(), 'stage-web-reader-test-'))
  try {
    const outFile = join(dir, 'web-reader')
    await assert.rejects(
      stageFromRelease({ source: release.source, triple: 'x86_64-unknown-linux-gnu', outFile, workDir: join(dir, 'work') }),
      /does not match its published SHA-256/,
    )
    assert.equal(existsSync(outFile), false)
    assert.equal(existsSync(join(dir, 'work')), false, 'nothing was unpacked')
  } finally {
    release.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a release that is not there, or that has no file for the target, fails the staging loudly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stage-web-reader-test-'))
  const release = await releaseOn('v0.4.2', { 'inbrowse-x86_64-linux-stealth.tar.gz': Buffer.from('x') })
  try {
    const stage = (source, triple) => stageFromRelease({ source, triple, outFile: join(dir, 'web-reader'), workDir: join(dir, 'work'), retryDelayMs: 0 })
    await assert.rejects(stage({ ...release.source, bundled_tag: 'v9.9.9' }, 'x86_64-unknown-linux-gnu'), /v9\.9\.9 is not in the release list/)
    await assert.rejects(stage(release.source, 'aarch64-unknown-linux-gnu'), /has no inbrowse-aarch64-linux-stealth\.tar\.gz/)
    await assert.rejects(stage({ ...release.source, bundled_tag: '' }, 'x86_64-unknown-linux-gnu'), /pin no release/)
    await assert.rejects(stage({ ...release.source, releases_url: 'http://127.0.0.1:1/releases' }, 'x86_64-unknown-linux-gnu'))
    assert.equal(existsSync(join(dir, 'web-reader')), false)
  } finally {
    release.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('fetchBytes retries mid-stream terminated resets and 5xx responses, but never 404 or oversized files', async () => {
  let streamCalls = 0
  const got = await fetchBytes(
    async () => {
      streamCalls++
      if (streamCalls === 1) return { ok: true, status: 200, arrayBuffer: async () => { throw new TypeError('terminated') } }
      if (streamCalls === 2) return { ok: false, status: 502 }
      return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array(Buffer.from('ok')).buffer }
    },
    'https://files.example/inbrowse.tar.gz',
    { cap: 1024, timeoutMs: 1000, headers: {}, retryDelayMs: 0 },
  )
  assert.equal(got.toString('utf8'), 'ok')
  assert.equal(streamCalls, 3)

  let notFoundCalls = 0
  await assert.rejects(
    fetchBytes(
      async () => {
        notFoundCalls++
        return { ok: false, status: 404 }
      },
      'https://files.example/missing.tar.gz',
      { cap: 1024, timeoutMs: 1000, headers: {}, retryDelayMs: 0 },
    ),
    /answered 404/,
  )
  assert.equal(notFoundCalls, 1)
})
