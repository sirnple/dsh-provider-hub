// Recursively run `node --check` over every JavaScript module shipped in dist/.
// Dot-prefixed staging and backup entries (.host-build-tmp, .host-build-old,
// .client-build-tmp.js, .client-build-old.js) are skipped so the count covers
// only the shipped artifacts, both inside `npm run build` and standalone.
// Exits non-zero when dist/ is missing or holds no JavaScript file, and at the
// first syntax failure, printing the offending file name.
import { existsSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const DIST_DIR = join(REPO_ROOT, 'dist')
const EXTENSIONS = new Set(['.js', '.mjs', '.cjs'])

/** @param {string} dir */
function collect(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue
    if (entry.name.startsWith('.')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...collect(full))
    } else if (entry.isFile() && EXTENSIONS.has(entry.name.slice(entry.name.lastIndexOf('.')))) {
      out.push(full)
    }
  }
  return out
}

if (!existsSync(DIST_DIR)) {
  console.error('[check-syntax] FAIL dist/ does not exist; run `npm run build` first')
  process.exit(1)
}

const files = collect(DIST_DIR).sort()
if (files.length === 0) {
  console.error('[check-syntax] FAIL no JavaScript file found under dist/')
  process.exit(1)
}
let failed = 0
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  if (result.status !== 0) {
    failed += 1
    console.error(`[check-syntax] FAIL ${relative(REPO_ROOT, file)} (exit ${result.status ?? 'unknown'})`)
    if (result.stderr) console.error(result.stderr.trim())
    if (result.stdout) console.error(result.stdout.trim())
    break
  }
}
if (failed > 0) {
  console.error(`[check-syntax] ${failed} of ${files.length} file(s) failed`)
  process.exit(1)
}
console.log(`[check-syntax] OK ${files.length} file(s)`)
