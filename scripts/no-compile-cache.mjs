#!/usr/bin/env node
// Runs a command with Node's compile cache turned off: `node scripts/no-compile-cache.mjs tsc --noEmit`.
//
// TypeScript's tsc (typescript/lib/tsc.js) and vite's command line (vite/bin/vite.js) call
// module.enableCompileCache(), which writes a node-compile-cache folder into the temp folder and leaves
// it there. The owner's rule is that a test or check run leaves nothing in the temp folder, so the
// checks run tsc through this. NODE_DISABLE_COMPILE_CACHE is Node's own switch for it (Node 22.1+); it
// is set here rather than as `VAR=1 cmd` in package.json, which only a POSIX shell understands.
// Tested by scripts/no-compile-cache.test.mjs.
import { spawnSync } from 'node:child_process'

const [command, ...args] = process.argv.slice(2)
if (!command) {
  console.error('usage: node scripts/no-compile-cache.mjs <command> [args...]')
  process.exit(2)
}
const result = spawnSync(command, args, {
  stdio: 'inherit',
  // On Windows a command installed by npm (`tsc`) is a .cmd file, which only a shell starts; a program
  // named by its path is started directly, so its arguments arrive as they were given.
  shell: process.platform === 'win32' && !/[\\/]/.test(command),
  env: { ...process.env, NODE_DISABLE_COMPILE_CACHE: '1' },
})
if (result.error) {
  console.error(`could not run ${command}: ${result.error.message}`)
  process.exit(1)
}
process.exit(result.status ?? 1)
