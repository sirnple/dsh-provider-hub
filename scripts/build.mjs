// Compile every host-side TypeScript module under src/host/lib/ into plugin/lib/
// with esbuild (1:1, no bundling), then run the full `node --check` sweep over
// plugin/. The compiled artifacts are committed and shipped in the npm tarball.
//
// Output is staged in plugin/.lib-build-tmp and only swapped into plugin/lib
// after every entry compiled, so a failed build never truncates the shipped
// artifacts and hand-written plugin/*.js files can never be overwritten.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const SRC_HOST = join(REPO_ROOT, 'src', 'host')
const SRC_LIB = join(SRC_HOST, 'lib')
const PLUGIN_DIR = join(REPO_ROOT, 'plugin')
const OUT_ROOT = join(PLUGIN_DIR, 'lib')
const TEMP_ROOT = join(PLUGIN_DIR, '.lib-build-tmp')
const BACKUP_ROOT = join(PLUGIN_DIR, '.lib-build-old')
const CHECK_SYNTAX = join(REPO_ROOT, 'scripts', 'check-syntax.mjs')

if (!existsSync(SRC_LIB)) {
  console.error('[build] src/host/lib/ does not exist')
  process.exit(1)
}

/** @param {string} dir */
function collectTypeScript(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectTypeScript(full))
    else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) out.push(full)
  }
  return out
}

/** @param {string} dir */
function collectResources(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectResources(full))
    else if (entry.isFile() && entry.name.endsWith('.json')) out.push(full)
  }
  return out
}

const entryPoints = collectTypeScript(SRC_LIB).sort()
if (entryPoints.length === 0) {
  console.error('[build] no TypeScript sources found under src/host/lib')
  process.exit(1)
}

// Start from an empty staging tree so a moved or deleted source cannot leave an
// orphaned artifact in the swap result.
rmSync(TEMP_ROOT, { recursive: true, force: true })
mkdirSync(TEMP_ROOT, { recursive: true })

let result
try {
  result = await build({
    entryPoints,
    outbase: SRC_LIB,
    outdir: TEMP_ROOT,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    bundle: false,
    sourcemap: false,
    logLevel: 'silent',
  })
} catch (error) {
  rmSync(TEMP_ROOT, { recursive: true, force: true })
  console.error(`[build] esbuild failed: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
if (result.errors.length > 0) {
  rmSync(TEMP_ROOT, { recursive: true, force: true })
  for (const error of result.errors) console.error(`[build] ${error.text}`)
  process.exit(1)
}
for (const entry of entryPoints) {
  console.log(`[build] ${relative(REPO_ROOT, entry).replaceAll('\\', '/')} -> plugin/lib/${relative(SRC_LIB, entry).replaceAll('\\', '/').replace(/\.ts$/, '.js')}`)
}

// Copy JSON resources (for example the external locked registry) next to the
// compiled modules, normalizing CRLF to LF so shipped artifacts stay stable.
const resourceFiles = collectResources(SRC_LIB).sort()
for (const resource of resourceFiles) {
  const relativeResource = relative(SRC_LIB, resource)
  const destination = join(TEMP_ROOT, relativeResource)
  mkdirSync(dirname(destination), { recursive: true })
  const content = readFileSync(resource, 'utf8').replace(/\r\n?/g, '\n')
  writeFileSync(destination, content, 'utf8')
  console.log(`[build] ${relative(REPO_ROOT, resource).replaceAll('\\', '/')} -> plugin/lib/${relativeResource.replaceAll('\\', '/')}`)
}

// Swap the complete staged tree into place only after every file compiled.
// Keep the previous tree as a backup until the rename succeeds, then drop both
// temporaries so a failed swap restores the shipped plugin/lib untouched.
rmSync(BACKUP_ROOT, { recursive: true, force: true })
let backedUp = false
try {
  if (existsSync(OUT_ROOT)) {
    renameSync(OUT_ROOT, BACKUP_ROOT)
    backedUp = true
  }
  renameSync(TEMP_ROOT, OUT_ROOT)
} catch (error) {
  if (backedUp && !existsSync(OUT_ROOT)) {
    try { renameSync(BACKUP_ROOT, OUT_ROOT) } catch {}
  }
  rmSync(TEMP_ROOT, { recursive: true, force: true })
  console.error(`[build] output swap failed: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
rmSync(BACKUP_ROOT, { recursive: true, force: true })
console.log(`[build] compiled ${entryPoints.length} TypeScript file(s) and copied ${resourceFiles.length} JSON resource(s) to plugin/lib`)

const check = spawnSync(process.execPath, [CHECK_SYNTAX], { cwd: REPO_ROOT, stdio: 'inherit' })
if (check.status !== 0) {
  console.error(`[build] syntax check failed (exit ${check.status ?? 'unknown'})`)
  process.exit(check.status ?? 1)
}
console.log(`[build] OK: ${entryPoints.length} file(s) compiled and plugin/ syntax check passed`)
