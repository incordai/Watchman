// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Offline integration tests for scripts/sync-watchman-vps.py and scripts/watchman-release-webhook.py.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash, createHmac } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const script = join(root, 'scripts', 'sync-watchman-vps.py')
const webhookScript = join(root, 'scripts', 'watchman-release-webhook.py')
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

test('waits when partial updater assets are attached while .app.tar.gz is still uploading', async () => {
  const dest = mkdtempSync(join(tmpdir(), 'wm-sync-partial-upd-'))
  const partialAssets = [
    'Watchman_1.0.9_x64-setup.exe',
    'Watchman_1.0.9_x64-setup.exe.sig',
    'Watchman_1.0.9_aarch64.dmg',
    'Watchman_1.0.9_x64.dmg',
    'Watchman_1.0.9_amd64.deb',
    'Watchman_1.0.9_amd64.AppImage',
    'Watchman-1.0.9-1.x86_64.rpm',
  ]
  const srv = await withServer((req, res) => {
    if (req.url === '/latest') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          tag_name: 'v1.0.9',
          assets: partialAssets.map((name, idx) => ({
            id: idx + 1,
            name,
            size: 10,
            updated_at: '2026-12-12T03:00:00Z',
            browser_download_url: `${srv.url}/files/${name}`,
          })),
        }),
      )
      return
    }
    res.writeHead(404).end()
  })
  try {
    const out = await runSync(['--api-url', `${srv.url}/latest`, '--dest', dest])
    assert.match(out, /waiting: 1\.0\.9 missing darwin-aarch64 updater asset/)
    assert.equal(existsSync(join(dest, '1.0.9')), false)
    assert.equal(existsSync(join(dest, 'latest.json')), false)
  } finally {
    await srv.close()
    rmSync(dest, { recursive: true, force: true })
  }
})

test('webhook rejects bad signatures, acknowledges ping, ignores drafts, and triggers on published release', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wm-hook-'))
  const secret = 'test-webhook-secret-123'
  const secretFile = join(dir, 'secret.txt')
  const markerFile = join(dir, 'triggered.txt')
  const triggerPy = join(dir, 'trigger.py')
  writeFileSync(secretFile, secret, 'utf8')
  writeFileSync(triggerPy, `from pathlib import Path\nPath(${JSON.stringify(markerFile)}).write_text("ok", encoding="utf-8")\n`, 'utf8')

  const child = spawn(
    pythonBin,
    [
      '-u',
      webhookScript,
      '--port',
      '0',
      '--secret-file',
      secretFile,
      '--trigger-cmd',
      pythonBin,
      triggerPy,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )

  try {
    // Wait for fixed port? Bind to ephemeral free port chosen in Node first would race minimally; read stdout line!
    // Wait: stdout prints "listening on http://127.0.0.1:<port>/_hook/watchman-release"
    const url = await new Promise((resolve, reject) => {
      let buf = ''
      const timer = setTimeout(() => reject(new Error(`webhook failed to start: ${buf}`)), 5000)
      child.stdout.on('data', (chunk) => {
        buf += chunk.toString()
        const m = buf.match(/listening on (http:\/\/\S+)/)
        if (m) {
          clearTimeout(timer)
          resolve(m[1])
        }
      })
      child.stderr.on('data', (chunk) => {
        buf += chunk.toString()
      })
    })

    const sign = (body) => 'sha256=' + createHmac('sha256', secret).update(body).digest('hex')

    const bad = await fetch(url, {
      method: 'POST',
      headers: { 'X-GitHub-Event': 'release', 'X-Hub-Signature-256': 'sha256=deadbeef' },
      body: '{}',
    })
    assert.equal(bad.status, 403)

    const pingBody = JSON.stringify({ zen: 'ok' })
    const ping = await fetch(url, {
      method: 'POST',
      headers: { 'X-GitHub-Event': 'ping', 'X-Hub-Signature-256': sign(pingBody) },
      body: pingBody,
    })
    assert.equal(ping.status, 200)
    assert.equal((await ping.json()).pong, true)

    const draftBody = JSON.stringify({ action: 'published', release: { draft: true, tag_name: 'v1.0.10' } })
    const draftRes = await fetch(url, {
      method: 'POST',
      headers: { 'X-GitHub-Event': 'release', 'X-Hub-Signature-256': sign(draftBody) },
      body: draftBody,
    })
    assert.equal(draftRes.status, 200)
    assert.equal((await draftRes.json()).ignored, true)
    assert.equal(existsSync(markerFile), false)

    const relBody = JSON.stringify({ action: 'published', release: { draft: false, prerelease: false, tag_name: 'v1.0.10' } })
    const relRes = await fetch(url, {
      method: 'POST',
      headers: { 'X-GitHub-Event': 'release', 'X-Hub-Signature-256': sign(relBody) },
      body: relBody,
    })
    assert.equal(relRes.status, 202)
    assert.equal((await relRes.json()).triggered, true)

    // Poll briefly for background trigger script to create markerFile
    for (let i = 0; i < 40 && !existsSync(markerFile); i++) {
      await new Promise((r) => setTimeout(r, 50))
    }
    assert.equal(existsSync(markerFile), true)
  } finally {
    child.kill()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('webhook coalesces concurrent release events so trailing asset uploads trigger one follow-up sync', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wm-hook-coal-'))
  const secret = 'test-webhook-secret-456'
  const secretFile = join(dir, 'secret.txt')
  const countFile = join(dir, 'runs.txt')
  const triggerPy = join(dir, 'trigger.py')
  writeFileSync(secretFile, secret, 'utf8')
  writeFileSync(
    triggerPy,
    `import time\nfrom pathlib import Path\np = Path(${JSON.stringify(countFile)})\nwith p.open('a', encoding='utf-8') as f:\n    f.write('start\\n')\ntime.sleep(0.25)\n`,
    'utf8',
  )

  const child = spawn(
    pythonBin,
    ['-u', webhookScript, '--port', '0', '--secret-file', secretFile, '--trigger-cmd', pythonBin, triggerPy],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )

  try {
    const url = await new Promise((resolve, reject) => {
      let buf = ''
      const timer = setTimeout(() => reject(new Error(`webhook failed to start: ${buf}`)), 5000)
      child.stdout.on('data', (chunk) => {
        buf += chunk.toString()
        const m = buf.match(/listening on (http:\/\/\S+)/)
        if (m) {
          clearTimeout(timer)
          resolve(m[1])
        }
      })
      child.stderr.on('data', (chunk) => {
        buf += chunk.toString()
      })
    })
    const sign = (body) => 'sha256=' + createHmac('sha256', secret).update(body).digest('hex')
    const relBody = JSON.stringify({ action: 'edited', release: { draft: false, prerelease: false, tag_name: 'v1.0.9' } })
    const headers = { 'X-GitHub-Event': 'release', 'X-Hub-Signature-256': sign(relBody) }

    // Fire 3 rapid webhooks while the first 0.25s sync is still active: should run 2 total (initial + 1 coalesced trailing pass).
    const responses = await Promise.all([
      fetch(url, { method: 'POST', headers, body: relBody }),
      fetch(url, { method: 'POST', headers, body: relBody }),
      fetch(url, { method: 'POST', headers, body: relBody }),
    ])
    for (const r of responses) assert.equal(r.status, 202)

    for (let i = 0; i < 60; i++) {
      const runs = existsSync(countFile) ? readFileSync(countFile, 'utf8').trim().split(/\r?\n/).filter(Boolean).length : 0
      if (runs >= 2) break
      await new Promise((r) => setTimeout(r, 50))
    }
    await new Promise((r) => setTimeout(r, 350))
    const finalRuns = readFileSync(countFile, 'utf8').trim().split(/\r?\n/).filter(Boolean).length
    assert.equal(finalRuns, 2)
  } finally {
    child.kill()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('includes optional Windows .msi in folder, SHA256SUMS.txt, and desktop-version.json when present', async () => {
  const dest = mkdtempSync(join(tmpdir(), 'wm-sync-msi-'))
  const blobs = {
    'Watchman_1.0.9_x64-setup.exe': Buffer.from('win-exe-bytes'),
    'Watchman_1.0.9_x64_en-US.msi': Buffer.from('win-msi-bytes'),
    'Watchman_1.0.9_aarch64.dmg': Buffer.from('mac-arm-dmg-bytes'),
    'Watchman_1.0.9_x64.dmg': Buffer.from('mac-x64-dmg-bytes'),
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
    const out = await runSync(['--api-url', `${srv.url}/latest`, '--dest', dest, '--base-url', 'https://incord.ai/dl/watchman'])
    assert.match(out, /synced: 1\.0\.9/)
    const msiName = 'Watchman_1.0.9_x64_en-US.msi'
    assert.ok(existsSync(join(dest, '1.0.9', msiName)))
    const sums = readFileSync(join(dest, '1.0.9', 'SHA256SUMS.txt'), 'utf8')
    assert.match(sums, /Watchman_1\.0\.9_x64_en-US\.msi/)
    const desktopManifest = JSON.parse(readFileSync(join(dest, 'desktop-version.json'), 'utf8'))
    assert.equal(desktopManifest.installers.windows_msi, 'https://incord.ai/dl/watchman/1.0.9/Watchman_1.0.9_x64_en-US.msi')
  } finally {
    await srv.close()
    rmSync(dest, { recursive: true, force: true })
  }
})

test('syncs standalone core tool archives (inmem/inagent/inveda/incode/insi) into sibling tools/ and manifest.json', async () => {
  const rootTmp = mkdtempSync(join(tmpdir(), 'wm-sync-tools-'))
  const dest = join(rootTmp, 'watchman')
  const toolsDest = join(rootTmp, 'tools')
  const blobs = {
    'Watchman_1.0.9_x64-setup.exe': Buffer.from('win-exe-bytes'),
    'Watchman_1.0.9_aarch64.dmg': Buffer.from('mac-arm-dmg-bytes'),
    'Watchman_1.0.9_x64.dmg': Buffer.from('mac-x64-dmg-bytes'),
    'Watchman_1.0.9_amd64.deb': Buffer.from('linux-deb-bytes'),
    'Watchman_1.0.9_amd64.AppImage': Buffer.from('linux-appimage-bytes'),
    'Watchman-1.0.9-1.x86_64.rpm': Buffer.from('linux-rpm-bytes'),
    'inmem-aarch64-apple-darwin.tar.gz': Buffer.from('inmem-mac-arm'),
    'inagent-x86_64-pc-windows-msvc.zip': Buffer.from('inagent-win'),
    'inveda-x86_64-unknown-linux-gnu.tar.gz': Buffer.from('inveda-linux'),
    'incode-aarch64-apple-darwin.tar.gz': Buffer.from('incode-mac'),
    'insi-x86_64-unknown-linux-gnu.tar.gz': Buffer.from('insi-linux'),
  }
  const sha = (buf) => `sha256:${createHash('sha256').update(buf).digest('hex')}`
  const srv = await withServer((req, res) => {
    if (req.url === '/latest') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          tag_name: 'v1.0.9',
          published_at: '2026-12-13T12:00:00Z',
          assets: Object.entries(blobs).map(([name, buf], idx) => ({
            id: idx + 1,
            name,
            size: buf.length,
            digest: sha(buf),
            updated_at: '2026-12-13T12:00:00Z',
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
    const out = await runSync(['--api-url', `${srv.url}/latest`, '--dest', dest, '--base-url', 'https://incord.ai/dl/watchman'])
    assert.match(out, /synced: 1\.0\.9/)
    assert.ok(existsSync(join(toolsDest, 'inmem', '1.0.9', 'inmem-aarch64-apple-darwin.tar.gz')))
    assert.ok(existsSync(join(toolsDest, 'inagent', '1.0.9', 'inagent-x86_64-pc-windows-msvc.zip')))
    assert.ok(existsSync(join(toolsDest, 'inveda', '1.0.9', 'inveda-x86_64-unknown-linux-gnu.tar.gz')))
    assert.ok(existsSync(join(toolsDest, 'incode', '1.0.9', 'incode-aarch64-apple-darwin.tar.gz')))
    assert.ok(existsSync(join(toolsDest, 'insi', '1.0.9', 'insi-x86_64-unknown-linux-gnu.tar.gz')))
    const toolsManifest = JSON.parse(readFileSync(join(toolsDest, 'manifest.json'), 'utf8'))
    assert.equal(toolsManifest.version, '1.0.9')
    assert.equal(
      toolsManifest.tools.inmem['aarch64-apple-darwin'].url,
      'https://incord.ai/dl/tools/inmem/1.0.9/inmem-aarch64-apple-darwin.tar.gz',
    )
    assert.equal(
      toolsManifest.tools.inagent['x86_64-pc-windows-msvc'].sha256,
      createHash('sha256').update(blobs['inagent-x86_64-pc-windows-msvc.zip']).digest('hex'),
    )
    const desktopManifest = JSON.parse(readFileSync(join(dest, 'desktop-version.json'), 'utf8'))
    assert.equal(
      desktopManifest.tools.inveda['x86_64-unknown-linux-gnu'].url,
      'https://incord.ai/dl/tools/inveda/1.0.9/inveda-x86_64-unknown-linux-gnu.tar.gz',
    )
  } finally {
    await srv.close()
    rmSync(rootTmp, { recursive: true, force: true })
  }
})

test('publishes locally built core binaries directly without GitHub via --publish-local and merges platforms', async () => {
  const rootTmp = mkdtempSync(join(tmpdir(), 'wm-local-pub-'))
  const dest = join(rootTmp, 'watchman')
  const toolsDest = join(rootTmp, 'tools')
  const macDir = join(rootTmp, 'mac-drop')
  const winDir = join(rootTmp, 'win-drop')
  try {
    const { mkdirSync } = await import('node:fs')
    mkdirSync(macDir, { recursive: true })
    mkdirSync(winDir, { recursive: true })
    writeFileSync(join(macDir, 'inmem-aarch64-apple-darwin'), Buffer.from('raw-mac-inmem-bin'))
    writeFileSync(join(winDir, 'inmem-x86_64-pc-windows-msvc.exe'), Buffer.from('raw-win-inmem-exe'))
    writeFileSync(join(winDir, 'inveda-x86_64-pc-windows-msvc.exe'), Buffer.from('raw-win-inveda-exe'))

    const r1 = await runSync(['--publish-local', macDir, '--version', '1.0.9', '--dest', dest, '--base-url', 'https://incord.ai/dl/watchman'])
    assert.match(r1, /published-local: 1\.0\.9 \(1 tools, 0 installers\)/)
    const r2 = await runSync(['--publish-local', winDir, '--version', '1.0.9', '--dest', dest, '--base-url', 'https://incord.ai/dl/watchman'])
    assert.match(r2, /published-local: 1\.0\.9 \(2 tools, 0 installers\)/)

    const toolsManifest = JSON.parse(readFileSync(join(toolsDest, 'manifest.json'), 'utf8'))
    assert.ok(toolsManifest.tools.inmem['aarch64-apple-darwin'], 'macOS entry preserved on merge')
    assert.ok(toolsManifest.tools.inmem['x86_64-pc-windows-msvc'], 'Windows entry added on merge')
    assert.ok(toolsManifest.tools.inveda['x86_64-pc-windows-msvc'], 'inveda Windows entry published')
    assert.ok(existsSync(join(toolsDest, 'inmem', '1.0.9', 'inmem-aarch64-apple-darwin.tar.gz')))
    assert.ok(existsSync(join(toolsDest, 'inmem', '1.0.9', 'inmem-x86_64-pc-windows-msvc.zip')))
  } finally {
    rmSync(rootTmp, { recursive: true, force: true })
  }
})
