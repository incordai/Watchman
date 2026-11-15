// Run by `npm run test:scripts`. scripts/no-compile-cache.mjs runs a check (tsc) with Node's compile
// cache off, so a check run leaves no node-compile-cache folder in the temp folder (the owner's rule:
// a test or check run leaves nothing behind), on every system.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const launcher = join(dirname(fileURLToPath(import.meta.url)), 'no-compile-cache.mjs')
const run = (...args) => spawnSync(process.execPath, [launcher, ...args], { encoding: 'utf8' })

test('the command runs with the compile cache turned off', () => {
  const said = run(process.execPath, '-e', "process.stdout.write(process.env.NODE_DISABLE_COMPILE_CACHE ?? 'unset')")
  assert.equal(said.status, 0, said.stderr)
  assert.equal(said.stdout, '1')
})

test("the command's exit code is the launcher's", () => {
  assert.equal(run(process.execPath, '-e', 'process.exit(3)').status, 3)
})

test('with no command it says how to use it and fails', () => {
  const said = run()
  assert.equal(said.status, 2)
  assert.match(said.stderr, /usage: node scripts\/no-compile-cache\.mjs <command>/)
})
