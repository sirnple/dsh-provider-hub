// Build the two shipped halves of the plugin.
//
// Host: compile every host-side TypeScript module under src/host/lib/ into
// plugin/lib/ with esbuild (1:1, no bundling). Output is staged in
// plugin/.lib-build-tmp and only swapped into plugin/lib after every entry
// compiled, so a failed build never truncates the shipped artifacts and
// hand-written plugin/*.js files can never be overwritten.
//
// Client: bundle src/client/index.ts into one CommonJS factory registered with
// window.__ModuleLoader__, written to plugin/client.js through a temp file and
// an atomic rename. React, the DSH UI primitives and the optional react-dom are
// the only externals; everything else is inlined into the bundle.
//
// Flags: --client builds only the browser bundle, --host builds only the host
// modules; with no flag both are built. After the selected builds succeed the
// full `node --check` sweep runs over plugin/.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const SRC_ROOT = join(REPO_ROOT, 'src')
const SRC_HOST = join(SRC_ROOT, 'host')
const SRC_LIB = join(SRC_HOST, 'lib')
const SRC_CLIENT_ENTRY = join(SRC_ROOT, 'client', 'index.ts')
const PLUGIN_DIR = join(REPO_ROOT, 'plugin')
const OUT_ROOT = join(PLUGIN_DIR, 'lib')
const TEMP_ROOT = join(PLUGIN_DIR, '.lib-build-tmp')
const BACKUP_ROOT = join(PLUGIN_DIR, '.lib-build-old')
const CLIENT_OUT = join(PLUGIN_DIR, 'client.js')
const CLIENT_TEMP = join(PLUGIN_DIR, '.client-build-tmp.js')
const CLIENT_BACKUP = join(PLUGIN_DIR, '.client-build-old.js')
const CHECK_SYNTAX = join(REPO_ROOT, 'scripts', 'check-syntax.mjs')
const MODULE_ID = '@sirnple/dsh-provider-hub'
const CLIENT_EXTERNALS = ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives']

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

/** @param {unknown} error */
function describeError(error) {
  return error instanceof Error ? error.message : String(error)
}

/** Compile the host modules and swap the staged tree into plugin/lib. */
async function buildHost() {
  if (!existsSync(SRC_LIB)) {
    console.error('[build] src/host/lib/ does not exist')
    process.exit(1)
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
    console.error(`[build] esbuild failed: ${describeError(error)}`)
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
    console.error(`[build] output swap failed: ${describeError(error)}`)
    process.exit(1)
  }
  rmSync(BACKUP_ROOT, { recursive: true, force: true })
  console.log(`[build] compiled ${entryPoints.length} TypeScript file(s) and copied ${resourceFiles.length} JSON resource(s) to plugin/lib`)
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

/** Bundle src/client/index.ts and atomically replace plugin/client.js. */
async function buildClient() {
  if (!existsSync(SRC_CLIENT_ENTRY)) {
    console.error('[build] src/client/index.ts does not exist')
    process.exit(1)
  }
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
    console.error(`[build] client esbuild failed: ${describeError(error)}`)
    process.exit(1)
  }
  if (result.errors.length > 0) {
    for (const error of result.errors) console.error(`[build] client: ${error.text}`)
    process.exit(1)
  }
  if (result.outputFiles === undefined || result.outputFiles.length !== 1) {
    console.error('[build] client esbuild produced no single output file')
    process.exit(1)
  }
  for (const warning of result.warnings ?? []) console.warn(`[build] client warning: ${warning.text}`)

  const text = wrapClientBundle(result.outputFiles[0].text)
  rmSync(CLIENT_TEMP, { force: true })
  writeFileSync(CLIENT_TEMP, text, 'utf8')

  // Windows-safe atomic swap: move the shipped bundle aside, move the new one
  // in, restore the old one when the second rename fails. The backup is kept
  // until the syntax check passes so a bad client bundle can be rolled back.
  rmSync(CLIENT_BACKUP, { force: true })
  let backedUp = false
  try {
    if (existsSync(CLIENT_OUT)) {
      renameSync(CLIENT_OUT, CLIENT_BACKUP)
      backedUp = true
    }
    renameSync(CLIENT_TEMP, CLIENT_OUT)
  } catch (error) {
    if (backedUp && !existsSync(CLIENT_OUT)) {
      try { renameSync(CLIENT_BACKUP, CLIENT_OUT) } catch {}
    }
    rmSync(CLIENT_TEMP, { force: true })
    console.error(`[build] client output swap failed: ${describeError(error)}`)
    process.exit(1)
  }
  const bytes = Buffer.byteLength(text, 'utf8')
  console.log(`[build] src/client/index.ts -> plugin/client.js (${bytes} bytes)`)
}

if (wantHost) await buildHost()
if (wantClient) await buildClient()

const check = spawnSync(process.execPath, [CHECK_SYNTAX], { cwd: REPO_ROOT, stdio: 'inherit' })
if (check.status !== 0) {
  if (wantClient && existsSync(CLIENT_BACKUP)) {
    try {
      rmSync(CLIENT_OUT, { force: true })
      renameSync(CLIENT_BACKUP, CLIENT_OUT)
      console.error('[build] syntax check failed; restored plugin/client.js from backup')
    } catch (error) {
      console.error(`[build] failed to restore plugin/client.js from backup: ${describeError(error)}`)
    }
  }
  console.error(`[build] syntax check failed (exit ${check.status ?? 'unknown'})`)
  process.exit(check.status ?? 1)
}
rmSync(CLIENT_BACKUP, { force: true })
const built = [wantHost ? 'host' : null, wantClient ? 'client' : null].filter(Boolean).join(' + ')
console.log(`[build] OK: built ${built} and plugin/ syntax check passed`)
