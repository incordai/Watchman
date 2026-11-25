// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// The security tools the project checks run (the owner, 2026-11-25: "bundle everything you need with Watchman so it is
// there for every user"): Insi's secrets check runs gitleaks, its dependency and configuration check runs trivy. Each is
// a pinned upstream release, checked against the SHA-256 the release itself publishes (recorded here), and staged beside
// the other external programs as `src-tauri/binaries/<tool>-<target triple>`, where Tauri bundles it next to Watchman
// (tauri.engine.windows.conf.json, tauri.engine.macos.conf.json). The engine's watch loop runs checks with that folder on
// the PATH (Inmem guard/watch_checks.rs), so no user installs anything. Licences: gitleaks MIT, trivy Apache-2.0.
// Run by scripts/stage-security-tools.mjs (`npm run stage:security-tools`); the same pattern as stage-mailpit-lib.mjs.

import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { targetOf, unpack } from './stage-web-reader-lib.mjs'

/**
 * Each tool: its release tag, where its releases are served, how a platform's asset is named, and every pinned asset's
 * SHA-256 (from the release's own checksums file, 2026-11-25).
 */
export const SECURITY_TOOLS = {
  gitleaks: {
    tag: 'v8.30.1',
    releases: 'https://github.com/gitleaks/gitleaks/releases/download',
    asset: ({ os, arch }) =>
      `gitleaks_8.30.1_${os === 'macos' ? 'darwin' : os}_${arch === 'aarch64' ? 'arm64' : 'x64'}.${os === 'windows' ? 'zip' : 'tar.gz'}`,
    sha256: {
      'gitleaks_8.30.1_darwin_arm64.tar.gz': 'b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5',
      'gitleaks_8.30.1_darwin_x64.tar.gz': 'dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709',
      'gitleaks_8.30.1_linux_x64.tar.gz': '551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb',
      'gitleaks_8.30.1_windows_x64.zip': 'd29144deff3a68aa93ced33dddf84b7fdc26070add4aa0f4513094c8332afc4e',
    },
  },
  trivy: {
    tag: 'v0.76.2',
    releases: 'https://github.com/aquasecurity/trivy/releases/download',
    asset: ({ os, arch }) =>
      `trivy_0.76.2_${{ macos: 'macOS', linux: 'Linux', windows: 'windows' }[os]}-${arch === 'aarch64' ? 'ARM64' : '64bit'}.${os === 'windows' ? 'zip' : 'tar.gz'}`,
    sha256: {
      'trivy_0.76.2_Linux-64bit.tar.gz': 'bc0fc726e017b8927a62b2d3531d7a84ee01769daf5c99ed866dced54089fdbf',
      'trivy_0.76.2_macOS-64bit.tar.gz': 'e08bb9ea449ecf66c6bfb03cbb8697c503ff33d35fc585c9747e3eaeb7ed4c7b',
      'trivy_0.76.2_macOS-ARM64.tar.gz': 'ae7ea358326960406b703c77b2ac490190797d80b306b5b50c2a27221da0a5b8',
      'trivy_0.76.2_windows-64bit.zip': '691f737a7e5566a673c3a74dab9160552ec32101e953b659e5c77443d16dddb6',
    },
  },
}

const DOWNLOAD_TIMEOUT_MS = 10 * 60_000
const MAX_ARCHIVE_BYTES = 256 << 20

/** The pinned release file of `tool` for a Rust target triple; refuses a target no build is pinned for. */
export function securityToolAsset(tool, triple) {
  const spec = SECURITY_TOOLS[tool]
  if (!spec) throw new Error(`no security tool named ${tool}`)
  const name = spec.asset(targetOf(triple))
  if (!(name in spec.sha256)) throw new Error(`no ${tool} build is pinned for target ${triple}`)
  return name
}

/** The https address the pinned release serves `asset` at. */
export function securityToolUrl(tool, asset) {
  const spec = SECURITY_TOOLS[tool]
  const url = new URL(`${spec.releases}/${spec.tag}/${asset}`)
  if (url.protocol !== 'https:') throw new Error(`the ${tool} release address must be https: ${url.origin}`)
  return url.href
}

/**
 * The pinned `tool` for `triple`, checked and put at `outFile`. Nothing is written to `outFile` unless the archive matched
 * its recorded SHA-256 and held the program. `workDir` is a folder to download and unpack in. Returns what was staged.
 */
export async function stageSecurityTool({ tool, triple, outFile, workDir, fetchImpl = globalThis.fetch }) {
  const spec = SECURITY_TOOLS[tool]
  const asset = securityToolAsset(tool, triple)
  const { exe } = targetOf(triple)
  const response = await fetchImpl(securityToolUrl(tool, asset), {
    headers: { 'user-agent': 'watchman-build', accept: 'application/octet-stream' },
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    redirect: 'follow',
  })
  if (!response.ok) throw new Error(`${asset} of ${tool} ${spec.tag} answered ${response.status}`)
  const archive = Buffer.from(await response.arrayBuffer())
  if (archive.length > MAX_ARCHIVE_BYTES) throw new Error(`${asset} is over ${MAX_ARCHIVE_BYTES} bytes; refused`)
  const expected = spec.sha256[asset]
  const got = createHash('sha256').update(archive).digest('hex')
  if (got !== expected) {
    throw new Error(`${asset} of ${tool} ${spec.tag} does not match its recorded SHA-256 (expected ${expected}, got ${got}); nothing was unpacked`)
  }
  mkdirSync(workDir, { recursive: true })
  writeFileSync(join(workDir, asset), archive)
  unpack(workDir, asset)
  const program = join(workDir, `${tool}${exe}`)
  if (!existsSync(program)) throw new Error(`${asset} holds no ${tool}${exe}`)
  mkdirSync(dirname(outFile), { recursive: true })
  copyFileSync(program, outFile)
  if (exe === '') chmodSync(outFile, 0o755)
  return { tool, tag: spec.tag, asset, sha256: expected }
}

/** What the file next to a staged tool says: the tag and SHA-256 it was staged from. */
export const securityToolRecord = ({ tag, sha256 }) => `${tag} ${sha256}`

/** Whether a staged tool may be reused: its record names the pinned tag. */
export const securityToolReusable = (tool, record) =>
  String(record ?? '').trim().split(/\s+/)[0] === SECURITY_TOOLS[tool]?.tag
