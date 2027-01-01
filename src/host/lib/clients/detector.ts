/**
 * Managed launch resolution, system-install detection, cached version probing
 * and the public status endpoints. Reads persisted slots and active.json only.
 */
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { prepareCommandSpawn } from '../core/process.js'
import {
  AGENT_CLIENT_SPECS,
  CLIENT_PROVIDER_IDS,
  DEFAULT_PROBE_TIMEOUT_MS,
  FORBIDDEN_CLIENT_PROVIDER_IDS,
  MAX_SYSTEM_VERSION_CACHE,
  clientDir,
  clientsRoot,
  fail,
  findExecutableOnHost,
  isPathInside,
  isRegularFile,
  loadAdapterRegistry,
  loadClientState,
  normalizeStateEntry,
  normalizePreference,
  platformKeyFor,
  resolveClientCatalog,
  type AgentClientSpec,
} from './catalog.js'
import { normalizeArchiveEntryName, resolveWithin } from './archive.js'
import { cleanupStaleClientStaging, jobs, retryPendingCleanup, snapshotJob } from './jobs.js'
import { terminateChildTreeAsync } from '../core/process.js'

const SYSTEM_VERSION_CACHE_TTL_MS = 300_000

// ---------------------------------------------------------------------------
// Managed launch resolution (pure read of active.json)
// ---------------------------------------------------------------------------

export function readActiveJson(providerDir: string): any {
  try {
    const raw = JSON.parse(readFileSync(join(providerDir, 'active.json'), 'utf8'))
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
    return raw
  } catch {
    return undefined
  }
}

export function verifySlotExecutable(slotDir: string, active: any): string {
  const normalized = normalizeArchiveEntryName(active?.command)
  if (normalized.length === 0) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', '托管清单缺少有效的可执行文件相对路径。')
  const abs = resolveWithin(slotDir, normalized)
  let real: string
  try { real = realpathSync(abs) } catch { throw fail(500, 'VERIFY_EXECUTABLE_FAILED', `托管客户端可执行文件不存在：${active.command}`) }
  const realSlot = realpathSync(slotDir)
  if (!isPathInside(realSlot, real)) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `托管客户端可执行文件解析到槽位之外：${active.command}`)
  let st
  try { st = statSync(real) } catch { throw fail(500, 'VERIFY_EXECUTABLE_FAILED', `无法读取托管客户端可执行文件：${active.command}`) }
  if (!st.isFile()) throw fail(500, 'VERIFY_EXECUTABLE_FAILED', `托管客户端入口不是常规文件：${active.command}`)
  return real
}

/**
 * Resolve a managed client's active slot into a launch descriptor. Never
 * throws: missing/corrupt state returns `{ installed: false, ... }`.
 */
export function resolveManagedClientLaunch(providerId: unknown, options: any = {}): any {
  const id = typeof providerId === 'string' ? providerId.trim().toLowerCase() : ''
  const spec = AGENT_CLIENT_SPECS[id]
  if (!spec) return { installed: false, providerId: id, kind: 'unknown', supported: false }
  const {
    env = process.env,
    platform = process.platform,
    arch = process.arch,
    execPath = process.execPath,
    registryAgents,
  } = options
  const providerDir = clientDir(id, env)
  const active = readActiveJson(providerDir)
  if (active === undefined || active.providerId !== id) return { installed: false, providerId: id, kind: 'managed', supported: true }
  const slotId = typeof active.slotId === 'string' ? active.slotId : ''
  if (!/^[A-Za-z0-9._-]+$/.test(slotId) || slotId === '.' || slotId === '..') return { installed: false, providerId: id, kind: 'managed', supported: true, corrupt: true }
  const versionsDir = resolve(providerDir, 'versions')
  const slotDir = resolve(versionsDir, slotId)
  if (!isPathInside(versionsDir, slotDir)) return { installed: false, providerId: id, kind: 'managed', supported: true, corrupt: true }
  let entryAbs: string
  try { entryAbs = verifySlotExecutable(slotDir, active) } catch { return { installed: false, providerId: id, kind: 'managed', supported: true, corrupt: true, reason: 'executable-missing' } }
  const launchMode = active.launchMode === 'node' ? 'node' : 'native'
  let shimPath = ''
  if (launchMode === 'node' && typeof active.shim === 'string' && active.shim.length > 0) {
    try { shimPath = verifySlotExecutable(slotDir, { command: active.shim }) } catch { shimPath = '' }
  }
  const directCommand = launchMode === 'node' ? (shimPath.length > 0 ? shimPath : entryAbs) : entryAbs
  let lockedVersion = ''
  try {
    const row = resolveClientCatalog({ platform, arch, registryAgents }).find((item) => item.id === id)
    lockedVersion = row?.lockedVersion ?? ''
  } catch {}
  return {
    installed: true,
    providerId: id,
    kind: 'managed',
    name: spec.name,
    version: typeof active.version === 'string' ? active.version : '',
    lockedVersion,
    slotId,
    slotDir,
    launchMode,
    command: launchMode === 'node' ? execPath : entryAbs,
    argsPrefix: launchMode === 'node' ? [entryAbs] : [],
    binPath: entryAbs,
    directCommand,
    shimPath,
    distribution: active.distribution === 'binary' ? 'binary' : 'npm',
    integrityMode: typeof active.integrityMode === 'string' ? active.integrityMode : '',
    integrityVerified: active.integrityVerified === true,
    sha256: typeof active.sha256 === 'string' ? active.sha256 : '',
    sha512: typeof active.sha512 === 'string' ? active.sha512 : '',
    args: Array.isArray(active.args) ? [...active.args] : [],
    env: active.env && typeof active.env === 'object' ? { ...active.env } : {},
    installedAt: typeof active.installedAt === 'string' ? active.installedAt : '',
    npmPackage: typeof active.npmPackage === 'string' ? active.npmPackage : '',
    requestedTarget: typeof active.requestedTarget === 'string' ? active.requestedTarget : '',
  }
}

// ---------------------------------------------------------------------------
// System install detection and cached version probing
// ---------------------------------------------------------------------------

const systemVersionCache = new Map<string, { version: string; at: number }>()
const systemVersionInflight = new Map<string, Promise<string>>()

export function clearClientSystemVersionCache(providerId?: unknown): void {
  if (providerId === undefined) { systemVersionCache.clear(); return }
  const id = String(providerId).trim().toLowerCase()
  for (const key of [...systemVersionCache.keys()]) {
    if (key.startsWith(`${id}|`)) systemVersionCache.delete(key)
  }
}

function extractVersionToken(text: unknown): string {
  const match = /v?(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?)/.exec(String(text ?? ''))
  return match ? match[1] : ''
}

/** Run `<file> --version` with a short hard timeout and extract the first version token. */
export function probeExecutableVersion(file: unknown, { timeoutMs = DEFAULT_PROBE_TIMEOUT_MS, platform = process.platform, env }: any = {}): string {
  if (typeof file !== 'string' || file.length === 0) return ''
  try {
    const probeEnv = env && typeof env === 'object' ? env : process.env
    const spawnPlan = prepareCommandSpawn(file, ['--version'], platform, { ...process.env, ...probeEnv })
    const result = spawnSync(spawnPlan.command, spawnPlan.args, {
      encoding: 'utf8',
      timeout: Math.max(1, Number(timeoutMs) || DEFAULT_PROBE_TIMEOUT_MS),
      windowsHide: true,
      shell: spawnPlan.shell,
      windowsVerbatimArguments: spawnPlan.windowsVerbatimArguments,
      env: probeEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const text = `${result?.stdout ?? ''}\n${result?.stderr ?? ''}`
    return extractVersionToken(text)
  } catch {
    return ''
  }
}

/**
 * Asynchronous `<file> --version` probe. The child process is spawned instead
 * of spawnSync so concurrent status probes do not block the Node event loop.
 */
export function probeExecutableVersionAsync(file: unknown, { timeoutMs = DEFAULT_PROBE_TIMEOUT_MS, platform = process.platform, env }: any = {}): Promise<string> {
  return new Promise<string>((resolvePromise) => {
    if (typeof file !== 'string' || file.length === 0) {
      resolvePromise('')
      return
    }
    const limit = Math.max(1, Number(timeoutMs) || DEFAULT_PROBE_TIMEOUT_MS)
    let settled = false
    let timer: NodeJS.Timeout | undefined
    let child: any
    let stdout = ''
    let stderr = ''
    const finish = (value: string): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      resolvePromise(value)
    }
    try {
      const probeEnv = env && typeof env === 'object' ? env : process.env
      const spawnPlan = prepareCommandSpawn(file, ['--version'], platform, { ...process.env, ...probeEnv })
      child = spawn(spawnPlan.command, spawnPlan.args, {
        windowsHide: true,
        shell: spawnPlan.shell,
        windowsVerbatimArguments: spawnPlan.windowsVerbatimArguments,
        env: probeEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch {
      finish('')
      return
    }
    child?.stdout?.on('data', (chunk: any) => { stdout += String(chunk) })
    child?.stderr?.on('data', (chunk: any) => { stderr += String(chunk) })
    child?.once?.('error', () => finish(''))
    child?.once?.('close', () => finish(extractVersionToken(`${stdout}\n${stderr}`)))
    timer = setTimeout(() => {
      try { void terminateChildTreeAsync(child, 'SIGTERM', { platform }) } catch {}
      finish('')
    }, limit)
    timer.unref?.()
  })
}

function rememberSystemVersion(cache: Map<string, { version: string; at: number }>, key: string, version: string, ttl: number, now = Date.now()): void {
  for (const [oldKey, entry] of [...cache]) {
    if (entry === null || typeof entry !== 'object' || now - entry.at >= ttl) cache.delete(oldKey)
  }
  cache.delete(key)
  cache.set(key, { version, at: now })
  while (cache.size > MAX_SYSTEM_VERSION_CACHE) {
    const oldestKey = cache.keys().next().value
    if (oldestKey === undefined) break
    cache.delete(oldestKey)
  }
}

function findSystemExecutable(spec: AgentClientSpec, { env, platform }: any): string | undefined {
  if (spec.id === 'grok-build') {
    const root = typeof env.GROK_HOME === 'string' && env.GROK_HOME.trim().length > 0 ? env.GROK_HOME.trim() : join(homedir(), '.grok')
    const candidates = platform === 'win32'
      ? [join(root, 'bin', 'grok.exe'), join(root, 'bin', 'grok')]
      : [join(root, 'bin', 'grok'), join(root, 'bin', 'grok.exe')]
    for (const candidate of candidates) {
      if (isRegularFile(candidate)) return candidate
    }
  }
  if (spec.id === 'google-ai-plan') {
    // Official agy installer locations: %LOCALAPPDATA%\agy\bin\agy.exe on
    // Windows and ~/.local/bin/agy(.exe) everywhere, then PATH.
    const homeBin = join(homedir(), '.local', 'bin')
    const candidates = [
      ...(env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe')] : []),
      ...(platform === 'win32' ? [join(homeBin, 'agy.exe'), join(homeBin, 'agy')] : [join(homeBin, 'agy'), join(homeBin, 'agy.exe')]),
    ]
    for (const candidate of candidates) {
      if (isRegularFile(candidate)) return candidate
    }
  }
  return findExecutableOnHost(spec.systemCommands ?? [], env, platform)
}

async function detectSystemInstall(spec: AgentClientSpec, options: any): Promise<{ systemInstalled: boolean; systemPath: string; systemVersion: string }> {
  const { env = process.env, platform = process.platform, forceRefresh = false } = options
  const systemPath = findSystemExecutable(spec, { env, platform }) ?? ''
  let systemVersion = ''
  if (systemPath.length > 0) {
    const cache: Map<string, { version: string; at: number }> = options.versionCache instanceof Map ? options.versionCache : systemVersionCache
    const key = `${spec.id}|${platform}|${systemPath}`
    const ttl = Number.isFinite(options.versionCacheTtlMs) ? Number(options.versionCacheTtlMs) : SYSTEM_VERSION_CACHE_TTL_MS
    const cached = cache.get(key)
    if (!forceRefresh && cached !== undefined && Date.now() - cached.at < ttl) {
      systemVersion = cached.version
    } else {
      const probeOptions = { timeoutMs: options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS, platform, providerId: spec.id }
      if (typeof options.probeSystemVersion === 'function') {
        try {
          const value = await options.probeSystemVersion(systemPath, probeOptions)
          systemVersion = typeof value === 'string' ? value : ''
        } catch {
          systemVersion = ''
        }
      } else {
        let inflight = systemVersionInflight.get(key)
        if (inflight === undefined) {
          const created = probeExecutableVersionAsync(systemPath, { timeoutMs: probeOptions.timeoutMs, platform, env })
            .then((value) => typeof value === 'string' ? value : '')
            .catch(() => '')
            .finally(() => {
              if (systemVersionInflight.get(key) === created) systemVersionInflight.delete(key)
            })
          inflight = created
          systemVersionInflight.set(key, created)
        }
        systemVersion = await inflight
      }
      rememberSystemVersion(cache, key, systemVersion, ttl)
    }
  }
  return { systemInstalled: systemPath.length > 0, systemPath, systemVersion }
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

function effectiveSourceFor(spec: AgentClientSpec, catalog: any, preference: string, managedInstalled: boolean, systemInstalled: boolean, env: any, platform: string): string {
  const order = preference === 'system' ? ['system', 'managed'] : ['managed', 'system']
  for (const candidate of order) {
    if (candidate === 'managed' && managedInstalled) return 'managed'
    if (candidate === 'system' && systemInstalled) return 'system'
  }
  if (spec.id !== 'grok-build' && catalog.npm !== null && findExecutableOnHost(['npx'], env, platform) !== undefined) return 'npx'
  return 'missing'
}

/** Public status of one Agent client (managed slot, system install, preference, job). */
export async function getAgentClientStatus(providerId: unknown, options: any = {}): Promise<any> {
  const id = typeof providerId === 'string' ? providerId.trim().toLowerCase() : ''
  if (FORBIDDEN_CLIENT_PROVIDER_IDS.includes(id as any)) throw fail(400, 'FORBIDDEN_PROVIDER', `Agent Provider "${id}" is permanently unsupported in Provider Hub`)
  const spec = AGENT_CLIENT_SPECS[id]
  if (!spec) throw fail(400, 'UNKNOWN_PROVIDER', `未知 Agent 客户端：${providerId}`)
  const { env = process.env, platform = process.platform } = options
  const catalog = resolveClientCatalog(options).find((row) => row.id === id)
  const state = loadClientState(env).providers[id] ?? normalizeStateEntry(undefined)
  const managed = resolveManagedClientLaunch(id, options)
  const managedInstalled = managed.installed === true
  const { systemInstalled, systemPath, systemVersion } = await detectSystemInstall(spec, options)
  const preference = normalizePreference(state.sourcePreference)
  const job = jobs.get(id)
  const effectiveSource = effectiveSourceFor(spec, catalog ?? { npm: null }, preference, managedInstalled, systemInstalled, env, platform)
  return {
    id: spec.id,
    name: spec.name,
    installKind: spec.installKind,
    registryId: spec.registryId,
    distribution: spec.distribution,
    lockedVersion: catalog?.lockedVersion ?? '',
    platformKey: catalog?.platformKey ?? '',
    platformSupported: catalog?.platformSupported === true,
    unsupportedReason: catalog?.unsupportedReason ?? '',
    registrySource: catalog?.registrySource ?? '',
    integrityMode: catalog?.integrityMode ?? '',
    managedInstalled,
    managedVersion: managedInstalled ? managed.version : '',
    managed: managedInstalled ? {
      version: managed.version,
      slotId: managed.slotId,
      installedAt: managed.installedAt,
      requestedTarget: managed.requestedTarget,
      distribution: managed.distribution,
      launchMode: managed.launchMode,
      integrityMode: managed.integrityMode,
      integrityVerified: managed.integrityVerified,
      sha256: managed.sha256,
      sha512: managed.sha512,
      npmPackage: managed.npmPackage,
    } : null,
    systemInstalled,
    systemPath,
    systemVersion,
    sourcePreference: preference,
    conflict: spec.installKind === 'managed' && systemInstalled && !managedInstalled ? 'system-installed' : '',
    effectiveSource,
    systemAdopted: Boolean(systemInstalled && !managedInstalled && effectiveSource === 'system'),
    pendingCleanup: state.pendingCleanup === true,
    pendingCleanupSlots: [...state.pendingCleanupSlots],
    job: job ? snapshotJob(job) : null,
  }
}

/** GET payload: catalog + managed/system state for all 12 providers. */
export async function listAgentClientsStatus(options: any = {}): Promise<any> {
  const { env = process.env, platform = process.platform, arch = process.arch, refresh = false } = options
  const statusOptions = { ...options, env, platform, arch, forceRefresh: refresh || options.forceRefresh === true }
  if (refresh === true) {
    clearClientSystemVersionCache()
    retryPendingCleanup({ env })
  }
  cleanupStaleClientStaging({ env })
  const registry = loadAdapterRegistry({ registryAgents: options.registryAgents })
  const providers = await Promise.all(CLIENT_PROVIDER_IDS.map((id) => getAgentClientStatus(id, statusOptions)))
  return {
    version: 1,
    clientsRoot: clientsRoot(env),
    platformKey: platformKeyFor(platform, arch),
    platform,
    arch,
    registrySource: registry.source,
    registryPath: registry.path,
    providers,
    jobs: [...jobs.values()].map(snapshotJob),
  }
}
