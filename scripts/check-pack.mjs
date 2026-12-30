// Pack the package root in an isolated temp directory, extract the tarball with
// Node's zlib (no platform `tar` dependency), then verify:
//   1. package.json exports and the required entry files are packed;
//   2. node_modules, lockfiles, sources, tests, docs, build staging and
//      non-shipped assets are not bundled in the tarball;
//   3. every packed .js/.mjs/.cjs file passes `node --check`;
//   4. every relative module specifier (static import/export `from`,
//      dynamic `import()`, `new URL(..., import.meta.url)`) resolves to a file
//      that actually exists inside the extracted tarball;
//   5. dependency-free modules load through a real `import(pathToFileURL(...))`
//      while the process runs from the extracted temp directory instead of the
//      repository root.
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import { dirname, extname, join, posix, resolve, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const JS_EXTENSIONS = new Set(['.js', '.mjs', '.cjs'])
const MODULE_EXTENSIONS = new Set(['.js', '.mjs'])
const OFFLINE_IMPORT_FILES = [
  'dist/failure-classification.js',
  'dist/usage-hooks.js',
  'dist/usage-spool.js',
  'dist/account-leases.js',
  'dist/account-balancer.js',
  'dist/grok-acp-proxy.js',
  'dist/agy-acp-proxy.js',
  'dist/external-acp-proxy.js',
  'dist/external-agents.js',
  'dist/agent-clients.js',
]
const RELATIVE_REFERENCE_PATTERNS = [
  // `import ... from './x.js'`, `export ... from './x.js'`, `export * from './x.js'`
  /\bfrom\s*['"](\.\.?\/[^'"]+)['"]/g,
  // `import('./x.js')` / `import("../x.js")`
  /\bimport\s*\(\s*['"](\.\.?\/[^'"]+)['"]\s*\)/g,
  // `new URL('./x', import.meta.url)`
  /\bnew\s+URL\s*\(\s*['"](\.\.?\/[^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g,
]

const EXPECTED_EXPORTS = {
  '.': './dist/index.js',
  './agent': './dist/agent-entry.js',
  './client': './dist/client.js',
}
const REQUIRED_FILES = [
  'dist/index.js',
  'dist/agent-entry.js',
  'dist/client.js',
  'dist/grok-acp-proxy.js',
  'dist/agy-acp-proxy.js',
  'dist/external-acp-proxy.js',
  'dist/lib/clients/locked-registry.json',
  'provider-catalog.json',
  'cordis.patch.yml',
  'locale/en.json',
  'locale/zh.json',
  'PLUGIN_GUIDE.md',
  'icon.svg',
  'assets/icon-180.png',
  'screenshots.json',
]
// The packed tarball carries exactly 67 entries: 51 compiled JS files, the
// copied locked registry JSON, package.json, the auto-included LICENSE and the
// 13 whitelisted static files (including PLUGIN_GUIDE.md).
const EXPECTED_PACKED_ENTRIES = 67
const EXPECTED_PACKED_JS_FILES = 51
// Paths under package/ that must never be packed. Directories end with '/';
// the build staging prefixes catch .host-build-tmp/, .host-build-old/ and
// .client-build-*.js backups under dist/.
const FORBIDDEN_PACKED_PREFIXES = [
  'package/src/',
  'package/tests/',
  'package/scripts/',
  'package/docs/',
  'package/plugin/',
  'package/node_modules/',
  'package/dist/.host-build-',
  'package/dist/.client-build-',
]
const FORBIDDEN_PACKED_FILES = [
  'package/package-lock.json',
  'package/npm-shrinkwrap.json',
  'package/tsconfig.json',
  'package/assets/icon-512.png',
]

/** Extract an npm tarball buffer into `destDir` (tar entries are package/...). */
function extractTarGz(tgzBuffer, destDir) {
  const tar = gunzipSync(tgzBuffer)
  const extractRoot = resolve(destDir)
  let offset = 0
  const entries = new Map()
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    let empty = true
    for (const byte of header) {
      if (byte !== 0) { empty = false; break }
    }
    if (empty) break
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '')
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/s, '')
    const sizeText = header.subarray(124, 136).toString('utf8').replace(/\0.*$/s, '').trim()
    const size = parseInt(sizeText || '0', 8)
    const typeflag = String.fromCharCode(header[156] || 48)
    const fullName = prefix ? `${prefix}/${name}` : name
    const dataStart = offset + 512
    if (fullName && (typeflag === '0' || typeflag === '\0')) {
      const target = resolve(extractRoot, fullName)
      if (target !== extractRoot && !target.startsWith(extractRoot + sep)) {
        throw new Error(`tarball entry escapes destination: ${fullName}`)
      }
      const data = tar.subarray(dataStart, dataStart + size)
      entries.set(fullName, data)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, data)
    }
    offset = dataStart + Math.ceil(size / 512) * 512
  }
  return entries
}

/**
 * Run `npm pack .` without passing paths through a shell. On Windows npm.cmd is
 * a batch wrapper, so spawn node with npm's own JS entry instead: shell:true
 * would let cmd.exe re-parse arguments and break on paths containing spaces.
 */
function packPackage(workDir) {
  const npmCli = process.env.npm_execpath && process.env.npm_execpath.endsWith('.js')
    ? process.env.npm_execpath
    : join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  if (existsSync(npmCli)) {
    return spawnSync(process.execPath, [npmCli, 'pack', '.', '--pack-destination', workDir], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      shell: false,
    })
  }
  if (process.platform === 'win32') {
    throw new Error(`cannot find npm CLI JavaScript entry (tried ${npmCli}); refusing to pass paths through cmd.exe`)
  }
  return spawnSync('npm', ['pack', '.', '--pack-destination', workDir], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    shell: false,
  })
}

/** Strip query/hash and resolve a relative specifier against a packed module. */
function resolveRelativeTarget(moduleEntry, specifier) {
  const clean = specifier.replace(/[?#].*$/s, '')
  return posix.normalize(posix.join(posix.dirname(moduleEntry), clean))
}

/** Collect relative references from one module's source text. */
function collectRelativeReferences(entryName, source) {
  const refs = []
  for (const pattern of RELATIVE_REFERENCE_PATTERNS) {
    pattern.lastIndex = 0
    for (const match of source.matchAll(pattern)) {
      refs.push({ specifier: match[1], target: resolveRelativeTarget(entryName, match[1]) })
    }
  }
  return refs
}

const workDir = mkdtempSync(join(tmpdir(), 'dsh-provider-hub-pack-'))
let exitCode = 0
try {
  const result = packPackage(workDir)
  if (result.status !== 0) {
    console.error(result.stdout?.trim())
    console.error(result.stderr?.trim())
    throw new Error(`npm pack failed with exit ${result.status ?? 'unknown'}`)
  }
  const tarballs = readdirSync(workDir).filter((name) => name.endsWith('.tgz'))
  if (tarballs.length !== 1) throw new Error(`expected exactly one tarball, found ${tarballs.length}`)
  const tarball = join(workDir, tarballs[0])
  console.log(`[check-pack] packed ${tarballs[0]}`)

  const extractDir = join(workDir, 'extract')
  const entries = extractTarGz(readFileSync(tarball), extractDir)
  const packedManifest = entries.get('package/package.json')
  if (!packedManifest) throw new Error('packed tarball has no package/package.json')
  const pkg = JSON.parse(packedManifest.toString('utf8'))
  if (pkg.name !== '@sirnple/dsh-provider-hub') throw new Error(`packed package name is ${JSON.stringify(pkg.name)}`)
  for (const [key, expected] of Object.entries(EXPECTED_EXPORTS)) {
    const actual = pkg.exports?.[key]
    if (actual !== expected) {
      throw new Error(`package.json exports[${JSON.stringify(key)}] = ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`)
    }
  }
  console.log('[check-pack] exports:', Object.keys(EXPECTED_EXPORTS).join(', '))

  const packedEntries = [...entries.keys()].filter((name) => name.startsWith('package/'))
  if (packedEntries.length !== EXPECTED_PACKED_ENTRIES) {
    throw new Error(`expected ${EXPECTED_PACKED_ENTRIES} packed entries, found ${packedEntries.length}`)
  }
  const leaked = packedEntries.filter((name) => (
    FORBIDDEN_PACKED_PREFIXES.some((prefix) => name.startsWith(prefix)) || FORBIDDEN_PACKED_FILES.includes(name)
  ))
  if (leaked.length > 0) {
    throw new Error(`tarball leaks files that must stay out of the package: ${leaked.sort().slice(0, 8).join(', ')}`)
  }
  console.log(`[check-pack] no source, tests, docs, plugin/, node_modules, lockfiles, tsconfig, staging or icon-512 leaks in ${packedEntries.length} packed entries`)

  for (const rel of REQUIRED_FILES) {
    if (!entries.has(`package/${rel}`)) throw new Error(`missing packed file: ${rel}`)
  }
  console.log(`[check-pack] ${REQUIRED_FILES.length} required files present (incl. PLUGIN_GUIDE.md and dist/lib/clients/locked-registry.json)`)

  const jsEntries = packedEntries.filter((name) => JS_EXTENSIONS.has(extname(name))).sort()
  if (jsEntries.length !== EXPECTED_PACKED_JS_FILES) {
    throw new Error(`expected ${EXPECTED_PACKED_JS_FILES} packed JS files, found ${jsEntries.length}`)
  }
  for (const entryName of jsEntries) {
    const rel = entryName.slice('package/'.length)
    const file = join(extractDir, 'package', rel)
    const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
    if (check.status !== 0) {
      throw new Error(`node --check failed for packed ${rel}: ${check.stderr?.trim() ?? ''}`)
    }
  }
  console.log(`[check-pack] node --check OK for ${jsEntries.length} packed JS file(s)`)

  const moduleEntries = packedEntries.filter((name) => MODULE_EXTENSIONS.has(extname(name))).sort()
  let referenceCount = 0
  const missingTargets = []
  for (const entryName of moduleEntries) {
    const source = entries.get(entryName).toString('utf8')
    for (const ref of collectRelativeReferences(entryName, source)) {
      referenceCount += 1
      // A trailing-slash URL refers to a directory; it exists when the tarball
      // carries at least one file below it.
      const directoryTarget = ref.target.endsWith('/')
        && packedEntries.some((name) => name.startsWith(ref.target))
      if (!entries.has(ref.target) && !directoryTarget) {
        missingTargets.push(`${entryName.slice('package/'.length)} -> ${ref.specifier}`)
      }
    }
  }
  if (missingTargets.length > 0) {
    throw new Error(`relative import closure is incomplete in packed tarball: ${missingTargets.join('; ')}`)
  }
  console.log(`[check-pack] ${referenceCount} relative reference(s) in ${moduleEntries.length} module(s) resolve inside the tarball`)

  const originalCwd = process.cwd()
  process.chdir(workDir)
  try {
    for (const rel of OFFLINE_IMPORT_FILES) {
      const file = join(extractDir, 'package', rel)
      if (!existsSync(file)) throw new Error(`missing offline-loadable packed module: ${rel}`)
      await import(pathToFileURL(file).href)
      console.log(`[check-pack] import OK ${rel} (cwd=${workDir})`)
    }
  } finally {
    process.chdir(originalCwd)
  }
  console.log(`[check-pack] passed: ${packedEntries.length} packed entries, ${jsEntries.length} JS files, ${referenceCount} relative references, ${OFFLINE_IMPORT_FILES.length} offline imports`)
} catch (error) {
  exitCode = 1
  console.error(`[check-pack] FAIL: ${error instanceof Error ? error.message : String(error)}`)
} finally {
  rmSync(workDir, { recursive: true, force: true })
}
process.exit(exitCode)
