/**
 * Unified disk store (`$DSH_HOME/provider-agents.json`) for all 12 official
 * Agent Providers (Grok Build, Antigravity, and the 10 external official CLIs)
 * plus custom ACP Agents.
 *
 * On first load when `provider-agents.json` does not exist yet, any existing
 * legacy files (`provider-external-agents.json`, `provider-agent-accounts.json`,
 * `provider-google-accounts.json`) are automatically merged into one unified
 * store while preserving every account id, directory, active selection,
 * loadBalance toggle and usage ledger ref (`GROK_BUILD_OAUTH`,
 * `GOOGLE_AI_PLAN_*`, `<PROVIDER>_AGENT_*`).
 *
 * This module deliberately imports only Node built-ins plus `core/fs-atomic`
 * and `core/paths` so lightweight consumers (ACP proxies, account-balancer)
 * can read `provider-agents.json` without pulling in the full plugin graph.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteJsonSync } from '../core/fs-atomic.js'
import { resolveHostDshHome } from '../core/paths.js'

export const UNIFIED_AGENT_STORE_FILE = 'provider-agents.json'
export const LEGACY_EXTERNAL_STORE_FILE = 'provider-external-agents.json'
export const LEGACY_GROK_STORE_FILE = 'provider-agent-accounts.json'
export const LEGACY_GOOGLE_STORE_FILE = 'provider-google-accounts.json'

export const GROK_PROVIDER_ID = 'grok-build'
export const GOOGLE_PROVIDER_ID = 'google-ai-plan'
export const GOOGLE_SYSTEM_USAGE_REF_CONST = 'GOOGLE_AI_PLAN_SYSTEM'

export interface UnifiedAgentStore {
  version: 1
  providers: Record<string, any>
  managedRouteKeys: string[]
}

export function defaultUnifiedAgentStore(): UnifiedAgentStore {
  return { version: 1, providers: {}, managedRouteKeys: [] }
}

export function unifiedAgentStorePath(env: any = process.env): string {
  return join(resolveHostDshHome(env), UNIFIED_AGENT_STORE_FILE)
}

function readJsonFile(filePath: string): any {
  try {
    if (!existsSync(filePath)) return undefined
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function normalizeGrokLegacy(raw: any): any | undefined {
  if (!raw || raw.version !== 1 || !Array.isArray(raw.accounts)) return undefined
  const accounts: any[] = []
  let activeId = ''
  raw.accounts.forEach((account: any, index: number) => {
    if (!account || typeof account !== 'object' || typeof account.id !== 'string' || account.id.trim().length === 0) return
    const id = account.id.trim()
    const home = typeof account.home === 'string' ? account.home.trim() : ''
    const usageId = id.replace(/[^a-z0-9]+/gi, '_').toUpperCase()
    const usageRef = typeof account.usageRef === 'string' && account.usageRef.length > 0
      ? account.usageRef
      : (index === 0 ? 'GROK_BUILD_OAUTH' : `GROK_BUILD_OAUTH_${usageId}`)
    if (account.active === true && !activeId) activeId = id
    accounts.push({
      id,
      label: typeof account.label === 'string' && account.label.trim().length > 0 ? account.label.trim() : id,
      source: 'isolated',
      system: false,
      home,
      usageRef,
      ...(account.autoLabel !== undefined ? { autoLabel: account.autoLabel === true } : {}),
      ...(typeof account.identityKey === 'string' && account.identityKey.trim().length > 0 ? { identityKey: account.identityKey.trim() } : {}),
    })
  })
  const enabled = raw.enabled === true || accounts.length > 0
  if (!enabled && accounts.length === 0) return undefined
  if (!activeId && accounts.length > 0) activeId = accounts[0].id
  return {
    enabled,
    command: typeof raw.command === 'string' ? raw.command.trim() : '',
    active: activeId,
    accounts,
    dismissedHost: false,
    loadBalance: raw.loadBalance === true,
  }
}

function googleUsageRefFor(id: string): string {
  return id === 'system' || id === 'google-host'
    ? GOOGLE_SYSTEM_USAGE_REF_CONST
    : `GOOGLE_AI_PLAN_${String(id).replace(/[^a-z0-9]+/gi, '_').toUpperCase()}`
}

function normalizeGoogleLegacy(raw: any): any | undefined {
  if (!raw || raw.version !== 1 || !Array.isArray(raw.accounts)) return undefined
  const accounts: any[] = []
  for (const account of raw.accounts) {
    if (!account || typeof account !== 'object' || typeof account.id !== 'string' || account.id.trim().length === 0) continue
    const id = account.id.trim()
    const dir = typeof account.dir === 'string'
      ? account.dir.trim()
      : (typeof account.home === 'string' ? account.home.trim() : '')
    const source = account.source === 'synced' || account.source === 'isolated'
      ? account.source
      : (dir.length > 0 ? 'isolated' : 'synced')
    accounts.push({
      id,
      dir,
      home: dir,
      source,
      system: false,
      email: typeof account.email === 'string' ? account.email : '',
      alias: typeof account.alias === 'string' ? account.alias : '',
      label: typeof account.label === 'string' ? account.label : '',
      usageRef: typeof account.usageRef === 'string' && account.usageRef.length > 0
        ? account.usageRef
        : (source === 'synced' ? GOOGLE_SYSTEM_USAGE_REF_CONST : googleUsageRefFor(id)),
    })
  }
  const dismissedHostEmails = Array.isArray(raw.dismissedHostEmails)
    ? [...new Set(raw.dismissedHostEmails.filter((email: any) => typeof email === 'string' && email.trim()).map((email: any) => email.trim().toLowerCase()))]
    : []
  const enabled = raw.enabled === true || accounts.length > 0
  if (!enabled && accounts.length === 0 && dismissedHostEmails.length === 0) return undefined
  const rawActive = typeof raw.active === 'string' ? raw.active : ''
  const active = accounts.some((a) => a.id === rawActive) ? rawActive : (accounts[0]?.id ?? '')
  return {
    enabled,
    command: typeof raw.command === 'string' ? raw.command.trim() : '',
    active,
    accounts,
    dismissedHost: false,
    dismissedHostEmails,
    loadBalance: raw.loadBalance === true,
  }
}

export interface ReadUnifiedStoreResult {
  store: UnifiedAgentStore
  exists: boolean
  migrated: boolean
}

/**
 * Load `$DSH_HOME/provider-agents.json`. When absent, merges any legacy
 * `provider-external-agents.json`, `provider-agent-accounts.json` and
 * `provider-google-accounts.json` files in memory without mutating disk unless
 * `persistMigration: true` is requested.
 */
export function readUnifiedAgentStore(
  env: any = process.env,
  { persistMigration = false }: { persistMigration?: boolean } = {},
): ReadUnifiedStoreResult {
  const filePath = unifiedAgentStorePath(env)
  if (existsSync(filePath)) {
    const raw = readJsonFile(filePath)
    if (raw && raw.version === 1 && raw.providers !== null && typeof raw.providers === 'object' && !Array.isArray(raw.providers)) {
      return {
        store: {
          version: 1,
          providers: { ...raw.providers },
          managedRouteKeys: Array.isArray(raw.managedRouteKeys) ? [...raw.managedRouteKeys] : [],
        },
        exists: true,
        migrated: false,
      }
    }
    return { store: defaultUnifiedAgentStore(), exists: true, migrated: false }
  }

  const dshHome = resolveHostDshHome(env)
  const merged = defaultUnifiedAgentStore()
  let foundLegacy = false

  const legacyExternal = readJsonFile(join(dshHome, LEGACY_EXTERNAL_STORE_FILE))
  if (legacyExternal && legacyExternal.version === 1 && legacyExternal.providers !== null && typeof legacyExternal.providers === 'object' && !Array.isArray(legacyExternal.providers)) {
    foundLegacy = true
    for (const [id, entry] of Object.entries(legacyExternal.providers)) {
      if (entry !== null && typeof entry === 'object' && !Array.isArray(entry)) {
        merged.providers[id] = structuredClone(entry)
      }
    }
    if (Array.isArray(legacyExternal.managedRouteKeys)) {
      merged.managedRouteKeys = [...legacyExternal.managedRouteKeys]
    }
  }

  const legacyGrok = readJsonFile(join(dshHome, LEGACY_GROK_STORE_FILE))
  if (legacyGrok !== undefined) {
    foundLegacy = true
    const grokEntry = normalizeGrokLegacy(legacyGrok)
    if (grokEntry !== undefined && !Object.prototype.hasOwnProperty.call(merged.providers, GROK_PROVIDER_ID)) {
      merged.providers[GROK_PROVIDER_ID] = grokEntry
    }
  }

  const legacyGoogle = readJsonFile(join(dshHome, LEGACY_GOOGLE_STORE_FILE))
  if (legacyGoogle !== undefined) {
    foundLegacy = true
    const googleEntry = normalizeGoogleLegacy(legacyGoogle)
    if (googleEntry !== undefined && !Object.prototype.hasOwnProperty.call(merged.providers, GOOGLE_PROVIDER_ID)) {
      merged.providers[GOOGLE_PROVIDER_ID] = googleEntry
    }
  }

  if (foundLegacy && persistMigration) {
    atomicWriteJsonSync(filePath, merged, { throwOnError: false })
  }
  return { store: merged, exists: foundLegacy, migrated: foundLegacy }
}

/**
 * Explicitly migrate legacy per-provider JSON files into `$DSH_HOME/provider-agents.json`
 * once at Host startup when the unified file does not exist yet.
 */
export function migrateLegacyAgentStores(env: any = process.env): ReadUnifiedStoreResult {
  return readUnifiedAgentStore(env, { persistMigration: true })
}

/** Atomically save the full unified `$DSH_HOME/provider-agents.json`. */
export function writeUnifiedAgentStore(store: UnifiedAgentStore, env: any = process.env): void {
  atomicWriteJsonSync(unifiedAgentStorePath(env), {
    version: 1,
    providers: store.providers && typeof store.providers === 'object' && !Array.isArray(store.providers) ? store.providers : {},
    managedRouteKeys: Array.isArray(store.managedRouteKeys) ? store.managedRouteKeys : [],
  }, { throwOnError: true })
}

/** Read one provider slice from `provider-agents.json` (with legacy auto-migration). */
export function readUnifiedProviderEntry(
  providerId: string,
  env: any = process.env,
  options?: { persistMigration?: boolean },
): any | undefined {
  const { store } = readUnifiedAgentStore(env, options)
  const entry = store.providers?.[providerId]
  return entry !== null && typeof entry === 'object' && !Array.isArray(entry) ? entry : undefined
}

/**
 * Update or delete a single provider entry in `$DSH_HOME/provider-agents.json`
 * without disturbing any other provider entries or `managedRouteKeys`.
 */
export function writeUnifiedProviderEntry(
  providerId: string,
  entry: any | undefined,
  env: any = process.env,
): UnifiedAgentStore {
  const { store } = readUnifiedAgentStore(env, { persistMigration: false })
  const next: UnifiedAgentStore = {
    version: 1,
    providers: { ...store.providers },
    managedRouteKeys: [...store.managedRouteKeys],
  }
  if (entry === undefined) {
    delete next.providers[providerId]
  } else {
    next.providers[providerId] = entry
  }
  writeUnifiedAgentStore(next, env)
  return next
}
