#!/usr/bin/env node
/**
 * Phase 4 regression suite for the modular client implementation:
 *   1. external locked-registry.json + thin facade
 *   2. loadAdapterRegistry() mtime/size cache + clearAdapterRegistryCache()
 *   3. registry.platform unsupportedReason fields
 *   4. package-version User-Agent sent on real loopback HTTP
 *   5. extractArchiveSafelyAsync streaming extraction (zip/tar.gz/zip64)
 *      and rejection paths that never leave a destination directory behind
 *   6. removal of the unreachable external installKind branch
 *
 * Zero external network; only a 127.0.0.1 loopback server is started.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateRawSync, gzipSync } from 'node:zlib'
import * as clients from '../../dist/agent-clients.js'

const {
  AgentClientError,
  EXTERNAL_CLIENT_ONLY_IDS,
  AGENT_CLIENTS_USER_AGENT,
  clearAdapterRegistryCache,
  downloadOfficialFile,
  loadAdapterRegistry,
  resolveClientCatalog,
  extractArchiveSafely,
  extractArchiveSafelyAsync,
  parseTarGzArchiveEntries,
} = clients

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url))

let passed = 0
let failed = 0
const sections = []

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
function notSame(actual, expected, message) {
  assert.notStrictEqual(actual, expected, message)
  passed += 1
}

async function rejectsAsync(promise, code, status, message) {
  let caught
  try {
    await promise
  } catch (error) {
    caught = error
  }
  ok(caught instanceof AgentClientError, `${message ?? ''}: rejects with AgentClientError, got ${caught?.name ?? caught}`)
  same(caught?.code, code, `${message ?? ''}: code`)
  if (status !== undefined) same(caught?.status, status, `${message ?? ''}: status`)
  return caught
}

function rejectsSync(fn, code, status, message) {
  let caught
  try {
    fn()
  } catch (error) {
    caught = error
  }
  ok(caught instanceof AgentClientError, `${message ?? ''}: throws AgentClientError, got ${caught?.name ?? caught}`)
  same(caught?.code, code, `${message ?? ''}: code`)
  if (status !== undefined) same(caught?.status, status, `${message ?? ''}: status`)
  return caught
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

const ROOT = mkdtempSync(join(tmpdir(), 'dsh-provider-hub-phase4-clients-'))
const ARCHIVE_ROOT = join(ROOT, 'archives')
mkdirSync(ARCHIVE_ROOT, { recursive: true })

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex')

function snapshotTree(dir) {
  const out = {}
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name)
      const rel = relative(dir, full).replaceAll('\\', '/')
      if (entry.isDirectory()) {
        out[`${rel}/`] = 'dir'
        walk(full)
      } else {
        out[rel] = sha256(readFileSync(full))
      }
    }
  }
  walk(dir)
  return out
}

// ---------------------------------------------------------------------------
// Deterministic archive builders
// ---------------------------------------------------------------------------
function buildZip(entries, options = {}) {
  const localChunks = []
  const centralChunks = []
  let offset = 0
  for (const entry of entries) {
    const name = String(entry.name)
    const nameBytes = Buffer.from(name, 'utf8')
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? '')
    const isDir = entry.type === 'dir' || name.endsWith('/')
    const mode = entry.mode ?? (entry.type === 'symlink' ? 0o120777 : isDir ? 0o040755 : 0o100644)
    const method = entry.method ?? (entry.deflate ? 8 : 0)
    const compressed = method === 8 ? deflateRawSync(raw) : raw
    const declared = entry.declaredUncompressedSize ?? raw.length
    const useDescriptor = entry.descriptor === true
    const flags = 0x0800 | (useDescriptor ? 0x0008 : 0)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(0, 14)
    local.writeUInt32LE(useDescriptor ? 0 : compressed.length, 18)
    local.writeUInt32LE(useDescriptor ? 0 : declared, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    local.writeUInt16LE(0, 28)
    localChunks.push(local, nameBytes, compressed)
    let descriptorSize = 0
    if (useDescriptor) {
      const descriptor = Buffer.alloc(16)
      descriptor.writeUInt32LE(0x08074b50, 0)
      descriptor.writeUInt32LE(compressed.length, 4)
      descriptor.writeUInt32LE(declared, 8)
      localChunks.push(descriptor)
      descriptorSize = descriptor.length
    }
    const localSize = 30 + nameBytes.length + compressed.length + descriptorSize

    let extra = Buffer.alloc(0)
    let cdCompressed = compressed.length
    let cdUncompressed = declared
    let cdOffset = offset
    if (entry.zip64 === true) {
      extra = Buffer.alloc(4 + 24)
      extra.writeUInt16LE(0x0001, 0)
      extra.writeUInt16LE(24, 2)
      extra.writeBigUInt64LE(BigInt(declared), 4)
      extra.writeBigUInt64LE(BigInt(compressed.length), 12)
      extra.writeBigUInt64LE(BigInt(offset), 20)
      cdCompressed = 0xffffffff
      cdUncompressed = 0xffffffff
      cdOffset = 0xffffffff
    }

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE((3 << 8) | 20, 4)
    central.writeUInt16LE(entry.zip64 === true ? 45 : 20, 6)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(method, 10)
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
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDirectory.length, 12)
  eocd.writeUInt32LE(offset, 16)
  if (options.zip64Eocd === true) {
    // ZIP64 EOCD record + locator, with every EOCD count/size/offset saturated
    // so readers must take the ZIP64 branch to recover the real values.
    const zip64EocdOffset = offset + centralDirectory.length
    const zip64Eocd = Buffer.alloc(56)
    zip64Eocd.writeUInt32LE(0x06064b50, 0)
    zip64Eocd.writeBigUInt64LE(44n, 4)
    zip64Eocd.writeUInt16LE((3 << 8) | 45, 12)
    zip64Eocd.writeUInt16LE(45, 14)
    zip64Eocd.writeUInt32LE(0, 16)
    zip64Eocd.writeUInt32LE(0, 20)
    zip64Eocd.writeBigUInt64LE(BigInt(entries.length), 24)
    zip64Eocd.writeBigUInt64LE(BigInt(entries.length), 32)
    zip64Eocd.writeBigUInt64LE(BigInt(centralDirectory.length), 40)
    zip64Eocd.writeBigUInt64LE(BigInt(offset), 48)
    const locator = Buffer.alloc(20)
    locator.writeUInt32LE(0x07064b50, 0)
    locator.writeUInt32LE(0, 4)
    locator.writeBigUInt64LE(BigInt(zip64EocdOffset), 8)
    locator.writeUInt32LE(1, 16)
    eocd.writeUInt16LE(0xffff, 8)
    eocd.writeUInt16LE(0xffff, 10)
    eocd.writeUInt32LE(0xffffffff, 12)
    eocd.writeUInt32LE(0xffffffff, 16)
    return Buffer.concat([...localChunks, centralDirectory, zip64Eocd, locator, eocd])
  }
  return Buffer.concat([...localChunks, centralDirectory, eocd])
}

function tarOctal(value, length) {
  return `${Math.max(0, Math.trunc(value)).toString(8).padStart(length - 1, '0')}\0`
}

function buildTar(entries, { endMarker = true } = {}) {
  const chunks = []
  for (const entry of entries) {
    const name = String(entry.name)
    const data = entry.type === undefined || entry.type === 'file' ? Buffer.from(entry.data ?? '') : Buffer.alloc(0)
    const header = Buffer.alloc(512)
    header.write(name, 0, 100, 'utf8')
    header.write(tarOctal(entry.mode ?? (entry.type === 'dir' ? 0o755 : 0o644), 8), 100, 8, 'ascii')
    header.write(tarOctal(0, 8), 108, 8, 'ascii')
    header.write(tarOctal(0, 8), 116, 8, 'ascii')
    header.write(tarOctal(data.length, 12), 124, 12, 'ascii')
    header.write(tarOctal(0, 12), 136, 12, 'ascii')
    header.fill(0x20, 148, 156)
    const typeChar = entry.type === 'dir' ? '5'
      : entry.type === 'symlink' ? '2'
        : entry.type === 'hardlink' ? '1'
          : entry.type === 'char' ? '3'
            : entry.type === 'fifo' ? '6'
              : entry.type === 'pax' ? 'x'
                : entry.type === 'longname' ? 'L' : '0'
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
  if (endMarker) chunks.push(Buffer.alloc(1024))
  return Buffer.concat(chunks)
}

function buildTarGz(entries, options = {}) {
  return gzipSync(buildTar(entries, options))
}

async function main() {
  // =========================================================================
  // 1. External locked-registry.json + thin facade
  // =========================================================================
  await runSection('1. locked-registry.json is external and facade is thin', async () => {
    const builtPath = join(REPO_ROOT, 'dist', 'lib', 'clients', 'locked-registry.json')
    const sourcePath = join(REPO_ROOT, 'src', 'host', 'lib', 'clients', 'locked-registry.json')
    ok(existsSync(builtPath), 'built locked-registry.json exists')
    ok(existsSync(sourcePath), 'source locked-registry.json exists')
    const builtText = readFileSync(builtPath, 'utf8')
    notOk(builtText.includes('\r'), 'built JSON uses LF newlines')
    eq(builtText, readFileSync(sourcePath, 'utf8'), 'build copies the JSON resource verbatim (LF)')
    const registry = JSON.parse(builtText)
    const keys = Object.keys(registry).sort()
    eq(keys, [
      'amp-acp', 'antigravity-acp', 'auggie', 'codebuddy-code', 'devin', 'factory-droid',
      'github-copilot-cli', 'grok-build', 'junie', 'kiro', 'muse-code', 'qoder',
    ], 'all 12 official registry entries are present')
    for (const key of keys) {
      ok(typeof registry[key]?.version === 'string' && registry[key].version.length > 0, `${key}: version`)
      ok(registry[key]?.distribution && typeof registry[key].distribution === 'object', `${key}: distribution`)
    }
    const facadePath = join(REPO_ROOT, 'dist', 'agent-clients.js')
    const facade = readFileSync(facadePath, 'utf8')
    const lineCount = facade.split(/\r?\n/).length
    ok(lineCount < 150, `facade line count ${lineCount} < 150`)
    notOk(facade.includes('const LOCKED_AGENT_REGISTRY'), 'facade has no inline LOCKED_AGENT_REGISTRY')
    notOk(facade.includes('"antigravity-acp"'), 'facade has no inline registry entries')
    ok(facade.includes("./lib/clients/catalog.js"), 'facade imports compiled catalog module')
    ok(facade.includes("./lib/clients/archive.js"), 'facade imports compiled archive module')
    ok(facade.includes("./lib/clients/download.js"), 'facade imports compiled download module')
    ok(facade.includes("./lib/clients/npm-installer.js"), 'facade imports compiled npm installer module')
    ok(facade.includes("./lib/clients/detector.js"), 'facade imports compiled detector module')
    ok(facade.includes("./lib/clients/jobs.js"), 'facade imports compiled jobs module')
    notOk(facade.includes('import('), 'facade has no dynamic import()')
    notOk(facade.includes('/dist/lib/'), 'facade has no /dist/lib/ path check')
  })

  // =========================================================================
  // 2. loadAdapterRegistry mtime/size cache
  // =========================================================================
  await runSection('2. loadAdapterRegistry caches the stat signature and clears on demand', async () => {
    clearAdapterRegistryCache()
    const first = loadAdapterRegistry()
    const second = loadAdapterRegistry()
    const third = loadAdapterRegistry()
    notSame(first, second, 'repeat call returns an isolated clone, not the cached reference')
    notSame(second, third, 'third call also returns an isolated clone')
    eq(first, second, 'repeat call returns equivalent registry data')
    eq(second, third, 'third call returns equivalent registry data')
    same(first.source, 'adapter', 'default source is the dsh-acp-adapter registry')
    ok(existsSync(first.path), 'adapter registry path exists')
    ok(Array.isArray(first.agents) && first.agents.length > 0, 'adapter registry has agents')

    const injected = loadAdapterRegistry({ registryAgents: { 'github-copilot-cli': { version: '9.9.9' } } })
    same(injected.source, 'injected', 'injected registry source')
    same(injected.agents[0].id, 'github-copilot-cli')
    eq(loadAdapterRegistry(), third, 'injected call does not replace the disk cache')

    clearAdapterRegistryCache()
    const refreshed = loadAdapterRegistry()
    notSame(refreshed, first, 'clearAdapterRegistryCache forces a fresh lookup')
    eq(refreshed, first, 'fresh lookup returns equivalent registry data')
    eq(loadAdapterRegistry(), refreshed, 'cache rebuilt after clear')
  })

  // =========================================================================
  // 2b. loadAdapterRegistry cache isolation + candidate invalidation
  // =========================================================================
  await runSection('2b. loadAdapterRegistry isolates cached snapshots and follows candidate changes', async () => {
    const candidateDir = join(ROOT, 'adapter-candidates')
    mkdirSync(candidateDir, { recursive: true })
    const candidate = join(candidateDir, 'registry.json')
    const candidates = [candidate]
    const ids = (registry) => registry.agents.map((agent) => `${agent.id}@${agent.version}`)
    clearAdapterRegistryCache()

    const bundled = loadAdapterRegistry({ candidates })
    same(bundled.source, 'bundled', 'missing candidate falls back to bundled')
    same(bundled.path, '')
    eq(bundled.agents, [])
    bundled.agents.push({ id: 'polluted-bundled', version: '0.0.1' })
    eq(loadAdapterRegistry({ candidates }).agents, [], 'caller mutation does not pollute the bundled cache')

    writeFileSync(candidate, JSON.stringify({ agents: [{ id: 'alpha', version: '1.0.0' }] }))
    const firstRead = loadAdapterRegistry({ candidates })
    same(firstRead.source, 'adapter', 'candidate file switches the source to adapter')
    same(firstRead.path, candidate)
    eq(ids(firstRead), ['alpha@1.0.0'])
    firstRead.agents[0].version = '9.9.9'
    firstRead.agents.push({ id: 'polluted-adapter', version: '0.0.1' })
    const secondRead = loadAdapterRegistry({ candidates })
    notSame(secondRead, firstRead, 'cache hit returns a new registry object')
    notSame(secondRead.agents, firstRead.agents, 'cache hit returns a new agents array')
    notSame(secondRead.agents[0], firstRead.agents[0], 'cache hit clones each agent object')
    eq(ids(secondRead), ['alpha@1.0.0'], 'caller edits never leak into later cache hits')

    writeFileSync(candidate, JSON.stringify({ agents: [{ id: 'beta', version: '2.0.0', note: 'size-changed' }] }))
    const sizeChanged = loadAdapterRegistry({ candidates })
    eq(ids(sizeChanged), ['beta@2.0.0'], 'content and size change refreshes the adapter snapshot')

    const sameSizeA = JSON.stringify({ agents: [{ id: 'beta', version: '3.0.0', note: 'mtime-only' }] })
    const sameSizeB = JSON.stringify({ agents: [{ id: 'beta', version: '4.0.0', note: 'mtime-only' }] })
    same(Buffer.byteLength(sameSizeA), Buffer.byteLength(sameSizeB), 'mtime-only fixture keeps the same byte size')
    writeFileSync(candidate, sameSizeA)
    eq(ids(loadAdapterRegistry({ candidates })), ['beta@3.0.0'])
    writeFileSync(candidate, sameSizeB)
    const bumped = new Date(Date.now() + 5_000)
    utimesSync(candidate, bumped, bumped)
    eq(ids(loadAdapterRegistry({ candidates })), ['beta@4.0.0'], 'mtime change with identical size refreshes the adapter snapshot')

    rmSync(candidate)
    const missing = loadAdapterRegistry({ candidates })
    same(missing.source, 'bundled', 'deleting the candidate falls back to bundled')
    same(missing.path, '')
    eq(missing.agents, [])
    same(loadAdapterRegistry().source, 'adapter', 'custom candidates never shadow the default lookup')
    clearAdapterRegistryCache()
  })

  // =========================================================================
  // 3. registry.platform unsupportedReason
  // =========================================================================
  await runSection('3. unsupported platform reason contains the real platform and arch', async () => {
    const rows = resolveClientCatalog({ platform: 'freebsd', arch: 'mips' })
    same(rows.length, 12)
    for (const row of rows) {
      same(row.platformSupported, false, `${row.id}: unsupported`)
      includes(row.unsupportedReason, 'freebsd', `${row.id}: reason mentions freebsd`)
      includes(row.unsupportedReason, 'mips', `${row.id}: reason mentions mips`)
      notOk(row.unsupportedReason.includes('undefined'), `${row.id}: no undefined token`)
      notOk(/当前平台\s{2,}/.test(row.unsupportedReason), `${row.id}: no blank platform field`)
    }
    const ia32 = resolveClientCatalog({ platform: 'win32', arch: 'ia32' })
    for (const row of ia32) {
      includes(row.unsupportedReason, 'win32')
      includes(row.unsupportedReason, 'ia32')
    }
  })

  // =========================================================================
  // 4. Dynamic User-Agent from package.json + loopback HTTP
  // =========================================================================
  await runSection('4. User-Agent carries package version and reaches loopback HTTP', async () => {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'))
    same(AGENT_CLIENTS_USER_AGENT, `dsh-provider-hub-agent-clients/${pkg.version}`, 'User-Agent matches package.json version')
    notOk(AGENT_CLIENTS_USER_AGENT.endsWith('/0.4.2'), 'User-Agent no longer hardcodes 0.4.2')
    const payload = Buffer.from('official-download-payload-for-phase4')
    let seenUserAgent = ''
    let requestCount = 0
    const server = http.createServer((request, response) => {
      requestCount += 1
      seenUserAgent = String(request.headers['user-agent'] ?? '')
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(payload.length) })
      response.end(payload)
    })
    await new Promise((resolvePromise, rejectPromise) => {
      server.once('error', rejectPromise)
      server.listen(0, '127.0.0.1', () => resolvePromise())
    })
    try {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      const destPath = join(ROOT, 'downloads', 'payload.bin')
      const result = await downloadOfficialFile({
        url: `http://127.0.0.1:${port}/payload.bin`,
        destPath,
        allowTestHttp: true,
        timeoutMs: 10_000,
      })
      same(requestCount, 1, 'loopback server received one request')
      same(seenUserAgent, AGENT_CLIENTS_USER_AGENT, 'server observed the dynamic user-agent header')
      same(result.bytes, payload.length)
      same(result.sha256, sha256(payload))
      eq(readFileSync(destPath), payload, 'downloaded file matches response body')
    } finally {
      server.closeAllConnections?.()
      await new Promise((resolvePromise) => server.close(() => resolvePromise()))
    }
  })

  // =========================================================================
  // 5. Streaming extractArchiveSafelyAsync
  // =========================================================================
  await runSection('5. extractArchiveSafelyAsync extracts valid zip/tar.gz/zip64 like the sync API', async () => {
    const storedTool = Buffer.from('#!/bin/sh\necho async-tool\n')
    const deflatedPayload = Buffer.from('deflated-stream-chunk-'.repeat(8000))
    const zipPath = join(ARCHIVE_ROOT, 'valid-async.zip')
    writeFileSync(zipPath, buildZip([
      { name: 'bin/', type: 'dir', mode: 0o040755 },
      { name: 'bin/tool', data: storedTool, mode: 0o100755, method: 0 },
      { name: 'lib/payload.bin', data: deflatedPayload, mode: 0o100644, method: 8 },
      { name: 'notes/readme.txt', data: Buffer.from('readme'), mode: 0o100644, deflate: true },
    ]))
    const syncZipDest = join(ARCHIVE_ROOT, 'sync-zip')
    const asyncZipDest = join(ARCHIVE_ROOT, 'async-zip')
    const syncZipResult = extractArchiveSafely({ archivePath: zipPath, destinationDir: syncZipDest, kind: 'zip' })
    const asyncZipResult = await extractArchiveSafelyAsync({ archivePath: zipPath, destinationDir: asyncZipDest, kind: 'zip' })
    eq(asyncZipResult, syncZipResult, 'zip async result shape equals sync')
    eq(asyncZipResult, { extracted: ['bin/tool', 'lib/payload.bin', 'notes/readme.txt'], count: 4 })
    eq(readFileSync(join(asyncZipDest, 'bin', 'tool')), storedTool)
    eq(readFileSync(join(asyncZipDest, 'lib', 'payload.bin')), deflatedPayload)
    eq(readFileSync(join(asyncZipDest, 'notes', 'readme.txt')), Buffer.from('readme'))
    eq(snapshotTree(asyncZipDest), snapshotTree(syncZipDest), 'zip extracted tree equals sync tree')
    if (process.platform !== 'win32') {
      same(statSync(join(asyncZipDest, 'bin', 'tool')).mode & 0o777, 0o755, 'zip POSIX executable mode')
    }

    const tarTool = Buffer.from('tar-stream-tool-content')
    const tarLarge = Buffer.from('tar-large-payload-'.repeat(12000))
    const tarPath = join(ARCHIVE_ROOT, 'valid-async.tar.gz')
    writeFileSync(tarPath, buildTarGz([
      { name: 'bin/', type: 'dir', mode: 0o755 },
      { name: 'bin/tar-tool', data: tarTool, mode: 0o755 },
      { name: 'share/large.bin', data: tarLarge, mode: 0o644 },
      { name: 'share/info.txt', data: Buffer.from('info'), mode: 0o644 },
    ]))
    const syncTarDest = join(ARCHIVE_ROOT, 'sync-tar')
    const asyncTarDest = join(ARCHIVE_ROOT, 'async-tar')
    const syncTarResult = extractArchiveSafely({ archivePath: tarPath, destinationDir: syncTarDest, kind: 'tar.gz' })
    const asyncTarResult = await extractArchiveSafelyAsync({ archivePath: tarPath, destinationDir: asyncTarDest, kind: 'tar.gz' })
    eq(asyncTarResult, syncTarResult, 'tar.gz async result shape equals sync')
    eq(asyncTarResult, { extracted: ['bin/tar-tool', 'share/large.bin', 'share/info.txt'], count: 4 })
    eq(readFileSync(join(asyncTarDest, 'bin', 'tar-tool')), tarTool)
    eq(readFileSync(join(asyncTarDest, 'share', 'large.bin')), tarLarge)
    eq(snapshotTree(asyncTarDest), snapshotTree(syncTarDest), 'tar.gz extracted tree equals sync tree')
    if (process.platform !== 'win32') {
      same(statSync(join(asyncTarDest, 'bin', 'tar-tool')).mode & 0o777, 0o755, 'tar.gz POSIX executable mode')
    }

    const zip64Path = join(ARCHIVE_ROOT, 'valid-async-zip64.zip')
    writeFileSync(zip64Path, buildZip([
      { name: 'bin/z64.dat', data: Buffer.from('zip64-async-content-'.repeat(100)), mode: 0o100755, method: 8, zip64: true },
    ]))
    const syncZip64Dest = join(ARCHIVE_ROOT, 'sync-zip64')
    const asyncZip64Dest = join(ARCHIVE_ROOT, 'async-zip64')
    const syncZip64Result = extractArchiveSafely({ archivePath: zip64Path, destinationDir: syncZip64Dest, kind: 'zip' })
    const asyncZip64Result = await extractArchiveSafelyAsync({ archivePath: zip64Path, destinationDir: asyncZip64Dest, kind: 'zip' })
    const zip64Golden = Buffer.from('zip64-async-content-'.repeat(100))
    eq(syncZip64Result, { extracted: ['bin/z64.dat'], count: 1 }, 'zip64 sync result lists the single extracted entry')
    eq(asyncZip64Result, { extracted: ['bin/z64.dat'], count: 1 }, 'zip64 async result lists the single extracted entry')
    eq(readFileSync(join(syncZip64Dest, 'bin', 'z64.dat')), zip64Golden, 'zip64 sync extraction writes the exact golden bytes')
    eq(readFileSync(join(asyncZip64Dest, 'bin', 'z64.dat')), zip64Golden, 'zip64 async extraction writes the exact golden bytes')
    eq(asyncZip64Result, syncZip64Result, 'zip64 async result equals sync')
    eq(snapshotTree(asyncZip64Dest), snapshotTree(syncZip64Dest), 'zip64 extracted tree equals sync tree')
  })

  await runSection('6. extractArchiveSafelyAsync rejects unsafe archives before creating destinationDir', async () => {
    await rejectsAsync(extractArchiveSafelyAsync({ archivePath: 'x', destinationDir: 'y', kind: 'rar' }), 'UNSUPPORTED_ARCHIVE', 400, 'unsupported kind')
    await rejectsAsync(extractArchiveSafelyAsync({ archivePath: 'x', destinationDir: 'y' }), 'UNSUPPORTED_ARCHIVE', 400, 'missing kind')
    await rejectsAsync(extractArchiveSafelyAsync({ archivePath: 42, destinationDir: 'y', kind: 'zip' }), 'INVALID_ARCHIVE', 400, 'missing archive path')

    const badZipCases = [
      ['zip-parent-traversal', [{ name: '../escape.txt', data: Buffer.from('pwn') }]],
      ['zip-nested-traversal', [{ name: 'nested/../../escape.txt', data: Buffer.from('pwn') }]],
      ['zip-absolute', [{ name: '/tmp/async-escape.txt', data: Buffer.from('pwn') }]],
      ['zip-drive', [{ name: 'C:/drive-async.txt', data: Buffer.from('pwn') }]],
      ['zip-backslash', [{ name: '..\\escape.txt', data: Buffer.from('pwn') }]],
      ['zip-symlink', [{ name: 'link', type: 'symlink', mode: 0o120777, data: Buffer.from('../../outside') }]],
      ['zip-symlink-after-valid', [{ name: 'ok.txt', data: Buffer.from('ok') }, { name: 'evil', type: 'symlink', mode: 0o120777, data: Buffer.from('x') }]],
    ]
    for (const [label, entries] of badZipCases) {
      const archivePath = join(ARCHIVE_ROOT, `${label}.zip`)
      writeFileSync(archivePath, buildZip(entries))
      const destination = join(ARCHIVE_ROOT, `dest-${label}`)
      await rejectsAsync(extractArchiveSafelyAsync({ archivePath, destinationDir: destination, kind: 'zip' }), 'UNSAFE_ARCHIVE_ENTRY', 400, label)
      notOk(existsSync(destination), `${label}: destinationDir was never created`)
    }
    notOk(existsSync(join(ARCHIVE_ROOT, 'escape.txt')), 'no zip traversal file escaped')

    const badTarCases = [
      ['tar-parent-traversal', [{ name: '../escape.txt', data: Buffer.from('pwn') }]],
      ['tar-absolute', [{ name: '/tmp/async-tar-escape.txt', data: Buffer.from('pwn') }]],
      ['tar-drive', [{ name: 'D:/drive-tar.txt', data: Buffer.from('pwn') }]],
      ['tar-symlink', [{ name: 'evil-link', type: 'symlink', linkname: '../../etc/passwd' }]],
      ['tar-hardlink', [{ name: 'evil-hard', type: 'hardlink', linkname: 'bin/tool' }]],
      ['tar-char-device', [{ name: 'dev/x', type: 'char' }]],
      ['tar-fifo', [{ name: 'fifo', type: 'fifo' }]],
    ]
    for (const [label, entries] of badTarCases) {
      const archivePath = join(ARCHIVE_ROOT, `${label}.tar.gz`)
      writeFileSync(archivePath, buildTarGz(entries))
      const destination = join(ARCHIVE_ROOT, `dest-${label}`)
      await rejectsAsync(extractArchiveSafelyAsync({ archivePath, destinationDir: destination, kind: 'tar.gz' }), 'UNSAFE_ARCHIVE_ENTRY', 400, label)
      notOk(existsSync(destination), `${label}: destinationDir was never created`)
    }
    notOk(existsSync(join(ARCHIVE_ROOT, 'tar-escape.txt')), 'no tar traversal file escaped')

    const garbageZip = join(ARCHIVE_ROOT, 'garbage.zip')
    writeFileSync(garbageZip, Buffer.from('not a zip archive'))
    await rejectsAsync(extractArchiveSafelyAsync({ archivePath: garbageZip, destinationDir: join(ARCHIVE_ROOT, 'dest-garbage-zip'), kind: 'zip' }), 'INVALID_ARCHIVE', 400, 'garbage zip')
    notOk(existsSync(join(ARCHIVE_ROOT, 'dest-garbage-zip')), 'garbage zip destinationDir absent')
    const garbageTar = join(ARCHIVE_ROOT, 'garbage.tar.gz')
    writeFileSync(garbageTar, Buffer.from('not gzip at all'))
    await rejectsAsync(extractArchiveSafelyAsync({ archivePath: garbageTar, destinationDir: join(ARCHIVE_ROOT, 'dest-garbage-tar'), kind: 'tar.gz' }), 'INVALID_ARCHIVE', 400, 'garbage tar.gz')
    notOk(existsSync(join(ARCHIVE_ROOT, 'dest-garbage-tar')), 'garbage tar.gz destinationDir absent')

    // Zip bomb: the deflate stream expands far beyond the size declared in
    // the Central Directory; phase 2 must stop at the declared bound.
    const bombPath = join(ARCHIVE_ROOT, 'bomb.zip')
    writeFileSync(bombPath, buildZip([
      { name: 'bomb.bin', data: Buffer.from('A'.repeat(200_000)), method: 8, declaredUncompressedSize: 16 },
    ]))
    const bombDestination = join(ARCHIVE_ROOT, 'dest-bomb')
    const bombError = await rejectsAsync(extractArchiveSafelyAsync({ archivePath: bombPath, destinationDir: bombDestination, kind: 'zip' }), 'INVALID_ARCHIVE', 400, 'zip bomb exceeds declared size')
    includes(bombError.message, 'bomb.bin')
    notOk(existsSync(bombDestination), 'zip bomb destinationDir cleaned up')

    // Declared total over the 1 GiB phase-1 ceiling (no large file needed).
    const oversizedPath = join(ARCHIVE_ROOT, 'oversized-declared.zip')
    writeFileSync(oversizedPath, buildZip([
      { name: 'huge.bin', data: Buffer.from('x'), method: 0, declaredUncompressedSize: 1024 * 1024 * 1024 },
      { name: 'more.bin', data: Buffer.from('y'), method: 0 },
    ]))
    const oversizedDestination = join(ARCHIVE_ROOT, 'dest-oversized')
    await rejectsAsync(extractArchiveSafelyAsync({ archivePath: oversizedPath, destinationDir: oversizedDestination, kind: 'zip' }), 'UNSAFE_ARCHIVE_ENTRY', 400, 'declared total over limit')
    notOk(existsSync(oversizedDestination), 'oversized declared archive destinationDir absent')

    // tar.gz declared total over the ceiling is rejected during pass 1.
    const oversizedTarPath = join(ARCHIVE_ROOT, 'oversized-declared.tar.gz')
    const giantHeader = Buffer.alloc(512)
    giantHeader.write('giant.bin', 0)
    giantHeader.write(tarOctal(0o644, 8), 100, 8, 'ascii')
    giantHeader.write(tarOctal(1024 * 1024 * 1024 + 1, 12), 124, 12, 'ascii')
    giantHeader.fill(0x20, 148, 156)
    giantHeader[156] = '0'.charCodeAt(0)
    let giantSum = 0
    for (const byte of giantHeader) giantSum += byte
    giantHeader.write(`${giantSum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
    writeFileSync(oversizedTarPath, gzipSync(Buffer.concat([giantHeader, Buffer.alloc(1024)])))
    const oversizedTarDestination = join(ARCHIVE_ROOT, 'dest-oversized-tar')
    await rejectsAsync(extractArchiveSafelyAsync({ archivePath: oversizedTarPath, destinationDir: oversizedTarDestination, kind: 'tar.gz' }), 'UNSAFE_ARCHIVE_ENTRY', 400, 'tar declared total over limit')
    notOk(existsSync(oversizedTarDestination), 'oversized tar destinationDir absent')
  })

  // =========================================================================
  // 6b. Tar directory bombs, extension-header bombs, truncated gzip tails, short headers
  // =========================================================================
  await runSection('6b. tar entry/extension limits, truncated gzip tails and short headers reject before extraction', async () => {
    // 20,001 directory entries must count toward MAX_ARCHIVE_ENTRIES exactly like files.
    const directoryBombPath = join(ARCHIVE_ROOT, 'dir-bomb-20001.tar.gz')
    writeFileSync(directoryBombPath, buildTarGz(Array.from({ length: 20_001 }, (_, index) => ({
      name: `dir-${String(index).padStart(5, '0')}/`,
      type: 'dir',
      mode: 0o755,
    }))))
    const syncDirBombDestination = join(ARCHIVE_ROOT, 'dest-dir-bomb-sync')
    rejectsSync(() => extractArchiveSafely({ archivePath: directoryBombPath, destinationDir: syncDirBombDestination, kind: 'tar.gz' }), 'UNSAFE_ARCHIVE_ENTRY', 400, 'sync 20001-directory tar.gz')
    notOk(existsSync(syncDirBombDestination), 'sync directory bomb never creates destinationDir')
    const asyncDirBombDestination = join(ARCHIVE_ROOT, 'dest-dir-bomb-async')
    await rejectsAsync(extractArchiveSafelyAsync({ archivePath: directoryBombPath, destinationDir: asyncDirBombDestination, kind: 'tar.gz' }), 'UNSAFE_ARCHIVE_ENTRY', 400, 'async 20001-directory tar.gz')
    notOk(existsSync(asyncDirBombDestination), 'async directory bomb never creates destinationDir')

    // More than 2 * MAX_ARCHIVE_ENTRIES PAX headers are rejected before extraction.
    const paxBombPath = join(ARCHIVE_ROOT, 'pax-bomb-40001.tar.gz')
    writeFileSync(paxBombPath, buildTarGz(Array.from({ length: 40_001 }, (_, index) => ({ name: `pax-${index}`, type: 'pax' }))))
    rejectsSync(() => parseTarGzArchiveEntries(readFileSync(paxBombPath)), 'UNSAFE_ARCHIVE_ENTRY', 400, 'sync PAX header bomb')
    const asyncPaxDestination = join(ARCHIVE_ROOT, 'dest-pax-bomb')
    await rejectsAsync(extractArchiveSafelyAsync({ archivePath: paxBombPath, destinationDir: asyncPaxDestination, kind: 'tar.gz' }), 'UNSAFE_ARCHIVE_ENTRY', 400, 'async PAX header bomb')
    notOk(existsSync(asyncPaxDestination), 'PAX header bomb never creates destinationDir')

    // Truncated gzip trailers: cutting the last 1 or 8 bytes removes CRC32/ISIZE.
    const completeTar = buildTarGz([
      { name: 'bin/', type: 'dir', mode: 0o755 },
      { name: 'payload.txt', data: Buffer.from('complete-payload'), mode: 0o644 },
    ])
    for (const cut of [1, 8]) {
      const truncatedPath = join(ARCHIVE_ROOT, `truncated-tail-${cut}.tar.gz`)
      writeFileSync(truncatedPath, completeTar.subarray(0, completeTar.length - cut))
      const syncDestination = join(ARCHIVE_ROOT, `dest-truncated-sync-${cut}`)
      rejectsSync(() => extractArchiveSafely({ archivePath: truncatedPath, destinationDir: syncDestination, kind: 'tar.gz' }), 'INVALID_ARCHIVE', 400, `sync truncated gzip tail cut=${cut}`)
      notOk(existsSync(syncDestination), `sync truncated gzip cut=${cut} never creates destinationDir`)
      const asyncDestination = join(ARCHIVE_ROOT, `dest-truncated-async-${cut}`)
      await rejectsAsync(extractArchiveSafelyAsync({ archivePath: truncatedPath, destinationDir: asyncDestination, kind: 'tar.gz' }), 'INVALID_ARCHIVE', 400, `async truncated gzip tail cut=${cut}`)
      notOk(existsSync(asyncDestination), `async truncated gzip cut=${cut} never creates destinationDir`)
    }

    // A 100-byte non-zero short header right after a complete member.
    const shortHeaderTar = Buffer.concat([
      buildTar([{ name: 'short.txt', data: Buffer.from('short-header-payload') }], { endMarker: false }),
      Buffer.alloc(100, 0x41),
    ])
    const shortHeaderPath = join(ARCHIVE_ROOT, 'short-header-100.tar.gz')
    writeFileSync(shortHeaderPath, gzipSync(shortHeaderTar))
    rejectsSync(() => parseTarGzArchiveEntries(readFileSync(shortHeaderPath)), 'INVALID_ARCHIVE', 400, 'sync short tar header')
    const syncShortDestination = join(ARCHIVE_ROOT, 'dest-short-header-sync')
    rejectsSync(() => extractArchiveSafely({ archivePath: shortHeaderPath, destinationDir: syncShortDestination, kind: 'tar.gz' }), 'INVALID_ARCHIVE', 400, 'sync short tar header extract')
    notOk(existsSync(syncShortDestination), 'sync short header never creates destinationDir')
    const asyncShortDestination = join(ARCHIVE_ROOT, 'dest-short-header-async')
    await rejectsAsync(extractArchiveSafelyAsync({ archivePath: shortHeaderPath, destinationDir: asyncShortDestination, kind: 'tar.gz' }), 'INVALID_ARCHIVE', 400, 'async short tar header extract')
    notOk(existsSync(asyncShortDestination), 'async short header never creates destinationDir')
  })

  // =========================================================================
  // 6c. ZIP boundary cases: zero-byte members, data descriptors, ZIP64 EOCD
  // =========================================================================
  await runSection('6c. ZIP empty members, bit-3 data descriptors and ZIP64 EOCD extract identically sync and async', async () => {
    const emptyFirstZip = buildZip([
      { name: 'empty-stored.txt', data: Buffer.alloc(0), mode: 0o100644, method: 0 },
      { name: 'empty-deflated.txt', data: Buffer.alloc(0), mode: 0o100644, method: 8 },
      { name: 'after-empty.txt', data: Buffer.from('after-empty-member'), mode: 0o100644, deflate: true },
    ])
    const emptyFirstPath = join(ARCHIVE_ROOT, 'empty-first.zip')
    writeFileSync(emptyFirstPath, emptyFirstZip)
    const syncEmptyDest = join(ARCHIVE_ROOT, 'sync-empty-first')
    const asyncEmptyDest = join(ARCHIVE_ROOT, 'async-empty-first')
    const syncEmptyResult = extractArchiveSafely({ archivePath: emptyFirstPath, destinationDir: syncEmptyDest, kind: 'zip' })
    const asyncEmptyResult = await extractArchiveSafelyAsync({ archivePath: emptyFirstPath, destinationDir: asyncEmptyDest, kind: 'zip' })
    eq(asyncEmptyResult, syncEmptyResult, 'empty-member zip result equals sync')
    eq(asyncEmptyResult, { extracted: ['empty-stored.txt', 'empty-deflated.txt', 'after-empty.txt'], count: 3 })
    same(statSync(join(asyncEmptyDest, 'empty-stored.txt')).size, 0, '0-byte stored member stays empty')
    same(statSync(join(asyncEmptyDest, 'empty-deflated.txt')).size, 0, '0-byte deflated member stays empty')
    eq(readFileSync(join(asyncEmptyDest, 'after-empty.txt')), Buffer.from('after-empty-member'))
    eq(snapshotTree(asyncEmptyDest), snapshotTree(syncEmptyDest))

    for (const method of [0, 8]) {
      const label = method === 0 ? 'stored' : 'deflate'
      const payload = Buffer.from(`descriptor-${label}-payload-`.repeat(200))
      const descriptorZip = buildZip([
        { name: `descriptor-${label}.txt`, data: payload, mode: 0o100644, method, descriptor: true },
        { name: 'after-descriptor.txt', data: Buffer.from('after-descriptor'), mode: 0o100644 },
      ])
      same(descriptorZip.readUInt16LE(6) & 0x0008, 0x0008, `${label} descriptor: bit-3 flag set`)
      same(descriptorZip.readUInt32LE(18), 0, `${label} descriptor: LFH compressed size is zero`)
      same(descriptorZip.readUInt32LE(22), 0, `${label} descriptor: LFH uncompressed size is zero`)
      // Central Directory keeps the real sizes (compressed > 0, uncompressed = payload length).
      const cdStart = descriptorZip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
      ok(cdStart > 0, `${label} descriptor: central directory found after the local records`)
      same(descriptorZip.readUInt32LE(cdStart), 0x02014b50, `${label} descriptor: central directory signature`)
      ok(descriptorZip.readUInt32LE(cdStart + 20) > 0, `${label} descriptor: CD compressed size > 0`)
      same(descriptorZip.readUInt32LE(cdStart + 24), payload.length, `${label} descriptor: CD uncompressed size`)
      const descriptorPath = join(ARCHIVE_ROOT, `descriptor-${label}.zip`)
      writeFileSync(descriptorPath, descriptorZip)
      const syncDescDest = join(ARCHIVE_ROOT, `sync-descriptor-${label}`)
      const asyncDescDest = join(ARCHIVE_ROOT, `async-descriptor-${label}`)
      const syncDescResult = extractArchiveSafely({ archivePath: descriptorPath, destinationDir: syncDescDest, kind: 'zip' })
      const asyncDescResult = await extractArchiveSafelyAsync({ archivePath: descriptorPath, destinationDir: asyncDescDest, kind: 'zip' })
      eq(asyncDescResult, syncDescResult, `${label} descriptor result equals sync`)
      eq(asyncDescResult, { extracted: [`descriptor-${label}.txt`, 'after-descriptor.txt'], count: 2 })
      eq(readFileSync(join(asyncDescDest, `descriptor-${label}.txt`)), payload, `${label} descriptor payload extracted`)
      eq(readFileSync(join(asyncDescDest, 'after-descriptor.txt')), Buffer.from('after-descriptor'))
      eq(snapshotTree(asyncDescDest), snapshotTree(syncDescDest))
    }

    const zip64EocdZip = buildZip([
      { name: 'z64/one.txt', data: Buffer.from('zip64-eocd-payload-'.repeat(50)), mode: 0o100644, deflate: true },
      { name: 'z64/two.txt', data: Buffer.from('second'), mode: 0o100644 },
    ], { zip64Eocd: true })
    const eocdOffset = zip64EocdZip.length - 22
    same(zip64EocdZip.readUInt32LE(eocdOffset), 0x06054b50, 'ZIP64 archive ends with EOCD')
    same(zip64EocdZip.readUInt16LE(eocdOffset + 10), 0xffff, 'EOCD totalEntries is saturated')
    same(zip64EocdZip.readUInt32LE(eocdOffset + 12), 0xffffffff, 'EOCD cdSize is saturated')
    same(zip64EocdZip.readUInt32LE(eocdOffset + 16), 0xffffffff, 'EOCD cdOffset is saturated')
    same(zip64EocdZip.readUInt32LE(eocdOffset - 20), 0x07064b50, 'ZIP64 locator precedes EOCD')
    const zip64EocdOffset = Number(zip64EocdZip.readBigUInt64LE(eocdOffset - 20 + 8))
    same(zip64EocdZip.readUInt32LE(zip64EocdOffset), 0x06064b50, 'ZIP64 locator points at the ZIP64 EOCD record')
    const zip64EocdPath = join(ARCHIVE_ROOT, 'zip64-eocd.zip')
    writeFileSync(zip64EocdPath, zip64EocdZip)
    const syncZip64EocdDest = join(ARCHIVE_ROOT, 'sync-zip64-eocd')
    const asyncZip64EocdDest = join(ARCHIVE_ROOT, 'async-zip64-eocd')
    const syncZip64EocdResult = extractArchiveSafely({ archivePath: zip64EocdPath, destinationDir: syncZip64EocdDest, kind: 'zip' })
    const asyncZip64EocdResult = await extractArchiveSafelyAsync({ archivePath: zip64EocdPath, destinationDir: asyncZip64EocdDest, kind: 'zip' })
    eq(asyncZip64EocdResult, syncZip64EocdResult, 'ZIP64 EOCD result equals sync')
    eq(asyncZip64EocdResult, { extracted: ['z64/one.txt', 'z64/two.txt'], count: 2 })
    eq(readFileSync(join(asyncZip64EocdDest, 'z64', 'one.txt')), Buffer.from('zip64-eocd-payload-'.repeat(50)))
    eq(readFileSync(join(asyncZip64EocdDest, 'z64', 'two.txt'), 'utf8'), 'second', 'ZIP64 EOCD async extraction writes the second entry verbatim')
    eq(readFileSync(join(syncZip64EocdDest, 'z64', 'two.txt'), 'utf8'), 'second', 'ZIP64 EOCD sync extraction writes the second entry verbatim')
    eq(snapshotTree(asyncZip64EocdDest), snapshotTree(syncZip64EocdDest))
  })

  // =========================================================================
  // 7. Dead branch removal + export surface
  // =========================================================================
  await runSection('7. unreachable external branch removed while exports stay intact', async () => {
    const clientsDir = join(REPO_ROOT, 'src', 'host', 'lib', 'clients')
    const files = [
      ...readdirSync(clientsDir).filter((name) => name.endsWith('.ts')).map((name) => join(clientsDir, name)),
      join(REPO_ROOT, 'dist', 'agent-clients.js'),
    ]
    for (const file of files) {
      const source = readFileSync(file, 'utf8')
      notOk(/installKind\s*===\s*['"]external['"]/.test(source), `${relative(REPO_ROOT, file)}: no installKind external branch`)
      notOk(source.includes('EXTERNAL_PROVIDER'), `${relative(REPO_ROOT, file)}: no unreachable EXTERNAL_PROVIDER error`)
    }
    eq([...EXTERNAL_CLIENT_ONLY_IDS], [], 'EXTERNAL_CLIENT_ONLY_IDS stays empty')
    same(Object.isFrozen(EXTERNAL_CLIENT_ONLY_IDS), true, 'EXTERNAL_CLIENT_ONLY_IDS stays frozen')
    for (const symbol of [
      'extractArchiveSafelyAsync', 'clearAdapterRegistryCache', 'AGENT_CLIENTS_USER_AGENT',
      'extractArchiveSafely', 'loadAdapterRegistry', 'getAgentClientStatus', 'handleAgentClientAction',
    ]) {
      ok(symbol in clients, `facade exports ${symbol}`)
    }
    same(typeof clients.extractArchiveSafelyAsync, 'function')
    same(typeof clients.clearAdapterRegistryCache, 'function')
    same(typeof clients.AGENT_CLIENTS_USER_AGENT, 'string')
  })
}

try {
  await main()
  console.log(`ALL PASS — ${sections.length} sections, ${passed} assertions, failed=${failed}`)
} catch (error) {
  failed += 1
  console.error('PHASE4 TEST FAILURE:', error)
} finally {
  try { rmSync(ROOT, { recursive: true, force: true }) } catch {}
}
if (failed > 0) process.exit(1)
