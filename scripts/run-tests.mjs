// Unified test runner.
// Usage: node scripts/run-tests.mjs <unit|dom|checks|all>
// Runs each test file in its own Node process (stdio inherited), prints a
// per-file summary and exits 1 if any file fails.
import { existsSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const TESTS_DIR = join(REPO_ROOT, 'tests')
const TEST_EXTENSIONS = new Set(['.mjs', '.cjs', '.js'])

const mode = process.argv[2] ?? 'all'
if (!['unit', 'dom', 'checks', 'all'].includes(mode)) {
  console.error('usage: node scripts/run-tests.mjs <unit|dom|checks|all>')
  process.exit(2)
}

function listTests(subdir) {
  const dir = join(TESTS_DIR, subdir)
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((name) => TEST_EXTENSIONS.has(name.slice(name.lastIndexOf('.'))) && !name.startsWith('.'))
    .sort()
    .map((name) => join(dir, name))
}

const groups = []
if (mode === 'all' || mode === 'checks') groups.push(['checks', listTests('checks')])
if (mode === 'all' || mode === 'unit') groups.push(['unit', listTests('unit')])
if (mode === 'all' || mode === 'dom') groups.push(['dom', listTests('dom')])

for (const [group, files] of groups) {
  if (files.length === 0) {
    console.error(`[run-tests] ${group}: no test files found`)
    process.exit(1)
  }
}

const results = []
for (const [group, files] of groups) {
  for (const file of files) {
    const rel = relative(REPO_ROOT, file).replaceAll('\\', '/')
    const started = Date.now()
    const result = spawnSync(process.execPath, [file], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
      encoding: 'utf8',
      // Automated suites must never launch the system browser for OAuth pages.
      env: {
        ...process.env,
        DSH_PROVIDER_HUB_NO_BROWSER: process.env.DSH_PROVIDER_HUB_NO_BROWSER ?? '1',
      },
    })
    const elapsed = ((Date.now() - started) / 1000).toFixed(1)
    const status = result.status ?? (result.signal ? `signal ${result.signal}` : 'unknown')
    results.push({ group, rel, status, elapsed })
    if (result.error) console.error(`[run-tests] ${rel} spawn error: ${result.error.message}`)
    const marker = result.status === 0 ? 'PASS' : 'FAIL'
    console.log(`[run-tests] ${marker} ${rel} (exit ${status}, ${elapsed}s)`)
  }
}

console.log('')
console.log(`[run-tests] mode=${mode}`)
for (const [group] of groups) {
  const groupResults = results.filter((row) => row.group === group)
  const passed = groupResults.filter((row) => row.status === 0).length
  console.log(`[run-tests] ${group}: ${passed}/${groupResults.length} passed`)
}
const passed = results.filter((row) => row.status === 0).length
const failed = results.filter((row) => row.status !== 0)
console.log(`[run-tests] total: ${results.length} files, ${passed} passed, ${failed.length} failed`)
if (failed.length > 0) {
  for (const row of failed) console.log(`[run-tests] failed: ${row.rel} (exit ${row.status})`)
  process.exit(1)
}
process.exit(0)
