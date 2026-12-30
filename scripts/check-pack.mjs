// Pack plugin/ in an isolated temp directory, extract the tarball with Node's
// zlib (no platform `tar` dependency), then verify:
//   1. package.json exports and the required entry files are packed;
//   2. node_modules and lockfiles are not bundled in the tarball;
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
  'failure-classification.js',
  'usage-hooks.js',
  'usage-spool.js',
  'account-leases.js',
  'account-balancer.js',
  'grok-acp-proxy.js',
  'agy-acp-proxy.js',
  'external-acp-proxy.js',
  'external-agents.js',
  'agent-clients.js',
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
  '.': './index.js',
  './agent': './agent-entry.js',
  './client': './client.js',
}
const REQUIRED_FILES = [
  'index.js',
  'agent-entry.js',
  'client.js',
  'grok-acp-proxy.js',
  'agy-acp-proxy.js',
  'external-acp-proxy.js',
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
 * Run `npm pack` without passing paths through a shell. On Windows npm.cmd is
 * a batch wrapper, so spawn node with npm's own JS entry instead: shell:true
 * would let cmd.exe re-parse arguments and break on paths containing spaces.
 */
function packPlugin(workDir) {
  const npmCli = process.env.npm_execpath && process.env.npm_execpath.endsWith('.js')
    ? process.env.npm_execpath
    : join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  if (existsSync(npmCli)) {
    return spawnSync(process.execPath, [npmCli, 'pack', './plugin', '--pack-destination', workDir], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      shell: false,
    })
  }
  if (process.platform === 'win32') {
    throw new Error(`cannot find npm CLI JavaScript entry (tried ${npmCli}); refusing to pass paths through cmd.exe`)
  }
  return spawnSync('npm', ['pack', './plugin', '--pack-destination', workDir], {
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
  const result = packPlugin(workDir)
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
  for (const [key, expected] of Object.entries(EXPECTED_EXPORTS)) {
    const actual = pkg.exports?.[key]
    if (actual !== expected) {
      throw new Error(`package.json exports[${JSON.stringify(key)}] = ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`)
    }
  }
  console.log('[check-pack] exports:', Object.keys(EXPECTED_EXPORTS).join(', '))

  const packedEntries = [...entries.keys()].filter((name) => name.startsWith('package/'))
  const bundledNodeModules = packedEntries.filter((name) => name.startsWith('package/node_modules/'))
  if (bundledNodeModules.length > 0) {
    throw new Error(`tarball must not bundle node_modules: ${bundledNodeModules.slice(0, 3).join(', ')}`)
  }
  const bundledLockfiles = packedEntries.filter((name) => /^package\/(?:package-lock\.json|npm-shrinkwrap\.json)$/.test(name))
  if (bundledLockfiles.length > 0) {
    throw new Error(`tarball must not bundle lockfiles: ${bundledLockfiles.join(', ')}`)
  }
  console.log(`[check-pack] no node_modules or lockfiles in ${packedEntries.length} packed entries`)

  for (const rel of REQUIRED_FILES) {
    if (!entries.has(`package/${rel}`)) throw new Error(`missing packed file: ${rel}`)
  }
  for (const rel of ['lib/clients/locked-registry.json']) {
    if (!entries.has(`package/${rel}`)) throw new Error(`missing packed client resource: ${rel}`)
  }

  const jsEntries = packedEntries.filter((name) => JS_EXTENSIONS.has(extname(name))).sort()
  for (const entryName of jsEntries) {
    const rel = entryName.slice('package/'.length)
    const file = join(extractDir, 'package', rel)
    const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
    if (check.status !== 0) {
      throw new Error(`node --check failed for packed ${rel}: ${check.stderr?.trim() ?? ''}`)
    }
  }
  console.log(`[check-pack] node --check OK for ${jsEntries.length} packed JS file(s) (incl. ${REQUIRED_FILES.length} entry files)`)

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
  console.log(`[check-pack] passed: ${jsEntries.length} JS files, ${referenceCount} relative references, ${OFFLINE_IMPORT_FILES.length} offline imports`)
} catch (error) {
  exitCode = 1
  console.error(`[check-pack] FAIL: ${error instanceof Error ? error.message : String(error)}`)
} finally {
  rmSync(workDir, { recursive: true, force: true })
}
process.exit(exitCode)
