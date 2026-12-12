// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Stage the pinned Mailpit beside the other external programs as
// `src-tauri/binaries/mailpit-<target triple>`, where Tauri bundles it next to
// Watchman (tauri.engine.windows.conf.json, tauri.engine.macos.conf.json), so an
// agent's `email.new {"via":"local"}` has a mail server on this machine from the
// first start (src-tauri/src/agent_email/local_server.rs finds it beside the
// executable). The release is pinned and checked against the SHA-256 recorded in
// scripts/stage-mailpit-lib.mjs; nothing is built from source. The build TARGET is
// the machine this runs on unless --target, WATCHMAN_TARGET, TAURI_ENV_TARGET_TRIPLE
// or CARGO_BUILD_TARGET names another. Run by `npm run stage:mailpit`, which
// `build:windows` and `build:macos` run.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MAILPIT_VERSION_ARGS, mailpitRecord, mailpitReusable, stageMailpit } from './stage-mailpit-lib.mjs'
import { targetOf } from './stage-web-reader-lib.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BIN = 'binaries/mailpit'

const line = execFileSync('rustc', ['-vV'], { encoding: 'utf8' })
  .split('\n')
  .find((l) => l.startsWith('host:'))
if (!line) throw new Error('could not read the host triple from `rustc -vV`')
const host = line.slice('host:'.length).trim()
const targetArg = process.argv.indexOf('--target')
const triple =
  (targetArg >= 0 ? process.argv[targetArg + 1] : undefined) ||
  process.env.WATCHMAN_TARGET ||
  process.env.TAURI_ENV_TARGET_TRIPLE ||
  process.env.CARGO_BUILD_TARGET ||
  host
const { exe } = targetOf(triple)
const staged = join(root, 'src-tauri', `${BIN}-${triple}${exe}`)
const recordFile = `${staged}.release`
const releaseUrl = JSON.parse(readFileSync(join(root, 'src-tauri', 'memory-engine.json'), 'utf8')).watchman.mailpit.release_url
const readRecord = () => (existsSync(recordFile) ? readFileSync(recordFile, 'utf8') : '')

if (existsSync(staged) && mailpitReusable(readRecord())) {
  console.log(`[mailpit] reusing the staged Mailpit (${readRecord().trim()})`)
} else {
  const workDir = mkdtempSync(join(tmpdir(), 'watchman-mailpit-'))
  try {
    const release = await stageMailpit({ releaseUrl, triple, outFile: staged, workDir })
    writeFileSync(recordFile, `${mailpitRecord(release)}\n`)
    console.log(`[mailpit] downloaded ${release.asset} of ${release.tag} for ${triple} (SHA-256 ${release.sha256})`)
  } catch (error) {
    throw new Error(`no Mailpit to bundle for ${triple}: ${error.message}`)
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

// A staged copy that can run here must answer its version, so a wrong or broken file fails the build.
if (triple === host) {
  const said = execFileSync(staged, MAILPIT_VERSION_ARGS, { encoding: 'utf8', timeout: 30_000 })
  if (!/mailpit/i.test(said)) throw new Error(`${staged} is not Mailpit: \`version\` printed ${JSON.stringify(said.slice(0, 200))}`)
}
console.log(`[mailpit] staged ${staged} (${(statSync(staged).size / (1024 * 1024)).toFixed(1)} MB)`)
