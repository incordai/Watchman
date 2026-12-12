// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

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

// A machine installed under the old name (the engine was `incord-memory-service`, its task "Incord
// Memory") has that task and file. The installer must stop that engine, keep the old file name callable
// beside the new one, and not leave the old task disabled with nothing to start the engine.
test('the engine is inmem and the installer also handles the engine and task it had before', () => {
  const settings = JSON.parse(read('src-tauri', 'memory-engine.json'))
  assert.equal(settings.binary, 'inmem')
  assert.equal(settings.old_names.binary, 'incord-memory-service')
  assert.notEqual(settings.old_names.windows_task, settings.supervisor.windows_task, 'the old task is another task')
  const stage = read('scripts', 'stage-engine.mjs')
  assert.ok(stage.includes('!define WATCHMAN_OLD_ENGINE_FILE "${nsis(settings.old_names.binary)}.exe"'), 'engine.nsh names the old file')
  assert.ok(stage.includes('!define WATCHMAN_OLD_ENGINE_TASK "${nsis(settings.old_names.windows_task)}"'), 'engine.nsh names the old task')
  // SPEC CHANGED (the owner, 2026-12-11): Watchman always bundles the full suite of sidecar binaries
  // (inmem, insi, insbx, incode, inagent, inveda, gitleaks, trivy) beside Watchman under its new name only.
  const bundled = JSON.parse(read('src-tauri', 'tauri.engine.conf.json')).bundle.externalBin
  assert.ok(bundled.includes('binaries/inmem'), 'the app bundles the engine as inmem')
  assert.ok(!bundled.includes(`binaries/${settings.old_names.binary}`), 'never under its old name')
  for (const req of ['binaries/inmem', 'binaries/insi', 'binaries/insbx', 'binaries/incode', 'binaries/inagent', 'binaries/inveda', 'binaries/gitleaks', 'binaries/trivy']) {
    assert.ok(bundled.includes(req), `bundles ${req}`)
  }
})

test('the installer stops, keeps and removes the old engine name as well as the new one', () => {
  const hooks = read('src-tauri', 'windows', 'hooks.nsh')
  const pre = macro(hooks, 'NSIS_HOOK_PREINSTALL')
  assert.match(pre, /schtasks \/Change \/TN "\$\{WATCHMAN_OLD_ENGINE_TASK\}" \/DISABLE/, 'the old task is disabled before files change')
  assert.match(pre, /Rename "\$INSTDIR\\\$\{WATCHMAN_OLD_ENGINE_FILE\}" "\$INSTDIR\\\$\{WATCHMAN_OLD_ENGINE_FILE\}\.old"/, 'the old file is renamed aside')
  const post = macro(hooks, 'NSIS_HOOK_POSTINSTALL')
  assert.match(post, /CreateHardLinkW\(w "\$INSTDIR\\\$\{WATCHMAN_OLD_ENGINE_FILE\}", w "\$INSTDIR\\\$\{WATCHMAN_ENGINE_FILE\}"/, 'the old name is a link to the new engine')
  assert.match(post, /schtasks \/Change \/TN "\$\{WATCHMAN_OLD_ENGINE_TASK\}" \/ENABLE/, 'the old task is turned back on')
  assert.match(macro(hooks, 'NSIS_HOOK_PREUNINSTALL'), /\/TN "\$\{WATCHMAN_OLD_ENGINE_TASK\}" \/DISABLE/)
  const gone = macro(hooks, 'NSIS_HOOK_POSTUNINSTALL')
  assert.match(gone, /schtasks \/Delete \/TN "\$\{WATCHMAN_OLD_ENGINE_TASK\}" \/F/, 'uninstall removes the old task')
  assert.match(gone, /Delete "\$INSTDIR\\\$\{WATCHMAN_OLD_ENGINE_FILE\}"/, 'and the old file name kept beside the engine')
  // Every piece is optional (a build with no old name leaves them out) and says when it goes.
  assert.equal((hooks.match(/!ifdef WATCHMAN_OLD_ENGINE_FILE/g) ?? []).length, 5)
  assert.ok((hooks.match(/Goes in the release after this one\./g) ?? []).length >= 5, 'each piece says it goes in the release after this one')
})

test('real uninstall ends active engine tasks, covers standalone builds, and removes launcher scripts', () => {
  const hooks = read('src-tauri', 'windows', 'hooks.nsh')
  const pre = macro(hooks, 'NSIS_HOOK_PREUNINSTALL')
  const post = macro(hooks, 'NSIS_HOOK_POSTUNINSTALL')
  assert.match(pre, /schtasks \/End \/TN "\$\{WATCHMAN_ENGINE_TASK\}"/, 'preuninstall ends the active engine task before disabling it')
  assert.match(pre, /!ifndef WATCHMAN_ENGINE_FILE[\s\S]*schtasks \/End \/TN "Inmem"[\s\S]*schtasks \/Change \/TN "Inmem" \/DISABLE/, 'standalone uninstall also stops/disables Inmem')
  assert.match(post, /!ifndef WATCHMAN_ENGINE_FILE[\s\S]*schtasks \/Delete \/TN "Inmem" \/F/, 'standalone uninstall also deletes Inmem task')
  assert.match(post, /Delete "\$PROFILE\\\.incord\\start-inmem\.vbs"/, 'real uninstall cleans up start-inmem.vbs launcher script')
})
