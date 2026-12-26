/**
 * Project percentage-only compaction thresholds into external Agent launches.
 *
 * Each external Agent Provider may set one independent integer percentage;
 * without one it follows the DSH global percentage. Antigravity and Grok each
 * accept only their measured percentage launch control. There is no fixed
 * token budget and no per-model external policy.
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

/** One explicit percentage per external Agent Provider; unknown or malformed entries are ignored. */
export function normalizeAgentProviderOverrides(raw) {
  const value = read(raw)
  if (!Array.isArray(value)) return Object.freeze([])
  const seen = new Set()
  const rows = []
  for (const item of value) {
    if (rows.length >= MAX_AGENT_PROVIDER_OVERRIDES) break
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
    const provider = typeof item.provider === 'string' ? item.provider.trim() : ''
    const thresholdPercent = item.thresholdPercent
    if (!EXTERNAL_AGENT_PROVIDERS.includes(provider) || seen.has(provider)) continue
    // Retired numeric policies, including token-mode rows, never turn into percentages.
    if (item.mode === 'tokens') continue
    if (!Number.isInteger(thresholdPercent) || thresholdPercent < 1 || thresholdPercent > 100) continue
    seen.add(provider)
    rows.push(Object.freeze({ provider, thresholdPercent }))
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

/** Antigravity receives one process-wide percentage for its active model. */
export function antigravityCompactionValue(raw = policySource) {
  const policy = activePolicy(raw)
  if (policy === undefined) return '100%'
  const percent = providerOverride('google-ai-plan', raw)?.thresholdPercent ?? policy.thresholdPercent
  return `${percent}%`
}

/** Grok receives one process-wide integer percentage for its active model. */
export function grokCompactionValue(raw = policySource) {
  const policy = activePolicy(raw)
  if (policy === undefined) return undefined
  return String(providerOverride('grok-build', raw)?.thresholdPercent ?? policy.thresholdPercent)
}

export function withExternalCompaction(env, raw = policySource) {
  const grok = grokCompactionValue(raw)
  return grok === undefined ? { ...env } : { ...env, [GROK_COMPACTION_ENV]: grok }
}
