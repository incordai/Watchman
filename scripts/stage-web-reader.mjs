// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Stage the headless web reader where Tauri bundles it beside Watchman on
// Windows, so Chat's Research and a plain reply's web search work from the
// first start (src-tauri/src/web_reader.rs `reader_path` runs the one shipped
// beside watchman.exe).
//
// The reader is Inbrowse (github.com/incordai/Inbrowse; the old `obscura`
// builds are not accepted), staged as `binaries/web-reader-<target triple>`
// for the BUILD TARGET, which is the machine this runs on unless --target,
// WATCHMAN_TARGET, TAURI_ENV_TARGET_TRIPLE or CARGO_BUILD_TARGET names another:
// 1. WATCHMAN_WEB_READER_BIN names a local build: it wins, always;
// 2. else the release the settings pin (`tools.inbrowse.bundled_tag` in
//    src-tauri/memory-engine.json) is downloaded for the target's operating
//    system and architecture, checked against the release's SHA-256 and unpacked
//    (stage-web-reader-lib.mjs); an earlier run's copy of that release, or a
//    local build staged before, is reused;
// 3. else the build fails, saying so: a release the machine cannot reach is not
//    shipped around.
// This is the offline floor of Inbrowse: the engine fetches a newer release
// itself, on its own schedule, and falls back to this one (Inmem
// src/agents/inbrowse_update.rs).
//
// What is staged is checked twice before it can ship, when this machine can run
// it (a build for another OS or architecture cannot be run here, so it is not
// run; its SHA-256 check stands), so a wrong, broken or outdated file fails
// the build instead of every search and every agent's browser call:
// - it must load about:blank and print a script's result through the command
//   line web_reader.rs uses (`fetch <url> --timeout <secs> --eval <script>`);
// - it must serve Inbrowse's MCP server (`mcp`, listing `browser_navigate`),
//   because the memory engine runs this same binary as agents' default browser
//   (engine `inbrowse.rs` locate: the `web-reader` beside the install).
//
// tauri.engine.windows.conf.json lists it beside the engine: configs merge
// with lists replaced, not joined, so that file carries every external binary
// tauri.engine.conf.json names too, and this script refuses one that doesn't.
//
// Run by `npm run stage:web-reader`, which `build:windows` runs after
// `stage:engine` (scripts/stage-engine.mjs stages the engine the same way).

import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LOCAL_RECORD, releaseRecord, reusable, stageFromRelease, targetOf } from './stage-web-reader-lib.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE_ENV = 'WATCHMAN_WEB_READER_BIN'
const BIN = 'binaries/web-reader'
const SELF_CHECK = { url: 'about:blank', script: "'web-reader-ok:' + (6 * 7)", expect: 'web-reader-ok:42' }
const SELF_CHECK_TIMEOUT_MS = 30_000
/** A tool every Inbrowse MCP server lists: its presence is what tells Inbrowse from an old reader. */
const MCP_CHECK_TOOL = 'browser_navigate'
/** The name Inbrowse's MCP server gives itself (`initialize` serverInfo.name); obscura builds don't. */
const MCP_SERVER_NAME = 'inbrowse-mcp'

const conf = (name) => JSON.parse(readFileSync(join(root, 'src-tauri', name), 'utf8')).bundle.externalBin
const windowsBins = conf('tauri.engine.windows.conf.json')
for (const wanted of [...conf('tauri.engine.conf.json'), BIN]) {
  if (!windowsBins.includes(wanted)) {
    throw new Error(`tauri.engine.windows.conf.json externalBin ${JSON.stringify(windowsBins)} does not name ${wanted}`)
  }
}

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
// The program's suffix is the target's, not this machine's: a Windows build made elsewhere stages an .exe.
const { exe } = targetOf(triple)
/** Only a build for this machine can be run here to check it. */
const runnable = triple === host
const staged = join(root, 'src-tauri', `${BIN}-${triple}${exe}`)
/** What says where the staged file came from: a local build, or the pinned release. */
const recordFile = `${staged}.release`
const settings = JSON.parse(readFileSync(join(root, 'src-tauri', 'memory-engine.json'), 'utf8')).tools.inbrowse

/** Refuse `file` unless it runs a script on a page the way web_reader.rs runs it. */
function selfCheck(file) {
  let out
  try {
    out = execFileSync(file, ['fetch', SELF_CHECK.url, '--timeout', '10', '--eval', SELF_CHECK.script], {
      encoding: 'utf8',
      timeout: SELF_CHECK_TIMEOUT_MS,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    throw new Error(`${file} is not a working web reader: ${error.message}`)
  }
  if (!out.includes(SELF_CHECK.expect)) {
    throw new Error(`${file} is not a working web reader: it printed ${JSON.stringify(out.slice(0, 200))}`)
  }
}

/** Refuse `file` unless it serves Inbrowse's MCP server with its browser tools, as the engine runs it. */
function mcpCheck(file) {
  const request = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params })
  const input = [
    request(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'stage-web-reader', version: '1' } }),
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    request(2, 'tools/list', {}),
  ].join('\n') + '\n'
  const run = spawnSync(file, ['mcp'], { input, encoding: 'utf8', timeout: SELF_CHECK_TIMEOUT_MS })
  const answers = (run.stdout ?? '')
    .split('\n')
    .filter((l) => l.trim().startsWith('{'))
    .map((l) => JSON.parse(l))
  const server = answers.find((m) => m.id === 1)?.result?.serverInfo?.name
  if (server !== MCP_SERVER_NAME) {
    throw new Error(
      `${file} is not Inbrowse: its MCP server calls itself ${JSON.stringify(server)}, not ${MCP_SERVER_NAME} ` +
        `(an old obscura build?); stage a built inbrowse${exe}`,
    )
  }
  const names = (answers.find((m) => m.id === 2)?.result?.tools ?? []).map((t) => t.name)
  if (!names.includes(MCP_CHECK_TOOL)) {
    throw new Error(
      `${file} is not a current Inbrowse: \`${file} mcp\` lists no ${MCP_CHECK_TOOL} ` +
        `(exit ${run.status}${run.error ? `, ${run.error.message}` : ''}); stage a built inbrowse${exe}`,
    )
  }
  return names.length
}

const source = process.env[SOURCE_ENV]
const readRecord = () => (existsSync(recordFile) ? readFileSync(recordFile, 'utf8') : '')
if (source) {
  if (!existsSync(source)) throw new Error(`${SOURCE_ENV} names no file: ${source}`)
  if (runnable) {
    selfCheck(source)
    mcpCheck(source)
  }
  mkdirSync(dirname(staged), { recursive: true })
  copyFileSync(source, staged)
  writeFileSync(recordFile, `${LOCAL_RECORD}\n`)
  console.log(`[web-reader] staged ${source} (a local build; it wins over the pinned release)`)
} else if (existsSync(staged) && reusable(readRecord(), settings.bundled_tag)) {
  console.log(`[web-reader] reusing the staged reader (${readRecord().trim().split(/\s+/)[0]}; set ${SOURCE_ENV} to stage another)`)
} else {
  // No local build: the release the settings pin, for this target's OS and architecture.
  const workDir = mkdtempSync(join(tmpdir(), 'watchman-web-reader-'))
  try {
    const staged_release = await stageFromRelease({
      source: settings,
      triple,
      outFile: staged,
      workDir,
      token: process.env.GITHUB_TOKEN || process.env.GH_TOKEN,
    })
    writeFileSync(recordFile, `${releaseRecord(staged_release)}\n`)
    console.log(`[web-reader] downloaded ${staged_release.asset} of ${staged_release.tag} for ${triple} (SHA-256 ${staged_release.sha256})`)
  } catch (error) {
    throw new Error(
      `no web reader to bundle for ${triple}: ${SOURCE_ENV} is not set and the pinned release could not be staged: ${error.message}. ` +
        `Set ${SOURCE_ENV} to a built Inbrowse (inbrowse${exe}), or build when GitHub can be reached.`,
    )
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

// The staged copy is checked too, whichever way it got there, when it can be run here.
let tools = 'not run here: another target'
if (runnable) {
  selfCheck(staged)
  tools = `Inbrowse MCP with ${mcpCheck(staged)} tools`
}
const mb = (statSync(staged).size / (1024 * 1024)).toFixed(1)
console.log(`[web-reader] staged ${staged} (${mb} MB; ${runnable ? 'runs a script on a page; ' : ''}${tools})`)
