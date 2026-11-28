// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// The security tools Watchman bundles for every user (the owner, 2026-11-25): each platform names its pinned release
// file, only an https address is fetched, and nothing is staged from an archive that does not match its recorded
// SHA-256.

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { SECURITY_TOOLS, securityToolAsset, securityToolReusable, securityToolUrl, stageSecurityTool } from './stage-security-tools-lib.mjs'

test('every pinned platform has its release file and checksum', () => {
  const triples = {
    'x86_64-pc-windows-msvc': ['gitleaks_8.30.1_windows_x64.zip', 'trivy_0.76.2_windows-64bit.zip'],
    'aarch64-apple-darwin': ['gitleaks_8.30.1_darwin_arm64.tar.gz', 'trivy_0.76.2_macOS-ARM64.tar.gz'],
    'x86_64-apple-darwin': ['gitleaks_8.30.1_darwin_x64.tar.gz', 'trivy_0.76.2_macOS-64bit.tar.gz'],
    'x86_64-unknown-linux-gnu': ['gitleaks_8.30.1_linux_x64.tar.gz', 'trivy_0.76.2_Linux-64bit.tar.gz'],
  }
  for (const [triple, [gitleaks, trivy]] of Object.entries(triples)) {
    assert.equal(securityToolAsset('gitleaks', triple), gitleaks)
    assert.equal(securityToolAsset('trivy', triple), trivy)
  }
  for (const spec of Object.values(SECURITY_TOOLS)) {
    for (const sha of Object.values(spec.sha256)) assert.match(sha, /^[0-9a-f]{64}$/)
  }
})

test('a platform with no pinned build is refused, and only https is fetched', () => {
  assert.throws(() => securityToolAsset('gitleaks', 'aarch64-pc-windows-msvc'), /no gitleaks build is pinned/)
  assert.throws(() => securityToolAsset('nothing', 'x86_64-pc-windows-msvc'), /no security tool named/)
  assert.match(securityToolUrl('trivy', 'trivy_0.76.2_windows-64bit.zip'), /^https:\/\/github\.com\/aquasecurity\/trivy\/releases\/download\/v0\.76\.2\//)
})

test('an archive that does not match its checksum is never unpacked or staged', async () => {
  const work = mkdtempSync(join(tmpdir(), 'sec-tools-test-'))
  const outFile = join(work, 'out', 'gitleaks.exe')
  try {
    const fetchImpl = async () => ({ ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode('not the release').buffer })
    await assert.rejects(
      stageSecurityTool({ tool: 'gitleaks', triple: 'x86_64-pc-windows-msvc', outFile, workDir: join(work, 'w'), fetchImpl }),
      /does not match its recorded SHA-256/,
    )
    assert.equal(existsSync(outFile), false)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})

test('a staged copy is reused only when its record names the pinned tag', () => {
  assert.equal(securityToolReusable('trivy', 'v0.76.2 abc'), true)
  assert.equal(securityToolReusable('trivy', 'v0.70.0 abc'), false)
  assert.equal(securityToolReusable('trivy', ''), false)
})

test('retries transient stream drops before checking checksum', async () => {
  const work = mkdtempSync(join(tmpdir(), 'sec-tools-retry-'))
  try {
    let calls = 0
    const fetchImpl = async () => {
      calls++
      if (calls < 3) return { ok: true, status: 200, arrayBuffer: async () => { throw new TypeError('terminated') } }
      return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode('wrong bytes').buffer }
    }
    await assert.rejects(
      stageSecurityTool({ tool: 'gitleaks', triple: 'x86_64-pc-windows-msvc', outFile: join(work, 'gitleaks.exe'), workDir: join(work, 'w'), fetchImpl, retryDelayMs: 0 }),
      /does not match its recorded SHA-256/,
    )
    assert.equal(calls, 3)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})
