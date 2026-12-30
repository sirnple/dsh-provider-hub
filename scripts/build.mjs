// Build the two shipped halves of the plugin into dist/.
//
// Host: compile every TypeScript module under src/host/ (21 top-level entries
// and the lib/ modules) plus the JSON resources with esbuild (1:1, no
// bundling) into an isolated staging tree, then atomically swap dist/lib, the
// 21 top-level dist/*.js entries and JSON resources into place. A failed build
// never truncates the shipped artifacts. dist/client.js and the hand-written
// static assets at the package root (package.json, cordis.patch.yml,
// provider-catalog.json, locale/, assets/, icon.svg, README.md,
// PLUGIN_GUIDE.md, screenshots.json) are never touched by the host step.
//
// Client: bundle src/client/index.ts into one CommonJS factory registered with
// window.__ModuleLoader__, written to dist/client.js through a temp file and
// an atomic rename. React, the DSH UI primitives and the optional react-dom are
// the only externals; everything else is inlined into the bundle.
//
// Flags: --client builds only the browser bundle, --host builds only the host
// modules; with no flag both are built. Before swapping in new artifacts each
// build recovers any backup left behind by a crashed swap (SIGKILL included):
// a backup entry whose shipped path is missing is renamed back into place, and
// only then is the backup directory discarded. buildHost() and buildClient()
// throw on every failure; main() owns the single rollback boundary. If either
// build or the full `node --check` sweep over dist/ (dot-prefixed staging and
// backup entries are skipped) fails, the host and client artifacts are restored
// from their backups, staging files are removed, and the process exits non-zero.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const SRC_ROOT = join(REPO_ROOT, 'src')
const SRC_HOST = join(SRC_ROOT, 'host')
const SRC_CLIENT_ENTRY = join(SRC_ROOT, 'client', 'index.ts')
const DIST_DIR = join(REPO_ROOT, 'dist')
const OUT_LIB = join(DIST_DIR, 'lib')
const TEMP_HOST = join(DIST_DIR, '.host-build-tmp')
const BACKUP_HOST = join(DIST_DIR, '.host-build-old')
const CLIENT_OUT = join(DIST_DIR, 'client.js')
const CLIENT_TEMP = join(DIST_DIR, '.client-build-tmp.js')
const CLIENT_BACKUP = join(DIST_DIR, '.client-build-old.js')
const CHECK_SYNTAX = join(REPO_ROOT, 'scripts', 'check-syntax.mjs')
const MODULE_ID = '@sirnple/dsh-provider-hub'
const CLIENT_EXTERNALS = ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives']

/** Host swap journal used to restore dist/lib and dist/*.js on failure. */
let hostSwap = null

/** Client swap journal used to restore dist/client.js on failure. */
let clientSwap = null

/** @param {string} dir */
function collectTypeScript(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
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
    if (entry.name.startsWith('.')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectResources(full))
    else if (entry.isFile() && entry.name.endsWith('.json')) out.push(full)
  }
  return out
}

/** Names of the top-level src/host/*.ts entry files, without extensions. */
function topLevelEntryNames() {
  return readdirSync(SRC_HOST, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts'))
    .map((entry) => entry.name.slice(0, -3))
    .sort()
}

/** @param {unknown} error */
function describeError(error) {
  return error instanceof Error ? error.message : String(error)
}

/** True only when scripts/build.mjs is executed directly, not when a test imports it. */
function isMainModule() {
  if (!process.argv[1]) return false
  const entry = resolve(process.argv[1])
  const self = fileURLToPath(import.meta.url)
  return process.platform === 'win32' ? entry.toLowerCase() === self.toLowerCase() : entry === self
}

/**
 * Recover from a host swap interrupted after artifacts moved into backupDir.
 * Each backed-up entry whose shipped path is missing is renamed back into
 * distDir; entries whose shipped path still exists are stale duplicates that
 * are discarded together with the remaining backupDir.
 * @param {string} distDir
 * @param {string} backupDir
 * @returns {{ recovered: number, removed: boolean }}
 */
export function recoverStaleHostBackup(distDir = DIST_DIR, backupDir = BACKUP_HOST) {
  if (!existsSync(backupDir)) return { recovered: 0, removed: false }
  const restored = []
  for (const entry of readdirSync(backupDir, { withFileTypes: true })) {
    const target = join(distDir, entry.name)
    if (existsSync(target)) continue
    renameSync(join(backupDir, entry.name), target)
    restored.push(entry.name)
  }
  rmSync(backupDir, { recursive: true, force: true })
  if (restored.length > 0) {
    console.log(`[build] recovered ${restored.length} stale host artifact(s) from ${backupDir} into ${distDir}: ${restored.sort().join(', ')}`)
  }
  console.log(`[build] removed stale host backup ${backupDir}`)
  return { recovered: restored.length, removed: true }
}

/**
 * Recover from a client swap interrupted between its two renames. Restore the
 * backup when dist/client.js is missing; otherwise discard the stale backup
 * without touching the shipped bundle.
 * @param {string} clientOut
 * @param {string} clientBackup
 * @returns {{ recovered: boolean, removed: boolean }}
 */
export function recoverStaleClientBackup(clientOut = CLIENT_OUT, clientBackup = CLIENT_BACKUP) {
  if (!existsSync(clientBackup)) return { recovered: false, removed: false }
  if (!existsSync(clientOut)) {
    renameSync(clientBackup, clientOut)
    console.log(`[build] recovered stale client backup ${clientBackup} -> ${clientOut}`)
    return { recovered: true, removed: false }
  }
  rmSync(clientBackup, { force: true })
  console.log(`[build] removed stale client backup ${clientBackup}`)
  return { recovered: false, removed: true }
}

/**
 * Every non-hidden top-level dist/*.js (client.js excluded) must come from
 * exactly one src/host/<name>.ts; no stray hand-written or orphan artifact may
 * remain in the dist root.
 */
function assertHostOwnership() {
  const expected = topLevelEntryNames()
  const actual = readdirSync(DIST_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js') && !entry.name.startsWith('.') && entry.name !== 'client.js')
    .map((entry) => entry.name.slice(0, -3))
    .sort()
  const stray = actual.filter((name) => !expected.includes(name))
  const missing = expected.filter((name) => !actual.includes(name))
  if (stray.length > 0 || missing.length > 0) {
    throw new Error(
      `dist/ root JS ownership mismatch: stray=[${stray.join(', ')}] missing=[${missing.join(', ')}] `
      + `(expected ${expected.length} entry file(s) from src/host/*.ts)`,
    )
  }
  console.log(`[build] dist/ root owns ${actual.length} compiled entry file(s) from src/host/*.ts`)
}

/** Restore the previous dist/lib and top-level dist/*.js from the backup. */
function rollbackHost() {
  const state = hostSwap
  if (state === null) return
  hostSwap = null
  let restored = false
  try {
    for (const entry of state.topLevel) {
      const target = join(DIST_DIR, `${entry.name}.js`)
      if (entry.placed) rmSync(target, { force: true })
      if (entry.backedUp) {
        renameSync(join(BACKUP_HOST, `${entry.name}.js`), target)
        restored = true
      }
    }
    if (state.libPlaced) rmSync(OUT_LIB, { recursive: true, force: true })
    if (state.libBackedUp) {
      renameSync(join(BACKUP_HOST, 'lib'), OUT_LIB)
      restored = true
    }
    rmSync(BACKUP_HOST, { recursive: true, force: true })
    if (restored) console.error('[build] restored dist/lib and dist/*.js from backup')
    else console.error('[build] discarded new host artifacts (no previous backup to restore)')
  } catch (error) {
    console.error(`[build] failed to restore host artifacts from backup: ${describeError(error)}`)
  }
}

/** Restore the previous dist/client.js from the backup and drop staging files. */
function rollbackClient() {
  const state = clientSwap
  clientSwap = null
  try {
    if (state !== null) {
      if (state.placed) rmSync(CLIENT_OUT, { force: true })
      if (state.backedUp) {
        renameSync(CLIENT_BACKUP, CLIENT_OUT)
        console.error('[build] restored dist/client.js from backup')
      } else if (state.placed) {
        console.error('[build] discarded new dist/client.js (no previous bundle to restore)')
      }
    }
  } catch (error) {
    console.error(`[build] failed to restore dist/client.js from backup: ${describeError(error)}`)
  } finally {
    rmSync(CLIENT_TEMP, { force: true })
  }
}

/** Compile every src/host module and swap the staged tree into dist/. */
async function buildHost() {
  if (!existsSync(SRC_HOST)) throw new Error('src/host/ does not exist')
  const entryPoints = collectTypeScript(SRC_HOST).sort()
  if (entryPoints.length === 0) throw new Error('no TypeScript sources found under src/host')
  const entryNames = topLevelEntryNames()
  if (entryNames.length === 0) throw new Error('no top-level TypeScript entries found under src/host')

  // A fresh clone has no dist/ directory; create it before staging so a cold
  // `npm run build`, `--host` or `--client` works without a prior mkdir.
  mkdirSync(DIST_DIR, { recursive: true })

  // Start from an empty staging tree so a moved or deleted source cannot leave an
  // orphaned artifact in the swap result.
  rmSync(TEMP_HOST, { recursive: true, force: true })
  mkdirSync(TEMP_HOST, { recursive: true })

  let result
  try {
    result = await build({
      entryPoints,
      outbase: SRC_HOST,
      outdir: TEMP_HOST,
      format: 'esm',
      platform: 'node',
      target: 'node22',
      bundle: false,
      sourcemap: false,
      logLevel: 'silent',
    })
  } catch (error) {
    throw new Error(`esbuild failed: ${describeError(error)}`, { cause: error })
  }
  if (result.errors.length > 0) {
    throw new Error(`esbuild reported ${result.errors.length} error(s): ${result.errors.map((error) => error.text).join('; ')}`)
  }
  for (const entry of entryPoints) {
    const outFile = relative(SRC_HOST, entry).replaceAll('\\', '/').replace(/\.ts$/, '.js')
    console.log(`[build] ${relative(REPO_ROOT, entry).replaceAll('\\', '/')} -> dist/${outFile}`)
  }

  // Copy JSON resources (for example the external locked registry) next to the
  // compiled modules, normalizing CRLF to LF so shipped artifacts stay stable.
  const resourceFiles = collectResources(SRC_HOST).sort()
  for (const resource of resourceFiles) {
    const relativeResource = relative(SRC_HOST, resource).replaceAll('\\', '/')
    const destination = join(TEMP_HOST, relativeResource)
    mkdirSync(dirname(destination), { recursive: true })
    const content = readFileSync(resource, 'utf8').replace(/\r\n?/g, '\n')
    writeFileSync(destination, content, 'utf8')
    console.log(`[build] ${relative(REPO_ROOT, resource).replaceAll('\\', '/')} -> dist/${relativeResource}`)
  }

  // Verify the staged output carries the same top-level entry set as src/host.
  const stagedEntries = readdirSync(TEMP_HOST, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js') && !entry.name.startsWith('.'))
    .map((entry) => entry.name.slice(0, -3))
    .sort()
  if (JSON.stringify(stagedEntries) !== JSON.stringify(entryNames)) {
    throw new Error(`staged host entries ${stagedEntries.join(', ')} do not match src/host entries ${entryNames.join(', ')}`)
  }
  if (!existsSync(join(TEMP_HOST, 'lib'))) {
    throw new Error('staged host output has no lib/ directory')
  }

  // Swap the complete staged tree into place only after every file compiled.
  // Keep the previous lib/ and entry files as a backup until the syntax check
  // passes, so a failed swap or syntax check restores the shipped dist/.
  // A backup left by an interrupted earlier swap is recovered first; it is
  // never deleted while entries it holds are missing from dist/.
  recoverStaleHostBackup()
  mkdirSync(BACKUP_HOST, { recursive: true })
  const state = { libBackedUp: false, libPlaced: false, topLevel: [] }
  hostSwap = state
  try {
    if (existsSync(OUT_LIB)) {
      renameSync(OUT_LIB, join(BACKUP_HOST, 'lib'))
      state.libBackedUp = true
    }
    renameSync(join(TEMP_HOST, 'lib'), OUT_LIB)
    state.libPlaced = true
    for (const name of entryNames) {
      const staged = join(TEMP_HOST, `${name}.js`)
      if (!existsSync(staged)) throw new Error(`missing compiled entry ${name}.js`)
      const target = join(DIST_DIR, `${name}.js`)
      const entry = { name, backedUp: false, placed: false }
      state.topLevel.push(entry)
      if (existsSync(target)) {
        renameSync(target, join(BACKUP_HOST, `${name}.js`))
        entry.backedUp = true
      }
      renameSync(staged, target)
      entry.placed = true
    }
  } catch (error) {
    throw new Error(`host output swap failed: ${describeError(error)}`, { cause: error })
  }
  rmSync(TEMP_HOST, { recursive: true, force: true })

  assertHostOwnership()
  console.log(`[build] compiled ${entryPoints.length} TypeScript file(s) and copied ${resourceFiles.length} JSON resource(s) to dist/`)
}

/** Wrap the CommonJS bundle in the page module-loader contract. */
function wrapClientBundle(bundle) {
  const body = bundle.replace(/\r\n?/g, '\n').replace(/\n+$/, '')
  const header = [
    '/**',
    ' * Browser half of the "Providers" settings page, bundled from src/client/.',
    ' *',
    ' * The first page is a `settings.section` list entry: it reads the profile',
    ' * settings namespaces `provider-accounts` (this bundle\'s own Host Config) and',
    ' * `llm-pi-ai` (the live pi-ai route table), plus write-only credentials, and',
    ' * writes both namespaces through `ctx.remote.settings.mutate`.',
    ' *',
    ' * The second page, "用量与余额 / Usage & balance", is the read-only sibling: it',
    ' * fetches the Host\'s usage ledger and provider balances over two same-origin',
    ' * HTTP routes on the `/api` bridge, polls while mounted, and holds no Remote',
    ' * namespace at all.',
    ' *',
    ' * Built by scripts/build.mjs; edit src/client/ instead of this file.',
    ' */',
    'window.__ModuleLoader__.load({',
    `\tid: '${MODULE_ID}',`,
    '\tfactory(require) {',
    '\t\tconst module = { exports: {} }',
    '\t\tconst exports = module.exports',
    body,
    '\t\treturn { inject: module.exports.inject, apply: module.exports.apply }',
    '\t},',
    '})',
    '',
  ]
  return header.join('\n')
}

/** Bundle src/client/index.ts and atomically replace dist/client.js. */
async function buildClient() {
  if (!existsSync(SRC_CLIENT_ENTRY)) throw new Error('src/client/index.ts does not exist')
  let result
  try {
    result = await build({
      entryPoints: [SRC_CLIENT_ENTRY],
      bundle: true,
      format: 'cjs',
      platform: 'browser',
      target: 'es2022',
      external: CLIENT_EXTERNALS,
      minify: false,
      keepNames: true,
      sourcemap: false,
      charset: 'utf8',
      jsx: 'transform',
      jsxFactory: 'h',
      jsxFragment: 'Fragment',
      write: false,
      logLevel: 'silent',
    })
  } catch (error) {
    throw new Error(`client esbuild failed: ${describeError(error)}`, { cause: error })
  }
  if (result.errors.length > 0) {
    throw new Error(`client esbuild reported ${result.errors.length} error(s): ${result.errors.map((error) => error.text).join('; ')}`)
  }
  if (result.outputFiles === undefined || result.outputFiles.length !== 1) {
    throw new Error('client esbuild produced no single output file')
  }
  for (const warning of result.warnings ?? []) console.warn(`[build] client warning: ${warning.text}`)

  const text = wrapClientBundle(result.outputFiles[0].text)
  // A fresh clone has no dist/ directory; create it before staging the bundle.
  mkdirSync(DIST_DIR, { recursive: true })
  rmSync(CLIENT_TEMP, { force: true })
  writeFileSync(CLIENT_TEMP, text, 'utf8')

  // Windows-safe atomic swap: move the shipped bundle aside, move the new one
  // in, restore the old one when the second rename fails. The backup is kept
  // until the syntax check passes so a bad client bundle can be rolled back.
  // Any backup left by an interrupted earlier swap is recovered first.
  recoverStaleClientBackup()
  const state = { backedUp: false, placed: false }
  clientSwap = state
  try {
    if (existsSync(CLIENT_OUT)) {
      renameSync(CLIENT_OUT, CLIENT_BACKUP)
      state.backedUp = true
    }
    renameSync(CLIENT_TEMP, CLIENT_OUT)
    state.placed = true
  } catch (error) {
    throw new Error(`client output swap failed: ${describeError(error)}`, { cause: error })
  }
  const bytes = Buffer.byteLength(text, 'utf8')
  console.log(`[build] src/client/index.ts -> dist/client.js (${bytes} bytes)`)
}

/**
 * Parse the CLI flags, run the requested builds under one rollback boundary,
 * and clear only the backups this invocation replaced.
 */
async function main() {
  const args = process.argv.slice(2)
  let wantClient = false
  let wantHost = false
  const unknown = []
  for (const arg of args) {
    if (arg === '--client') wantClient = true
    else if (arg === '--host') wantHost = true
    else unknown.push(arg)
  }
  if (unknown.length > 0) {
    console.error(`[build] unknown argument(s): ${unknown.join(' ')} (expected --client, --host, or no argument)`)
    process.exit(1)
  }
  if (!wantClient && !wantHost) {
    wantClient = true
    wantHost = true
  }

  let exitCode = 0
  try {
    if (wantHost) await buildHost()
    if (wantClient) await buildClient()

    const check = spawnSync(process.execPath, [CHECK_SYNTAX], { cwd: REPO_ROOT, stdio: 'inherit' })
    if (check.status !== 0) {
      const error = new Error(`syntax check failed (exit ${check.status ?? 'unknown'})`)
      error.exitCode = check.status ?? 1
      throw error
    }
  } catch (error) {
    rollbackClient()
    rollbackHost()
    rmSync(CLIENT_TEMP, { force: true })
    rmSync(TEMP_HOST, { recursive: true, force: true })
    console.error(`[build] ${describeError(error)}`)
    exitCode = typeof error?.exitCode === 'number' && error.exitCode !== 0 ? error.exitCode : 1
  }
  if (exitCode !== 0) process.exit(exitCode)

  if (wantHost) rmSync(BACKUP_HOST, { recursive: true, force: true })
  if (wantClient) rmSync(CLIENT_BACKUP, { force: true })
  const built = [wantHost ? 'host' : null, wantClient ? 'client' : null].filter(Boolean).join(' + ')
  console.log(`[build] OK: built ${built} and dist/ syntax check passed`)
}

if (isMainModule()) await main()
