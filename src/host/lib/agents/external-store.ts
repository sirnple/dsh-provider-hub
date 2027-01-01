/**
 * Persistence, account discovery, launch resolution and store mutations for
 * the 10 official non-Claude external Agent Providers plus custom ACP Agents.
 * Authentication stays owned by each official CLI; this module never reads or
 * stores plaintext tokens or API keys.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { atomicWriteFileSync, removeDirIfEmpty } from '../core/fs-atomic.js'
import { resolveWindowsNpxCli } from '../core/process.js'
import { resolveHostDshHome } from '../core/paths.js'
import {
  GOOGLE_PROVIDER_ID,
  GROK_PROVIDER_ID,
  readUnifiedAgentStore,
  unifiedAgentStorePath,
  writeUnifiedAgentStore,
} from './agent-store.js'
import * as accountLeasesModule from '../../account-leases.js'
import * as agentClientsModule from '../../agent-clients.js'

// The hand-written plugin modules ship without .d.ts declarations; keep the
// static ESM edge for runtime resolution while treating their values as any.
const accountLeases: any = accountLeasesModule
const agentClients: any = agentClientsModule
import {
  ACCOUNT_ID_PATTERN,
  CUSTOM_AGENT_ID_PATTERN,
  FORBIDDEN_AGENT_PROVIDER_IDS,
  accountIsolationEnv,
  accountLoginHint,
  assertAllowedExternalAgent,
  assertNoClaudeAgentContent,
  customSpecFromEntry,
  deriveCustomAgentId,
  deriveCustomAgentName,
  externalAgentSpec,
  isAutoSyncedLabel,
  isReservedCustomAgentId,
  isSyncedExternalAccount,
  listAllExternalAgentSpecs,
  normalizeLoadedCustomProvider,
  usageRefForExternalAccount,
  validateCustomAgentFields,
} from './specs.js'

export function externalAgentStatePath(env: any = process.env): string {
  return unifiedAgentStorePath(env)
}

export function authRoot(env: any = process.env): string {
  return join(resolveHostDshHome(env), 'provider-agent-auth')
}

export function defaultExternalAgentStore(): any {
  return { version: 1, providers: {}, managedRouteKeys: [] }
}

export function syncHostExternalAccount(spec: any, entry: any, { env = process.env, platform = process.platform, force = false }: any = {}): any {
  const probeAccount = { id: 'host', source: 'synced', system: false, home: '' }
  const auth = inspectExternalAccountAuth(spec, probeAccount, env, platform)
  if (auth.authPresent !== true) {
    return { changed: false, hostAuthPresent: false, hostSyncAvailable: false, synced: false }
  }
  const accounts = Array.isArray(entry.accounts) ? entry.accounts : (entry.accounts = [])
  const existing = accounts.find((account: any) => isSyncedExternalAccount(account))
  if (existing !== undefined) {
    let changed = false
    if (existing.source !== 'synced') { existing.source = 'synced'; changed = true }
    if (existing.system !== false) { existing.system = false; changed = true }
    if (auth.publicLabel && isAutoSyncedLabel(existing.label, existing.id) && existing.label !== auth.publicLabel) {
      existing.label = auth.publicLabel
      changed = true
    }
    if (!entry.active || !accounts.some((account: any) => account.id === entry.active)) {
      entry.active = existing.id
      changed = true
    }
    return { changed, hostAuthPresent: true, hostSyncAvailable: false, synced: true, accountId: existing.id }
  }
  if (entry.dismissedHost === true && force !== true) {
    return { changed: false, hostAuthPresent: true, hostSyncAvailable: true, synced: false }
  }
  entry.dismissedHost = false
  let id = 'host'
  for (let suffix = 2; accounts.some((account: any) => account.id === id); suffix += 1) {
    id = `host-${suffix}`
  }
  accounts.push({
    id,
    label: auth.publicLabel || '本机登录',
    source: 'synced',
    system: false,
    home: '',
    usageRef: usageRefForExternalAccount(spec.id, 'system'),
  })
  if (!entry.active || !accounts.some((account: any) => account.id === entry.active)) {
    entry.active = id
  }
  return { changed: true, hostAuthPresent: true, hostSyncAvailable: false, synced: true, accountId: id }
}

/** Run host login sync for every enabled provider in one store. */
export function syncAllHostExternalAccounts(store: any, { env = process.env, platform = process.platform }: any = {}): any {
  let changed = false
  for (const spec of listAllExternalAgentSpecs(store)) {
    if (spec.custom === true) continue
    const entry = store?.providers?.[spec.id]
    if (!entry || entry.enabled !== true) continue
    const result = syncHostExternalAccount(spec, entry, { env, platform })
    if (result.changed) changed = true
  }
  return { store, changed }
}

export function loadExternalAgentStore(env: any = process.env, platform = process.platform): any {
  try {
    const { store: raw } = readUnifiedAgentStore(env)
    if (raw?.version !== 1 || raw.providers === null || typeof raw.providers !== 'object' || Array.isArray(raw.providers)) {
      return defaultExternalAgentStore()
    }
    const providers: Record<string, any> = {}
    for (const [id, entry] of Object.entries(raw.providers) as [string, any][]) {
      if (id === GROK_PROVIDER_ID || id === GOOGLE_PROVIDER_ID) continue
      let spec = externalAgentSpec(id)
      let customEntry: any
      if (spec === undefined && entry !== null && typeof entry === 'object' && entry.custom === true) {
        customEntry = normalizeLoadedCustomProvider(id, entry)
        if (customEntry === undefined) continue
        spec = customSpecFromEntry(id, customEntry)
      }
      if (spec === undefined || entry === null || typeof entry !== 'object') continue
      let remappedSystemActive = false
      const accounts: any[] = []
      for (const item of Array.isArray(entry.accounts) ? entry.accounts : []) {
        if (!item || typeof item !== 'object' || typeof item.id !== 'string' || item.id.length === 0) continue
        const home = typeof item.home === 'string' ? item.home.trim() : ''
        const rawLabel = typeof item.label === 'string' ? item.label.trim() : ''
        const isLegacySystemPlaceholder =
          item.source === undefined &&
          (item.system === true || item.id === 'system') &&
          home.length === 0 &&
          (rawLabel === '' || rawLabel === '系统登录' || rawLabel === 'system')
        if (isLegacySystemPlaceholder) {
          const hostAuth = inspectExternalAccountAuth(spec, { id: 'host', source: 'synced', system: false, home: '' }, env, platform)
          if (hostAuth.authPresent !== true) continue
          accounts.push({
            id: 'host',
            label: hostAuth.publicLabel || '本机登录',
            source: 'synced',
            system: false,
            home: '',
            usageRef: typeof item.usageRef === 'string' && item.usageRef.length > 0
              ? item.usageRef
              : usageRefForExternalAccount(spec.id, 'system'),
          })
          remappedSystemActive = true
          continue
        }
        const source = item.source === 'synced' || item.source === 'isolated'
          ? item.source
          : home.length > 0 ? 'isolated' : 'synced'
        accounts.push({
          id: item.id,
          label: rawLabel.length > 0 ? rawLabel.slice(0, 80) : (source === 'synced' ? '本机登录' : item.id),
          source,
          system: false,
          home,
          usageRef: typeof item.usageRef === 'string' && item.usageRef.length > 0
            ? item.usageRef
            : usageRefForExternalAccount(spec.id, source === 'synced' ? 'system' : item.id),
          ...(typeof item.identityKey === 'string' && item.identityKey.trim().length > 0 ? { identityKey: item.identityKey.trim() } : {}),
        })
      }
      const requestedActive = remappedSystemActive && entry.active === 'system' ? 'host' : entry.active
      const activeId = accounts.length === 0
        ? ''
        : typeof requestedActive === 'string' && accounts.some((account: any) => account.id === requestedActive)
          ? requestedActive
          : accounts[0].id
      providers[spec.id] = customEntry === undefined
        ? {
            enabled: entry.enabled !== false,
            command: typeof entry.command === 'string' ? entry.command.trim() : '',
            active: activeId,
            accounts,
            dismissedHost: entry.dismissedHost === true,
            loadBalance: entry.loadBalance === true,
          }
        : {
            custom: true,
            enabled: customEntry.enabled,
            name: customEntry.name,
            summary: customEntry.summary,
            command: customEntry.command,
            acpArgs: customEntry.acpArgs,
            staticEnv: customEntry.staticEnv,
            loginCommandText: customEntry.loginCommandText,
            isolation: customEntry.isolation,
            active: activeId,
            accounts,
            dismissedHost: customEntry.dismissedHost,
            loadBalance: customEntry.loadBalance,
          }
    }
    const managedRouteKeys = Array.isArray(raw.managedRouteKeys)
      ? raw.managedRouteKeys.filter((item: any) => typeof item === 'string' && item.length > 0 && !FORBIDDEN_AGENT_PROVIDER_IDS.includes(item))
      : []
    return { version: 1, providers, managedRouteKeys }
  } catch {
    return defaultExternalAgentStore()
  }
}

export function saveExternalAgentStore(store: any, env: any = process.env): void {
  const { store: existing } = readUnifiedAgentStore(env, { persistMigration: false })
  const mergedProviders: Record<string, any> = {}
  for (const preservedId of [GROK_PROVIDER_ID, GOOGLE_PROVIDER_ID]) {
    const preserved = existing.providers?.[preservedId]
    if (preserved !== null && preserved !== undefined && typeof preserved === 'object') {
      mergedProviders[preservedId] = preserved
    }
  }
  for (const [id, entry] of Object.entries(store?.providers ?? {})) {
    if (id === GROK_PROVIDER_ID || id === GOOGLE_PROVIDER_ID) continue
    mergedProviders[id] = entry
  }
  writeUnifiedAgentStore({
    version: 1,
    providers: mergedProviders,
    managedRouteKeys: Array.isArray(store?.managedRouteKeys) ? store.managedRouteKeys : [],
  }, env)
}

function isRegularFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

/** Locate an executable on PATH or standard user bin folders without invoking a shell. */
export function findExecutableOnHost(names: any, env: any = process.env, platform = process.platform): string | undefined {
  const list = Array.isArray(names) ? names : [names]
  const pathDirs = String(env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)
  // Respect a redirected HOME (isolated tests, sandboxed child envs) before
  // falling back to the OS account home.
  const userHome = env.HOME || homedir()
  const extraDirs = platform === 'win32'
    ? [
      join(env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links'),
      join(env.APPDATA || '', 'npm'),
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

/** Resolve how to launch one external Agent Provider's ACP process. */
export function resolveExternalAgentLaunch(spec: any, configuredCommand = '', env: any = process.env, platform = process.platform): any {
  const custom = typeof configuredCommand === 'string' ? configuredCommand.trim() : ''
  if (custom.length > 0) {
    return {
      command: custom,
      args: [...spec.acpArgs],
      source: 'custom',
      cliPresent: isAbsolute(custom) ? isRegularFile(custom) : Boolean(findExecutableOnHost([custom], env, platform)),
    }
  }
  // Managed client priority: custom > (system preference ? system : managed > system) > npx > missing.
  // When no managed client is installed this returns exactly the pre-existing shape.
  const preference = agentClients.getClientSourcePreference(spec.id, { env, platform })
  const managed = agentClients.resolveManagedClientLaunch(spec.id, { env, platform })
  const managedLaunch = () => {
    if (managed.installed !== true) return undefined
    return {
      command: managed.command,
      args: [...(managed.argsPrefix ?? []), ...spec.acpArgs],
      source: 'managed',
      cliPresent: true,
      managedVersion: managed.version,
      managedSlotId: managed.slotId,
      launchMode: managed.launchMode,
    }
  }
  const systemLaunch = () => {
    const direct = findExecutableOnHost(spec.executables, env, platform)
    if (direct === undefined) return undefined
    return {
      command: direct,
      args: [...spec.acpArgs],
      source: 'binary',
      cliPresent: true,
    }
  }
  const ordered = preference === 'system' ? [systemLaunch, managedLaunch] : [managedLaunch, systemLaunch]
  for (const candidate of ordered) {
    const resolved = candidate()
    if (resolved !== undefined) return resolved
  }
  if (typeof spec.npxPackage === 'string' && spec.npxPackage.length > 0) {
    const npx = findExecutableOnHost(['npx'], env, platform)
    const npxArgs = ['-y', spec.npxPackage, ...(spec.npxArgs ?? spec.acpArgs)]
    if (platform === 'win32' && npx !== undefined) {
      // Prefer running the npm CLI entry through Node instead of letting
      // cmd.exe parse a `.cmd` path that may contain spaces.
      const viaNode = resolveWindowsNpxCli(npx)
      if (viaNode !== undefined) {
        return {
          command: viaNode.command,
          args: [...viaNode.argsPrefix, ...npxArgs],
          source: 'npx',
          cliPresent: true,
        }
      }
    }
    return {
      command: npx ?? (platform === 'win32' ? 'npx.cmd' : 'npx'),
      args: npxArgs,
      source: 'npx',
      cliPresent: npx !== undefined,
    }
  }
  const fallback = spec.executables[0] ?? spec.id
  return {
    command: platform === 'win32' && !fallback.includes('.') ? `${fallback}.exe` : fallback,
    args: [...spec.acpArgs],
    source: 'missing',
    cliPresent: false,
  }
}

/** Create an isolated account home plus platform subdirs used by its CLI. */
export function ensureExternalAccountHome(spec: any, home: string, platform = process.platform): void {
  mkdirSync(home, { recursive: true })
  if (spec.isolation?.markerPrefix) mkdirSync(join(home, spec.isolation.markerPrefix), { recursive: true })
  if (spec.isolation?.mode === 'home-full') {
    mkdirSync(join(home, '.config'), { recursive: true })
    mkdirSync(join(home, '.local', 'share'), { recursive: true })
    mkdirSync(join(home, '.cache'), { recursive: true })
    if (platform === 'win32') {
      mkdirSync(join(home, 'AppData', 'Roaming'), { recursive: true })
      mkdirSync(join(home, 'AppData', 'Local'), { recursive: true })
    }
  }
  if (spec.id === 'codebuddy' && platform === 'win32') {
    mkdirSync(join(home, 'AppData', 'Local'), { recursive: true })
    mkdirSync(join(home, 'AppData', 'Roaming'), { recursive: true })
  }
  if (spec.id === 'github-copilot') {
    // Copilot stores tokens in the OS credential store by default, which is
    // shared across COPILOT_HOME directories on Windows and unavailable in
    // headless sessions. Plaintext per-home storage keeps every isolated
    // account inside its own directory. Never overwrite an existing config.
    const configPath = join(home, 'config.json')
    if (!existsSync(configPath)) {
      atomicWriteFileSync(configPath, `${JSON.stringify({ storeTokenPlaintext: true }, null, 2)}\n`, platform === 'win32' ? {} : { mode: 0o600 })
    }
  }
}

/**
 * Build the interactive login command. Managed/custom launches are often
 * Node-based entry scripts, so quote the absolute executable and every arg
 * and prepend the account isolation env; a PATH binary keeps the short hint.
 */
export function buildInteractiveLoginCommand(spec: any, launch: any, account: any, platform = process.platform): string {
  if (!launch || (launch.source !== 'managed' && launch.source !== 'custom')) {
    return accountLoginHint(spec, account, platform)
  }
  const quote = (value: any) => `"${String(value ?? '').replace(/"/g, platform === 'win32' ? '""' : '\\"')}"`
  const envEntries = Object.entries(accountIsolationEnv(spec, account, platform))
  const envPrefix = platform === 'win32'
    ? envEntries.map(([key, value]) => `set "${key}=${value}"`).join(' && ')
    : envEntries.map(([key, value]) => `${key}=${quote(value)}`).join(' ')
  const args = Array.isArray(launch.args) ? launch.args : []
  const commandLine = [launch.command, ...args].map(quote).join(' ')
  if (platform === 'win32') return envPrefix.length > 0 ? `${envPrefix} && ${commandLine}` : commandLine
  return envPrefix.length > 0 ? `${envPrefix} ${commandLine}` : commandLine
}

function defaultAccountDirectory(spec: any, env: any = process.env, platform = process.platform): string | undefined {
  const iso = spec.isolation
  if (!iso) return undefined
  if (spec.id === 'amp') {
    // amp-acp 0.13.0 resolves credentials through getConfigDir():
    // %APPDATA%\amp-acp on Windows, $XDG_CONFIG_HOME/amp-acp on POSIX.
    if (platform === 'win32') {
      const appData = env.APPDATA || join(env.USERPROFILE || env.HOME || homedir(), 'AppData', 'Roaming')
      return join(appData, 'amp-acp')
    }
    const configHome = env.XDG_CONFIG_HOME || join(env.HOME || homedir(), '.config')
    return join(configHome, 'amp-acp')
  }
  if ((iso.mode === 'env' || iso.mode === 'env-home') && iso.envVar && typeof env[iso.envVar] === 'string' && env[iso.envVar].trim()) {
    return env[iso.envVar].trim()
  }
  if (iso.mode === 'xdg-data' && platform === 'win32' && iso.winEnvVar && env[iso.winEnvVar]) {
    return join(env[iso.winEnvVar], iso.markerPrefix || '')
  }
  if (iso.mode === 'xdg-data' && env.XDG_DATA_HOME) {
    return join(env.XDG_DATA_HOME, iso.markerPrefix || '')
  }
  return iso.defaultSubdir ? join(homedir(), iso.defaultSubdir) : undefined
}

function accountMarkerBase(spec: any, account: any, env: any = process.env, platform = process.platform): string | undefined {
  if (!account || isSyncedExternalAccount(account)) {
    return defaultAccountDirectory(spec, env, platform)
  }
  const iso = spec.isolation
  if (iso?.markerPrefix) return join(account.home, iso.markerPrefix)
  return account.home
}

function codebuddyAuthDir(account: any, env: any = process.env, platform = process.platform): string | undefined {
  const baseHome = !account || isSyncedExternalAccount(account)
    ? (env.USERPROFILE || env.HOME || homedir())
    : account.home
  if (!baseHome) return undefined
  if (platform === 'win32') return join(baseHome, 'AppData', 'Local', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
  if (platform === 'darwin') return join(baseHome, 'Library', 'Application Support', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
  return join(baseHome, '.local', 'share', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
}

export function publicText(value: any): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

export function publicObject(value: any): any {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined
}

function pickPublicField(records: any[], keys: string[]): string {
  for (const record of records) {
    if (!record) continue
    for (const key of keys) {
      const value = publicText(record[key])
      if (value.length > 0) return value
    }
  }
  return ''
}

export function buildPublicIdentity(records: any[], { includeNick = false }: { includeNick?: boolean } = {}): any {
  const uid = pickPublicField(records, ['userId', 'user_id', 'uid', 'sub'])
  const email = pickPublicField(records, ['email'])
  const userName = pickPublicField(records, ['login', 'username', 'userName'])
  const nick = includeNick ? pickPublicField(records, ['userNickname', 'nickname']) : ''
  const enterpriseName = includeNick ? pickPublicField(records, ['enterpriseName']) : ''
  const identityKey = uid
    ? `uid:${uid}`
    : email
      ? `email:${email.toLowerCase()}`
      : userName
        ? `user:${userName.toLowerCase()}`
        : nick
          ? `nick:${nick.toLowerCase()}`
          : ''
  const publicLabel = nick || userName || email || enterpriseName || ''
  return {
    ...(publicLabel ? { publicLabel: publicLabel.slice(0, 80) } : {}),
    ...(email ? { email } : {}),
    ...(identityKey ? { identityKey } : {}),
  }
}

function extractCodeBuddyPublicIdentity(parsed: any): any {
  const root = publicObject(parsed)
  if (!root) return {}
  const records = [
    root,
    publicObject(root.userInfo),
    publicObject(root.user),
    publicObject(root.account),
  ].filter(Boolean)
  return buildPublicIdentity(records, { includeNick: true })
}

function extractGenericPublicIdentity(parsed: any): any {
  const root = publicObject(parsed)
  if (!root) return {}
  const records = [root, publicObject(root.user), publicObject(root.account)].filter(Boolean)
  return buildPublicIdentity(records, { includeNick: false })
}

/**
 * Inspect local marker files for auth presence and public display identity only.
 * Never reads or returns secrets, access tokens, refresh tokens, or API keys.
 */
export function inspectExternalAccountAuth(spec: any, account: any, env: any = process.env, platform = process.platform): any {
  if (spec?.custom === true) {
    if (isSyncedExternalAccount(account)) return { authPresent: true }
    const home = typeof account?.home === 'string' ? account.home.trim() : ''
    if (!home) return { authPresent: false }
    try {
      return { authPresent: statSync(home).isDirectory() }
    } catch {
      return { authPresent: false }
    }
  }
  const baseDir = accountMarkerBase(spec, account, env, platform)
  if (!baseDir) return { authPresent: false }
  const markers = Array.isArray(spec.authMarkers) ? spec.authMarkers : []
  let authPresent = false
  for (const rel of markers) {
    // Copilot's config.json also holds non-auth settings (for example the
    // seeded `storeTokenPlaintext` flag); it only proves a login when it
    // carries a logged-in user or token entry, checked below.
    if (spec.identityKind === 'copilot' && String(rel).replace(/\\/g, '/').toLowerCase() === 'config.json') continue
    const candidate = join(baseDir, rel)
    try {
      if (statSync(candidate).size > 0) {
        authPresent = true
        break
      }
    } catch {}
  }
  let publicIdentity: any = {}
  if (spec.id === 'codebuddy') {
    const authDir = codebuddyAuthDir(account, env, platform)
    if (authDir) {
      try {
        const files = readdirSync(authDir)
        for (const name of files) {
          // CodeBuddy auth files are named `<authentication-id>.info`, and the
          // installed provider id contains dots, e.g.
          // `Tencent-Cloud.coding-copilot.info`. Only reject dotfiles and
          // unrelated extensions; dots inside the stem are valid.
          if (!/^[^.][^/\\]*\.info$/i.test(name)) continue
          // Ignore timestamped backup copies such as `abc123.2026-12-28.info`;
          // the live file's dotted stem is a product identity
          // (`Tencent-Cloud.coding-copilot.info`).
          if (/\.\d{4}-\d{2}-\d{2}(?:[._-]\d+)*\.info$/i.test(name)) continue
          if (files.some((entry) => entry === `${name}.logout` || entry === `${name.slice(0, -5)}.logout`)) continue
          try {
            if (statSync(join(authDir, name)).size <= 0) continue
            authPresent = true
            if (!publicIdentity.identityKey) {
              try {
                const parsed = JSON.parse(readFileSync(join(authDir, name), 'utf8'))
                const candidate = extractCodeBuddyPublicIdentity(parsed)
                if (candidate.identityKey || candidate.publicLabel || candidate.email) publicIdentity = candidate
              } catch {}
            }
          } catch {}
        }
      } catch {}
    }
  }
  if (spec.identityKind === 'copilot') {
    try {
      const parsed = JSON.parse(readFileSync(join(baseDir, 'config.json'), 'utf8'))
      const login = typeof parsed?.last_logged_in_user?.login === 'string'
        ? parsed.last_logged_in_user.login.trim()
        : typeof parsed?.logged_in_users?.[0]?.login === 'string'
          ? parsed.logged_in_users[0].login.trim()
          : ''
      if (login) {
        publicIdentity = { publicLabel: login, identityKey: `copilot:${login.toLowerCase()}` }
        authPresent = true
      }
      const nonEmptyToken = (value: any): boolean => {
        if (typeof value === 'string') return value.trim().length > 0
        if (Array.isArray(value)) return value.length > 0
        if (value !== null && typeof value === 'object') return Object.keys(value).length > 0
        return false
      }
      if (['copilot_tokens', 'tokens', 'oauth_token', 'token'].some((key) => nonEmptyToken(parsed?.[key]))) {
        authPresent = true
      }
    } catch {}
  } else if (spec.id !== 'codebuddy') {
    const candidates: any[] = []
    for (const rel of markers) {
      if (!/\.json$/i.test(rel) || /(^|[\\/])(?:secrets?|credentials)\.json$/i.test(rel)) continue
      try {
        const candidatePath = join(baseDir, rel)
        if (statSync(candidatePath).size <= 0) continue
        const parsed = JSON.parse(readFileSync(candidatePath, 'utf8'))
        const candidate = extractGenericPublicIdentity(parsed)
        if (candidate.identityKey || candidate.publicLabel || candidate.email) candidates.push(candidate)
      } catch {}
    }
    if (candidates.length > 0) {
      const rank = (candidate: any) => {
        const key = candidate.identityKey || ''
        if (key.startsWith('uid:')) return 4
        if (key.startsWith('email:')) return 3
        if (key.startsWith('user:')) return 2
        if (key.startsWith('nick:')) return 1
        return 0
      }
      publicIdentity = candidates.reduce((best, candidate) => rank(candidate) > rank(best) ? candidate : best, candidates[0])
    }
  }
  return {
    authPresent,
    ...(publicIdentity.email ? { email: publicIdentity.email } : {}),
    ...(publicIdentity.publicLabel ? { publicLabel: publicIdentity.publicLabel } : {}),
    ...(publicIdentity.identityKey ? { identityKey: publicIdentity.identityKey } : {}),
  }
}

/** Pure mutation helper for provider and account operations. */
export function mutateExternalAgentStore(store: any, input: any, env: any = process.env, platform = process.platform): any {
  const next = structuredClone(store)
  const action = input?.action
  if (!next.providers || typeof next.providers !== 'object' || Array.isArray(next.providers)) next.providers = {}
  if (action === 'add-custom-provider') {
    const rawCommand = typeof input?.command === 'string' ? input.command.trim() : ''
    if (input?.name !== undefined && input?.name !== null && typeof input.name !== 'string') {
      throw new Error('自定义 Agent 名称必须为 1–80 个字符')
    }
    if (typeof input?.name === 'string' && input.name.trim().length > 0) assertNoClaudeAgentContent('name', input.name)
    if (input?.command !== undefined && input?.command !== null) assertNoClaudeAgentContent('command', input.command)
    if (input?.acpArgs !== undefined && input?.acpArgs !== null) assertNoClaudeAgentContent('acpArgs', input.acpArgs)
    if (!rawCommand) throw new Error('自定义 Agent 命令不能为空')
    if (rawCommand.length > 500) throw new Error('自定义 Agent 命令长度不能超过 500 个字符')
    const rawId = input?.id !== undefined && input?.id !== null ? input.id : input?.provider
    if (rawId !== undefined && rawId !== null && typeof rawId !== 'string') {
      throw new Error(`自定义 Agent ID 必须匹配 ${CUSTOM_AGENT_ID_PATTERN}`)
    }
    const explicitId = typeof rawId === 'string' ? rawId.trim() : ''
    if (explicitId) assertNoClaudeAgentContent('id', explicitId)
    const effectiveName = typeof input?.name === 'string' && input.name.trim().length > 0
      ? input.name.trim()
      : deriveCustomAgentName(rawCommand)
    let id: string
    if (explicitId) {
      if (!CUSTOM_AGENT_ID_PATTERN.test(explicitId)) {
        throw new Error(`自定义 Agent ID 必须匹配 ${CUSTOM_AGENT_ID_PATTERN}`)
      }
      if (isReservedCustomAgentId(explicitId)) throw new Error(`自定义 Agent ID "${explicitId}" 与保留或内置提供商冲突`)
      if (Object.prototype.hasOwnProperty.call(next.providers, explicitId)) throw new Error(`自定义 Agent "${explicitId}" 已存在`)
      id = explicitId
    } else {
      id = deriveCustomAgentId(effectiveName, rawCommand, next)
    }
    const fields = validateCustomAgentFields({ ...(input ?? {}), name: effectiveName })
    next.providers[id] = {
      custom: true,
      enabled: true,
      name: fields.name,
      summary: fields.summary,
      command: fields.command,
      acpArgs: fields.acpArgs,
      staticEnv: fields.staticEnv,
      loginCommandText: fields.loginCommandText,
      isolation: fields.isolation,
      active: 'host',
      accounts: [{
        id: 'host',
        label: '默认环境',
        source: 'synced',
        system: false,
        home: '',
        usageRef: usageRefForExternalAccount(id, 'system'),
      }],
      dismissedHost: false,
      loadBalance: false,
    }
    return next
  }
  if (action === 'update-custom-provider') {
    const rawId = input?.provider !== undefined && input?.provider !== null ? input.provider : input?.id
    const id = typeof rawId === 'string' ? rawId.trim() : ''
    if (!id) throw new Error('缺少自定义 Agent 提供商 ID')
    assertNoClaudeAgentContent('id', id)
    if (!CUSTOM_AGENT_ID_PATTERN.test(id) || isReservedCustomAgentId(id)) {
      throw new Error(`自定义 Agent ID "${id}" 无效或与保留提供商冲突`)
    }
    const existing = next.providers[id]
    if (!existing || typeof existing !== 'object' || existing.custom !== true) {
      throw new Error(`自定义 Agent 提供商不存在：${id}`)
    }
    const currentSpec = customSpecFromEntry(id, existing)
    const storedIsolationMode = ['home-full', 'home', 'env', 'none'].includes(existing.isolation?.mode)
      ? existing.isolation.mode
      : (currentSpec.isolation?.mode ?? 'home-full')
    const current = {
      name: existing.name ?? currentSpec.name,
      summary: existing.summary ?? currentSpec.summary ?? '',
      command: existing.command ?? currentSpec.command ?? '',
      acpArgs: existing.acpArgs ?? [...(currentSpec.acpArgs ?? [])],
      staticEnv: existing.staticEnv ?? { ...(currentSpec.staticEnv ?? {}) },
      loginCommandText: existing.loginCommandText ?? currentSpec.loginCommandText ?? '',
      isolationMode: storedIsolationMode,
      isolationEnv: existing.isolation?.envVar ?? currentSpec.isolation?.envVar ?? '',
    }
    const effectiveCommand = input?.command === undefined ? current.command : input.command
    if (typeof effectiveCommand !== 'string' || effectiveCommand.trim().length === 0) {
      throw new Error('自定义 Agent 命令不能为空')
    }
    let effectiveName: string
    if (input?.name === undefined) {
      effectiveName = current.name
    } else {
      if (input.name !== null && typeof input.name !== 'string') {
        throw new Error('自定义 Agent 名称必须为 1–80 个字符')
      }
      const suppliedName = typeof input.name === 'string' ? input.name.trim() : ''
      effectiveName = suppliedName.length > 0 ? suppliedName : deriveCustomAgentName(effectiveCommand)
    }
    const isolationModeInput = input?.isolationMode
    const isolationModeExplicit = isolationModeInput !== undefined
      && isolationModeInput !== null
      && String(isolationModeInput).trim() !== ''
    const effectiveIsolationMode = isolationModeExplicit
      ? isolationModeInput
      : (storedIsolationMode === 'none' ? 'home-full' : storedIsolationMode)
    const fields = validateCustomAgentFields({
      name: effectiveName,
      summary: input?.summary === undefined ? current.summary : input.summary,
      command: effectiveCommand,
      acpArgs: input?.acpArgs === undefined ? current.acpArgs : input.acpArgs,
      staticEnv: input?.staticEnv === undefined ? current.staticEnv : input.staticEnv,
      loginCommandText: input?.loginCommandText === undefined ? current.loginCommandText : input.loginCommandText,
      isolationMode: effectiveIsolationMode,
      isolationEnv: input?.isolationEnv === undefined ? current.isolationEnv : input.isolationEnv,
    })
    next.providers[id] = {
      ...existing,
      custom: true,
      enabled: existing.enabled !== false,
      name: fields.name,
      summary: fields.summary,
      command: fields.command,
      acpArgs: fields.acpArgs,
      staticEnv: fields.staticEnv,
      loginCommandText: fields.loginCommandText,
      isolation: fields.isolation,
      active: typeof existing.active === 'string' ? existing.active : 'host',
      accounts: Array.isArray(existing.accounts) ? existing.accounts : [],
      dismissedHost: existing.dismissedHost === true,
      loadBalance: existing.loadBalance === true,
    }
    return next
  }
  const spec = assertAllowedExternalAgent(input?.provider, next)
  const ensureProvider = () => {
    if (!next.providers[spec.id]) {
      next.providers[spec.id] = {
        enabled: true,
        command: '',
        active: '',
        accounts: [],
        dismissedHost: false,
        loadBalance: false,
      }
    }
    return next.providers[spec.id]
  }

  if (action === 'load-balance' || action === 'set-load-balance') {
    const entry = ensureProvider()
    entry.loadBalance = input?.enabled === true
    return next
  }

  if (action === 'enable') {
    const entry = ensureProvider()
    entry.enabled = true
    if (typeof input.command === 'string') {
      entry.command = spec.custom === true
        ? validateCustomAgentFields({
            name: spec.name || spec.id,
            command: input.command,
            acpArgs: [...(spec.acpArgs ?? [])],
            staticEnv: { ...(spec.staticEnv ?? {}) },
            isolationMode: spec.isolation?.mode ?? 'home-full',
            isolationEnv: spec.isolation?.envVar ?? '',
            summary: spec.summary ?? '',
            loginCommandText: spec.loginCommandText ?? '',
          }).command
        : input.command.trim()
    }
    if (spec.custom !== true) syncHostExternalAccount(spec, entry, { env, platform })
    return next
  }

  if (action === 'sync-host') {
    const entry = ensureProvider()
    const sync = syncHostExternalAccount(spec, entry, { env, platform, force: true })
    if (sync.hostAuthPresent !== true) {
      throw new Error('未检测到本机官方 CLI 登录态，请先在本机完成登录后重试')
    }
    return next
  }

  if (action === 'disable' || action === 'remove-provider') {
    const entry = next.providers[spec.id]
    if (entry) {
      for (const account of entry.accounts ?? []) {
        if (!isSyncedExternalAccount(account) && account.home && account.home.startsWith(authRoot(env))) {
          try { rmSync(account.home, { recursive: true, force: true }) } catch {}
        }
      }
      try { rmSync(join(authRoot(env), spec.id), { recursive: true, force: true }) } catch {}
      delete next.providers[spec.id]
    }
    return next
  }

  if (action === 'set-command') {
    const entry = ensureProvider()
    if (spec.custom === true) {
      entry.command = validateCustomAgentFields({
        name: spec.name || spec.id,
        command: input?.command,
        acpArgs: [...(spec.acpArgs ?? [])],
        staticEnv: { ...(spec.staticEnv ?? {}) },
        isolationMode: spec.isolation?.mode ?? 'home-full',
        isolationEnv: spec.isolation?.envVar ?? '',
        summary: spec.summary ?? '',
        loginCommandText: spec.loginCommandText ?? '',
      }).command
    } else {
      entry.command = typeof input.command === 'string' ? input.command.trim() : ''
    }
    return next
  }

  const entry = ensureProvider()
  if (action === 'add-account') {
    const rawLabel = String(input.label ?? '').trim()
    const label = rawLabel || `${spec.name} 账号 ${entry.accounts.length + 1}`
    let id = String(input.id ?? '').trim().toLowerCase()
    if (!id) {
      id = nextAccountIdFor(entry, rawLabel, { providerId: spec.id, env })
    }
    if (!ACCOUNT_ID_PATTERN.test(id) || id === 'system') {
      throw new Error('账号 id 必须使用小写字母、数字或连字符，且不能为 system')
    }
    if (entry.accounts.some((account: any) => account.id === id)) {
      throw new Error(`账号 ${id} 已存在`)
    }
    const rawHome = typeof input.home === 'string' ? input.home.trim() : ''
    const home = rawHome.length > 0 ? rawHome : join(authRoot(env), spec.id, id)
    if (!isAbsolute(home)) throw new Error('隔离目录必须是绝对路径')
    ensureExternalAccountHome(spec, home, platform)
    entry.accounts.push({
      id,
      label: label.slice(0, 80),
      source: 'isolated',
      system: false,
      home,
      usageRef: usageRefForExternalAccount(spec.id, id),
    })
    if (input.activate === true || !entry.active || !entry.accounts.some((account: any) => account.id === entry.active)) {
      entry.active = id
    }
    return next
  }

  const accountId = String(input.accountId ?? input.id ?? '')
  const target = entry.accounts.find((account: any) => account.id === accountId)
  if (!target) throw new Error(`账号 ${accountId} 不存在`)

  if (action === 'activate') {
    entry.active = target.id
    return next
  }

  if (action === 'rename') {
    const label = String(input.label ?? '').trim()
    if (!label) throw new Error('账号名称不能为空')
    target.label = label.slice(0, 80)
    return next
  }

  if (action === 'remove-account') {
    if (isSyncedExternalAccount(target)) {
      // Removing a host-synced account only hides it from DSH; host CLI credentials stay intact.
      entry.dismissedHost = true
    } else if (target.home && target.home.startsWith(authRoot(env))) {
      try { rmSync(target.home, { recursive: true, force: true }) } catch {}
    }
    entry.accounts = entry.accounts.filter((account: any) => account.id !== target.id)
    if (entry.active === target.id) entry.active = entry.accounts[0]?.id ?? ''
    return next
  }

  throw new Error(`未知外部 Agent 操作：${String(action ?? '')}`)
}

export const duplicateMessage = (display: any) => `账号「${display}」已添加过，无需重复添加。如需添加其他账号，请在浏览器切换账号后重试。`

export function nextAccountIdFor(
  entry: any,
  rawLabel: any,
  options: { providerId?: string, env?: any } = {},
): string {
  const accounts = Array.isArray(entry?.accounts) ? entry.accounts : []
  const providerDir = typeof options.providerId === 'string' && options.providerId.length > 0
    ? join(authRoot(options.env ?? process.env), options.providerId)
    : ''
  const isTaken = (candidate: string): boolean =>
    accounts.some((account: any) => account.id === candidate)
    || (providerDir.length > 0 && existsSync(join(providerDir, candidate)))
  const slug = rawLabel
    ? String(rawLabel).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 18)
    : ''
  let id = slug && slug !== 'system' && slug !== 'host' && !isTaken(slug) ? slug : ''
  for (let n = accounts.length + 1; !id || isTaken(id); n += 1) {
    id = `acct-${n}`
  }
  return id
}

export function findDuplicateExternalAccount(spec: any, entry: any, env: any, platform: any, newIdentityKey: any, excludeId = ''): any {
  if (typeof newIdentityKey !== 'string' || newIdentityKey.length === 0) return undefined
  const accounts = Array.isArray(entry?.accounts) ? entry.accounts : []
  for (const account of accounts) {
    if (!account || typeof account !== 'object') continue
    if (excludeId && account.id === excludeId) continue
    const stored = typeof account.identityKey === 'string' ? account.identityKey.trim() : ''
    const key = stored || (inspectExternalAccountAuth(spec, account, env, platform).identityKey || '')
    if (key.length > 0 && key === newIdentityKey) return account
  }
  return undefined
}

/** Build public status payload for settings UI and catalog cards (zero secrets). */
export function snapshotExternalAgents(
  store: any = loadExternalAgentStore(),
  env: any = process.env,
  platform = process.platform,
): any[] {
  return listAllExternalAgentSpecs(store).map((spec) => {
    const entry = store.providers?.[spec.id]
    const enabled = entry?.enabled === true
    const launch = resolveExternalAgentLaunch(spec, entry?.command ?? '', env, platform)
    const loginCliList = spec.loginCli ?? spec.executables
    const loginBinary = findExecutableOnHost(loginCliList, env, platform)
    const sharesCli = loginCliList.some((name: any) => spec.executables.includes(name))
    const loginCliPresent = loginBinary !== undefined || (sharesCli && (launch.source === 'managed' || launch.source === 'binary' || (launch.source === 'custom' && launch.cliPresent)))
    const acpAuthMethods = Array.isArray(spec.acpAuthMethods) ? spec.acpAuthMethods.map((item: any) => ({ id: item.id, label: item.label })) : []
    const flow = spec.loginFlow ?? { strategy: 'cli-browser', autoOpensBrowser: true, methods: [] }
    const loginMethods = Array.isArray(flow.methods)
      ? flow.methods.map((item: any) => ({
        id: item.id,
        label: item.label,
        strategy: item.strategy ?? flow.strategy,
        autoOpensBrowser: item.autoOpensBrowser ?? flow.autoOpensBrowser === true,
      }))
      : []
    const rawAccounts = Array.isArray(entry?.accounts) ? entry.accounts : []
    const custom = spec.custom === true
    const isolationMode = custom ? (spec.isolation?.mode ?? 'home-full') : ''
    const isolationEnvVar = custom && isolationMode === 'env' ? (spec.isolation?.envVar ?? '') : ''
    const hostAuth = inspectExternalAccountAuth(spec, { id: 'host', source: 'synced', system: false, home: '' }, env, platform)
    const hasSynced = rawAccounts.some((account: any) => isSyncedExternalAccount(account))
    const accounts = rawAccounts.map((account: any) => {
      const isSynced = isSyncedExternalAccount(account)
      const isActive = (entry?.active || rawAccounts[0]?.id || '') === account.id
      const auth = inspectExternalAccountAuth(spec, account, env, platform)
      const usageCheck = accountLeases.checkAccountInUse({ providerId: spec.id, accountId: account.id, env })
      const label = isSynced && auth.publicLabel && isAutoSyncedLabel(account.label, account.id)
        ? auth.publicLabel
        : (auth.publicLabel && account.label === account.id ? auth.publicLabel : account.label)
      return {
        id: account.id,
        label,
        rawLabel: account.label,
        source: isSynced ? 'synced' : 'isolated',
        system: false,
        home: account.home || '',
        active: isActive,
        authPresent: auth.authPresent === true,
        route: isActive ? `acp-${spec.id}` : '',
        loginHint: accountLoginHint(spec, account, platform),
        usageRef: account.usageRef || usageRefForExternalAccount(spec.id, isSynced ? 'system' : account.id),
        inUse: usageCheck.inUse,
        inUseCount: usageCheck.count,
      }
    })
    return {
      id: spec.id,
      name: spec.name,
      catalogId: spec.catalogId,
      runtime: spec.runtime ?? '',
      summary: spec.summary,
      enabled,
      loadBalance: entry?.loadBalance === true,
      command: entry?.command ?? '',
      resolvedCommand: launch.command,
      launchSource: launch.source,
      cliPresent: launch.cliPresent,
      loginCliPresent,
      loginSharesCli: sharesCli,
      loginViaNpx: !loginCliPresent && sharesCli && launch.source === 'npx',
      supportsDeviceLogin: Array.isArray(spec.loginArgs) && spec.loginArgs.some((arg: any) => arg.includes('device')),
      supportsAcpAuth: acpAuthMethods.length > 0,
      acpAuthMethods,
      loginStrategy: flow.strategy,
      loginAutoOpensBrowser: flow.autoOpensBrowser === true,
      loginMethods,
      supportsIsolatedAccounts: spec.isolation?.supportsIsolatedAccounts === true,
      isolationEnv: custom
        ? (isolationMode === 'env' ? isolationEnvVar : (isolationMode === 'home' || isolationMode === 'home-full') ? 'HOME' : '')
        : (spec.isolation?.envVar ?? (spec.isolation?.mode === 'home' ? 'HOME' : '')),
      loginCommandText: spec.loginCommandText,
      hostSyncAvailable: hostAuth.authPresent === true && !hasSynced && entry?.dismissedHost === true,
      accounts,
      ...(custom
        ? {
            custom: true,
            acpArgs: [...(spec.acpArgs ?? [])],
            staticEnv: { ...(spec.staticEnv ?? {}) },
            isolationMode,
            isolationEnvVar,
          }
        : {}),
    }
  })
}

/** Enabled external Agent Providers formatted for Provider Hub's usage surface. */
export function listExternalAgentUsageProviders(
  store: any = loadExternalAgentStore(),
  env: any = process.env,
  platform = process.platform,
): any[] {
  const rows: any[] = []
  for (const spec of listAllExternalAgentSpecs(store)) {
    const entry = store.providers?.[spec.id]
    if (!entry || entry.enabled !== true) continue
    const accounts = (entry.accounts ?? []).map((account: any) => {
      const isSynced = isSyncedExternalAccount(account)
      const auth = inspectExternalAccountAuth(spec, account, env, platform)
      return {
        id: account.id,
        ref: account.usageRef || usageRefForExternalAccount(spec.id, isSynced ? 'system' : account.id),
        label: isSynced && auth.publicLabel && isAutoSyncedLabel(account.label, account.id) ? auth.publicLabel : account.label,
        active: account.id === entry.active,
      }
    })
    const active = accounts.find((account: any) => account.active) ?? accounts[0]
    if (!active) continue
    rows.push({
      id: spec.id,
      name: spec.name,
      catalog: false,
      balanceKind: spec.id,
      activeRef: active.ref,
      accounts,
      usageOnly: true,
    })
  }
  return rows
}

// Re-exported for callers that only need cleanup in store-focused tests.
export { removeDirIfEmpty }
