// Run by `npm run test:scripts`. The Windows installer hooks, read as the
// NSIS compiler reads them: src-tauri/windows/hooks.nsh, with the values
// scripts/stage-engine.mjs writes into engine.nsh from memory-engine.json.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (...parts) => readFileSync(join(root, ...parts), 'utf8')

/** The body of one `!macro <name>` … `!macroend` block. */
const macro = (text, name) => {
  const start = text.indexOf(`!macro ${name}\n`) >= 0 ? text.indexOf(`!macro ${name}\n`) : text.indexOf(`!macro ${name}\r\n`)
  assert.ok(start >= 0, `${name} is defined`)
  const end = text.indexOf('!macroend', start)
  assert.ok(end > start, `${name} is closed`)
  return text.slice(start, end)
}

test('every install and update runs the engine setup at once, not when the app next opens', () => {
  // The template inserts NSIS_HOOK_POSTINSTALL unconditionally at the end of
  // its Install section — fresh, over an older version, /S and /UPDATE alike —
  // so the setup must sit in it ungated by any install mode.
  const post = macro(read('src-tauri', 'windows', 'hooks.nsh'), 'NSIS_HOOK_POSTINSTALL')
  assert.match(post, /nsExec::ExecToLog '"\$INSTDIR\\\$\{WATCHMAN_ENGINE_FILE\}" \$\{WATCHMAN_ENGINE_SETUP\}'/)
  assert.doesNotMatch(post, /UpdateMode|\$\{Silent\}|PassiveMode/, 'not limited to one install mode')
  // The same user the app's own setup links memory to.
  assert.match(post, /MEMORY_LOCAL_USER/)
})

test('the setup the installer runs is the one the app runs', () => {
  const stage = read('scripts', 'stage-engine.mjs')
  assert.ok(stage.includes("`!define WATCHMAN_ENGINE_SETUP \"${commandLine('setup')}\"`"), 'engine.nsh defines it from commands.setup')
  const settings = JSON.parse(read('src-tauri', 'memory-engine.json'))
  const setup = settings.commands.setup
  assert.equal(setup[0], 'setup')
  // commandLine refuses an argument the installer cannot pass.
  for (const arg of setup) assert.ok(arg && !/\s/.test(arg), `passable: "${arg}"`)
})
