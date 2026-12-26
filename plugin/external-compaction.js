/**
 * Project the Provider Hub compaction policy into external Agent launches.
 *
 * The native policy remains owned by compaction.js. External CLIs receive only
 * their measured launch controls: Antigravity resolves a percentage or token
 * budget per session, while Grok accepts an integer percentage environment
 * override. Each external Agent Provider may set one independent policy;
 * without one it follows the global policy. Native per-model overrides never
 * become launch settings.
 */
import { normalizeCompaction } from './compaction.js'

export const AGY_COMPACTION_ENV = 'AGY_CLI_AUTO_COMPACT_OVERRIDE'
export const GROK_COMPACTION_ENV = 'GROK_AUTO_COMPACT_THRESHOLD_PERCENT'
export const EXTERNAL_AGENT_PROVIDERS = Object.freeze(['google-ai-plan', 'grok-build'])
export const MAX_AGENT_PROVIDER_OVERRIDES = EXTERNAL_AGENT_PROVIDERS.length

let policySource
const listeners = new Set()

function read(value) {
  let current = value
  if (typeof current === 'function') return current()
  if (current !== null && typeof current === 'object' && typeof current.get === 'function') current = current.get()
  return current
}

function activePolicy(raw = policySource) {
  const value = read(raw)
  if (value === null || typeof value !== 'object' || value.configured !== true) return undefined
  try {
    return normalizeCompaction(value)
  } catch {
    return undefined
  }
}

function positiveInteger(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : undefined
}

/** Normalize one explicit policy per external Agent Provider; malformed or unknown entries are ignored. */
export function normalizeAgentProviderOverrides(raw) {
  const value = read(raw)
  if (!Array.isArray(value)) return Object.freeze([])
  const seen = new Set()
  const rows = []
  for (const item of value) {
    if (rows.length >= MAX_AGENT_PROVIDER_OVERRIDES) break
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
    const provider = typeof item.provider === 'string' ? item.provider.trim() : ''
    if (!EXTERNAL_AGENT_PROVIDERS.includes(provider) || seen.has(provider)) continue
    if (item.mode !== 'percent' && item.mode !== 'tokens') continue
    if (provider === 'grok-build' && item.mode === 'tokens') continue
    const thresholdPercent = positiveInteger(item.thresholdPercent)
    const thresholdTokens = positiveInteger(item.thresholdTokens)
    if (thresholdPercent === undefined || thresholdPercent > 100 || thresholdTokens === undefined) continue
    seen.add(provider)
    rows.push(Object.freeze({ provider, mode: item.mode, thresholdPercent, thresholdTokens }))
  }
  return Object.freeze(rows)
}

function providerOverride(provider, raw) {
  const value = read(raw)
  if (value === null || typeof value !== 'object') return undefined
  return normalizeAgentProviderOverrides(value.agentProviderOverrides).find(entry => entry.provider === provider)
}

/** Share the provider-accounts entry's live volatile compaction reference with agent entries. */
export function bindExternalCompactionPolicy(source) {
  policySource = source
}

export function subscribeExternalCompaction(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function notifyExternalCompactionChanged() {
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch {
      // One failed projection must not prevent the other Agent Provider's refresh.
    }
  }
}

/** Schedule profile projection outside an HMR transaction inherited by timers created during reload. */
export function scheduleOutsideHotReload(ctx, task, delay) {
  const start = () => setTimeout(task, delay)
  const executing = ctx?.get?.('hmr')?.executing
  return typeof executing?.exit === 'function' ? executing.exit(start) : start()
}

/** Antigravity 1.6.4 accepts a percentage or absolute token budget (710000, 800K, 0.5M, 80%). */
export function antigravityCompactionValue(raw = policySource) {
  const policy = activePolicy(raw)
  if (policy === undefined) return '100%'
  const own = providerOverride('google-ai-plan', raw)
  if (own !== undefined) return own.mode === 'percent' ? `${own.thresholdPercent}%` : String(own.thresholdTokens)
  return policy.mode === 'percent' ? `${policy.thresholdPercent}%` : String(policy.thresholdTokens)
}

/** Grok 1.0.116 accepts an integer percentage; it has no equivalent integer-token launch override. */
export function grokCompactionValue(raw = policySource) {
  const policy = activePolicy(raw)
  if (policy === undefined) return undefined
  const own = providerOverride('grok-build', raw)
  if (own !== undefined) return own.mode === 'percent' ? String(own.thresholdPercent) : undefined
  return policy.mode === 'percent' ? String(policy.thresholdPercent) : undefined
}

export function withExternalCompaction(env, raw = policySource) {
  const grok = grokCompactionValue(raw)
  return grok === undefined ? { ...env } : { ...env, [GROK_COMPACTION_ENV]: grok }
}
