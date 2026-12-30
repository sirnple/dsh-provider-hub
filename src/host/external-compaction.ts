/**
 * Project percentage-only compaction thresholds into external Agent launches.
 *
 * Each external Agent Provider is off by default and follows its own vendor
 * default. When its switch is on it may set one independent integer percentage;
 * without one it follows the DSH global percentage. Antigravity and Grok each
 * accept only their measured percentage launch control. There is no fixed
 * token budget and no per-model external policy.
 */
import {
  EXTERNAL_AGENT_PROVIDER_IDS,
  externalAgentOverrideEnabled,
  normalizeCompaction,
} from './compaction.js'

export const AGY_COMPACTION_ENV = 'AGY_CLI_AUTO_COMPACT_OVERRIDE'
export const GROK_COMPACTION_ENV = 'GROK_AUTO_COMPACT_THRESHOLD_PERCENT'
export const EXTERNAL_AGENT_PROVIDERS = EXTERNAL_AGENT_PROVIDER_IDS
export const MAX_AGENT_PROVIDER_OVERRIDES = EXTERNAL_AGENT_PROVIDERS.length

let policySource: any
const listeners = new Set<() => void>()

function read(value: any) {
  let current = value
  if (typeof current === 'function') return current()
  if (current !== null && typeof current === 'object' && typeof current.get === 'function') current = current.get()
  return current
}

function activePolicy(raw: any = policySource) {
  const value: any = read(raw)
  if (value === null || typeof value !== 'object' || value.configured !== true) return undefined
  try {
    return normalizeCompaction(value)
  } catch {
    return undefined
  }
}

/** One explicit percentage per external Agent Provider; unknown or malformed entries are ignored. */
export function normalizeAgentProviderOverrides(raw: any) {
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

function providerOverride(provider: any, raw: any) {
  const value = read(raw)
  if (value === null || typeof value !== 'object') return undefined
  return normalizeAgentProviderOverrides(value.agentProviderOverrides).find((entry: any) => entry.provider === provider)
}

/** Share the provider-accounts entry's live volatile compaction reference with agent entries. */
export function bindExternalCompactionPolicy(source: any) {
  policySource = source
}

export function subscribeExternalCompaction(listener: any) {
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
export function scheduleOutsideHotReload(ctx: any, task: any, delay: any) {
  const start = () => setTimeout(task, delay)
  const executing = ctx?.get?.('hmr')?.executing
  return typeof executing?.exit === 'function' ? executing.exit(start) : start()
}

/** Antigravity receives one process-wide percentage for its active model. */
export function antigravityCompactionValue(raw: any = policySource) {
  const policy = activePolicy(raw)
  if (policy === undefined || !externalAgentOverrideEnabled(raw, 'google-ai-plan')) return ''
  const percent = providerOverride('google-ai-plan', raw)?.thresholdPercent ?? policy.thresholdPercent
  return `${percent}%`
}

/** Grok receives one process-wide integer percentage for its active model. */
export function grokCompactionValue(raw: any = policySource) {
  const policy = activePolicy(raw)
  if (policy === undefined || !externalAgentOverrideEnabled(raw, 'grok-build')) return undefined
  return String(providerOverride('grok-build', raw)?.thresholdPercent ?? policy.thresholdPercent)
}

export function withExternalCompaction(env: any, raw: any = policySource) {
  const grok = grokCompactionValue(raw)
  // An explicit empty marker replaces any inherited value in the proxy's
  // process environment; the proxy removes the key before launching the CLI.
  return { ...env, [GROK_COMPACTION_ENV]: grok ?? '' }
}

/**
 * Remove the threshold key inherited from the Host when this hub marked it off.
 * A non-empty value means the override switch is on (or the operator set the
 * variable outside the hub) and must reach the official CLI unchanged.
 */
export function childCompactionEnv(env: any, name: any) {
  const next = { ...env }
  if (typeof next[name] !== 'string' || next[name].trim().length === 0) delete next[name]
  return next
}
