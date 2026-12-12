// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Offline integration tests for scripts/sync-watchman-vps.py against a local HTTP mock release server.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const script = join(root, 'scripts', 'sync-watchman-vps.py')
const pythonBin = process.platform === 'win32' ? 'python' : 'python3'

async function runSync(args) {
  const { stdout } = await execFileAsync(pythonBin, [script, ...args], { encoding: 'utf8' })
  return stdout
}

function withServer(handler) {
  return new Promise((resolve) => {
    const server = createServer(handler)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolve({ url: `http://127.0.0.1:${addr.port}`, close: () => new Promise((r) => server.close(r)) })
    })
  })
}

test('skips incomplete releases without overwriting destination', async () => {
  const dest = mkdtempSync(join(tmpdir(), 'wm-sync-inc-'))
  const srv = await withServer((req, res) => {
    if (req.url === '/latest') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          tag_name: 'v1.0.9',
          assets: [{ id: 1, name: 'Watchman_1.0.9_x64-setup.exe', browser_download_url: 'https://example.invalid/a.exe' }],
        }),
      )
      return
    }
    res.writeHead(404).end()
  })
  try {
    const out = await runSync(['--api-url', `${srv.url}/latest`, '--dest', dest])
    assert.match(out, /waiting: 1\.0\.9 missing/)
    assert.equal(existsSync(join(dest, '1.0.9')), false)
    assert.equal(existsSync(join(dest, 'desktop-version.json')), false)
  } finally {
    await srv.close()
    rmSync(dest, { recursive: true, force: true })
  }
})

test('downloads full release into <version>/ folder, verifies digests, and writes direct incord.ai manifests', async () => {
  const dest = mkdtempSync(join(tmpdir(), 'wm-sync-ok-'))
  const blobs = {
    'Watchman_1.0.9_x64-setup.exe': Buffer.from('win-exe-bytes'),
    'Watchman_1.0.9_x64-setup.exe.sig': Buffer.from('win-sig-109'),
    'Watchman_1.0.9_aarch64.dmg': Buffer.from('mac-arm-dmg-bytes'),
    'Watchman.app.tar.gz': Buffer.from('mac-arm-tar-bytes'),
    'Watchman.app.tar.gz.sig': Buffer.from('mac-arm-sig-109'),
    'Watchman_1.0.9_x64.dmg': Buffer.from('mac-x64-dmg-bytes'),
    'Watchman_x64.app.tar.gz': Buffer.from('mac-x64-tar-bytes'),
    'Watchman_x64.app.tar.gz.sig': Buffer.from('mac-x64-sig-109'),
    'Watchman_1.0.9_amd64.deb': Buffer.from('linux-deb-bytes'),
    'Watchman_1.0.9_amd64.AppImage': Buffer.from('linux-appimage-bytes'),
    'Watchman-1.0.9-1.x86_64.rpm': Buffer.from('linux-rpm-bytes'),
  }
  const sha = (buf) => `sha256:${createHash('sha256').update(buf).digest('hex')}`

  const srv = await withServer((req, res) => {
    if (req.url === '/latest') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          tag_name: 'v1.0.9',
          published_at: '2026-12-12T03:00:00Z',
          body: 'Watchman 1.0.9 release notes',
          assets: Object.entries(blobs).map(([name, buf], idx) => ({
            id: idx + 1,
            name,
            size: buf.length,
            digest: sha(buf),
            updated_at: '2026-12-12T03:00:00Z',
            browser_download_url: `${srv.url}/files/${name}`,
          })),
        }),
      )
      return
    }
    const fname = req.url?.replace('/files/', '')
    if (fname && blobs[fname]) {
      res.writeHead(200)
      res.end(blobs[fname])
      return
    }
    res.writeHead(404).end()
  })

  try {
    const base = 'https://incord.ai/dl/watchman'
    const first = await runSync(['--api-url', `${srv.url}/latest`, '--dest', dest, '--base-url', base])
    assert.match(first, /synced: 1\.0\.9/)

    const verDir = join(dest, '1.0.9')
    for (const file of [
      'Watchman_1.0.9_x64-setup.exe',
      'Watchman_1.0.9_x64-setup.exe.sig',
      'Watchman_1.0.9_aarch64.dmg',
      'Watchman_1.0.9_aarch64.app.tar.gz',
      'Watchman_1.0.9_x64.dmg',
      'Watchman_1.0.9_x64.app.tar.gz',
      'Watchman_1.0.9_amd64.deb',
      'Watchman_1.0.9_amd64.AppImage',
      'Watchman-1.0.9-1.x86_64.rpm',
      'SHA256SUMS.txt',
      'desktop-version.json',
    ]) {
      assert.ok(existsSync(join(verDir, file)), `missing ${file}`)
    }

    const desktopManifest = JSON.parse(readFileSync(join(dest, 'desktop-version.json'), 'utf8'))
    assert.equal(desktopManifest.version, '1.0.9')
    assert.equal(desktopManifest.url, 'https://incord.ai/dl/watchman/1.0.9/Watchman_1.0.9_x64-setup.exe')
    for (const url of Object.values(desktopManifest.installers)) {
      assert.ok(url.startsWith('https://incord.ai/dl/watchman/1.0.9/'))
    }

    const updaterManifest = JSON.parse(readFileSync(join(dest, 'latest.json'), 'utf8'))
    assert.equal(updaterManifest.version, '1.0.9')
    assert.equal(updaterManifest.platforms['windows-x86_64'].signature, 'win-sig-109')
    assert.equal(updaterManifest.platforms['windows-x86_64'].url, 'https://incord.ai/dl/watchman/1.0.9/Watchman_1.0.9_x64-setup.exe')
    assert.equal(updaterManifest.platforms['darwin-aarch64'].signature, 'mac-arm-sig-109')
    assert.equal(updaterManifest.platforms['darwin-aarch64'].url, 'https://incord.ai/dl/watchman/1.0.9/Watchman_1.0.9_aarch64.app.tar.gz')

    const second = await runSync(['--api-url', `${srv.url}/latest`, '--dest', dest, '--base-url', base])
    assert.match(second, /up-to-date: 1\.0\.9/)
  } finally {
    await srv.close()
    rmSync(dest, { recursive: true, force: true })
  }
})
