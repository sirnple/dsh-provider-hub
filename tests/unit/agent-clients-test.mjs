#!/usr/bin/env node
/**
 * Zero-network, temp-isolated regression suite for the managed Agent CLI
 * installer (`dist/agent-clients.js`) and its launch/route integrations in
 * `dist/external-agents.js` and `dist/grok-agent.js`.
 *
 * Run: node scratch/agent-clients-test.mjs
 *
 * All downloads use injected `fetchImpl` responses, npm runs through injected
 * `npmRunner` callbacks, and every filesystem effect is rooted in one
 * mkdtemp() directory removed in finally. System-CLI probes are isolated with
 * per-test PATH/LOCALAPPDATA/APPDATA/GROK_HOME temp directories and injected
 * `probeSystemVersion` callbacks.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import * as clients from '../../dist/agent-clients.js'
import {
  buildManagedGrokNodeUpstreamConfig,
  grokSpawnSpec,
  resolveGrokCommand,
  resolveGrokLaunch,
  apply as applyGrokAgent,
} from '../../dist/grok-agent.js'
import { externalAgentSpec, resolveExternalAgentLaunch } from '../../dist/external-agents.js'
import { resolveAgy } from '../../dist/google-agent.js'

const {
  MANAGED_CLIENT_IDS,
  EXTERNAL_CLIENT_ONLY_IDS,
  CLIENT_PROVIDER_IDS,
  FORBIDDEN_CLIENT_PROVIDER_IDS,
  CLIENT_SOURCE_PREFERENCES,
  MAX_DOWNLOAD_BYTES,
  DEFAULT_DOWNLOAD_TIMEOUT_MS,
  MAX_REDIRECTS,
  DEFAULT_PROBE_TIMEOUT_MS,
  MAX_SYSTEM_VERSION_CACHE,
  GROK_INSTALL_HOME_DIR,
  AGENT_CLIENT_SPECS,
  AgentClientError,
  clientsRoot,
  clientDir,
  clientStatePath,
  defaultClientState,
  loadClientState,
  saveClientState,
  getClientSourcePreference,
  platformKeyFor,
  loadAdapterRegistry,
  resolveClientCatalog,
  resolveManagedClientLaunch,
  probeExecutableVersion,
  probeExecutableVersionAsync,
  clearClientSystemVersionCache,
  resolveNpmInvocation,
  validateDownloadUrl,
  allowedDownloadHosts,
  detectArchiveKind,
  normalizeArchiveEntryName,
  validateArchiveEntryNames,
  parseZipArchiveEntries,
  parseTarGzArchiveEntries,
  extractArchiveSafely,
  downloadOfficialFile,
  cleanupStaleClientStaging,
  retryPendingCleanup,
  getAgentClientStatus,
  listAgentClientsStatus,
  getAgentClientJobs,
  getAgentClientJob,
  waitForAgentClientJob,
  handleAgentClientAction,
} = clients

const HOST_PLATFORM = process.platform
const HOST_ARCH = process.arch
const HOST_PLATFORM_KEY = platformKeyFor(HOST_PLATFORM, HOST_ARCH)
const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))

let passed = 0
let failed = 0
const sections = []
const evidence = {}

function eq(actual, expected, message) {
  assert.deepStrictEqual(actual, expected, message)
  passed += 1
}
function same(actual, expected, message) {
  assert.strictEqual(actual, expected, message)
  passed += 1
}
function ok(value, message) {
  assert.ok(value, message)
  passed += 1
}
function notOk(value, message) {
  assert.ok(!value, message)
  passed += 1
}
function includes(haystack, needle, message) {
  const text = String(haystack)
  assert.ok(text.includes(needle), message ?? `expected ${JSON.stringify(text.slice(0, 300))} to include ${JSON.stringify(needle)}`)
  passed += 1
}
function excludes(haystack, needle, message) {
  const text = String(haystack)
  assert.ok(!text.includes(needle), message ?? `expected output not to contain ${JSON.stringify(needle)}; got ${JSON.stringify(text.slice(0, 300))}`)
  passed += 1
}
function throwsCode(fn, code, status, message) {
  assert.throws(fn, (error) => {
    ok(error instanceof AgentClientError, `${message ?? ''}: throws AgentClientError, got ${error?.name ?? error}`)
    if (status !== undefined) same(error.status, status, `${message ?? ''}: status`)
    same(error.code, code, `${message ?? ''}: code`)
    return true
  })
}
function rejectsCode(promise, code, status, message) {
  return assert.rejects(promise, (error) => {
    ok(error instanceof AgentClientError, `${message ?? ''}: rejects with AgentClientError, got ${error?.name ?? error}`)
    if (status !== undefined) same(error.status, status, `${message ?? ''}: status`)
    same(error.code, code, `${message ?? ''}: code`)
    return true
  })
}

async function runSection(name, fn) {
  const before = passed
  try {
    await fn()
  } catch (error) {
    failed += 1
    console.error(`FAIL  ${name} (after ${passed - before} assertions)`)
    throw error
  }
  sections.push({ name, count: passed - before })
  console.log(`PASS  ${name} (${passed - before} assertions)`)
}

async function waitForCondition(predicate, { timeoutMs = 8000, intervalMs = 15, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await predicate()
    if (value) return value
    await sleep(intervalMs)
  }
  throw new Error(`timed out waiting for ${label}`)
}

const sha256Hex = (buffer) => createHash('sha256').update(buffer).digest('hex')
const sha512Hex = (buffer) => createHash('sha512').update(buffer).digest('hex')
const copyBuffer = (value) => Buffer.from(value)

// ---------------------------------------------------------------------------
// Temp sandbox + per-zone environment
// ---------------------------------------------------------------------------
const ROOT = mkdtempSync(join(tmpdir(), 'dsh-provider-hub-agent-clients-'))
mkdirSync(ROOT, { recursive: true })
const ZONES = join(ROOT, 'zones')
mkdirSync(ZONES, { recursive: true })

function makeZone(name) {
  const zone = join(ZONES, name)
  const env = {
    DSH_HOME: join(zone, 'dsh-home'),
    GROK_HOME: join(zone, 'grok-home'),
    PATH: join(zone, 'bin'),
    Path: join(zone, 'bin'),
    LOCALAPPDATA: join(zone, 'localappdata'),
    APPDATA: join(zone, 'appdata'),
    HOME: join(zone, 'user-home'),
    USERPROFILE: join(zone, 'user-home'),
  }
  for (const dir of [env.DSH_HOME, env.GROK_HOME, env.PATH, env.LOCALAPPDATA, env.APPDATA, env.HOME]) {
    mkdirSync(dir, { recursive: true })
  }
  return env
}

function writeSystemExecutable(env, command, content = 'system cli placeholder\n', platform = HOST_PLATFORM) {
  const fileName = platform === 'win32' ? `${command}.exe` : command
  const file = join(env.PATH, fileName)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
  return file
}

function writeGrokSystemExecutable(env, content = 'grok system cli\n') {
  const fileName = HOST_PLATFORM === 'win32' ? 'grok.exe' : 'grok'
  const file = join(env.GROK_HOME, 'bin', fileName)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
  return file
}

// ---------------------------------------------------------------------------
// Deterministic ZIP / tar.gz / HTTP builders (no external tools, no network)
// ---------------------------------------------------------------------------
const ZIP_LOCAL_SIGNATURE = 0x04034b50
const ZIP_CENTRAL_SIGNATURE = 0x02014b50
const ZIP_DESCRIPTOR_SIGNATURE = 0x08074b50
const ZIP_EOCD_SIGNATURE = 0x06054b50

/**
 * Build a small valid ZIP archive. Entries are stored (method 0) and may carry
 * Unix modes, bit-3 data descriptors (LFH zero sizes) and ZIP64 extra field
 * 0x0001 (saturated CD sizes/local offset).
 */
function buildZip(entries) {
  const localChunks = []
  const centralChunks = []
  let offset = 0
  for (const entry of entries) {
    const name = String(entry.name)
    const nameBytes = Buffer.from(name, 'utf8')
    const data = copyBuffer(entry.data ?? '')
    const isDir = entry.type === 'dir' || name.endsWith('/') || name.endsWith('\\')
    const mode = entry.mode ?? (entry.type === 'symlink' ? 0o120777 : isDir ? 0o040755 : 0o100644)
    const descriptor = entry.descriptor === true
    const zip64 = entry.zip64 === true
    const flags = (descriptor ? 0x0008 : 0) | (entry.encrypted ? 0x0001 : 0)

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(ZIP_LOCAL_SIGNATURE, 0)
    localHeader.writeUInt16LE(20, 4)
    localHeader.writeUInt16LE(flags, 6)
    localHeader.writeUInt16LE(0, 8) // stored
    localHeader.writeUInt16LE(0, 10)
    localHeader.writeUInt16LE(0, 12)
    localHeader.writeUInt32LE(0, 14) // crc (not checked by parser)
    localHeader.writeUInt32LE(descriptor ? 0 : data.length, 18)
    localHeader.writeUInt32LE(descriptor ? 0 : data.length, 22)
    localHeader.writeUInt16LE(nameBytes.length, 26)
    localHeader.writeUInt16LE(0, 28)
    localChunks.push(localHeader, nameBytes, data)
    let localSize = 30 + nameBytes.length + data.length
    if (descriptor) {
      const desc = Buffer.alloc(16)
      desc.writeUInt32LE(ZIP_DESCRIPTOR_SIGNATURE, 0)
      desc.writeUInt32LE(0, 4)
      desc.writeUInt32LE(data.length, 8)
      desc.writeUInt32LE(data.length, 12)
      localChunks.push(desc)
      localSize += 16
    }

    let extra = Buffer.alloc(0)
    let cdCompressed = data.length
    let cdUncompressed = data.length
    let cdOffset = offset
    if (zip64) {
      extra = Buffer.alloc(4 + 24)
      extra.writeUInt16LE(0x0001, 0)
      extra.writeUInt16LE(24, 2)
      extra.writeBigUInt64LE(BigInt(data.length), 4)
      extra.writeBigUInt64LE(BigInt(data.length), 12)
      extra.writeBigUInt64LE(BigInt(offset), 20)
      cdCompressed = 0xffffffff
      cdUncompressed = 0xffffffff
      cdOffset = 0xffffffff
    }

    const central = Buffer.alloc(46)
    central.writeUInt32LE(ZIP_CENTRAL_SIGNATURE, 0)
    central.writeUInt16LE((3 << 8) | 20, 4) // made by Unix
    central.writeUInt16LE(zip64 ? 45 : 20, 6)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0, 14)
    central.writeUInt32LE(0, 16)
    central.writeUInt32LE(cdCompressed, 20)
    central.writeUInt32LE(cdUncompressed, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt16LE(extra.length, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE((((mode & 0xffff) << 16) | 0) >>> 0, 38)
    central.writeUInt32LE(cdOffset, 42)
    centralChunks.push(central, nameBytes, extra)
    offset += localSize
  }
  const centralDirectory = Buffer.concat(centralChunks)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(ZIP_EOCD_SIGNATURE, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDirectory.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)
  return Buffer.concat([...localChunks, centralDirectory, eocd])
}

function tarOctal(value, length) {
  return `${Math.max(0, Math.trunc(value)).toString(8).padStart(length - 1, '0')}\0`
}

/** Build a ustar/GNU tar stream compressed with gzip. */
function buildTarGz(entries) {
  const chunks = []
  for (const entry of entries) {
    const name = String(entry.name)
    const data = entry.type === undefined || entry.type === 'file' ? copyBuffer(entry.data ?? '') : Buffer.alloc(0)
    const header = Buffer.alloc(512)
    header.write(name, 0, 100, 'utf8')
    header.write(tarOctal(entry.mode ?? (entry.type === 'dir' ? 0o755 : 0o644), 8), 100, 8, 'ascii')
    header.write(tarOctal(0, 8), 108, 8, 'ascii')
    header.write(tarOctal(0, 8), 116, 8, 'ascii')
    header.write(tarOctal(data.length, 12), 124, 12, 'ascii')
    header.write(tarOctal(0, 12), 136, 12, 'ascii')
    header.fill(0x20, 148, 156)
    const typeChar = entry.type === 'dir' ? '5' : entry.type === 'symlink' ? '2' : entry.type === 'hardlink' ? '1' : entry.type === 'char' ? '3' : entry.type === 'fifo' ? '6' : '0'
    header[156] = typeChar.charCodeAt(0)
    if (typeof entry.linkname === 'string') header.write(entry.linkname, 157, 100, 'utf8')
    header.write('ustar\0', 257, 6, 'ascii')
    header.write('00', 263, 2, 'ascii')
    let sum = 0
    for (const byte of header) sum += byte
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
    chunks.push(header)
    if (data.length > 0) {
      chunks.push(data)
      const remainder = data.length % 512
      if (remainder !== 0) chunks.push(Buffer.alloc(512 - remainder))
    }
  }
  chunks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(chunks))
}

// ---------------------------------------------------------------------------
// Shared mocks
// ---------------------------------------------------------------------------
function fakeNpmRunnerFactory(options = {}) {
  const calls = []
  const runner = async (request) => {
    calls.push({
      spec: request.spec,
      prefix: request.prefix,
      providerId: request.providerId,
      packageName: request.packageName,
      requestedVersion: request.requestedVersion,
      args: [...(request.args ?? [])],
      env: { ...(request.env ?? {}) },
      platform: request.platform,
      execPath: request.execPath,
    })
    if (typeof options.onRequest === 'function') await options.onRequest(request)
    const version = options.versionFor
      ? options.versionFor(request)
      : request.requestedVersion === 'latest'
        ? options.latestVersion ?? '9.9.9'
        : request.requestedVersion
    const packageName = request.packageName
    const pkgDir = join(request.prefix, 'node_modules', ...packageName.split('/'))
    const binDir = join(pkgDir, 'bin')
    mkdirSync(binDir, { recursive: true })
    const binName = options.binName ?? AGENT_CLIENT_SPECS[request.providerId]?.binNames[0] ?? 'cli'
    const binRelative = options.entryRelative ?? 'bin/cli.js'
    const binPath = join(pkgDir, ...binRelative.split('/'))
    mkdirSync(dirname(binPath), { recursive: true })
    writeFileSync(binPath, options.entryContent ?? `#!/usr/bin/env node\nconsole.log(${JSON.stringify(`${packageName}@${version}`)})\n`)
    writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: packageName, version, bin: { [binName]: binRelative } }, null, 2))
    if (options.grokPostinstall === true && request.providerId === 'grok-build') {
      const exe = join(request.prefix, GROK_INSTALL_HOME_DIR, 'bin', 'grok.exe')
      mkdirSync(dirname(exe), { recursive: true })
      writeFileSync(exe, 'fake grok postinstall executable\n')
    }
    if (typeof options.afterWrite === 'function') await options.afterWrite(request)
  }
  runner.calls = calls
  return runner
}

function bytesResponse(bytes, extra = {}) {
  const buffer = copyBuffer(bytes)
  return new Response(buffer, {
    status: extra.status ?? 200,
    headers: { 'content-length': String(buffer.length), ...(extra.headers ?? {}) },
  })
}

function fakeFetch(routes) {
  const calls = []
  const fn = async (url, init = {}) => {
    const key = String(url)
    calls.push({ url: key, redirect: init.redirect, signal: init.signal })
    const route = typeof routes === 'function' ? routes : routes[key] ?? routes['*']
    if (route === undefined) return new Response('not found', { status: 404, headers: { 'content-length': '9' } })
    if (typeof route === 'function') return route(url, init)
    if (route instanceof Uint8Array) return bytesResponse(route)
    if (typeof route === 'string') return new Response(route, { status: 200, headers: { 'content-length': String(Buffer.byteLength(route)) } })
    return route
  }
  fn.calls = calls
  return fn
}

function makeZipArchive(providerId, archiveUrl, sha, entries) {
  const buffer = buildZip(entries)
  return {
    buffer,
    sha: sha ?? sha256Hex(buffer),
    entry: {
      pkg: {
        version: '1.0.0',
        distribution: {
          binary: {
            [HOST_PLATFORM_KEY]: { archive: archiveUrl, ...(sha === null ? {} : { sha256: sha ?? sha256Hex(buffer) }), cmd: './bin/tool', args: ['--acp'] },
          },
        },
      },
    },
  }
}

const sha = (buffer) => sha256Hex(buffer)

// ===========================================================================
// Test sections
// ===========================================================================
const EXPECTED_LOCKED_VERSIONS = {
  'google-ai-plan': '1.6.4',
  'grok-build': '1.0.90',
  'github-copilot': '1.0.114',
  codebuddy: '2.185.0',
  kiro: '3.0.0',
  devin: '3000.14.30821',
  qoder: '1.1.92',
  auggie: '0.37.0',
  amp: '0.13.0',
  'factory-droid': '1.14.0',
  junie: '4100.5.0',
  'muse-code': '1.4.14',
}
const EXPECTED_NPM_PACKAGES = {
  'grok-build': '@xai-official/grok',
  'github-copilot': '@github/copilot',
  codebuddy: '@tencent-ai/codebuddy-code',
  qoder: '@qoder-ai/qodercli',
  auggie: '@augmentcode/auggie',
  'factory-droid': 'droid',
}
const EXPECTED_REGISTRY_IDS = {
  'google-ai-plan': 'antigravity-acp',
  'grok-build': 'grok-build',
  'github-copilot': 'github-copilot-cli',
  codebuddy: 'codebuddy-code',
  kiro: 'kiro',
  devin: 'devin',
  qoder: 'qoder',
  auggie: 'auggie',
  amp: 'amp-acp',
  'factory-droid': 'factory-droid',
  junie: 'junie',
  'muse-code': 'muse-code',
}

async function main() {
  // =========================================================================
  // 1. Catalog, platform resolution, validation errors, state helpers
  // =========================================================================
  await runSection('1. Catalog/platform resolution, validation errors and client state', async () => {
    same(MANAGED_CLIENT_IDS.length, 12)
    eq([...MANAGED_CLIENT_IDS], [
      'google-ai-plan', 'grok-build', 'github-copilot', 'codebuddy', 'kiro', 'devin', 'qoder',
      'auggie', 'amp', 'factory-droid', 'junie', 'muse-code',
    ])
    eq([...EXTERNAL_CLIENT_ONLY_IDS], [])
    eq([...CLIENT_PROVIDER_IDS], [...MANAGED_CLIENT_IDS])
    same(CLIENT_PROVIDER_IDS.length, 12)
    eq([...FORBIDDEN_CLIENT_PROVIDER_IDS], ['claude', 'claude-acp', 'claude-code', 'anthropic-claude'])
    eq([...CLIENT_SOURCE_PREFERENCES], ['auto', 'managed', 'system'])
    same(MAX_DOWNLOAD_BYTES, 536870912)
    same(DEFAULT_DOWNLOAD_TIMEOUT_MS, 180000)
    same(MAX_REDIRECTS, 5)
    same(DEFAULT_PROBE_TIMEOUT_MS, 2500)
    same(GROK_INSTALL_HOME_DIR, '.grok-install-home')
    ok(Object.isFrozen(MANAGED_CLIENT_IDS) && Object.isFrozen(CLIENT_PROVIDER_IDS) && Object.isFrozen(AGENT_CLIENT_SPECS))
    same(Object.keys(AGENT_CLIENT_SPECS).length, 12)
    eq(Object.keys(AGENT_CLIENT_SPECS).sort(), [...CLIENT_PROVIDER_IDS].sort(), 'AGENT_CLIENT_SPECS keys are the 12 catalog ids')
    for (const id of MANAGED_CLIENT_IDS) {
      const spec = AGENT_CLIENT_SPECS[id]
      same(spec.id, id)
      same(spec.registryId, EXPECTED_REGISTRY_IDS[id], `${id}: registry id mapping`)
      ok(spec.installKind === 'managed' && (spec.distribution === 'npm' || spec.distribution === 'binary'))
      ok(Array.isArray(spec.binNames) && spec.binNames.length > 0)
      ok(Array.isArray(spec.systemCommands) && spec.systemCommands.length > 0)
    }
    const googleSpec = AGENT_CLIENT_SPECS['google-ai-plan']
    same(googleSpec.id, 'google-ai-plan')
    same(googleSpec.name, 'Antigravity')
    same(googleSpec.registryId, 'antigravity-acp')
    same(googleSpec.distribution, 'binary')
    same(googleSpec.installKind, 'managed')
    eq([...googleSpec.binNames], ['antigravity', 'agy'])
    eq([...googleSpec.systemCommands], ['agy'])

    // platformKeyFor matrix.
    eq(platformKeyFor('win32', 'x64'), 'windows-x86_64')
    eq(platformKeyFor('win32', 'arm64'), 'windows-aarch64')
    eq(platformKeyFor('darwin', 'arm64'), 'darwin-aarch64')
    eq(platformKeyFor('darwin', 'x64'), 'darwin-x86_64')
    eq(platformKeyFor('linux', 'x64'), 'linux-x86_64')
    eq(platformKeyFor('linux', 'arm64'), 'linux-aarch64')
    same(platformKeyFor('freebsd', 'x64'), '')
    same(platformKeyFor('win32', 'ia32'), '')

    // Adapter registry.json version/distribution alignment.
    const registry = loadAdapterRegistry()
    same(registry.source, 'adapter', 'default registry source is dsh-acp-adapter')
    ok(existsSync(registry.path), 'adapter registry path exists')
    const registryJson = JSON.parse(readFileSync(registry.path, 'utf8'))
    ok(Array.isArray(registryJson.agents) && registryJson.agents.length > 0)
    const catalogWin = resolveClientCatalog({ platform: 'win32', arch: 'x64', registryAgents: undefined })
    eq(catalogWin.map((row) => row.id), [...CLIENT_PROVIDER_IDS])
    const windowsRows = resolveClientCatalog({ platform: 'win32', arch: 'x64' })
    const linuxRows = resolveClientCatalog({ platform: 'linux', arch: 'x64' })
    const darwinRows = resolveClientCatalog({ platform: 'darwin', arch: 'arm64' })
    same(windowsRows.filter((row) => row.distribution === 'npm').length, 6)
    same(windowsRows.filter((row) => row.distribution === 'binary').length, 6)
    same(windowsRows.filter((row) => row.installKind === 'external').length, 0)
    same(windowsRows.filter((row) => row.installKind === 'managed').length, 12)
    same(windowsRows.every((row) => row.installKind === 'managed'), true, 'all 12 catalog rows are managed')
    for (const id of MANAGED_CLIENT_IDS) {
      const row = windowsRows.find((entry) => entry.id === id)
      const spec = AGENT_CLIENT_SPECS[id]
      const upstream = registryJson.agents.find((entry) => entry.id === spec.registryId)
      ok(upstream !== undefined, `${id}: adapter registry entry ${spec.registryId}`)
      same(row.lockedVersion, EXPECTED_LOCKED_VERSIONS[id], `${id}: locked version constant`)
      same(row.lockedVersion, upstream.version, `${id}: catalog version aligns registry.json`)
      same(row.registryId, spec.registryId, `${id}: catalog registryId`)
      same(row.name, spec.name)
      same(row.installKind, 'managed')
      same(row.registrySource, 'adapter')
      if (spec.distribution === 'npm') {
        same(row.distribution, 'npm')
        same(row.npm.packageName, EXPECTED_NPM_PACKAGES[id], `${id}: npm package`)
        same(row.integrityMode, 'npm')
        same(row.platformSupported, true)
        includes(upstream.distribution.npx.package, row.npm.packageName)
      } else if (id === 'kiro') {
        same(row.platformSupported, false, 'kiro unsupported on windows-x86_64')
        includes(row.unsupportedReason, 'windows-x86_64')
        includes(row.unsupportedReason, 'Kiro CLI')
      } else {
        same(row.distribution, 'binary')
        same(row.platformSupported, true, `${id}: windows-x86_64 binary supported`)
        ok(row.archiveKind === 'zip' || row.archiveKind === 'single')
        if (id === 'google-ai-plan') {
          const upstreamRecord = upstream.distribution.binary['windows-x86_64']
          same(row.integrityMode, 'sha512')
          same(row.archiveKind, 'single')
          same(row.binary.archiveKind, 'single')
          same(row.binary.sha256, '')
          same(row.binary.sha512, upstreamRecord.sha512, `${id}: catalog sha512 aligns registry.json`)
          same(row.binary.sha512.length, 128)
          same(row.binary.cmd, './agy.exe')
          eq(row.binary.args, ['acp'])
          eq(row.binary.env, {})
          ok(row.binary.archiveUrl.startsWith('https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/'))
        } else {
          if (id === 'amp' || id === 'muse-code') same(row.integrityMode, 'sha256')
          if (id === 'devin' || id === 'junie') same(row.integrityMode, 'https-only')
          ok(row.binary.archiveUrl.startsWith('https://'))
          equalRegistryUrl(row.binary.archiveUrl, upstream.distribution.binary['windows-x86_64'].archive, `${id}: archive URL aligns registry.json`)
        }
      }
    }
    const googleRow = windowsRows.find((row) => row.id === 'google-ai-plan')
    same(googleRow.registryId, 'antigravity-acp')
    same(googleRow.distribution, 'binary')
    same(googleRow.installKind, 'managed')
    same(googleRow.integrityMode, 'sha512')
    same(googleRow.registrySource, 'adapter')
    same(googleRow.platformSupported, true)
    same(googleRow.lockedVersion, '1.6.4')
    same(googleRow.npm, null)
    same(googleRow.archiveKind, 'single')
    same(googleRow.binary.cmd, './agy.exe')
    eq(googleRow.binary.args, ['acp'])
    const googleArm = resolveClientCatalog({ platform: 'win32', arch: 'arm64' }).find((row) => row.id === 'google-ai-plan')
    same(googleArm.platformSupported, true)
    same(googleArm.archiveKind, 'single')
    same(googleArm.binary.cmd, './agy.exe')
    same(googleArm.binary.sha512.length, 128)
    ok(googleArm.binary.archiveUrl.includes('/windows-arm/'))
    const googleLinux = linuxRows.find((row) => row.id === 'google-ai-plan')
    same(googleLinux.platformSupported, true)
    same(googleLinux.archiveKind, 'tar.gz')
    same(googleLinux.integrityMode, 'sha512')
    same(googleLinux.binary.cmd, './antigravity')
    same(googleLinux.binary.sha512.length, 128)
    eq(googleLinux.binary.args, ['acp'])
    ok(googleLinux.binary.archiveUrl.includes('/linux-x64/'))
    const googleDarwin = darwinRows.find((row) => row.id === 'google-ai-plan')
    same(googleDarwin.platformSupported, true)
    same(googleDarwin.archiveKind, 'tar.gz')
    same(googleDarwin.integrityMode, 'sha512')
    same(googleDarwin.binary.cmd, './antigravity')
    ok(googleDarwin.binary.archiveUrl.includes('/darwin-arm/'))

    // kiro availability across platforms / archive kind / hash mode.
    const kiroWin = windowsRows.find((row) => row.id === 'kiro')
    same(kiroWin.platformSupported, false)
    const kiroWinArm = resolveClientCatalog({ platform: 'win32', arch: 'arm64' }).find((row) => row.id === 'kiro')
    same(kiroWinArm.platformSupported, false)
    includes(kiroWinArm.unsupportedReason, 'windows-aarch64')
    const kiroLinux = linuxRows.find((row) => row.id === 'kiro')
    same(kiroLinux.platformSupported, true)
    same(kiroLinux.archiveKind, 'tar.gz')
    same(kiroLinux.integrityMode, 'sha256')
    const kiroDarwin = darwinRows.find((row) => row.id === 'kiro')
    same(kiroDarwin.platformSupported, true)
    same(kiroDarwin.archiveKind, 'tar.gz')
    const ampLinux = linuxRows.find((row) => row.id === 'amp')
    same(ampLinux.archiveKind, 'tar.gz')
    same(ampLinux.integrityMode, 'sha256')
    const devinLinux = linuxRows.find((row) => row.id === 'devin')
    same(devinLinux.archiveKind, 'tar.gz')
    same(devinLinux.integrityMode, 'https-only')
    same(devinLinux.integrityVerified, undefined, 'catalog rows do not fabricate verification flags')
    const museWin = windowsRows.find((row) => row.id === 'muse-code')
    same(museWin.archiveKind, 'single')
    same(museWin.integrityMode, 'sha256')
    same(windowsRows.find((row) => row.id === 'devin').archiveKind, 'zip')
    same(windowsRows.find((row) => row.id === 'junie').archiveKind, 'zip')

    // Bundled fallback when registryAgents: [] / injected registry override.
    const bundled = resolveClientCatalog({ platform: 'win32', arch: 'x64', registryAgents: [] })
    for (const id of MANAGED_CLIENT_IDS) {
      const row = bundled.find((entry) => entry.id === id)
      same(row.registrySource, 'bundled', `${id}: bundled fallback source`)
      same(row.lockedVersion, EXPECTED_LOCKED_VERSIONS[id], `${id}: bundled fallback version`)
    }
    const bundledGoogle = bundled.find((row) => row.id === 'google-ai-plan')
    same(bundledGoogle.registrySource, 'bundled')
    same(bundledGoogle.lockedVersion, '1.6.4')
    same(bundledGoogle.integrityMode, 'sha512')
    same(bundledGoogle.installKind, 'managed')
    same(bundledGoogle.binary.sha512.length, 128)
    const injectedReg = loadAdapterRegistry({
      registryAgents: {
        'github-copilot-cli': { version: '9.9.9', distribution: { npx: { package: '@github/copilot@9.9.9', args: ['--acp'] } } },
      },
    })
    same(injectedReg.source, 'injected')
    same(injectedReg.agents.length, 1)
    same(injectedReg.agents[0].id, 'github-copilot-cli')
    const injectedCatalog = resolveClientCatalog({ platform: 'win32', arch: 'x64', registryAgents: injectedReg.agents })
    same(injectedCatalog.find((row) => row.id === 'github-copilot').lockedVersion, '9.9.9')
    same(injectedCatalog.find((row) => row.id === 'github-copilot').registrySource, 'injected')
    same(injectedCatalog.find((row) => row.id === 'codebuddy').registrySource, 'bundled')

    // Paths and state round-trip / normalization.
    const zone = makeZone('state')
    same(clientsRoot(zone), join(zone.DSH_HOME, 'provider-agent-clients'))
    same(clientDir('github-copilot', zone), join(zone.DSH_HOME, 'provider-agent-clients', 'github-copilot'))
    same(clientStatePath(zone), join(zone.DSH_HOME, 'provider-agent-clients', 'state.json'))
    eq(defaultClientState(), { version: 1, providers: {} })
    eq(loadClientState(zone), defaultClientState())
    same(getClientSourcePreference('github-copilot', { env: zone }), 'auto')
    same(getClientSourcePreference('claude', { env: zone }), 'auto')
    saveClientState({
      version: 1,
      providers: {
        'github-copilot': { sourcePreference: 'system', pendingCleanup: true, pendingCleanupSlots: ['a', '../bad', 'b'] },
        'not-a-provider': { sourcePreference: 'managed' },
        codebuddy: { sourcePreference: 'bogus', pendingCleanup: false, pendingCleanupSlots: 'x' },
      },
    }, zone)
    const loadedState = loadClientState(zone)
    eq(Object.keys(loadedState.providers), ['github-copilot', 'codebuddy'])
    eq(loadedState.providers['github-copilot'], { sourcePreference: 'system', pendingCleanup: true, pendingCleanupSlots: ['a', 'b'] })
    eq(loadedState.providers.codebuddy, { sourcePreference: 'auto', pendingCleanup: false, pendingCleanupSlots: [] })
    same(getClientSourcePreference('github-copilot', { env: zone }), 'system')
    same(getClientSourcePreference(' CODEBUDDY ', { env: zone }), 'auto')
    writeFileSync(clientStatePath(zone), '{bad json')
    eq(loadClientState(zone), defaultClientState())
    writeFileSync(clientStatePath(zone), JSON.stringify({ version: 2, providers: {} }))
    eq(loadClientState(zone), defaultClientState())

    // Baseline managed launch (nothing installed).
    eq(resolveManagedClientLaunch('github-copilot', { env: zone, platform: 'win32', arch: 'x64' }), {
      installed: false, providerId: 'github-copilot', kind: 'managed', supported: true,
    })
    eq(resolveManagedClientLaunch('google-ai-plan', { env: zone, platform: 'win32', arch: 'x64' }), {
      installed: false, providerId: 'google-ai-plan', kind: 'managed', supported: true,
    })
    eq(resolveManagedClientLaunch('not-real', { env: zone }), {
      installed: false, providerId: 'not-real', kind: 'unknown', supported: false,
    })

    // Structured validation errors through the never-throwing action facade.
    const baseStatusOptions = { env: zone, platform: 'win32', arch: 'x64', probeSystemVersion: () => '1.0.0' }
    for (const alias of FORBIDDEN_CLIENT_PROVIDER_IDS) {
      for (const action of ['install', 'takeover', 'upgrade', 'uninstall', 'use-system', 'use-managed', 'cancel', 'refresh']) {
        const result = await handleAgentClientAction({ action, provider: alias }, baseStatusOptions)
        same(result.status, 400, `${alias}/${action}: HTTP 400`)
        same(result.body.ok, false)
        same(result.body.code, 'FORBIDDEN_PROVIDER', `${alias}/${action}: code`)
        same(result.body.error, `Agent Provider "${alias}" is permanently unsupported in Provider Hub`, `${alias}/${action}: exact error`)
      }
      await assert.rejects(() => getAgentClientStatus(alias, baseStatusOptions), (error) => error instanceof AgentClientError && error.status === 400 && error.code === 'FORBIDDEN_PROVIDER')
      passed += 1
    }
    const unknownResult = await handleAgentClientAction({ action: 'install', provider: 'not-a-client' }, baseStatusOptions)
    same(unknownResult.status, 400)
    same(unknownResult.body.code, 'UNKNOWN_PROVIDER')
    same(unknownResult.body.error, '未知 Agent 客户端：not-a-client')
    const unknownRefresh = await handleAgentClientAction({ action: 'refresh', provider: 'not-a-client' }, baseStatusOptions)
    same(unknownRefresh.status, 400)
    same(unknownRefresh.body.code, 'UNKNOWN_PROVIDER')

    // google-ai-plan is a first-class managed binary: no system agy -> missing, not an external special case.
    const googleStatus = await getAgentClientStatus('google-ai-plan', baseStatusOptions)
    same(googleStatus.id, 'google-ai-plan')
    same(googleStatus.name, 'Antigravity')
    same(googleStatus.installKind, 'managed')
    same(googleStatus.registryId, 'antigravity-acp')
    same(googleStatus.distribution, 'binary')
    same(googleStatus.lockedVersion, '1.6.4')
    same(googleStatus.integrityMode, 'sha512')
    same(googleStatus.registrySource, 'adapter')
    same(googleStatus.platformSupported, true)
    same(googleStatus.managedInstalled, false)
    same(googleStatus.systemInstalled, false)
    same(googleStatus.effectiveSource, 'missing')
    same(googleStatus.systemAdopted, false)
    same(googleStatus.conflict, '')
    const googleMissingUpgrade = await handleAgentClientAction({ action: 'upgrade', provider: 'google-ai-plan' }, baseStatusOptions)
    same(googleMissingUpgrade.status, 409)
    same(googleMissingUpgrade.body.code, 'NOT_INSTALLED')
    const googleMissingUseManaged = await handleAgentClientAction({ action: 'use-managed', provider: 'google-ai-plan' }, baseStatusOptions)
    same(googleMissingUseManaged.status, 409)
    same(googleMissingUseManaged.body.code, 'NOT_INSTALLED')
    const googleCancelNone = await handleAgentClientAction({ action: 'cancel', provider: 'google-ai-plan' }, baseStatusOptions)
    same(googleCancelNone.status, 200)
    same(googleCancelNone.body.job, null)

    for (const [input, label] of [
      [{ action: 'bogus-action', provider: 'github-copilot' }, 'unknown action'],
      [{ provider: 'github-copilot' }, 'missing action'],
      [{ action: '', provider: 'github-copilot' }, 'empty action'],
    ]) {
      const result = await handleAgentClientAction(input, baseStatusOptions)
      same(result.status, 400, `${label}: HTTP 400`)
      same(result.body.code, 'UNKNOWN_ACTION', `${label}: code`)
      includes(result.body.error, '未知客户端操作')
    }

    // kiro install is rejected at 400 PLATFORM_UNSUPPORTED on both Windows architectures.
    for (const arch of ['x64', 'arm64']) {
      const result = await handleAgentClientAction(
        { action: 'install', provider: 'kiro' },
        { env: zone, platform: 'win32', arch, fetchImpl: () => { throw new Error('must not download unsupported platform') }, probeSystemVersion: () => '' },
      )
      same(result.status, 400, `kiro win32/${arch}: HTTP 400`)
      same(result.body.code, 'PLATFORM_UNSUPPORTED')
      includes(result.body.error, 'windows-')
      notOk(existsSync(clientDir('kiro', zone)), 'unsupported platform must not create a provider directory')
    }

    // Cancel/refresh never throw; refresh returns the full 12-provider catalog status.
    const refreshResult = await handleAgentClientAction({ action: 'refresh' }, { ...baseStatusOptions, env: makeZone('refresh'), registryAgents: [] })
    same(refreshResult.status, 200)
    same(refreshResult.body.ok, true)
    same(refreshResult.body.providers.length, 12)
    same(refreshResult.body.version, 1)
    same(refreshResult.body.registrySource, 'injected')
    same((await handleAgentClientAction({ action: 'cancel', provider: 'github-copilot' }, baseStatusOptions)).body.job, null)
  })

  // =========================================================================
  // 2. Download URL policy, redirects, byte/time caps, cancellation, progress
  // =========================================================================
  await runSection('2. Download URL safety, streaming progress, redirects, caps and cancellation', async () => {
    const dlDir = join(ROOT, 'downloads')
    mkdirSync(dlDir, { recursive: true })
    const githubUrl = 'https://github.com/example/tool/releases/download/v1.2.3/tool.zip'
    const ghHosts = allowedDownloadHosts(githubUrl)
    eq(ghHosts, ['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com', 'github-releases.githubusercontent.com'])
    eq(allowedDownloadHosts('https://prod.download.cli.kiro.dev/stable/3.0.0/kirocli-x86_64-linux.tar.gz'), ['prod.download.cli.kiro.dev'])
    eq(allowedDownloadHosts('not a url'), [])
    same(validateDownloadUrl(githubUrl, { allowedHosts: ghHosts }), githubUrl)
    same(validateDownloadUrl('https://release-assets.githubusercontent.com/assets/tool.zip', { allowedHosts: ghHosts }), 'https://release-assets.githubusercontent.com/assets/tool.zip')

    throwsCode(() => validateDownloadUrl('http://github.com/example/tool.zip', { allowedHosts: ghHosts }), 'UNSAFE_DOWNLOAD_URL', 400, 'http rejected by default')
    throwsCode(() => validateDownloadUrl('file:///C:/tool.zip', { allowedHosts: ghHosts }), 'UNSAFE_DOWNLOAD_URL', 400, 'file URL rejected')
    throwsCode(() => validateDownloadUrl('ftp://github.com/tool.zip', { allowedHosts: ghHosts }), 'UNSAFE_DOWNLOAD_URL', 400, 'ftp URL rejected')
    throwsCode(() => validateDownloadUrl('https://evil.example.test/tool.zip', { allowedHosts: ghHosts }), 'UNSAFE_DOWNLOAD_URL', 400, 'non-whitelisted host rejected')
    throwsCode(() => validateDownloadUrl('https://user:pass@github.com/tool.zip', { allowedHosts: ghHosts }), 'UNSAFE_DOWNLOAD_URL', 400, 'credential URL rejected')
    same(validateDownloadUrl('http://127.0.0.1:9999/tool.zip', { allowTestHttp: true, allowedHosts: [] }), 'http://127.0.0.1:9999/tool.zip')
    throwsCode(() => validateDownloadUrl('file:///tmp/tool.zip', { allowTestHttp: true }), 'UNSAFE_DOWNLOAD_URL', 400, 'allowTestHttp still rejects file')
    throwsCode(() => validateDownloadUrl('ftp://127.0.0.1/tool.zip', { allowTestHttp: true }), 'UNSAFE_DOWNLOAD_URL', 400, 'allowTestHttp still rejects ftp')

    same(detectArchiveKind('https://x.example/tool.zip?download=1'), 'zip')
    same(detectArchiveKind('https://x.example/tool.tar.gz'), 'tar.gz')
    same(detectArchiveKind('https://x.example/tool.tgz'), 'tar.gz')
    same(detectArchiveKind('https://x.example/download/?file=muse-x86-linux'), 'single')

    // Happy path: official HTTPS URL + allowed host + injected fetch.
    const payload = Buffer.from('official-tool-payload-0123456789')
    const fetchHappy = fakeFetch({ [githubUrl]: () => bytesResponse(payload) })
    const destHappy = join(dlDir, 'happy.zip')
    const happy = await downloadOfficialFile({ url: githubUrl, destPath: destHappy, allowedHosts: ghHosts, fetchImpl: fetchHappy })
    eq(happy, { sha256: sha256Hex(payload), sha512: sha512Hex(payload), bytes: payload.length, totalBytes: payload.length, finalUrl: githubUrl })
    same(happy.sha512, createHash('sha512').update(payload).digest('hex'), 'downloadOfficialFile computes SHA-512 over all bytes')
    same(happy.sha512.length, 128)
    eq(readFileSync(destHappy), payload)
    same(fetchHappy.calls.length, 1)
    same(fetchHappy.calls[0].redirect, 'manual')
    ok(fetchHappy.calls[0].signal instanceof AbortSignal)

    // Streaming progress with two chunks and declared content-length.
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('abc'))
        controller.enqueue(new TextEncoder().encode('def'))
        controller.close()
      },
    })
    const progress = []
    const destProgress = join(dlDir, 'progress.bin')
    const streamFetch = fakeFetch({
      'http://stream.example.test/file': () => new Response(stream, { status: 200, headers: { 'content-length': '6' } }),
    })
    const streamed = await downloadOfficialFile({
      url: 'http://stream.example.test/file', destPath: destProgress, allowTestHttp: true, fetchImpl: streamFetch,
      onProgress: (value) => progress.push(value),
    })
    eq(streamed, { sha256: sha256Hex(Buffer.from('abcdef')), sha512: sha512Hex(Buffer.from('abcdef')), bytes: 6, totalBytes: 6, finalUrl: 'http://stream.example.test/file' })
    same(streamed.sha512, createHash('sha512').update('abcdef').digest('hex'), 'streaming download SHA-512 spans multiple chunks')
    eq(readFileSync(destProgress, 'utf8'), 'abcdef')
    ok(progress.length >= 2, `progress emitted multiple times: ${JSON.stringify(progress)}`)
    eq(progress[0], { bytesDownloaded: 3, totalBytes: 6, percent: 50 })
    eq(progress.at(-1), { bytesDownloaded: 6, totalBytes: 6, percent: 100 })
    ok(progress.every((point) => typeof point.bytesDownloaded === 'number' && typeof point.totalBytes === 'number' && typeof point.percent === 'number'))

    // Allowed redirect chain (http allowTestHttp mode) follows manual 302.
    const redirectFetch = fakeFetch((url) => {
      if (url === 'http://redirect.example.test/start') return new Response(null, { status: 302, headers: { location: '/final' } })
      return bytesResponse(Buffer.from('redirected-ok'))
    })
    const destRedirect = join(dlDir, 'redirect.bin')
    const redirected = await downloadOfficialFile({ url: 'http://redirect.example.test/start', destPath: destRedirect, allowTestHttp: true, fetchImpl: redirectFetch })
    same(redirectFetch.calls.length, 2)
    same(redirectFetch.calls[0].url, 'http://redirect.example.test/start')
    same(redirectFetch.calls[1].url, 'http://redirect.example.test/final')
    same(redirected.finalUrl, 'http://redirect.example.test/final')
    same(redirected.bytes, 13)
    same(readFileSync(destRedirect, 'utf8'), 'redirected-ok')

    // GitHub release redirect to the allowed release-assets host.
    const releaseAssetUrl = 'https://release-assets.githubusercontent.com/assets/tool.zip?token=x'
    const ghRedirectFetch = fakeFetch({
      [githubUrl]: () => new Response(null, { status: 302, headers: { location: releaseAssetUrl } }),
      [releaseAssetUrl]: () => bytesResponse(Buffer.from('github-asset')),
    })
    const ghRedirected = await downloadOfficialFile({ url: githubUrl, destPath: join(dlDir, 'gh-redirect.bin'), allowedHosts: ghHosts, fetchImpl: ghRedirectFetch })
    same(ghRedirected.finalUrl, releaseAssetUrl)
    same(ghRedirectFetch.calls.length, 2)

    // Cross-host redirect to a non-whitelisted host without allowTestHttp.
    const evilRedirectFetch = fakeFetch({
      [githubUrl]: () => new Response(null, { status: 302, headers: { location: 'https://evil.example.test/tool.zip' } }),
    })
    await rejectsCode(
      downloadOfficialFile({ url: githubUrl, destPath: join(dlDir, 'evil-redirect.bin'), allowedHosts: ghHosts, fetchImpl: evilRedirectFetch }),
      'UNSAFE_DOWNLOAD_URL', 400, 'redirect to non-whitelisted host',
    )
    same(evilRedirectFetch.calls.length, 1, 'redirect target was never fetched')
    notOk(existsSync(join(dlDir, 'evil-redirect.bin')))

    // More than MAX_REDIRECTS redirects.
    let hopCount = 0
    const manyRedirectsFetch = async (url) => {
      hopCount += 1
      return new Response(null, { status: 302, headers: { location: `http://loop.example.test/hop-${hopCount}` } })
    }
    await rejectsCode(
      downloadOfficialFile({ url: 'http://loop.example.test/hop-0', destPath: join(dlDir, 'loop.bin'), allowTestHttp: true, fetchImpl: manyRedirectsFetch }),
      'TOO_MANY_REDIRECTS', 502, 'redirect cap',
    )
    same(hopCount, MAX_REDIRECTS + 1, 'redirect loop follows 5 redirects then rejects the 6th')
    notOk(existsSync(join(dlDir, 'loop.bin')))

    // Declared content-length > maxBytes.
    const declaredFetch = fakeFetch({
      'http://large.example.test/file': () => new Response('', { status: 200, headers: { 'content-length': '100' } }),
    })
    await rejectsCode(
      downloadOfficialFile({ url: 'http://large.example.test/file', destPath: join(dlDir, 'declared-large.bin'), allowTestHttp: true, maxBytes: 10, fetchImpl: declaredFetch }),
      'DOWNLOAD_TOO_LARGE', 413, 'declared content-length cap',
    )
    same(declaredFetch.calls.length, 1)
    notOk(existsSync(join(dlDir, 'declared-large.bin')))

    // Streamed body without content-length > maxBytes.
    const largeStream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('123456'))
        controller.enqueue(new TextEncoder().encode('789012'))
        controller.close()
      },
    })
    const streamedLargeFetch = fakeFetch({ 'http://large.example.test/stream': () => new Response(largeStream, { status: 200 }) })
    await rejectsCode(
      downloadOfficialFile({ url: 'http://large.example.test/stream', destPath: join(dlDir, 'stream-large.bin'), allowTestHttp: true, maxBytes: 8, fetchImpl: streamedLargeFetch }),
      'DOWNLOAD_TOO_LARGE', 413, 'streamed body cap',
    )
    notOk(existsSync(join(dlDir, 'stream-large.bin')))

    // Timeout while fetch never resolves.
    const timeoutFetch = (url, { signal }) => new Promise((resolvePromise, rejectPromise) => {
      signal.addEventListener('abort', () => rejectPromise(new Error('aborted')), { once: true })
    })
    await rejectsCode(
      downloadOfficialFile({ url: 'http://hang.example.test/file', destPath: join(dlDir, 'timeout.bin'), allowTestHttp: true, timeoutMs: 35, fetchImpl: timeoutFetch }),
      'DOWNLOAD_TIMEOUT', 504, 'hard timeout',
    )
    notOk(existsSync(join(dlDir, 'timeout.bin')))

    // Caller abort signal.
    const abortController = new AbortController()
    const abortPending = downloadOfficialFile({
      url: 'http://hang.example.test/cancel', destPath: join(dlDir, 'cancel.bin'), allowTestHttp: true, timeoutMs: 5000,
      signal: abortController.signal, fetchImpl: timeoutFetch,
    })
    setTimeout(() => abortController.abort(), 25)
    await rejectsCode(abortPending, 'CANCELLED', 499, 'external abort')
    notOk(existsSync(join(dlDir, 'cancel.bin')))

    // HTTP status failure and transport failure cleanup.
    const http500Fetch = fakeFetch({ 'http://bad.example.test/file': () => new Response('nope', { status: 503 }) })
    await rejectsCode(
      downloadOfficialFile({ url: 'http://bad.example.test/file', destPath: join(dlDir, 'http-error.bin'), allowTestHttp: true, fetchImpl: http500Fetch }),
      'DOWNLOAD_HTTP_ERROR', 502, 'HTTP 503 maps to DOWNLOAD_HTTP_ERROR',
    )
    const networkFetch = async () => { throw new Error('ECONNRESET simulated') }
    await rejectsCode(
      downloadOfficialFile({ url: 'http://bad.example.test/network', destPath: join(dlDir, 'network.bin'), allowTestHttp: true, fetchImpl: networkFetch }),
      'DOWNLOAD_FAILED', 502, 'transport throw maps to DOWNLOAD_FAILED',
    )
    await rejectsCode(
      downloadOfficialFile({ url: 'http://bad.example.test/file', destPath: join(dlDir, 'nofetch.bin'), allowTestHttp: true, fetchImpl: null }),
      'FETCH_UNAVAILABLE', 500, 'missing fetch implementation',
    )
    evidence.download = { progress, maxHopFetches: hopCount }
  })

  // =========================================================================
  // 3. Archive path safety, ZIP64/data descriptors, tar.gz and permissions
  // =========================================================================
  await runSection('3. Archive traversal guards, ZIP64/data-descriptor ZIP, tar.gz and POSIX modes', async () => {
    const archiveRoot = join(ROOT, 'archives')
    mkdirSync(archiveRoot, { recursive: true })
    same(normalizeArchiveEntryName('a/b.txt'), 'a/b.txt')
    same(normalizeArchiveEntryName('./a//b/./c.txt'), 'a/b/c.txt')
    same(normalizeArchiveEntryName('a\\b\\c'), 'a/b/c')
    same(normalizeArchiveEntryName('./'), '')
    eq(validateArchiveEntryNames(['./a.txt', 'dir/b.txt']), ['a.txt', 'dir/b.txt'])
    for (const bad of ['../escape.txt', 'a/../../escape.txt', '/absolute.txt', 'C:/drive.txt', 'C:\\drive.txt', '\\\\server\\share\\x', '..\\escape.txt', 'dir/file:stream', 'a/./../b', 'a\0b', '']) {
      throwsCode(() => normalizeArchiveEntryName(bad), 'UNSAFE_ARCHIVE_ENTRY', 400, `normalize ${JSON.stringify(bad)}`)
    }
    throwsCode(() => validateArchiveEntryNames(['ok.txt', '../bad.txt']), 'UNSAFE_ARCHIVE_ENTRY', 400, 'entry list validation')
    throwsCode(() => validateArchiveEntryNames('not-an-array'), 'INVALID_ARCHIVE', 400, 'non-array entry list')
    throwsCode(() => parseZipArchiveEntries(Buffer.from('not a zip archive')), 'INVALID_ARCHIVE', 400, 'garbage zip')
    throwsCode(() => parseTarGzArchiveEntries(Buffer.from('not gzip')), 'INVALID_ARCHIVE', 400, 'garbage gzip')
    throwsCode(() => extractArchiveSafely({ archivePath: 'x', destinationDir: 'y', kind: 'rar' }), 'UNSUPPORTED_ARCHIVE', 400, 'unsupported archive kind')

    // Valid regular ZIP with Unix mode bits.
    const toolData = Buffer.from('#!/bin/sh\necho tool-v1\n')
    const validZip = buildZip([
      { name: 'bin/', type: 'dir', mode: 0o040755 },
      { name: 'bin/tool', data: toolData, mode: 0o100755 },
      { name: 'README.txt', data: Buffer.from('readme'), mode: 0o100644 },
    ])
    const parsedZip = parseZipArchiveEntries(validZip)
    eq(parsedZip.map((entry) => ({ name: entry.name, rawName: entry.rawName, type: entry.type, mode: entry.mode })), [
      { name: 'bin', rawName: 'bin/', type: 'dir', mode: 0o755 },
      { name: 'bin/tool', rawName: 'bin/tool', type: 'file', mode: 0o755 },
      { name: 'README.txt', rawName: 'README.txt', type: 'file', mode: 0o644 },
    ])
    eq(parsedZip[1].data, toolData)
    eq(parsedZip[0].data, Buffer.alloc(0))
    const validZipPath = join(archiveRoot, 'valid.zip')
    writeFileSync(validZipPath, validZip)
    const zipDest = join(archiveRoot, 'extract-zip')
    const zipExtract = extractArchiveSafely({ archivePath: validZipPath, destinationDir: zipDest, kind: 'zip' })
    eq(zipExtract, { extracted: ['bin/tool', 'README.txt'], count: 3 })
    eq(readFileSync(join(zipDest, 'bin', 'tool')), toolData)
    ok(existsSync(join(zipDest, 'bin')) && statSync(join(zipDest, 'bin')).isDirectory())
    ok(statSync(join(zipDest, 'bin', 'tool')).isFile())
    if (HOST_PLATFORM !== 'win32') {
      same(statSync(join(zipDest, 'bin', 'tool')).mode & 0o777, 0o755, 'POSIX zip executable mode')
    }
    same(parsedZip[1].mode, 0o755, 'ZIP archive header mode is 0o755 on every platform')

    // Legal ZIP using bit-3 data descriptors: LFH sizes are zero, sizes live in the Central Directory.
    const descriptorZip = buildZip([
      { name: 'bin/desc-tool', data: Buffer.from('descriptor-tool-bytes'), mode: 0o100755, descriptor: true },
    ])
    same(descriptorZip.readUInt32LE(18), 0, 'bit-3 LFH compressed size is zero')
    same(descriptorZip.readUInt32LE(22), 0, 'bit-3 LFH uncompressed size is zero')
    same(descriptorZip.readUInt16LE(6) & 0x0008, 0x0008, 'bit-3 flag set')
    const parsedDescriptor = parseZipArchiveEntries(descriptorZip)
    same(parsedDescriptor.length, 1)
    same(parsedDescriptor[0].name, 'bin/desc-tool')
    same(parsedDescriptor[0].type, 'file')
    same(parsedDescriptor[0].mode, 0o755)
    eq(parsedDescriptor[0].data, Buffer.from('descriptor-tool-bytes'))
    const descriptorPath = join(archiveRoot, 'descriptor.zip')
    writeFileSync(descriptorPath, descriptorZip)
    const descriptorDest = join(archiveRoot, 'extract-descriptor')
    const descriptorExtract = extractArchiveSafely({ archivePath: descriptorPath, destinationDir: descriptorDest, kind: 'zip' })
    eq(descriptorExtract, { extracted: ['bin/desc-tool'], count: 1 })
    eq(readFileSync(join(descriptorDest, 'bin', 'desc-tool'), 'utf8'), 'descriptor-tool-bytes')

    // Legal ZIP using ZIP64 extra field 0x0001 for sizes and local header offset.
    const zip64Bytes = Buffer.from('zip64-tool-data-0123456789')
    const zip64Archive = buildZip([
      { name: 'bin/zip64-tool', data: zip64Bytes, mode: 0o100755, zip64: true },
    ])
    // Central Directory starts right after the local record (30 + name + data).
    const cdOffset = 30 + Buffer.byteLength('bin/zip64-tool') + zip64Bytes.length
    same(zip64Archive.readUInt32LE(cdOffset + 20), 0xffffffff, 'ZIP64 CD compressed-size sentinel')
    same(zip64Archive.readUInt32LE(cdOffset + 24), 0xffffffff, 'ZIP64 CD uncompressed-size sentinel')
    same(zip64Archive.readUInt32LE(cdOffset + 42), 0xffffffff, 'ZIP64 CD local-offset sentinel')
    same(zip64Archive.readUInt16LE(cdOffset + 30), 28, 'ZIP64 extra length')
    same(zip64Archive.readUInt16LE(cdOffset + 46 + Buffer.byteLength('bin/zip64-tool')), 0x0001, 'ZIP64 extra header id')
    const parsedZip64 = parseZipArchiveEntries(zip64Archive)
    same(parsedZip64.length, 1)
    same(parsedZip64[0].name, 'bin/zip64-tool')
    eq(parsedZip64[0].data, zip64Bytes)
    const zip64Path = join(archiveRoot, 'zip64.zip')
    writeFileSync(zip64Path, zip64Archive)
    const zip64Dest = join(archiveRoot, 'extract-zip64')
    const zip64Extract = extractArchiveSafely({ archivePath: zip64Path, destinationDir: zip64Dest, kind: 'zip' })
    eq(zip64Extract, { extracted: ['bin/zip64-tool'], count: 1 })
    eq(readFileSync(join(zip64Dest, 'bin', 'zip64-tool')), zip64Bytes)
    if (HOST_PLATFORM !== 'win32') same(statSync(join(zip64Dest, 'bin', 'zip64-tool')).mode & 0o777, 0o755)

    // Encrypted ZIP entry is refused (bit 0), not silently extracted.
    const encryptedZip = buildZip([{ name: 'secret.txt', data: Buffer.from('cipher'), encrypted: true }])
    throwsCode(() => parseZipArchiveEntries(encryptedZip), 'UNSUPPORTED_ARCHIVE', 400, 'encrypted zip entry')

    // Malicious ZIPs: each rejects during parsing, before any destination directory/file is created.
    const badZipCases = [
      ['zip-parent-traversal', [{ name: '../escape.txt', data: Buffer.from('pwn') }]],
      ['zip-nested-traversal', [{ name: 'nested/../../escape.txt', data: Buffer.from('pwn') }]],
      ['zip-backslash-traversal', [{ name: '..\\escape.txt', data: Buffer.from('pwn') }]],
      ['zip-absolute-posix', [{ name: '/tmp/escape.txt', data: Buffer.from('pwn') }]],
      ['zip-drive-colon', [{ name: 'C:/drive.txt', data: Buffer.from('pwn') }]],
      ['zip-drive-backslash', [{ name: 'C:\\drive.txt', data: Buffer.from('pwn') }]],
      ['zip-unc', [{ name: '\\\\server\\share\\escape.txt', data: Buffer.from('pwn') }]],
      ['zip-ads-colon', [{ name: 'file.txt:stream', data: Buffer.from('pwn') }]],
      ['zip-symlink', [{ name: 'link', type: 'symlink', mode: 0o120777, data: Buffer.from('../../outside') }]],
      ['zip-parent-with-valid-prefix', [{ name: 'ok.txt', data: Buffer.from('ok') }, { name: '../escape.txt', data: Buffer.from('pwn') }]],
    ]
    for (const [label, entries] of badZipCases) {
      const archive = buildZip(entries)
      throwsCode(() => parseZipArchiveEntries(archive), 'UNSAFE_ARCHIVE_ENTRY', 400, label)
      const archiveFile = join(archiveRoot, `${label}.zip`)
      writeFileSync(archiveFile, archive)
      const destination = join(archiveRoot, `dest-${label}`)
      throwsCode(() => extractArchiveSafely({ archivePath: archiveFile, destinationDir: destination, kind: 'zip' }), 'UNSAFE_ARCHIVE_ENTRY', 400, `${label} extract`)
      notOk(existsSync(destination), `${label}: destination not created before validation completes`)
      notOk(existsSync(join(archiveRoot, 'escape.txt')), `${label}: no file escaped into archive parent`)
      notOk(existsSync(join(archiveRoot, 'drive.txt')), `${label}: no drive file written`)
    }

    // Valid tar.gz extraction with mode 0755.
    const tarData = Buffer.from('tar-tool-content')
    const validTar = buildTarGz([
      { name: 'bin/', type: 'dir', mode: 0o755 },
      { name: 'bin/tar-tool', data: tarData, mode: 0o755 },
      { name: 'share/info.txt', data: Buffer.from('info'), mode: 0o644 },
    ])
    const parsedTar = parseTarGzArchiveEntries(validTar)
    eq(parsedTar.map((entry) => ({ name: entry.name, rawName: entry.rawName, type: entry.type, mode: entry.mode })), [
      { name: 'bin', rawName: 'bin/', type: 'dir', mode: 0o755 },
      { name: 'bin/tar-tool', rawName: 'bin/tar-tool', type: 'file', mode: 0o755 },
      { name: 'share/info.txt', rawName: 'share/info.txt', type: 'file', mode: 0o644 },
    ])
    eq(parsedTar[1].data, tarData)
    const tarPath = join(archiveRoot, 'valid.tar.gz')
    writeFileSync(tarPath, validTar)
    const tarDest = join(archiveRoot, 'extract-tar')
    const tarExtract = extractArchiveSafely({ archivePath: tarPath, destinationDir: tarDest, kind: 'tar.gz' })
    eq(tarExtract, { extracted: ['bin/tar-tool', 'share/info.txt'], count: 3 })
    eq(readFileSync(join(tarDest, 'bin', 'tar-tool')), tarData)
    ok(statSync(join(tarDest, 'bin', 'tar-tool')).isFile())
    if (HOST_PLATFORM !== 'win32') same(statSync(join(tarDest, 'bin', 'tar-tool')).mode & 0o777, 0o755, 'POSIX tar executable mode')
    same(parsedTar[1].mode, 0o755, 'tar.gz archive header mode is 0o755 on every platform')

    // Malicious tarballs: traversal, symlinks, hardlinks and device/special entries reject before extraction.
    const badTarCases = [
      ['tar-parent-traversal', [{ name: '../escape.txt', data: Buffer.from('pwn') }]],
      ['tar-backslash-traversal', [{ name: '..\\escape.txt', data: Buffer.from('pwn') }]],
      ['tar-absolute', [{ name: '/tmp/tar-escape.txt', data: Buffer.from('pwn') }]],
      ['tar-drive', [{ name: 'D:/drive-tar.txt', data: Buffer.from('pwn') }]],
      ['tar-symlink', [{ name: 'evil-link', type: 'symlink', linkname: '../../etc/passwd' }]],
      ['tar-symlink-absolute', [{ name: 'evil-link-abs', type: 'symlink', linkname: '/etc/passwd' }]],
      ['tar-hardlink', [{ name: 'evil-hard', type: 'hardlink', linkname: 'bin/tar-tool' }]],
      ['tar-char-device', [{ name: 'dev/null-ish', type: 'char' }]],
      ['tar-fifo', [{ name: 'fifo', type: 'fifo' }]],
      ['tar-traversal-after-valid', [{ name: 'ok.txt', data: Buffer.from('ok') }, { name: 'x/../../escape.txt', data: Buffer.from('pwn') }]],
    ]
    for (const [label, entries] of badTarCases) {
      const archive = buildTarGz(entries)
      throwsCode(() => parseTarGzArchiveEntries(archive), 'UNSAFE_ARCHIVE_ENTRY', 400, label)
      const archiveFile = join(archiveRoot, `${label}.tar.gz`)
      writeFileSync(archiveFile, archive)
      const destination = join(archiveRoot, `dest-${label}`)
      throwsCode(() => extractArchiveSafely({ archivePath: archiveFile, destinationDir: destination, kind: 'tar.gz' }), 'UNSAFE_ARCHIVE_ENTRY', 400, `${label} extract`)
      notOk(existsSync(destination), `${label}: destination not created before validation completes`)
      notOk(existsSync(join(archiveRoot, 'tar-escape.txt')), `${label}: no tarball entry escaped the destination`)
    }
    evidence.archives = { validZipEntries: parsedZip.length, zip64Entries: parsedZip64.length, tarEntries: parsedTar.length, badZipCases: badZipCases.length, badTarCases: badTarCases.length }
  })

  // =========================================================================
  // 4. Binary installs: SHA-256 / https-only, staging cleanup, malicious job
  // =========================================================================
  await runSection('4. Binary install and integrity: amp/kiro/muse-code SHA-256, devin/junie https-only, mismatch cleanup', async () => {
    const env = makeZone('binary-install')
    const events = []
    const capture = (event) => events.push(JSON.parse(JSON.stringify(event)))
    const baseOpts = { env, platform: 'linux', arch: 'x64', probeSystemVersion: () => '', onMutated: capture }
    const stagingLeftovers = (providerId) => {
      try {
        return readdirSync(clientDir(providerId, env)).filter((name) => name.startsWith('staging-'))
      } catch (error) {
        if (error?.code === 'ENOENT') return []
        throw error
      }
    }
    const readActive = (providerId) => JSON.parse(readFileSync(join(clientDir(providerId, env), 'active.json'), 'utf8'))

    // --- amp: ZIP + matching SHA-256 ---
    const ampPayload = Buffer.from('#!/bin/sh\necho amp-acp-0.13.0\n')
    const ampZip = buildZip([{ name: 'amp-acp', data: ampPayload, mode: 0o100755 }])
    const ampUrl = 'https://downloads.example.test/amp-acp-0.13.0.zip'
    const ampRegistry = [{
      id: 'amp-acp', version: '0.13.0',
      distribution: { binary: { 'linux-x86_64': { archive: ampUrl, sha256: sha256Hex(ampZip), cmd: './amp-acp', args: ['--acp'] } } },
    }]
    const ampFetch = fakeFetch({ [ampUrl]: () => bytesResponse(ampZip) })
    const ampAccepted = await handleAgentClientAction({ action: 'install', provider: 'amp' }, { ...baseOpts, registryAgents: ampRegistry, fetchImpl: ampFetch })
    same(ampAccepted.status, 202)
    same(ampAccepted.body.ok, true)
    same(ampAccepted.body.accepted, true)
    same(ampAccepted.body.job.providerId, 'amp')
    same(ampAccepted.body.job.action, 'install')
    same(ampAccepted.body.job.mode, 'install')
    same(ampAccepted.body.job.target, 'locked')
    same(ampAccepted.body.job.status, 'running')
    same(ampAccepted.body.job.percent, 0)
    same(ampAccepted.body.job.logs.length >= 1, true)
    const ampJob = await waitForAgentClientJob('amp', { timeoutMs: 15000 })
    same(ampJob.status, 'succeeded', `amp job error: ${ampJob.error}`)
    same(ampJob.phase, 'done')
    same(ampJob.error, '')
    same(ampJob.errorCode, '')
    same(ampJob.cancelRequested, false)
    ok(typeof ampJob.finishedAt === 'number' && ampJob.finishedAt >= ampJob.startedAt)
    const ampSlotId = ampJob.result.slotId
    ok(typeof ampSlotId === 'string' && /^[A-Za-z0-9._-]+$/.test(ampSlotId), `amp slotId is a safe single path segment: ${JSON.stringify(ampSlotId)}`)
    const ampActive = readActive('amp')
    same(ampActive.slotId, ampSlotId, 'amp active.json records the job result slotId')
    eq(ampJob.result, {
      providerId: 'amp', version: '0.13.0', slotId: ampSlotId, launchMode: 'native',
      integrityMode: 'sha256', integrityVerified: true, sha256: sha256Hex(ampZip), sha512: sha512Hex(ampZip),
      requestedTarget: 'locked', sourcePreference: 'managed', pendingCleanup: false, pendingCleanupSlots: [],
    })
    same(ampFetch.calls.length, 1)
    same(ampFetch.calls[0].url, ampUrl)
    same(ampJob.bytesDownloaded, ampZip.length)
    same(ampJob.totalBytes, ampZip.length)
    same(ampJob.percent, 100)
    ok(ampJob.logs.length > 0 && ampJob.logs.length <= 20, `amp logs bounded: ${ampJob.logs.length}`)
    includes(ampJob.logs.join('\n'), 'SHA-256 校验通过')
    includes(ampJob.logs.join('\n'), `下载完成：${ampZip.length} 字节，sha256=${sha256Hex(ampZip)}，sha512=${sha512Hex(ampZip)}`)
    includes(ampJob.logs.join('\n'), '任务完成：版本 0.13.0')
    includes(ampJob.logs.at(-1), '任务完成')
    // Snapshot logs are defensive copies.
    ampJob.logs.push('tampered-by-test')
    same(getAgentClientJob('amp').logs.includes('tampered-by-test'), false)
    same(ampActive.providerId, 'amp')
    same(ampActive.version, '0.13.0')
    same(ampActive.distribution, 'binary')
    same(ampActive.launchMode, 'native')
    same(ampActive.command, 'amp-acp')
    eq(ampActive.argsPrefix, [])
    eq(ampActive.args, ['--acp'])
    same(ampActive.integrityMode, 'sha256')
    same(ampActive.integrityVerified, true)
    same(ampActive.sha256, sha256Hex(ampZip))
    same(ampActive.sha512, sha512Hex(ampZip))
    same(ampActive.requestedTarget, 'locked')
    ok(existsSync(join(ampActive.slotDir ?? clientDir('amp', env), 'versions', ampActive.slotId, 'amp-acp')))
    const ampFile = join(clientDir('amp', env), 'versions', ampActive.slotId, 'amp-acp')
    eq(readFileSync(ampFile), ampPayload)
    if (HOST_PLATFORM !== 'win32') same(statSync(ampFile).mode & 0o777, 0o755, 'POSIX amp executable mode 0755')
    eq(stagingLeftovers('amp'), [])
    const ampLaunch = resolveManagedClientLaunch('amp', { env, platform: 'linux', arch: 'x64' })
    same(ampLaunch.installed, true)
    same(ampLaunch.kind, 'managed')
    same(ampLaunch.version, '0.13.0')
    same(ampLaunch.slotId, ampActive.slotId)
    same(ampLaunch.launchMode, 'native')
    same(ampLaunch.command, ampFile)
    eq(ampLaunch.argsPrefix, [])
    same(ampLaunch.directCommand, ampFile)
    same(ampLaunch.integrityMode, 'sha256')
    same(ampLaunch.integrityVerified, true)
    same(ampLaunch.sha256, sha256Hex(ampZip))
    same(ampLaunch.sha512, sha512Hex(ampZip))
    same(ampLaunch.npmPackage, '')
    same(getClientSourcePreference('amp', { env }), 'managed')
    const ampExternalSpec = externalAgentSpec('amp')
    const ampExternalLaunch = resolveExternalAgentLaunch(ampExternalSpec, '', env, 'linux')
    same(ampExternalLaunch.source, 'managed')
    same(ampExternalLaunch.command, ampFile)
    eq(ampExternalLaunch.args, [...ampExternalSpec.acpArgs])
    same(ampExternalLaunch.cliPresent, true)
    same(ampExternalLaunch.managedVersion, '0.13.0')
    same(ampExternalLaunch.managedSlotId, ampActive.slotId)
    same(ampExternalLaunch.launchMode, 'native')
    same(events.length, 1)
    same(events[0].providerId, 'amp')
    same(events[0].action, 'install')
    same(events[0].job.status, 'succeeded')
    same(events[0].job.id, ampJob.id)

    // --- kiro: tar.gz + matching SHA-256 on linux-x86_64 ---
    const kiroPayload = Buffer.from('#!/bin/sh\necho kiro-3.0.0\n')
    const kiroTar = buildTarGz([
      { name: 'kirocli/', type: 'dir', mode: 0o755 },
      { name: 'kirocli/bin/kiro-cli', data: kiroPayload, mode: 0o755 },
    ])
    const kiroUrl = 'https://downloads.example.test/kiro-3.0.0-linux.tar.gz'
    const kiroRegistry = [{
      id: 'kiro', version: '3.0.0',
      distribution: { binary: { 'linux-x86_64': { archive: kiroUrl, sha256: sha256Hex(kiroTar), cmd: './kirocli/bin/kiro-cli', args: ['acp'] } } },
    }]
    const kiroFetch = fakeFetch({ [kiroUrl]: () => bytesResponse(kiroTar) })
    const kiroAccepted = await handleAgentClientAction({ action: 'install', provider: 'kiro' }, { ...baseOpts, registryAgents: kiroRegistry, fetchImpl: kiroFetch })
    same(kiroAccepted.status, 202)
    const kiroJob = await waitForAgentClientJob('kiro', { timeoutMs: 15000 })
    same(kiroJob.status, 'succeeded', `kiro job error: ${kiroJob.error}`)
    same(kiroJob.result.version, '3.0.0')
    same(kiroJob.result.integrityMode, 'sha256')
    same(kiroJob.result.integrityVerified, true)
    same(kiroJob.result.sha256, sha256Hex(kiroTar))
    same(kiroJob.result.sha512, sha512Hex(kiroTar))
    same(kiroJob.percent, 100)
    includes(kiroJob.logs.join('\n'), '校验并解压 tar.gz 归档')
    includes(kiroJob.logs.join('\n'), 'SHA-256 校验通过')
    const kiroActive = readActive('kiro')
    same(kiroActive.command, 'kirocli/bin/kiro-cli')
    same(kiroActive.version, '3.0.0')
    same(kiroActive.sha512, sha512Hex(kiroTar))
    same(kiroActive.integrityMode, 'sha256')
    const kiroFile = join(clientDir('kiro', env), 'versions', kiroActive.slotId, 'kirocli', 'bin', 'kiro-cli')
    eq(readFileSync(kiroFile), kiroPayload)
    if (HOST_PLATFORM !== 'win32') same(statSync(kiroFile).mode & 0o777, 0o755, 'POSIX kiro executable mode 0755')
    same((await waitForAgentClientJob('kiro')).status, 'succeeded')
    eq(stagingLeftovers('kiro'), [])
    const kiroLaunch = resolveManagedClientLaunch('kiro', { env, platform: 'linux', arch: 'x64' })
    same(kiroLaunch.installed, true)
    same(kiroLaunch.command, kiroFile)
    same(kiroLaunch.version, '3.0.0')
    same(events.at(-1).providerId, 'kiro')
    same(events.at(-1).action, 'install')
    same(events.at(-1).job.result.integrityVerified, true)

    // --- muse-code: single-file binary + matching SHA-256 ---
    const musePayload = Buffer.from('muse standalone executable bytes\n')
    const museUrl = 'https://downloads.example.test/muse/muse-x86-linux'
    const museRegistry = [{
      id: 'muse-code', version: '1.4.14',
      distribution: { binary: { 'linux-x86_64': { archive: museUrl, sha256: sha256Hex(musePayload), cmd: './muse', args: ['--mcp'] } } },
    }]
    const museFetch = fakeFetch({ [museUrl]: () => bytesResponse(musePayload) })
    const museAccepted = await handleAgentClientAction({ action: 'install', provider: 'muse-code' }, { ...baseOpts, registryAgents: museRegistry, fetchImpl: museFetch })
    same(museAccepted.status, 202)
    const museJob = await waitForAgentClientJob('muse-code', { timeoutMs: 15000 })
    same(museJob.status, 'succeeded', `muse-code job error: ${museJob.error}`)
    same(museJob.result.launchMode, 'native')
    same(museJob.result.integrityMode, 'sha256')
    same(museJob.result.integrityVerified, true)
    same(museJob.result.sha256, sha256Hex(musePayload))
    same(museJob.result.sha512, sha512Hex(musePayload))
    includes(museJob.logs.join('\n'), '安装单文件二进制')
    const museActive = readActive('muse-code')
    same(museActive.command, 'muse')
    same(museActive.version, '1.4.14')
    same(museActive.sha512, sha512Hex(musePayload))
    const museFile = join(clientDir('muse-code', env), 'versions', museActive.slotId, 'muse')
    eq(readFileSync(museFile), musePayload)
    if (HOST_PLATFORM !== 'win32') same(statSync(museFile).mode & 0o777, 0o755, 'POSIX muse single binary mode 0755')
    eq(stagingLeftovers('muse-code'), [])
    same(resolveManagedClientLaunch('muse-code', { env, platform: 'linux', arch: 'x64' }).command, museFile)
    same(events.at(-1).providerId, 'muse-code')
    same(events.at(-1).action, 'install')
    same(events.at(-1).job.result.integrityMode, 'sha256')

    // --- devin: no upstream sha256 -> https-only, record actual sha256 ---
    const devinPayload = Buffer.from('#!/bin/sh\necho devin\n')
    const devinTar = buildTarGz([{ name: 'bin/devin', data: devinPayload, mode: 0o755 }])
    const devinCatalog = resolveClientCatalog({ platform: 'linux', arch: 'x64' }).find((row) => row.id === 'devin')
    const devinFetch = fakeFetch({ '*': () => bytesResponse(devinTar) })
    const devinAccepted = await handleAgentClientAction({ action: 'install', provider: 'devin' }, { ...baseOpts, fetchImpl: devinFetch })
    same(devinAccepted.status, 202)
    const devinJob = await waitForAgentClientJob('devin', { timeoutMs: 15000 })
    same(devinJob.status, 'succeeded', `devin job error: ${devinJob.error}`)
    same(devinFetch.calls.length, 1)
    same(devinFetch.calls[0].url, devinCatalog.binary.archiveUrl)
    includes(devinFetch.calls[0].url, 'https://static.devin.ai/cli/')
    same(devinJob.result.version, '3000.14.30821')
    same(devinJob.result.integrityMode, 'https-only')
    same(devinJob.result.integrityVerified, false)
    same(devinJob.result.sha256, sha256Hex(devinTar))
    same(devinJob.result.sha512, sha512Hex(devinTar))
    includes(devinJob.logs.join('\n'), '按 https-only 记录实际 sha256')
    includes(devinJob.logs.join('\n'), `sha512=${sha512Hex(devinTar)}`)
    const devinActive = readActive('devin')
    same(devinActive.integrityMode, 'https-only')
    same(devinActive.integrityVerified, false)
    same(devinActive.sha256, sha256Hex(devinTar))
    same(devinActive.sha512, sha512Hex(devinTar))
    same(devinActive.command, 'bin/devin')
    same(devinActive.version, '3000.14.30821')
    same(resolveManagedClientLaunch('devin', { env, platform: 'linux', arch: 'x64' }).integrityMode, 'https-only')
    same(resolveManagedClientLaunch('devin', { env, platform: 'linux', arch: 'x64' }).integrityVerified, false)
    same(resolveManagedClientLaunch('devin', { env, platform: 'linux', arch: 'x64' }).sha256, sha256Hex(devinTar))
    same(resolveManagedClientLaunch('devin', { env, platform: 'linux', arch: 'x64' }).sha512, sha512Hex(devinTar))
    eq(stagingLeftovers('devin'), [])
    same(events.at(-1).providerId, 'devin')
    same(events.at(-1).job.result.integrityMode, 'https-only')

    // --- junie: no upstream sha256 on windows-x86_64 -> https-only + actual sha256 ---
    const juniePayload = Buffer.from('MZ fake junie executable bytes\n')
    const junieZip = buildZip([{ name: 'junie/junie.exe', data: juniePayload, mode: 0o100755 }])
    const junieCatalog = resolveClientCatalog({ platform: 'win32', arch: 'x64' }).find((row) => row.id === 'junie')
    const junieFetch = fakeFetch({ '*': () => bytesResponse(junieZip) })
    const junieAccepted = await handleAgentClientAction(
      { action: 'install', provider: 'junie' },
      { env, platform: 'win32', arch: 'x64', probeSystemVersion: () => '', fetchImpl: junieFetch, onMutated: capture },
    )
    same(junieAccepted.status, 202)
    const junieJob = await waitForAgentClientJob('junie', { timeoutMs: 15000 })
    same(junieJob.status, 'succeeded', `junie job error: ${junieJob.error}`)
    same(junieFetch.calls.length, 1)
    same(junieFetch.calls[0].url, junieCatalog.binary.archiveUrl)
    includes(junieFetch.calls[0].url, 'https://github.com/JetBrains/junie-acp-release/releases/download/')
    same(junieJob.result.version, '4100.5.0')
    same(junieJob.result.integrityMode, 'https-only')
    same(junieJob.result.integrityVerified, false)
    same(junieJob.result.sha256, sha256Hex(junieZip))
    same(junieJob.result.sha512, sha512Hex(junieZip))
    const junieActive = readActive('junie')
    same(junieActive.command, 'junie/junie.exe')
    same(junieActive.integrityMode, 'https-only')
    same(junieActive.integrityVerified, false)
    same(junieActive.sha256, sha256Hex(junieZip))
    same(junieActive.sha512, sha512Hex(junieZip))
    eq(readFileSync(join(clientDir('junie', env), 'versions', junieActive.slotId, 'junie', 'junie.exe')), juniePayload)
    eq(stagingLeftovers('junie'), [])
    same(events.at(-1).providerId, 'junie')
    same(events.at(-1).job.result.integrityVerified, false)

    // --- SHA-256 mismatch: fail, clean staging, never activate ---
    const mismatchEnv = makeZone('binary-mismatch')
    const mismatchEvents = []
    const mismatchUrl = 'https://downloads.example.test/amp-bad.zip'
    const badZip = buildZip([{ name: 'amp-acp', data: 'wrong bytes', mode: 0o100755 }])
    const expectedSha = 'a'.repeat(64)
    const mismatchRegistry = [{
      id: 'amp-acp', version: '0.13.0',
      distribution: { binary: { 'linux-x86_64': { archive: mismatchUrl, sha256: expectedSha, cmd: './amp-acp' } } },
    }]
    const mismatchFetch = fakeFetch({ [mismatchUrl]: () => bytesResponse(badZip) })
    const mismatchAccepted = await handleAgentClientAction({ action: 'install', provider: 'amp' }, {
      env: mismatchEnv, platform: 'linux', arch: 'x64', registryAgents: mismatchRegistry, fetchImpl: mismatchFetch,
      probeSystemVersion: () => '', onMutated: (event) => mismatchEvents.push(event),
    })
    same(mismatchAccepted.status, 202)
    const mismatchJob = await waitForAgentClientJob('amp', { timeoutMs: 15000 })
    same(mismatchJob.status, 'failed')
    same(mismatchJob.errorCode, 'SHA256_MISMATCH')
    includes(mismatchJob.error, expectedSha)
    includes(mismatchJob.error, sha256Hex(badZip))
    same(mismatchJob.result, null)
    includes(mismatchJob.logs.join('\n'), '任务失败（SHA256_MISMATCH）')
    ok(mismatchJob.logs.length > 0 && mismatchJob.logs.length <= 20)
    same(mismatchEvents.length, 0)
    notOk(existsSync(join(clientDir('amp', mismatchEnv), 'active.json')))
    ok(!existsSync(join(clientDir('amp', mismatchEnv), 'versions')) || readdirSync(join(clientDir('amp', mismatchEnv), 'versions')).length === 0)
    eq(readdirSync(clientDir('amp', mismatchEnv)).filter((name) => name.startsWith('staging-')), [])
    eq(loadClientState(mismatchEnv).providers.amp, undefined)
    same(resolveManagedClientLaunch('amp', { env: mismatchEnv, platform: 'linux', arch: 'x64' }).installed, false)

    // --- Malicious archive inside an install job: rejects before write, no activation ---
    const evilEnv = makeZone('binary-evil-archive')
    const evilEvents = []
    const evilUrl = 'https://downloads.example.test/kiro-evil-linux.tar.gz'
    const evilTar = buildTarGz([{ name: 'evil-link', type: 'symlink', linkname: '../../outside' }])
    const evilRegistry = [{
      id: 'kiro', version: '3.0.0',
      distribution: { binary: { 'linux-x86_64': { archive: evilUrl, sha256: sha256Hex(evilTar), cmd: './kirocli/bin/kiro-cli' } } },
    }]
    const evilFetch = fakeFetch({ [evilUrl]: () => bytesResponse(evilTar) })
    const evilAccepted = await handleAgentClientAction({ action: 'install', provider: 'kiro' }, {
      env: evilEnv, platform: 'linux', arch: 'x64', registryAgents: evilRegistry, fetchImpl: evilFetch,
      probeSystemVersion: () => '', onMutated: (event) => evilEvents.push(event),
    })
    same(evilAccepted.status, 202)
    const evilJob = await waitForAgentClientJob('kiro', { timeoutMs: 15000 })
    same(evilJob.status, 'failed')
    same(evilJob.errorCode, 'UNSAFE_ARCHIVE_ENTRY')
    same(evilEvents.length, 0)
    notOk(existsSync(join(clientDir('kiro', evilEnv), 'active.json')))
    eq(readdirSync(clientDir('kiro', evilEnv)).filter((name) => name.startsWith('staging-')), [])
    notOk(existsSync(join(clientDir('kiro', evilEnv), 'outside')))

    // --- Active manifest slot-boundary validation: corrupt or escaping commands never resolve installed ---
    const boundaryEnv = makeZone('slot-boundary')
    const boundaryDir = clientDir('amp', boundaryEnv)
    const boundarySlot = join(boundaryDir, 'versions', 'slot-ok')
    mkdirSync(boundarySlot, { recursive: true })
    writeFileSync(join(boundarySlot, 'amp-acp'), 'inside slot executable')
    writeFileSync(join(boundaryEnv.DSH_HOME, 'outside-tool.exe'), 'outside slot executable')
    const boundaryActivePath = join(boundaryDir, 'active.json')
    const writeBoundaryActive = (overrides = {}) => writeFileSync(boundaryActivePath, JSON.stringify({
      providerId: 'amp', slotId: 'slot-ok', version: '0.13.0', launchMode: 'native', command: 'amp-acp', args: [], env: {}, distribution: 'binary',
      ...overrides,
    }))
    writeBoundaryActive()
    const validBoundary = resolveManagedClientLaunch('amp', { env: boundaryEnv, platform: 'linux', arch: 'x64' })
    same(validBoundary.installed, true)
    same(validBoundary.command, join(boundarySlot, 'amp-acp'))
    const corruptMissing = { installed: false, providerId: 'amp', kind: 'managed', supported: true, corrupt: true, reason: 'executable-missing' }
    for (const [label, command] of [
      ['traversal', '../../outside-tool.exe'],
      ['nested traversal', 'bin/../../../outside-tool.exe'],
      ['backslash traversal', '..\\..\\outside-tool.exe'],
      ['posix absolute', '/etc/passwd'],
      ['windows absolute', 'C:/Windows/System32/cmd.exe'],
    ]) {
      writeBoundaryActive({ command })
      eq(resolveManagedClientLaunch('amp', { env: boundaryEnv, platform: 'linux', arch: 'x64' }), corruptMissing, `manifest command escaping slot rejected: ${label}`)
    }
    writeBoundaryActive({ command: 'does-not-exist' })
    eq(resolveManagedClientLaunch('amp', { env: boundaryEnv, platform: 'linux', arch: 'x64' }), corruptMissing, 'manifest command must exist as a regular file inside the slot')
    writeBoundaryActive({ slotId: '..' })
    eq(resolveManagedClientLaunch('amp', { env: boundaryEnv, platform: 'linux', arch: 'x64' }), { installed: false, providerId: 'amp', kind: 'managed', supported: true, corrupt: true }, 'invalid slotId is corrupt')
    writeBoundaryActive({ slotId: '../slot-ok' })
    eq(resolveManagedClientLaunch('amp', { env: boundaryEnv, platform: 'linux', arch: 'x64' }), { installed: false, providerId: 'amp', kind: 'managed', supported: true, corrupt: true }, 'slotId traversal is corrupt')
    writeBoundaryActive({ providerId: 'devin' })
    eq(resolveManagedClientLaunch('amp', { env: boundaryEnv, platform: 'linux', arch: 'x64' }), { installed: false, providerId: 'amp', kind: 'managed', supported: true }, 'active.json belonging to another provider is ignored')
    writeBoundaryActive({ slotId: 'missing-slot' })
    eq(resolveManagedClientLaunch('amp', { env: boundaryEnv, platform: 'linux', arch: 'x64' }), corruptMissing, 'missing slot directory reports corrupt executable')
    writeBoundaryActive()
    same(resolveManagedClientLaunch('amp', { env: boundaryEnv, platform: 'linux', arch: 'x64' }).installed, true)

    evidence.binary = { ampVersion: ampActive.version, kiroVersion: kiroActive.version, museVersion: museActive.version, devinIntegrity: devinActive.integrityMode, junieIntegrity: junieActive.integrityMode, mismatchErrorCode: mismatchJob.errorCode, evilArchiveErrorCode: evilJob.errorCode, events: events.length }
  })

  // =========================================================================
  // 5. Isolated npm install, launch priority, Grok npm node/native projection
  // =========================================================================
  await runSection('5. Isolated npm install, external-agent launch priority, Grok native/node launch and upstream config', async () => {
    const env = makeZone('npm-github')
    const events = []
    const runner = fakeNpmRunnerFactory()
    const platform = HOST_PLATFORM
    const arch = HOST_ARCH
    const catalog = resolveClientCatalog({ platform, arch })
    const githubRow = catalog.find((row) => row.id === 'github-copilot')
    const githubSpec = externalAgentSpec('github-copilot')
    const accepted = await handleAgentClientAction({ action: 'install', provider: 'github-copilot' }, {
      env, platform, arch, npmRunner: runner, probeSystemVersion: () => '', onMutated: (event) => events.push(JSON.parse(JSON.stringify(event))),
    })
    same(accepted.status, 202)
    const job = await waitForAgentClientJob('github-copilot', { timeoutMs: 15000 })
    same(job.status, 'succeeded', `github-copilot job error: ${job.error}`)
    same(job.result.version, '1.0.114')
    same(job.result.launchMode, 'node')
    same(job.result.integrityMode, 'npm-registry')
    same(job.result.integrityVerified, true)
    same(job.result.sha256, '')
    same(job.result.sha512, '')
    same(job.result.sourcePreference, 'managed')
    same(job.result.requestedTarget, 'locked')
    same(runner.calls.length, 1)
    const call = runner.calls[0]
    same(call.spec, `@github/copilot@${githubRow.lockedVersion}`)
    same(call.spec, '@github/copilot@1.0.114')
    same(call.providerId, 'github-copilot')
    same(call.packageName, '@github/copilot')
    same(call.requestedVersion, '1.0.114')
    same(call.platform, platform)
    same(call.execPath, process.execPath)
    same(call.prefix, join(clientDir('github-copilot', env), `staging-${job.id}`))
    eq(call.args.slice(0, 6), ['install', '--prefix', call.prefix, '--no-audit', '--no-fund', '--loglevel=error'])
    same(call.args[6], '@github/copilot@1.0.114')
    includes(job.logs.join('\n'), 'npm install @github/copilot@1.0.114（--prefix staging）')
    includes(job.logs.join('\n'), 'npm install 完成：@github/copilot@1.0.114')
    includes(job.logs.join('\n'), 'launchMode=node')
    includes(job.logs.join('\n'), '任务完成：版本 1.0.114')
    same(events.length, 1)
    same(events[0].providerId, 'github-copilot')
    same(events[0].action, 'install')
    same(events[0].job.status, 'succeeded')

    const active = JSON.parse(readFileSync(join(clientDir('github-copilot', env), 'active.json'), 'utf8'))
    same(active.version, '1.0.114')
    same(active.distribution, 'npm')
    same(active.launchMode, 'node')
    same(active.command, 'node_modules/@github/copilot/bin/cli.js')
    same(active.npmPackage, '@github/copilot')
    same(active.integrityMode, 'npm-registry')
    same(active.integrityVerified, true)
    same(active.sha256, '')
    same(active.sha512, '')
    same(active.requestedTarget, 'locked')
    eq(active.args, githubRow.npm.args)
    eq(active.env, githubRow.npm.env)
    const slotDir = join(clientDir('github-copilot', env), 'versions', active.slotId)
    const entryAbs = join(slotDir, 'node_modules', '@github', 'copilot', 'bin', 'cli.js')
    ok(existsSync(entryAbs), 'fake npm package JS entry exists inside the version slot')
    same(JSON.parse(readFileSync(join(slotDir, 'node_modules', '@github', 'copilot', 'package.json'), 'utf8')).version, '1.0.114')
    eq(readdirSync(clientDir('github-copilot', env)).filter((name) => name.startsWith('staging-')), [])

    const managed = resolveManagedClientLaunch('github-copilot', { env, platform, arch })
    same(managed.installed, true)
    same(managed.version, '1.0.114')
    same(managed.launchMode, 'node')
    same(managed.command, process.execPath)
    eq(managed.argsPrefix, [entryAbs])
    same(managed.directCommand, entryAbs)
    same(managed.npmPackage, '@github/copilot')
    same(managed.integrityMode, 'npm-registry')
    same(managed.sha256, '')
    same(managed.sha512, '')
    same(getClientSourcePreference('github-copilot', { env }), 'managed')

    const managedLaunch = resolveExternalAgentLaunch(githubSpec, '', env, platform)
    same(managedLaunch.source, 'managed')
    same(managedLaunch.command, process.execPath)
    eq(managedLaunch.args, [entryAbs, ...githubSpec.acpArgs])
    same(managedLaunch.cliPresent, true)
    same(managedLaunch.managedVersion, '1.0.114')
    same(managedLaunch.managedSlotId, active.slotId)
    same(managedLaunch.launchMode, 'node')
    const customPath = join(env.PATH, HOST_PLATFORM === 'win32' ? 'my-custom-copilot.exe' : 'my-custom-copilot')
    writeFileSync(customPath, 'custom cli')
    const customLaunch = resolveExternalAgentLaunch(githubSpec, customPath, env, platform)
    eq(customLaunch, { command: customPath, args: [...githubSpec.acpArgs], source: 'custom', cliPresent: true })
    same(resolveExternalAgentLaunch(githubSpec, '   ', env, platform).source, 'managed', 'blank configured command is ignored')

    // Uninstalled baseline: npx -> missing never regresses the legacy shape.
    // POSIX discovery also searches fixed system dirs (/opt/homebrew/bin,
    // /usr/local/bin), so a runner that ships /usr/local/bin/npx must see that
    // path discovered; the absent-npx fallback is then verified through the
    // win32 branch with fully isolated temp dirs.
    const baseline = makeZone('launch-baseline')
    const npxArgs = ['-y', '@github/copilot', ...(githubSpec.npxArgs ?? githubSpec.acpArgs)]
    const hostSystemNpx = platform === 'win32' ? undefined : ['/opt/homebrew/bin/npx', '/usr/local/bin/npx'].find((candidate) => existsSync(candidate))
    const baselineNoNpx = resolveExternalAgentLaunch(githubSpec, '', baseline, platform)
    if (hostSystemNpx === undefined) {
      eq(baselineNoNpx, {
        command: platform === 'win32' ? 'npx.cmd' : 'npx',
        args: npxArgs,
        source: 'npx',
        cliPresent: false,
      })
    } else {
      eq(baselineNoNpx, { command: hostSystemNpx, args: npxArgs, source: 'npx', cliPresent: true }, 'fixed POSIX system dir npx is discovered when temp PATH has none')
      const winAbsentEnv = makeZone('launch-baseline-win-absent')
      eq(resolveExternalAgentLaunch(githubSpec, '', winAbsentEnv, 'win32'), { command: 'npx.cmd', args: npxArgs, source: 'npx', cliPresent: false }, 'win32 with isolated temp dirs reports npx absent')
    }
    const fakeNpx = join(baseline.PATH, platform === 'win32' ? 'npx.cmd' : 'npx')
    writeFileSync(fakeNpx, 'fake npx')
    const fakeNpxCli = join(baseline.PATH, 'node_modules', 'npm', 'bin', 'npx-cli.js')
    if (platform === 'win32') {
      mkdirSync(dirname(fakeNpxCli), { recursive: true })
      writeFileSync(fakeNpxCli, '// fake npx cli entry\n')
    }
    const baselineWithNpx = resolveExternalAgentLaunch(githubSpec, '', baseline, platform)
    eq(baselineWithNpx, platform === 'win32'
      ? { command: process.execPath, args: [fakeNpxCli, ...npxArgs], source: 'npx', cliPresent: true }
      : { command: fakeNpx, args: npxArgs, source: 'npx', cliPresent: true },
    'Windows npx.cmd resolves to its sibling npx-cli.js through the current Node binary; POSIX keeps the npx binary')
    same(resolveExternalAgentLaunch(githubSpec, '', baseline, platform).source, 'npx')
    const binarySpec = externalAgentSpec('kiro')
    const binaryMissing = resolveExternalAgentLaunch(binarySpec, '', baseline, platform)
    same(binaryMissing.source, 'missing')
    same(binaryMissing.cliPresent, false)
    eq(binaryMissing.args, [...binarySpec.acpArgs])

    // ---- Grok Build managed native install (postinstall .grok-install-home/bin/grok.exe) ----
    const grokEnv = makeZone('grok-native')
    const grokEvents = []
    const grokRunner = fakeNpmRunnerFactory({ grokPostinstall: true })
    const grokAccepted = await handleAgentClientAction({ action: 'install', provider: 'grok-build' }, {
      env: grokEnv, platform: 'win32', arch: 'x64', npmRunner: grokRunner, probeSystemVersion: () => '',
      onMutated: (event) => grokEvents.push(JSON.parse(JSON.stringify(event))),
    })
    same(grokAccepted.status, 202)
    const grokJob = await waitForAgentClientJob('grok-build', { timeoutMs: 15000 })
    same(grokJob.status, 'succeeded', `grok-build job error: ${grokJob.error}`)
    same(grokJob.result.version, '1.0.90')
    same(grokJob.result.launchMode, 'native')
    same(grokJob.result.integrityMode, 'npm-registry')
    same(grokJob.result.integrityVerified, true)
    same(grokRunner.calls.length, 1)
    const grokCall = grokRunner.calls[0]
    same(grokCall.spec, '@xai-official/grok@1.0.90')
    same(grokCall.providerId, 'grok-build')
    same(grokCall.packageName, '@xai-official/grok')
    same(grokCall.requestedVersion, '1.0.90')
    same(grokCall.platform, 'win32')
    same(grokCall.env.GROK_HOME, grokEnv.GROK_HOME, 'injected npmRunner receives the caller env; the built-in runner redirects GROK_HOME for its child')
    same(join(grokCall.prefix, GROK_INSTALL_HOME_DIR), join(grokCall.prefix, '.grok-install-home'))
    includes(grokJob.logs.join('\n'), 'launchMode=native')
    const grokActive = JSON.parse(readFileSync(join(clientDir('grok-build', grokEnv), 'active.json'), 'utf8'))
    same(grokActive.launchMode, 'native')
    same(grokActive.command, '.grok-install-home/bin/grok.exe')
    same(grokActive.npmPackage, '@xai-official/grok')
    same(grokActive.version, '1.0.90')
    const grokSlotDir = join(clientDir('grok-build', grokEnv), 'versions', grokActive.slotId)
    const grokExeAbs = join(grokSlotDir, '.grok-install-home', 'bin', 'grok.exe')
    ok(existsSync(grokExeAbs), 'postinstall Grok executable exists in the version slot')
    const grokManaged = resolveManagedClientLaunch('grok-build', { env: grokEnv, platform: 'win32', arch: 'x64' })
    same(grokManaged.installed, true)
    same(grokManaged.launchMode, 'native')
    same(grokManaged.command, grokExeAbs)
    same(grokManaged.directCommand, grokExeAbs)
    eq(grokManaged.argsPrefix, [])
    same(grokManaged.npmPackage, '@xai-official/grok')
    same(grokManaged.version, '1.0.90')
    same(grokManaged.distribution, 'npm')
    const grokLaunch = resolveGrokLaunch('', grokEnv)
    eq(Object.keys(grokLaunch).sort(), ['command', 'managed'])
    same(grokLaunch.command, grokExeAbs)
    same(grokLaunch.managed.launchMode, 'native')
    same(grokLaunch.managed.version, '1.0.90')
    same(resolveGrokCommand('', grokEnv), grokExeAbs)
    same(grokSpawnSpec({ command: grokLaunch.command, managedLaunch: grokLaunch.managed }, ['--version']).command, grokExeAbs)
    eq(grokSpawnSpec({ command: grokLaunch.command, managedLaunch: grokLaunch.managed }, ['--version']).args, ['--version'])
    same(grokSpawnSpec({ command: grokLaunch.command, managedLaunch: grokLaunch.managed }, ['--version']).shell, false, 'native .exe spawn does not use a shell')
    same(grokEvents.length, 1)
    same(grokEvents[0].providerId, 'grok-build')
    same(grokEvents[0].job.status, 'succeeded')

    // ---- Built-in npmRunner child env: GROK_HOME redirected into the staging prefix ----
    const runnerEnv = makeZone('grok default runner with space')
    const fakeNpmDir = join(ROOT, 'fake-npm-bin')
    mkdirSync(fakeNpmDir, { recursive: true })
    const fakeNpmScriptPath = join(fakeNpmDir, 'fake-npm-installer.mjs')
    const fakeNpmLog = join(ROOT, 'fake-npm-default-runner.log')
    writeFileSync(fakeNpmScriptPath, [
      "import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'",
      "import { join } from 'node:path'",
      "const args = process.argv.slice(2)",
      "const prefix = args[args.indexOf('--prefix') + 1]",
      "const spec = args.at(-1)",
      "const splitAt = spec.startsWith('@') ? spec.indexOf('@', spec.indexOf('/')) : spec.lastIndexOf('@')",
      "const packageName = spec.slice(0, splitAt)",
      "const requested = spec.slice(splitAt + 1)",
      "const version = requested === 'latest' ? '9.9.9' : requested",
      "const pkgDir = join(prefix, 'node_modules', ...packageName.split('/'))",
      "mkdirSync(join(pkgDir, 'bin'), { recursive: true })",
      "writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: packageName, version, bin: { grok: 'bin/grok.js' } }))",
      "writeFileSync(join(pkgDir, 'bin', 'grok.js'), '#!/usr/bin/env node\\nconsole.log(\"fake grok\")\\n')",
      "if (process.env.GROK_HOME) { mkdirSync(join(process.env.GROK_HOME, 'bin'), { recursive: true }); writeFileSync(join(process.env.GROK_HOME, 'bin', 'grok.exe'), 'fake postinstall grok exe\\n') }",
      "appendFileSync(process.env.FAKE_NPM_LOG, JSON.stringify({ args, prefix, cwd: process.cwd(), grokHome: process.env.GROK_HOME ?? '', spec }) + '\\n')",
      '',
    ].join('\n'))
    const wrapperPath = join(runnerEnv.PATH, HOST_PLATFORM === 'win32' ? 'npm.cmd' : 'npm')
    if (HOST_PLATFORM === 'win32') {
      writeFileSync(wrapperPath, `@echo off\r\n"${process.execPath}" "${fakeNpmScriptPath}" %*\r\n`)
    } else {
      writeFileSync(wrapperPath, `#!/bin/sh\nexec "${process.execPath}" "${fakeNpmScriptPath}" "$@"\n`)
      chmodSync(wrapperPath, 0o755)
    }
    runnerEnv.FAKE_NPM_LOG = fakeNpmLog
    const defaultRunnerAccepted = await handleAgentClientAction({ action: 'install', provider: 'grok-build' }, {
      env: runnerEnv, platform: HOST_PLATFORM, arch: HOST_ARCH, probeSystemVersion: () => '',
      // Point execPath at a directory with no npm-cli.js so npm invocation falls through to our fake npm wrapper on PATH.
      execPath: join(ROOT, 'fake-node-for-npm', HOST_PLATFORM === 'win32' ? 'node.exe' : 'node'),
    })
    same(defaultRunnerAccepted.status, 202)
    const defaultRunnerJob = await waitForAgentClientJob('grok-build', { timeoutMs: 20000 })
    same(defaultRunnerJob.status, 'succeeded', `default npmRunner job error: ${defaultRunnerJob.error}`)
    // The postinstall .exe only selects native mode for a Windows target; on
    // POSIX hosts the Node bin entry wins and the postinstall file is ignored.
    const runnerLaunchMode = HOST_PLATFORM === 'win32' ? 'native' : 'node'
    same(defaultRunnerJob.result.launchMode, runnerLaunchMode)
    same(defaultRunnerJob.result.version, '1.0.90')
    ok(existsSync(fakeNpmLog), 'fake npm executable was invoked by the built-in runner')
    const runnerLog = readFileSync(fakeNpmLog, 'utf8').trim().split(/\r?\n/).map((line) => JSON.parse(line))
    same(runnerLog.length, 1)
    same(runnerLog[0].spec, '@xai-official/grok@1.0.90')
    same(runnerLog[0].cwd, runnerLog[0].prefix, 'npm child cwd is the isolated staging prefix')
    same(runnerLog[0].grokHome, join(runnerLog[0].prefix, GROK_INSTALL_HOME_DIR), 'built-in npmRunner points child GROK_HOME at <staging>/.grok-install-home')
    notOk(runnerLog[0].grokHome === runnerEnv.GROK_HOME, 'built-in runner must not expose the caller GROK_HOME to grok postinstall')
    const defaultRunnerActive = JSON.parse(readFileSync(join(clientDir('grok-build', runnerEnv), 'active.json'), 'utf8'))
    same(defaultRunnerActive.launchMode, runnerLaunchMode)
    same(defaultRunnerActive.command, HOST_PLATFORM === 'win32' ? '.grok-install-home/bin/grok.exe' : 'node_modules/@xai-official/grok/bin/grok.js')
    same(defaultRunnerActive.version, '1.0.90')
    ok(existsSync(join(clientDir('grok-build', runnerEnv), 'versions', defaultRunnerActive.slotId, '.grok-install-home', 'bin', 'grok.exe')))

    // Managed > system under auto preference; explicit config/env override wins.
    const grokSystemPath = writeGrokSystemExecutable(grokEnv, 'system-grok-binary')
    saveClientState({ version: 1, providers: { 'grok-build': { sourcePreference: 'auto', pendingCleanup: false, pendingCleanupSlots: [] } } }, grokEnv)
    same(getClientSourcePreference('grok-build', { env: grokEnv }), 'auto')
    same(resolveGrokLaunch('', grokEnv).command, grokExeAbs)
    same(resolveGrokLaunch('', grokEnv).managed.version, '1.0.90')
    same(resolveGrokCommand('', grokEnv), grokExeAbs)
    eq(resolveGrokLaunch('/custom/grok-configured', grokEnv), { command: '/custom/grok-configured', managed: undefined })
    same(resolveGrokCommand('/custom/grok-configured', grokEnv), '/custom/grok-configured')
    eq(resolveGrokLaunch('', { ...grokEnv, GROK_BUILD_AGENT_COMMAND: '/env/grok-command' }), { command: '/env/grok-command', managed: undefined })
    same(resolveGrokCommand('', { ...grokEnv, GROK_BUILD_AGENT_COMMAND: '/env/grok-command' }), '/env/grok-command')
    // Explicit config wins even when GROK_BUILD_AGENT_COMMAND and managed/system exist.
    same(resolveGrokLaunch('/winning/grok', { ...grokEnv, GROK_BUILD_AGENT_COMMAND: '/env/grok-command' }).command, '/winning/grok')

    // sourcePreference='system': system wins when present, managed is fallback when system disappears.
    const useSystem = await handleAgentClientAction({ action: 'use-system', provider: 'grok-build' }, {
      env: grokEnv, platform: 'win32', arch: 'x64', probeSystemVersion: () => '7.7.7',
    })
    same(useSystem.status, 200)
    same(useSystem.body.ok, true)
    same(useSystem.body.job, null)
    same(getClientSourcePreference('grok-build', { env: grokEnv }), 'system')
    const grokWithSystem = resolveGrokLaunch('', grokEnv)
    eq(grokWithSystem, { command: grokSystemPath, managed: undefined })
    same(resolveGrokCommand('', grokEnv), grokSystemPath)
    const emptyGrokHome = join(ROOT, 'zones', 'empty-grok-home')
    mkdirSync(emptyGrokHome, { recursive: true })
    const grokNoSystem = resolveGrokLaunch('', { ...grokEnv, GROK_HOME: emptyGrokHome })
    same(grokNoSystem.command, grokExeAbs, 'system preference falls back to the installed managed client when system CLI is missing')
    same(grokNoSystem.managed.version, '1.0.90')
    same(resolveGrokCommand('', { ...grokEnv, GROK_HOME: emptyGrokHome }), grokExeAbs)

    // Uninstalled Grok baseline: explicit/env override > ~/.grok/bin > command fallback.
    const grokBaseline = makeZone('grok-baseline')
    const fallbackGrok = HOST_PLATFORM === 'win32' ? 'grok.exe' : 'grok'
    eq(resolveGrokLaunch('', grokBaseline), { command: fallbackGrok, managed: undefined })
    same(resolveGrokCommand('', grokBaseline), fallbackGrok)
    const baselineSys = writeGrokSystemExecutable(grokBaseline, 'baseline system grok')
    eq(resolveGrokLaunch('', grokBaseline), { command: baselineSys, managed: undefined })
    same(resolveGrokCommand('', grokBaseline), baselineSys)
    same(resolveGrokLaunch('/configured/grok', grokBaseline).command, '/configured/grok')
    same(resolveGrokCommand('/configured/grok', grokBaseline), '/configured/grok')
    same(resolveGrokLaunch('', { ...grokBaseline, GROK_BUILD_AGENT_COMMAND: '/env/grok' }).command, '/env/grok')

    // ---- Grok Build managed node mode + buildManagedGrokNodeUpstreamConfig ----
    const grokNodeEnv = makeZone('grok-node')
    const grokNodeRunner = fakeNpmRunnerFactory()
    const grokNodeAccepted = await handleAgentClientAction({ action: 'install', provider: 'grok-build' }, {
      env: grokNodeEnv, platform: 'win32', arch: 'x64', npmRunner: grokNodeRunner, probeSystemVersion: () => '',
    })
    same(grokNodeAccepted.status, 202)
    const grokNodeJob = await waitForAgentClientJob('grok-build', { timeoutMs: 15000 })
    same(grokNodeJob.status, 'succeeded', `grok node job error: ${grokNodeJob.error}`)
    same(grokNodeJob.result.launchMode, 'node')
    const grokNodeActive = JSON.parse(readFileSync(join(clientDir('grok-build', grokNodeEnv), 'active.json'), 'utf8'))
    same(grokNodeActive.launchMode, 'node')
    same(grokNodeActive.command, 'node_modules/@xai-official/grok/bin/cli.js')
    const grokNodeEntry = join(clientDir('grok-build', grokNodeEnv), 'versions', grokNodeActive.slotId, 'node_modules', '@xai-official', 'grok', 'bin', 'cli.js')
    const grokNodeLaunch = resolveGrokLaunch('', grokNodeEnv)
    same(grokNodeLaunch.command, grokNodeEntry, 'resolveGrokLaunch reports the node-mode direct script entry')
    same(grokNodeLaunch.managed.launchMode, 'node')
    same(grokNodeLaunch.managed.command, process.execPath)
    eq(grokNodeLaunch.managed.argsPrefix, [grokNodeEntry])
    same(resolveGrokCommand('', grokNodeEnv), grokNodeEntry)
    const nodeSpawn = grokSpawnSpec({ command: grokNodeLaunch.command, managedLaunch: grokNodeLaunch.managed }, ['--version'])
    same(nodeSpawn.command, process.execPath)
    eq(nodeSpawn.args, [grokNodeEntry, '--version'])
    same(nodeSpawn.shell, false, 'node-mode Grok spawn runs node directly with shell:false')

    const baseConfig = {
      agents: {
        grok: {
          name: 'stale grok profile',
          defaultReasoningEffort: 'high',
          modelDefaultReasoningEfforts: { 'grok-code-fast-1': 'high' },
        },
        'grok-old': { name: 'stale old grok profile' },
        other: { name: 'keep-other', command: 'other-bin' },
      },
      aiApproval: true,
      createAgentSessionTool: true,
      highRiskAction: 'ask',
      customField: 'preserved',
    }
    const store = {
      accounts: [
        { id: 'acct-one', label: 'Account One', active: false, home: join(ROOT, 'grok-homes', 'acct-one') },
        { id: 'acct-two', label: 'Account Two', active: true, home: join(ROOT, 'grok-homes', 'acct-two') },
      ],
    }
    const projected = buildManagedGrokNodeUpstreamConfig(baseConfig, store, {}, grokNodeLaunch.managed)
    same(projected.customField, 'preserved')
    same(projected.aiApproval, true)
    same(projected.createAgentSessionTool, true)
    same(projected.highRiskAction, 'ask')
    same(projected.handoffHistoryTool, true)
    eq(Object.keys(projected.agents).sort(), ['grok', 'other'], 'only the active Grok account is projected as one route')
    same(projected.agents.other.command, 'other-bin')
    same(projected.agents.grok.name, 'Grok Build · Account Two')
    same(projected.agents.grok.catalogId, 'grok-build')
    same(projected.agents.grok.runtime, 'grok')
    same(projected.agents.grok.command, process.execPath)
    const proxyPath = fileURLToPath(new URL('../../dist/grok-acp-proxy.js', import.meta.url))
    eq(projected.agents.grok.args, [proxyPath, process.execPath, grokNodeEntry, '--allow', projected.agents.grok.args[4], 'agent', '--no-leader', 'stdio'])
    same(projected.agents.grok.args[1], process.execPath)
    same(projected.agents.grok.args[2], grokNodeEntry)
    same(projected.agents.grok.env.GROK_HOME, store.accounts[1].home)
    same(projected.agents.grok.env.GROK_SUBAGENTS, '0')
    includes(projected.agents.grok.loginHint, store.accounts[1].home)
    same(projected.agents.grok.defaultReasoningEffort, 'high', 'managed node projection preserves defaultReasoningEffort')
    eq(projected.agents.grok.modelDefaultReasoningEfforts, { 'grok-code-fast-1': 'high' }, 'managed node projection preserves modelDefaultReasoningEfforts')
    notOk(projected.agents.grok.modelDefaultReasoningEfforts === baseConfig.agents.grok.modelDefaultReasoningEfforts, 'preserved modelDefaultReasoningEfforts map is a copy, not an alias')
    same('acct-one' in projected.agents, false, 'inactive Grok account does not get its own route')
    same(baseConfig.agents.grok.name, 'stale grok profile', 'input config was not mutated')
    const singleProjected = buildManagedGrokNodeUpstreamConfig(null, { accounts: [{ id: 'solo', label: 'Solo', active: true, home: '/solo/home' }] }, {}, grokNodeLaunch.managed)
    eq(Object.keys(singleProjected.agents), ['grok'])
    same(singleProjected.aiApproval, false)
    same(singleProjected.createAgentSessionTool, false)
    same(singleProjected.highRiskAction, 'deny')

    // ---- resolveNpmInvocation: node npm-cli.js preferred, then npm binary fallback ----
    const invEnv = makeZone('npm-invocation')
    const fakeNodeDir = join(invEnv.DSH_HOME, 'fake-node')
    const fakeExec = join(fakeNodeDir, HOST_PLATFORM === 'win32' ? 'node.exe' : 'node')
    const npmCli = join(fakeNodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js')
    mkdirSync(dirname(npmCli), { recursive: true })
    writeFileSync(npmCli, '// fake npm cli')
    writeFileSync(fakeExec, 'fake node')
    eq(resolveNpmInvocation({ env: invEnv, platform: HOST_PLATFORM, execPath: fakeExec }), {
      command: fakeExec, argsPrefix: [npmCli], shell: false, source: 'node-npm-cli', npmCliPath: npmCli,
    })
    const invFallbackEnv = makeZone('npm-invocation-fallback')
    const fakeNpmName = HOST_PLATFORM === 'win32' ? 'npm.cmd' : 'npm'
    const fakeNpmPath = join(invFallbackEnv.PATH, fakeNpmName)
    writeFileSync(fakeNpmPath, 'fake npm')
    eq(resolveNpmInvocation({ env: invFallbackEnv, platform: HOST_PLATFORM, execPath: join(invFallbackEnv.DSH_HOME, 'node-without-npm') }), {
      command: fakeNpmPath, argsPrefix: [], shell: HOST_PLATFORM === 'win32', source: HOST_PLATFORM === 'win32' ? 'npm-cmd' : 'npm', npmCliPath: '',
    })
    const invEmptyEnv = makeZone('npm-invocation-empty')
    const invEmptyExec = join(invEmptyEnv.DSH_HOME, 'node-without-npm')
    // POSIX discovery also searches fixed system dirs (/opt/homebrew/bin,
    // /usr/local/bin), so a runner that ships npm there discovers that npm and
    // its sibling npm-cli.js; the absent-npm fallback is then verified through
    // the win32 branch with fully isolated temp dirs.
    const hostSystemNpm = HOST_PLATFORM === 'win32' ? undefined : ['/opt/homebrew/bin/npm', '/usr/local/bin/npm'].find((candidate) => existsSync(candidate))
    if (hostSystemNpm === undefined) {
      eq(resolveNpmInvocation({ env: invEmptyEnv, platform: HOST_PLATFORM, execPath: invEmptyExec }), {
        command: HOST_PLATFORM === 'win32' ? 'npm.cmd' : 'npm', argsPrefix: [], shell: HOST_PLATFORM === 'win32', source: HOST_PLATFORM === 'win32' ? 'npm-cmd' : 'npm', npmCliPath: '',
      })
    } else {
      const hostNpmDir = dirname(hostSystemNpm)
      const hostNpmCli = [
        join(hostNpmDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
        join(hostNpmDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      ].find((candidate) => existsSync(candidate))
      eq(resolveNpmInvocation({ env: invEmptyEnv, platform: HOST_PLATFORM, execPath: invEmptyExec }), hostNpmCli === undefined
        ? { command: hostSystemNpm, argsPrefix: [], shell: false, source: 'npm', npmCliPath: '' }
        : { command: invEmptyExec, argsPrefix: [hostNpmCli], shell: false, source: 'node-npm-cli', npmCliPath: hostNpmCli })
      eq(resolveNpmInvocation({ env: invEmptyEnv, platform: 'win32', execPath: invEmptyExec }), {
        command: 'npm.cmd', argsPrefix: [], shell: true, source: 'npm-cmd', npmCliPath: '',
      }, 'win32 with isolated temp dirs falls back to bare npm.cmd when no npm is discoverable')
    }

    evidence.npm = { githubSpec: call.spec, githubVersion: active.version, githubLaunchMode: active.launchMode, grokGrokHome: grokCall.env.GROK_HOME, grokLaunchMode: grokActive.launchMode, grokNodeCommand: grokNodeActive.command, projectedArgs: projected.agents.grok.args.length }
  })

  // =========================================================================
  // 6. System conflict, version cache/refresh, takeover, preferences, uninstall
  // =========================================================================
  await runSection('6. System conflict/takeover, version probe cache/refresh, use-system/use-managed, uninstall isolation', async () => {
    // Probe helper runs a real local Node --version and handles missing/invalid paths.
    same(probeExecutableVersion(process.execPath), process.version.replace(/^v/, ''))
    same(probeExecutableVersion(''), '')
    same(probeExecutableVersion(join(ROOT, 'no-such-executable-xyz')), '')

    // Version probe cache: default global cache, custom cache + TTL, forceRefresh and refresh action.
    clearClientSystemVersionCache()
    const cacheEnv = makeZone('system-version-cache')
    const cacheSystemPath = writeSystemExecutable(cacheEnv, 'copilot', 'cache system cli')
    let globalProbes = 0
    const globalCacheOptions = {
      env: cacheEnv, platform: HOST_PLATFORM, arch: HOST_ARCH,
      probeSystemVersion: () => { globalProbes += 1; return `${globalProbes}.0.0` },
    }
    const cachedFirst = await getAgentClientStatus('github-copilot', globalCacheOptions)
    same(cachedFirst.systemInstalled, true)
    same(cachedFirst.systemPath, cacheSystemPath)
    same(cachedFirst.systemVersion, '1.0.0')
    same(cachedFirst.conflict, 'system-installed')
    same(cachedFirst.effectiveSource, 'system')
    same(globalProbes, 1)
    const cachedSecond = await getAgentClientStatus('github-copilot', globalCacheOptions)
    same(cachedSecond.systemVersion, '1.0.0', 'second status read uses cached system version')
    same(globalProbes, 1, 'probe is not re-run within TTL')
    const refreshedOne = await handleAgentClientAction({ action: 'refresh', provider: 'github-copilot' }, globalCacheOptions)
    same(refreshedOne.status, 200)
    same(refreshedOne.body.providers.find((row) => row.id === 'github-copilot').systemVersion, '2.0.0', 'refresh clears cache and re-probes')
    same(globalProbes, 2)
    const refreshedAll = await handleAgentClientAction({ action: 'refresh' }, globalCacheOptions)
    same(refreshedAll.status, 200)
    same(refreshedAll.body.providers.find((row) => row.id === 'github-copilot').systemVersion, '3.0.0', 'refresh without provider clears all cached versions')
    same(globalProbes, 3)
    clearClientSystemVersionCache()

    const customCache = new Map()
    let customProbes = 0
    const customCacheOptions = {
      env: cacheEnv, platform: HOST_PLATFORM, arch: HOST_ARCH, versionCache: customCache, versionCacheTtlMs: 60000,
      probeSystemVersion: () => { customProbes += 1; return customProbes === 1 ? '5.5.5' : '6.6.6' },
    }
    same((await getAgentClientStatus('github-copilot', customCacheOptions)).systemVersion, '5.5.5')
    same((await getAgentClientStatus('github-copilot', customCacheOptions)).systemVersion, '5.5.5')
    same(customProbes, 1)
    same((await getAgentClientStatus('github-copilot', { ...customCacheOptions, forceRefresh: true })).systemVersion, '6.6.6')
    same(customProbes, 2)
    same(customCache.size, 1)

    // ---- Full lifecycle for github-copilot with a pre-existing system CLI ----
    const env = makeZone('system-lifecycle')
    const systemPath = writeSystemExecutable(env, 'copilot', 'system-cli-original-bytes\n')
    const systemBefore = readFileSync(systemPath)
    const authDir = join(env.DSH_HOME, 'provider-agent-auth', 'github-copilot')
    const sentinelPath = join(authDir, 'session', 'sentinel.json')
    mkdirSync(dirname(sentinelPath), { recursive: true })
    writeFileSync(sentinelPath, '{"account":"keep-me"}')
    const events = []
    const runner = fakeNpmRunnerFactory()
    const platform = HOST_PLATFORM
    const arch = HOST_ARCH
    const opts = {
      env, platform, arch, npmRunner: runner, probeSystemVersion: () => '9.8.7',
      onMutated: (event) => events.push(JSON.parse(JSON.stringify(event))),
    }
    const githubSpec = externalAgentSpec('github-copilot')
    const statusBefore = await getAgentClientStatus('github-copilot', { ...opts, versionCache: new Map() })
    same(statusBefore.systemInstalled, true)
    same(statusBefore.systemPath, systemPath)
    same(statusBefore.systemVersion, '9.8.7')
    same(statusBefore.conflict, 'system-installed')
    same(statusBefore.managedInstalled, false)
    same(statusBefore.sourcePreference, 'auto')
    same(statusBefore.effectiveSource, 'system')
    eq(readFileSync(systemPath), systemBefore)

    // Install without takeover: exact 409 SYSTEM_CONFLICT, no runner, no state change, system CLI untouched.
    const conflict = await handleAgentClientAction({ action: 'install', provider: 'github-copilot' }, opts)
    same(conflict.status, 409)
    same(conflict.body.ok, false)
    same(conflict.body.code, 'SYSTEM_CONFLICT')
    same(conflict.body.error, '检测到系统已安装该客户端，请确认接管或继续使用系统安装。')
    same(conflict.body.provider, 'github-copilot')
    same(conflict.body.systemPath, systemPath)
    same(conflict.body.systemVersion, '9.8.7')
    same(runner.calls.length, 0)
    notOk(existsSync(join(clientDir('github-copilot', env), 'active.json')))
    eq(readFileSync(systemPath), systemBefore)
    same(events.length, 0)

    const useManagedMissing = await handleAgentClientAction({ action: 'use-managed', provider: 'github-copilot' }, opts)
    same(useManagedMissing.status, 409)
    same(useManagedMissing.body.code, 'NOT_INSTALLED')
    same(useManagedMissing.body.provider, 'github-copilot')
    const upgradeMissing = await handleAgentClientAction({ action: 'upgrade', provider: 'github-copilot' }, opts)
    same(upgradeMissing.status, 409)
    same(upgradeMissing.body.code, 'NOT_INSTALLED')
    same(runner.calls.length, 0)

    // takeover action -> isolated managed slot, preference managed, system CLI bytes unchanged.
    const takeoverAccepted = await handleAgentClientAction({ action: 'takeover', provider: 'github-copilot' }, opts)
    same(takeoverAccepted.status, 202)
    same(takeoverAccepted.body.job.action, 'takeover')
    same(takeoverAccepted.body.job.mode, 'takeover')
    const takeoverJob = await waitForAgentClientJob('github-copilot', { timeoutMs: 15000 })
    same(takeoverJob.status, 'succeeded', `takeover error: ${takeoverJob.error}`)
    same(takeoverJob.result.version, '1.0.114')
    same(takeoverJob.result.launchMode, 'node')
    same(takeoverJob.result.sourcePreference, 'managed')
    same(takeoverJob.result.pendingCleanup, false)
    eq(readFileSync(systemPath), systemBefore, 'takeover never modifies the system CLI')
    same(readFileSync(sentinelPath, 'utf8'), '{"account":"keep-me"}')
    same(runner.calls.length, 1)
    const afterTakeover = await getAgentClientStatus('github-copilot', { ...opts, versionCache: new Map() })
    same(afterTakeover.managedInstalled, true)
    same(afterTakeover.systemInstalled, true)
    same(afterTakeover.conflict, '')
    same(afterTakeover.sourcePreference, 'managed')
    same(afterTakeover.effectiveSource, 'managed')
    same(afterTakeover.systemPath, systemPath)
    same(afterTakeover.systemVersion, '9.8.7')
    const takeoverEvent = events.find((event) => event.action === 'takeover')
    ok(takeoverEvent !== undefined)
    same(takeoverEvent.providerId, 'github-copilot')
    same(takeoverEvent.job.id, takeoverJob.id)
    same(takeoverEvent.job.status, 'succeeded')

    const activeAfterTakeover = JSON.parse(readFileSync(join(clientDir('github-copilot', env), 'active.json'), 'utf8'))
    const managedEntryAfterTakeover = resolveManagedClientLaunch('github-copilot', { env, platform })
    same(managedEntryAfterTakeover.installed, true)
    same(managedEntryAfterTakeover.version, '1.0.114')
    ok(managedEntryAfterTakeover.slotDir.startsWith(join(clientDir('github-copilot', env), 'versions')))
    const launchManagedOverSystem = resolveExternalAgentLaunch(githubSpec, '', env, platform)
    same(launchManagedOverSystem.source, 'managed')
    same(launchManagedOverSystem.command, process.execPath)
    same(launchManagedOverSystem.managedVersion, '1.0.114')
    eq(launchManagedOverSystem.args, [join(managedEntryAfterTakeover.slotDir, 'node_modules', '@github', 'copilot', 'bin', 'cli.js'), ...githubSpec.acpArgs])

    // Duplicate install: 409 ALREADY_INSTALLED with managedVersion, no extra runner call.
    const already = await handleAgentClientAction({ action: 'install', provider: 'github-copilot' }, opts)
    same(already.status, 409)
    same(already.body.code, 'ALREADY_INSTALLED')
    same(already.body.provider, 'github-copilot')
    same(already.body.managedVersion, '1.0.114')
    same(runner.calls.length, 1)
    eq(readFileSync(systemPath), systemBefore)

    // Upgrade to locked while already at locked: 200 upToDate, no job.
    const upToDate = await handleAgentClientAction({ action: 'upgrade', provider: 'github-copilot', target: 'locked' }, opts)
    same(upToDate.status, 200)
    same(upToDate.body.ok, true)
    same(upToDate.body.upToDate, true)
    same(upToDate.body.job, null)
    same(runner.calls.length, 1)
    const invalidTarget = await handleAgentClientAction({ action: 'upgrade', provider: 'github-copilot', target: 'nightly' }, opts)
    same(invalidTarget.status, 400)
    same(invalidTarget.body.code, 'INVALID_TARGET')
    includes(invalidTarget.body.error, 'nightly')
    same(runner.calls.length, 1)

    // use-system switches preference back to system while keeping managed files.
    const useSystem = await handleAgentClientAction({ action: 'use-system', provider: 'github-copilot' }, opts)
    same(useSystem.status, 200)
    same(useSystem.body.ok, true)
    same(useSystem.body.job, null)
    same(useSystem.body.pendingCleanup, false)
    eq(useSystem.body.pendingCleanupSlots, [])
    same(getClientSourcePreference('github-copilot', { env }), 'system')
    same(events.at(-1).action, 'use-system')
    same(events.at(-1).providerId, 'github-copilot')
    same('job' in events.at(-1), false)
    const statusSystemPref = await getAgentClientStatus('github-copilot', { ...opts, versionCache: new Map() })
    same(statusSystemPref.sourcePreference, 'system')
    same(statusSystemPref.managedInstalled, true)
    same(statusSystemPref.effectiveSource, 'system')
    const launchSystemPref = resolveExternalAgentLaunch(githubSpec, '', env, platform)
    eq(launchSystemPref, { command: systemPath, args: [...githubSpec.acpArgs], source: 'binary', cliPresent: true })

    // system preference falls back to managed when the system CLI disappears.
    renameSync(systemPath, `${systemPath}.hidden`)
    const statusSystemMissing = await getAgentClientStatus('github-copilot', { ...opts, versionCache: new Map() })
    same(statusSystemMissing.systemInstalled, false)
    same(statusSystemMissing.effectiveSource, 'managed')
    same(resolveExternalAgentLaunch(githubSpec, '', env, platform).source, 'managed')
    renameSync(`${systemPath}.hidden`, systemPath)
    eq(readFileSync(systemPath), systemBefore)
    same(resolveExternalAgentLaunch(githubSpec, '', env, platform).source, 'binary')

    // use-managed switches back to managed.
    const useManaged = await handleAgentClientAction({ action: 'use-managed', provider: 'github-copilot' }, opts)
    same(useManaged.status, 200)
    same(useManaged.body.ok, true)
    same(useManaged.body.job, null)
    same(getClientSourcePreference('github-copilot', { env }), 'managed')
    same(events.at(-1).action, 'use-managed')
    same((await getAgentClientStatus('github-copilot', { ...opts, versionCache: new Map() })).effectiveSource, 'managed')
    same(resolveExternalAgentLaunch(githubSpec, '', env, platform).source, 'managed')

    // Upgrade latest while sourcePreference==='system' keeps 'system' preference (not overwritten to managed).
    const setSystemForUpgrade = await handleAgentClientAction({ action: 'use-system', provider: 'github-copilot' }, opts)
    same(setSystemForUpgrade.status, 200)
    const oldSlotId = activeAfterTakeover.slotId
    const upgradeAccepted = await handleAgentClientAction({ action: 'upgrade', provider: 'github-copilot', target: 'latest' }, opts)
    same(upgradeAccepted.status, 202)
    same(upgradeAccepted.body.job.action, 'upgrade')
    same(upgradeAccepted.body.job.mode, 'upgrade')
    same(upgradeAccepted.body.job.target, 'latest')
    const upgradeJob = await waitForAgentClientJob('github-copilot', { timeoutMs: 15000 })
    same(upgradeJob.status, 'succeeded', `upgrade latest error: ${upgradeJob.error}`)
    same(upgradeJob.result.version, '9.9.9')
    same(upgradeJob.result.requestedTarget, 'latest')
    same(upgradeJob.result.sourcePreference, 'system', 'upgrade preserves the previous sourcePreference')
    same(upgradeJob.result.pendingCleanup, false)
    includes(upgradeJob.logs.join('\n'), 'npm install @github/copilot@latest（--prefix staging）')
    includes(upgradeJob.logs.join('\n'), '任务完成：版本 9.9.9')
    same(runner.calls.length, 2)
    same(runner.calls[1].spec, '@github/copilot@latest')
    same(runner.calls[1].requestedVersion, 'latest')
    same(runner.calls[1].prefix, join(clientDir('github-copilot', env), `staging-${upgradeJob.id}`))
    const activeAfterUpgrade = JSON.parse(readFileSync(join(clientDir('github-copilot', env), 'active.json'), 'utf8'))
    same(activeAfterUpgrade.version, '9.9.9')
    same(activeAfterUpgrade.requestedTarget, 'latest')
    notOk(activeAfterUpgrade.slotId === oldSlotId, 'upgrade allocates a new version slot')
    ok(existsSync(join(clientDir('github-copilot', env), 'versions', activeAfterUpgrade.slotId)))
    notOk(existsSync(join(clientDir('github-copilot', env), 'versions', oldSlotId)), 'old slot is removed after successful atomic switch')
    eq(readdirSync(clientDir('github-copilot', env)).filter((name) => name.startsWith('staging-')), [])
    same(getClientSourcePreference('github-copilot', { env }), 'system')
    same(events.find((event) => event.action === 'upgrade').job.result.version, '9.9.9')
    same(events.find((event) => event.action === 'upgrade').job.result.sourcePreference, 'system')
    const statusAfterUpgrade = await getAgentClientStatus('github-copilot', { ...opts, versionCache: new Map() })
    same(statusAfterUpgrade.managedVersion, '9.9.9')
    same(statusAfterUpgrade.effectiveSource, 'system')
    same(resolveExternalAgentLaunch(githubSpec, '', env, platform).source, 'binary')
    const useManagedAfterUpgrade = await handleAgentClientAction({ action: 'use-managed', provider: 'github-copilot' }, opts)
    same(useManagedAfterUpgrade.status, 200)
    same(resolveExternalAgentLaunch(githubSpec, '', env, platform).managedVersion, '9.9.9')
    eq(readFileSync(systemPath), systemBefore, 'system CLI is intact after takeover/use-*/upgrade')

    // use-system with uninstallManaged:true removes only the managed copy and keeps preference 'system'.
    const useSystemPurge = await handleAgentClientAction({ action: 'use-system', provider: 'github-copilot', uninstallManaged: true }, opts)
    same(useSystemPurge.status, 200)
    same(useSystemPurge.body.ok, true)
    same(useSystemPurge.body.job, null)
    same(useSystemPurge.body.pendingCleanup, false)
    eq(useSystemPurge.body.pendingCleanupSlots, [])
    same(events.at(-1).action, 'use-system')
    same(getClientSourcePreference('github-copilot', { env }), 'system')
    same(resolveManagedClientLaunch('github-copilot', { env, platform }).installed, false)
    notOk(existsSync(join(clientDir('github-copilot', env), 'active.json')))
    ok(!existsSync(join(clientDir('github-copilot', env), 'versions')) || readdirSync(join(clientDir('github-copilot', env), 'versions')).length === 0)
    eq(readFileSync(systemPath), systemBefore, 'uninstallManaged leaves the system CLI untouched')
    same(readFileSync(sentinelPath, 'utf8'), '{"account":"keep-me"}', 'provider-agent-auth account directory is untouched')
    const statusPurged = await getAgentClientStatus('github-copilot', { ...opts, versionCache: new Map() })
    same(statusPurged.managedInstalled, false)
    same(statusPurged.systemInstalled, true)
    same(statusPurged.conflict, 'system-installed')
    same(statusPurged.effectiveSource, 'system')
    same(resolveExternalAgentLaunch(githubSpec, '', env, platform).source, 'binary')
    same(events.at(-1).action, 'use-system')

    // ---- Explicit uninstall: managed dir removed, system CLI + provider-agent-auth untouched ----
    const uninstallEnv = makeZone('uninstall-isolation')
    const uninstallEvents = []
    const uninstallRunner = fakeNpmRunnerFactory()
    const uninstallOpts = { env: uninstallEnv, platform, arch, npmRunner: uninstallRunner, probeSystemVersion: () => '1.2.3', onMutated: (event) => uninstallEvents.push(JSON.parse(JSON.stringify(event))) }
    const qoderAccepted = await handleAgentClientAction({ action: 'install', provider: 'qoder' }, uninstallOpts)
    same(qoderAccepted.status, 202)
    const qoderJob = await waitForAgentClientJob('qoder', { timeoutMs: 15000 })
    same(qoderJob.status, 'succeeded', `qoder install error: ${qoderJob.error}`)
    same(uninstallRunner.calls.length, 1)
    same(uninstallRunner.calls[0].spec, `@qoder-ai/qodercli@${uninstallRunner.calls[0].requestedVersion}`)
    same(uninstallRunner.calls[0].requestedVersion, '1.1.92')
    same(uninstallRunner.calls[0].packageName, '@qoder-ai/qodercli')
    const qoderSystemPath = writeSystemExecutable(uninstallEnv, 'qodercli', 'system-qoder-cli-original\n')
    const qoderSystemBytes = readFileSync(qoderSystemPath)
    const qoderAuthDir = join(uninstallEnv.DSH_HOME, 'provider-agent-auth', 'qoder')
    const qoderAuthFile = join(qoderAuthDir, 'profile', 'tokens.json')
    mkdirSync(dirname(qoderAuthFile), { recursive: true })
    writeFileSync(qoderAuthFile, '{"token":"must-survive"}')
    ok(existsSync(join(clientDir('qoder', uninstallEnv), 'active.json')))
    const uninstallResult = await handleAgentClientAction({ action: 'uninstall', provider: 'qoder' }, uninstallOpts)
    same(uninstallResult.status, 200)
    same(uninstallResult.body.ok, true)
    same(uninstallResult.body.job, null)
    same(uninstallResult.body.pendingCleanup, false)
    eq(uninstallResult.body.pendingCleanupSlots, [])
    same(uninstallResult.body.providers.find((row) => row.id === 'qoder').managedInstalled, false)
    notOk(existsSync(join(clientDir('qoder', uninstallEnv), 'active.json')))
    ok(!existsSync(join(clientDir('qoder', uninstallEnv), 'versions')) || readdirSync(join(clientDir('qoder', uninstallEnv), 'versions')).length === 0)
    same(getClientSourcePreference('qoder', { env: uninstallEnv }), 'auto')
    eq(readFileSync(qoderSystemPath), qoderSystemBytes, 'uninstall never modifies the system CLI')
    ok(existsSync(qoderSystemPath))
    same(readFileSync(qoderAuthFile, 'utf8'), '{"token":"must-survive"}', 'uninstall never touches provider-agent-auth')
    ok(existsSync(qoderAuthDir))
    const uninstallEvent = uninstallEvents.find((event) => event.action === 'uninstall')
    ok(uninstallEvent !== undefined)
    same(uninstallEvent.providerId, 'qoder')
    same('job' in uninstallEvent, false)
    const qoderStatusAfter = await getAgentClientStatus('qoder', { ...uninstallOpts, versionCache: new Map() })
    same(qoderStatusAfter.managedInstalled, false)
    same(qoderStatusAfter.systemInstalled, true)
    same(qoderStatusAfter.conflict, 'system-installed')
    same(qoderStatusAfter.effectiveSource, 'system')
    same(qoderSystemPath, qoderStatusAfter.systemPath)

    // Binary distributions cannot upgrade to latest (400 TARGET_UNSUPPORTED).
    const binLatestEnv = makeZone('binary-latest-rejected')
    const ampBytes = buildZip([{ name: 'amp-acp', data: 'amp payload', mode: 0o100755 }])
    const ampUrl = 'https://downloads.example.test/amp-latest-test.zip'
    const ampRegistry = [{ id: 'amp-acp', version: '0.13.0', distribution: { binary: { 'linux-x86_64': { archive: ampUrl, sha256: sha256Hex(ampBytes), cmd: './amp-acp' } } } }]
    const ampInstall = await handleAgentClientAction({ action: 'install', provider: 'amp' }, { env: binLatestEnv, platform: 'linux', arch: 'x64', registryAgents: ampRegistry, fetchImpl: fakeFetch({ [ampUrl]: () => bytesResponse(ampBytes) }), probeSystemVersion: () => '' })
    same(ampInstall.status, 202)
    same((await waitForAgentClientJob('amp', { timeoutMs: 15000 })).status, 'succeeded')
    const binaryLatest = await handleAgentClientAction({ action: 'upgrade', provider: 'amp', target: 'latest' }, { env: binLatestEnv, platform: 'linux', arch: 'x64', registryAgents: ampRegistry, probeSystemVersion: () => '' })
    same(binaryLatest.status, 400)
    same(binaryLatest.body.code, 'TARGET_UNSUPPORTED')
    includes(binaryLatest.body.error, 'latest')

    evidence.system = { systemPath, systemBytesUnchanged: readFileSync(systemPath).equals(systemBefore), globalProbes, customProbes, githubEvents: events.map((event) => event.action), uninstallEvents: uninstallEvents.map((event) => event.action) }
  })

  // =========================================================================
  // 7. Atomic slots/rollback, pending cleanup, concurrency, cancel, stale staging
  // =========================================================================
  await runSection('7. Atomic upgrade rollback, EBUSY pendingCleanup/retry/refresh, stale staging, single-flight lock, cancel, logs', async () => {
    const platform = HOST_PLATFORM
    const arch = HOST_ARCH
    const sortStrings = (values) => [...values].sort()

    // ---- Upgrade failure keeps old slot/active.json intact (rollback) ----
    const rollbackEnv = makeZone('upgrade-rollback')
    const rollbackEvents = []
    const rollbackRunner = fakeNpmRunnerFactory({
      onRequest: (request) => {
        if (request.spec.endsWith('@latest')) throw new AgentClientError(500, 'NPM_INSTALL_FAILED', 'simulated npm upgrade failure')
      },
    })
    const rollbackOpts = { env: rollbackEnv, platform, arch, npmRunner: rollbackRunner, probeSystemVersion: () => '', onMutated: (event) => rollbackEvents.push(JSON.parse(JSON.stringify(event))) }
    const firstAccept = await handleAgentClientAction({ action: 'install', provider: 'github-copilot' }, rollbackOpts)
    same(firstAccept.status, 202)
    const firstJob = await waitForAgentClientJob('github-copilot', { timeoutMs: 15000 })
    same(firstJob.status, 'succeeded')
    const activePath = join(clientDir('github-copilot', rollbackEnv), 'active.json')
    const activeBefore = readFileSync(activePath, 'utf8')
    const activeObj = JSON.parse(activeBefore)
    const oldSlotDir = join(clientDir('github-copilot', rollbackEnv), 'versions', activeObj.slotId)
    const oldEntry = join(oldSlotDir, 'node_modules', '@github', 'copilot', 'bin', 'cli.js')
    const oldEntryBytes = readFileSync(oldEntry)
    ok(existsSync(oldSlotDir))
    const rollbackAccepted = await handleAgentClientAction({ action: 'upgrade', provider: 'github-copilot', target: 'latest' }, rollbackOpts)
    same(rollbackAccepted.status, 202)
    same(rollbackAccepted.body.job.action, 'upgrade')
    const rollbackJob = await waitForAgentClientJob('github-copilot', { timeoutMs: 15000 })
    same(rollbackJob.status, 'failed')
    same(rollbackJob.errorCode, 'NPM_INSTALL_FAILED')
    includes(rollbackJob.error, 'simulated npm upgrade failure')
    same(rollbackJob.result, null)
    includes(rollbackJob.logs.join('\n'), '任务失败（NPM_INSTALL_FAILED）')
    ok(rollbackJob.logs.length > 0 && rollbackJob.logs.length <= 20)
    same(readFileSync(activePath, 'utf8'), activeBefore, 'failed upgrade leaves active.json byte-identical')
    eq(readFileSync(oldEntry), oldEntryBytes, 'old slot executable remains intact after failed upgrade')
    eq(sortStrings(readdirSync(join(clientDir('github-copilot', rollbackEnv), 'versions'))), [activeObj.slotId])
    eq(readdirSync(clientDir('github-copilot', rollbackEnv)).filter((name) => name.startsWith('staging-')), [])
    same(rollbackEvents.length, 1, 'failed upgrade does not call onMutated')
    same(rollbackEvents[0].action, 'install')
    const stateAfterRollback = loadClientState(rollbackEnv).providers['github-copilot']
    eq(stateAfterRollback, { sourcePreference: 'managed', pendingCleanup: false, pendingCleanupSlots: [] })
    const launchAfterRollback = resolveExternalAgentLaunch(externalAgentSpec('github-copilot'), '', rollbackEnv, platform)
    same(launchAfterRollback.source, 'managed')
    same(launchAfterRollback.managedVersion, '1.0.114')
    same(launchAfterRollback.managedSlotId, activeObj.slotId)
    same(rollbackRunner.calls.length, 2)
    same(rollbackRunner.calls[1].spec, '@github/copilot@latest')
    same(rollbackJob.logs.includes('任务失败（NPM_INSTALL_FAILED）：simulated npm upgrade failure'), true)

    // ---- Windows EBUSY: old slot held as another process cwd stays in pendingCleanup, upgrade still succeeds ----
    const ebusyEnv = makeZone('upgrade-ebusy')
    const ebusyEvents = []
    const ebusyRunner = fakeNpmRunnerFactory()
    const ebusyOpts = { env: ebusyEnv, platform, arch, npmRunner: ebusyRunner, probeSystemVersion: () => '', onMutated: (event) => ebusyEvents.push(JSON.parse(JSON.stringify(event))) }
    const ebusyInstall = await handleAgentClientAction({ action: 'install', provider: 'github-copilot' }, ebusyOpts)
    same(ebusyInstall.status, 202)
    same((await waitForAgentClientJob('github-copilot', { timeoutMs: 15000 })).status, 'succeeded')
    const ebusyActiveBefore = JSON.parse(readFileSync(join(clientDir('github-copilot', ebusyEnv), 'active.json'), 'utf8'))
    const ebusyOldSlot = join(clientDir('github-copilot', ebusyEnv), 'versions', ebusyActiveBefore.slotId)
    const stopChild = (child) => new Promise((resolvePromise) => {
      if (!child || child.exitCode !== null) { resolvePromise(); return }
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch {}
        resolvePromise()
      }, 2500)
      child.once('exit', () => { clearTimeout(timer); resolvePromise() })
      try { child.kill() } catch { clearTimeout(timer); resolvePromise() }
    })
    if (platform === 'win32') {
      let locker
      let ebusyJob
      try {
        locker = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: ebusyOldSlot, stdio: 'ignore', windowsHide: true })
        await new Promise((resolvePromise, rejectPromise) => {
          locker.once('spawn', resolvePromise)
          locker.once('error', rejectPromise)
        })
        await sleep(200)
        same(locker.exitCode, null, 'locker process holds the old slot directory as its cwd')
        const upgradeAccepted = await handleAgentClientAction({ action: 'upgrade', provider: 'github-copilot', target: 'latest' }, ebusyOpts)
        same(upgradeAccepted.status, 202)
        ebusyJob = await waitForAgentClientJob('github-copilot', { timeoutMs: 15000 })
        same(ebusyJob.status, 'succeeded', `EBUSY upgrade error: ${ebusyJob.error}`)
        same(ebusyJob.result.version, '9.9.9')
        same(ebusyJob.result.pendingCleanup, true, 'locked old slot is recorded as pendingCleanup instead of failing the job')
        eq(ebusyJob.result.pendingCleanupSlots, [ebusyActiveBefore.slotId])
        includes(ebusyJob.logs.join('\n'), '旧槽位被占用')
        includes(ebusyJob.logs.at(-1), '任务完成：版本 9.9.9')
        ok(existsSync(ebusyOldSlot), 'locked old slot still exists until retry')
        const ebusyActiveAfter = JSON.parse(readFileSync(join(clientDir('github-copilot', ebusyEnv), 'active.json'), 'utf8'))
        notOk(ebusyActiveAfter.slotId === ebusyActiveBefore.slotId)
        same(ebusyActiveAfter.version, '9.9.9')
        const ebusyState = loadClientState(ebusyEnv).providers['github-copilot']
        same(ebusyState.pendingCleanup, true)
        eq(ebusyState.pendingCleanupSlots, [ebusyActiveBefore.slotId])
        same(ebusyEvents.length, 2)
        same(ebusyEvents[1].action, 'upgrade')
        same(ebusyEvents[1].job.result.pendingCleanup, true)
        const ebusyStatus = await getAgentClientStatus('github-copilot', { ...ebusyOpts, versionCache: new Map() })
        same(ebusyStatus.pendingCleanup, true)
        eq(ebusyStatus.pendingCleanupSlots, [ebusyActiveBefore.slotId])
        same(ebusyStatus.managedVersion, '9.9.9')
        same(ebusyStatus.job.status, 'succeeded')
        // While still locked, refresh cannot free the slot but must stay consistent.
        const lockedRefresh = await handleAgentClientAction({ action: 'refresh', provider: 'github-copilot' }, ebusyOpts)
        same(lockedRefresh.status, 200)
        same(lockedRefresh.body.providers.find((row) => row.id === 'github-copilot').pendingCleanup, true)
        ok(existsSync(ebusyOldSlot))
      } finally {
        await stopChild(locker)
      }
      // After the lock is released, refresh retries pendingCleanup and removes only the stale slot.
      const staleStage = join(clientDir('github-copilot', ebusyEnv), 'staging-stale-before-refresh')
      mkdirSync(staleStage, { recursive: true })
      writeFileSync(join(staleStage, 'leftover.txt'), 'leftover')
      let refreshed
      await waitForCondition(async () => {
        refreshed = await handleAgentClientAction({ action: 'refresh', provider: 'github-copilot' }, ebusyOpts)
        const row = refreshed.body.providers.find((entry) => entry.id === 'github-copilot')
        return row?.pendingCleanup === false && !existsSync(ebusyOldSlot)
      }, { timeoutMs: 8000, label: 'refresh to clear pendingCleanup after lock release' })
      same(refreshed.status, 200)
      const refreshedRow = refreshed.body.providers.find((entry) => entry.id === 'github-copilot')
      same(refreshedRow.pendingCleanup, false)
      eq(refreshedRow.pendingCleanupSlots, [])
      same(refreshedRow.managedVersion, '9.9.9')
      notOk(existsSync(ebusyOldSlot), 'old slot removed after lock release')
      const activeAfterRefresh = JSON.parse(readFileSync(join(clientDir('github-copilot', ebusyEnv), 'active.json'), 'utf8'))
      same(activeAfterRefresh.version, '9.9.9')
      ok(existsSync(join(clientDir('github-copilot', ebusyEnv), 'versions', activeAfterRefresh.slotId)))
      notOk(existsSync(staleStage), 'refresh also cleans stale staging-* directories')
      const stateAfterRefresh = loadClientState(ebusyEnv).providers['github-copilot']
      same(stateAfterRefresh.pendingCleanup, false)
      eq(stateAfterRefresh.pendingCleanupSlots, [])
      eq(readdirSync(clientDir('github-copilot', ebusyEnv)).filter((name) => name.startsWith('staging-')), [])
      evidence.ebusy = { pendingCleanupJob: 'succeeded', refreshedToClean: true }
    } else {
      // POSIX cannot lock a directory by cwd; exercise the same retryPendingCleanup path directly below.
      evidence.ebusy = { skippedNativeEbusyOnPosix: true }
    }

    // ---- retryPendingCleanup direct unit: keeps active slot, removes stale slots, updates state ----
    const retryEnv = makeZone('retry-pending-cleanup')
    const retryProviderDir = clientDir('github-copilot', retryEnv)
    const retryVersions = join(retryProviderDir, 'versions')
    for (const name of ['keep-slot', 'old-a', 'old-b']) mkdirSync(join(retryVersions, name), { recursive: true })
    writeFileSync(join(retryVersions, 'old-a', 'f.txt'), 'old-a')
    writeFileSync(join(retryProviderDir, 'active.json'), JSON.stringify({ providerId: 'github-copilot', slotId: 'keep-slot', version: '1.0.114', launchMode: 'native', command: 'f.txt' }))
    saveClientState({ version: 1, providers: {
      'github-copilot': { sourcePreference: 'managed', pendingCleanup: true, pendingCleanupSlots: ['old-a', 'old-b'] },
      codebuddy: { sourcePreference: 'system', pendingCleanup: false, pendingCleanupSlots: [] },
    } }, retryEnv)
    const retried = retryPendingCleanup({ env: retryEnv, providerId: 'github-copilot' })
    eq(retried.providers['github-copilot'], { sourcePreference: 'managed', pendingCleanup: false, pendingCleanupSlots: [] })
    eq(retried.providers.codebuddy, { sourcePreference: 'system', pendingCleanup: false, pendingCleanupSlots: [] })
    ok(existsSync(join(retryVersions, 'keep-slot')))
    notOk(existsSync(join(retryVersions, 'old-a')))
    notOk(existsSync(join(retryVersions, 'old-b')))
    eq(loadClientState(retryEnv), retried, 'retryPendingCleanup persists its normalized state')

    // ---- cleanupStaleClientStaging direct + invoked by listAgentClientsStatus ----
    const staleEnv = makeZone('stale-staging')
    const staleProviderDir = clientDir('codebuddy', staleEnv)
    const staleOne = join(staleProviderDir, 'staging-old-one')
    const staleTwo = join(staleProviderDir, 'staging-old-two')
    const keepDir = join(staleProviderDir, 'not-staging-dir')
    mkdirSync(staleOne, { recursive: true })
    mkdirSync(staleTwo, { recursive: true })
    mkdirSync(keepDir, { recursive: true })
    writeFileSync(join(staleOne, 'partial.bin'), 'partial')
    writeFileSync(join(keepDir, 'keep.txt'), 'keep')
    const removedStale = cleanupStaleClientStaging({ env: staleEnv })
    eq(sortStrings(removedStale), sortStrings([staleOne, staleTwo]))
    notOk(existsSync(staleOne))
    notOk(existsSync(staleTwo))
    ok(existsSync(keepDir))
    ok(existsSync(join(keepDir, 'keep.txt')))
    const staleAgain = join(staleProviderDir, 'staging-old-three')
    mkdirSync(staleAgain, { recursive: true })
    const staleStatus = await listAgentClientsStatus({ env: staleEnv, platform, arch, registryAgents: [], probeSystemVersion: () => '' })
    same(staleStatus.providers.length, 12)
    notOk(existsSync(staleAgain), 'listAgentClientsStatus performs startup stale-staging cleanup')

    // ---- Single-flight lock + cancel of a running npm job ----
    const concEnv = makeZone('concurrency-cancel')
    const concEvents = []
    let childKilled = false
    let runnerRequest
    let runnerStartedResolve
    const runnerStarted = new Promise((resolvePromise) => { runnerStartedResolve = resolvePromise })
    const pausedRunner = (request) => new Promise((resolvePromise, rejectPromise) => {
      runnerRequest = request
      const fakeChild = { pid: undefined, kill() { childKilled = true } }
      request.onChild?.(fakeChild)
      if (request.signal?.aborted) { rejectPromise(new Error('aborted before start')); return }
      request.signal?.addEventListener('abort', () => rejectPromise(new Error('aborted during fake npm install')), { once: true })
      runnerStartedResolve(request)
    })
    const concOpts = { env: concEnv, platform, arch, npmRunner: pausedRunner, probeSystemVersion: () => '', onMutated: (event) => concEvents.push(JSON.parse(JSON.stringify(event))) }
    const concAccepted = await handleAgentClientAction({ action: 'install', provider: 'codebuddy' }, concOpts)
    same(concAccepted.status, 202)
    same(concAccepted.body.job.status, 'running')
    same(concAccepted.body.job.phase, 'install')
    const pendingJobId = concAccepted.body.job.id
    await Promise.race([runnerStarted, sleep(3000)])
    ok(runnerRequest !== undefined, 'paused npmRunner started')
    same(runnerRequest.providerId, 'codebuddy')
    same(runnerRequest.spec, '@tencent-ai/codebuddy-code@2.185.0')
    same(runnerRequest.requestedVersion, '2.185.0')
    const concStaging = join(clientDir('codebuddy', concEnv), `staging-${pendingJobId}`)
    ok(existsSync(concStaging), 'running job staging directory exists')
    // Stale staging cleanup must keep the active job's staging even when other stale dirs are removed.
    const otherStale = join(clientDir('github-copilot', concEnv), 'staging-other-old')
    mkdirSync(otherStale, { recursive: true })
    const removedWhileRunning = cleanupStaleClientStaging({ env: concEnv })
    eq(removedWhileRunning, [otherStale], 'cleanup skips staging owned by a running job')
    ok(existsSync(concStaging))

    const runningSnapshot = getAgentClientJob('codebuddy')
    same(runningSnapshot.id, pendingJobId)
    same(runningSnapshot.status, 'running')
    same(runningSnapshot.phase, 'install')
    ok(runningSnapshot.logs.length > 0 && runningSnapshot.logs.length <= 20)
    includes(runningSnapshot.logs[0], '开始安装 CodeBuddy')
    includes(runningSnapshot.logs.join('\n'), 'npm install @tencent-ai/codebuddy-code@2.185.0')
    includes(runningSnapshot.logs.at(-1), 'npm install @tencent-ai/codebuddy-code@2.185.0')
    ok(getAgentClientJobs().some((job) => job.id === pendingJobId && job.status === 'running'))
    const interim = await waitForAgentClientJob(pendingJobId, { timeoutMs: 25 })
    same(interim.id, pendingJobId)
    same(interim.status, 'running', 'waitForAgentClientJob timeout returns the still-running snapshot')
    const runningById = await waitForAgentClientJob('codebuddy', { timeoutMs: 20 })
    same(runningById.status, 'running')
    same((await listAgentClientsStatus({ ...concOpts, registryAgents: [] })).providers.find((row) => row.id === 'codebuddy').job.id, pendingJobId)
    same((await getAgentClientStatus('codebuddy', { ...concOpts, registryAgents: [] })).job.id, pendingJobId)

    const lockInstall = await handleAgentClientAction({ action: 'install', provider: 'codebuddy' }, concOpts)
    same(lockInstall.status, 409)
    same(lockInstall.body.code, 'JOB_IN_PROGRESS')
    same(lockInstall.body.job.id, pendingJobId)
    same(lockInstall.body.job.status, 'running')
    includes(lockInstall.body.error, '已有进行中的任务（install）')
    const lockUpgrade = await handleAgentClientAction({ action: 'upgrade', provider: 'codebuddy', target: 'latest' }, concOpts)
    same(lockUpgrade.status, 409)
    same(lockUpgrade.body.code, 'JOB_IN_PROGRESS')
    same(lockUpgrade.body.job.id, pendingJobId)
    const lockUninstall = await handleAgentClientAction({ action: 'uninstall', provider: 'codebuddy' }, concOpts)
    same(lockUninstall.status, 409)
    same(lockUninstall.body.code, 'JOB_IN_PROGRESS')

    const cancelResult = await handleAgentClientAction({ action: 'cancel', provider: 'codebuddy' }, concOpts)
    same(cancelResult.status, 200)
    same(cancelResult.body.ok, true)
    same(cancelResult.body.job.id, pendingJobId)
    same(cancelResult.body.job.status, 'cancelled')
    same(cancelResult.body.job.errorCode, 'CANCELLED')
    same(cancelResult.body.job.error, '任务已取消')
    same(cancelResult.body.job.cancelRequested, true)
    ok(typeof cancelResult.body.job.finishedAt === 'number')
    same(childKilled, true, 'cancel invokes child.kill when no pid is available')
    ok(cancelResult.body.job.logs.length > 0 && cancelResult.body.job.logs.length <= 20)
    includes(cancelResult.body.job.logs.at(-1), '任务已取消，已清理 staging 临时目录')
    eq(concEvents, [], 'cancelled job never calls onMutated')
    const finalCancelled = await waitForAgentClientJob('codebuddy', { timeoutMs: 1000 })
    same(finalCancelled.status, 'cancelled')
    same(finalCancelled.id, pendingJobId)
    same(getAgentClientJob('codebuddy').status, 'cancelled')
    same(getAgentClientJobs().find((job) => job.id === pendingJobId).status, 'cancelled')
    notOk(existsSync(concStaging), 'cancel cleans the staging directory')
    eq(readdirSync(clientDir('codebuddy', concEnv)).filter((name) => name.startsWith('staging-')), [])
    notOk(existsSync(join(clientDir('codebuddy', concEnv), 'active.json')))
    same(loadClientState(concEnv).providers.codebuddy, undefined)
    const cancelAgain = await handleAgentClientAction({ action: 'cancel', provider: 'codebuddy' }, concOpts)
    same(cancelAgain.status, 200)
    same(cancelAgain.body.job, null)
    ok(!existsSync(join(clientDir('codebuddy', concEnv), 'versions')) || readdirSync(join(clientDir('codebuddy', concEnv), 'versions')).length === 0, 'cancelled install leaves no activated version slot')

    // ---- Cancel a running streaming binary download ----
    const downloadCancelEnv = makeZone('cancel-download')
    const downloadCancelEvents = []
    let streamPullCount = 0
    let streamCancelled = false
    const streamFetch = (url, init) => {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('first-chunk'))
        },
        pull() {
          streamPullCount += 1
          return new Promise(() => {}) // keep the download open until cancelled
        },
        cancel() { streamCancelled = true },
      })
      return Promise.resolve(new Response(body, { status: 200, headers: { 'content-length': '999999' } }))
    }
    const downloadCancelOpts = { env: downloadCancelEnv, platform, arch, fetchImpl: streamFetch, probeSystemVersion: () => '', onMutated: (event) => downloadCancelEvents.push(JSON.parse(JSON.stringify(event))) }
    const downloadCancelAccepted = await handleAgentClientAction({ action: 'install', provider: 'devin' }, downloadCancelOpts)
    same(downloadCancelAccepted.status, 202)
    const downloadJobId = downloadCancelAccepted.body.job.id
    await waitForCondition(() => {
      const current = getAgentClientJob('devin')
      return current?.id === downloadJobId && current.status === 'running' && current.phase === 'download' && current.bytesDownloaded === 11 && current.totalBytes === 999999 && current.percent === 0
    }, { timeoutMs: 8000, label: 'binary download to report first chunk progress' })
    const downloadStage = join(clientDir('devin', downloadCancelEnv), `staging-${downloadJobId}`)
    ok(existsSync(downloadStage), 'streaming download has staging directory while running')
    const midDownload = getAgentClientJob('devin')
    same(midDownload.bytesDownloaded, 11, 'JobSnapshot streams bytesDownloaded while running')
    same(midDownload.totalBytes, 999999)
    same(midDownload.logs.some((line) => line.startsWith('下载开始：https://static.devin.ai/cli/')), true)
    const downloadCancel = await handleAgentClientAction({ action: 'cancel', provider: 'devin' }, downloadCancelOpts)
    same(downloadCancel.status, 200)
    same(downloadCancel.body.ok, true)
    same(downloadCancel.body.job.id, downloadJobId)
    same(downloadCancel.body.job.status, 'cancelled')
    same(downloadCancel.body.job.errorCode, 'CANCELLED')
    same(downloadCancel.body.job.error, '任务已取消')
    same(downloadCancel.body.job.cancelRequested, true)
    includes(downloadCancel.body.job.logs.join('\n'), '任务已取消，已清理 staging 临时目录')
    ok(downloadCancel.body.job.logs.length > 0 && downloadCancel.body.job.logs.length <= 20)
    eq(downloadCancelEvents, [], 'cancelled download never calls onMutated')
    notOk(existsSync(downloadStage), 'cancel cleans download staging and partial file')
    eq(readdirSync(clientDir('devin', downloadCancelEnv)).filter((name) => name.startsWith('staging-')), [])
    notOk(existsSync(join(clientDir('devin', downloadCancelEnv), 'active.json')))
    same((await waitForAgentClientJob(downloadJobId, { timeoutMs: 1000 })).status, 'cancelled')
    same(loadClientState(downloadCancelEnv).providers.devin, undefined)
    // Do not assert streamCancelled strictly: body reader cancellation is implementation-dependent; record it as evidence.
    evidence.cancel = { jobCancelled: cancelResult.body.job.status, childKilled, downloadCancelled: downloadCancel.body.job.status, streamCancelled, streamPullCount, pendingJobLogs: cancelResult.body.job.logs.length }
  })

  // =========================================================================
  // 8. Grok plugin fake-ctx route: GET/POST /api/provider-agent-clients
  // =========================================================================
  await runSection('8. Fake ctx registers /api/provider-agent-clients; GET refresh, POST passthrough and Google ACP re-projection', async () => {
    const routeEnv = makeZone('http-route')
    const originalProcessEnv = { ...process.env }
    const routes = new Map()
    const disposers = []
    const providers = []
    // Seed an installed managed Antigravity slot + a system agy + a saved Google account for projectGoogleAcp.
    // The official system agy lives in %LOCALAPPDATA%\agy\bin on Windows and in
    // ~/.local/bin on POSIX; process.env.HOME is redirected to routeEnv below.
    const routeSystemAgy = HOST_PLATFORM === 'win32'
      ? join(routeEnv.LOCALAPPDATA, 'agy', 'bin', 'agy.exe')
      : join(routeEnv.HOME, '.local', 'bin', 'agy')
    mkdirSync(dirname(routeSystemAgy), { recursive: true })
    writeFileSync(routeSystemAgy, 'system agy route fixture\n')
    const routeSlotDir = join(clientDir('google-ai-plan', routeEnv), 'versions', 'slot-route-1')
    mkdirSync(routeSlotDir, { recursive: true })
    writeFileSync(join(routeSlotDir, 'agy.exe'), 'managed agy route fixture\n')
    writeFileSync(join(clientDir('google-ai-plan', routeEnv), 'active.json'), JSON.stringify({
      providerId: 'google-ai-plan', registryId: 'antigravity-acp', slotId: 'slot-route-1', version: '1.6.4',
      launchMode: 'native', command: 'agy.exe', archiveKind: 'single', args: ['acp'], env: {}, integrityMode: 'sha512',
      integrityVerified: true, sha256: 'a'.repeat(64), sha512: 'b'.repeat(128), requestedTarget: 'locked', npmPackage: '',
      installedAt: new Date().toISOString(),
    }))
    saveClientState({ version: 1, providers: { 'google-ai-plan': { sourcePreference: 'managed', pendingCleanup: false, pendingCleanupSlots: [] } } }, routeEnv)
    const routeManagedAgy = join(routeSlotDir, 'agy.exe')
    const routeGoogleAccountDir = join(routeEnv.DSH_HOME, 'provider-google-auth', 'google-user')
    mkdirSync(routeGoogleAccountDir, { recursive: true })
    writeFileSync(join(routeEnv.DSH_HOME, 'provider-google-accounts.json'), JSON.stringify({
      version: 1,
      accounts: [{ id: 'google-user', email: 'u@example.com', label: 'Work', dir: routeGoogleAccountDir }],
      active: 'google-user',
    }))
    let editorConfig = {
      agents: {
        grok: { name: 'keep-grok', catalogId: 'grok-build' },
        'google-ai-plan': { name: 'Antigravity · stale', catalogId: 'antigravity-acp', runtime: 'antigravity', command: 'old-agy', args: ['old-agy', 'acp'] },
      },
    }
    let editorEditCalls = 0
    const fakeEditorEntry = { options: { id: 'dsh-acp-adapter' } }
    const fakeConfigEditor = {
      entries() { return [fakeEditorEntry] },
      async edit(entry, updater) {
        same(entry, fakeEditorEntry)
        editorConfig = updater(editorConfig)
        editorEditCalls += 1
      },
    }
    const routeChild = {
      connection: { fetch: { register(definition) { routes.set(definition.path, definition); return () => {} } } },
      effect(factory) {
        const disposer = factory()
        if (typeof disposer === 'function') disposers.push(disposer)
        return () => {}
      },
      logger: { info() {}, warn() {}, error() {} },
    }
    const ctx = {
      subagents: { registerProvider(provider) { providers.push(provider) } },
      configEditor: fakeConfigEditor,
      logger: { info() {}, warn() {}, error() {} },
      effect(factory) {
        const disposer = factory()
        if (typeof disposer === 'function') disposers.push(disposer)
        return () => {}
      },
      inject(dependencies, callback) {
        if (Array.isArray(dependencies) && dependencies.includes('connection')) callback(routeChild)
      },
    }
    try {
      for (const [key, value] of Object.entries(routeEnv)) process.env[key] = value
      delete process.env.GROK_BUILD_AGENT_COMMAND
      process.env.DSH_HOME = routeEnv.DSH_HOME
      process.env.GROK_HOME = routeEnv.GROK_HOME
      process.env.PATH = routeEnv.PATH
      process.env.Path = routeEnv.PATH
      applyGrokAgent(ctx, { enabled: true, command: '' })
      const route = routes.get('/api/provider-agent-clients')
      ok(route !== undefined, 'apply() registered /api/provider-agent-clients')
      eq(route.methods, ['GET', 'POST'])
      same(route.requestBody, 'buffered')
      same(typeof route.fetch, 'function')
      ok(routes.has('/api/provider-external-agents'), 'registerExternalAgents route also registered in fake ctx')

      // GET without refresh.
      const getResponse = await route.fetch({ method: 'GET', url: '/api/provider-agent-clients' })
      same(getResponse.status, 200)
      const getBody = await getResponse.json()
      same(getBody.ok, true)
      same(getBody.version, 1)
      same(getBody.providers.length, 12)
      eq(getBody.providers.map((row) => row.id), [...CLIENT_PROVIDER_IDS])
      same(getBody.platformKey, HOST_PLATFORM_KEY)
      same(getBody.clientsRoot, clientsRoot(routeEnv))
      same(getBody.registrySource, 'adapter')
      same(Array.isArray(getBody.jobs), true)
      same(getBody.providers[0].id, 'google-ai-plan', 'GET providers[0] is google-ai-plan')
      const getGoogleRow = getBody.providers.find((row) => row.id === 'google-ai-plan')
      same(getGoogleRow.installKind, 'managed')
      same(getGoogleRow.registryId, 'antigravity-acp')
      same(getGoogleRow.lockedVersion, '1.6.4')
      same(getGoogleRow.integrityMode, 'sha512')
      same(getGoogleRow.platformSupported, true)
      same(getGoogleRow.managedInstalled, true)
      same(getGoogleRow.systemInstalled, true)
      same(getGoogleRow.systemPath, routeSystemAgy)
      same(getGoogleRow.effectiveSource, 'managed')
      same(getGoogleRow.systemAdopted, false)
      same(getGoogleRow.sourcePreference, 'managed')
      same(getBody.providers.find((row) => row.id === 'kiro').id, 'kiro')

      // GET with ?refresh=1 accepts a relative request URL.
      const getRefreshResponse = await route.fetch({ method: 'GET', url: '/api/provider-agent-clients?refresh=1' })
      same(getRefreshResponse.status, 200)
      const getRefreshBody = await getRefreshResponse.json()
      same(getRefreshBody.ok, true)
      same(getRefreshBody.providers.length, 12)

      // POST action passthrough: refresh and cancel.
      const postRefresh = await route.fetch({
        method: 'POST', url: '/api/provider-agent-clients',
        json: async () => ({ action: 'refresh' }),
      })
      same(postRefresh.status, 200)
      const postRefreshBody = await postRefresh.json()
      same(postRefreshBody.ok, true)
      same(postRefreshBody.providers.length, 12)
      const postCancel = await route.fetch({
        method: 'POST', url: '/api/provider-agent-clients',
        json: async () => ({ action: 'cancel', provider: 'github-copilot' }),
      })
      same(postCancel.status, 200)
      const postCancelBody = await postCancel.json()
      same(postCancelBody.ok, true)
      same(postCancelBody.job, null)
      same(postCancelBody.providers.length, 12)

      // POST forbidden / external / unknown provider / unknown action mappings.
      const postForbidden = await route.fetch({
        method: 'POST', url: '/api/provider-agent-clients',
        json: async () => ({ action: 'install', provider: 'claude-code' }),
      })
      same(postForbidden.status, 400)
      const forbiddenBody = await postForbidden.json()
      same(forbiddenBody.code, 'FORBIDDEN_PROVIDER')
      same(forbiddenBody.error, 'Agent Provider "claude-code" is permanently unsupported in Provider Hub')
      // Google AI Plan is managed now; successful mutations re-project its ACP profile through projectGoogleAcp.
      const postUseSystem = await route.fetch({
        method: 'POST', url: '/api/provider-agent-clients',
        json: async () => ({ action: 'use-system', provider: 'google-ai-plan' }),
      })
      same(postUseSystem.status, 200)
      const useSystemBody = await postUseSystem.json()
      same(useSystemBody.ok, true)
      const useSystemGoogle = useSystemBody.providers.find((row) => row.id === 'google-ai-plan')
      same(useSystemGoogle.installKind, 'managed')
      same(useSystemGoogle.lockedVersion, '1.6.4')
      same(useSystemGoogle.integrityMode, 'sha512')
      same(useSystemGoogle.managedInstalled, true)
      same(useSystemGoogle.systemInstalled, true)
      same(useSystemGoogle.sourcePreference, 'system')
      same(useSystemGoogle.effectiveSource, 'system')
      same(useSystemGoogle.systemAdopted, false, 'use-system with a managed copy installed is not systemAdopted')
      same(useSystemGoogle.conflict, '')
      same(useSystemGoogle.systemPath, routeSystemAgy)
      same(editorEditCalls, 1)
      let googleProfile = editorConfig.agents['google-ai-plan']
      same(googleProfile.name, 'Antigravity · u@example.com')
      same(googleProfile.catalogId, 'antigravity-acp')
      same(googleProfile.runtime, 'antigravity')
      same(googleProfile.command, process.execPath)
      same(googleProfile.args[0], fileURLToPath(new URL('../../dist/agy-acp-proxy.js', import.meta.url)))
      same(googleProfile.args[1], routeSystemAgy, 'use-system projects the system agy.exe path')
      eq(googleProfile.args.slice(2), [
        'acp', '--disable-telemetry', '--include-default-customizations=false',
        '--gemini-dir', join(routeGoogleAccountDir, '.gemini'), '--app-data-dir', 'antigravity-cli',
      ])
      same(googleProfile.env.GROK_HOME, undefined)
      same(googleProfile.env.AGY_CLI_DISABLE_AUTO_UPDATE, 'true')
      same(googleProfile.env.ANTIGRAVITY_GEMINI_DIR, join(routeGoogleAccountDir, '.gemini'))
      same(googleProfile.env.HOME, routeGoogleAccountDir)
      same(googleProfile.env.USERPROFILE, routeGoogleAccountDir)
      same(googleProfile.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1')
      same(googleProfile.env.DSH_ACP_ANTIGRAVITY_ALLOW_DSH_TOOLS, '1')
      same(editorConfig.agents.grok.name, 'keep-grok')
      same(editorConfig.agents.grok.catalogId, 'grok-build')

      const postUseManaged = await route.fetch({
        method: 'POST', url: '/api/provider-agent-clients',
        json: async () => ({ action: 'use-managed', provider: 'google-ai-plan' }),
      })
      same(postUseManaged.status, 200)
      const useManagedBody = await postUseManaged.json()
      same(useManagedBody.ok, true)
      const useManagedGoogle = useManagedBody.providers.find((row) => row.id === 'google-ai-plan')
      same(useManagedGoogle.sourcePreference, 'managed')
      same(useManagedGoogle.effectiveSource, 'managed')
      same(useManagedGoogle.systemAdopted, false)
      same(useManagedGoogle.managedInstalled, true)
      same(useManagedGoogle.systemInstalled, true)
      same(editorEditCalls, 2)
      googleProfile = editorConfig.agents['google-ai-plan']
      same(googleProfile.args[1], routeManagedAgy, 'use-managed projects the managed slot agy.exe path')
      same(googleProfile.name, 'Antigravity · u@example.com')
      same(googleProfile.catalogId, 'antigravity-acp')
      same(googleProfile.command, process.execPath)
      same(editorConfig.agents.grok.name, 'keep-grok')
      same(editorConfig.agents.grok.catalogId, 'grok-build')

      const postUninstall = await route.fetch({
        method: 'POST', url: '/api/provider-agent-clients',
        json: async () => ({ action: 'uninstall', provider: 'google-ai-plan' }),
      })
      same(postUninstall.status, 200)
      const uninstallBody = await postUninstall.json()
      same(uninstallBody.ok, true)
      same(uninstallBody.pendingCleanup, false)
      eq(uninstallBody.pendingCleanupSlots, [])
      same(uninstallBody.job, null)
      same(uninstallBody.providers.length, 12)
      const uninstallGoogle = uninstallBody.providers.find((row) => row.id === 'google-ai-plan')
      same(uninstallGoogle.managedInstalled, false)
      same(uninstallGoogle.systemInstalled, true)
      same(uninstallGoogle.sourcePreference, 'auto')
      same(uninstallGoogle.effectiveSource, 'system')
      same(uninstallGoogle.systemAdopted, true, 'uninstall drops managed copy and falls back to adopted system agy')
      same(uninstallGoogle.conflict, 'system-installed')
      same(editorEditCalls, 3)
      googleProfile = editorConfig.agents['google-ai-plan']
      same(googleProfile.args[1], routeSystemAgy, 'uninstall re-projects the system agy path')
      same(editorConfig.agents.grok.name, 'keep-grok')
      notOk(existsSync(routeManagedAgy), 'uninstall removed the managed slot executable')
      ok(existsSync(routeSystemAgy), 'uninstall did not touch the temp system agy fixture')

      const postUnknown = await route.fetch({
        method: 'POST', url: '/api/provider-agent-clients',
        json: async () => ({ action: 'install', provider: 'not-a-real-client' }),
      })
      same(postUnknown.status, 400)
      same((await postUnknown.json()).code, 'UNKNOWN_PROVIDER')
      const postUnknownAction = await route.fetch({
        method: 'POST', url: '/api/provider-agent-clients',
        json: async () => ({ action: 'launch-rocket', provider: 'github-copilot' }),
      })
      same(postUnknownAction.status, 400)
      same((await postUnknownAction.json()).code, 'UNKNOWN_ACTION')

      // POST invalid JSON is caught inside the route (never reaches handleAgentClientAction).
      const postInvalid = await route.fetch({
        method: 'POST', url: '/api/provider-agent-clients',
        json: async () => { throw new SyntaxError('Unexpected token') },
      })
      same(postInvalid.status, 400)
      const invalidBody = await postInvalid.json()
      same(invalidBody.ok, false)
      same(invalidBody.code, 'INVALID_JSON')
      same(invalidBody.error, '请求 JSON 无效')

      same(providers.length >= 1, true, 'fake ctx received registered providers')
      evidence.httpRoute = { path: route.path, methods: route.methods, getProviders: getBody.providers.length, invalidJsonStatus: postInvalid.status, registeredRoutes: [...routes.keys()].length, editorEditCalls, projectedArgs: [...googleProfile.args] }
    } finally {
      for (const disposer of disposers) { try { disposer() } catch {} }
      for (const key of Object.keys(process.env)) if (!(key in originalProcessEnv)) delete process.env[key]
      for (const [key, value] of Object.entries(originalProcessEnv)) process.env[key] = value
    }
  })

  // =========================================================================
  // 9. Antigravity agy CLI: SHA-512 single-file / tar.gz installs + mismatch
  // =========================================================================
  await runSection('9. Antigravity managed installs: Windows single .exe and Linux tar.gz with SHA-512, tampered/mismatch cleanup', async () => {
    const captureEvents = (list) => (event) => list.push(JSON.parse(JSON.stringify(event)))

    // --- Windows x64: single-file agy.exe + matching sha512 ---
    const winEnv = makeZone('google-win-install')
    const winEvents = []
    const winPayload = Buffer.from('MZ antigravity single-file fixture payload\n')
    const winSha512 = sha512Hex(winPayload)
    const winSha256 = sha256Hex(winPayload)
    const winUrl = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/windows-x64/cli_windows_x64.exe'
    const winRegistry = [{
      id: 'antigravity-acp', version: '1.6.4',
      distribution: { binary: { 'windows-x86_64': { archive: winUrl, sha512: winSha512, cmd: './agy.exe', args: ['acp'] } } },
    }]
    const winFetch = fakeFetch({ [winUrl]: () => bytesResponse(winPayload) })
    const winAccepted = await handleAgentClientAction({ action: 'install', provider: 'google-ai-plan' }, {
      env: winEnv, platform: 'win32', arch: 'x64', registryAgents: winRegistry, fetchImpl: winFetch,
      probeSystemVersion: () => '', onMutated: captureEvents(winEvents),
    })
    same(winAccepted.status, 202)
    same(winAccepted.body.job.providerId, 'google-ai-plan')
    const winJob = await waitForAgentClientJob('google-ai-plan', { timeoutMs: 15000 })
    same(winJob.status, 'succeeded', `google-ai-plan win install error: ${winJob.error}`)
    same(winJob.result.version, '1.6.4')
    same(winJob.result.launchMode, 'native')
    same(winJob.result.integrityMode, 'sha512')
    same(winJob.result.integrityVerified, true)
    same(winJob.result.sha256, winSha256)
    same(winJob.result.sha512, winSha512)
    same(winJob.result.sourcePreference, 'managed')
    same(winJob.result.pendingCleanup, false)
    same(winJob.result.requestedTarget, 'locked')
    same(winFetch.calls.length, 1)
    same(winFetch.calls[0].url, winUrl)
    includes(winJob.logs.join('\n'), `SHA-512 校验通过：${winSha512}`)
    includes(winJob.logs.join('\n'), `下载完成：${winPayload.length} 字节，sha256=${winSha256}，sha512=${winSha512}`)
    includes(winJob.logs.join('\n'), '安装单文件二进制：./agy.exe')
    includes(winJob.logs.join('\n'), '任务完成：版本 1.6.4')
    const winActivePath = join(clientDir('google-ai-plan', winEnv), 'active.json')
    const winActive = JSON.parse(readFileSync(winActivePath, 'utf8'))
    same(winActive.providerId, 'google-ai-plan')
    same(winActive.registryId, 'antigravity-acp')
    same(winActive.version, '1.6.4')
    same(winActive.launchMode, 'native')
    same(winActive.command, 'agy.exe')
    same(winActive.archiveKind, 'single')
    same(winActive.distribution, 'binary')
    eq(winActive.args, ['acp'])
    same(winActive.integrityMode, 'sha512')
    same(winActive.integrityVerified, true)
    same(winActive.sha256, winSha256)
    same(winActive.sha512, winSha512)
    same(winActive.npmPackage ?? '', '')
    same(winActive.requestedTarget, 'locked')
    const winExe = join(clientDir('google-ai-plan', winEnv), 'versions', winActive.slotId, 'agy.exe')
    eq(readFileSync(winExe), winPayload)
    eq(readdirSync(clientDir('google-ai-plan', winEnv)).filter((name) => name.startsWith('staging-')), [])
    const winLaunch = resolveManagedClientLaunch('google-ai-plan', { env: winEnv, platform: 'win32', arch: 'x64' })
    same(winLaunch.installed, true)
    same(winLaunch.kind, 'managed')
    same(winLaunch.launchMode, 'native')
    same(winLaunch.command, winExe)
    eq(winLaunch.argsPrefix, [])
    eq(winLaunch.args, ['acp'])
    same(winLaunch.version, '1.6.4')
    same(winLaunch.lockedVersion, '1.6.4')
    same(winLaunch.integrityMode, 'sha512')
    same(winLaunch.integrityVerified, true)
    same(winLaunch.sha256, winSha256)
    same(winLaunch.sha512, winSha512)
    same(winLaunch.npmPackage, '')
    same(winLaunch.distribution, 'binary')
    same(winEvents.length, 1)
    same(winEvents[0].providerId, 'google-ai-plan')
    same(winEvents[0].action, 'install')
    same(winEvents[0].job.result.integrityMode, 'sha512')
    const winStatus = await getAgentClientStatus('google-ai-plan', { env: winEnv, platform: 'win32', arch: 'x64', probeSystemVersion: () => '', versionCache: new Map() })
    same(winStatus.managedInstalled, true)
    same(winStatus.managedVersion, '1.6.4')
    same(winStatus.lockedVersion, '1.6.4')
    same(winStatus.integrityMode, 'sha512')
    same(winStatus.systemInstalled, false)
    same(winStatus.systemAdopted, false)
    same(winStatus.effectiveSource, 'managed')

    // --- Linux x64: tar.gz with ./antigravity entry + matching sha512 ---
    const linuxEnv = makeZone('google-linux-install')
    const linuxEvents = []
    const linuxPayload = Buffer.from('#!/bin/sh\necho antigravity-linux-fixture\n')
    const linuxSha512 = sha512Hex(linuxPayload)
    const linuxTar = buildTarGz([{ name: './antigravity', data: linuxPayload, mode: 0o755 }])
    const linuxUrl = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/linux-x64/cli_linux_x64.tar.gz'
    const linuxRegistry = [{
      id: 'antigravity-acp', version: '1.6.4',
      distribution: { binary: { 'linux-x86_64': { archive: linuxUrl, sha512: sha512Hex(linuxTar), cmd: './antigravity', args: ['acp'] } } },
    }]
    const linuxFetch = fakeFetch({ [linuxUrl]: () => bytesResponse(linuxTar) })
    const linuxAccepted = await handleAgentClientAction({ action: 'install', provider: 'google-ai-plan' }, {
      env: linuxEnv, platform: 'linux', arch: 'x64', registryAgents: linuxRegistry, fetchImpl: linuxFetch,
      probeSystemVersion: () => '', onMutated: captureEvents(linuxEvents),
    })
    same(linuxAccepted.status, 202)
    const linuxJob = await waitForAgentClientJob('google-ai-plan', { timeoutMs: 15000 })
    same(linuxJob.status, 'succeeded', `google-ai-plan linux install error: ${linuxJob.error}`)
    same(linuxJob.result.version, '1.6.4')
    same(linuxJob.result.launchMode, 'native')
    same(linuxJob.result.integrityMode, 'sha512')
    same(linuxJob.result.integrityVerified, true)
    same(linuxJob.result.sha256, sha256Hex(linuxTar))
    same(linuxJob.result.sha512, sha512Hex(linuxTar))
    includes(linuxJob.logs.join('\n'), `SHA-512 校验通过：${sha512Hex(linuxTar)}`)
    includes(linuxJob.logs.join('\n'), `sha512=${sha512Hex(linuxTar)}`)
    includes(linuxJob.logs.join('\n'), '校验并解压 tar.gz 归档到 staging')
    const linuxActive = JSON.parse(readFileSync(join(clientDir('google-ai-plan', linuxEnv), 'active.json'), 'utf8'))
    same(linuxActive.registryId, 'antigravity-acp')
    same(linuxActive.command, 'antigravity')
    same(linuxActive.archiveKind, 'tar.gz')
    eq(linuxActive.args, ['acp'])
    same(linuxActive.integrityMode, 'sha512')
    same(linuxActive.integrityVerified, true)
    same(linuxActive.sha256, sha256Hex(linuxTar))
    same(linuxActive.sha512, sha512Hex(linuxTar))
    const linuxExe = join(clientDir('google-ai-plan', linuxEnv), 'versions', linuxActive.slotId, 'antigravity')
    eq(readFileSync(linuxExe), linuxPayload)
    if (HOST_PLATFORM !== 'win32') same(statSync(linuxExe).mode & 0o777, 0o755, 'POSIX Antigravity linux executable mode 0755')
    eq(readdirSync(clientDir('google-ai-plan', linuxEnv)).filter((name) => name.startsWith('staging-')), [])
    const linuxLaunch = resolveManagedClientLaunch('google-ai-plan', { env: linuxEnv, platform: 'linux', arch: 'x64' })
    same(linuxLaunch.installed, true)
    same(linuxLaunch.launchMode, 'native')
    same(linuxLaunch.command, linuxExe)
    eq(linuxLaunch.args, ['acp'])
    same(linuxLaunch.version, '1.6.4')
    same(linuxLaunch.integrityMode, 'sha512')
    same(linuxLaunch.integrityVerified, true)
    same(linuxLaunch.sha256, sha256Hex(linuxTar))
    same(linuxLaunch.sha512, sha512Hex(linuxTar))
    same(linuxEvents.length, 1)
    same(linuxEvents[0].providerId, 'google-ai-plan')
    same(linuxEvents[0].action, 'install')

    // --- Tampered payload bytes: expected sha512 of original, fetched bytes altered -> SHA512_MISMATCH ---
    const badEnv = makeZone('google-sha512-mismatch')
    const badEvents = []
    const originalPayload = Buffer.from('MZ original antigravity payload\n')
    const tamperedPayload = Buffer.from(originalPayload)
    tamperedPayload[0] ^= 0xff
    const badUrl = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/windows-x64/tampered.exe'
    const badRegistry = [{
      id: 'antigravity-acp', version: '1.6.4',
      distribution: { binary: { 'windows-x86_64': { archive: badUrl, sha512: sha512Hex(originalPayload), cmd: './agy.exe', args: ['acp'] } } },
    }]
    const badFetch = fakeFetch({ [badUrl]: () => bytesResponse(tamperedPayload) })
    const badAccepted = await handleAgentClientAction({ action: 'install', provider: 'google-ai-plan' }, {
      env: badEnv, platform: 'win32', arch: 'x64', registryAgents: badRegistry, fetchImpl: badFetch,
      probeSystemVersion: () => '', onMutated: captureEvents(badEvents),
    })
    same(badAccepted.status, 202)
    const badJob = await waitForAgentClientJob('google-ai-plan', { timeoutMs: 15000 })
    same(badJob.status, 'failed')
    same(badJob.errorCode, 'SHA512_MISMATCH')
    same(badJob.error, `SHA-512 校验失败：期望 ${sha512Hex(originalPayload)}，实际 ${sha512Hex(tamperedPayload)}`)
    same(badJob.result, null)
    includes(badJob.logs.join('\n'), '任务失败（SHA512_MISMATCH）')
    includes(badJob.logs.join('\n'), `sha512=${sha512Hex(tamperedPayload)}`)
    same(badEvents.length, 0)
    notOk(existsSync(join(clientDir('google-ai-plan', badEnv), 'active.json')))
    ok(!existsSync(join(clientDir('google-ai-plan', badEnv), 'versions')) || readdirSync(join(clientDir('google-ai-plan', badEnv), 'versions')).length === 0)
    eq(readdirSync(clientDir('google-ai-plan', badEnv)).filter((name) => name.startsWith('staging-')), [])
    same(loadClientState(badEnv).providers['google-ai-plan'], undefined)
    same(resolveManagedClientLaunch('google-ai-plan', { env: badEnv, platform: 'win32', arch: 'x64' }).installed, false)

    // --- sha512 matches but sha256 also supplied and mismatches -> SHA256_MISMATCH, no slot ---
    const bothEnv = makeZone('google-sha256-secondary-mismatch')
    const bothEvents = []
    const bothPayload = Buffer.from('MZ antigravity both-hash fixture\n')
    const wrongSha256 = 'f'.repeat(64)
    const bothUrl = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/windows-x64/both-hashes.exe'
    const bothRegistry = [{
      id: 'antigravity-acp', version: '1.6.4',
      distribution: { binary: { 'windows-x86_64': { archive: bothUrl, sha512: sha512Hex(bothPayload), sha256: wrongSha256, cmd: './agy.exe', args: ['acp'] } } },
    }]
    const bothFetch = fakeFetch({ [bothUrl]: () => bytesResponse(bothPayload) })
    const bothAccepted = await handleAgentClientAction({ action: 'install', provider: 'google-ai-plan' }, {
      env: bothEnv, platform: 'win32', arch: 'x64', registryAgents: bothRegistry, fetchImpl: bothFetch,
      probeSystemVersion: () => '', onMutated: captureEvents(bothEvents),
    })
    same(bothAccepted.status, 202)
    const bothJob = await waitForAgentClientJob('google-ai-plan', { timeoutMs: 15000 })
    same(bothJob.status, 'failed')
    same(bothJob.errorCode, 'SHA256_MISMATCH')
    same(bothJob.error, `SHA-256 校验失败：期望 ${wrongSha256}，实际 ${sha256Hex(bothPayload)}`)
    same(bothJob.result, null)
    includes(bothJob.logs.join('\n'), `SHA-512 校验通过：${sha512Hex(bothPayload)}`)
    includes(bothJob.logs.join('\n'), '任务失败（SHA256_MISMATCH）')
    same(bothEvents.length, 0)
    notOk(existsSync(join(clientDir('google-ai-plan', bothEnv), 'active.json')))
    ok(!existsSync(join(clientDir('google-ai-plan', bothEnv), 'versions')) || readdirSync(join(clientDir('google-ai-plan', bothEnv), 'versions')).length === 0)
    eq(readdirSync(clientDir('google-ai-plan', bothEnv)).filter((name) => name.startsWith('staging-')), [])

    evidence.antigravity = { winVersion: winActive.version, winIntegrity: winActive.integrityMode, linuxCommand: linuxActive.command, linuxSha512: linuxActive.sha512, tamperedErrorCode: badJob.errorCode, secondaryErrorCode: bothJob.errorCode }
  })

  // =========================================================================
  // 10. Antigravity system adoption, conflict, takeover and preference flow
  // =========================================================================
  await runSection('10. Antigravity systemAdopted states, 409 SYSTEM_CONFLICT, takeover, use-system/use-managed, install+takeover, uninstall', async () => {
    const captureEvents = (list) => (event) => list.push(JSON.parse(JSON.stringify(event)))
    const platform = 'win32'
    const arch = 'x64'
    const payload = Buffer.from('MZ antigravity system lifecycle fixture\n')
    const url = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/windows-x64/system-lifecycle.exe'
    const registryAgents = [{
      id: 'antigravity-acp', version: '1.6.4',
      distribution: { binary: { 'windows-x86_64': { archive: url, sha512: sha512Hex(payload), cmd: './agy.exe', args: ['acp'] } } },
    }]

    // Neither system nor managed -> systemAdopted false.
    const bareEnv = makeZone('google-system-bare')
    const bareStatus = await getAgentClientStatus('google-ai-plan', { env: bareEnv, platform, arch, probeSystemVersion: () => '1.6.4', versionCache: new Map() })
    same(bareStatus.managedInstalled, false)
    same(bareStatus.systemInstalled, false)
    same(bareStatus.systemPath, '')
    same(bareStatus.effectiveSource, 'missing')
    same(bareStatus.conflict, '')
    same(bareStatus.systemAdopted, false)

    const env = makeZone('google-system-lifecycle')
    const systemPath = join(env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe')
    mkdirSync(dirname(systemPath), { recursive: true })
    writeFileSync(systemPath, 'system-agy-original-bytes\n')
    const systemBefore = readFileSync(systemPath)
    const events = []
    const fetchImpl = fakeFetch({ [url]: () => bytesResponse(payload) })
    const opts = { env, platform, arch, registryAgents, fetchImpl, probeSystemVersion: () => '1.6.4', versionCache: new Map(), onMutated: captureEvents(events) }

    // System installed, no managed: adopted, conflict, 409 bare install.
    const before = await getAgentClientStatus('google-ai-plan', opts)
    same(before.installKind, 'managed')
    same(before.lockedVersion, '1.6.4')
    same(before.integrityMode, 'sha512')
    same(before.systemInstalled, true)
    same(before.systemPath, systemPath)
    same(before.systemVersion, '1.6.4')
    same(before.systemAdopted, true)
    same(before.managedInstalled, false)
    same(before.effectiveSource, 'system')
    same(before.conflict, 'system-installed')
    same(before.sourcePreference, 'auto')
    const listBefore = await listAgentClientsStatus({ ...opts, versionCache: new Map() })
    same(listBefore.providers[0].id, 'google-ai-plan')
    same(listBefore.providers[0].systemAdopted, true)
    same(listBefore.providers[0].systemPath, systemPath)
    same(listBefore.providers[0].effectiveSource, 'system')
    same(listBefore.providers[0].lockedVersion, '1.6.4')
    same(listBefore.providers[0].integrityMode, 'sha512')

    const conflict = await handleAgentClientAction({ action: 'install', provider: 'google-ai-plan' }, opts)
    same(conflict.status, 409)
    same(conflict.body.ok, false)
    same(conflict.body.code, 'SYSTEM_CONFLICT')
    same(conflict.body.provider, 'google-ai-plan')
    same(conflict.body.systemPath, systemPath)
    same(conflict.body.systemVersion, '1.6.4')
    same(conflict.body.error, '检测到系统已安装该客户端，请确认接管或继续使用系统安装。')
    same(fetchImpl.calls.length, 0)
    same(events.length, 0)
    notOk(existsSync(join(clientDir('google-ai-plan', env), 'active.json')))
    eq(readFileSync(systemPath), systemBefore)

    // takeover action -> installed isolated slot, pref managed, systemAdopted false.
    const takeoverAccepted = await handleAgentClientAction({ action: 'takeover', provider: 'google-ai-plan' }, opts)
    same(takeoverAccepted.status, 202)
    same(takeoverAccepted.body.job.action, 'takeover')
    const takeoverJob = await waitForAgentClientJob('google-ai-plan', { timeoutMs: 15000 })
    same(takeoverJob.status, 'succeeded', `google-ai-plan takeover error: ${takeoverJob.error}`)
    same(takeoverJob.result.version, '1.6.4')
    same(takeoverJob.result.launchMode, 'native')
    same(takeoverJob.result.integrityMode, 'sha512')
    same(takeoverJob.result.integrityVerified, true)
    same(takeoverJob.result.sha256, sha256Hex(payload))
    same(takeoverJob.result.sha512, sha512Hex(payload))
    same(takeoverJob.result.sourcePreference, 'managed')
    same(takeoverJob.result.pendingCleanup, false)
    eq(readFileSync(systemPath), systemBefore, 'takeover never modifies the system agy CLI')
    const afterTakeover = await getAgentClientStatus('google-ai-plan', { ...opts, versionCache: new Map() })
    same(afterTakeover.managedInstalled, true)
    same(afterTakeover.systemInstalled, true)
    same(afterTakeover.systemPath, systemPath)
    same(afterTakeover.sourcePreference, 'managed')
    same(afterTakeover.effectiveSource, 'managed')
    same(afterTakeover.systemAdopted, false, 'managed installed -> systemAdopted false')
    same(afterTakeover.conflict, '')
    const managedLaunch = resolveManagedClientLaunch('google-ai-plan', { env, platform, arch })
    const managedExe = managedLaunch.command
    const activeAfterTakeover = JSON.parse(readFileSync(join(clientDir('google-ai-plan', env), 'active.json'), 'utf8'))
    same(managedLaunch.version, '1.6.4')
    same(managedLaunch.sha512, sha512Hex(payload))
    same(activeAfterTakeover.sha512, sha512Hex(payload))
    ok(existsSync(managedExe))
    eq(readFileSync(managedExe), payload)
    same(events.length, 1)
    same(events[0].action, 'takeover')
    same(events[0].providerId, 'google-ai-plan')

    // use-system: effectiveSource system but still managedInstalled -> systemAdopted false.
    const useSystem = await handleAgentClientAction({ action: 'use-system', provider: 'google-ai-plan' }, opts)
    same(useSystem.status, 200)
    same(useSystem.body.ok, true)
    same(useSystem.body.job, null)
    const afterUseSystem = await getAgentClientStatus('google-ai-plan', { ...opts, versionCache: new Map() })
    same(afterUseSystem.managedInstalled, true)
    same(afterUseSystem.systemInstalled, true)
    same(afterUseSystem.sourcePreference, 'system')
    same(afterUseSystem.effectiveSource, 'system')
    same(afterUseSystem.systemAdopted, false, 'use-system with managed copy present -> systemAdopted false')
    same(afterUseSystem.conflict, '')
    same(events.at(-1).action, 'use-system')
    eq(readFileSync(systemPath), systemBefore)

    const useManaged = await handleAgentClientAction({ action: 'use-managed', provider: 'google-ai-plan' }, opts)
    same(useManaged.status, 200)
    same(useManaged.body.ok, true)
    const afterUseManaged = await getAgentClientStatus('google-ai-plan', { ...opts, versionCache: new Map() })
    same(afterUseManaged.sourcePreference, 'managed')
    same(afterUseManaged.effectiveSource, 'managed')
    same(afterUseManaged.systemAdopted, false)
    same(afterUseManaged.managedInstalled, true)
    same(events.at(-1).action, 'use-managed')

    // Auto preference with managed installed -> managed wins, systemAdopted false.
    const autoState = loadClientState(env)
    autoState.providers['google-ai-plan'] = { ...autoState.providers['google-ai-plan'], sourcePreference: 'auto' }
    saveClientState(autoState, env)
    const afterAuto = await getAgentClientStatus('google-ai-plan', { ...opts, versionCache: new Map() })
    same(afterAuto.sourcePreference, 'auto')
    same(afterAuto.effectiveSource, 'managed')
    same(afterAuto.systemAdopted, false)

    // use-system + uninstallManaged: managed removed, pref system -> adopted true.
    const purge = await handleAgentClientAction({ action: 'use-system', provider: 'google-ai-plan', uninstallManaged: true }, opts)
    same(purge.status, 200)
    same(purge.body.ok, true)
    same(purge.body.pendingCleanup, false)
    eq(purge.body.pendingCleanupSlots, [])
    const afterPurge = await getAgentClientStatus('google-ai-plan', { ...opts, versionCache: new Map() })
    same(afterPurge.managedInstalled, false)
    same(afterPurge.sourcePreference, 'system')
    same(afterPurge.effectiveSource, 'system')
    same(afterPurge.systemInstalled, true)
    same(afterPurge.systemAdopted, true)
    same(afterPurge.conflict, 'system-installed')
    same(resolveManagedClientLaunch('google-ai-plan', { env, platform, arch }).installed, false)
    same(events.at(-1).action, 'use-system')
    eq(readFileSync(systemPath), systemBefore)

    // install + takeover:true succeeds while a system installation exists.
    const fetchCountBefore = fetchImpl.calls.length
    const installTakeover = await handleAgentClientAction({ action: 'install', provider: 'google-ai-plan', takeover: true }, opts)
    same(installTakeover.status, 202)
    same(installTakeover.body.job.action, 'takeover')
    same(installTakeover.body.job.mode, 'takeover')
    const installTakeoverJob = await waitForAgentClientJob('google-ai-plan', { timeoutMs: 15000 })
    same(installTakeoverJob.status, 'succeeded', `install+takeover error: ${installTakeoverJob.error}`)
    same(installTakeoverJob.result.version, '1.6.4')
    same(installTakeoverJob.result.sourcePreference, 'managed')
    same(installTakeoverJob.result.sha512, sha512Hex(payload))
    same(fetchImpl.calls.length, fetchCountBefore + 1)
    const afterInstallTakeover = await getAgentClientStatus('google-ai-plan', { ...opts, versionCache: new Map() })
    same(afterInstallTakeover.managedInstalled, true)
    same(afterInstallTakeover.sourcePreference, 'managed')
    same(afterInstallTakeover.effectiveSource, 'managed')
    same(afterInstallTakeover.systemAdopted, false)
    same(events.at(-1).action, 'takeover')
    eq(readFileSync(systemPath), systemBefore)

    // uninstall action -> preference auto, managed removed; adopted system remains.
    const uninstall = await handleAgentClientAction({ action: 'uninstall', provider: 'google-ai-plan' }, opts)
    same(uninstall.status, 200)
    same(uninstall.body.ok, true)
    same(uninstall.body.pendingCleanup, false)
    eq(uninstall.body.pendingCleanupSlots, [])
    same(uninstall.body.job, null)
    const afterUninstall = await getAgentClientStatus('google-ai-plan', { ...opts, versionCache: new Map() })
    same(afterUninstall.managedInstalled, false)
    same(afterUninstall.sourcePreference, 'auto')
    same(afterUninstall.effectiveSource, 'system')
    same(afterUninstall.systemInstalled, true)
    same(afterUninstall.systemAdopted, true)
    same(afterUninstall.conflict, 'system-installed')
    same(events.at(-1).action, 'uninstall')
    eq(readFileSync(systemPath), systemBefore)
    eq(events.map((event) => event.action), ['takeover', 'use-system', 'use-managed', 'use-system', 'takeover', 'uninstall'])
    evidence.systemAdopted = { bare: bareStatus.systemAdopted, noManaged: before.systemAdopted, managed: afterTakeover.systemAdopted, managedSystemPref: afterUseSystem.systemAdopted, purged: afterPurge.systemAdopted, uninstalled: afterUninstall.systemAdopted }
  })

  // =========================================================================
  // 11. resolveAgy(): legacy + managed auto/system/managed/uninstall/explicit
  // =========================================================================
  await runSection('11. resolveAgy legacy order and managed/explicit/use-system/use-managed/uninstall precedence', async () => {
    // resolveAgy() looks for the official system agy under the OS account home
    // on POSIX; point HOME at each temp zone so fixtures stay inside ROOT.
    const platform = HOST_PLATFORM
    const previousHome = process.env.HOME
    try {
      const systemAgyPath = (zone) => platform === 'win32'
        ? join(zone.LOCALAPPDATA, 'agy', 'bin', 'agy.exe')
        : join(zone.HOME, '.local', 'bin', 'agy')
      // Legacy (no managed installed) keeps configured-existing -> common paths -> 'agy'.
      const legacyEnv = makeZone('agy-legacy')
      if (platform !== 'win32') process.env.HOME = legacyEnv.HOME
      same(resolveAgy('', legacyEnv), 'agy')
      same(resolveAgy('   ', legacyEnv), 'agy')
      same(resolveAgy('/does/not/exist/agy.exe', legacyEnv), 'agy')
      const legacySystem = systemAgyPath(legacyEnv)
      mkdirSync(dirname(legacySystem), { recursive: true })
      writeFileSync(legacySystem, 'legacy system agy\n')
      same(resolveAgy('', legacyEnv), legacySystem)
      same(resolveAgy('/missing/configured.exe', legacyEnv), legacySystem, 'legacy skips non-existing configured path')
      const legacyExplicit = join(legacyEnv.DSH_HOME, 'explicit-legacy-agy.exe')
      writeFileSync(legacyExplicit, 'explicit legacy agy\n')
      same(resolveAgy(legacyExplicit, legacyEnv), legacyExplicit, 'legacy uses existing configured path')

      // Managed install + system candidate for auto/system/managed/uninstall precedence.
      const env = makeZone('agy-managed')
      if (platform !== 'win32') process.env.HOME = env.HOME
      const systemPath = systemAgyPath(env)
      mkdirSync(dirname(systemPath), { recursive: true })
      writeFileSync(systemPath, 'managed-test system agy\n')
      const payload = Buffer.from('MZ agy managed resolution fixture\n')
      const url = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/windows-x64/agy-resolution.exe'
      const registryAgents = [{
        id: 'antigravity-acp', version: '1.6.4',
        distribution: { binary: { 'windows-x86_64': { archive: url, sha512: sha512Hex(payload), cmd: './agy.exe', args: ['acp'] } } },
      }]
      const opts = { env, platform: 'win32', arch: 'x64', registryAgents, fetchImpl: fakeFetch({ [url]: () => bytesResponse(payload) }), probeSystemVersion: () => '1.6.4', versionCache: new Map() }
      const takeover = await handleAgentClientAction({ action: 'takeover', provider: 'google-ai-plan' }, opts)
      same(takeover.status, 202)
      same((await waitForAgentClientJob('google-ai-plan', { timeoutMs: 15000 })).status, 'succeeded')
      const managed = resolveManagedClientLaunch('google-ai-plan', { env, platform: 'win32', arch: 'x64' })
      same(managed.installed, true)
      const managedExe = managed.command
      ok(existsSync(managedExe))
      same(getClientSourcePreference('google-ai-plan', { env }), 'managed')
      same(resolveAgy('', env), managedExe, 'managed preference uses the isolated slot executable')
      same(resolveAgy('   ', env), managedExe)

      // Explicit non-empty configured wins even when managed is installed (even if path does not exist).
      same(resolveAgy('C:/explicit/agy.exe', env), 'C:/explicit/agy.exe')
      same(resolveAgy('  C:/explicit/trimmed.exe  ', env), 'C:/explicit/trimmed.exe')

      // Auto preference with managed installed: managed path still wins over existing system path.
      const autoState = loadClientState(env)
      autoState.providers['google-ai-plan'] = { ...autoState.providers['google-ai-plan'], sourcePreference: 'auto' }
      saveClientState(autoState, env)
      same(getClientSourcePreference('google-ai-plan', { env }), 'auto')
      same(resolveAgy('', env), managedExe, 'auto preference prefers managed over system')

      // use-system: common system location wins over the installed managed path.
      const useSystem = await handleAgentClientAction({ action: 'use-system', provider: 'google-ai-plan' }, opts)
      same(useSystem.status, 200)
      same(getClientSourcePreference('google-ai-plan', { env }), 'system')
      same(resolveAgy('', env), systemPath, 'system preference selects the LOCALAPPDATA agy.exe when present')
      same(resolveAgy('C:/explicit/agy.exe', env), 'C:/explicit/agy.exe', 'explicit configured still wins under system preference')

      // system preference -> PATH agy -> managed fallback.
      renameSync(systemPath, `${systemPath}.hidden`)
      const pathAgy = join(env.PATH, HOST_PLATFORM === 'win32' ? 'agy.exe' : 'agy')
      writeFileSync(pathAgy, 'path agy fixture\n')
      same(resolveAgy('', env), pathAgy, 'system preference falls back to agy on PATH when common path is absent')
      rmSync(pathAgy, { force: true })
      same(resolveAgy('', env), managedExe, 'system preference falls back to managed when system/PATH agy is absent')
      renameSync(`${systemPath}.hidden`, systemPath)
      same(resolveAgy('', env), systemPath)

      // use-managed switches back to the managed executable.
      const useManaged = await handleAgentClientAction({ action: 'use-managed', provider: 'google-ai-plan' }, opts)
      same(useManaged.status, 200)
      same(getClientSourcePreference('google-ai-plan', { env }), 'managed')
      same(resolveAgy('', env), managedExe, 'use-managed switches resolveAgy back to the managed executable')

      // uninstall removes managed copy; resolveAgy falls back to the existing system path.
      const uninstall = await handleAgentClientAction({ action: 'uninstall', provider: 'google-ai-plan' }, opts)
      same(uninstall.status, 200)
      same(getClientSourcePreference('google-ai-plan', { env }), 'auto')
      same(resolveManagedClientLaunch('google-ai-plan', { env, platform: 'win32', arch: 'x64' }).installed, false)
      same(resolveAgy('', env), systemPath, 'after uninstall resolveAgy returns the system path')
      rmSync(systemPath, { force: true })
      same(resolveAgy('', env), 'agy', 'after uninstall with no system agy resolveAgy returns bare agy')
      evidence.resolveAgy = { legacy: legacySystem, managed: managedExe, system: systemPath, pathFallback: pathAgy, afterUninstall: systemPath }
    } finally {
      if (platform !== 'win32') {
        if (previousHome === undefined) delete process.env.HOME
        else process.env.HOME = previousHome
      }
    }
  })

  // =========================================================================
  // 12. Async version probes, concurrent status single-flight and cache cap
  // =========================================================================
  await runSection('12. Async version probes, status single-flight and version cache cap', async () => {
    const probeRoot = join(ROOT, 'async-version-probe')
    mkdirSync(probeRoot, { recursive: true })
    function executableFor(name, scriptText) {
      const script = join(probeRoot, `${name}.mjs`)
      writeFileSync(script, scriptText)
      if (HOST_PLATFORM === 'win32') {
        const wrapper = join(probeRoot, `${name}.cmd`)
        writeFileSync(wrapper, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`)
        return wrapper
      }
      const wrapper = join(probeRoot, name)
      writeFileSync(wrapper, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`)
      chmodSync(wrapper, 0o755)
      return wrapper
    }

    same(await probeExecutableVersionAsync('', { timeoutMs: 500 }), '', 'async version probe empty path resolves empty string')
    same(await probeExecutableVersionAsync(null, { timeoutMs: 500 }), '', 'async version probe non-string resolves empty string')
    const missingPath = join(probeRoot, HOST_PLATFORM === 'win32' ? 'missing-version.cmd' : 'missing-version')
    same(await probeExecutableVersionAsync(missingPath, { timeoutMs: 1000, platform: HOST_PLATFORM }), '', 'async version probe missing executable resolves empty string')

    const slowExe = executableFor('slow-async-version', "setTimeout(() => { console.log('v3.4.5') }, 900)\n")
    let slowSettled = false
    let timerFired = false
    const slowStart = Date.now()
    const pending = probeExecutableVersionAsync(slowExe, { timeoutMs: 5000, platform: HOST_PLATFORM })
    pending.then(() => { slowSettled = true })
    await new Promise((resolve) => { setTimeout(() => { timerFired = true; resolve() }, 180) })
    ok(timerFired && slowSettled === false, 'event-loop timer fires while the async version probe is still running')
    const slowVersion = await pending
    same(slowVersion, '3.4.5', 'async version probe parses version after delayed child output')
    ok(Date.now() - slowStart >= 700 && slowSettled === true, 'async version probe resolves only after child close')

    const timeoutExe = executableFor('timeout-async-version', "setTimeout(() => { console.log('v9.9.9') }, 5000)\n")
    const timeoutStart = Date.now()
    const timedOutVersion = await probeExecutableVersionAsync(timeoutExe, { timeoutMs: 180, platform: HOST_PLATFORM })
    const timeoutElapsed = Date.now() - timeoutStart
    same(timedOutVersion, '', 'timed-out async version probe resolves empty version')
    ok(timeoutElapsed >= 120 && timeoutElapsed < 3000, `async version probe timeout resolves in ${timeoutElapsed}ms without waiting for child 5000ms output`)
    await sleep(250)

    const statusRoot = join(ROOT, 'status-singleflight')
    const statusBin = join(statusRoot, 'bin')
    mkdirSync(statusBin, { recursive: true })
    const statusCounter = join(statusRoot, 'invocations.log')
    writeFileSync(statusCounter, '')
    const statusScript = [
      "import { appendFileSync } from 'node:fs'",
      `appendFileSync(${JSON.stringify(statusCounter)}, 'invoked\\n')`,
      "setTimeout(() => { console.log('auggie 7.8.9') }, 350)",
    ].join('\n')
    const statusScriptPath = join(statusRoot, 'slow-auggie.mjs')
    writeFileSync(statusScriptPath, statusScript)
    let statusExe
    if (HOST_PLATFORM === 'win32') {
      statusExe = join(statusBin, 'auggie.cmd')
      writeFileSync(statusExe, `@echo off\r\n"${process.execPath}" "${statusScriptPath}" %*\r\n`)
    } else {
      statusExe = join(statusBin, 'auggie')
      writeFileSync(statusExe, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(statusScriptPath)} "$@"\n`)
      chmodSync(statusExe, 0o755)
    }
    const statusEnv = { ...process.env }
    for (const key of Object.keys(statusEnv)) if (/^path$/i.test(key)) delete statusEnv[key]
    Object.assign(statusEnv, {
      DSH_HOME: join(statusRoot, 'dsh'),
      PATH: statusBin,
      HOME: join(statusRoot, 'home'),
      USERPROFILE: join(statusRoot, 'home'),
      LOCALAPPDATA: join(statusRoot, 'localappdata'),
      APPDATA: join(statusRoot, 'appdata'),
      GROK_HOME: join(statusRoot, 'grok-home'),
    })
    const statusOptions = { env: statusEnv, platform: HOST_PLATFORM, arch: HOST_ARCH, probeTimeoutMs: 3000 }
    clearClientSystemVersionCache()
    const concurrentA = listAgentClientsStatus(statusOptions)
    const concurrentB = listAgentClientsStatus(statusOptions)
    const [statusA, statusB] = await Promise.all([concurrentA, concurrentB])
    for (const [label, status] of [['first', statusA], ['second', statusB]]) {
      const row = status.providers.find((provider) => provider.id === 'auggie')
      ok(row?.systemInstalled === true, `${label} concurrent status reports fake system auggie installed`)
      same(row?.systemPath, statusExe, `${label} concurrent status resolves fake system auggie path`)
      same(row?.systemVersion, '7.8.9', `${label} concurrent status receives single-flight probed version`)
    }
    const statusInvocations = () => readFileSync(statusCounter, 'utf8').trim().split(/\r?\n/).filter(Boolean).length
    same(statusInvocations(), 1, 'two concurrent listAgentClientsStatus calls share one version probe')
    const statusCached = await listAgentClientsStatus(statusOptions)
    same(statusCached.providers.find((provider) => provider.id === 'auggie')?.systemVersion, '7.8.9', 'sequential status gets cached version')
    same(statusInvocations(), 1, 'sequential status reads the version cache without spawning again')
    const statusRefreshed = await listAgentClientsStatus({ ...statusOptions, refresh: true })
    same(statusRefreshed.providers.find((provider) => provider.id === 'auggie')?.systemVersion, '7.8.9', 'refresh re-probes and returns same version')
    same(statusInvocations(), 2, 'refresh forces a second version probe after cache clear')

    same(MAX_SYSTEM_VERSION_CACHE, 128, 'MAX_SYSTEM_VERSION_CACHE is 128')
    const capRoot = join(ROOT, 'version-cache-cap')
    const capCache = new Map()
    const capKeys = []
    for (let index = 0; index < MAX_SYSTEM_VERSION_CACHE + 1; index += 1) {
      const bin = join(capRoot, `bin-${index}`)
      mkdirSync(bin, { recursive: true })
      const exe = join(bin, HOST_PLATFORM === 'win32' ? 'auggie.cmd' : 'auggie')
      writeFileSync(exe, 'fake system auggie fixture\n')
      const env = { ...statusEnv, DSH_HOME: join(capRoot, 'dsh'), PATH: bin }
      const row = await getAgentClientStatus('auggie', {
        env, platform: HOST_PLATFORM, arch: HOST_ARCH,
        versionCache: capCache, versionCacheTtlMs: 3_600_000,
        probeSystemVersion: async () => String(index),
      })
      same(row.systemVersion, String(index), `cache-cap probe ${index} returns its own fixture version`)
      capKeys.push(`auggie|${HOST_PLATFORM}|${exe}`)
    }
    same(capCache.size, MAX_SYSTEM_VERSION_CACHE, 'version cache retains exactly 128 entries after 129 probes')
    notOk(capCache.has(capKeys[0]), 'version cache evicts the earliest inserted key at the 129th entry')
    ok(capCache.has(capKeys[1]), 'version cache retains the second key after eviction')
    ok(capCache.has(capKeys[capKeys.length - 1]), 'version cache retains the newest key')
    same(capCache.get(capKeys[1])?.version, '1', 'oldest retained cache entry carries its own probed version')
    same(capCache.get(capKeys[capKeys.length - 1])?.version, String(MAX_SYSTEM_VERSION_CACHE), 'newest retained cache entry carries its own probed version')
    const retainedVersions = new Set([...capCache.values()].map((entry) => entry.version))
    same(retainedVersions.size, MAX_SYSTEM_VERSION_CACHE, 'every retained cache entry keeps a distinct probed version')
  })

  // =========================================================================
  // 13. Windows batch spawn specs: Grok CLI .cmd/.bat never reaches cmd.exe unquoted
  // =========================================================================
  await runSection('13. Windows batch spawn specs for Grok CLI shims and runtime cmd shell flag', async () => {
    const batchPath = 'C:\\Program Files\\nodejs\\grok.cmd'
    const args = ['--version', 'arg with space']
    const spec = grokSpawnSpec({ command: batchPath, managedLaunch: undefined }, args)
    if (HOST_PLATFORM === 'win32') {
      const comspec = process.env.ComSpec || 'cmd.exe'
      same(spec.command, comspec, 'grok .cmd spawn uses the configured ComSpec')
      same(spec.shell, false, 'grok .cmd spawn does not use Node shell:true')
      same(spec.windowsVerbatimArguments, true, 'grok .cmd spawn passes the pre-quoted command line verbatim')
      eq(spec.args, [
        '/d',
        '/s',
        '/c',
        '""C:\\Program Files\\nodejs\\grok.cmd" "--version" "arg with space""',
      ], 'grok .cmd spawn quotes both the spaced shim path and spaced arguments')
      const batSpec = grokSpawnSpec({ command: 'C:\\tools dir\\grok.BAT', managedLaunch: undefined }, [])
      same(batSpec.command, comspec, 'grok .BAT spawn uses the configured ComSpec')
      eq(batSpec.args, ['/d', '/s', '/c', '""C:\\tools dir\\grok.BAT""'], 'grok .BAT spawn wraps the command path in outer quotes')
    } else {
      eq(spec, { command: batchPath, args, shell: false }, 'non-Windows grok spawn keeps the direct argv without a shell')
    }

    // Node-mode managed launch never enters cmd.exe even for batch-named config.
    const nodeMode = grokSpawnSpec({
      command: 'ignored.cmd',
      managedLaunch: { installed: true, launchMode: 'node', command: process.execPath, argsPrefix: ['/managed/grok/bin/cli.js'] },
    }, ['--version'])
    same(nodeMode.command, process.execPath)
    eq(nodeMode.args, ['/managed/grok/bin/cli.js', '--version'])
    same(nodeMode.shell, false)

    if (HOST_PLATFORM === 'win32') {
      // System CLI version probes use prepareCommandSpawn too: a .cmd shim in
      // a directory with spaces must reach cmd.exe quoted and print its version.
      const probeDir = join(ROOT, 'probe dir with space')
      mkdirSync(probeDir, { recursive: true })
      const probeScript = join(probeDir, 'print version.mjs')
      writeFileSync(probeScript, "console.log('probe-cli 9.8.7')\n")
      const probeCmd = join(probeDir, 'version probe.cmd')
      writeFileSync(probeCmd, `@echo off\r\n"${process.execPath}" "${probeScript}"\r\n`)
      same(probeExecutableVersion(probeCmd, { platform: 'win32', timeoutMs: 8000 }), '9.8.7', 'sync version probe spawns a .cmd shim in a spaced path')
      same(await probeExecutableVersionAsync(probeCmd, { platform: 'win32', timeoutMs: 8000 }), '9.8.7', 'async version probe spawns a .cmd shim in a spaced path')
    }
  })

}

function equalRegistryUrl(actual, expected, message) {
  same(actual, expected, message)
}

// ===========================================================================
// Runner / cleanup
// ===========================================================================
let exitCode = 0
let cleanupError = null
try {
  await main()
} catch (error) {
  console.error(error?.stack ?? error)
  exitCode = 1
} finally {
  try {
    if (existsSync(ROOT)) rmSync(ROOT, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 })
  } catch (error) {
    cleanupError = error
  }
}
const remnants = existsSync(ROOT)
if (cleanupError || remnants) {
  failed += 1
  exitCode = 1
  console.error(`FAIL  temp cleanup: root=${ROOT} exists=${remnants} error=${cleanupError ? String(cleanupError.message) : ''}`)
} else if (failed === 0) {
  console.log(`ALL PASS — ${sections.length} sections, ${passed} assertions, temp remnants=0`)
  console.log(`TEMP_ROOT_REMOVED ${ROOT}`)
} else {
  console.error(`FAILED — ${sections.length} sections passed, failed=${failed}, assertions=${passed}, temp remnants=0`)
}
process.exit(exitCode)
