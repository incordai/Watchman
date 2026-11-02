// Stage the headless web reader where Tauri bundles it beside Watchman on
// Windows, so Chat's Research and a plain reply's web search work from the
// first start (src-tauri/src/web_reader.rs `reader_path` runs the one shipped
// beside watchman.exe).
//
// The reader is Inbrowse (`inbrowse.exe`, github.com/incordai/Inbrowse; the
// old `obscura` builds are not accepted), named by WATCHMAN_WEB_READER_BIN;
// without it, a copy staged by an earlier run is reused. Either way it is
// checked twice before it can ship, so a wrong, broken or outdated file fails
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
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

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
const triple = line.slice('host:'.length).trim()
const exe = process.platform === 'win32' ? '.exe' : ''
const staged = join(root, 'src-tauri', `${BIN}-${triple}${exe}`)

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
if (source) {
  if (!existsSync(source)) throw new Error(`${SOURCE_ENV} names no file: ${source}`)
  selfCheck(source)
  mcpCheck(source)
  mkdirSync(dirname(staged), { recursive: true })
  copyFileSync(source, staged)
  console.log(`[web-reader] staged ${source}`)
} else if (existsSync(staged)) {
  console.log(`[web-reader] reusing the staged reader (set ${SOURCE_ENV} to stage another)`)
} else {
  throw new Error(`no web reader to bundle: set ${SOURCE_ENV} to a built Inbrowse (inbrowse${exe})`)
}

// The staged copy is checked too, whichever way it got there.
selfCheck(staged)
const tools = mcpCheck(staged)
const mb = (statSync(staged).size / (1024 * 1024)).toFixed(1)
console.log(`[web-reader] staged ${staged} (${mb} MB; runs a script on a page; Inbrowse MCP with ${tools} tools)`)
