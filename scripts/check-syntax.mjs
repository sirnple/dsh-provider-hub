// Recursively run `node --check` over every JavaScript module shipped in plugin/.
// Dot-prefixed staging and backup entries (.host-build-tmp, .host-build-old,
// .client-build-tmp.js, .client-build-old.js) are skipped so the count covers
// only the shipped artifacts, both inside `npm run build` and standalone.
// Exits non-zero at the first failure and prints the offending file name.
import { readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const PLUGIN_DIR = join(REPO_ROOT, 'plugin')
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

const files = collect(PLUGIN_DIR).sort()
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
