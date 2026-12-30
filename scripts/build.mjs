// Phase 0 placeholder build entry.
//
// Phase 1-5 will replace this with an esbuild pipeline that compiles src/ into
// plugin/. For now it only verifies that src/ exists and that every plugin/
// module passes `node --check`.
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const SRC_DIR = join(REPO_ROOT, 'src')
const CHECK_SYNTAX = join(REPO_ROOT, 'scripts', 'check-syntax.mjs')

if (!existsSync(SRC_DIR)) {
  console.error('[build] src/ does not exist yet')
  process.exit(1)
}

const result = spawnSync(process.execPath, [CHECK_SYNTAX], { cwd: REPO_ROOT, stdio: 'inherit' })
if (result.status !== 0) {
  console.error(`[build] syntax check failed (exit ${result.status ?? 'unknown'})`)
  process.exit(result.status ?? 1)
}
console.log('[build] Phase 0 placeholder: src/ present and plugin/ syntax is valid; no artifacts emitted')
