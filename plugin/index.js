/**
 * Host half of the `dsh-provider-hub` bundle — "提供商".
 *
 * The browser page keeps providers and their accounts in this plugin's settings
 * namespace; here we declare that namespace, keep the generic settings form off,
 * fail a model call over to the next stored account when an attempt dies on a
 * quota / credential error before producing content, and account per-account
 * token usage that the "用量与余额" page reads over an authenticated HTTP route.
 *
 * Failover uses pi-ai's per-request `apiKeyEnv` resolution: rewriting
 * `llm-pi-ai.providers[route].apiKeyEnv` changes which credential the very next
 * request resolves. The rewrite goes through `configEditor.edit`, which persists
 * the profile patch and applies through the normal Loader path (a volatile-only
 * change updates the running pi-ai refs in place, without a restart).
 *
 * Usage accounting writes nothing to configuration: an in-memory ledger is
 * persisted to `$DSH_HOME/storages/provider-accounts/usage.json` and served to
 * the page by two exact Fetch routes on the authenticated `/api` bridge.
 *
 * @module dsh-provider-hub
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import z from '@deepseek-ai/schemastery'
import {
  hasLegacyCompactionFields,
  installCompaction,
  MAX_PROVIDER_OVERRIDES,
  normalizeCompaction,
  normalizeExternalAgentOverrideEnabled,
} from './compaction.js'
import {
  MAX_AGENT_PROVIDER_OVERRIDES,
  bindExternalCompactionPolicy,
  normalizeAgentProviderOverrides,
  notifyExternalCompactionChanged,
  scheduleOutsideHotReload,
} from './external-compaction.js'
import {
  CHATGPT_PROVIDER,
  CHATGPT_REF,
  bindChatGptAdapter,
  chatgptAccountIdentity,
  chatgptBillingFromBundle,
  clearChatGptTokens,
  createChatGptAdapter,
  ensureChatGptTokens,
  pollChatGptDevice,
  probeChatGpt,
  queryChatGptUsage,
  readChatGptTokens,
  startChatGptDevice,
} from './chatgpt.js'
import {
  GEMINI_PROVIDER,
  GEMINI_REF,
  bindGeminiAdapter,
  clearGeminiTokens,
  completeGeminiLogin,
  createGeminiAdapter,
  enrichGeminiIdentity,
  ensureGeminiTokens,
  geminiAccountIdentity,
  probeGemini,
  queryGeminiQuota,
  readGeminiTokens,
  startGeminiLogin,
} from './gemini.js'
import { openSystemBrowser } from './browser-open.js'
import { checkAccountInUse, decrementInFlight, incrementInFlight } from './account-leases.js'
import { selectBalancedAccount } from './account-balancer.js'
import { loadStore as loadGrokUsageStore } from './agent-accounts.js'
import {
  GOOGLE_AGENT_PROVIDER,
  listGoogleUsageAccounts,
  projectGoogleAcp,
  queryGoogleUsage,
  refreshGoogleSystemIdentity,
} from './google-agent.js'
import {
  EXTERNAL_AGENT_IDS,
  listExternalAgentUsageProviders,
  projectExternalAgentsAcp,
} from './external-agents.js'
import { installUsageHooks } from './usage-hooks.js'
import { dispatchAcpUsageEvent, drainUsageEvents } from './usage-spool.js'
import { installHandoffTitles } from './handoff-title.js'
import { installHandoffPermissions } from './handoff-permissions.js'
/** Cordis plugin name used by Loader diagnostics. */
export const name = 'providerAccounts'

/** The one Loader entry failover reads and edits; no other row is ever touched. */
const PI_AI_ENTRY_ID = 'llm-pi-ai'

/**
 * Private marker on the copied options of an internal retry. Its presence tells
 * the `llm/stream` listener that this call is driven by the outer failover loop,
 * so the listener must not start a second, nested account cycle.
 */
const FAILOVER_STATE = Symbol('provider-accounts/failover')

/**
 * Chunk types that count as model output. An error is retryable only while none
 * of them has been emitted: after the first content chunk a retry would
 * duplicate work the caller has already observed.
 */
const CONTENT_CHUNKS = new Set([
  'block-start',
  'text-delta',
  'reasoning-delta',
  'tool-call-delta',
  'block-end',
])

/** Defensive mirror of the schema defaults, used only if `failover` resolves to nothing. */
const DEFAULT_FAILOVER = Object.freeze({
  enabled: true,
  codes: Object.freeze(['QUOTA', 'AUTH', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL']),
  maxHops: 2,
})

/** Where the page reads the ledger: authenticated exact Fetch routes on the `/api` bridge. */
const USAGE_ROUTE = '/api/provider-accounts-usage'
const IN_USE_ROUTE = '/api/provider-accounts-in-use'
const BALANCE_ROUTE = '/api/provider-accounts-balance'
const TEST_ROUTE = '/api/provider-accounts-test'
const CHATGPT_ROUTE = '/api/provider-accounts-chatgpt'
const GEMINI_ROUTE = '/api/provider-accounts-gemini'
const MODEL_LIMITS_ROUTE = '/api/provider-accounts-model-limits'

export const RETIRED_MODEL_PROVIDERS = Object.freeze(['grok-build', 'antigravity-acp', 'gemini-oauth'])
export const CANONICAL_PROVIDER_NAMES = Object.freeze({ google: 'Gemini API', chatgpt: 'ChatGPT Subscription' })

/** How often a dirty ledger is flushed to disk. */
const USAGE_FLUSH_MS = 10_000
const ACP_USAGE_POLL_MS = 3_000
/** Day buckets older than this are dropped on load and on write. */
const USAGE_RETENTION_DAYS = 90

/** The Host's plugin configuration; the page reads and writes this namespace. */
export const Config = z.object({
  /** Third-party providers; accounts are tried in their configured order. */
  providers: z.array(z.object({
    /** pi-ai provider route id (`opencode-go`, a custom route, …). */
    id: z.string().required(),
    /** Display name shown by the page. */
    name: z.string(),
    /** `true` = installed pi-ai catalog route, which only needs `apiKeyEnv`. */
    catalog: z.boolean().default(true),
    /** Custom routes only: `'openai-completions' | 'openai-responses' | 'anthropic-messages'`. */
    api: z.string(),
    /** Custom routes only: endpoint base URL. */
    baseURL: z.string(),
    /** Custom routes only: models the route serves. */
    models: z.array(z.object({
      id: z.string().required(),
      name: z.string(),
      contextWindow: z.natural(),
      maxTokens: z.natural(),
      input: z.array(z.string()),
    })).default([]),
    /**
     * Optional balance/quota probe for this provider: `''` (none) or a known
     * adapter name implemented by this plugin (`opencode-zen`). Unknown names
     * are simply not probed.
     */
    balanceKind: z.string(),
    /** Session-sticky round-robin across this provider's accounts when true. */
    loadBalance: z.boolean().default(false),
    /** One provider's credentials; `ref` is a credential-store reference name. */
    accounts: z.array(z.object({
      id: z.string().required(),
      label: z.string().required(),
      /** Reference of a stored API key, e.g. `OPENCODE_GO_WORK_API_KEY`. */
      ref: z.string().required(),
    })).default([]),
  })).default([]).volatile(),
  /** Automatic failover policy; read live on every `llm/stream` call. */
  failover: z.object({
    enabled: z.boolean().default(true),
    /**
     * Failure codes that trigger a switch: "this account cannot serve the
     * request" signals from pi-ai. `RATE_LIMIT` is deliberately absent — the
     * retry middleware already backs off on it, and rotating there would burn
     * through accounts on a transient limit.
     */
    codes: z.array(z.string()).default(['QUOTA', 'AUTH', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL']),
    /** Maximum account switches per model call. */
    maxHops: z.natural().default(2),
  }).default({}).volatile(),
  /**
   * Percentage-only automatic compaction thresholds. The global percentage
   * applies by default; each model provider may override it, and each external
   * Agent Provider has a separate optional percentage. Read live per pressure
   * check so page edits take effect without a restart.
   */
  compaction: z.object({
    /** Set by the hub's own editor on first save; until then an installed compact-control keeps its threshold. */
    configured: z.boolean().default(false),
    thresholdPercent: z.number().min(1).max(100).step(1).default(80),
    providerOverrides: z.array(z.object({
      provider: z.string().min(1).max(256).required(),
      thresholdPercent: z.number().min(1).max(100).step(1).required(),
    })).max(MAX_PROVIDER_OVERRIDES).default([]),
    /** Providers whose external default is overridden; default off uses each vendor's own threshold. */
    agentProviderOverrideEnabled: z.array(z.union([z.const('google-ai-plan'), z.const('grok-build')])).max(MAX_AGENT_PROVIDER_OVERRIDES).default([]),
    /** One external Agent Provider percentage each; used only when its switch above is on. Absent inherits the global rule. */
    agentProviderOverrides: z.array(z.object({
      provider: z.union([z.const('google-ai-plan'), z.const('grok-build')]).required(),
      thresholdPercent: z.number().min(1).max(100).step(1).required(),
    })).max(MAX_AGENT_PROVIDER_OVERRIDES).default([]),
  }).volatile(),
  antigravity: z.object({
    enabled: z.boolean().default(false),
    agyPath: z.string().default(''),
    workingDirectory: z.string().default(''),
    idleMinutes: z.natural().min(0).max(1440).default(60),
    batchWindowMs: z.natural().min(0).max(500).default(25),
    startupTimeoutMs: z.natural().min(3000).max(120000).default(30000),
    maxToolOutputBytes: z.natural().min(4096).max(1048576).default(180000),
    resumeSessions: z.boolean().default(true),
    forwardContextUpdates: z.boolean().default(true),
  }).default({}).volatile(),
})

/**
 * The account this plugin's configuration designates as active for a provider:
 * the head of the account list, which is also the first one tried. The
 * authoritative live value for a route is always the route's own `apiKeyEnv`.
 *
 * @param {object|undefined} provider - one `providers[]` entry from {@link Config}.
 * @returns {{ id: string, label: string, ref: string }|undefined} the first account, if any.
 */
export function activeAccount(provider) {
  return Array.isArray(provider?.accounts) ? provider.accounts[0] : undefined
}

/**
 * Unwrap a possibly-volatile configuration field.
 *
 * Every `.volatile()` field is a stable reference object; the Loader pushes new
 * values into that same reference (`_commitVolatile` in cordis-plugin-loader).
 * Reading through `.get()` per request is therefore what makes configuration
 * live. Plain values pass through unchanged.
 *
 * @param {unknown} value - a raw value or a volatile reference.
 * @param {unknown} fallback - value used when the field is absent.
 * @returns {unknown} the current value, or `fallback`.
 */
function liveValue(value, fallback) {
  let resolved = value
  if (resolved !== null && typeof resolved === 'object' && typeof resolved.get === 'function') {
    try {
      resolved = resolved.get()
    } catch {
      return fallback
    }
  }
  return resolved === undefined || resolved === null ? fallback : resolved
}

/** Live list of configured providers, ignoring entries without a route id. */
function configuredProviders(config) {
  const value = liveValue(config?.providers, [])
  if (!Array.isArray(value)) return []
  return value.filter((provider) => typeof provider?.id === 'string'
    && provider.id.length > 0
    && !RETIRED_MODEL_PROVIDERS.includes(provider.id))
}

/** Provider rows visible only to the usage surface, backed by Agent account stores. */
function agentUsageProviders() {
  const providers = []
  try {
    const accounts = listGoogleUsageAccounts()
    const activeRef = (accounts.find(account => account.active) ?? accounts[0])?.ref
    if (activeRef !== undefined) providers.push({
      id: GOOGLE_AGENT_PROVIDER,
      name: 'Antigravity',
      catalog: false,
      balanceKind: GOOGLE_AGENT_PROVIDER,
      activeRef,
      accounts,
      usageOnly: true,
    })
  } catch {
  }
  try {
    const store = loadGrokUsageStore()
    const active = store.accounts.find(account => account.active) ?? store.accounts[0]
    if (active !== undefined) {
      const accounts = store.accounts.map(account => ({
        id: account.id,
        ref: account.usageRef,
        label: account.label,
        active: account === active,
      }))
      providers.push({
        id: 'grok-build',
        name: 'Grok Build',
        catalog: false,
        balanceKind: 'grok-build',
        activeRef: active.usageRef,
        accounts,
        usageOnly: true,
      })
    }
  } catch {
  }
  try {
    for (const provider of listExternalAgentUsageProviders()) {
      providers.push(provider)
    }
  } catch {
  }
  return providers
}

function usageProviders(config) {
  return [...configuredProviders(config), ...agentUsageProviders()]
}

export async function retireModelProviderEntries(ctx) {
  const editor = optionalService(ctx, 'configEditor')
  if (typeof editor?.edit !== 'function' || typeof editor?.entries !== 'function') return 0
  const rows = editor.entries()
  const findRow = (id) => rows.find((row) => row?.options?.id === id || row?.options?.id === `include:${id}`)
  const entry = findRow('provider-accounts')
  let removed = 0
  const ownProviders = liveValue(entry?.options?.config?.providers, [])
  if (entry !== undefined && Array.isArray(ownProviders) && ownProviders.some((provider) => RETIRED_MODEL_PROVIDERS.includes(provider?.id))) {
    await editor.edit(entry, (current) => {
      const list = Array.isArray(current?.providers) ? current.providers : []
      const kept = list.filter((provider) => !RETIRED_MODEL_PROVIDERS.includes(provider?.id)).map((provider) => CANONICAL_PROVIDER_NAMES[provider?.id] && provider.name !== CANONICAL_PROVIDER_NAMES[provider.id] ? { ...provider, name: CANONICAL_PROVIDER_NAMES[provider.id] } : provider)
      removed = list.length - kept.length
      return removed === 0 ? current : { ...current, providers: kept }
    })
    await new Promise((resolve) => setTimeout(resolve, 250))
  }

  // The chat model picker reads llm-pi-ai's persisted displayName and our own
  // settings rows retain provider.name. Rename both product labels in place;
  // provider ids, credential references and accounts stay unchanged.
  let renamed = 0
  const llmRow = findRow('llm-pi-ai')
  const llmProviders = liveValue(llmRow?.options?.config?.providers, {})
  if (llmRow !== undefined && llmProviders !== null && typeof llmProviders === 'object' && Object.entries(CANONICAL_PROVIDER_NAMES).some(([id, name]) => llmProviders[id] !== undefined && llmProviders[id]?.displayName !== name)) {
    await editor.edit(llmRow, (current) => {
      const providers = { ...(current?.providers ?? {}) }
      for (const [id, name] of Object.entries(CANONICAL_PROVIDER_NAMES)) {
        const provider = providers[id]
        if (provider !== undefined && typeof provider === 'object' && provider.displayName !== name) {
          providers[id] = { ...provider, displayName: name }
          renamed += 1
        }
      }
      return { ...current, providers }
    })
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  const latestEntry = findRow('provider-accounts')
  const latestOwn = liveValue(latestEntry?.options?.config?.providers, [])
  if (latestEntry !== undefined && Array.isArray(latestOwn) && latestOwn.some((provider) => CANONICAL_PROVIDER_NAMES[provider?.id] && provider.name !== CANONICAL_PROVIDER_NAMES[provider.id])) {
    await editor.edit(latestEntry, (current) => {
      const providers = (Array.isArray(current?.providers) ? current.providers : []).map((provider) => {
        const name = CANONICAL_PROVIDER_NAMES[provider?.id]
        if (!name || provider.name === name) return provider
        renamed += 1
        return { ...provider, name }
      })
      return { ...current, providers }
    })
  }
  if (renamed > 0) ctx.logger?.info?.(`provider-accounts: normalized ${renamed} persisted provider display name(s)`)

  let selectorCleaned = 0
  const selector = findRow('subagent-model-selection-settings')
  const selectorConfig = selector?.options?.config
  const hasRetiredChoice = Array.isArray(selectorConfig?.allowedModels)
    && selectorConfig.allowedModels.some((choice) => RETIRED_MODEL_PROVIDERS.includes(choice?.provider))
  if (selector !== undefined && (hasRetiredChoice || RETIRED_MODEL_PROVIDERS.includes(selectorConfig?.defaultModel?.provider))) {
    await editor.edit(selector, (current) => {
      const allowed = Array.isArray(current?.allowedModels) ? current.allowedModels : []
      const kept = allowed.filter((choice) => !RETIRED_MODEL_PROVIDERS.includes(choice?.provider))
      const oldDefault = current?.defaultModel
      const defaultModel = RETIRED_MODEL_PROVIDERS.includes(oldDefault?.provider) ? kept[0] : oldDefault
      selectorCleaned = allowed.length - kept.length
      return selectorCleaned === 0 && defaultModel === oldDefault
        ? current
        : { ...current, allowedModels: kept, ...(defaultModel === undefined ? {} : { defaultModel }) }
    })
  }
  const total = removed + selectorCleaned
  if (total > 0) ctx.logger?.info?.(`provider-accounts: retired ${total} model reference(s) from settings; stored credentials and historical usage were kept`)
  return total
}

/**
 * Read the `llm-pi-ai` route profile currently configured for one provider.
 * Accepts a raw llm-pi-ai config (`{ providers: { [route]: profile } }`, as on a
 * Loader entry) or a resolved config whose `providers` is a volatile reference.
 *
 * @param {object|undefined} config - an llm-pi-ai config object.
 * @param {object|string|undefined} provider - a provider entry, or its route id.
 * @returns {object|undefined} the route profile, or `undefined` when unconfigured.
 */
export function currentRouteProfile(config, provider) {
  const id = typeof provider === 'string' ? provider : provider?.id
  if (typeof id !== 'string' || id.length === 0) return undefined
  const table = liveValue(config?.providers, undefined)
  if (table === null || typeof table !== 'object') return undefined
  return table[id]
}

/**
 * Live failover policy, normalized for the request path.
 * @param {object|undefined} config - this plugin's configuration.
 * @returns {{ enabled: boolean, codes: Set<string>, maxHops: number }} the policy.
 */
function failoverPolicy(config) {
  const value = liveValue(config?.failover, DEFAULT_FAILOVER)
  const enabled = typeof value?.enabled === 'boolean' ? value.enabled : DEFAULT_FAILOVER.enabled
  const rawCodes = Array.isArray(value?.codes) ? value.codes : DEFAULT_FAILOVER.codes
  const codes = new Set(rawCodes.filter((code) => typeof code === 'string' && code.length > 0))
  const hops = value?.maxHops
  const maxHops = typeof hops === 'number' && Number.isFinite(hops) && hops >= 0
    ? Math.floor(hops)
    : DEFAULT_FAILOVER.maxHops
  return { enabled, codes, maxHops }
}

/** Read an optional Cordis service without an inject requirement. */
function optionalService(ctx, serviceName) {
  try {
    return ctx.get(serviceName)
  } catch {
    return undefined
  }
}

/** Warn without ever letting diagnostics break a model call. */
function warn(ctx, message, error) {
  try {
    const detail = error instanceof Error ? error.message : String(error)
    ctx.logger?.warn?.(`provider-accounts: ${message}: ${detail}`)
  } catch {
    // Logging must never fail the request.
  }
}

/** One-line message of an unknown thrown value. */
function messageOf(error) {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return 'unknown error'
  }
}

/** The `llm-pi-ai` Loader entry, or `undefined` when the profile has none. */
function piAiEntry(ctx) {
  const editor = optionalService(ctx, 'configEditor')
  if (typeof editor?.entries !== 'function') return undefined
  try {
    return editor.entries().find((row) => row?.options?.id === PI_AI_ENTRY_ID)
  } catch {
    return undefined
  }
}

/**
 * The credential reference one provider route currently resolves: the route's
 * own `apiKeyEnv`, falling back to the first configured account.
 *
 * @param {object} ctx - plugin context.
 * @param {object} provider - one `providers[]` entry.
 * @returns {string|undefined} the reference in use, or `undefined` when keyless.
 */
function currentRef(ctx, provider) {
  const route = currentRouteProfile(piAiEntry(ctx)?.options?.config, provider)
  const ref = typeof route?.apiKeyEnv === 'string' && route.apiKeyEnv.length > 0 ? route.apiKeyEnv : undefined
  const resolved = ref ?? activeAccount(provider)?.ref
  if (typeof provider?.id === 'string' && typeof resolved === 'string' && resolved.length > 0) {
    lastRefByProvider.set(provider.id, resolved)
  }
  return resolved
}

/** Which native OAuth credential serves a provider: its first configured account. */
function activeOAuthRef(config, providerId, fallback) {
  const provider = configuredProviders(config).find((candidate) => candidate.id === providerId)
  const first = Array.isArray(provider?.accounts) ? provider.accounts.find((account) => typeof account?.ref === 'string' && account.ref.length > 0) : undefined
  return first?.ref ?? fallback
}

/**
 * Pick the OAuth credential for one native provider request. With
 * `loadBalance === true` and two or more accounts, `selectBalancedAccount()`
 * spreads new sessions round-robin and binds each session to its first
 * account; otherwise (and without a session id) the active/first account is
 * kept exactly as before.
 */
function balancedOAuthRef(config, providerId, fallback, sessionId) {
  const provider = configuredProviders(config).find((candidate) => candidate.id === providerId)
  const accounts = Array.isArray(provider?.accounts)
    ? provider.accounts.filter((account) => typeof account?.ref === 'string' && account.ref.length > 0)
    : []
  const first = activeAccount(provider)
  const firstRef = typeof first?.ref === 'string' && first.ref.length > 0 ? first.ref : (accounts[0]?.ref ?? fallback)
  if (accounts.length === 0) return fallback
  const hasSession = (typeof sessionId === 'string' && sessionId.trim().length > 0) || typeof sessionId === 'number'
  const loadBalance = liveValue(provider?.loadBalance, false) === true
  if (!loadBalance || !hasSession || accounts.length < 2) return firstRef
  try {
    const selection = selectBalancedAccount({
      providerId,
      accounts,
      activeId: first?.id ?? accounts[0]?.id,
      loadBalance: true,
      sessionId,
      env: process.env,
    })
    const ref = selection?.account?.ref
    return typeof ref === 'string' && ref.length > 0 ? ref : firstRef
  } catch {
    return firstRef
  }
}

const duplicateMessage = (display) => `账号「${display}」已添加过，无需重复添加。如需添加其他账号，请在浏览器切换账号后重试。`

/**
 * Find an already-configured OAuth account with the same non-sensitive
 * identity (userId or normalized email). Never reads or logs token secrets.
 */
async function findDuplicateOAuthAccount(ctx, config, providerId, targetRef, identity, readTokensFn) {
  // `gemini-oauth` is listed as a retired model provider (hidden from model
  // routes), but its native OAuth accounts can still be configured; fall back
  // to the raw provider rows so duplicate detection covers them too.
  const rawProviders = liveValue(config?.providers, [])
  const provider = configuredProviders(config).find((candidate) => candidate.id === providerId)
    ?? (Array.isArray(rawProviders) ? rawProviders.find((candidate) => candidate?.id === providerId) : undefined)
  const accounts = Array.isArray(provider?.accounts) ? provider.accounts : []
  const targetUserId = typeof identity?.userId === 'string' ? identity.userId.trim() : ''
  const targetEmail = typeof identity?.email === 'string' ? identity.email.trim().toLowerCase() : ''
  if (!targetUserId && !targetEmail) return undefined
  for (const account of accounts) {
    const otherRef = typeof account?.ref === 'string' ? account.ref : ''
    if (!otherRef || otherRef === targetRef) continue
    let existing
    try { existing = await readTokensFn(ctx, otherRef) } catch { continue }
    if (!existing || typeof existing !== 'object') continue
    const existingUserId = typeof existing.userId === 'string' ? existing.userId.trim() : ''
    const existingEmail = typeof existing.email === 'string' ? existing.email.trim().toLowerCase() : ''
    const sameUser = targetUserId.length > 0 && existingUserId.length > 0 && targetUserId === existingUserId
    const sameEmail = targetEmail.length > 0 && existingEmail.length > 0 && targetEmail === existingEmail
    if (!sameUser && !sameEmail) continue
    return {
      ref: otherRef,
      label: account.label || existing.email || otherRef,
      email: existing.email || '',
    }
  }
  return undefined
}

/**
 * The account to restore when a route must be (re)created: the reference the
 * route last served when it is still one of the provider's accounts, else the
 * account whose balance probe succeeded, else the first usable account.
 *
 * @param {object} provider - one providers[] entry.
 * @returns {{ id: string, label: string, ref: string }|undefined} the account to serve.
 */
function restoreAccount(provider) {
  const accounts = (Array.isArray(provider?.accounts) ? provider.accounts : [])
    .filter((account) => typeof account?.ref === 'string' && account.ref.length > 0)
  const remembered = lastRefByProvider.get(provider?.id)
  if (typeof remembered === 'string') {
    const match = accounts.find((account) => account.ref === remembered)
    if (match !== undefined) return match
  }
  return preferredAccount(provider)
}

// ---------------------------------------------------------------------------
// Usage ledger
// ---------------------------------------------------------------------------

/**
 * In-memory usage ledger, one row per provider route and credential reference.
 * Shape: `{ accounts: { "<route>\u0000<ref>": row }, balances: {}, updatedAt }`.
 */
const usage = { accounts: {}, balances: {}, updatedAt: 0 }
/** Whether the in-memory ledger has changes not yet on disk. */
let usageDirty = false

/**
 * The credential reference each provider last served, learned from the live
 * route. A repair after the route disappears keeps the account the user chose
 * instead of falling back to the first configured one.
 */
const lastRefByProvider = new Map()

/** Absolute path of the persisted ledger. */
function usageFile() {
  const configured = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  const home = configured.length > 0 ? configured : join(homedir(), '.dsh')
  return join(home, 'storages', 'provider-accounts', 'usage.json')
}

/** Key one account inside the ledger and in the page snapshot (`<route>::<ref>`). */
function usageKey(providerId, ref) {
  return `${providerId}::${ref}`
}

/** Local calendar day (`YYYY-MM-DD`) of one timestamp. */
function localDay(at = Date.now()) {
  const date = new Date(at)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/** A non-negative integer from an unknown value. */
function count(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

export const MAX_MODELS_PER_ACCOUNT = 64

/** Trim a model id, drop empty values, and cap it at 120 characters. */
export function normalizeModelId(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return trimmed.length === 0 ? '' : trimmed.slice(0, 120)
}

function emptyModelStats(withActivity) {
  return withActivity
    ? { requests: 0, failures: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, lastUsedAt: 0 }
    : { requests: 0, failures: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
}

function normalizeModelStats(raw, withActivity) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const stats = {
    requests: count(raw.requests),
    failures: count(raw.failures),
    input: count(raw.input),
    output: count(raw.output),
    cacheRead: count(raw.cacheRead),
    cacheWrite: count(raw.cacheWrite),
  }
  if (withActivity) {
    stats.reasoning = count(raw.reasoning)
    stats.lastUsedAt = typeof raw.lastUsedAt === 'number' && Number.isFinite(raw.lastUsedAt) ? raw.lastUsedAt : 0
  }
  return stats
}

function trimModelMap(models, withActivity) {
  const entries = Object.entries(models)
  if (entries.length <= MAX_MODELS_PER_ACCOUNT) return models
  const ranked = entries.map(([id, stats], index) => ({ id, stats, index }))
  ranked.sort((left, right) => {
    const leftActive = withActivity ? Number(left.stats.lastUsedAt) || 0 : 0
    const rightActive = withActivity ? Number(right.stats.lastUsedAt) || 0 : 0
    if (rightActive !== leftActive) return rightActive - leftActive
    const byRequests = count(right.stats.requests) - count(left.stats.requests)
    if (byRequests !== 0) return byRequests
    return right.index - left.index
  })
  return Object.fromEntries(ranked.slice(0, MAX_MODELS_PER_ACCOUNT).map(entry => [entry.id, entry.stats]))
}

function normalizeModelsMap(raw, withActivity) {
  const models = {}
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return models
  for (const [rawId, rawStats] of Object.entries(raw)) {
    const id = normalizeModelId(rawId)
    if (id.length === 0) continue
    const stats = normalizeModelStats(rawStats, withActivity)
    if (stats === undefined) continue
    const existing = models[id]
    if (existing === undefined) {
      models[id] = stats
      continue
    }
    for (const field of ['requests', 'failures', 'input', 'output', 'cacheRead', 'cacheWrite']) {
      existing[field] += stats[field]
    }
    if (withActivity) {
      existing.reasoning += stats.reasoning
      existing.lastUsedAt = Math.max(existing.lastUsedAt, stats.lastUsedAt)
    }
  }
  return trimModelMap(models, withActivity)
}

function ensureModels(container) {
  if (container.models === null || typeof container.models !== 'object' || Array.isArray(container.models)) {
    container.models = {}
  }
  return container.models
}

function ensureModelStats(models, modelId, withActivity) {
  const stats = normalizeModelStats(models[modelId], withActivity) ?? emptyModelStats(withActivity)
  models[modelId] = stats
  return stats
}

function trimContainerModels(container, withActivity) {
  if (container === null || typeof container !== 'object') return
  const models = container.models
  if (models !== null && typeof models === 'object' && !Array.isArray(models)
    && Object.keys(models).length > MAX_MODELS_PER_ACCOUNT) {
    container.models = trimModelMap(models, withActivity)
  }
}

/** Trim the ledger to the retention window and normalize every row. */
function pruneUsage() {
  const cutoff = Date.now() - USAGE_RETENTION_DAYS * 86_400_000
  const accounts = {}
  for (const [key, raw] of Object.entries(usage.accounts)) {
    if (raw === null || typeof raw !== 'object') continue
    const row = {
      providerId: typeof raw.providerId === 'string' ? raw.providerId : '',
      ref: typeof raw.ref === 'string' ? raw.ref : '',
      requests: count(raw.requests),
      failures: count(raw.failures),
      switches: count(raw.switches),
      input: count(raw.input),
      output: count(raw.output),
      cacheRead: count(raw.cacheRead),
      cacheWrite: count(raw.cacheWrite),
      reasoning: count(raw.reasoning),
      lastUsedAt: typeof raw.lastUsedAt === 'number' ? raw.lastUsedAt : 0,
      lastError: raw.lastError !== null && typeof raw.lastError === 'object'
        ? { code: String(raw.lastError.code ?? ''), message: String(raw.lastError.message ?? '').slice(0, 300), at: count(raw.lastError.at) }
        : undefined,
      days: {},
    }
    if (row.providerId.length === 0 || row.ref.length === 0) continue
    for (const [day, bucket] of Object.entries(raw.days ?? {})) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || bucket === null || typeof bucket !== 'object') continue
      if (Date.parse(`${day}T00:00:00`) < cutoff) continue
      const dayBucket = {
        requests: count(bucket.requests),
        failures: count(bucket.failures),
        input: count(bucket.input),
        output: count(bucket.output),
        cacheRead: count(bucket.cacheRead),
        cacheWrite: count(bucket.cacheWrite),
      }
      const dayModels = normalizeModelsMap(bucket.models, false)
      if (Object.keys(dayModels).length > 0) dayBucket.models = dayModels
      row.days[day] = dayBucket
    }
    row.models = normalizeModelsMap(raw.models, true)
    accounts[key] = row
  }
  usage.accounts = accounts
  const balances = {}
  for (const [key, raw] of Object.entries(usage.balances)) {
    if (raw === null || typeof raw !== 'object') continue
    const fetchedAt = typeof raw.fetchedAt === 'number' ? raw.fetchedAt : 0
    if (fetchedAt < cutoff) continue
    balances[key] = {
      kind: String(raw.kind ?? ''),
      ok: raw.ok === true,
      // Keep the shape version: dropping it here makes every entry look outdated
      // after a restart, which would re-probe on every single usage read.
      version: typeof raw.version === 'number' && Number.isFinite(raw.version) ? raw.version : 0,
      fetchedAt,
      fields: Array.isArray(raw.fields)
        ? raw.fields.filter((field) => field !== null && typeof field === 'object').slice(0, 16).map((field) => ({ key: String(field.key ?? ''), value: String(field.value ?? '') }))
        : [],
      meters: Array.isArray(raw.meters)
        ? raw.meters.filter((meter) => meter !== null && typeof meter === 'object').slice(0, 8).map((meter) => ({
          id: String(meter.id ?? ''),
          label: typeof meter.label === 'string' && meter.label.trim().length > 0 ? meter.label.trim().slice(0, 120) : undefined,
          percent: typeof meter.percent === 'number' && Number.isFinite(meter.percent) ? Math.min(100, Math.max(0, meter.percent)) : undefined,
            usedUSD: typeof meter.usedUSD === 'number' && Number.isFinite(meter.usedUSD) ? meter.usedUSD : undefined,
            limitUSD: typeof meter.limitUSD === 'number' && Number.isFinite(meter.limitUSD) ? meter.limitUSD : undefined,
            resetsAt: typeof meter.resetsAt === 'string' ? meter.resetsAt : undefined,
            status: typeof meter.status === 'string' ? meter.status : undefined,
          }))
        : [],
      ...(raw.ok !== true && raw.stale === true
        ? { stale: true, ...(typeof raw.lastOkAt === 'number' && Number.isFinite(raw.lastOkAt) ? { lastOkAt: raw.lastOkAt } : {}) }
        : {}),
      error: raw.ok === true ? undefined : String(raw.error ?? '').slice(0, 300),
    }
  }
  usage.balances = balances
}

/** Load the persisted ledger; a missing or unreadable file starts empty. */
function loadUsage() {
  try {
    const parsed = JSON.parse(readFileSync(usageFile(), 'utf8'))
    if (parsed !== null && typeof parsed === 'object') {
      usage.accounts = parsed.accounts !== null && typeof parsed.accounts === 'object' ? parsed.accounts : {}
      usage.balances = parsed.balances !== null && typeof parsed.balances === 'object' ? parsed.balances : {}
      usage.updatedAt = typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0
    }
  } catch {
    // First run, or a ledger from a newer version: start from what is readable.
  }
  pruneUsage()
}

/** Flush the ledger to disk when it changed; accounting must never throw into a request. */
function saveUsage() {
  if (!usageDirty) return
  const file = usageFile()
  try {
    pruneUsage()
    mkdirSync(dirname(file), { recursive: true })
    const temporary = `${file}.${process.pid}.tmp`
    usage.updatedAt = Date.now()
    writeFileSync(temporary, JSON.stringify({ version: 1, ...usage }), 'utf8')
    renameSync(temporary, file)
    usageDirty = false
  } catch {
    // Keep the dirty flag so a later flush can retry.
  }
}

/** One ledger row, created on first use. */
function usageRow(providerId, ref) {
  const key = usageKey(providerId, ref)
  let row = usage.accounts[key]
  if (row === undefined) {
    row = {
      providerId,
      ref,
      requests: 0,
      failures: 0,
      switches: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
      lastUsedAt: 0,
      days: {},
      models: {},
    }
    usage.accounts[key] = row
  }
  if (row.days === undefined || row.days === null || typeof row.days !== 'object') row.days = {}
  if (row.models === undefined || row.models === null || typeof row.models !== 'object' || Array.isArray(row.models)) {
    row.models = {}
  } else {
    trimContainerModels(row, true)
  }
  return row
}

/** Today's bucket of one ledger row. */
function usageDay(row, at = Date.now()) {
  const day = localDay(at)
  let bucket = row.days[day]
  if (bucket === undefined) {
    bucket = { requests: 0, failures: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
    row.days[day] = bucket
  }
  if (Object.prototype.hasOwnProperty.call(bucket, 'models')) {
    const models = bucket.models
    if (models === null || typeof models !== 'object' || Array.isArray(models) || Object.keys(models).length === 0) {
      delete bucket.models
    } else {
      trimContainerModels(bucket, false)
    }
  }
  return bucket
}

/** Record the start of one model attempt for an account. */
function recordAttempt(providerId, ref, model) {
  const row = usageRow(providerId, ref)
  const now = Date.now()
  row.requests += 1
  row.lastUsedAt = now
  const bucket = usageDay(row, now)
  bucket.requests += 1
  const modelId = normalizeModelId(model)
  if (modelId.length > 0) {
    const rowModel = ensureModelStats(ensureModels(row), modelId, true)
    rowModel.requests += 1
    rowModel.lastUsedAt = now
    trimContainerModels(row, true)
    const dayModel = ensureModelStats(ensureModels(bucket), modelId, false)
    dayModel.requests += 1
    trimContainerModels(bucket, false)
  }
  usageDirty = true
}

/**
 * Record one settled attempt's token usage and terminal failure, if any.
 * A non-error finish proves the account just answered, so it clears the
 * sticky availability marker while keeping the historical failure counters.
 */
function recordOutcome(providerId, ref, tokenUsage, failure, completed = false, model) {
  const row = usageRow(providerId, ref)
  const now = Date.now()
  const modelId = normalizeModelId(model)
  let bucket
  let rowModel
  let dayModel
  let touchedModel = false
  if (tokenUsage !== null && typeof tokenUsage === 'object') {
    const input = count(tokenUsage.inputTokens)
    const output = count(tokenUsage.outputTokens)
    const cacheRead = count(tokenUsage.cacheReadTokens)
    const cacheWrite = count(tokenUsage.cacheWriteTokens)
    const reasoning = count(tokenUsage.reasoningTokens)
    row.input += input
    row.output += output
    row.cacheRead += cacheRead
    row.cacheWrite += cacheWrite
    row.reasoning += reasoning
    bucket = usageDay(row, now)
    bucket.input += input
    bucket.output += output
    bucket.cacheRead = count(bucket.cacheRead) + cacheRead
    bucket.cacheWrite = count(bucket.cacheWrite) + cacheWrite
    if (modelId.length > 0) {
      rowModel = ensureModelStats(ensureModels(row), modelId, true)
      rowModel.input += input
      rowModel.output += output
      rowModel.cacheRead += cacheRead
      rowModel.cacheWrite += cacheWrite
      rowModel.reasoning += reasoning
      rowModel.lastUsedAt = now
      dayModel = ensureModelStats(ensureModels(bucket), modelId, false)
      dayModel.input += input
      dayModel.output += output
      dayModel.cacheRead += cacheRead
      dayModel.cacheWrite += cacheWrite
      touchedModel = true
    }
  }
  if (failure !== null && typeof failure === 'object') {
    row.failures += 1
    bucket = bucket ?? usageDay(row, now)
    bucket.failures += 1
    row.lastError = {
      code: typeof failure.code === 'string' ? failure.code : '',
      message: typeof failure.message === 'string' ? failure.message.slice(0, 300) : '',
      at: now,
    }
    if (modelId.length > 0) {
      rowModel = rowModel ?? ensureModelStats(ensureModels(row), modelId, true)
      rowModel.failures += 1
      rowModel.lastUsedAt = now
      dayModel = dayModel ?? ensureModelStats(ensureModels(bucket), modelId, false)
      dayModel.failures += 1
      touchedModel = true
    }
  } else if (completed === true && row.lastError !== null && row.lastError !== undefined) {
    row.lastError = null
  }
  if (modelId.length > 0 && touchedModel) {
    trimContainerModels(row, true)
    if (bucket !== undefined) trimContainerModels(bucket, false)
  }
  usageDirty = true
}

/** Record that failover handed one request from `fromRef` to `toRef`. */
function recordSwitch(providerId, fromRef, toRef, failure) {
  if (typeof fromRef === 'string' && fromRef.length > 0) {
    const row = usageRow(providerId, fromRef)
    row.switches += 1
    if (failure !== null && typeof failure === 'object') {
      row.lastError = {
        code: typeof failure.code === 'string' ? failure.code : '',
        message: typeof failure.message === 'string' ? failure.message.slice(0, 300) : '',
        at: Date.now(),
      }
    }
  }
  if (typeof toRef === 'string' && toRef.length > 0) usageRow(providerId, toRef)
  usageDirty = true
}

function drainAcpUsageEvents() {
  let drained = 0
  const sink = { attempt: recordAttempt, outcome: recordOutcome }
  for (const event of drainUsageEvents()) {
    if (dispatchAcpUsageEvent(event, sink)) drained += 1
  }
  return drained
}

/**
 * The OAuth sign-in label is only a placeholder until the token's own email is
 * known. Keep a deliberately chosen custom label, but let the real identity
 * replace the fallback written by an early login or by either UI locale.
 */
function nativeAccountLabel(ref, rawLabel, identity) {
  if (identity === undefined) return rawLabel
  const generic = rawLabel.length === 0
    || rawLabel === ref
    || rawLabel === 'Grok Build'
    || rawLabel === 'ChatGPT'
    || rawLabel === 'Gemini'
    || /^Grok Build(?: 账号| account)$/i.test(rawLabel)
    || /^ChatGPT(?: 账号| account)$/i.test(rawLabel)
    || /^Grok Build · [0-9a-f]{8}$/i.test(rawLabel)
    || /^ChatGPT · [0-9a-f]{8}$/i.test(rawLabel)
    || /^Gemini(?: · [0-9a-f]{8}|(?: 账号| account))$/i.test(rawLabel)
  return generic ? identity : rawLabel
}

/** Project one balance entry for the page without its raw probe exception. */
function balanceSnapshot(entry) {
  if (entry === null || typeof entry !== 'object') return entry
  const { error: _rawError, ...wire } = entry
  return wire
}

/** Render one account row of the snapshot the page consumes. */
function accountSnapshot(provider, account, entry, active, chatgptIdentities, geminiIdentities) {
  const row = entry ?? {}
  const storedLabel = typeof account.label === 'string' && account.label.length > 0 ? account.label : account.ref
  // The ledger retains raw failure text for local diagnosis, but the page only
  // needs the stable failure class. Never send the raw exception to the UI.
  const lastError = row.lastError !== null && typeof row.lastError === 'object'
    ? { code: typeof row.lastError.code === 'string' ? row.lastError.code.slice(0, 80) : '', at: count(row.lastError.at) }
    : null
  return {
    providerId: provider.id,
    providerName: typeof provider.name === 'string' && provider.name.length > 0 ? provider.name : provider.id,
    ref: account.ref,
    label: nativeAccountLabel(
      account.ref,
      storedLabel,
      provider.id === CHATGPT_PROVIDER
        ? chatgptIdentities.get(account.ref)
        : provider.id === GEMINI_PROVIDER
          ? geminiIdentities.get(account.ref)
          : undefined,
    ),
    active: active === true,
    requests: count(row.requests),
    failures: count(row.failures),
    switches: count(row.switches),
    input: count(row.input),
    output: count(row.output),
    cacheRead: count(row.cacheRead),
    cacheWrite: count(row.cacheWrite),
    reasoning: count(row.reasoning),
    lastUsedAt: count(row.lastUsedAt) || null,
    lastError,
    days: row.days ?? {},
    models: row.models ?? {},
  }
}

/**
 * The complete read model behind the "用量与余额" page.
 *
 * @param {object} ctx - plugin context, used to read the live route references.
 * @param {object} config - this plugin's configuration.
 * @returns {object} JSON-safe snapshot of providers, per-account usage and balances.
 */
function usageSnapshot(ctx, config, chatgptIdentity, geminiIdentity) {
  drainAcpUsageEvents()
  const providers = []
  const accounts = []
  for (const provider of usageProviders(config)) {
    const activeRef = provider.activeRef ?? currentRef(ctx, provider)
    providers.push({
      id: provider.id,
      name: typeof provider.name === 'string' && provider.name.length > 0 ? provider.name : provider.id,
      catalog: provider.catalog !== false,
      balanceKind: balanceKindFor(provider),
      activeRef: activeRef ?? null,
    })
    for (const account of Array.isArray(provider.accounts) ? provider.accounts : []) {
      if (typeof account?.ref !== 'string' || account.ref.length === 0) continue
      accounts.push(accountSnapshot(provider, account, usage.accounts[usageKey(provider.id, account.ref)], account.ref === activeRef, chatgptIdentity, geminiIdentity))
    }
  }
  return {
    updatedAt: usage.updatedAt,
    providers,
    accounts,
    balances: Object.fromEntries(Object.entries(usage.balances).map(([key, entry]) => [key, balanceSnapshot(entry)])),
  }
}

/** Read-model snapshot with the verified OAuth email applied to placeholder labels. */
async function usageSnapshotLive(ctx, config) {
  await refreshGoogleSystemIdentity()
  const chatgptIdentities = new Map()
  const geminiIdentities = new Map()
  for (const provider of configuredProviders(config)) {
    if (provider.id !== CHATGPT_PROVIDER && provider.id !== GEMINI_PROVIDER) continue
    for (const account of Array.isArray(provider.accounts) ? provider.accounts : []) {
      const ref = account?.ref
      if (typeof ref !== 'string' || ref.length === 0) continue
      try {
        if (provider.id === CHATGPT_PROVIDER) {
          chatgptIdentities.set(ref, chatgptAccountIdentity(await readChatGptTokens(ctx, ref)))
        } else {
          geminiIdentities.set(ref, geminiAccountIdentity(await readGeminiTokens(ctx, ref)))
        }
      } catch {
        // An unreadable credential leaves its configured label in place.
      }
    }
  }
  return usageSnapshot(ctx, config, chatgptIdentities, geminiIdentities)
}

// ---------------------------------------------------------------------------
// Provider balance probes
// ---------------------------------------------------------------------------

/** Fetch JSON with a hard timeout; never logs the request or its credential. */
async function fetchJson(url, init, timeoutMs = 8000) {
  if (typeof fetch !== 'function') throw new Error('this Host has no fetch implementation')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, { ...init, signal: controller.signal })
    const text = await response.text()
    let body
    try {
      body = text.length === 0 ? undefined : JSON.parse(text)
    } catch {
      body = undefined
    }
    return { status: response.status, ok: response.ok, body, text: text.slice(0, 4000) }
  } finally {
    clearTimeout(timer)
  }
}

/** Format one number as a currency-ish string without assuming the currency. */
function money(value, currency) {
  const numeric = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(numeric)) return undefined
  const amount = Math.abs(numeric) >= 100 ? numeric.toFixed(2) : numeric.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')
  return typeof currency === 'string' && currency.length > 0 ? `${amount} ${currency}` : amount
}

/**
 * Adapters that interrogate a provider's own console for quota/balance data.
 * A provider opts in with `balanceKind`; an unknown kind is never probed.
 * Each adapter returns `{ fields: [{ key, value }] }` and throws on refusal.
 *
 * Keys are stable tokens the page localizes when it knows them (`balance`,
 * `used`, `limit`, `remaining`, `resetAt`); any other key is shown verbatim.
 */
const BALANCE_ADAPTERS = new Map()

/** Read the first defined number from a list of candidate paths. */
function pickNumber(source, paths) {
  for (const path of paths) {
    let node = source
    for (const segment of path.split('.')) {
      node = node !== null && typeof node === 'object' ? node[segment] : undefined
    }
    if (typeof node === 'number' && Number.isFinite(node)) return node
    if (typeof node === 'string' && node.trim().length > 0 && Number.isFinite(Number(node))) return Number(node)
  }
  return undefined
}

/** Known console URLs of the OpenCode Go / Zen subscriptions. */
const OPENCODE_USAGE_URL = 'https://opencode.ai/zen/go/v1/usage'
const OPENCODE_GO_STATUS_URL = 'https://opencode.ai/console/api/go/status'
const OPENCODE_BILLING_URL = 'https://opencode.ai/console/api/billing/status'

/** A US-dollar number from the provider's integer micro-cent amount (1e-8 USD). */
function microCentsToUSD(value) {
  const numeric = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(numeric)) return undefined
  return Math.round((numeric / 1e8) * 100) / 100
}

/** A US-dollar string from the provider's integer micro-cent amount (1e-8 USD). */
function dollarsFromMicroCents(value) {
  const numeric = microCentsToUSD(value)
  if (numeric === undefined) return undefined
  return `$${numeric.toFixed(2)}`
}

/**
 * OpenCode Go / Zen: the officially served usage percentages plus the console's
 * dollar meters and prepaid balance. The percentage endpoint is the contract;
 * the `console/api/*` calls are undocumented enrichment that may fail alone.
 */
BALANCE_ADAPTERS.set('opencode-zen', async ({ key }) => {
  const headers = { authorization: `Bearer ${key}`, accept: 'application/json' }
  const fields = []
  /** One gauge per usage window; the console adds exact dollars when it answers. */
  const gauges = new Map()
  const gauge = (id) => {
    let found = gauges.get(id)
    if (found === undefined) {
      found = { id, percent: undefined, usedUSD: undefined, limitUSD: undefined, resetsAt: undefined, status: undefined }
      gauges.set(id, found)
    }
    return found
  }
  const usage = await fetchJson(OPENCODE_USAGE_URL, { headers }, 15_000)
  if (!usage.ok) throw new Error(`usage endpoint answered ${usage.status}`)
  const windows = usage.body?.usage
  if (windows === null || typeof windows !== 'object') throw new Error('usage response carried no windows')
  for (const [name, id] of [['rolling', 'fiveHour'], ['weekly', 'weekly'], ['monthly', 'monthly']]) {
    const window = windows[name]
    if (window === null || typeof window !== 'object') continue
    if (typeof window.percent === 'number' && Number.isFinite(window.percent)) gauge(id).percent = window.percent
    if (typeof window.resetsAt === 'string') gauge(id).resetsAt = window.resetsAt
    if (typeof window.status === 'string') gauge(id).status = window.status
    // Textual mirror, for accessibility and for a client that only renders fields.
    if (typeof window.percent === 'number') fields.push({ key: name, value: `${Math.round(window.percent * 100) / 100}%` })
    if (typeof window.resetsAt === 'string') fields.push({ key: `${name}Reset`, value: window.resetsAt })
    if (typeof window.status === 'string' && window.status !== 'ok') fields.push({ key: `${name}Status`, value: window.status })
  }

  // Undocumented console endpoints: dollars per window and the prepaid balance.
  try {
    const billing = await fetchJson(OPENCODE_BILLING_URL, { headers })
    if (billing.ok) {
      const balance = dollarsFromMicroCents(pickNumber(billing.body, ['availableMicroCents', 'balanceMicroCents']))
      if (balance !== undefined) fields.push({ key: 'balance', value: balance })
    }
  } catch {
    // Console is optional.
  }
  try {
    const status = await fetchJson(OPENCODE_GO_STATUS_URL, { headers })
    if (status.ok && status.body !== null && typeof status.body === 'object') {
      const meters = status.body.access?.meters
      for (const [meter, id] of [['fiveHour', 'fiveHour'], ['week', 'weekly'], ['month', 'monthly']]) {
        const entry = meters?.[meter]
        if (entry === null || typeof entry !== 'object') continue
        const used = microCentsToUSD(entry.usedMicroCents)
        const limit = microCentsToUSD(entry.limitMicroCents)
        if (used !== undefined && limit !== undefined) {
          const found = gauge(id)
          found.usedUSD = used
          found.limitUSD = limit
          const formattedUsed = dollarsFromMicroCents(entry.usedMicroCents)
          const formattedLimit = dollarsFromMicroCents(entry.limitMicroCents)
          if (formattedUsed !== undefined && formattedLimit !== undefined) {
            fields.push({ key: `${id}Spend`, value: `${formattedUsed} / ${formattedLimit}` })
          }
        }
        if (typeof entry.resetsAt === 'string' && gauge(id).resetsAt === undefined) gauge(id).resetsAt = entry.resetsAt
      }
    }
  } catch {
    // Console is optional.
  }
  return { fields, meters: [...gauges.values()] }
})

/** DeepSeek's documented balance endpoint. */
BALANCE_ADAPTERS.set('deepseek', async ({ key }) => {
  const response = await fetchJson('https://api.deepseek.com/user/balance', {
    headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
  })
  if (!response.ok) throw new Error(`balance endpoint answered ${response.status}`)
  const info = Array.isArray(response.body?.balance_infos) ? response.body.balance_infos[0] : undefined
  if (info === null || typeof info !== 'object') throw new Error('balance response carried no balance_infos')
  const currency = typeof info.currency === 'string' ? info.currency : ''
  const fields = []
  for (const [field, source] of [['balance', 'total_balance'], ['granted', 'granted_balance'], ['toppedUp', 'topped_up_balance']]) {
    const value = info[source]
    if (typeof value === 'string' || typeof value === 'number') {
      fields.push({ key: field, value: currency.length > 0 ? `${value} ${currency}` : String(value) })
    }
  }
  if (response.body.is_available === false) fields.push({ key: 'status', value: 'unavailable' })
  return { fields }
})

/** OpenRouter's credits endpoint: purchased credits and lifetime usage. */
BALANCE_ADAPTERS.set('openrouter', async ({ key }) => {
  const response = await fetchJson('https://openrouter.ai/api/v1/credits', {
    headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
  })
  if (!response.ok) throw new Error(`credits endpoint answered ${response.status}`)
  const total = pickNumber(response.body, ['data.total_credits'])
  const used = pickNumber(response.body, ['data.total_usage'])
  const fields = []
  if (total !== undefined) fields.push({ key: 'limit', value: money(total) ?? String(total) })
  if (used !== undefined) fields.push({ key: 'used', value: money(used) ?? String(used) })
  if (total !== undefined && used !== undefined) fields.push({ key: 'balance', value: money(total - used) ?? String(total - used) })
  const meters = []
  if (total !== undefined && total > 0 && used !== undefined) {
    meters.push({
      id: 'credits',
      percent: Math.min(100, Math.max(0, (used / total) * 100)),
      usedUSD: used,
      limitUSD: total,
      resetsAt: undefined,
      status: undefined,
    })
  }
  return { fields, meters }
})

/**
 * xAI publishes no usage, quota or credits endpoint on its public API: the only
 * way to see spend is the console, which needs a signed-in session. This probe
 * therefore checks the key itself and reports that no quota API exists, so the
 * page can say so instead of staying silent.
 */
BALANCE_ADAPTERS.set('xai', async ({ key }) => {
  const headers = { authorization: `Bearer ${key}`, accept: 'application/json' }
  // `/v1/models` is the endpoint that answers "may this team make requests": an
  // exhausted credit balance or monthly spending limit comes back as 403 with the
  // reason, while `/v1/api-key` stays 200 because the key itself is fine.
  const models = await fetchJson('https://api.x.ai/v1/models', { headers })
  if (!models.ok) {
    const detail = models.body !== null && typeof models.body === 'object' && typeof models.body.error === 'string'
      ? models.body.error
      : `endpoint answered ${models.status}`
    // `/v1/api-key` keeps answering 200 while the team is blocked, and names the
    // reason there: a blocked team is a billing/credits state, not a bad key.
    let flag = ''
    try {
      const info = await fetchJson('https://api.x.ai/v1/api-key', { headers })
      const body = info.body !== null && typeof info.body === 'object' ? info.body : {}
      if (info.ok && body.team_blocked === true) flag = 'team_blocked · '
      else if (info.ok && body.api_key_blocked === true) flag = 'api_key_blocked · '
    } catch {
      // Keep the models message; the flag is extra context.
    }
    throw new Error(flag + detail)
  }
  const fields = [{ key: 'status', value: 'active' }]
  const listed = models.body !== null && typeof models.body === 'object' && Array.isArray(models.body.data)
    ? models.body.data.length
    : undefined
  if (listed !== undefined) fields.push({ key: 'modelCount', value: String(listed) })
  try {
    const info = await fetchJson('https://api.x.ai/v1/api-key', { headers })
    const body = info.body !== null && typeof info.body === 'object' ? info.body : {}
    if (info.ok && typeof body.name === 'string' && body.name.length > 0) fields.push({ key: 'keyName', value: body.name })
  } catch {
    // The key name is decoration; the models call already decided usability.
  }
  return { fields, meters: [] }
})

/** ChatGPT subscription quota: the Codex usage endpoint supplies the rolling and weekly windows. */
BALANCE_ADAPTERS.set(CHATGPT_PROVIDER, async ({ key, ctx, account }) => {
  const billing = await queryChatGptUsage(key, ctx, account?.ref)
  const fields = billing.plan === undefined ? [] : [{ key: 'plan', value: billing.plan }]
  return { fields, meters: billing.meters }
})

/** Google account quota: Code Assist reports remaining fractions per Gemini model. */
BALANCE_ADAPTERS.set(GEMINI_PROVIDER, async ({ key, ctx, account }) => {
  const billing = await queryGeminiQuota(key, ctx, account?.ref)
  const fields = billing.plan === undefined ? [] : [{ key: 'plan', value: billing.plan }]
  return { fields, meters: billing.meters }
})

/** Google AI Plan subscription quota: official `agy usage --json`, no API key required. */
BALANCE_ADAPTERS.set(GOOGLE_AGENT_PROVIDER, async ({ account }) => queryGoogleUsage(undefined, account?.ref))

BALANCE_ADAPTERS.set('grok-build', async () => {
  throw new Error("grok usage: this CLI route cannot read the plan limit; retained the last cached reading")
})
for (const agentId of EXTERNAL_AGENT_IDS) {
  BALANCE_ADAPTERS.set(agentId, async () => {
    throw new Error(`${agentId} usage: this CLI route cannot read the plan limit; local prompt/token accounting remains active`)
  })
}

/** Agent adapters authenticate through their own official CLI, not a stored key. */
const KEYLESS_BALANCE_KINDS = new Set([GOOGLE_AGENT_PROVIDER, 'grok-build', ...EXTERNAL_AGENT_IDS])

/**
 * Balance adapters inferred from a route id when the provider entry predates the
 * `balanceKind` field (or omits it). An explicit configured kind always wins.
 */
const BALANCE_KIND_BY_ROUTE = new Map([
  ['opencode-go', 'opencode-zen'],
  ['opencode', 'opencode-zen'],
  ['deepseek', 'deepseek'],
  ['openrouter', 'openrouter'],
  ['xai', 'xai'],
  ['chatgpt', 'chatgpt'],
  [GEMINI_PROVIDER, GEMINI_PROVIDER],
])

/**
 * The balance adapter a provider uses: its configured `balanceKind`, else one
 * inferred from the route id, else none.
 *
 * @param {object|undefined} provider - one `providers[]` entry.
 * @returns {string} an adapter name, or `''` when the provider has no probe.
 */
function balanceKindFor(provider) {
  const configured = typeof provider?.balanceKind === 'string' ? provider.balanceKind.trim() : ''
  if (configured.length > 0) return configured
  return BALANCE_KIND_BY_ROUTE.get(provider?.id) ?? ''
}

/**
 * Fetch one provider's balance/quota payload.
 *
 * @param {{key: string, provider: object, account: object}} input - credential value and route facts.
 * @returns {Promise<{fields: {key: string, value: string}[], meters?: object[]}>} the rendered fields
 *   and the structured gauges the page draws as progress bars.
 */
async function probeProviderBalance(input) {
  const adapter = BALANCE_ADAPTERS.get(balanceKindFor(input.provider))
  if (adapter === undefined) throw new Error(`no balance probe for route "${input.provider?.id ?? ''}"`)
  return adapter(input)
}

/** How stale a balance snapshot may get before a read refreshes it in the background. */
const BALANCE_STALE_MS = 5 * 60_000
/**
 * Version of the balance shape this Host writes. A stored entry from an older
 * shape (for example one parsed before the Grok weekly window existed) is probed
 * again instead of being trusted for the whole staleness window.
 */
const BALANCE_SHAPE_VERSION = 2
/**
 * The last successful reading a failed refresh may keep showing. Meters and
 * fields are copied forward only when they belong to this route kind and the
 * current shape version; the failure stays explicit through `ok: false` and
 * `stale: true`, so the page can mark the probe unavailable without blanking
 * the quota row.
 */
function cachedBalanceReading(previous, kind) {
  if (previous === null || typeof previous !== 'object') return undefined
  if (previous.kind !== kind || previous.version !== BALANCE_SHAPE_VERSION) return undefined
  if (previous.ok !== true && previous.stale !== true) return undefined
  const lastOkAt = typeof previous.lastOkAt === 'number' && Number.isFinite(previous.lastOkAt)
    ? previous.lastOkAt
    : previous.ok === true && typeof previous.fetchedAt === 'number' && Number.isFinite(previous.fetchedAt)
      ? previous.fetchedAt
      : undefined
  return {
    fields: Array.isArray(previous.fields) ? previous.fields : [],
    meters: Array.isArray(previous.meters) ? previous.meters : [],
    ...(lastOkAt === undefined ? {} : { lastOkAt }),
  }
}

/** A failed probe keeps the previous good reading, clearly marked stale. */
function failedBalanceRecord(kind, previous, error) {
  const cached = cachedBalanceReading(previous, kind)
  return {
    kind,
    ok: false,
    version: BALANCE_SHAPE_VERSION,
    fetchedAt: Date.now(),
    fields: cached === undefined ? [] : cached.fields,
    meters: cached === undefined ? [] : cached.meters,
    error: String(error ?? '').slice(0, 300),
    ...(cached === undefined ? {} : { stale: true, ...(cached.lastOkAt === undefined ? {} : { lastOkAt: cached.lastOkAt }) }),
  }
}
/** When the last probe round finished. */
let lastBalanceProbeAt = 0
/** Retry a failed round sooner than the normal five-minute staleness window. */
let lastBalanceProbeFailed = false
const BALANCE_RETRY_MS = 30_000
/** Whether a background probe round is already running. */
let balanceProbeRunning = false
/** Request failures that a quota probe can independently disprove. */
const QUOTA_FAILURE_CODES = new Set(['QUOTA', 'RATE_LIMIT', 'RATE_LIMITED'])

/**
 * Whether one successful probe carries positive evidence that no quota window
 * is throttled. Missing windows or an unrecognized status are not evidence.
 * @param {object} outcome - freshly stored or freshly produced probe outcome.
 * @returns {boolean} true only for complete, healthy quota evidence.
 */
function probeShowsQuotaRecovery(outcome) {
  if (outcome?.ok !== true || outcome.stale === true) return false
  const meters = Array.isArray(outcome.meters) ? outcome.meters : []
  if (meters.length > 0) {
    for (const meter of meters) {
      if (meter === null || typeof meter !== 'object') return false
      const status = typeof meter.status === 'string' ? meter.status.trim().toLowerCase() : ''
      if (status.length > 0 && status !== 'ok') return false
      const percent = typeof meter.percent === 'number' && Number.isFinite(meter.percent) ? meter.percent : undefined
      if (percent !== undefined) {
        if (percent < 0 || percent >= 100) return false
      } else if (status !== 'ok') {
        return false
      }
    }
    return true
  }
  // These adapters have no window meters, but a successful answer from their
  // availability/balance endpoint is still positive proof of service.
  const fields = Array.isArray(outcome.fields) ? outcome.fields : []
  const field = (key) => fields.find((entry) => entry?.key === key)?.value
  if (outcome.kind === 'xai') return field('status') === 'active'
  if (outcome.kind === 'deepseek') {
    const balance = Number.parseFloat(String(field('balance') ?? ''))
    return field('status') !== 'unavailable' && Number.isFinite(balance) && balance > 0
  }
  return false
}

/**
 * Clear a quota/rate-limit marker only when a probe started after that failure
 * and now proves the service recovered. A newer concurrent failure, a failed
 * probe, missing quota data, or a credential error keeps its marker.
 * @param {string} providerId - managed route id.
 * @param {string} ref - account credential reference.
 * @param {number} startedAt - epoch ms when this probe began.
 * @param {object} outcome - successful balance probe outcome.
 * @returns {boolean} whether a marker was cleared.
 */
function clearRecoveredQuotaError(providerId, ref, startedAt, outcome) {
  if (!probeShowsQuotaRecovery(outcome)) return false
  const row = usage.accounts[usageKey(providerId, ref)]
  const error = row?.lastError
  if (row === undefined || error === null || typeof error !== 'object') return false
  const code = typeof error.code === 'string' ? error.code.trim().toUpperCase() : ''
  if (!QUOTA_FAILURE_CODES.has(code)) return false
  // Equal timestamps are ambiguous: the request may have failed after this
  // probe began within the same clock tick. Keep it for a later probe.
  if (Number(error.at) >= startedAt) return false
  row.lastError = null
  usageDirty = true
  return true
}

/**
 * Validate one account's stored key by running its provider probe.
 *
 * Catalogue-backed discovery never calls the provider, so it cannot tell a good
 * key from a rejected one; this path performs the real request and records the
 * outcome in the balance snapshot, which the page then renders.
 *
 * @param {object} ctx - plugin context.
 * @param {object} config - this plugin's configuration.
 * @param {string} providerId - provider route id.
 * @param {string|undefined} ref - credential reference; omitted picks the current one.
 * @returns {Promise<object>} `{ supported, ok, ref?, error?, reason? }`.
 */
async function testAccountKey(ctx, config, providerId, ref) {
  const provider = configuredProviders(config).find((candidate) => candidate.id === providerId)
  if (provider === undefined) return { supported: false, reason: 'unknown-provider' }
  const accounts = (Array.isArray(provider.accounts) ? provider.accounts : [])
    .filter((candidate) => typeof candidate?.ref === 'string' && candidate.ref.length > 0)
  const wanted = ref ?? currentRef(ctx, provider)
  const account = accounts.find((candidate) => candidate.ref === wanted) ?? accounts[0]
  if (account === undefined) return { supported: false, reason: 'unknown-account' }
  const kind = balanceKindFor(provider)
  if (!BALANCE_ADAPTERS.has(kind)) return { supported: false, reason: 'no-probe', kind }

  const key = usageKey(provider.id, account.ref)
  const startedAt = Date.now()
  const record = (ok, fields, meters, error) => {
    const outcome = ok
      ? { kind, ok: true, version: BALANCE_SHAPE_VERSION, fetchedAt: Date.now(), fields, meters, error }
      : failedBalanceRecord(kind, usage.balances[key], error)
    usage.balances[key] = outcome
    if (ok) clearRecoveredQuotaError(provider.id, account.ref, startedAt, outcome)
    usageDirty = true
    saveUsage()
  }
  const credentials = optionalService(ctx, 'credentials')
  let value = ''
  try {
    const resolved = typeof credentials?.resolve === 'function' ? await credentials.resolve(account.ref) : undefined
    value = typeof resolved?.value === 'string' ? resolved.value : ''
  } catch {
    value = ''
  }
  if (value.length === 0) {
    const error = `credential "${account.ref}" is not configured`
    record(false, [], [], error)
    return { supported: true, ok: false, ref: account.ref, error }
  }
  try {
    const result = await probeProviderBalance({ key: value, provider, account, ctx })
    record(true, result.fields ?? [], result.meters ?? [], undefined)
    return { supported: true, ok: true, ref: account.ref }
  } catch (error) {
    const message = messageOf(error).slice(0, 300)
    record(false, [], [], message)
    return { supported: true, ok: false, ref: account.ref, error: message }
  }
}

/**
 * Refresh balances in the background when the snapshot is old, so the header
 * pill stays current without the page asking: the read answers immediately with
 * what is cached and the refresh lands on the next poll.
 *
 * @param {object} ctx - plugin context.
 * @param {object} config - this plugin's configuration.
 */
/**
 * Whether some configured account has no balance entry yet. A provider added
 * after the last probe round (a fresh OAuth sign-in, say) must not wait out the
 * staleness window before it can show a quota.
 */
function hasUnprobedAccount(config) {
  for (const provider of usageProviders(config)) {
    if (!BALANCE_ADAPTERS.has(balanceKindFor(provider))) continue
    for (const account of Array.isArray(provider.accounts) ? provider.accounts : []) {
      if (typeof account?.ref !== 'string' || account.ref.length === 0) continue
      const entry = usage.balances[usageKey(provider.id, account.ref)]
      if (entry === undefined || entry.version !== BALANCE_SHAPE_VERSION) return true
    }
  }
  return false
}

function maybeRefreshBalances(ctx, config) {
  if (balanceProbeRunning) return undefined
  const missing = hasUnprobedAccount(config)
  // A missing (or outdated) entry means the provider, the account or this Host's
  // parsing is new; staleness alone must not hide a quota for five minutes.
  const wait = lastBalanceProbeFailed ? BALANCE_RETRY_MS : BALANCE_STALE_MS
  if (Date.now() - lastBalanceProbeAt < wait && !missing) return undefined
  balanceProbeRunning = true
  const round = refreshBalances(ctx, config)
    .then(() => {
      lastBalanceProbeAt = Date.now()
      saveUsage()
    })
    .catch((error) => warn(ctx, 'balance probe failed', error))
    .finally(() => { balanceProbeRunning = false })
  // Only a repair is worth waiting for; a plain staleness refresh stays in the
  // background so the snapshot answers immediately.
  return missing ? round : undefined
}

/**
 * Refresh every configured account's balance snapshot, tolerating individual
 * failures so one unreachable console never blanks the whole page.
 *
 * @param {object} ctx - plugin context (reads the credential service).
 * @param {object} config - this plugin's configuration.
 * @returns {Promise<number>} how many probes ran.
 */
async function refreshBalances(ctx, config) {
  const credentials = optionalService(ctx, 'credentials')
  let probed = 0
  lastBalanceProbeFailed = false
  for (const provider of usageProviders(config)) {
    const kind = balanceKindFor(provider)
    if (!BALANCE_ADAPTERS.has(kind)) continue
    for (const account of Array.isArray(provider.accounts) ? provider.accounts : []) {
      if (typeof account?.ref !== 'string' || account.ref.length === 0) continue
      const key = usageKey(provider.id, account.ref)
      const startedAt = Date.now()
      let outcome
      try {
        let value = ''
        if (!KEYLESS_BALANCE_KINDS.has(kind)) {
          const resolved = credentials !== undefined && typeof credentials.resolve === 'function'
            ? await credentials.resolve(account.ref)
            : undefined
          value = typeof resolved?.value === 'string' ? resolved.value : ''
          if (value.length === 0) throw new Error(`credential "${account.ref}" is not configured`)
        }
        const result = await probeProviderBalance({ key: value, provider, account, ctx })
        outcome = { kind, ok: true, version: BALANCE_SHAPE_VERSION, fetchedAt: Date.now(), fields: result.fields ?? [], meters: result.meters ?? [], error: undefined }
      } catch (error) {
        lastBalanceProbeFailed = true
        outcome = failedBalanceRecord(kind, usage.balances[key], messageOf(error))
      }
      usage.balances[key] = outcome
      if (outcome.ok) clearRecoveredQuotaError(provider.id, account.ref, startedAt, outcome)
      probed += 1
    }
  }
  usageDirty = true
  lastBalanceProbeAt = Date.now()
  return probed
}

/**
 * Display-name corrections for models already described by the installed
 * pi-ai catalog. The app bundles a static catalog, so a provider listing can
 * rename a model before the next app release refreshes its display name.
 * `from` is the bundled name our earlier profiles inherited; a different
 * existing override is a user customization and is kept.
 */
const CATALOG_MODEL_NAME_UPDATES = Object.freeze({
  'opencode-go': Object.freeze({
    'deepseek-v4.1-flash': Object.freeze({ from: 'DeepSeek V4.1 Flash 1017', name: 'DeepSeek V4.1 Flash 1214' }),
  }),
})

/**
 * The `modelOverrides` fields a catalog route still needs for current names.
 * Custom model lists replace the installed catalog, so they receive none.
 * @param {object} provider - one providers[] entry.
 * @param {object|undefined} profile - the route's existing profile, if any.
 * @returns {object} model id to display-name override.
 */
function catalogNameOverridesFor(provider, profile) {
  if (provider?.catalog === false || Array.isArray(profile?.models) && profile.models.length > 0) return {}
  const updates = CATALOG_MODEL_NAME_UPDATES[provider?.id]
  if (updates === undefined) return {}
  const current = profile?.modelOverrides !== null && typeof profile?.modelOverrides === 'object'
    ? profile.modelOverrides
    : {}
  const needed = {}
  for (const [id, update] of Object.entries(updates)) {
    const existing = current[id]
    if (existing !== null && typeof existing === 'object' && 'name' in existing
      && existing.name !== update.from && existing.name !== update.name) continue
    if (existing?.name === update.name) continue
    needed[id] = { ...(existing !== null && typeof existing === 'object' ? existing : {}), name: update.name }
  }
  return needed
}

/**
 * The pi-ai profile a page-managed provider materializes as.
 *
 * A catalog route needs only its credential reference - pi-ai fills endpoint,
 * protocol and model catalog. A hand-declared route spells all three out, and
 * only the fields its provider entry actually carries are emitted.
 *
 * @param {object} provider - one providers[] entry.
 * @param {string} ref - credential reference of the account to serve.
 * @returns {object} the route profile written into llm-pi-ai.
 */
function routeProfileForProvider(provider, ref) {
  const profile = { apiKeyEnv: ref }
  if (typeof provider?.name === 'string' && provider.name.length > 0) profile.displayName = provider.name
  const catalogNames = catalogNameOverridesFor(provider, undefined)
  if (Object.keys(catalogNames).length > 0) profile.modelOverrides = catalogNames
  if (provider?.catalog === false) {
    if (typeof provider.api === 'string' && provider.api.length > 0) profile.api = provider.api
    if (typeof provider.baseURL === 'string' && provider.baseURL.length > 0) profile.baseURL = provider.baseURL
    if (Array.isArray(provider.models) && provider.models.length > 0) {
      profile.models = provider.models.filter((model) => typeof model?.id === 'string' && model.id.length > 0)
    }
  }
  return profile
}

/**
 * The account a provider should serve when its route has to be (re)created:
 * the first account whose last balance probe succeeded, else the first account
 * that has a reference. Balance success is the only health signal this Host
 * already holds, so a working account wins over a listed-but-refused one.
 *
 * @param {object} provider - one providers[] entry.
 * @returns {{ id: string, label: string, ref: string }|undefined} the account, if any.
 */
function preferredAccount(provider) {
  const accounts = Array.isArray(provider?.accounts) ? provider.accounts : []
  const usable = accounts.filter((account) => typeof account?.ref === 'string' && account.ref.length > 0)
  for (const account of usable) {
    const balance = usage.balances[usageKey(provider.id, account.ref)]
    if (balance !== undefined && balance.ok === true) return account
  }
  return usable[0]
}

/** Whether the credential service says one reference currently resolves to a value. */
async function refResolves(ctx, ref) {
  const credentials = optionalService(ctx, 'credentials')
  if (typeof credentials?.describe !== 'function') return true
  try {
    const info = await credentials.describe(ref)
    return info === undefined || info.configured !== false
  } catch {
    return true
  }
}

/**
 * Ensure every managed provider with at least one usable account has a live
 * llm-pi-ai route pointing at one of its references.
 *
 * Rules, in order: a missing route is created from the provider entry; an
 * existing route without apiKeyEnv is pointed at the preferred account; a route
 * whose reference no longer resolves is repointed. A healthy route is never
 * touched, so manual edits to models, headers or field order survive.
 *
 * @param {object} ctx - plugin context.
 * @param {object} config - this plugin's configuration.
 * @returns {Promise<number>} how many routes were created or repointed.
 */
async function ensureManagedRoutes(ctx, config) {
  const editor = optionalService(ctx, 'configEditor')
  if (typeof editor?.edit !== 'function' || typeof editor?.entries !== 'function') return 0
  const entry = editor.entries().find((row) => row?.options?.id === PI_AI_ENTRY_ID)
  if (entry === undefined) return 0

  const repairs = []
  for (const provider of configuredProviders(config)) {
    // This provider is served by our own adapter, so it must not gain a
    // pi-ai route: registering both would be a DUPLICATE_ADAPTER conflict.
    if (provider.id === CHATGPT_PROVIDER || provider.id === GEMINI_PROVIDER) continue
    const accounts = (Array.isArray(provider.accounts) ? provider.accounts : [])
      .filter((account) => typeof account?.ref === 'string' && account.ref.length > 0)
    if (accounts.length === 0) continue
    // A hand-declared provider saved without model IDs is a deliberate draft:
    // llm-pi-ai strict validation refuses a custom route that resolves no
    // models, so do not attempt to recreate one until models are added.
    if (provider.catalog === false && (!Array.isArray(provider.models) || provider.models.length === 0)) continue
    const route = currentRouteProfile(entry.options?.config, provider)
    const ref = typeof route?.apiKeyEnv === 'string' && route.apiKeyEnv.length > 0 ? route.apiKeyEnv : undefined
    if (route === undefined) {
      const account = restoreAccount(provider)
      if (account !== undefined) repairs.push({ provider, action: 'create', ref: account.ref })
      continue
    }
    if (ref === undefined) {
      const account = restoreAccount(provider)
      if (account !== undefined) repairs.push({ provider, action: 'point', ref: account.ref })
      continue
    }
    if (await refResolves(ctx, ref)) {
      lastRefByProvider.set(provider.id, ref)
      const unlabelled = typeof provider.name === 'string' && provider.name.length > 0
        && (typeof route.displayName !== 'string' || route.displayName.length === 0)
      const catalogNames = catalogNameOverridesFor(provider, route)
      if (unlabelled || Object.keys(catalogNames).length > 0) {
        repairs.push({ provider, action: unlabelled ? 'label' : 'catalog-names', ref, catalogNames })
      }
      continue
    }
    const account = restoreAccount(provider) ?? accounts[0]
    if (account.ref !== ref) {
      repairs.push({ provider, action: 'repoint', ref: account.ref, catalogNames: catalogNameOverridesFor(provider, route) })
    }
  }
  if (repairs.length === 0) return 0

  await editor.edit(entry, (current) => {
    const providers = current !== null && typeof current === 'object'
      && current.providers !== null && typeof current.providers === 'object'
      ? current.providers
      : {}
    const next = { ...providers }
    for (const { provider, action, ref, catalogNames } of repairs) {
      if (action === 'create') {
        next[provider.id] = routeProfileForProvider(provider, ref)
        continue
      }
      const profile = providers[provider.id] !== null && typeof providers[provider.id] === 'object'
        ? providers[provider.id]
        : {}
      const labeled = typeof provider.name === 'string' && provider.name.length > 0
        && (typeof profile.displayName !== 'string' || profile.displayName.length === 0)
        ? { displayName: provider.name }
        : {}
      const names = catalogNames !== undefined && Object.keys(catalogNames).length > 0
        ? { modelOverrides: { ...(profile.modelOverrides !== null && typeof profile.modelOverrides === 'object' ? profile.modelOverrides : {}), ...catalogNames } }
        : {}
      next[provider.id] = action === 'label'
        ? { ...profile, ...labeled, ...names }
        : { ...profile, ...labeled, ...names, apiKeyEnv: ref }
    }
    return { ...current, providers: next }
  })
  for (const { provider, ref } of repairs) lastRefByProvider.set(provider.id, ref)
  ctx.logger?.warn?.('provider-accounts: repaired ' + repairs.length + ' llm-pi-ai route(s): '
    + repairs.map(({ provider, action, ref }) => provider.id + ' ' + action + ' -> ' + ref).join(', '))
  return repairs.length
}
// ---------------------------------------------------------------------------
// Account failover
// ---------------------------------------------------------------------------

/**
 * Point the route at its next untried account.
 *
 * The route's current `apiKeyEnv` names the attempt that just failed. Accounts
 * are scanned in list order after it, wrapping around, skipping every reference
 * already in `tried`. The chosen reference is written into the `llm-pi-ai` entry
 * through `configEditor.edit`, which persists the profile patch and resolves
 * after Loader reconciliation, so the following retry resolves the new key.
 *
 * @param {object} ctx - plugin context.
 * @param {object} provider - the provider whose call failed.
 * @param {Set<string>} tried - credential references already attempted for this request.
 * @param {number} maxHops - maximum account switches allowed for this request.
 * @param {object|undefined} failure - the terminal failure that triggered the hop.
 * @returns {Promise<object|undefined>} the switched-to account, or `undefined` when no hop is possible.
 */
async function switchAccount(ctx, provider, tried, maxHops, failure) {
  const accounts = (Array.isArray(provider?.accounts) ? provider.accounts : [])
    .filter((account) => typeof account?.ref === 'string' && account.ref.length > 0)
  if (accounts.length < 2) return undefined

  const editor = optionalService(ctx, 'configEditor')
  if (typeof editor?.edit !== 'function' || typeof editor?.entries !== 'function') return undefined
  const entry = editor.entries().find((row) => row?.options?.id === PI_AI_ENTRY_ID)
  if (entry === undefined) return undefined

  // The live route profile names the account this attempt used. Falling back to
  // the head of the list keeps the scan moving when the route has no apiKeyEnv
  // yet (custom route, first use).
  const route = currentRouteProfile(entry.options?.config, provider)
  const currentRefValue = typeof route?.apiKeyEnv === 'string' && route.apiKeyEnv.length > 0
    ? route.apiKeyEnv
    : accounts[0].ref

  // Each attempt contributes exactly one reference and `maxHops` counts
  // switches, so a budget of N allows N switches after the original attempt.
  tried.add(currentRefValue)
  if (tried.size > maxHops) return undefined

  const start = accounts.findIndex((account) => account.ref === currentRefValue)
  let candidate
  for (let step = 1; step <= accounts.length && candidate === undefined; step += 1) {
    // `start` may be -1 when the route points at a reference that is not a
    // stored account; the first probe then lands on accounts[0].
    const account = accounts[(start + step) % accounts.length]
    if (!tried.has(account.ref)) candidate = account
  }
  if (candidate === undefined) return undefined

  await editor.edit(entry, (current) => {
    const providers = current !== null && typeof current === 'object'
      && current.providers !== null && typeof current.providers === 'object'
      ? current.providers
      : {}
    const profile = providers[provider.id] !== null && typeof providers[provider.id] === 'object'
      ? providers[provider.id]
      : {}
    return { ...current, providers: { ...providers, [provider.id]: { ...profile, apiKeyEnv: candidate.ref } } }
  })
  recordSwitch(provider.id, currentRefValue, candidate.ref, failure)
  return candidate
}

/** Whether one terminal chunk is a failure this policy wants to retry. */
function isRetryableFinish(chunk, policy) {
  if (chunk?.type !== 'finish' || chunk.reason?.kind !== 'error') return false
  const code = chunk.reason.failure?.code
  return typeof code === 'string' && policy.codes.has(code)
}

/**
 * Wrap one model call in the account failover loop.
 *
 * The first attempt consumes the downstream `next()` stream. On a retryable
 * terminal failure before any content chunk, the route is switched to the next
 * untried account and the call is re-issued through `ctx.llm.stream`. The retry
 * carries {@link FAILOVER_STATE} so any other listener forwards it directly and
 * this loop, not a nested one, decides further hops. Exhausted hops yield the
 * original failure unchanged; successful calls are a chunk-for-chunk
 * pass-through. `for await` closes the upstream iterator when the consumer
 * returns or throws.
 *
 * @param {object} ctx - plugin context.
 * @param {object} provider - the provider named by the request.
 * @param {{ codes: Set<string>, maxHops: number }} policy - live failover policy.
 * @param {object} options - the original generate options, treated as immutable.
 * @param {() => AsyncIterable<object>} next - downstream `llm/stream` chain.
 * @returns {AsyncIterable<object>} the chunk stream.
 */
function failoverStream(ctx, provider, policy, options, next) {
  return (async function* failover() {
    const carried = options?.[FAILOVER_STATE]
    const tried = carried instanceof Set ? carried : new Set()
    let attempt = next

    for (;;) {
      let emittedContent = false
      let terminal

      for await (const chunk of attempt()) {
        if (chunk !== null && typeof chunk === 'object' && CONTENT_CHUNKS.has(chunk.type)) {
          emittedContent = true
        }
        // `finish` is terminal: decide about it before the caller observes it,
        // and never forward chunks that follow it.
        if (chunk?.type === 'finish') {
          terminal = chunk
          break
        }
        yield chunk
      }

      if (terminal === undefined) return

      if (!emittedContent && options?.signal?.aborted !== true && isRetryableFinish(terminal, policy)) {
        try {
          const failure = terminal.reason?.failure
          const account = await switchAccount(ctx, provider, tried, policy.maxHops, failure)
          if (account !== undefined) {
            const retryStream = ctx.llm.stream({ ...options, [FAILOVER_STATE]: tried })
            attempt = () => retryStream
            continue
          }
        } catch (error) {
          // A failed switch (concurrent edit, Loader refusal, …) must surface as
          // the model error the caller expected, not as a plugin crash.
          warn(ctx, 'account switch failed, forwarding the model error', error)
        }
      }

      yield terminal
      return
    }
  })()
}

/**
 * Wrap one model call in the usage ledger.
 *
 * Registered *inside* the failover listener (Cordis runs the first-registered
 * waterfall listener outermost), so it observes every attempt — including the
 * failure the outer loop is about to retry — and attributes it to the account
 * the route resolved for that attempt.
 *
 * @param {object} provider - the provider named by the request.
 * @param {string} ref - the credential reference this attempt resolves.
 * @param {() => AsyncIterable<object>} next - downstream `llm/stream` chain.
 * @returns {AsyncIterable<object>} the unchanged chunk stream.
 */
function usageStream(provider, ref, next, model) {
  return (async function* accounting() {
    const modelId = normalizeModelId(model)
    let tokenUsage
    let failure
    let completed = false
    incrementInFlight(provider.id, ref)
    try {
      recordAttempt(provider.id, ref, modelId)
      for await (const chunk of next()) {
        if (chunk !== null && typeof chunk === 'object') {
          if (chunk.type === 'usage' && chunk.usage !== undefined) tokenUsage = chunk.usage
          else if (chunk.type === 'finish') {
            if (chunk.reason?.kind === 'error') failure = chunk.reason.failure
            else completed = true
          }
        }
        yield chunk
      }
    } finally {
      // The failure wrapper breaks at the terminal chunk, which closes this
      // iterator: only a finally block can still account the attempt.
      try { recordOutcome(provider.id, ref, tokenUsage, failure, completed, modelId) }
      finally { decrementInFlight(provider.id, ref) }
    }
  })()
}

/** JSON response for the page's exact Fetch routes. */
function jsonResponse(value) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

/** Resolved native model limits used by the settings-time compaction budget check. */
export function modelLimitsFromInfo(provider, model, info) {
  const contextWindow = info?.context?.contextWindow
  if (!Number.isSafeInteger(contextWindow) || contextWindow <= 0) return undefined
  const reportedOutput = info?.defaultMaxTokens
  const reservedOutputTokens = Number.isSafeInteger(reportedOutput) && reportedOutput > 0 ? Math.min(reportedOutput, contextWindow) : 0
  return {
    provider,
    model,
    contextWindow,
    reservedOutputTokens,
    inputCapacityTokens: Math.max(0, contextWindow - reservedOutputTokens),
  }
}

/**
 * Rewrite a policy saved by the retired token/mode editor into the percentage-only shape.
 * Numeric budgets cannot be converted into percentages and are intentionally dropped.
 */
async function migrateLegacyCompactionPolicy(ctx) {
  const editor = optionalService(ctx, 'configEditor')
  if (typeof editor?.edit !== 'function' || typeof editor.entries !== 'function') return false
  const entry = editor.entries().find(row =>
    (row?.options?.id === 'provider-accounts' || row?.options?.id === 'include:provider-accounts')
    && row?.options?.config?.compaction !== null
    && typeof row?.options?.config?.compaction === 'object')
  if (!entry || !hasLegacyCompactionFields(entry.options.config.compaction)) return false
  let migrated = false
  await editor.edit(entry, current => {
    const raw = current?.compaction
    if (!hasLegacyCompactionFields(raw)) return current
    const policy = normalizeCompaction(raw)
    migrated = true
    return {
      ...current,
      compaction: {
        configured: raw.configured === true,
        thresholdPercent: policy.thresholdPercent,
        providerOverrides: policy.providerOverrides,
        agentProviderOverrideEnabled: normalizeExternalAgentOverrideEnabled(raw.agentProviderOverrideEnabled),
        agentProviderOverrides: normalizeAgentProviderOverrides(raw.agentProviderOverrides),
      },
    }
  })
  return migrated
}

/**
 * Plugin entry point.
 *
 * Registers the config schema, opts out of the auto-generated settings page,
 * installs the usage ledger with its two read routes, and installs the failover
 * listener. Every configuration read happens per request through the volatile
 * references, so page edits and the failover toggle take effect without
 * reloading the plugin.
 *
 * @param {object} ctx - plugin context.
 * @param {object} config - validated {@link Config} value holding volatile references.
 */
export function apply(ctx, config) {
  bindExternalCompactionPolicy(config.compaction)
  ctx.on('loader/volatile-update', (paths) => {
    if (Array.isArray(paths) && paths.some(path => Array.isArray(path) && path[0] === 'compaction')) {
      notifyExternalCompactionChanged()
    }
  })
  installHandoffTitles(ctx, (message, error) => warn(ctx, message, error))
  installHandoffPermissions(ctx, (message, error) => warn(ctx, message, error))
  const disposeUsageHooks = installUsageHooks({
    attempt: recordAttempt,
    outcome: (providerId, ref, outcome) => recordOutcome(
      providerId,
      ref,
      outcome?.usage ?? null,
      outcome?.failure ?? null,
      outcome?.completed === true,
      outcome?.model,
    ),
  })
  // Release the module-level hooks when this plugin instance unloads so a
  // crashed/reloaded instance cannot keep forwarding into a stale ledger.
  if (typeof ctx.effect === 'function') ctx.effect(() => disposeUsageHooks, 'provider-accounts: usage hooks')
  const providers = configuredProviders(config)
  const accountCount = providers.reduce(
    (total, provider) => total + (Array.isArray(provider.accounts) ? provider.accounts.length : 0),
    0,
  )
  ctx.logger?.info?.(
    `provider-accounts: ${providers.length} provider(s), ${accountCount} account(s); `
    + `automatic failover ${failoverPolicy(config).enabled ? 'enabled' : 'disabled'}`,
  )

  ctx.inject(['configEditor'], (child) => {
    let timer
    let attempts = 0
    let disposed = false
    const attempt = () => {
      timer = scheduleOutsideHotReload(child, async () => {
        if (disposed) return
        try {
          if (await migrateLegacyCompactionPolicy(child)) return
          await retireModelProviderEntries(child, config)
          await projectGoogleAcp(child, undefined, config.compaction)
          await projectExternalAgentsAcp(child)
        } catch (error) {
          if (!disposed && /HMR transactions cannot be nested/i.test(String(error?.message ?? error)) && attempts < 20) {
            attempts += 1
            attempt()
            return
          }
          warn(ctx, 'retired model provider settings cleanup failed', error)
        }
      }, attempts === 0 ? 250 : 1000)
    }
    attempt()
    child.effect(() => () => {
      disposed = true
      clearTimeout(timer)
    }, 'provider-accounts: retired model settings cleanup')
  })

  ctx.effect(() => installCompaction(ctx, config, (message, error) => {
    warn(ctx, `automatic compaction thresholds: ${message}`, error)
  }), 'provider-accounts: automatic compaction thresholds')

  loadUsage()
  drainAcpUsageEvents()
  ctx.effect(() => {
    const timer = setInterval(() => {
      if (drainAcpUsageEvents() > 0) saveUsage()
    }, ACP_USAGE_POLL_MS)
    timer.unref?.()
    return () => {
      clearInterval(timer)
      saveUsage()
    }
  }, 'provider-accounts: ACP usage inbox')
  ctx.effect(() => {
    const timer = setInterval(saveUsage, USAGE_FLUSH_MS)
    timer.unref?.()
    return () => {
      clearInterval(timer)
      saveUsage()
    }
  }, 'provider-accounts: usage ledger flush')

  // Self-healing routes: the page owns the provider list, so the routes it names
  // must exist even if another surface removed one. Adapter updates signal that
  // the route set changed; our own config changes arrive as volatile updates.
  // Repairs are debounced and a healthy route is left untouched, so the loop
  // settles after one pass.
  let reconcileTimer = null
  let reconcileRunning = false
  const runReconcile = () => {
    if (reconcileRunning) {
      reconcileTimer = setTimeout(runReconcile, 200)
      return
    }
    reconcileRunning = true
    void ensureManagedRoutes(ctx, config)
      .catch((error) => warn(ctx, 'route repair failed', error))
      .finally(() => { reconcileRunning = false })
  }
  const scheduleReconcile = () => {
    if (reconcileTimer !== null) return
    reconcileTimer = setTimeout(() => {
      reconcileTimer = null
      runReconcile()
    }, 150)
  }
  ctx.effect(() => () => {
    if (reconcileTimer !== null) clearTimeout(reconcileTimer)
    reconcileTimer = null
  }, 'provider-accounts: route repair timer')
  // Native ChatGPT subscription: OAuth device login and the Codex backend are
  // also owned by this plugin, so no llm-pi-ai route is created for it.
  ctx.effect(() => {
    try {
      return ctx.llm.registerAdapter([CHATGPT_PROVIDER], bindChatGptAdapter(createChatGptAdapter(), ctx, (sessionId) => balancedOAuthRef(config, CHATGPT_PROVIDER, CHATGPT_REF, sessionId)))
    } catch (error) {
      warn(ctx, 'chatgpt adapter registration failed', error)
      return () => {}
    }
  }, 'provider-accounts: chatgpt adapter')


  ctx.inject(['connection'], (child) => {
    if (typeof child.connection?.fetch?.register !== 'function') return
    const route = (path, methods, handler) => child.effect(() => child.connection.fetch.register({
      path,
      methods,
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          return jsonResponse(await handler(request))
        } catch (error) {
          return jsonResponse({ ok: false, error: messageOf(error).slice(0, 300) })
        }
      },
    }))
    const body = async (request) => {
      try {
        const parsed = await request.json()
        return parsed !== null && typeof parsed === 'object' ? parsed : {}
      } catch {
        return {}
      }
    }
    route(MODEL_LIMITS_ROUTE, ['POST'], async (request) => {
      const input = await body(request)
      const provider = typeof input.provider === 'string' ? input.provider.trim() : ''
      const model = typeof input.model === 'string' ? input.model.trim() : ''
      if (provider.length === 0 || provider.length > 256 || model.length === 0 || model.length > 256) {
        return { ok: false, error: 'provider and model identifiers are required' }
      }
      try {
        if (typeof ctx.llm?.resolveModelInfo !== 'function') return { ok: true, resolved: false, error: 'model metadata is unavailable' }
        const info = await ctx.llm.resolveModelInfo(provider, model, AbortSignal.timeout(8_000))
        const limits = modelLimitsFromInfo(provider, model, info)
        if (limits === undefined) return { ok: true, resolved: false, error: 'the provider returned no context window for this model' }
        return { ok: true, resolved: true, ...limits }
      } catch (error) {
        return { ok: true, resolved: false, error: messageOf(error).slice(0, 300) }
      }
    })
    const chatgptRefPattern = /^CHATGPT_OAUTH(?:_\d+)?$/
    const geminiRefPattern = /^GEMINI_OAUTH(?:_\d+)?$/
    const oauthRef = (value, pattern, fallback) => {
      if (value === undefined || value === null || value === '') return fallback
      if (typeof value !== 'string' || !pattern.test(value)) throw new Error('invalid OAuth account reference')
      return value
    }
    const queryRef = (request, pattern, fallback) => {
      let value
      try { value = new URL(request.url).searchParams.get('ref') ?? undefined } catch { value = undefined }
      return oauthRef(value, pattern, fallback)
    }
    route(CHATGPT_ROUTE + '/start', ['POST'], async () => {
      const device = await startChatGptDevice()
      const browserOpened = openSystemBrowser(device?.verificationUriComplete ?? device?.verificationUri)
      return { ok: true, device: { ...device, browserOpened } }
    })
    route(CHATGPT_ROUTE + '/poll', ['POST'], async (request) => {
      const input = await body(request)
      const deviceCode = typeof input.deviceCode === 'string' ? input.deviceCode : ''
      if (deviceCode.length === 0) return { ok: false, error: 'missing deviceCode' }
      const ref = oauthRef(input.ref, chatgptRefPattern, CHATGPT_REF)
      const result = await pollChatGptDevice(ctx, deviceCode, ref)
      if (result?.status === 'authorized' || result?.status === 'ok') {
        const identity = result.tokens && typeof result.tokens === 'object' ? result.tokens : result
        const dup = await findDuplicateOAuthAccount(ctx, config, CHATGPT_PROVIDER, ref, identity, readChatGptTokens)
        if (dup) {
          await clearChatGptTokens(ctx, ref)
          const email = typeof result.email === 'string' ? result.email : (typeof identity?.email === 'string' ? identity.email : '')
          const message = duplicateMessage(email || dup.label)
          return {
            ok: true,
            status: 'duplicate',
            duplicate: true,
            code: 'ACCOUNT_ALREADY_EXISTS',
            email,
            existingRef: dup.ref,
            existingLabel: dup.label,
            message,
          }
        }
      }
      return { ok: true, ...result }
    })
    route(CHATGPT_ROUTE + '/status', ['GET'], async (request) => {
      const ref = queryRef(request, chatgptRefPattern, CHATGPT_REF)
      const tokens = await readChatGptTokens(ctx, ref)
      if (tokens === undefined) return { ok: true, signedIn: false }
      let active = tokens
      try { active = (await ensureChatGptTokens(ctx, ref)) ?? tokens } catch { /* report the stored identity; the next request retries refresh */ }
      let billing
      try { billing = chatgptBillingFromBundle(JSON.stringify(active)) } catch { billing = undefined }
      return {
        ok: true,
        signedIn: true,
        email: active.email,
        userId: active.userId,
        displayLabel: chatgptAccountIdentity(active),
        expiresAt: active.expiresAt,
        plan: billing?.plan,
      }
    })
    route(CHATGPT_ROUTE + '/probe', ['POST'], async (request) => {
      const input = await body(request)
      return { ok: true, probe: await probeChatGpt(ctx, oauthRef(input.ref, chatgptRefPattern, CHATGPT_REF)) }
    })
    route(CHATGPT_ROUTE + '/logout', ['POST'], async (request) => {
      const input = await body(request)
      await clearChatGptTokens(ctx, oauthRef(input.ref, chatgptRefPattern, CHATGPT_REF))
      return { ok: true }
    })
    route(GEMINI_ROUTE + '/start', ['POST'], async () => {
      const login = startGeminiLogin()
      const browserOpened = openSystemBrowser(login?.authUrl)
      return { ok: true, login: { ...login, browserOpened } }
    })
    route(GEMINI_ROUTE + '/complete', ['POST'], async (request) => {
      const input = await body(request)
      const ref = oauthRef(input.ref, geminiRefPattern, GEMINI_REF)
      try {
        let tokens = await completeGeminiLogin(ctx, input.flowId, input.code, ref)
        if (!tokens.email || !tokens.userId) tokens = await enrichGeminiIdentity(ctx, tokens, ref)
        const dup = await findDuplicateOAuthAccount(ctx, config, GEMINI_PROVIDER, ref, tokens, readGeminiTokens)
        if (dup) {
          await clearGeminiTokens(ctx, ref)
          const email = typeof tokens.email === 'string' ? tokens.email : ''
          const message = duplicateMessage(email || dup.label)
          return {
            ok: false,
            duplicate: true,
            code: 'ACCOUNT_ALREADY_EXISTS',
            email,
            existingRef: dup.ref,
            existingLabel: dup.label,
            error: message,
            message,
          }
        }
        return { ok: true, tokens: { email: tokens.email, userId: tokens.userId, expiresAt: tokens.expiresAt } }
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error).slice(0, 300) }
      }
    })
    route(GEMINI_ROUTE + '/status', ['GET'], async (request) => {
      const ref = queryRef(request, geminiRefPattern, GEMINI_REF)
      const tokens = await readGeminiTokens(ctx, ref)
      if (tokens === undefined) return { ok: true, signedIn: false }
      let active = tokens
      try { active = (await ensureGeminiTokens(ctx, ref)) ?? tokens } catch {}
      try { active = await enrichGeminiIdentity(ctx, active, ref) } catch {}
      return {
        ok: true,
        signedIn: true,
        email: active.email,
        userId: active.userId,
        displayLabel: geminiAccountIdentity(active),
        expiresAt: active.expiresAt,
        plan: active.plan,
      }
    })
    route(GEMINI_ROUTE + '/probe', ['POST'], async (request) => {
      const input = await body(request)
      return { ok: true, probe: await probeGemini(ctx, oauthRef(input.ref, geminiRefPattern, GEMINI_REF)) }
    })
    route(GEMINI_ROUTE + '/logout', ['POST'], async (request) => {
      const input = await body(request)
      await clearGeminiTokens(ctx, oauthRef(input.ref, geminiRefPattern, GEMINI_REF))
      return { ok: true }
    })
  })

  ctx.on('llm/adapters-updated', scheduleReconcile)
  ctx.on('loader/volatile-update', scheduleReconcile)
  scheduleReconcile()

  // The page owns this namespace, so the generic generated form stays hidden.
  // `settings` is an optional service outside the desktop profile, hence the
  // nested-injection pattern.
  ctx.inject(['settings'], (child) => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })

  // Read surface for the usage page: authenticated exact Fetch routes on the
  // `/api` bridge, so the browser needs no Remote contribution of its own.
  ctx.inject(['connection'], (child) => {
    if (typeof child.connection?.fetch?.register !== 'function') return
    child.effect(() => child.connection.fetch.register({
      path: USAGE_ROUTE,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => {
        const repair = maybeRefreshBalances(ctx, config)
        if (repair !== undefined) {
          await Promise.race([repair, new Promise((resolve) => setTimeout(resolve, 4_000))])
        }
        return jsonResponse(await usageSnapshotLive(ctx, config))
      },
    }))
    child.effect(() => child.connection.fetch.register({
      path: IN_USE_ROUTE,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request) => {
        let provider = ''
        let ref = ''
        try {
          const url = new URL(request.url)
          provider = url.searchParams.get('provider') ?? ''
          ref = url.searchParams.get('ref') ?? ''
        } catch {}
        const check = checkAccountInUse({ providerId: provider, accountId: ref })
        return jsonResponse({
          ok: true,
          provider,
          ref,
          inUse: check.inUse,
          count: check.count,
          message: check.message,
        })
      },
    }))
    child.effect(() => child.connection.fetch.register({
      path: TEST_ROUTE,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        let body = {}
        try {
          body = await request.json()
        } catch {
          body = {}
        }
        const providerId = body !== null && typeof body === 'object' && typeof body.providerId === 'string' ? body.providerId : ''
        if (providerId.length === 0) return jsonResponse({ supported: false, reason: 'bad-request' })
        const ref = body !== null && typeof body === 'object' && typeof body.ref === 'string' && body.ref.length > 0 ? body.ref : undefined
        return jsonResponse(await testAccountKey(ctx, config, providerId, ref))
      },
    }))
    child.effect(() => child.connection.fetch.register({
      path: BALANCE_ROUTE,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async () => {
        try {
          await refreshBalances(ctx, config)
          saveUsage()
        } catch (error) {
          warn(ctx, 'balance refresh failed', error)
        }
        return jsonResponse(await usageSnapshotLive(ctx, config))
      },
    }))
    // A cold start probes balances once so the page opens with a number when
    // the provider console answers; a failure is just a redacted inline note.
    void refreshBalances(ctx, config).then(saveUsage).catch((error) => warn(ctx, 'balance probe failed', error))
  })

  ctx.on('llm/stream', (options, next) => {
    try {
      // An internal retry re-enters the waterfall: the outer failover loop owns
      // the hop budget, so this pass is a plain pass-through.
      if (options?.[FAILOVER_STATE] !== undefined) return next()

      const providerId = options?.provider
      if (typeof providerId !== 'string' || providerId.length === 0) return next()

      // Common path: routes this plugin does not manage cost one list scan.
      const provider = configuredProviders(config).find((candidate) => candidate.id === providerId)
      if (provider === undefined) return next()

      const accounts = Array.isArray(provider.accounts) ? provider.accounts : []
      if (accounts.length < 2) return next()

      const policy = failoverPolicy(config)
      if (!policy.enabled) return next()

      return failoverStream(ctx, provider, policy, options, next)
    } catch (error) {
      warn(ctx, 'failover setup failed, forwarding the request untouched', error)
      return next()
    }
  })

  // Accounting is the innermost listener, so it sees every attempt's chunks.
  ctx.on('llm/stream', (options, next) => {
    try {
      const providerId = options?.provider
      if (typeof providerId !== 'string' || providerId.length === 0) return next()
      const provider = configuredProviders(config).find((candidate) => candidate.id === providerId)
      if (provider === undefined) return next()
      const ref = providerId === CHATGPT_PROVIDER
        ? balancedOAuthRef(config, CHATGPT_PROVIDER, CHATGPT_REF, options?.sessionId)
        : currentRef(ctx, provider)
      if (typeof ref !== 'string' || ref.length === 0) return next()
      return usageStream(provider, ref, next, options?.model)
    } catch (error) {
      warn(ctx, 'usage accounting failed, forwarding the request untouched', error)
      return next()
    }
  })
}

/** Required: failover re-issues the call through `ctx.llm.stream`. */
export const inject = ['llm']
