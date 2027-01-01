/**
 * Lightweight reader for `provider-external-agents.json`.
 *
 * The external ACP proxy only needs the lease account id and the ledger ref of
 * one account. This module intentionally imports nothing but node:fs,
 * node:path and the host path resolver so the proxy startup closure never
 * loads `external-agents.js` or `agent-clients.js` (which pull in the whole
 * account registry, catalog and client manager).
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveHostDshHome } from '../core/paths.js'

const USAGE_REF_ENV = 'DSH_PROVIDER_HUB_USAGE_REF'

interface ExternalAccountLike {
  id?: unknown
  source?: unknown
  system?: unknown
  home?: unknown
  usageRef?: unknown
  label?: unknown
  [key: string]: unknown
}

interface ExternalProviderLike {
  accounts?: unknown
  active?: unknown
}

export interface ExternalLeaseSelection {
  balanced?: boolean
  accountId?: string
}

/** Ledger ref of one external account; identical to external-agents.js usageRefForExternalAccount. */
export function usageRefForExternalAccountLite(providerId: string, accountId?: string): string {
  const prefix = String(providerId).replace(/[^a-z0-9]+/gi, '_').toUpperCase()
  const suffix = String(accountId || 'system').replace(/[^a-z0-9]+/gi, '_').toUpperCase()
  return `${prefix}_AGENT_${suffix}`
}

/**
 * Mirror the account normalization of external-agents.js loadExternalAgentStore
 * (without its auth inspection): drop entries without a non-blank string id,
 * and map the legacy `{ id: 'system', system: true, label: '系统登录' }`
 * placeholder (no source, empty home) to the synced `host` account.
 */
function normalizeExternalAccounts(entry: ExternalProviderLike | undefined): {
  accounts: ExternalAccountLike[]
  active: ExternalAccountLike | undefined
} {
  const accounts: ExternalAccountLike[] = []
  let remappedSystemActive = false
  const rawAccounts = Array.isArray(entry?.accounts) ? entry.accounts : []
  for (const item of rawAccounts) {
    if (item === null || typeof item !== 'object') continue
    const account = item as ExternalAccountLike
    if (typeof account.id !== 'string' || account.id.trim().length === 0) continue
    const home = typeof account.home === 'string' ? account.home.trim() : ''
    const rawLabel = typeof account.label === 'string' ? account.label.trim() : ''
    const isLegacySystemPlaceholder =
      account.source === undefined &&
      (account.system === true || account.id === 'system') &&
      home.length === 0 &&
      (rawLabel === '' || rawLabel === '系统登录' || rawLabel === 'system')
    if (isLegacySystemPlaceholder) {
      accounts.push({ ...account, id: 'host', source: 'synced', system: false, home: '' })
      remappedSystemActive = true
      continue
    }
    accounts.push(account)
  }
  const requestedActive = remappedSystemActive && entry?.active === 'system' ? 'host' : entry?.active
  const active = typeof requestedActive === 'string'
    ? accounts.find((account) => account.id === requestedActive) ?? accounts[0]
    : accounts[0]
  return { accounts, active }
}

/**
 * Account id that owns the lease of one external ACP proxy process.
 *
 * This mirrors the former external-acp-proxy.js helper: a balanced selection
 * names its account directly; otherwise the account whose usage ref matches
 * `DSH_PROVIDER_HUB_USAGE_REF` wins, then the active account, then the first
 * account. Any read or parse failure yields ''.
 */
export function resolveExternalLeaseAccountId(
  providerId: string,
  selection: ExternalLeaseSelection | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (selection?.balanced === true && typeof selection.accountId === 'string' && selection.accountId.length > 0) {
    return selection.accountId
  }
  if (typeof providerId !== 'string' || providerId.length === 0) return ''
  try {
    const dshHome = resolveHostDshHome(env)
    const unifiedPath = join(dshHome, 'provider-agents.json')
    const storePath = existsSync(unifiedPath) ? unifiedPath : join(dshHome, 'provider-external-agents.json')
    const raw = JSON.parse(
      readFileSync(storePath, 'utf8'),
    ) as { version?: unknown; providers?: Record<string, { accounts?: unknown; active?: unknown }> } | null
    // loadExternalAgentStore treats every other version as an empty default store.
    if (raw === null || typeof raw !== 'object' || raw.version !== 1) return ''
    const entry = raw?.providers?.[providerId]
    const { accounts, active } = normalizeExternalAccounts(entry)
    if (accounts.length === 0) return ''
    const ref = env?.[USAGE_REF_ENV]
    if (typeof ref === 'string' && ref.length > 0) {
      const byRef = accounts.find((account) => {
        const synced = account.source === 'synced' || account.system === true || !account.home
        const accountRef = typeof account.usageRef === 'string' && account.usageRef.length > 0
          ? account.usageRef
          : usageRefForExternalAccountLite(providerId, synced ? 'system' : String(account.id ?? ''))
        return accountRef === ref
      })
      if (byRef !== undefined) return typeof byRef.id === 'string' ? byRef.id : ''
    }
    return typeof active?.id === 'string' ? active.id : ''
  } catch {
    return ''
  }
}
