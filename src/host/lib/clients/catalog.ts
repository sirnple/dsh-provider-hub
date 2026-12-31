/**
 * Managed Agent CLI catalog: public constants, locked registry fallback,
 * adapter registry discovery with an mtime/size cache, platform resolution and
 * the persisted client state file.
 */
import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { atomicWriteJsonSync } from '../core/fs-atomic.js'

// ---------------------------------------------------------------------------
// Public constants
// ---------------------------------------------------------------------------

export const MANAGED_CLIENT_IDS = Object.freeze([
  'google-ai-plan',
  'grok-build',
  'github-copilot',
  'codebuddy',
  'kiro',
  'devin',
  'qoder',
  'auggie',
  'amp',
  'factory-droid',
  'junie',
  'muse-code',
] as const)
export const EXTERNAL_CLIENT_ONLY_IDS = Object.freeze([] as const)
export const CLIENT_PROVIDER_IDS = Object.freeze([...MANAGED_CLIENT_IDS] as const)
export const FORBIDDEN_CLIENT_PROVIDER_IDS = Object.freeze(['claude', 'claude-acp', 'claude-code', 'anthropic-claude'] as const)
export const CLIENT_SOURCE_PREFERENCES = Object.freeze(['auto', 'managed', 'system'] as const)
export const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024
export const DEFAULT_DOWNLOAD_TIMEOUT_MS = 180_000
export const MAX_REDIRECTS = 5
export const DEFAULT_PROBE_TIMEOUT_MS = 2_500
export const GROK_INSTALL_HOME_DIR = '.grok-install-home'
export const MAX_SYSTEM_VERSION_CACHE = 128

export interface AgentClientSpec {
  id: string
  name: string
  registryId: string
  distribution: 'npm' | 'binary'
  installKind: 'managed'
  binNames: readonly string[]
  systemCommands: readonly string[]
}

/**
 * Host registry of the clients this module understands. `systemCommands` are
 * the public ACP executables looked up on PATH for conflict detection.
 */
export const AGENT_CLIENT_SPECS: Readonly<Record<string, AgentClientSpec>> = Object.freeze({
  'grok-build': Object.freeze({
    id: 'grok-build', name: 'Grok Build', registryId: 'grok-build', distribution: 'npm', installKind: 'managed',
    binNames: Object.freeze(['grok']), systemCommands: Object.freeze(['grok']),
  }),
  'github-copilot': Object.freeze({
    id: 'github-copilot', name: 'GitHub Copilot', registryId: 'github-copilot-cli', distribution: 'npm', installKind: 'managed',
    binNames: Object.freeze(['copilot']), systemCommands: Object.freeze(['copilot']),
  }),
  codebuddy: Object.freeze({
    id: 'codebuddy', name: 'CodeBuddy / WorkBuddy Code', registryId: 'codebuddy-code', distribution: 'npm', installKind: 'managed',
    binNames: Object.freeze(['codebuddy', 'codebuddy-code', 'cbc']), systemCommands: Object.freeze(['codebuddy', 'codebuddy-code']),
  }),
  kiro: Object.freeze({
    id: 'kiro', name: 'Kiro CLI', registryId: 'kiro', distribution: 'binary', installKind: 'managed',
    binNames: Object.freeze(['kiro-cli', 'kiro']), systemCommands: Object.freeze(['kiro-cli', 'kiro']),
  }),
  devin: Object.freeze({
    id: 'devin', name: 'Devin CLI', registryId: 'devin', distribution: 'binary', installKind: 'managed',
    binNames: Object.freeze(['devin']), systemCommands: Object.freeze(['devin']),
  }),
  qoder: Object.freeze({
    id: 'qoder', name: 'Qoder CLI', registryId: 'qoder', distribution: 'npm', installKind: 'managed',
    binNames: Object.freeze(['qodercli', 'qoder']), systemCommands: Object.freeze(['qodercli', 'qoderclicn']),
  }),
  auggie: Object.freeze({
    id: 'auggie', name: 'Auggie CLI', registryId: 'auggie', distribution: 'npm', installKind: 'managed',
    binNames: Object.freeze(['auggie']), systemCommands: Object.freeze(['auggie']),
  }),
  amp: Object.freeze({
    id: 'amp', name: 'Amp', registryId: 'amp-acp', distribution: 'binary', installKind: 'managed',
    binNames: Object.freeze(['amp-acp', 'amp']), systemCommands: Object.freeze(['amp-acp']),
  }),
  'factory-droid': Object.freeze({
    id: 'factory-droid', name: 'Factory Droid', registryId: 'factory-droid', distribution: 'npm', installKind: 'managed',
    binNames: Object.freeze(['droid']), systemCommands: Object.freeze(['droid']),
  }),
  junie: Object.freeze({
    id: 'junie', name: 'JetBrains Junie', registryId: 'junie', distribution: 'binary', installKind: 'managed',
    binNames: Object.freeze(['junie']), systemCommands: Object.freeze(['junie']),
  }),
  'muse-code': Object.freeze({
    id: 'muse-code', name: 'Muse Code', registryId: 'muse-code', distribution: 'binary', installKind: 'managed',
    binNames: Object.freeze(['muse', 'muse-code']), systemCommands: Object.freeze(['muse', 'muse-code']),
  }),
  'google-ai-plan': Object.freeze({
    id: 'google-ai-plan', name: 'Antigravity', registryId: 'antigravity-acp', distribution: 'binary', installKind: 'managed',
    binNames: Object.freeze(['antigravity', 'agy']), systemCommands: Object.freeze(['agy']),
  }),
})

/** Structured error carrying the HTTP status, machine code and public details. */
export class AgentClientError extends Error {
  status: number
  code: string
  details: Record<string, any>

  constructor(status: number, code: string, message: string, details: Record<string, any> = {}) {
    super(message)
    this.name = 'AgentClientError'
    this.status = status
    this.code = code
    this.details = details
  }
}

export const fail = (status: number, code: string, message: string, details: Record<string, any> = {}): AgentClientError =>
  new AgentClientError(status, code, message, details)

// ---------------------------------------------------------------------------
// Locked registry fallback (external JSON resource shipped beside the modules)
// ---------------------------------------------------------------------------

const LOCKED_AGENT_REGISTRY: Record<string, any> = JSON.parse(
  readFileSync(fileURLToPath(new URL('./locked-registry.json', import.meta.url)), 'utf8'),
)

// Package root for both layouts: repository `dist/lib/clients/` and packed
// tarball `package/dist/lib/clients/` are three levels below the root. External
// candidates are joined from the root so only in-tarball resources are
// expressed as `new URL(..., import.meta.url)` references.
const PACKAGE_ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const ADAPTER_REGISTRY_CANDIDATES: readonly string[] = Object.freeze([
  join(PACKAGE_ROOT, 'node_modules', '@sirnple', 'dsh-acp-adapter', 'assets', 'registry', 'registry.json'),
  resolve(PACKAGE_ROOT, '../dsh-acp-adapter/assets/registry/registry.json'),
])

export interface AdapterRegistry {
  agents: any[]
  source: string
  path: string
}

interface AdapterRegistryCacheEntry {
  key: string
  snapshot: AdapterRegistry
}

let adapterRegistryCache: AdapterRegistryCacheEntry | undefined

/** Forget the memoized registry so the next lookup re-reads the candidate. */
export function clearAdapterRegistryCache(): void {
  adapterRegistryCache = undefined
}

function normalizeRegistryAgents(value: unknown): any[] {
  if (Array.isArray(value)) return value.filter((entry) => entry && typeof entry === 'object')
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, any>).map(([id, entry]) => ({
      ...(entry && typeof entry === 'object' ? entry : {}),
      id,
    }))
  }
  return []
}

/**
 * Load the adapter's bundled registry, an injected copy, or the locked
 * fallback. When `registryAgents` is omitted the candidate adapter
 * registry.json files (or the caller-supplied `candidates`, used by tests) are
 * stat()ed first and a cache entry keyed by (path, mtimeMs, size) is reused
 * without reading or parsing the file again. Every call returns a
 * structuredClone of the cached snapshot so caller edits cannot pollute it.
 */
export function loadAdapterRegistry({ registryAgents, candidates }: { registryAgents?: unknown; candidates?: readonly string[] } = {}): AdapterRegistry {
  if (registryAgents !== undefined) return { agents: normalizeRegistryAgents(registryAgents), source: 'injected', path: '' }
  const candidatePaths = candidates ?? ADAPTER_REGISTRY_CANDIDATES
  for (const candidate of candidatePaths) {
    let stat
    try { stat = statSync(candidate) } catch { continue }
    if (!stat.isFile()) continue
    const key = `${candidate}\u0000${stat.mtimeMs}\u0000${stat.size}`
    if (adapterRegistryCache?.key === key) return structuredClone(adapterRegistryCache.snapshot)
    try {
      const parsed = JSON.parse(readFileSync(candidate, 'utf8'))
      if (Array.isArray(parsed?.agents)) {
        const snapshot: AdapterRegistry = { agents: parsed.agents, source: 'adapter', path: candidate }
        adapterRegistryCache = { key, snapshot }
        return structuredClone(snapshot)
      }
    } catch {}
  }
  // The fallback cache key includes the candidate list so an injected
  // `candidates` override never shadows the default lookup (or vice versa).
  const bundledKey = `bundled\u0000${candidatePaths.join('\u0000')}`
  if (adapterRegistryCache?.key === bundledKey) return structuredClone(adapterRegistryCache.snapshot)
  const snapshot: AdapterRegistry = { agents: [], source: 'bundled', path: '' }
  adapterRegistryCache = { key: bundledKey, snapshot }
  return structuredClone(snapshot)
}

export function lockEntryFor(registry: AdapterRegistry, spec: AgentClientSpec): { entry: any; source: string } {
  const upstream = registry.agents.find((entry) => entry?.id === spec.registryId) ?? registry.agents.find((entry) => entry?.id === spec.id)
  if (upstream !== undefined) return { entry: upstream, source: registry.source }
  const locked = LOCKED_AGENT_REGISTRY[spec.registryId] ?? LOCKED_AGENT_REGISTRY[spec.id]
  if (locked !== undefined) return { entry: locked, source: 'bundled' }
  return { entry: undefined, source: registry.source }
}

function parseNpmPackageName(npxPackage: unknown): string {
  const text = String(npxPackage ?? '').trim()
  if (text.length === 0) return ''
  let name = text
  if (text.startsWith('@')) {
    const slash = text.indexOf('/')
    if (slash === -1) return ''
    const at = text.indexOf('@', slash)
    if (at !== -1) name = text.slice(0, at)
  } else {
    const at = text.indexOf('@')
    if (at !== -1) name = text.slice(0, at)
  }
  return /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(name) ? name : ''
}

/** Resolve the locked version and official distribution for every known provider. */
export function resolveClientCatalog(options: any = {}): any[] {
  const { platform = process.platform, arch = process.arch, registryAgents } = options
  const platformKey = platformKeyFor(platform, arch)
  const registry = loadAdapterRegistry({ registryAgents })
  return CLIENT_PROVIDER_IDS.map((id) => buildCatalogEntry(AGENT_CLIENT_SPECS[id], registry, platformKey, platform, arch))
}

function buildCatalogEntry(spec: AgentClientSpec, registry: AdapterRegistry, platformKey: string, platform: string, arch: string): any {
  const base: Record<string, any> = {
    id: spec.id,
    name: spec.name,
    installKind: spec.installKind,
    registryId: spec.registryId,
    distribution: spec.distribution,
    platformKey,
    platformSupported: false,
    unsupportedReason: '',
    lockedVersion: '',
    registrySource: 'bundled',
    integrityMode: '',
    archiveKind: '',
    npm: null,
    binary: null,
  }
  const { entry, source } = lockEntryFor(registry, spec)
  base.registrySource = source
  if (entry === undefined) {
    return { ...base, unsupportedReason: `未找到 ${spec.name}（${spec.registryId}）的官方注册表条目，无法确定锁定版本。` }
  }
  const lockedVersion = typeof entry.version === 'string' ? entry.version.trim() : ''
  base.lockedVersion = lockedVersion
  if (!platformKey) {
    return { ...base, unsupportedReason: `当前平台 ${platform}/${arch} 不受支持，无法托管安装 ${spec.name}。` }
  }
  if (spec.distribution === 'npm') {
    const npx = entry.distribution?.npx
    const packageName = parseNpmPackageName(npx?.package)
    if (packageName.length === 0 || lockedVersion.length === 0) {
      return { ...base, unsupportedReason: `${spec.name} 的官方注册表缺少有效的 npm 分发包或锁定版本。` }
    }
    return {
      ...base,
      platformSupported: true,
      integrityMode: 'npm',
      npm: {
        packageName,
        version: lockedVersion,
        registrySpec: typeof npx.package === 'string' ? npx.package : `${packageName}@${lockedVersion}`,
        args: Array.isArray(npx.args) ? [...npx.args] : [],
        env: npx.env && typeof npx.env === 'object' ? { ...npx.env } : {},
      },
    }
  }
  const binaryMap = entry.distribution?.binary
  const record = binaryMap && typeof binaryMap === 'object' ? binaryMap[platformKey] : undefined
  if (record === undefined || record === null || typeof record.archive !== 'string' || record.archive.length === 0) {
    const available = binaryMap && typeof binaryMap === 'object' ? Object.keys(binaryMap) : []
    const fallbackSha512 = typeof record?.sha512 === 'string' ? record.sha512.trim().toLowerCase() : ''
    const fallbackSha256 = typeof record?.sha256 === 'string' ? record.sha256.trim().toLowerCase() : ''
    return {
      ...base,
      unsupportedReason: `当前平台 ${platformKey} 没有 ${spec.name} 的官方分发包（注册表仅提供 ${available.join(' / ') || '无'}），无法安装；请改用系统安装或其他支持该平台的 Agent。`,
      integrityMode: fallbackSha512.length > 0 ? 'sha512' : fallbackSha256.length > 0 ? 'sha256' : 'https-only',
    }
  }
  const archiveKind = detectArchiveKind(record.archive)
  const sha256 = typeof record.sha256 === 'string' ? record.sha256.trim().toLowerCase() : ''
  const sha512 = typeof record.sha512 === 'string' ? record.sha512.trim().toLowerCase() : ''
  return {
    ...base,
    platformSupported: true,
    integrityMode: sha512.length > 0 ? 'sha512' : sha256.length > 0 ? 'sha256' : 'https-only',
    archiveKind,
    binary: {
      archiveUrl: record.archive,
      archiveKind,
      sha256,
      sha512,
      cmd: typeof record.cmd === 'string' ? record.cmd : '',
      args: Array.isArray(record.args) ? [...record.args] : [],
      env: record.env && typeof record.env === 'object' ? { ...record.env } : {},
    },
  }
}

export function detectArchiveKind(archiveUrl: unknown): 'zip' | 'tar.gz' | 'single' {
  let pathname: string
  try { pathname = new URL(String(archiveUrl)).pathname.toLowerCase() } catch { pathname = String(archiveUrl).toLowerCase().split('?')[0] }
  if (pathname.endsWith('.zip')) return 'zip'
  if (pathname.endsWith('.tar.gz') || pathname.endsWith('.tgz')) return 'tar.gz'
  return 'single'
}

// ---------------------------------------------------------------------------
// Small path / fs helpers shared by the other client modules
// ---------------------------------------------------------------------------

export function isPathInside(parentDir: string, candidate: string): boolean {
  const parent = resolve(parentDir)
  const child = resolve(candidate)
  if (parent === child) return false
  const rel = relative(parent, child)
  return rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel)
}

export function isPathInsideOrSame(parentDir: string, candidate: string): boolean {
  const parent = resolve(parentDir)
  const child = resolve(candidate)
  if (parent === child) return true
  const rel = relative(parent, child)
  return rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel)
}

export function normalizePreference(value: unknown): 'auto' | 'managed' | 'system' {
  return value === 'managed' || value === 'system' ? value : 'auto'
}

export function isRegularFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

export function readFileHeadSync(file: string, length = 512): Buffer {
  let fd
  try {
    fd = openSync(file, 'r')
    const buffer = Buffer.alloc(length)
    const read = readSync(fd, buffer, 0, length, 0)
    return buffer.subarray(0, read)
  } catch {
    return Buffer.alloc(0)
  } finally {
    if (fd !== undefined) { try { closeSync(fd) } catch {} }
  }
}

/** Public path helpers. */
export function clientsRoot(env: any = process.env): string {
  return join(env?.DSH_HOME || join(homedir(), '.dsh'), 'provider-agent-clients')
}

export function clientDir(providerId: string, env: any = process.env): string {
  return join(clientsRoot(env), String(providerId))
}

export function clientStatePath(env: any = process.env): string {
  return join(clientsRoot(env), 'state.json')
}

/**
 * Locate an executable on PATH or standard user bin folders without invoking a
 * shell. Mirrors external-agents.js `findExecutableOnHost` so system conflict
 * detection sees the same installation the Provider Hub launcher sees.
 */
export function findExecutableOnHost(names: any, env: any = process.env, platform: string = process.platform): string | undefined {
  const list = Array.isArray(names) ? names : [names]
  const pathDirs = String(env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)
  // Respect a redirected HOME (isolated tests, sandboxed child envs) before
  // falling back to the OS account home.
  const userHome = env.HOME || homedir()
  const extraDirs: string[] = platform === 'win32'
    ? [
      ...(env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links')] : []),
      ...(env.APPDATA ? [join(env.APPDATA, 'npm')] : []),
      join(userHome, '.local', 'bin'),
    ]
    : [
      join(userHome, '.local', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
    ]
  const dirs = [...new Set([...pathDirs, ...extraDirs].filter(Boolean))]
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  for (const name of list) {
    if (typeof name !== 'string' || name.length === 0) continue
    if (isAbsolute(name) && isRegularFile(name)) return name
    for (const dir of dirs) {
      for (const ext of exts) {
        const candidate = name.endsWith(ext) ? join(dir, name) : join(dir, `${name}${ext}`)
        if (isRegularFile(candidate)) return candidate
      }
    }
  }
  return undefined
}

export function platformKeyFor(platform: string = process.platform, arch: string = process.arch): string {
  const os = platform === 'win32' ? 'windows' : platform === 'darwin' ? 'darwin' : platform === 'linux' ? 'linux' : ''
  const cpu = arch === 'x64' ? 'x86_64' : arch === 'arm64' ? 'aarch64' : ''
  if (!os || !cpu) return ''
  return `${os}-${cpu}`
}

// ---------------------------------------------------------------------------
// Persistent state
// ---------------------------------------------------------------------------

export function defaultClientState(): { version: 1; providers: Record<string, any> } {
  return { version: 1, providers: {} }
}

export function normalizeStateEntry(entry: any): any {
  return {
    sourcePreference: normalizePreference(entry?.sourcePreference),
    pendingCleanup: entry?.pendingCleanup === true,
    pendingCleanupSlots: Array.isArray(entry?.pendingCleanupSlots)
      ? entry.pendingCleanupSlots.filter((slot: unknown) => typeof slot === 'string' && /^[A-Za-z0-9._-]+$/.test(slot) && slot !== '.' && slot !== '..')
      : [],
  }
}

export function loadClientState(env: any = process.env): { version: 1; providers: Record<string, any> } {
  try {
    const raw = JSON.parse(readFileSync(clientStatePath(env), 'utf8'))
    if (raw === null || typeof raw !== 'object' || raw.version !== 1 || raw.providers === null || typeof raw.providers !== 'object' || Array.isArray(raw.providers)) {
      return defaultClientState()
    }
    const providers: Record<string, any> = {}
    for (const [id, entry] of Object.entries(raw.providers)) {
      if (!AGENT_CLIENT_SPECS[id] || entry === null || typeof entry !== 'object') continue
      providers[id] = normalizeStateEntry(entry)
    }
    return { version: 1, providers }
  } catch {
    return defaultClientState()
  }
}

export function saveClientState(state: any, env: any = process.env): void {
  atomicWriteJsonSync(clientStatePath(env), state, { throwOnError: true })
}

export function withProviderState(state: any, providerId: string, entry: any): any {
  return { ...state, providers: { ...state.providers, [providerId]: normalizeStateEntry(entry) } }
}

/** Resolve how the launcher should prefer managed vs system vs npm-installed clients. */
export function getClientSourcePreference(providerId: unknown, options: any = {}): 'auto' | 'managed' | 'system' {
  const { env = process.env } = options
  const id = typeof providerId === 'string' ? providerId.trim().toLowerCase() : ''
  if (!AGENT_CLIENT_SPECS[id]) return 'auto'
  return normalizePreference(loadClientState(env).providers[id]?.sourcePreference)
}
