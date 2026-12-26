/**
 * Project the Provider Hub compaction policy into external Agent launches.
 *
 * The native policy remains owned by compaction.js. External CLIs receive only
 * their measured launch controls: Antigravity resolves a percentage or token
 * budget per session, while Grok accepts an integer percentage environment
 * override. Per-model native overrides and fixed token budgets therefore do
 * not become Grok launch settings.
 */
import { normalizeCompaction } from './compaction.js'

export const AGY_COMPACTION_ENV = 'AGY_CLI_AUTO_COMPACT_OVERRIDE'
export const GROK_COMPACTION_ENV = 'GROK_AUTO_COMPACT_THRESHOLD_PERCENT'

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
  return policy.mode === 'percent' ? `${policy.thresholdPercent}%` : String(policy.thresholdTokens)
}

/** Grok 1.0.116 accepts an integer percentage; it has no equivalent integer-token launch override. */
export function grokCompactionValue(raw = policySource) {
  const policy = activePolicy(raw)
  return policy?.mode === 'percent' ? String(policy.thresholdPercent) : undefined
}

export function withExternalCompaction(env, raw = policySource) {
  const grok = grokCompactionValue(raw)
  return grok === undefined ? { ...env } : { ...env, [GROK_COMPACTION_ENV]: grok }
}
