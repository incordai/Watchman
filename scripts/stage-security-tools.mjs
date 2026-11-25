// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Stage the pinned security tools the project checks run (gitleaks, trivy) beside the other external programs as
// `src-tauri/binaries/<tool>-<target triple>`, where Tauri bundles them next to Watchman (tauri.engine.windows.conf.json,
// tauri.engine.macos.conf.json), so every user has them from the first start and never installs anything (the owner,
// 2026-11-25). Each release is pinned and checked against the SHA-256 recorded in scripts/stage-security-tools-lib.mjs;
// nothing is built from source. The build TARGET is the machine this runs on unless --target, WATCHMAN_TARGET,
// TAURI_ENV_TARGET_TRIPLE or CARGO_BUILD_TARGET names another. Run by `npm run stage:security-tools`, which
// `build:windows` and `build:macos` run. Sibling: scripts/stage-mailpit.mjs, the same steps for Mailpit.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SECURITY_TOOLS, securityToolRecord, securityToolReusable, stageSecurityTool } from './stage-security-tools-lib.mjs'
import { targetOf } from './stage-web-reader-lib.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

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

for (const tool of Object.keys(SECURITY_TOOLS)) {
  const staged = join(root, 'src-tauri', `binaries/${tool}-${triple}${exe}`)
  const recordFile = `${staged}.release`
  const readRecord = () => (existsSync(recordFile) ? readFileSync(recordFile, 'utf8') : '')
  if (existsSync(staged) && securityToolReusable(tool, readRecord())) {
    console.log(`[${tool}] reusing the staged ${tool} (${readRecord().trim()})`)
  } else {
    const workDir = mkdtempSync(join(tmpdir(), `watchman-${tool}-`))
    try {
      const release = await stageSecurityTool({ tool, triple, outFile: staged, workDir })
      writeFileSync(recordFile, `${securityToolRecord(release)}\n`)
      console.log(`[${tool}] downloaded ${release.asset} of ${release.tag} for ${triple} (SHA-256 ${release.sha256})`)
    } catch (error) {
      throw new Error(`no ${tool} to bundle for ${triple}: ${error.message}`)
    } finally {
      rmSync(workDir, { recursive: true, force: true })
    }
  }
  // A staged copy that can run here must answer its version, so a wrong or broken file fails the build.
  if (triple === host) {
    const said = execFileSync(staged, ['version'], { encoding: 'utf8', timeout: 60_000 })
    const tag = SECURITY_TOOLS[tool].tag.replace(/^v/, '')
    if (!said.includes(tag)) throw new Error(`${staged} is not ${tool} ${tag}: \`version\` printed ${JSON.stringify(said.slice(0, 200))}`)
  }
  console.log(`[${tool}] staged ${staged} (${(statSync(staged).size / (1024 * 1024)).toFixed(1)} MB)`)
}
